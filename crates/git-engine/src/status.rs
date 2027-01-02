use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::error::{GitError, GitResult};
use crate::executor::{CappedOutput, GitExecutor};
use crate::pathspec::validate_relative_path;

const LITERAL: &str = "--literal-pathspecs";
pub const MAX_STATUS_BYTES: usize = 2 * 1024 * 1024;
pub const UNTRACKED_DIR_COUNT_CAP: u32 = 10_000;
pub const MAX_UNTRACKED_DIR_LIST: u32 = 2_000;
/// Untracked folders counted per `git ls-files` call, to stay under OS argument limits.
const UNTRACKED_COUNT_CHUNK: usize = 100;

/// The kind of change recorded for one side (index or working tree) of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeKind {
    Modified,
    TypeChanged,
    Added,
    Deleted,
    Renamed,
    Copied,
    Untracked,
    Unmerged,
}

/// A path with changes. `staged`/`unstaged` are `None` when that side is clean.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStatus {
    pub path: String,
    pub original_path: Option<String>,
    pub staged: Option<ChangeKind>,
    pub unstaged: Option<ChangeKind>,
    pub conflicted: bool,
    /// Another one whenever the index holds something else for the file. Nothing
    /// else here changes when one more hunk of the file is staged.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_id: Option<String>,
    /// Present for collapsed untracked folders (`path` ends with `/`): bounded file count.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub untracked_count: Option<u32>,
    /// True when the folder's untracked file count hit `UNTRACKED_DIR_COUNT_CAP`.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub untracked_count_capped: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchStatus {
    /// Branch name, or `None` on a detached HEAD.
    pub head: Option<String>,
    /// HEAD commit id, or `None` before the first commit.
    pub oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusSnapshot {
    pub branch: BranchStatus,
    pub files: Vec<FileStatus>,
    pub in_progress: InProgress,
    /// Files whose conflict was resolved since the operation in progress
    /// stopped, and which `reopen_conflict` can open again.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub resolved: Vec<String>,
    /// True when `git status` exceeded `MAX_STATUS_BYTES` and trailing entries were omitted.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UntrackedDirectory {
    pub files: Vec<String>,
    pub truncated: bool,
}

/// A multi-step operation Git has started and not finished.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InProgress {
    #[default]
    None,
    Merging,
    Rebasing,
    CherryPicking,
    Reverting,
}

impl InProgress {
    pub fn describe(self) -> &'static str {
        match self {
            Self::None => "no operation",
            Self::Merging => "merge",
            Self::Rebasing => "rebase",
            Self::CherryPicking => "cherry-pick",
            Self::Reverting => "revert",
        }
    }
}

/// Detects an in-progress merge, rebase, cherry-pick or revert from the
/// state files in the (per-worktree) Git directory.
pub fn in_progress(git: &GitExecutor, root: &Path) -> GitResult<InProgress> {
    let git_dir: PathBuf = git_dir_of(git, root)?;
    let git_dir: &Path = &git_dir;
    Ok(
        if git_dir.join("rebase-merge").is_dir() || git_dir.join("rebase-apply").is_dir() {
            InProgress::Rebasing
        } else if git_dir.join("MERGE_HEAD").is_file() {
            InProgress::Merging
        } else if git_dir.join("CHERRY_PICK_HEAD").is_file() {
            InProgress::CherryPicking
        } else if git_dir.join("REVERT_HEAD").is_file() {
            InProgress::Reverting
        } else {
            InProgress::None
        },
    )
}

/// The per-worktree Git directory of the working tree rooted at `root`.
///
/// Reads `<root>/.git` directly (a directory, or a `gitdir:` file for linked
/// worktrees and submodules) because status is refreshed often and spawning
/// Git costs about as much as the status read itself. Any other layout is
/// resolved by `git rev-parse`.
fn git_dir_of(git: &GitExecutor, root: &Path) -> GitResult<PathBuf> {
    let dot_git: PathBuf = root.join(".git");
    if dot_git.is_dir() {
        return Ok(dot_git);
    }
    if let Ok(contents) = std::fs::read_to_string(&dot_git)
        && let Some(target) = contents.strip_prefix("gitdir:")
    {
        let target: &Path = Path::new(target.trim());
        let resolved: PathBuf = root.join(target);
        if resolved.is_dir() {
            return Ok(resolved);
        }
    }
    let git_dir: String = git.run_text(root, ["rev-parse", "--absolute-git-dir"])?;
    Ok(PathBuf::from(git_dir.trim()))
}

/// Reads the working tree status with `git status --porcelain=v2 -z`.
pub fn read_status(git: &GitExecutor, root: &Path) -> GitResult<StatusSnapshot> {
    let output: CappedOutput = git.run_capped(
        root,
        [
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--untracked-files=normal",
        ],
        MAX_STATUS_BYTES,
        &[0],
    )?;
    let mut snapshot: StatusSnapshot =
        parse_porcelain_v2_capped(&output.output.stdout, output.truncated)?;
    drop(output);
    count_untracked_folders(git, root, &mut snapshot.files);
    snapshot.in_progress = in_progress(git, root)?;
    if snapshot.in_progress != InProgress::None {
        snapshot.resolved = resolved_conflicts(git, root)?;
        // Git keeps the sides of a conflict that was opened again.
        let files: &[FileStatus] = &snapshot.files;
        snapshot.resolved.retain(|path: &String| {
            !files
                .iter()
                .any(|file| file.conflicted && file.path == *path)
        });
    }
    Ok(snapshot)
}

/// Files of which Git still has the sides of a conflict that was resolved.
fn resolved_conflicts(git: &GitExecutor, root: &Path) -> GitResult<Vec<String>> {
    let output = git.run(root, ["ls-files", "--resolve-undo", "-z"], None)?;
    let mut paths: Vec<String> = Vec::new();
    for entry in output.stdout.split(|byte: &u8| *byte == 0) {
        // "<mode> <oid> <stage>\t<path>", an entry for each side.
        let Some(tab) = entry.iter().position(|byte: &u8| *byte == b'\t') else {
            continue;
        };
        let path: String = String::from_utf8_lossy(&entry[tab + 1..]).into_owned();
        if paths.last() != Some(&path) {
            paths.push(path);
        }
    }
    Ok(paths)
}

/// Lists untracked files inside a collapsed untracked directory (`dir_path`),
/// respecting `.gitignore` and capped at `limit`.
pub fn list_untracked_directory(
    git: &GitExecutor,
    root: &Path,
    dir_path: &str,
    limit: u32,
) -> GitResult<UntrackedDirectory> {
    let trimmed: &str = dir_path.trim_end_matches('/');
    validate_relative_path(trimmed)?;
    let limit: usize = limit.clamp(1, MAX_UNTRACKED_DIR_LIST) as usize;
    let pathspec: String = format!("{trimmed}/");
    let output: CappedOutput = git.run_capped(
        root,
        [
            LITERAL,
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--",
            pathspec.as_str(),
        ],
        MAX_STATUS_BYTES,
        &[0],
    )?;
    parse_untracked_directory(&output.output.stdout, output.truncated, limit)
}

fn parse_untracked_directory(
    raw: &[u8],
    capped: bool,
    limit: usize,
) -> GitResult<UntrackedDirectory> {
    let mut files = Vec::new();
    let mut truncated = capped;
    // Keep validating the remaining records, including rename pairs, after filling the list.
    visit_porcelain_v2(raw, capped, |entry| {
        if entry.unstaged == Some(ChangeKind::Untracked) && !entry.path.ends_with('/') {
            if files.len() < limit {
                files.push(entry.path);
            } else {
                truncated = true;
            }
        }
    })?;
    Ok(UntrackedDirectory { files, truncated })
}

/// Fills in the file counts of collapsed untracked folders. Counts come from
/// `git ls-files --others --exclude-standard`, so ignored files are left out
/// and ignored directories are never walked. Output is byte-capped; a folder
/// whose count may be incomplete is marked capped. Counting is best effort:
/// if Git fails, the folders are shown without a count.
fn count_untracked_folders(git: &GitExecutor, root: &Path, files: &mut [FileStatus]) {
    let mut folders: Vec<usize> = files
        .iter()
        .enumerate()
        .filter(|(_, file)| {
            file.unstaged == Some(ChangeKind::Untracked) && file.path.ends_with('/')
        })
        .map(|(index, _)| index)
        .collect();
    if folders.is_empty() {
        return;
    }
    folders.sort_unstable_by_key(|&index| (files[index].path.as_str(), index));
    for chunk in folders.chunks(UNTRACKED_COUNT_CHUNK) {
        let mut args: Vec<&str> = vec![
            LITERAL,
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
        ];
        args.extend(chunk.iter().map(|&index| files[index].path.as_str()));
        let output: CappedOutput = match git.run_capped(root, args, MAX_STATUS_BYTES, &[0]) {
            Ok(output) => output,
            Err(error) => {
                tracing::warn!(%error, "could not count untracked folder contents");
                continue;
            }
        };
        let mut counts: Vec<u32> = vec![0; chunk.len()];
        let mut entries = output.output.stdout.split(|byte: &u8| *byte == 0);
        if output.truncated {
            // The last entry may be cut off mid-path.
            let _ = entries.next_back();
        }
        for entry in entries.filter(|entry: &&[u8]| !entry.is_empty()) {
            let entry: std::borrow::Cow<'_, str> = String::from_utf8_lossy(entry);
            // Folders are disjoint and sorted: the owner is the last one <= entry.
            let owner: usize =
                chunk.partition_point(|&index| files[index].path.as_str() <= entry.as_ref());
            if let Some(index) = owner.checked_sub(1)
                && entry.starts_with(files[chunk[index]].path.as_str())
            {
                counts[index] = counts[index].saturating_add(1);
            }
        }
        for (file_index, count) in chunk.iter().zip(counts) {
            let file: &mut FileStatus = &mut files[*file_index];
            file.untracked_count = Some(count.min(UNTRACKED_DIR_COUNT_CAP));
            file.untracked_count_capped = output.truncated || count >= UNTRACKED_DIR_COUNT_CAP;
        }
    }
}

/// Parses NUL-separated porcelain v2 status output.
pub fn parse_porcelain_v2(raw: &[u8]) -> GitResult<StatusSnapshot> {
    parse_porcelain_v2_capped(raw, false)
}

fn parse_porcelain_v2_capped(raw: &[u8], truncated: bool) -> GitResult<StatusSnapshot> {
    let mut files = Vec::new();
    let branch = visit_porcelain_v2(raw, truncated, |entry| files.push(entry))?;
    Ok(StatusSnapshot {
        branch,
        files,
        truncated,
        ..StatusSnapshot::default()
    })
}

/// Deliver one entry at a time so a directory listing never needs a full status snapshot.
fn visit_porcelain_v2(
    raw: &[u8],
    truncated: bool,
    mut visit: impl FnMut(FileStatus),
) -> GitResult<BranchStatus> {
    let raw: &[u8] = if truncated {
        match raw.iter().rposition(|byte: &u8| *byte == 0) {
            Some(last_nul) => &raw[..=last_nul],
            None => b"",
        }
    } else {
        raw
    };
    let mut branch = BranchStatus::default();
    let mut records = raw
        .split(|byte: &u8| *byte == 0)
        .filter(|record: &&[u8]| !record.is_empty())
        .map(String::from_utf8_lossy);

    while let Some(record) = records.next() {
        let record: &str = record.as_ref();
        if let Some(header) = record.strip_prefix("# ") {
            parse_branch_header(header, &mut branch)?;
            continue;
        }

        let (kind, rest) = record.split_at(record.chars().next().map_or(0, char::len_utf8));
        // Exactly one space: a file name may begin with more of them.
        let rest: &str = rest.strip_prefix(' ').unwrap_or(rest);
        match kind {
            "1" => {
                let fields: Vec<&str> = rest.splitn(8, ' ').collect();
                let path: &str = field(&fields, 7, record)?;
                visit(changed_entry(&fields, path, None));
            }
            "2" => {
                let fields: Vec<&str> = rest.splitn(9, ' ').collect();
                let path: &str = field(&fields, 8, record)?;
                let Some(original) = records.next() else {
                    if truncated {
                        break;
                    }
                    return Err(parse_error(record));
                };
                visit(changed_entry(&fields, path, Some(original.into_owned())));
            }
            "u" => {
                let fields: Vec<&str> = rest.splitn(10, ' ').collect();
                let path: &str = field(&fields, 9, record)?;
                visit(FileStatus {
                    path: path.to_owned(),
                    original_path: None,
                    staged: None,
                    unstaged: Some(ChangeKind::Unmerged),
                    conflicted: true,
                    index_id: None,
                    untracked_count: None,
                    untracked_count_capped: false,
                });
            }
            "?" => visit(FileStatus {
                path: rest.to_owned(),
                original_path: None,
                staged: None,
                unstaged: Some(ChangeKind::Untracked),
                conflicted: false,
                index_id: None,
                untracked_count: None,
                untracked_count_capped: false,
            }),
            // Ignored files are not requested; skip defensively.
            "!" => {}
            _ => return Err(parse_error(record)),
        }
    }

    Ok(branch)
}

fn parse_branch_header(header: &str, branch: &mut BranchStatus) -> GitResult<()> {
    let (key, value) = header.split_once(' ').unwrap_or((header, ""));
    match key {
        "branch.oid" => branch.oid = (value != "(initial)").then(|| value.to_owned()),
        "branch.head" => branch.head = (value != "(detached)").then(|| value.to_owned()),
        "branch.upstream" => branch.upstream = Some(value.to_owned()),
        "branch.ab" => {
            let mut parts = value.split(' ');
            let ahead: Option<u32> = parts
                .next()
                .and_then(|part: &str| part.strip_prefix('+'))
                .and_then(|n: &str| n.parse().ok());
            let behind: Option<u32> = parts
                .next()
                .and_then(|part: &str| part.strip_prefix('-'))
                .and_then(|n: &str| n.parse().ok());
            match (ahead, behind) {
                (Some(ahead), Some(behind)) => {
                    branch.ahead = ahead;
                    branch.behind = behind;
                }
                _ => return Err(parse_error(header)),
            }
        }
        // Other headers (e.g. stash count) are informational.
        _ => {}
    }
    Ok(())
}

/// `fields` starts with `<XY> <sub> <mH> <mI> <mW> <hH> <hI>` for every tracked file.
fn changed_entry(fields: &[&str], path: &str, original_path: Option<String>) -> FileStatus {
    let mut chars = fields[0].chars();
    let staged: Option<ChangeKind> = chars.next().and_then(change_kind);
    let unstaged: Option<ChangeKind> = chars.next().and_then(change_kind);
    FileStatus {
        path: path.to_owned(),
        original_path,
        staged,
        unstaged,
        conflicted: false,
        index_id: Some(format!("{} {:.12}", fields[3], fields[6])),
        untracked_count: None,
        untracked_count_capped: false,
    }
}

fn change_kind(code: char) -> Option<ChangeKind> {
    match code {
        'M' => Some(ChangeKind::Modified),
        'T' => Some(ChangeKind::TypeChanged),
        'A' => Some(ChangeKind::Added),
        'D' => Some(ChangeKind::Deleted),
        'R' => Some(ChangeKind::Renamed),
        'C' => Some(ChangeKind::Copied),
        'U' => Some(ChangeKind::Unmerged),
        _ => None,
    }
}

fn field<'a>(fields: &[&'a str], index: usize, record: &str) -> GitResult<&'a str> {
    fields
        .get(index)
        .copied()
        .ok_or_else(|| parse_error(record))
}

fn parse_error(record: &str) -> GitError {
    GitError::Parse {
        command: "status".to_owned(),
        detail: format!("unrecognized record: {record}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_headers_and_entries() {
        let raw: Vec<u8> = [
            "# branch.oid 1234abcd",
            "# branch.head main",
            "# branch.upstream origin/main",
            "# branch.ab +2 -1",
            "1 .M N... 100644 100644 100644 aaa aaa src/lib.rs",
            "1 A. N... 000000 100644 100644 000 bbb new file.txt",
            "2 R. N... 100644 100644 100644 ccc ccc R100 renamed.rs",
            "old.rs",
            "u UU N... 100644 100644 100644 100644 d1 d2 d3 conflict.txt",
            "? untracked/été.md",
        ]
        .join("\0")
        .into_bytes();
        let snapshot: StatusSnapshot = parse_porcelain_v2(&raw).expect("parses");

        assert_eq!(snapshot.branch.head.as_deref(), Some("main"));
        assert_eq!(snapshot.branch.oid.as_deref(), Some("1234abcd"));
        assert_eq!(snapshot.branch.upstream.as_deref(), Some("origin/main"));
        assert_eq!((snapshot.branch.ahead, snapshot.branch.behind), (2, 1));
        assert_eq!(snapshot.files.len(), 5);

        assert_eq!(snapshot.files[0].unstaged, Some(ChangeKind::Modified));
        assert_eq!(snapshot.files[0].staged, None);
        assert_eq!(snapshot.files[0].index_id.as_deref(), Some("100644 aaa"));
        assert_eq!(snapshot.files[1].path, "new file.txt");
        assert_eq!(snapshot.files[1].staged, Some(ChangeKind::Added));
        assert_eq!(snapshot.files[2].original_path.as_deref(), Some("old.rs"));
        assert_eq!(snapshot.files[2].staged, Some(ChangeKind::Renamed));
        assert_eq!(snapshot.files[2].index_id.as_deref(), Some("100644 ccc"));
        assert!(snapshot.files[3].conflicted);
        assert_eq!(snapshot.files[4].path, "untracked/été.md");
    }

    #[test]
    fn handles_initial_and_detached_states() {
        let initial: StatusSnapshot =
            parse_porcelain_v2(b"# branch.oid (initial)\0# branch.head main\0").expect("parses");
        assert_eq!(initial.branch.oid, None);
        assert_eq!(initial.branch.head.as_deref(), Some("main"));

        let detached: StatusSnapshot =
            parse_porcelain_v2(b"# branch.oid abc\0# branch.head (detached)\0").expect("parses");
        assert_eq!(detached.branch.head, None);
    }

    #[test]
    fn listing_limits_only_complete_untracked_files_and_validates_the_rest() {
        let raw = b"? dir/ a\0! dir/ignored\0? dir/sub/\0\
                    2 R. N... 100644 100644 100644 aaa bbb R100 dir/new\0? dir/old\0\
                    ? dir/b\0";
        let exact = parse_untracked_directory(raw, false, 2).expect("exact limit");
        assert_eq!(exact.files, ["dir/ a", "dir/b"]);
        assert!(!exact.truncated);
        let short = parse_untracked_directory(raw, false, 1).expect("extra file");
        assert_eq!(short.files, ["dir/ a"]);
        assert!(short.truncated);
        assert!(parse_untracked_directory(b"? a\0? b\0x bad\0", false, 1).is_err());
    }

    #[test]
    fn capped_listing_omits_partial_paths_and_incomplete_renames() {
        let raw = b"? dir/a\x002 R. N... 100644 100644 100644 aaa bbb R100 dir/new\0dir/ol";
        let listing = parse_untracked_directory(raw, true, 10).expect("capped rename");
        assert_eq!(listing.files, ["dir/a"]);
        assert!(listing.truncated);
        let partial = parse_untracked_directory(b"? dir/cut", true, 10).expect("cut path");
        assert!(partial.files.is_empty());
        assert!(partial.truncated);
    }

    #[test]
    fn rejects_unknown_record_types() {
        assert!(parse_porcelain_v2(b"x what\0").is_err());
    }
}
