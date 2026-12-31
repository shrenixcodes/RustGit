//! Whole-file index and working tree operations: stage, unstage, discard.

use std::collections::HashSet;
use std::path::Path;

use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::pathspec::{nul_separated, validate_relative_paths};
use crate::status::{ChangeKind, FileStatus, StatusSnapshot, read_status};

/// Global options so paths are never interpreted as globs or pathspec magic.
const LITERAL: &str = "--literal-pathspecs";
const CLEAN_CHUNK: usize = 100;
const FROM_STDIN: [&str; 2] = ["--pathspec-from-file=-", "--pathspec-file-nul"];

/// Stages modifications, additions and deletions of the given paths.
pub fn stage_paths(git: &GitExecutor, root: &Path, paths: &[String]) -> GitResult<()> {
    validate_relative_paths(paths)?;
    git.run(
        root,
        [LITERAL, "add", "--all", FROM_STDIN[0], FROM_STDIN[1]],
        Some(&nul_separated(paths)),
    )?;
    Ok(())
}

/// Removes the given paths from the index, keeping working tree contents.
pub fn unstage_paths(git: &GitExecutor, root: &Path, paths: &[String]) -> GitResult<()> {
    validate_relative_paths(paths)?;
    let input: Vec<u8> = nul_separated(paths);
    if has_head(git, root)? {
        git.run(
            root,
            [LITERAL, "restore", "--staged", FROM_STDIN[0], FROM_STDIN[1]],
            Some(&input),
        )?;
    } else {
        // Before the first commit there is no HEAD to restore from.
        git.run(
            root,
            [
                LITERAL,
                "rm",
                // Only the index is touched, so nothing is lost when the file
                // was edited after it was staged.
                "--cached",
                "--force",
                "-r",
                "--quiet",
                "--ignore-unmatch",
                FROM_STDIN[0],
                FROM_STDIN[1],
            ],
            Some(&input),
        )?;
    }
    Ok(())
}

/// One record from `git ls-files -z --unmerged`: `<mode> <oid> <stage>\t<path>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct UnmergedEntry {
    pub(crate) oid: String,
    pub(crate) stage: u8,
    pub(crate) path: String,
}

/// Lists unmerged index entries using `-z` so special and non-ASCII paths are never C-quoted.
pub(crate) fn unmerged_entries(
    git: &GitExecutor,
    root: &Path,
    path: Option<&str>,
) -> GitResult<Vec<UnmergedEntry>> {
    let mut args: Vec<&str> = vec![LITERAL, "ls-files", "-z", "--unmerged"];
    if let Some(path) = path {
        args.extend(["--", path]);
    }
    let output: std::process::Output = git.run(root, args, None)?;
    Ok(output
        .stdout
        .split(|byte: &u8| *byte == 0)
        .filter(|record: &&[u8]| !record.is_empty())
        .filter_map(|record: &[u8]| {
            let record: String = String::from_utf8_lossy(record).into_owned();
            let (meta, path) = record.split_once('\t')?;
            let mut fields = meta.split_whitespace();
            let _mode: &str = fields.next()?;
            let oid: String = fields.next()?.to_owned();
            let stage: u8 = fields.next()?.parse().ok()?;
            Some(UnmergedEntry {
                oid,
                stage,
                path: path.to_owned(),
            })
        })
        .collect())
}

/// Stages every change in the working tree, except files with an open
/// conflict: staging one would mark it as resolved, markers included.
pub fn stage_all(git: &GitExecutor, root: &Path) -> GitResult<()> {
    let conflicted: HashSet<String> = unmerged_entries(git, root, None)?
        .into_iter()
        .map(|entry: UnmergedEntry| entry.path)
        .collect();
    if conflicted.is_empty() {
        git.run(root, ["add", "--all"], None)?;
        return Ok(());
    }
    // `git add` ignores an exclusion for conflicted files, so name the rest.
    let rest: Vec<String> = listed(git, root, &["--modified", "--others", "--exclude-standard"])?
        .into_iter()
        .filter(|path: &String| !conflicted.contains(path))
        .collect();
    if rest.is_empty() {
        return Ok(());
    }
    stage_paths(git, root, &rest)
}

fn listed(git: &GitExecutor, root: &Path, options: &[&str]) -> GitResult<Vec<String>> {
    let mut args: Vec<&str> = vec!["ls-files", "-z"];
    args.extend(options);
    let output: std::process::Output = git.run(root, args, None)?;
    Ok(output
        .stdout
        .split(|byte: &u8| *byte == 0)
        .filter(|record: &&[u8]| !record.is_empty())
        .map(|record: &[u8]| String::from_utf8_lossy(record).into_owned())
        .collect())
}

/// Unstages every staged change.
pub fn unstage_all(git: &GitExecutor, root: &Path) -> GitResult<()> {
    let staged: Vec<String> = read_status(git, root)?
        .files
        .into_iter()
        .filter(|file: &FileStatus| file.staged.is_some())
        .flat_map(|file: FileStatus| file.original_path.into_iter().chain([file.path]))
        .collect();
    if staged.is_empty() {
        return Ok(());
    }
    unstage_paths(git, root, &staged)
}

/// Discards unstaged changes: tracked files are restored from the index and
/// untracked files or directories are deleted. Staged changes are left untouched.
pub fn discard_paths(git: &GitExecutor, root: &Path, paths: &[String]) -> GitResult<()> {
    validate_relative_paths(paths)?;
    let status: StatusSnapshot = read_status(git, root)?;
    let (untracked, tracked): (Vec<String>, Vec<String>) =
        paths.iter().cloned().partition(|path: &String| {
            status.files.iter().any(|file: &FileStatus| {
                file.unstaged == Some(ChangeKind::Untracked)
                    && (&file.path == path
                        || (file.path.ends_with('/')
                            && (file.path.trim_end_matches('/') == path
                                || path.starts_with(&file.path))))
            })
        });
    if let Some(path) = untracked
        .iter()
        .find(|path: &&String| cfg!(windows) && is_cut_short(path))
    {
        return Err(GitError::InvalidRequest(format!(
            "'{path}' cannot be deleted from here: Windows ignores the dot or space at the end of a name and would delete another file instead."
        )));
    }

    if !tracked.is_empty() {
        let chosen: HashSet<&Path> = tracked.iter().map(Path::new).collect();
        let deleted = status.files.iter().filter_map(|file: &FileStatus| {
            let path: &Path = Path::new(&file.path);
            (file.unstaged == Some(ChangeKind::Deleted)
                && path.ancestors().any(|part: &Path| chosen.contains(part)))
            .then_some(path)
        });
        let given_up: HashSet<&Path> = untracked.iter().map(Path::new).collect();
        ensure_nothing_in_the_way(root, deleted, &given_up)?;
        git.run(
            root,
            [
                LITERAL,
                "restore",
                "--worktree",
                FROM_STDIN[0],
                FROM_STDIN[1],
            ],
            Some(&nul_separated(&tracked)),
        )?;
    }
    if !untracked.is_empty() {
        // `git clean -d` deletes untracked files and untracked directories, never tracked ones.
        // It has no --pathspec-from-file, so chunk to stay under OS limits.
        for chunk in untracked.chunks(CLEAN_CHUNK) {
            let mut args: Vec<&str> = vec![LITERAL, "clean", "--force", "-d", "--quiet", "--"];
            args.extend(chunk.iter().map(String::as_str));
            git.run(root, args, None)?;
        }
    }
    Ok(())
}

/// Windows opens "data" when it is asked for "data." or "data ". Only programs
/// from elsewhere, such as WSL, make files with such names.
fn is_cut_short(path: &str) -> bool {
    path.trim_end_matches('/')
        .split('/')
        .any(|name: &str| name.ends_with(['.', ' ']))
}

/// Refuses when bringing the `deleted` files back would delete something new:
/// what is in a folder that took the name of a file, or a file that took the
/// name of a folder. Git deletes both without a word, and its status does not
/// even show the first. `given_up` is what may go.
pub(crate) fn ensure_nothing_in_the_way<'a>(
    root: &Path,
    deleted: impl Iterator<Item = &'a Path>,
    given_up: &HashSet<&Path>,
) -> GitResult<()> {
    const NAMED: usize = 3;
    let mut found: Vec<String> = Vec::new();
    let mut seen: HashSet<&Path> = HashSet::new();
    for path in deleted {
        files_in(root, path, NAMED + 1, &mut found)?;
        for folder in path.ancestors().skip(1) {
            if folder.as_os_str().is_empty() || !seen.insert(folder) {
                break;
            }
            let taken: bool = std::fs::symlink_metadata(root.join(folder))
                .is_ok_and(|there: std::fs::Metadata| !there.is_dir());
            if taken && !given_up.contains(folder) {
                found.push(folder.to_string_lossy().into_owned());
            }
        }
        if found.len() > NAMED {
            break;
        }
    }
    let (files, them): (String, &str) = match found.as_slice() {
        [] => return Ok(()),
        [one] => (format!("'{one}'"), "it"),
        many => {
            let names: Vec<String> = many
                .iter()
                .take(NAMED)
                .map(|path: &String| format!("'{path}'"))
                .collect();
            let more: &str = if many.len() > NAMED { " and more" } else { "" };
            (format!("{}{more}", names.join(", ")), "them")
        }
    };
    Err(GitError::InvalidRequest(format!(
        "This would delete {files}, and Git has no copy to bring {them} back. Move {them} elsewhere first."
    )))
}

/// Adds the files below `folder` to `found` until there are `enough`. No
/// folder at that place: nothing to add.
fn files_in(root: &Path, folder: &Path, enough: usize, found: &mut Vec<String>) -> GitResult<()> {
    let is_folder: bool = std::fs::symlink_metadata(root.join(folder))
        .is_ok_and(|there: std::fs::Metadata| there.is_dir());
    if !is_folder {
        return Ok(());
    }
    for entry in std::fs::read_dir(root.join(folder))? {
        if found.len() >= enough {
            break;
        }
        let entry: std::fs::DirEntry = entry?;
        let path: std::path::PathBuf = folder.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            files_in(root, &path, enough, found)?;
        } else {
            found.push(path.to_string_lossy().replace('\\', "/"));
        }
    }
    Ok(())
}

pub(crate) fn has_head(git: &GitExecutor, root: &Path) -> GitResult<bool> {
    let output: std::process::Output =
        git.run_unchecked(root, ["rev-parse", "--verify", "--quiet", "HEAD"], None)?;
    Ok(output.status.success())
}
