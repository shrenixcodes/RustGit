//! Commit log pages, commit details and diffs of committed files.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::diff::{
    DiffSide, FileDiff, RENAME_DIFF_CAPTURE_CAP, SINGLE_DIFF_CAPTURE_CAP, file_section,
    parse_file_diff_capped, parse_numstat, unified_arg,
};
use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::pathspec::validate_relative_path;
use crate::status::ChangeKind;

const FIELD: char = '\u{1f}';
const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%s";
const MAX_PAGE: u32 = 2000;

/// What a commit has to match, all of it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct LogSearch {
    /// Words of the message, in any order. A single word that could be a
    /// commit id is looked up as one first.
    pub words: Vec<String>,
    /// Part of the author's name or email address.
    pub author: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct LogQuery {
    /// `None` walks HEAD, branches, remote branches and tags.
    pub revisions: Option<Vec<String>>,
    pub skip: u32,
    pub limit: u32,
    /// Frontier commit OIDs from the previous `LogPage::next_cursor` to resume without `--skip`.
    pub cursor: Option<Vec<String>>,
    pub search: Option<LogSearch>,
    /// Unix seconds, inclusive bounds on committer time.
    pub since: Option<i64>,
    pub until: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogCommit {
    pub oid: String,
    pub parents: Vec<String>,
    pub summary: String,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_time: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogPage {
    pub commits: Vec<LogCommit>,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<Vec<String>>,
    /// The history goes on, but this copy of the repository does not have the rest.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub shallow: bool,
}

/// Rejects revision arguments that Git could parse as options.
pub(crate) fn validate_revision(revision: &str) -> GitResult<()> {
    if revision.is_empty() || revision.starts_with('-') || revision.contains('\0') {
        return Err(GitError::InvalidRequest(format!(
            "'{revision}' cannot be the name of a commit."
        )));
    }
    Ok(())
}

/// Keeps Git's split commit-graph up to date so history walks stay fast in large repos.
pub fn refresh_commit_graph(git: &GitExecutor, root: &Path) -> GitResult<()> {
    git.run(
        root,
        [
            "commit-graph",
            "write",
            "--reachable",
            "--changed-paths",
            "--split",
        ],
        None,
    )?;
    Ok(())
}

pub fn log_page(git: &GitExecutor, root: &Path, query: &LogQuery) -> GitResult<LogPage> {
    let mut page: LogPage = read_page(git, root, query)?;
    let unfiltered: bool = query.search.is_none() && query.since.is_none() && query.until.is_none();
    if unfiltered && !page.has_more && !page.commits.is_empty() {
        page.shallow = git
            .run_text(root, ["rev-parse", "--is-shallow-repository"])
            .is_ok_and(|answer: String| answer.trim() == "true");
    }
    Ok(page)
}

fn read_page(git: &GitExecutor, root: &Path, query: &LogQuery) -> GitResult<LogPage> {
    if query.limit == 0 || query.limit > MAX_PAGE {
        return Err(GitError::InvalidRequest(format!(
            "One page holds between 1 and {MAX_PAGE} commits."
        )));
    }

    if let Some(LogSearch {
        words,
        author: None,
    }) = &query.search
        && let [word] = words.as_slice()
        && looks_like_id(word)
    {
        let found: LogPage = sha_lookup(git, root, word)?;
        if !found.commits.is_empty() {
            return Ok(found);
        }
    }

    let can_use_cursor: bool =
        query.search.is_none() && query.since.is_none() && query.until.is_none();

    if can_use_cursor && let Some(cursor) = &query.cursor {
        if cursor.is_empty() {
            return Ok(LogPage {
                commits: Vec::new(),
                has_more: false,
                next_cursor: None,
                shallow: false,
            });
        }
        return log_page_from_cursor(git, root, query.limit, cursor);
    }

    let mut args: Vec<String> = vec![
        "log".to_owned(),
        "--topo-order".to_owned(),
        "-z".to_owned(),
        LOG_FORMAT.to_owned(),
        format!("--max-count={}", query.limit + 1),
    ];
    if query.skip > 0 {
        args.push(format!("--skip={}", query.skip));
    }
    if let Some(search) = &query.search {
        args.extend(
            [
                "--regexp-ignore-case",
                "--fixed-strings",
                // Every word, not any of them.
                "--all-match",
            ]
            .map(str::to_owned),
        );
        args.extend(search.words.iter().map(|word| format!("--grep={word}")));
        if let Some(author) = &search.author {
            args.push(format!("--author={author}"));
        }
    }
    if let Some(since) = query.since {
        args.push(format!("--max-age={since}"));
    }
    if let Some(until) = query.until {
        args.push(format!("--min-age={until}"));
    }

    let mut head_oid: Option<String> = None;
    match &query.revisions {
        Some(revisions) => {
            for revision in revisions {
                validate_revision(revision)?;
            }
            args.push("--end-of-options".to_owned());
            args.extend(revisions.iter().cloned());
        }
        None => {
            args.extend(["--branches", "--remotes", "--tags"].map(str::to_owned));
            head_oid = head_commit_oid(git, root)?;
            if head_oid.is_some() {
                args.push("HEAD".to_owned());
            } else if !has_any_ref(git, root)? {
                // Unborn branch and no refs: nothing to walk.
                return Ok(LogPage {
                    commits: Vec::new(),
                    has_more: false,
                    next_cursor: None,
                    shallow: false,
                });
            }
        }
    }
    args.push("--".to_owned());

    let output: std::process::Output = git.run(root, &args, None)?;
    let mut commits: Vec<LogCommit> = parse_log(&output.stdout)?;
    let has_more: bool = commits.len() > query.limit as usize;
    commits.truncate(query.limit as usize);

    let next_cursor: Option<Vec<String>> = if has_more && can_use_cursor && query.skip == 0 {
        resolve_initial_tips(git, root, &query.revisions, head_oid.as_deref())?
            .map(|tips| next_frontier(&tips, &commits))
            .filter(|next| !next.is_empty())
    } else {
        None
    };

    Ok(LogPage {
        commits,
        has_more,
        next_cursor,
        shallow: false,
    })
}

fn log_page_from_cursor(
    git: &GitExecutor,
    root: &Path,
    limit: u32,
    cursor: &[String],
) -> GitResult<LogPage> {
    for token in cursor {
        validate_cursor_oid(token)?;
    }
    let stdin: String = cursor.join("\n");
    let max_count: String = format!("--max-count={}", limit + 1);
    let output: std::process::Output = git.run(
        root,
        [
            "log",
            "--topo-order",
            "-z",
            LOG_FORMAT,
            max_count.as_str(),
            "--stdin",
            "--",
        ],
        Some(stdin.as_bytes()),
    )?;
    let mut commits: Vec<LogCommit> = parse_log(&output.stdout)?;
    let has_more: bool = commits.len() > limit as usize;
    commits.truncate(limit as usize);
    let next_cursor: Option<Vec<String>> = has_more
        .then(|| next_frontier(cursor, &commits))
        .filter(|next| !next.is_empty());
    Ok(LogPage {
        commits,
        has_more,
        next_cursor,
        shallow: false,
    })
}

fn validate_cursor_oid(token: &str) -> GitResult<()> {
    if !(4..=64).contains(&token.len()) || !token.chars().all(|c: char| c.is_ascii_hexdigit()) {
        return Err(GitError::InvalidRequest(format!(
            "'{token}' is not the id of a commit."
        )));
    }
    Ok(())
}

fn head_commit_oid(git: &GitExecutor, root: &Path) -> GitResult<Option<String>> {
    let output: std::process::Output = git.run_unchecked(
        root,
        ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        None,
    )?;
    let oid: String = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    Ok((output.status.success() && !oid.is_empty()).then_some(oid))
}

fn resolve_initial_tips(
    git: &GitExecutor,
    root: &Path,
    revisions: &Option<Vec<String>>,
    head_oid: Option<&str>,
) -> GitResult<Option<Vec<String>>> {
    let mut tips: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push_tip = |oid: String| {
        if !oid.is_empty() && seen.insert(oid.clone()) {
            tips.push(oid);
        }
    };

    match revisions {
        Some(revs) => {
            if revs
                .iter()
                .any(|rev| rev.contains("..") || rev.starts_with('^'))
            {
                return Ok(None);
            }
            // `log_page` has already rejected option-like revisions. Do not pass
            // `--end-of-options`: `rev-parse` echoes it back as an output line.
            let mut args: Vec<String> = vec!["rev-parse".to_owned()];
            for rev in revs {
                args.push(format!("{rev}^{{commit}}"));
            }
            let output: std::process::Output = git.run(root, &args, None)?;
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let oid: &str = line.trim();
                // Only commit ids may become cursor entries.
                if validate_cursor_oid(oid).is_ok() {
                    push_tip(oid.to_owned());
                }
            }
        }
        None => {
            if let Some(oid) = head_oid {
                push_tip(oid.to_owned());
            }
            let output: std::process::Output = git.run(
                root,
                [
                    "for-each-ref",
                    "--format=%(objecttype) %(objectname) %(*objecttype) %(*objectname)",
                    "refs/heads",
                    "refs/remotes",
                    "refs/tags",
                ],
                None,
            )?;
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                let mut parts = line.split_whitespace();
                let obj_type = parts.next().unwrap_or_default();
                let obj_name = parts.next().unwrap_or_default();
                let peeled_type = parts.next().unwrap_or_default();
                let peeled_name = parts.next().unwrap_or_default();
                if peeled_type == "commit" && !peeled_name.is_empty() {
                    push_tip(peeled_name.to_owned());
                } else if obj_type == "commit" && !obj_name.is_empty() {
                    push_tip(obj_name.to_owned());
                }
            }
        }
    }

    Ok(Some(tips))
}

fn next_frontier(frontier: &[String], emitted: &[LogCommit]) -> Vec<String> {
    let emitted_set: HashSet<&str> = emitted.iter().map(|c| c.oid.as_str()).collect();
    let mut next: Vec<String> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();

    for commit in emitted {
        for parent in &commit.parents {
            let parent_id: &str = parent.as_str();
            if !emitted_set.contains(parent_id) && seen.insert(parent_id) {
                next.push(parent.clone());
            }
        }
    }
    for tip in frontier {
        let tip_id: &str = tip.as_str();
        if !emitted_set.contains(tip_id) && seen.insert(tip_id) {
            next.push(tip.clone());
        }
    }
    next
}

fn has_any_ref(git: &GitExecutor, root: &Path) -> GitResult<bool> {
    let output: std::process::Output = git.run(
        root,
        [
            "for-each-ref",
            "--count=1",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
        None,
    )?;
    Ok(!output.stdout.is_empty())
}

fn looks_like_id(word: &str) -> bool {
    (4..=64).contains(&word.len()) && word.chars().all(|c: char| c.is_ascii_hexdigit())
}

/// The commit whose id begins with `prefix`; no commits when there is none.
fn sha_lookup(git: &GitExecutor, root: &Path, prefix: &str) -> GitResult<LogPage> {
    let resolved: std::process::Output = git.run_unchecked(
        root,
        [
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{prefix}^{{commit}}"),
        ],
        None,
    )?;
    if !resolved.status.success() {
        return Ok(LogPage {
            commits: Vec::new(),
            has_more: false,
            next_cursor: None,
            shallow: false,
        });
    }
    let oid: String = String::from_utf8_lossy(&resolved.stdout).trim().to_owned();
    let output: std::process::Output = git.run(
        root,
        [
            "log",
            "-1",
            "-z",
            LOG_FORMAT,
            "--end-of-options",
            &oid,
            "--",
        ],
        None,
    )?;
    Ok(LogPage {
        commits: parse_log(&output.stdout)?,
        has_more: false,
        next_cursor: None,
        shallow: false,
    })
}

pub(crate) fn parse_log(raw: &[u8]) -> GitResult<Vec<LogCommit>> {
    raw.split(|byte: &u8| *byte == 0)
        .filter(|record: &&[u8]| !record.is_empty())
        .map(|record: &[u8]| {
            let text: String = String::from_utf8_lossy(record).into_owned();
            let record: &str = text.trim_start_matches('\n');
            let fields: Vec<&str> = record.splitn(7, FIELD).collect();
            let field = |index: usize| -> GitResult<&str> {
                fields.get(index).copied().ok_or_else(|| GitError::Parse {
                    command: "log".to_owned(),
                    detail: format!("incomplete record: {record}"),
                })
            };
            Ok(LogCommit {
                oid: field(0)?.to_owned(),
                parents: field(1)?.split_whitespace().map(str::to_owned).collect(),
                author_name: field(2)?.to_owned(),
                author_email: field(3)?.to_owned(),
                author_time: field(4)?.parse().unwrap_or(0),
                committer_time: field(5)?.parse().unwrap_or(0),
                summary: field(6)?.to_owned(),
            })
        })
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitFile {
    pub path: String,
    pub original_path: Option<String>,
    pub kind: ChangeKind,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub oid: String,
    pub parents: Vec<String>,
    pub author_name: String,
    pub author_email: String,
    pub author_time: i64,
    pub committer_name: String,
    pub committer_email: String,
    pub committer_time: i64,
    pub message: String,
    pub files: Vec<CommitFile>,
}

pub fn commit_details(git: &GitExecutor, root: &Path, oid: &str) -> GitResult<CommitDetails> {
    validate_revision(oid)?;
    let header: String = git.run_text(
        root,
        [
            "log",
            "-1",
            "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%B",
            "--end-of-options",
            oid,
            "--",
        ],
    )?;
    let fields: Vec<&str> = header.splitn(9, FIELD).collect();
    if fields.len() != 9 {
        return Err(GitError::Parse {
            command: "log".to_owned(),
            detail: format!("incomplete commit header for {oid}"),
        });
    }
    let parents: Vec<String> = fields[1].split_whitespace().map(str::to_owned).collect();
    let resolved: String = fields[0].to_owned();

    let files: Vec<CommitFile> =
        tree_files(git, root, parents.first().map(String::as_str), &resolved)?;

    Ok(CommitDetails {
        oid: resolved,
        parents,
        author_name: fields[2].to_owned(),
        author_email: fields[3].to_owned(),
        author_time: fields[4].parse().unwrap_or(0),
        committer_name: fields[5].to_owned(),
        committer_email: fields[6].to_owned(),
        committer_time: fields[7].parse().unwrap_or(0),
        message: fields[8].trim_end().to_owned(),
        files,
    })
}

/// Changed files between two trees (`from = None` means the empty tree),
/// with rename detection and per-file line counts joined via a hash map.
pub(crate) fn tree_files(
    git: &GitExecutor,
    root: &Path,
    from: Option<&str>,
    to: &str,
) -> GitResult<Vec<CommitFile>> {
    let status_raw: Vec<u8> = tree_diff_raw(git, root, from, to, "--name-status")?;
    let numstat_raw: Vec<u8> = tree_diff_raw(git, root, from, to, "--numstat")?;
    let numstat = parse_numstat(&numstat_raw)?;
    let totals_by_path: HashMap<String, (Option<u32>, Option<u32>)> = numstat
        .files
        .into_iter()
        .map(|totals| (totals.path, (totals.added, totals.deleted)))
        .collect();
    let mut files: Vec<CommitFile> = parse_name_status(&status_raw)?;
    for file in &mut files {
        if let Some(&(additions, deletions)) = totals_by_path.get(&file.path) {
            file.additions = additions;
            file.deletions = deletions;
        }
    }
    Ok(files)
}

/// Raw `-z` output comparing `to` with `from` (or the empty tree when `None`).
fn tree_diff_raw(
    git: &GitExecutor,
    root: &Path,
    from: Option<&str>,
    to: &str,
    mode: &str,
) -> GitResult<Vec<u8>> {
    let output: std::process::Output = match from {
        Some(from) => git.run(
            root,
            [
                "diff",
                "-z",
                "--find-renames",
                "--no-ext-diff",
                mode,
                from,
                to,
                "--",
            ],
            None,
        )?,
        None => git.run(
            root,
            [
                "diff-tree",
                "-r",
                "-z",
                "--root",
                "--find-renames",
                "--no-commit-id",
                mode,
                to,
                "--",
            ],
            None,
        )?,
    };
    Ok(output.stdout)
}

pub(crate) fn parse_name_status(raw: &[u8]) -> GitResult<Vec<CommitFile>> {
    let mut fields = raw
        .split(|byte: &u8| *byte == 0)
        .map(|field: &[u8]| String::from_utf8_lossy(field).into_owned());
    let mut files: Vec<CommitFile> = Vec::new();
    while let Some(status) = fields.next() {
        if status.is_empty() {
            continue;
        }
        let missing = || GitError::Parse {
            command: "diff --name-status".to_owned(),
            detail: format!("missing path after status {status}"),
        };
        let kind: ChangeKind = match status.chars().next() {
            Some('A') => ChangeKind::Added,
            Some('D') => ChangeKind::Deleted,
            Some('R') => ChangeKind::Renamed,
            Some('C') => ChangeKind::Copied,
            Some('T') => ChangeKind::TypeChanged,
            _ => ChangeKind::Modified,
        };
        let (path, original_path) = if matches!(kind, ChangeKind::Renamed | ChangeKind::Copied) {
            let original: String = fields.next().ok_or_else(missing)?;
            (fields.next().ok_or_else(missing)?, Some(original))
        } else {
            (fields.next().ok_or_else(missing)?, None)
        };
        files.push(CommitFile {
            path,
            original_path,
            kind,
            additions: None,
            deletions: None,
        });
    }
    Ok(files)
}

/// Diff of one file between two trees (`from = None` means the empty tree).
pub(crate) fn tree_file_diff(
    git: &GitExecutor,
    root: &Path,
    from: Option<&str>,
    to: &str,
    path: &str,
    original_path: Option<&str>,
    context_lines: u32,
) -> GitResult<FileDiff> {
    validate_relative_path(path)?;
    if let Some(original) = original_path {
        validate_relative_path(original)?;
    }
    let unified: String = unified_arg(context_lines)?;
    let mut args: Vec<&str> = vec!["--literal-pathspecs"];
    match from {
        Some(from) => args.extend([
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            unified.as_str(),
            from,
            to,
        ]),
        None => args.extend([
            "diff-tree",
            "-p",
            "-r",
            "--root",
            "--no-commit-id",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            unified.as_str(),
            to,
        ]),
    }
    args.push("--");
    args.push(path);
    if let Some(original) = original_path {
        args.push(original);
    }
    let cap: usize = if original_path.is_some() {
        RENAME_DIFF_CAPTURE_CAP
    } else {
        SINGLE_DIFF_CAPTURE_CAP
    };
    let capped = git.run_capped(root, args, cap, &[0])?;
    let mut diff: FileDiff = parse_file_diff_capped(
        file_section(&capped.output.stdout, path),
        DiffSide::Commit,
        capped.truncated,
    )?;
    diff.path = path.to_owned();
    if diff.original_path.is_none() {
        diff.original_path = original_path.map(str::to_owned);
    }
    Ok(diff)
}

/// Diff of one file in a commit against its first parent (or the empty tree).
pub fn commit_file_diff(
    git: &GitExecutor,
    root: &Path,
    oid: &str,
    path: &str,
    original_path: Option<&str>,
    context_lines: u32,
) -> GitResult<FileDiff> {
    validate_revision(oid)?;
    let parents: String = git.run_text(
        root,
        ["log", "-1", "--format=%P", "--end-of-options", oid, "--"],
    )?;
    let first_parent: Option<&str> = parents.split_whitespace().next();
    tree_file_diff(
        git,
        root,
        first_parent,
        oid,
        path,
        original_path,
        context_lines,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_records() {
        let raw: Vec<u8> = [
            "aaa\u{1f}ppp qqq\u{1f}Ann\u{1f}ann@x\u{1f}10\u{1f}20\u{1f}Merge it",
            "\nbbb\u{1f}\u{1f}Bob\u{1f}bob@x\u{1f}5\u{1f}6\u{1f}Root: with \u{1f} in subject",
        ]
        .join("\0")
        .into_bytes();
        let commits: Vec<LogCommit> = parse_log(&raw).expect("parse");
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].parents, ["ppp", "qqq"]);
        assert_eq!(commits[0].committer_time, 20);
        assert!(commits[1].parents.is_empty());
        assert_eq!(commits[1].summary, "Root: with \u{1f} in subject");
    }

    #[test]
    fn parses_name_status_with_renames() {
        let raw: &[u8] = b"M\0src/a.rs\0R087\0old.rs\0new.rs\0A\0n.txt\0";
        let files: Vec<CommitFile> = parse_name_status(raw).expect("parse");
        assert_eq!(files.len(), 3);
        assert_eq!(files[1].kind, ChangeKind::Renamed);
        assert_eq!(files[1].original_path.as_deref(), Some("old.rs"));
        assert_eq!(files[1].path, "new.rs");
    }

    #[test]
    fn rejects_option_like_revisions() {
        assert!(validate_revision("--output=/tmp/x").is_err());
        assert!(validate_revision("").is_err());
        assert!(validate_revision("main~2").is_ok());
    }
}
