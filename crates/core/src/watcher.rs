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

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use notify::event::EventKind;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use rustgit_git_engine::{GitExecutor, RepositoryLocation};
use serde::Serialize;

use crate::locks::lock_unpoisoned;
use crate::strip_verbatim_prefix;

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

/// Normalizes slashes, strips Windows verbatim prefixes, and trims trailing slashes
/// (keeping `"/"` for the Unix root).
fn normalize_slash_path(path: &Path) -> String {
    let normalized: String = strip_verbatim_prefix(&path.to_string_lossy()).replace('\\', "/");
    let trimmed: &str = normalized.trim_end_matches('/');
    if trimmed.is_empty() && !normalized.is_empty() {
        "/".to_owned()
    } else {
        trimmed.to_owned()
    }
}

/// Returns `path` relative to `base` using slash-normalized, verbatim-stripped
/// paths (ASCII case-insensitive on Windows).
fn relative_to(path: &Path, base: &Path) -> Option<PathBuf> {
    let path_norm: String = normalize_slash_path(path);
    let base_norm: String = normalize_slash_path(base);
    let (path_cmp, base_cmp): (Cow<'_, str>, Cow<'_, str>) = if cfg!(windows) {
        (
            Cow::Owned(path_norm.to_ascii_lowercase()),
            Cow::Owned(base_norm.to_ascii_lowercase()),
        )
    } else {
        (Cow::Borrowed(&path_norm), Cow::Borrowed(&base_norm))
    };
    if path_cmp == base_cmp {
        return Some(PathBuf::new());
    }
    let prefix: String = if base_cmp == "/" {
        "/".to_owned()
    } else {
        format!("{base_cmp}/")
    };
    if path_cmp.starts_with(&prefix) {
        let start: usize = if base_norm == "/" {
            1
        } else {
            base_norm.len() + 1
        };
        Some(PathBuf::from(&path_norm[start..]))
    } else {
        None
    }
}

fn is_path_not_found(error: &notify::Error, path: &Path) -> bool {
    !path.exists()
        || matches!(&error.kind, notify::ErrorKind::PathNotFound)
        || matches!(
            &error.kind,
            notify::ErrorKind::Io(io_error) if io_error.kind() == std::io::ErrorKind::NotFound
        )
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
        relative_to(directory, &self.root).is_some_and(|rel| rel.as_os_str().is_empty())
            || (directory.file_name() == self.root.file_name()
                && relative_to(&canonical(directory), &self.root)
                    .is_some_and(|rel| rel.as_os_str().is_empty()))
    }

    /// Scope for a changed path, or `None` for paths that never matter
    /// (objects, logs, lock files).
    fn classify(&self, path: &Path) -> Option<ChangeScope> {
        let is_lock: bool = path
            .extension()
            .is_some_and(|extension| extension == "lock");
        for git_dir in [&self.git_dir, &self.common_dir] {
            if let Some(relative) = relative_to(path, git_dir) {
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
        if relative_to(path, &self.root).is_some() {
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
            if let Err(error) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
                // Subdirectories can disappear between read_dir and watch.
                if dir != start && is_path_not_found(&error, &dir) {
                    tracing::debug!(path = %dir.display(), %error, "skipping vanished directory");
                    continue;
                }
                return Err(error.into());
            }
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
                if let Some(rel) = relative_to(&child_path, root) {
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
        let Some(relative) = relative_to(path, root) else {
            return false;
        };
        let target: &Path = if path.is_dir() {
            relative.as_path()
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

#[derive(Default)]
struct WatcherState {
    next_gen: u64,
    desired: HashMap<i64, u64>,
    watched: Vec<(i64, WatchedRepository)>,
    shutdown: bool,
}

/// Watches up to [`MAX_WATCHED`] repositories; the oldest is dropped first.
#[derive(Default)]
pub struct RepositoryWatchers {
    state: Mutex<WatcherState>,
}

impl RepositoryWatchers {
    pub fn watch(
        &self,
        git: &GitExecutor,
        repository_id: i64,
        location: &RepositoryLocation,
        sink: ChangeSink,
    ) -> Result<(), WatchError> {
        let (generation, previous) = {
            let mut state = lock_unpoisoned(&self.state);
            if state.shutdown {
                return Ok(());
            }
            let generation: u64 = state.next_gen;
            state.next_gen = state.next_gen.wrapping_add(1);
            state.desired.insert(repository_id, generation);
            let mut previous: Vec<WatchedRepository> = Vec::new();
            let mut idx: usize = 0;
            while idx < state.watched.len() {
                if state.watched[idx].0 == repository_id {
                    previous.push(state.watched.remove(idx).1);
                } else {
                    idx += 1;
                }
            }
            (generation, previous)
        };
        // Drop replaced watchers outside the lock so OS teardown never stalls other callers.
        drop(previous);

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
        let covered = |path: &Path| RECURSIVE_ROOT && relative_to(path, &layout.root).is_some();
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
        let weak_watcher: Weak<Mutex<RecommendedWatcher>> = Arc::downgrade(&watcher);
        let (installed, evicted) = {
            let mut state = lock_unpoisoned(&self.state);
            if state.shutdown || state.desired.get(&repository_id) != Some(&generation) {
                (false, vec![WatchedRepository { _watcher: watcher }])
            } else {
                let mut evicted: Vec<WatchedRepository> = Vec::new();
                if state.watched.len() >= MAX_WATCHED {
                    evicted.push(state.watched.remove(0).1);
                }
                state
                    .watched
                    .push((repository_id, WatchedRepository { _watcher: watcher }));
                (true, evicted)
            }
        };
        drop(evicted);
        if installed {
            spawn_debouncer(
                repository_id,
                layout,
                receiver,
                sink,
                weak_watcher,
                git.clone(),
            );
        }
        Ok(())
    }

    pub fn unwatch(&self, repository_id: i64) {
        let removed: Vec<WatchedRepository> = {
            let mut state = lock_unpoisoned(&self.state);
            state.desired.remove(&repository_id);
            let mut removed: Vec<WatchedRepository> = Vec::new();
            let mut idx: usize = 0;
            while idx < state.watched.len() {
                if state.watched[idx].0 == repository_id {
                    removed.push(state.watched.remove(idx).1);
                } else {
                    idx += 1;
                }
            }
            removed
        };
        drop(removed);
    }

    /// Stops all active watchers and rejects future watches during shutdown.
    pub fn unwatch_all(&self) {
        let removed: Vec<(i64, WatchedRepository)> = {
            let mut state = lock_unpoisoned(&self.state);
            state.shutdown = true;
            state.desired.clear();
            std::mem::take(&mut state.watched)
        };
        drop(removed);
    }

    /// True while `repository_id` has an active filesystem watcher.
    pub fn is_watching(&self, repository_id: i64) -> bool {
        let state = lock_unpoisoned(&self.state);
        state.watched.iter().any(|(id, _)| *id == repository_id)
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
        || relative_to(path, &layout.root).is_none()
        || ignore_cache.in_ignored_directory(git, &layout.root, path)
    {
        return;
    }
    if let Some(watcher) = watcher.upgrade() {
        let mut guard = lock_unpoisoned(&watcher);
        if let Err(error) = watch_non_ignored_tree(&mut guard, git, &layout.root, path) {
            tracing::warn!(%error, path = %path.display(), "could not watch new directory");
        }
    }
}

fn flush_pending(
    sink: &ChangeSink,
    repository_id: i64,
    pending: &mut BTreeSet<ChangeScope>,
    worktree_paths: &mut BTreeSet<String>,
    paths_overflow: &mut bool,
) {
    if pending.is_empty() {
        return;
    }
    let paths: Option<Vec<String>> = if pending.contains(&ChangeScope::Worktree)
        && !*paths_overflow
        && !worktree_paths.is_empty()
    {
        Some(std::mem::take(worktree_paths).into_iter().collect())
    } else {
        worktree_paths.clear();
        None
    };
    *paths_overflow = false;
    sink(RepositoryChanged {
        repository_id,
        scopes: std::mem::take(pending).into_iter().collect(),
        worktree_paths: paths,
    });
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
                                    && let Some(rel) = relative_to(path, &layout.root)
                                    && !rel.as_os_str().is_empty()
                                {
                                    let rel_key: String = rel.to_string_lossy().replace('\\', "/");
                                    if !worktree_paths.contains(&rel_key) {
                                        if worktree_paths.len() >= MAX_EVENT_PATHS {
                                            paths_overflow = true;
                                            worktree_paths.clear();
                                        } else {
                                            worktree_paths.insert(rel_key);
                                        }
                                    }
                                }
                            }
                            pending.insert(scope);
                        }
                        if !RECURSIVE_ROOT
                            && relative_to(path, &layout.root).is_some()
                            && !layout.is_root(path)
                            && path.is_dir()
                            && !matches!(event.kind, EventKind::Remove(_))
                        {
                            watch_new_directory(&watcher, &git, &layout, &mut ignore_cache, path);
                        }
                    }
                    if !pending.is_empty() {
                        let started = *first.get_or_insert_with(Instant::now);
                        last = Instant::now();
                        // Flush immediately once MAX_DELAY elapses so continuous bursts cannot starve delivery.
                        if started.elapsed() >= MAX_DELAY {
                            flush_pending(
                                &sink,
                                repository_id,
                                &mut pending,
                                &mut worktree_paths,
                                &mut paths_overflow,
                            );
                            first = None;
                        }
                    }
                }
                Ok(Err(error)) => {
                    // Overflow or watch failure: ask for a full refresh.
                    tracing::warn!(%error, repository_id, "filesystem watcher error");
                    pending.extend(ALL_SCOPES);
                    paths_overflow = true;
                    worktree_paths.clear();
                    let started = *first.get_or_insert_with(Instant::now);
                    last = Instant::now();
                    if started.elapsed() >= MAX_DELAY {
                        flush_pending(
                            &sink,
                            repository_id,
                            &mut pending,
                            &mut worktree_paths,
                            &mut paths_overflow,
                        );
                        first = None;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    flush_pending(
                        &sink,
                        repository_id,
                        &mut pending,
                        &mut worktree_paths,
                        &mut paths_overflow,
                    );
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
