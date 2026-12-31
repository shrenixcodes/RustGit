//! Merge, rebase, cherry-pick and revert, their continuation/abort, and
//! conflict resolution. Conflicts are an outcome, not an error.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::ErrorKind;
use std::path::Path;
use std::process::Output;

use serde::{Deserialize, Serialize};

use crate::diff::MAX_DIFF_BYTES;
use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::history::validate_revision;
use crate::index::{UnmergedEntry, unmerged_entries};
use crate::pathspec::validate_relative_path;
use crate::refs::{branch_first, checked_out_branch, classify_overwrite};
use crate::status::{ChangeKind, FileStatus, InProgress, StatusSnapshot, in_progress, read_status};

/// Commit messages use Git's defaults; no editor may open in a GUI process.
const NO_EDITOR: [&str; 2] = ["-c", "core.editor=true"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegrationOutcome {
    UpToDate,
    FastForward,
    Completed,
    Conflicts,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationResult {
    pub outcome: IntegrationOutcome,
    pub conflicted: Vec<String>,
    /// The last words of Git when it stopped although no file has conflicts:
    /// what a hook has to say, or which new files are in the way of a step.
    pub reason: Option<String>,
    pub status: StatusSnapshot,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeStrategy {
    Default,
    NoFf,
    FfOnly,
}

fn ensure_idle(git: &GitExecutor, root: &Path) -> GitResult<()> {
    match in_progress(git, root)? {
        InProgress::None => Ok(()),
        other => Err(GitError::OperationInProgress(other.describe().to_owned())),
    }
}

/// Interprets the result of a command that may stop with conflicts.
fn finish(
    git: &GitExecutor,
    root: &Path,
    args: &[String],
    output: Output,
) -> GitResult<IntegrationResult> {
    let status: StatusSnapshot = read_status(git, root)?;
    let conflicted: Vec<String> = status
        .files
        .iter()
        .filter(|file: &&FileStatus| file.conflicted)
        .map(|file: &FileStatus| file.path.clone())
        .collect();
    let stdout: String = String::from_utf8_lossy(&output.stdout).into_owned();

    if output.status.success() {
        // Not "[main 1a2b3c4] Keep it up to date", the new commit, nor " Fast-forward.md | 2 +-".
        let says = |text: &str| {
            stdout
                .lines()
                .any(|line: &str| !line.starts_with(['[', ' ']) && line.contains(text))
        };
        let outcome: IntegrationOutcome = if says("up to date") {
            IntegrationOutcome::UpToDate
        } else if says("Fast-forward") {
            IntegrationOutcome::FastForward
        } else {
            IntegrationOutcome::Completed
        };
        return Ok(IntegrationResult {
            outcome,
            conflicted,
            reason: None,
            status,
        });
    }
    let stderr: String = String::from_utf8_lossy(&output.stderr).trim().to_owned();
    let said: String = if stderr.is_empty() {
        stdout.trim().to_owned()
    } else {
        stderr
    };
    // Stopped part-way: Git left the operation in progress for the user.
    if status.in_progress != InProgress::None {
        return Ok(IntegrationResult {
            outcome: IntegrationOutcome::Conflicts,
            reason: conflicted
                .is_empty()
                .then(|| last_words(&said))
                .filter(|reason: &String| !reason.is_empty()),
            conflicted,
            status,
        });
    }
    let rebasing: bool = args.iter().any(|arg: &String| arg == "rebase");
    let refused: GitError = classify_overwrite(GitError::CommandFailed {
        command: args.join(" "),
        exit_code: output.status.code(),
        stderr: said,
    });
    Err(match refused {
        // Git does not name them: every change for a rebase, otherwise what is staged.
        GitError::WouldOverwriteChanges(paths) if paths.is_empty() => {
            let in_the_way = status.files.into_iter().filter(|file: &FileStatus| {
                file.staged.is_some()
                    || (rebasing
                        && file
                            .unstaged
                            .is_some_and(|kind: ChangeKind| kind != ChangeKind::Untracked))
            });
            GitError::WouldOverwriteChanges(in_the_way.map(|file: FileStatus| file.path).collect())
        }
        other => other,
    })
}

/// The end of what Git said, where a hook puts what matters, without the
/// advice for the command line. The list of Git commands has all of it.
fn last_words(said: &str) -> String {
    const ENOUGH: usize = 240;
    let mut length: usize = 0;
    let mut lines: Vec<&str> = Vec::new();
    for line in said.lines().rev().map(str::trim) {
        if line.is_empty() || line.starts_with("hint:") {
            continue;
        }
        length += line.chars().count();
        if length > ENOUGH && !lines.is_empty() {
            lines.push("…");
            break;
        }
        lines.push(line);
    }
    lines.reverse();
    lines.join("\n")
}

fn run_integration(
    git: &GitExecutor,
    root: &Path,
    args: Vec<String>,
) -> GitResult<IntegrationResult> {
    let output: Output = git.run_unchecked(root, &args, None)?;
    finish(git, root, &args, output)
}

fn owned(parts: &[&str]) -> Vec<String> {
    parts.iter().map(|part: &&str| (*part).to_owned()).collect()
}

/// Git stops a cherry-pick or revert at a commit whose changes are all there
/// already. The index is clean at the start of each step, so nothing staged
/// and nothing in conflict means exactly that.
fn stopped_at_nothing(result: &IntegrationResult) -> bool {
    matches!(
        result.status.in_progress,
        InProgress::CherryPicking | InProgress::Reverting
    ) && result
        .status
        .files
        .iter()
        .all(|file: &FileStatus| !file.conflicted && file.staged.is_none())
}

/// Goes on past the steps that would change nothing: they need no decision.
/// The outcome is `UpToDate` when none of the `steps` left a commit. Changes
/// that are not staged stay in the files.
fn drop_empty_steps(
    git: &GitExecutor,
    root: &Path,
    steps: usize,
    mut result: IntegrationResult,
) -> GitResult<IntegrationResult> {
    let mut dropped: usize = 0;
    while dropped < steps && stopped_at_nothing(&result) {
        result = skip_operation(git, root)?;
        dropped += 1;
    }
    if dropped == steps && result.outcome == IntegrationOutcome::Completed {
        result.outcome = IntegrationOutcome::UpToDate;
    }
    Ok(result)
}

pub fn merge_branch(
    git: &GitExecutor,
    root: &Path,
    source: &str,
    strategy: MergeStrategy,
) -> GitResult<IntegrationResult> {
    validate_revision(source)?;
    ensure_idle(git, root)?;
    let source: String = branch_first(git, root, source)?;
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.extend(owned(&["merge", "--no-edit"]));
    match strategy {
        MergeStrategy::Default => {}
        MergeStrategy::NoFf => args.push("--no-ff".to_owned()),
        MergeStrategy::FfOnly => args.push("--ff-only".to_owned()),
    }
    args.push(source);
    run_integration(git, root, args).map_err(|error: GitError| match error {
        GitError::CommandFailed { ref stderr, .. }
            if strategy == MergeStrategy::FfOnly
                && stderr.contains("Not possible to fast-forward") =>
        {
            GitError::Diverged
        }
        other => other,
    })
}

/// Non-interactive rebase of the current branch onto `onto`.
pub fn rebase_branch(git: &GitExecutor, root: &Path, onto: &str) -> GitResult<IntegrationResult> {
    validate_revision(onto)?;
    ensure_idle(git, root)?;
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.push("rebase".to_owned());
    args.push(branch_first(git, root, onto)?);
    run_integration(git, root, args)
}

/// Rebases the current branch onto its upstream. Without a name Git also looks
/// up where the branch once left the upstream, so that commits which were
/// removed there since are not brought back.
pub(crate) fn rebase_onto_upstream(git: &GitExecutor, root: &Path) -> GitResult<IntegrationResult> {
    ensure_idle(git, root)?;
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.push("rebase".to_owned());
    run_integration(git, root, args)
}

pub fn cherry_pick(
    git: &GitExecutor,
    root: &Path,
    oids: &[String],
) -> GitResult<IntegrationResult> {
    if oids.is_empty() {
        return Err(GitError::InvalidRequest(
            "No commits are chosen.".to_owned(),
        ));
    }
    for oid in oids {
        validate_revision(oid)?;
    }
    ensure_idle(git, root)?;
    let mut merge_commits: usize = 0;
    for oid in oids {
        let parents: String = git.run_text(
            root,
            ["log", "-1", "--format=%P", "--end-of-options", oid, "--"],
        )?;
        if parents.split_whitespace().count() > 1 {
            merge_commits += 1;
        }
    }
    if merge_commits > 0 && oids.len() > 1 {
        return Err(GitError::InvalidRequest(
            "A merge commit can only be cherry-picked on its own.".to_owned(),
        ));
    }
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.push("cherry-pick".to_owned());
    if merge_commits > 0 {
        // Replay the changes the merge brought in relative to its first parent.
        args.extend(owned(&["-m", "1"]));
    }
    args.extend(oids.iter().cloned());
    let result: IntegrationResult = run_integration(git, root, args)?;
    drop_empty_steps(git, root, oids.len(), result)
}

pub fn revert_commit(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<IntegrationResult> {
    validate_revision(oid)?;
    ensure_idle(git, root)?;
    let parents: String = git.run_text(
        root,
        ["log", "-1", "--format=%P", "--end-of-options", oid, "--"],
    )?;
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.extend(owned(&["revert", "--no-edit"]));
    if parents.split_whitespace().count() > 1 {
        // Reverting a merge: undo the changes it brought relative to the mainline.
        args.extend(owned(&["-m", "1"]));
    }
    args.push(oid.to_owned());
    let output: Output = git.run_unchecked(root, &args, None)?;
    // A revert that would change nothing is over at once: Git only prints the
    // status then, the way `git commit` does.
    if output.status.code() == Some(1) && output.stderr.is_empty() {
        let status: StatusSnapshot = read_status(git, root)?;
        if status.in_progress == InProgress::None {
            return Ok(IntegrationResult {
                outcome: IntegrationOutcome::UpToDate,
                conflicted: Vec::new(),
                reason: None,
                status,
            });
        }
    }
    let result: IntegrationResult = finish(git, root, &args, output)?;
    drop_empty_steps(git, root, 1, result)
}

/// Refuses to write through a symlink at the target or any parent below `root`.
fn ensure_no_symlink(root: &Path, target: &Path) -> GitResult<()> {
    let mut current = target;
    while current != root {
        if let Ok(meta) = std::fs::symlink_metadata(current)
            && meta.file_type().is_symlink()
        {
            return Err(GitError::InvalidRequest(
                "The way to this file leads through a symbolic link, so nothing was written."
                    .to_owned(),
            ));
        }
        match current.parent() {
            Some(parent) => current = parent,
            None => break,
        }
    }
    Ok(())
}

/// Continues the in-progress merge, rebase, cherry-pick or revert.
pub fn continue_operation(git: &GitExecutor, root: &Path) -> GitResult<IntegrationResult> {
    let mut args: Vec<String> = owned(&NO_EDITOR);
    match in_progress(git, root)? {
        InProgress::None => {
            return Err(GitError::InvalidRequest(
                "No merge, rebase, cherry-pick or revert is under way.".to_owned(),
            ));
        }
        InProgress::Merging => args.extend(owned(&["commit", "--no-edit"])),
        InProgress::Rebasing => args.extend(owned(&["rebase", "--continue"])),
        InProgress::CherryPicking => args.extend(owned(&["cherry-pick", "--continue"])),
        InProgress::Reverting => args.extend(owned(&["revert", "--continue"])),
    }
    run_integration(git, root, args)
}

/// Skips the current step of an in-progress rebase, cherry-pick or revert,
/// for example when resolving its conflicts left nothing to commit. A merge
/// has no steps to skip.
pub fn skip_operation(git: &GitExecutor, root: &Path) -> GitResult<IntegrationResult> {
    let command: &str = match in_progress(git, root)? {
        InProgress::None => {
            return Err(GitError::InvalidRequest(
                "No merge, rebase, cherry-pick or revert is under way.".to_owned(),
            ));
        }
        InProgress::Merging => {
            return Err(GitError::InvalidRequest(
                "A merge has no steps to skip. Continue or abort it.".to_owned(),
            ));
        }
        InProgress::Rebasing => "rebase",
        InProgress::CherryPicking => "cherry-pick",
        InProgress::Reverting => "revert",
    };
    let mut args: Vec<String> = owned(&NO_EDITOR);
    args.extend(owned(&[command, "--skip"]));
    run_integration(git, root, args)
}

/// Aborts the in-progress operation and restores the pre-operation state.
pub fn abort_operation(git: &GitExecutor, root: &Path) -> GitResult<StatusSnapshot> {
    let command: &str = match in_progress(git, root)? {
        InProgress::None => {
            return Err(GitError::InvalidRequest(
                "No merge, rebase, cherry-pick or revert is under way.".to_owned(),
            ));
        }
        InProgress::Merging => "merge",
        InProgress::Rebasing => "rebase",
        InProgress::CherryPicking => "cherry-pick",
        InProgress::Reverting => "revert",
    };
    git.run(root, [command, "--abort"], None)?;
    read_status(git, root)
}

/// How the text of a conflicted file was read, and has to be written again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextEncoding {
    Utf8,
    /// The file is not UTF-8. Each byte stands for one Windows-1252 character,
    /// so Western text is readable, and text in any other encoding that nobody
    /// edits still goes back to disk byte for byte.
    Bytes,
}

/// Windows-1252 for the bytes 0x80 to 0x9F; every other byte is the character
/// with the same number. Like in browsers, the five unused ones map to
/// themselves, so that no two bytes share a character.
const WINDOWS_1252: [char; 32] = [
    '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}',
    '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{2dc}', '\u{2122}', '\u{161}', '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
];

impl TextEncoding {
    fn of<'a>(contents: impl IntoIterator<Item = &'a Vec<u8>>) -> Self {
        let utf8: bool = contents
            .into_iter()
            .all(|content: &Vec<u8>| std::str::from_utf8(content).is_ok());
        if utf8 { Self::Utf8 } else { Self::Bytes }
    }

    fn decode(self, content: &[u8]) -> String {
        match self {
            Self::Utf8 => String::from_utf8_lossy(content).into_owned(),
            Self::Bytes => content
                .iter()
                .map(|&byte: &u8| match byte {
                    0x80..=0x9f => WINDOWS_1252[usize::from(byte - 0x80)],
                    _ => char::from(byte),
                })
                .collect(),
        }
    }

    fn encode(self, text: &str) -> GitResult<Vec<u8>> {
        if self == Self::Utf8 {
            return Ok(text.as_bytes().to_owned());
        }
        text.chars()
            .map(|character: char| {
                let special: Option<usize> =
                    WINDOWS_1252.iter().position(|known| *known == character);
                match (special, u8::try_from(character)) {
                    (Some(index), _) => Ok(0x80 + u8::try_from(index).unwrap_or(0)),
                    (None, Ok(byte)) => Ok(byte),
                    (None, Err(_)) => Err(GitError::InvalidRequest(format!(
                        "This file is not UTF-8, so '{character}' cannot be written to it. \
                         Edit the file in your editor instead."
                    ))),
                }
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictVersions {
    /// Texts are `None` for binary and very large files.
    pub base: Option<String>,
    pub ours: Option<String>,
    pub theirs: Option<String>,
    pub working: String,
    /// Size of a side in bytes. `None`: that side deleted the file.
    pub ours_size: Option<u64>,
    pub theirs_size: Option<u64>,
    pub encoding: TextEncoding,
    /// Names the content of the file on disk. A resolution sends it back, so
    /// it can never replace content the user was not shown.
    pub working_id: String,
    pub ours_label: String,
    pub theirs_label: String,
    pub binary: bool,
    pub too_large: bool,
}

enum WorkingFile {
    Missing,
    Content(Vec<u8>),
    /// Size and mtime avoid reading multi-hundred-MiB files while still detecting changes.
    TooLarge(u64, Option<std::time::SystemTime>),
    /// Symlinks are never followed or read; the link target is hashed for staleness checks.
    Symlink(Option<std::path::PathBuf>),
}

enum StageBlob {
    Content(Vec<u8>),
    TooLarge(u64),
}

impl StageBlob {
    fn size(&self) -> u64 {
        match self {
            Self::Content(bytes) => bytes.len() as u64,
            Self::TooLarge(size) => *size,
        }
    }
}

/// Inspects the conflicted file on disk via `symlink_metadata` before reading it,
/// skipping symlinks and files larger than `MAX_DIFF_BYTES`.
fn read_working_file(root: &Path, path: &str) -> GitResult<WorkingFile> {
    let target = root.join(path);
    let meta: std::fs::Metadata = match std::fs::symlink_metadata(&target) {
        Ok(meta) => meta,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(WorkingFile::Missing),
        Err(error) => return Err(error.into()),
    };
    if meta.file_type().is_symlink() {
        return Ok(WorkingFile::Symlink(std::fs::read_link(&target).ok()));
    }
    if meta.is_dir() {
        return Ok(WorkingFile::Missing);
    }
    if meta.len() > MAX_DIFF_BYTES as u64 {
        return Ok(WorkingFile::TooLarge(meta.len(), meta.modified().ok()));
    }
    match std::fs::read(&target) {
        Ok(content) => Ok(WorkingFile::Content(content)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(WorkingFile::Missing),
        // For example locked by an editor. An empty text would be a lie that
        // could be saved over the file.
        Err(error) => Err(error.into()),
    }
}

fn working_id(working: &WorkingFile) -> String {
    let mut hasher: DefaultHasher = DefaultHasher::new();
    match working {
        WorkingFile::Missing => 0u8.hash(&mut hasher),
        WorkingFile::Content(content) => {
            1u8.hash(&mut hasher);
            content.hash(&mut hasher);
        }
        WorkingFile::TooLarge(size, modified) => {
            2u8.hash(&mut hasher);
            size.hash(&mut hasher);
            modified.hash(&mut hasher);
        }
        WorkingFile::Symlink(target) => {
            3u8.hash(&mut hasher);
            target.hash(&mut hasher);
        }
    }
    format!("{:016x}", hasher.finish())
}

pub fn conflict_versions(
    git: &GitExecutor,
    root: &Path,
    path: &str,
) -> GitResult<ConflictVersions> {
    validate_relative_path(path)?;
    let entries: Vec<UnmergedEntry> = unmerged_entries(git, root, Some(path))?;
    if entries.is_empty() {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' has no conflict."
        )));
    }
    let stage = |number: u8| -> GitResult<Option<StageBlob>> {
        let Some(entry) = entries.iter().find(|entry| entry.stage == number) else {
            return Ok(None);
        };
        // Check blob size before reading so huge conflicted blobs do not exhaust RAM.
        let size_text: String = git.run_text(root, ["cat-file", "-s", &entry.oid])?;
        let size: u64 = size_text.trim().parse().map_err(|_| GitError::Parse {
            command: "cat-file -s".to_owned(),
            detail: format!("invalid blob size: {}", size_text.trim()),
        })?;
        if size > MAX_DIFF_BYTES as u64 {
            return Ok(Some(StageBlob::TooLarge(size)));
        }
        Ok(Some(StageBlob::Content(
            git.run(root, ["cat-file", "blob", &entry.oid], None)?
                .stdout,
        )))
    };
    let base: Option<StageBlob> = stage(1)?;
    let ours: Option<StageBlob> = stage(2)?;
    let theirs: Option<StageBlob> = stage(3)?;
    let working: WorkingFile = read_working_file(root, path)?;

    let content_versions = || {
        [&base, &ours, &theirs]
            .into_iter()
            .filter_map(|stage| match stage {
                Some(StageBlob::Content(bytes)) => Some(bytes),
                _ => None,
            })
            .chain(match &working {
                WorkingFile::Content(bytes) => Some(bytes),
                _ => None,
            })
    };
    let binary: bool = content_versions()
        .any(|content: &Vec<u8>| content.iter().take(8000).any(|byte: &u8| *byte == 0));
    let too_large: bool = matches!(working, WorkingFile::TooLarge(_, _))
        || [&base, &ours, &theirs]
            .into_iter()
            .any(|stage| matches!(stage, Some(StageBlob::TooLarge(_))));
    let encoding: TextEncoding = TextEncoding::of(content_versions());
    let text = |content: &Option<StageBlob>| -> Option<String> {
        if binary || too_large {
            return None;
        }
        match content {
            Some(StageBlob::Content(bytes)) => Some(encoding.decode(bytes)),
            _ => None,
        }
    };
    let working_text: String = match &working {
        WorkingFile::Content(bytes) if !binary && !too_large => encoding.decode(bytes),
        _ => String::new(),
    };
    let (ours_label, theirs_label) = labels(git, root)?;
    Ok(ConflictVersions {
        base: text(&base),
        ours: text(&ours),
        theirs: text(&theirs),
        working: working_text,
        ours_size: ours.as_ref().map(StageBlob::size),
        theirs_size: theirs.as_ref().map(StageBlob::size),
        encoding,
        working_id: working_id(&working),
        ours_label,
        theirs_label,
        binary,
        too_large,
    })
}

fn describe(git: &GitExecutor, root: &Path, revision: &str) -> String {
    git.run_text(root, ["log", "-1", "--format=%h %s", revision, "--"])
        .map(|text: String| text.trim().to_owned())
        .unwrap_or_else(|_| revision.to_owned())
}

fn labels(git: &GitExecutor, root: &Path) -> GitResult<(String, String)> {
    let branch: String = checked_out_branch(git, root)?.unwrap_or_else(|| "HEAD".to_owned());
    Ok(match in_progress(git, root)? {
        InProgress::Rebasing => (
            format!("Base being rebased onto ({})", describe(git, root, "HEAD")),
            format!(
                "Commit being replayed ({})",
                describe(git, root, "REBASE_HEAD")
            ),
        ),
        InProgress::Merging => (
            format!("Current branch ({branch})"),
            format!("Incoming ({})", describe(git, root, "MERGE_HEAD")),
        ),
        InProgress::CherryPicking => (
            format!("Current branch ({branch})"),
            format!(
                "Cherry-picked commit ({})",
                describe(git, root, "CHERRY_PICK_HEAD")
            ),
        ),
        InProgress::Reverting => (
            format!("Current branch ({branch})"),
            format!("Revert of ({})", describe(git, root, "REVERT_HEAD")),
        ),
        InProgress::None => (format!("Current branch ({branch})"), "Incoming".to_owned()),
    })
}

/// What a conflicted file becomes.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConflictResolution {
    /// This text, in the encoding `conflict_versions` read the file in.
    Text {
        content: String,
        encoding: TextEncoding,
    },
    /// One side for the whole file, which may mean that it stays deleted.
    Ours,
    Theirs,
    /// The file as it is on disk, for example merged in another program.
    OnDisk,
}

/// Resolves a conflicted file and stages it. `based_on` is the `working_id`
/// the choice was made with: when the file on disk is no longer that one,
/// nothing is written and the answer is `StaleDiff`.
pub fn resolve_conflict(
    git: &GitExecutor,
    root: &Path,
    path: &str,
    based_on: &str,
    resolution: &ConflictResolution,
) -> GitResult<StatusSnapshot> {
    validate_relative_path(path)?;
    let unmerged: Vec<UnmergedEntry> = unmerged_entries(git, root, Some(path))?;
    if unmerged.is_empty() {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' has no conflict to resolve."
        )));
    }
    let working: WorkingFile = read_working_file(root, path)?;
    if working_id(&working) != based_on {
        return Err(GitError::StaleDiff(path.to_owned()));
    }
    // Removing a file with `git rm` already records the resolution.
    let mut needs_add: bool = true;
    let mut take = |flag: &str, stage: u8| -> GitResult<()> {
        // A side without a stage deleted the file, so taking it means removing the file.
        let side_exists: bool = unmerged.iter().any(|entry| entry.stage == stage);
        needs_add = side_exists;
        let args: [&str; 5] = if side_exists {
            ["--literal-pathspecs", "checkout", flag, "--", path]
        } else {
            ["--literal-pathspecs", "rm", "--quiet", "--", path]
        };
        git.run(root, args, None)?;
        Ok(())
    };
    match resolution {
        ConflictResolution::Text { content, encoding } => {
            let content: Vec<u8> = encoding.encode(content)?;
            let target = root.join(path);
            ensure_no_symlink(root, &target)?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(target, content)?;
        }
        ConflictResolution::Ours => take("--ours", 2)?,
        ConflictResolution::Theirs => take("--theirs", 3)?,
        ConflictResolution::OnDisk if matches!(working, WorkingFile::Missing) => {
            git.run(
                root,
                [
                    "--literal-pathspecs",
                    "rm",
                    "--quiet",
                    "--cached",
                    "--",
                    path,
                ],
                None,
            )?;
            needs_add = false;
        }
        ConflictResolution::OnDisk => {}
    }
    if needs_add {
        git.run(root, ["--literal-pathspecs", "add", "--", path], None)?;
    }
    if !unmerged_entries(git, root, Some(path))?.is_empty() {
        return Err(GitError::CommandFailed {
            command: "add".to_owned(),
            exit_code: None,
            stderr: format!("'{path}' is still unmerged"),
        });
    }
    read_status(git, root)
}

/// Opens a resolved conflict again: the file goes back to how Git left it,
/// with both sides in it. Refused when the file has changes that are not
/// staged, because Git has no copy of those.
pub fn reopen_conflict(git: &GitExecutor, root: &Path, path: &str) -> GitResult<StatusSnapshot> {
    validate_relative_path(path)?;
    // Git keeps resolve-undo entries for already-reopened conflicts, so check unmerged first.
    if !unmerged_entries(git, root, Some(path))?.is_empty() {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' is already conflicted."
        )));
    }
    let sides: Vec<u8> = git
        .run(
            root,
            [
                "--literal-pathspecs",
                "ls-files",
                "--resolve-undo",
                "-z",
                "--",
                path,
            ],
            None,
        )?
        .stdout;
    // "<mode> <oid> <stage>\t<path>", an entry for each side.
    let entries: String = String::from_utf8_lossy(&sides).into_owned();
    let fields = || {
        entries
            .split('\0')
            .filter_map(|entry: &str| entry.split_once('\t'))
            .map(|(meta, _)| meta.split(' '))
    };
    let Some(oid_length) = fields().find_map(|mut meta| meta.nth(1)).map(str::len) else {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' has no resolved conflict that could be opened again."
        )));
    };
    let has = |stage: &str| fields().any(|mut meta| meta.nth(2) == Some(stage));
    let (ours, theirs): (bool, bool) = (has("2"), has("3"));
    if differs_from_index(git, root, path)? {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' was changed after its conflict was resolved. Stage or discard that first."
        )));
    }

    // Mode 0 takes the resolved file out of the index; then the sides go back in.
    let mut index: Vec<u8> = format!("0 {}\t{path}\0", "0".repeat(oid_length)).into_bytes();
    index.extend_from_slice(&sides);
    git.run(root, ["update-index", "-z", "--index-info"], Some(&index))?;
    let side: Option<&str> = match (ours, theirs) {
        // Writes the file anew, with markers.
        (true, true) => Some("--merge"),
        // The other side deleted the file.
        (true, false) => Some("--ours"),
        (false, true) => Some("--theirs"),
        (false, false) => None,
    };
    if let Some(side) = side {
        git.run(
            root,
            ["--literal-pathspecs", "checkout", side, "--", path],
            None,
        )?;
    }
    read_status(git, root)
}

/// Whether the file on disk holds something that the index does not.
fn differs_from_index(git: &GitExecutor, root: &Path, path: &str) -> GitResult<bool> {
    let staged: String = git.run_text(
        root,
        ["--literal-pathspecs", "ls-files", "--cached", "--", path],
    )?;
    if staged.is_empty() {
        return Ok(!matches!(
            read_working_file(root, path)?,
            WorkingFile::Missing
        ));
    }
    let differs: Output = git.run_unchecked(
        root,
        ["--literal-pathspecs", "diff", "--quiet", "--", path],
        None,
    )?;
    Ok(!differs.status.success())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_byte_survives_being_shown_as_text() {
        let all: Vec<u8> = (0..=255).collect();
        let text: String = TextEncoding::Bytes.decode(&all);
        assert_eq!(text.chars().count(), 256);
        assert_eq!(TextEncoding::Bytes.encode(&text).expect("encode"), all);
        // Western text reads as written, whichever of the two encodings it has.
        assert_eq!(
            TextEncoding::Bytes.decode(b"Gr\xF6\xDFe \x80 5"),
            "Gr\u{f6}\u{df}e \u{20ac} 5"
        );
        assert_eq!(
            TextEncoding::Bytes
                .encode("\u{20ac}\u{e9}")
                .expect("encode"),
            b"\x80\xE9"
        );
    }

    #[test]
    fn a_character_the_file_cannot_hold_is_refused() {
        let refused = TextEncoding::Bytes.encode("\u{65e5}");
        assert!(matches!(refused, Err(GitError::InvalidRequest(_))));
        assert_eq!(
            TextEncoding::Utf8.encode("\u{65e5}").expect("encode"),
            "\u{65e5}".as_bytes()
        );
    }

    #[test]
    fn a_missing_file_and_an_empty_one_have_different_ids() {
        assert_ne!(
            working_id(&WorkingFile::Missing),
            working_id(&WorkingFile::Content(Vec::new()))
        );
    }
}
