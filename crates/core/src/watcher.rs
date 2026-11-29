//! Filesystem watching for open repositories (`repository-changed`).
//!
//! On Linux and macOS each non-ignored directory in the working tree is
//! watched non-recursively (walking directories upfront and skipping `.git`
//! and gitignored directories at any depth so nested `node_modules` or
//! `target` never allocate OS watch handles).
//!
//! On Windows every watch holds an open directory handle, and an open handle
//! on a nested directory stops its ancestors from being renamed or deleted.
//! There the working tree root is watched once, recursively, and events from
//! ignored directories are dropped by the debouncer's ignore cache.
//!
//! The per-worktree Git directory (index, HEAD) and the common directory's
//! refs are watched separately so linked worktrees work. Events are
//! debounced: 300 ms after the last event, at most 2 s after the first.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use notify::event::EventKind;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use rustgit_git_engine::{GitExecutor, RepositoryLocation};
use serde::Serialize;

pub const QUIET_PERIOD: Duration = Duration::from_millis(300);
pub const MAX_DELAY: Duration = Duration::from_secs(2);
pub const MAX_WATCHED: usize = 8;
const MAX_EVENT_PATHS: usize = 100;
const IGNORE_CHECK_BATCH: usize = 256;
/// Windows watches the root recursively instead of each directory (see the module docs).
const RECURSIVE_ROOT: bool = cfg!(windows);

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeScope {
    Worktree,
    Index,
    Refs,
    Head,
    Config,
}

pub const ALL_SCOPES: [ChangeScope; 5] = [
    ChangeScope::Worktree,
    ChangeScope::Index,
    ChangeScope::Refs,
    ChangeScope::Head,
    ChangeScope::Config,
];

/// Payload of the `repository-changed` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryChanged {
    pub repository_id: i64,
    pub scopes: Vec<ChangeScope>,
    /// Repository-relative paths touched in the working tree, when bounded.
    /// `None` means a bulk change/overflow occurred or no working-tree paths apply.
    #[serde(default)]
    pub worktree_paths: Option<Vec<String>>,
}

pub type ChangeSink = Arc<dyn Fn(RepositoryChanged) + Send + Sync>;

#[derive(Debug, thiserror::Error)]
pub enum WatchError {
    #[error("could not watch the repository: {0}")]
    Notify(#[from] notify::Error),
    #[error("could not read the repository directory: {0}")]
    Io(#[from] std::io::Error),
}

/// Paths that decide which scope an event belongs to.
#[derive(Debug, Clone)]
struct Layout {
    root: PathBuf,
    git_dir: PathBuf,
    common_dir: PathBuf,
}

fn canonical(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

impl Layout {
    fn new(location: &RepositoryLocation) -> Self {
        Self {
            root: canonical(&location.root),
            git_dir: canonical(&location.git_dir),
            common_dir: canonical(&location.common_dir),
        }
    }

    /// Whether `directory` is the working tree root. Event paths normally
    /// carry the canonical prefix that was watched, so the filesystem is only
    /// asked to canonicalize a directory that could be the root by name.
    fn is_root(&self, directory: &Path) -> bool {
        directory == self.root
            || (directory.file_name() == self.root.file_name() && canonical(directory) == self.root)
    }

    /// Scope for a changed path, or `None` for paths that never matter
    /// (objects, logs, lock files).
    fn classify(&self, path: &Path) -> Option<ChangeScope> {
        let is_lock: bool = path
            .extension()
            .is_some_and(|extension| extension == "lock");
        for git_dir in [&self.git_dir, &self.common_dir] {
            if let Ok(relative) = path.strip_prefix(git_dir) {
                if is_lock {
                    return None;
                }
                let first: Option<&str> = relative
                    .components()
                    .next()
                    .and_then(|c| c.as_os_str().to_str());
                return match first {
                    Some("index") => Some(ChangeScope::Index),
                    Some(
                        "HEAD" | "MERGE_HEAD" | "CHERRY_PICK_HEAD" | "REVERT_HEAD" | "REBASE_HEAD"
                        | "ORIG_HEAD" | "rebase-merge" | "rebase-apply",
                    ) => Some(ChangeScope::Head),
                    Some("refs" | "packed-refs") => Some(ChangeScope::Refs),
                    Some("config") => Some(ChangeScope::Config),
                    _ => None,
                };
            }
        }
        if path.starts_with(&self.root) {
            return Some(ChangeScope::Worktree);
        }
        None
    }
}

/// Watches `start` (must already be known non-ignored) and all non-ignored
/// descendant directories non-recursively, skipping `.git` and symlinks.
fn watch_non_ignored_tree(
    watcher: &mut RecommendedWatcher,
    git: &GitExecutor,
    root: &Path,
    start: &Path,
) -> Result<(), WatchError> {
    let mut queue: VecDeque<PathBuf> = VecDeque::new();
    queue.push_back(start.to_path_buf());

    while !queue.is_empty() {
        let mut children: Vec<(PathBuf, PathBuf)> = Vec::new();
        while let Some(dir) = queue.pop_front() {
            watcher.watch(&dir, RecursiveMode::NonRecursive)?;
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if !file_type.is_dir() || file_type.is_symlink() {
                    continue;
                }
                if entry.file_name() == ".git" {
                    continue;
                }
                let child_path: PathBuf = entry.path();
                if let Ok(rel) = child_path.strip_prefix(root) {
                    let rel: PathBuf = rel.to_path_buf();
                    children.push((child_path, rel));
                }
            }
        }

        for batch in children.chunks(IGNORE_CHECK_BATCH) {
            let rels: Vec<PathBuf> = batch.iter().map(|(_, rel)| rel.clone()).collect();
            let ignored: BTreeSet<String> = check_ignored_dirs(git, root, &rels);
            for (abs, rel) in batch {
                let key: String = rel.to_string_lossy().replace('\\', "/");
                if !ignored.contains(&key) {
                    queue.push_back(abs.clone());
                }
            }
        }
    }
    Ok(())
}

const IGNORE_CACHE_LIMIT: usize = 4096;

/// Remembers which directories Git ignores, so events from nested ignored
/// trees (`apps/app/node_modules`, `crates/x/target`) can be dropped cheaply.
#[derive(Default)]
struct IgnoreCache {
    directories: HashMap<PathBuf, bool>,
    order: std::collections::VecDeque<PathBuf>,
}

impl IgnoreCache {
    fn clear(&mut self) {
        self.directories.clear();
        self.order.clear();
    }

    fn remember(&mut self, relative: PathBuf, ignored: bool) {
        if self.directories.contains_key(&relative) {
            return;
        }
        while self.directories.len() >= IGNORE_CACHE_LIMIT {
            let Some(oldest) = self.order.pop_front() else {
                self.directories.clear();
                break;
            };
            self.directories.remove(&oldest);
        }
        self.order.push_back(relative.clone());
        self.directories.insert(relative, ignored);
    }

    /// True when `path` lies inside (or is) a directory below `root` that Git ignores.
    fn in_ignored_directory(&mut self, git: &GitExecutor, root: &Path, path: &Path) -> bool {
        if path.file_name().is_some_and(|name| name == ".gitignore") {
            self.clear();
            return false;
        }
        let Ok(relative) = path.strip_prefix(root) else {
            return false;
        };
        let target: &Path = if path.is_dir() {
            relative
        } else {
            match relative.parent() {
                Some(parent) => parent,
                None => return false,
            }
        };
        let mut current: PathBuf = PathBuf::new();
        let mut unknown: Vec<PathBuf> = Vec::new();
        for component in target.components() {
            current.push(component);
            match self.directories.get(&current) {
                Some(&true) => return true,
                Some(&false) => {}
                None => unknown.push(current.clone()),
            }
        }
        if unknown.is_empty() {
            return false;
        }
        let ignored_set: BTreeSet<String> = check_ignored_dirs(git, root, &unknown);
        let mut hit = false;
        for dir in unknown {
            let key: String = dir.to_string_lossy().replace('\\', "/");
            let ignored: bool = ignored_set.contains(&key);
            self.remember(dir, ignored);
            hit |= ignored;
        }
        hit
    }
}

fn check_ignored_dirs(git: &GitExecutor, root: &Path, dirs: &[PathBuf]) -> BTreeSet<String> {
    let mut input: Vec<u8> = Vec::new();
    for dir in dirs {
        let normalized: String = format!("{}/", dir.to_string_lossy().replace('\\', "/"));
        input.extend_from_slice(normalized.as_bytes());
        input.push(0);
    }
    match git.run_unchecked(root, ["check-ignore", "--stdin", "-z"], Some(&input)) {
        Ok(output) => output
            .stdout
            .split(|byte: &u8| *byte == 0)
            .filter(|entry: &&[u8]| !entry.is_empty())
            .map(|entry: &[u8]| {
                String::from_utf8_lossy(entry)
                    .trim_end_matches('/')
                    .to_owned()
            })
            .collect(),
        Err(error) => {
            tracing::warn!(%error, "could not check ignored directories");
            BTreeSet::new()
        }
    }
}

struct WatchedRepository {
    // Dropping the watcher closes the event channel and ends the debounce
    // thread, which only holds a weak reference.
    _watcher: Arc<Mutex<RecommendedWatcher>>,
}

/// Watches up to [`MAX_WATCHED`] repositories; the oldest is dropped first.
#[derive(Default)]
pub struct RepositoryWatchers {
    watched: Mutex<Vec<(i64, WatchedRepository)>>,
}

impl RepositoryWatchers {
    pub fn watch(
        &self,
        git: &GitExecutor,
        repository_id: i64,
        location: &RepositoryLocation,
        sink: ChangeSink,
    ) -> Result<(), WatchError> {
        self.unwatch(repository_id);
        let layout: Layout = Layout::new(location);
        let (sender, receiver): (
            Sender<notify::Result<Event>>,
            Receiver<notify::Result<Event>>,
        ) = mpsc::channel();
        let mut watcher: RecommendedWatcher = notify::recommended_watcher(sender)?;

        if RECURSIVE_ROOT {
            watcher.watch(&layout.root, RecursiveMode::Recursive)?;
        } else {
            watch_non_ignored_tree(&mut watcher, git, &layout.root, &layout.root)?;
        }
        // A recursive root watch already covers Git directories inside the root.
        let covered = |path: &Path| RECURSIVE_ROOT && path.starts_with(&layout.root);
        if !covered(&layout.git_dir) {
            watcher.watch(&layout.git_dir, RecursiveMode::NonRecursive)?;
        }
        if layout.common_dir != layout.git_dir && !covered(&layout.common_dir) {
            watcher.watch(&layout.common_dir, RecursiveMode::NonRecursive)?;
        }
        let refs: PathBuf = layout.common_dir.join("refs");
        if refs.is_dir() && !covered(&refs) {
            watcher.watch(&refs, RecursiveMode::Recursive)?;
        }

        let watcher: Arc<Mutex<RecommendedWatcher>> = Arc::new(Mutex::new(watcher));
        spawn_debouncer(
            repository_id,
            layout,
            receiver,
            sink,
            Arc::downgrade(&watcher),
            git.clone(),
        );
        let mut watched = self
            .watched
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if watched.len() >= MAX_WATCHED {
            watched.remove(0);
        }
        watched.push((repository_id, WatchedRepository { _watcher: watcher }));
        Ok(())
    }

    pub fn unwatch(&self, repository_id: i64) {
        if let Ok(mut watched) = self.watched.lock() {
            watched.retain(|(id, _)| *id != repository_id);
        }
    }

    pub fn is_watching(&self, repository_id: i64) -> bool {
        self.watched
            .lock()
            .map(|watched| watched.iter().any(|(id, _)| *id == repository_id))
            .unwrap_or(false)
    }
}

/// Starts watching a newly created directory (and any non-ignored subdirectories)
/// unless Git ignores it.
fn watch_new_directory(
    watcher: &Weak<Mutex<RecommendedWatcher>>,
    git: &GitExecutor,
    layout: &Layout,
    ignore_cache: &mut IgnoreCache,
    path: &Path,
) {
    if path.file_name().is_some_and(|name| name == ".git")
        || path.strip_prefix(&layout.root).is_err()
        || ignore_cache.in_ignored_directory(git, &layout.root, path)
    {
        return;
    }
    if let Some(watcher) = watcher.upgrade() {
        let result: Result<(), WatchError> = watcher
            .lock()
            .map_err(|_| WatchError::Notify(notify::Error::generic("watcher lock poisoned")))
            .and_then(|mut watcher| watch_non_ignored_tree(&mut watcher, git, &layout.root, path));
        if let Err(error) = result {
            tracing::warn!(%error, path = %path.display(), "could not watch new directory");
        }
    }
}

fn spawn_debouncer(
    repository_id: i64,
    layout: Layout,
    receiver: Receiver<notify::Result<Event>>,
    sink: ChangeSink,
    watcher: Weak<Mutex<RecommendedWatcher>>,
    git: GitExecutor,
) {
    std::thread::spawn(move || {
        let mut pending: BTreeSet<ChangeScope> = BTreeSet::new();
        let mut worktree_paths: BTreeSet<String> = BTreeSet::new();
        let mut paths_overflow = false;
        let mut first: Option<Instant> = None;
        let mut last: Instant = Instant::now();
        let mut ignore_cache: IgnoreCache = IgnoreCache::default();
        loop {
            let timeout: Duration = match first {
                None => Duration::from_secs(3600),
                Some(started) => {
                    let quiet_left: Duration = QUIET_PERIOD.saturating_sub(last.elapsed());
                    let max_left: Duration = MAX_DELAY.saturating_sub(started.elapsed());
                    quiet_left.min(max_left)
                }
            };
            match receiver.recv_timeout(timeout) {
                Ok(Ok(event)) => {
                    if matches!(event.kind, EventKind::Access(_)) {
                        continue;
                    }
                    for path in &event.paths {
                        if let Some(scope) = layout.classify(path) {
                            if scope == ChangeScope::Worktree {
                                if path.file_name().is_some_and(|name| name == ".gitignore") {
                                    ignore_cache.clear();
                                    paths_overflow = true;
                                } else if ignore_cache.in_ignored_directory(
                                    &git,
                                    &layout.root,
                                    path,
                                ) {
                                    continue;
                                } else if !paths_overflow
                                    && let Ok(rel) = path.strip_prefix(&layout.root)
                                    && !rel.as_os_str().is_empty()
                                {
                                    if worktree_paths.len() >= MAX_EVENT_PATHS {
                                        paths_overflow = true;
                                        worktree_paths.clear();
                                    } else {
                                        worktree_paths
                                            .insert(rel.to_string_lossy().replace('\\', "/"));
                                    }
                                }
                            }
                            pending.insert(scope);
                        }
                        if !RECURSIVE_ROOT
                            && path.starts_with(&layout.root)
                            && !layout.is_root(path)
                            && path.is_dir()
                            && !matches!(event.kind, EventKind::Remove(_))
                        {
                            watch_new_directory(&watcher, &git, &layout, &mut ignore_cache, path);
                        }
                    }
                    if !pending.is_empty() {
                        first.get_or_insert_with(Instant::now);
                        last = Instant::now();
                    }
                }
                Ok(Err(error)) => {
                    // Overflow or watch failure: ask for a full refresh.
                    tracing::warn!(%error, repository_id, "filesystem watcher error");
                    pending.extend(ALL_SCOPES);
                    paths_overflow = true;
                    worktree_paths.clear();
                    first.get_or_insert_with(Instant::now);
                    last = Instant::now();
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !pending.is_empty() {
                        let paths: Option<Vec<String>> = if pending.contains(&ChangeScope::Worktree)
                            && !paths_overflow
                            && !worktree_paths.is_empty()
                        {
                            Some(std::mem::take(&mut worktree_paths).into_iter().collect())
                        } else {
                            worktree_paths.clear();
                            None
                        };
                        paths_overflow = false;
                        sink(RepositoryChanged {
                            repository_id,
                            scopes: std::mem::take(&mut pending).into_iter().collect(),
                            worktree_paths: paths,
                        });
                    }
                    first = None;
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout() -> Layout {
        Layout {
            root: PathBuf::from("/repo"),
            git_dir: PathBuf::from("/repo/.git/worktrees/wt"),
            common_dir: PathBuf::from("/repo/.git"),
        }
    }

    #[test]
    fn classifies_paths_into_scopes() {
        let layout: Layout = layout();
        assert_eq!(
            layout.classify(Path::new("/repo/src/main.rs")),
            Some(ChangeScope::Worktree)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/worktrees/wt/index")),
            Some(ChangeScope::Index)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/worktrees/wt/HEAD")),
            Some(ChangeScope::Head)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/refs/heads/main")),
            Some(ChangeScope::Refs)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/packed-refs")),
            Some(ChangeScope::Refs)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/config")),
            Some(ChangeScope::Config)
        );
        assert_eq!(
            layout.classify(Path::new("/repo/.git/objects/ab/cdef")),
            None
        );
        assert_eq!(layout.classify(Path::new("/repo/.git/index.lock")), None);
        assert_eq!(layout.classify(Path::new("/repo/.git/FETCH_HEAD")), None);
        assert_eq!(layout.classify(Path::new("/elsewhere/file")), None);
    }

    #[test]
    fn recognises_the_root_without_touching_unrelated_directories() {
        let layout: Layout = layout();
        assert!(layout.is_root(Path::new("/repo")));
        assert!(!layout.is_root(Path::new("/repo/src")));
        assert!(!layout.is_root(Path::new("/elsewhere/repo")));
    }

    #[test]
    fn ignore_cache_evicts_fifo_without_losing_recent_entries() {
        let mut cache: IgnoreCache = IgnoreCache::default();
        for index in 0..=IGNORE_CACHE_LIMIT {
            cache.remember(PathBuf::from(format!("dir-{index}")), index % 2 == 0);
        }
        assert_eq!(cache.directories.len(), IGNORE_CACHE_LIMIT);
        assert!(!cache.directories.contains_key(Path::new("dir-0")));
        assert!(
            cache
                .directories
                .contains_key(&PathBuf::from(format!("dir-{IGNORE_CACHE_LIMIT}")))
        );
    }
}
