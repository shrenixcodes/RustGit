//! Stash entries, identified by commit id rather than the shifting `stash@{n}`.

use std::collections::HashSet;
use std::path::Path;

use serde::Serialize;

use crate::diff::FileDiff;
use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::history::{tree_file_diff, validate_revision};
use crate::index::ensure_nothing_in_the_way;
use crate::integrate::{IntegrationOutcome, IntegrationResult};
use crate::refs::classify_overwrite;
use crate::status::{ChangeKind, FileStatus, StatusSnapshot, read_status};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    pub index: usize,
    pub oid: String,
    pub message: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashFile {
    pub path: String,
    pub kind: ChangeKind,
    pub untracked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashDetails {
    pub files: Vec<StashFile>,
}

pub fn list_stashes(git: &GitExecutor, root: &Path) -> GitResult<Vec<StashEntry>> {
    let output: std::process::Output = git.run(
        root,
        ["stash", "list", "-z", "--format=%H%x1f%ct%x1f%gs"],
        None,
    )?;
    output
        .stdout
        .split(|byte: &u8| *byte == 0)
        .filter(|record: &&[u8]| !record.is_empty())
        .enumerate()
        .map(|(index, record)| {
            let text: String = String::from_utf8_lossy(record).into_owned();
            let fields: Vec<&str> = text.trim_start_matches('\n').splitn(3, '\u{1f}').collect();
            match fields.as_slice() {
                [oid, time, message] => Ok(StashEntry {
                    index,
                    oid: (*oid).to_owned(),
                    message: (*message).to_owned(),
                    created_at: time.parse().unwrap_or(0),
                }),
                _ => Err(GitError::Parse {
                    command: "stash list".to_owned(),
                    detail: format!("unexpected record: {text}"),
                }),
            }
        })
        .collect()
}

/// Current `stash@{n}` for a stash commit, or `stale_diff` if it is gone.
fn stash_ref(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<String> {
    validate_revision(oid)?;
    list_stashes(git, root)?
        .into_iter()
        .find(|entry: &StashEntry| entry.oid == oid)
        .map(|entry: StashEntry| format!("stash@{{{}}}", entry.index))
        .ok_or_else(|| GitError::StaleDiff(format!("stash {oid} no longer exists")))
}

pub fn create_stash(
    git: &GitExecutor,
    root: &Path,
    message: Option<&str>,
    include_untracked: bool,
) -> GitResult<StatusSnapshot> {
    // A stash brings back every deleted file, and the old name of a moved one.
    // With new files it would keep what is in the way, but could not be applied.
    let changes: StatusSnapshot = read_status(git, root)?;
    let deleted = changes.files.iter().filter_map(|file: &FileStatus| {
        if file.staged == Some(ChangeKind::Renamed) {
            return file.original_path.as_deref().map(Path::new);
        }
        [file.staged, file.unstaged]
            .contains(&Some(ChangeKind::Deleted))
            .then_some(Path::new(&file.path))
    });
    ensure_nothing_in_the_way(root, deleted, &HashSet::new())?;
    let before: usize = list_stashes(git, root)?.len();
    let mut args: Vec<&str> = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if let Some(message) = message.filter(|message: &&str| !message.trim().is_empty()) {
        args.extend(["--message", message]);
    }
    git.run(root, args, None)?;
    if list_stashes(git, root)?.len() == before {
        return Err(GitError::InvalidRequest(
            "There are no changes to stash.".to_owned(),
        ));
    }
    read_status(git, root)
}

/// Applies (or pops) a stash, with what was staged in it staged again.
/// Conflicts are an outcome; a popped stash is kept by Git when its application
/// conflicts. It is also kept, with a `reason`, when what was staged in it finds
/// no place: that can be a version which is in no file.
pub fn apply_stash(
    git: &GitExecutor,
    root: &Path,
    oid: &str,
    pop: bool,
) -> GitResult<IntegrationResult> {
    let reference: String = stash_ref(git, root, oid)?;
    let mut command: &str = if pop { "pop" } else { "apply" };
    let run = |command: &str, option: Option<&str>| {
        let args = ["stash", command]
            .into_iter()
            .chain(option)
            .chain([reference.as_str()]);
        git.run_unchecked(root, args, None)
    };
    let mut done: Option<std::process::Output> = None;
    let mut reason: Option<String> = None;
    if has_staged_part(git, root, oid)? {
        // Git forgets what is staged now when it stops half way with --index.
        let nothing_staged: bool = read_status(git, root)?
            .files
            .iter()
            .all(|file: &FileStatus| file.staged.is_none());
        if nothing_staged {
            // Git says this before it changes anything.
            let fits = |output: &std::process::Output| {
                !String::from_utf8_lossy(&output.stderr).contains("Try without --index")
            };
            done = Some(run(command, Some("--index"))?).filter(fits);
        }
        if done.is_none() {
            command = "apply";
            reason = Some("What was staged in it is not staged again.".to_owned());
        }
    }
    let output: std::process::Output = match done {
        Some(output) => output,
        None => run(command, None)?,
    };
    let status: StatusSnapshot = read_status(git, root)?;
    let conflicted: Vec<String> = status
        .files
        .iter()
        .filter(|file: &&FileStatus| file.conflicted)
        .map(|file: &FileStatus| file.path.clone())
        .collect();
    if output.status.success() {
        return Ok(IntegrationResult {
            outcome: IntegrationOutcome::Completed,
            conflicted,
            reason,
            status,
        });
    }
    if !conflicted.is_empty() {
        return Ok(IntegrationResult {
            outcome: IntegrationOutcome::Conflicts,
            conflicted,
            reason: None,
            status,
        });
    }
    Err(classify_overwrite(GitError::CommandFailed {
        command: format!("stash {command}"),
        exit_code: output.status.code(),
        stderr: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
    }))
}

/// Destructive: the stash's changes are lost unless applied elsewhere.
pub fn drop_stash(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<Vec<StashEntry>> {
    let reference: String = stash_ref(git, root, oid)?;
    git.run(root, ["stash", "drop", &reference], None)?;
    list_stashes(git, root)
}

fn has_staged_part(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<bool> {
    let output: std::process::Output = git.run_unchecked(
        root,
        [
            "diff-tree",
            "--quiet",
            &format!("{oid}^1"),
            &format!("{oid}^2"),
        ],
        None,
    )?;
    Ok(!output.status.success())
}

fn has_untracked_part(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<bool> {
    let output: std::process::Output = git.run_unchecked(
        root,
        ["rev-parse", "--verify", "--quiet", &format!("{oid}^3")],
        None,
    )?;
    Ok(output.status.success())
}

pub fn stash_details(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<StashDetails> {
    stash_ref(git, root, oid)?;
    let base: String = format!("{oid}^1");
    let tracked: std::process::Output = git.run(
        root,
        [
            "diff",
            "-z",
            "--name-status",
            "--find-renames",
            &base,
            oid,
            "--",
        ],
        None,
    )?;
    let mut files: Vec<StashFile> = Vec::new();
    let mut fields = tracked
        .stdout
        .split(|byte: &u8| *byte == 0)
        .map(|field: &[u8]| String::from_utf8_lossy(field).into_owned());
    while let Some(status) = fields.next() {
        if status.is_empty() {
            continue;
        }
        let kind: ChangeKind = match status.chars().next() {
            Some('A') => ChangeKind::Added,
            Some('D') => ChangeKind::Deleted,
            Some('R') => {
                // Skip the original path of a rename.
                fields.next();
                ChangeKind::Renamed
            }
            Some('T') => ChangeKind::TypeChanged,
            _ => ChangeKind::Modified,
        };
        if let Some(path) = fields.next() {
            files.push(StashFile {
                path,
                kind,
                untracked: false,
            });
        }
    }
    if has_untracked_part(git, root, oid)? {
        let untracked: std::process::Output = git.run(
            root,
            ["ls-tree", "-r", "-z", "--name-only", &format!("{oid}^3")],
            None,
        )?;
        files.extend(
            untracked
                .stdout
                .split(|byte: &u8| *byte == 0)
                .filter(|path: &&[u8]| !path.is_empty())
                .map(|path: &[u8]| StashFile {
                    path: String::from_utf8_lossy(path).into_owned(),
                    kind: ChangeKind::Untracked,
                    untracked: true,
                }),
        );
    }
    Ok(StashDetails { files })
}

pub fn stash_file_diff(
    git: &GitExecutor,
    root: &Path,
    oid: &str,
    path: &str,
    context_lines: u32,
) -> GitResult<FileDiff> {
    let details: StashDetails = stash_details(git, root, oid)?;
    let file: &StashFile = details
        .files
        .iter()
        .find(|file: &&StashFile| file.path == path)
        .ok_or_else(|| GitError::InvalidRequest(format!("'{path}' is not in this stash.")))?;
    if file.untracked {
        tree_file_diff(
            git,
            root,
            None,
            &format!("{oid}^3"),
            path,
            None,
            context_lines,
        )
    } else {
        tree_file_diff(
            git,
            root,
            Some(&format!("{oid}^1")),
            oid,
            path,
            None,
            context_lines,
        )
    }
}
