//! Per-file diffs (`git diff`) parsed into hunks and lines.
//!
//! Git's output is parsed as bytes. The text of a line is decoded for display
//! only; patches are built from the bytes, so a file in Latin-1, Shift-JIS or
//! any other encoding keeps every character when a part of it is staged.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::pathspec::validate_relative_path;

/// Diffs larger than this are reported as `too_large` without hunks.
pub const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_DIFF_LINES: usize = 20_000;
/// Cap subprocess stdout capture shortly after `MAX_DIFF_BYTES` so multi-hundred-MiB
/// modified or untracked files are short-circuited without exhausting RAM.
pub(crate) const SINGLE_DIFF_CAPTURE_CAP: usize = MAX_DIFF_BYTES + 64 * 1024;
pub(crate) const RENAME_DIFF_CAPTURE_CAP: usize = MAX_DIFF_BYTES * 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffSide {
    /// Index compared with HEAD.
    Staged,
    /// Working tree compared with the index.
    Unstaged,
    /// A commit compared with its first parent (output only).
    Commit,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffFileStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffLineKind {
    Context,
    Add,
    Delete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    /// Text for display. Bytes that are not UTF-8 appear as U+FFFD.
    pub content: String,
    pub no_newline_at_end: bool,
    /// The bytes of the line, kept only where `content` cannot represent them.
    #[serde(skip)]
    raw: Option<Box<[u8]>>,
}

impl DiffLine {
    fn parse(kind: DiffLineKind, old_line: Option<u32>, new_line: Option<u32>, raw: &[u8]) -> Self {
        let (content, raw) = match std::str::from_utf8(raw) {
            Ok(text) => (text.to_owned(), None),
            Err(_) => (String::from_utf8_lossy(raw).into_owned(), Some(raw.into())),
        };
        Self {
            kind,
            old_line,
            new_line,
            content,
            no_newline_at_end: false,
            raw,
        }
    }

    /// The line exactly as it is in the file, without its line break.
    pub(crate) fn bytes(&self) -> &[u8] {
        self.raw.as_deref().unwrap_or(self.content.as_bytes())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    /// Names the header and the exact lines of this hunk. A request that
    /// carries it can never act on newer content than the user was shown.
    pub id: String,
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileDiff {
    pub path: String,
    pub original_path: Option<String>,
    pub side: DiffSide,
    pub status: DiffFileStatus,
    pub binary: bool,
    pub too_large: bool,
    pub hunks: Vec<DiffHunk>,
    pub added: u32,
    pub deleted: u32,
    /// Raw file header (`diff --git` … `+++`), used to rebuild patches.
    #[serde(skip)]
    pub(crate) file_header: Vec<u8>,
}

/// Request for a single file's diff.
#[derive(Debug, Clone)]
pub struct DiffRequest<'a> {
    pub path: &'a str,
    pub original_path: Option<&'a str>,
    pub side: DiffSide,
    pub ignore_whitespace: bool,
    /// Lines of context around changes (0..=20, Git's default is 3).
    pub context_lines: u32,
}

pub const DEFAULT_CONTEXT_LINES: u32 = 3;
const MAX_CONTEXT_LINES: u32 = 20;

pub(crate) fn unified_arg(context_lines: u32) -> GitResult<String> {
    if context_lines > MAX_CONTEXT_LINES {
        return Err(GitError::InvalidRequest(format!(
            "The number of context lines must be between 0 and {MAX_CONTEXT_LINES}."
        )));
    }
    Ok(format!("--unified={context_lines}"))
}

pub fn file_diff(git: &GitExecutor, root: &Path, request: &DiffRequest<'_>) -> GitResult<FileDiff> {
    validate_relative_path(request.path)?;
    if request.side == DiffSide::Commit {
        return Err(GitError::InvalidRequest(
            "The diff of a commit is read with commit_file_diff.".to_owned(),
        ));
    }
    let unified: String = unified_arg(request.context_lines)?;
    if let Some(original) = request.original_path {
        validate_relative_path(original)?;
    }

    let untracked: bool =
        request.side == DiffSide::Unstaged && !is_tracked(git, root, request.path)?;
    let cap: usize = if request.original_path.is_some() {
        RENAME_DIFF_CAPTURE_CAP
    } else {
        SINGLE_DIFF_CAPTURE_CAP
    };
    let capped = if untracked {
        // Compare against an empty file so every line is an addition.
        // Git for Windows translates `/dev/null` internally even though the
        // path does not exist on the Win32 filesystem.
        // `--no-index` exits with 1 when the files differ.
        git.run_capped(
            root,
            [
                "diff",
                "--no-index",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                unified.as_str(),
                "--",
                "/dev/null",
                request.path,
            ],
            SINGLE_DIFF_CAPTURE_CAP,
            &[0, 1],
        )?
    } else {
        let mut args: Vec<&str> = vec![
            "--literal-pathspecs",
            "diff",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--find-renames",
            unified.as_str(),
        ];
        if request.side == DiffSide::Staged {
            args.push("--cached");
        }
        if request.ignore_whitespace {
            args.push("--ignore-all-space");
        }
        args.push("--");
        args.push(request.path);
        if let Some(original) = request.original_path {
            args.push(original);
        }
        git.run_capped(root, args, cap, &[0])?
    };

    let section: &[u8] = file_section(&capped.output.stdout, request.path);
    let mut diff: FileDiff = parse_file_diff_capped(section, request.side, capped.truncated)?;
    diff.path = request.path.to_owned();
    if diff.original_path.is_none() {
        diff.original_path = request.original_path.map(str::to_owned);
    }
    if untracked {
        diff.status = DiffFileStatus::Untracked;
    }
    Ok(diff)
}

fn is_tracked(git: &GitExecutor, root: &Path, path: &str) -> GitResult<bool> {
    let output: std::process::Output = git.run(
        root,
        ["--literal-pathspecs", "ls-files", "-z", "--", path],
        None,
    )?;
    Ok(!output.stdout.is_empty())
}

/// The part of `git diff` output that belongs to `path`. Asking for a rename
/// passes both paths, and when a new file took the old name Git prints two
/// file diffs; the one whose new side is `path` is wanted.
pub(crate) fn file_section<'a>(raw: &'a [u8], path: &str) -> &'a [u8] {
    const HEADER: &[u8] = b"diff --git ";
    let mut starts: Vec<usize> = Vec::new();
    if raw.starts_with(HEADER) {
        starts.push(0);
    }
    for (index, window) in raw.windows(HEADER.len() + 1).enumerate() {
        if window[0] == b'\n' && &window[1..] == HEADER {
            starts.push(index + 1);
        }
    }
    if starts.len() < 2 {
        return raw;
    }
    let plain: String = format!(" b/{path}");
    let quoted: Vec<u8> = c_quote_header_path(b"b/", path);
    for (position, &start) in starts.iter().enumerate() {
        let end: usize = starts.get(position + 1).copied().unwrap_or(raw.len());
        let section: &[u8] = &raw[start..end];
        let header: &[u8] = section
            .split(|byte: &u8| *byte == b'\n')
            .next()
            .unwrap_or_default();
        let header: &[u8] = header.strip_suffix(b"\r").unwrap_or(header);
        if header.ends_with(plain.as_bytes()) || header.ends_with(&quoted) {
            return section;
        }
    }
    &raw[starts[0]..starts[1]]
}

/// Formats a Git C-quoted header suffix (` "b/..."`) preserving raw UTF-8 bytes.
/// Even with `core.quotepath=false`, Git still C-quotes quotes, backslashes and
/// control characters in `diff --git` headers.
fn c_quote_header_path(prefix: &[u8], path: &str) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::with_capacity(prefix.len() + path.len() + 3);
    out.extend_from_slice(b" \"");
    out.extend_from_slice(prefix);
    for &byte in path.as_bytes() {
        match byte {
            b'\\' => out.extend_from_slice(b"\\\\"),
            b'"' => out.extend_from_slice(b"\\\""),
            b'\x07' => out.extend_from_slice(b"\\a"),
            b'\x08' => out.extend_from_slice(b"\\b"),
            b'\t' => out.extend_from_slice(b"\\t"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\x0b' => out.extend_from_slice(b"\\v"),
            b'\x0c' => out.extend_from_slice(b"\\f"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b if b < 0x20 || b == 0x7f => {
                out.extend_from_slice(format!("\\{b:03o}").as_bytes());
            }
            b => out.push(b),
        }
    }
    out.push(b'"');
    out
}

/// Decodes a Git C-quoted path (when enclosed in `"..."`), or returns `raw` as-is.
fn unquote_git_path(raw: &str) -> String {
    let Some(inner) = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')) else {
        return raw.to_owned();
    };
    let bytes: &[u8] = inner.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i: usize = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            match bytes[i + 1] {
                b'\\' => out.push(b'\\'),
                b'"' => out.push(b'"'),
                b'a' => out.push(0x07),
                b'b' => out.push(0x08),
                b't' => out.push(b'\t'),
                b'n' => out.push(b'\n'),
                b'v' => out.push(0x0b),
                b'f' => out.push(0x0c),
                b'r' => out.push(b'\r'),
                d0 @ b'0'..=b'3'
                    if i + 3 < bytes.len()
                        && matches!(bytes[i + 2], b'0'..=b'7')
                        && matches!(bytes[i + 3], b'0'..=b'7') =>
                {
                    let value: u8 =
                        ((d0 - b'0') << 6) | ((bytes[i + 2] - b'0') << 3) | (bytes[i + 3] - b'0');
                    out.push(value);
                    i += 4;
                    continue;
                }
                other => out.push(other),
            }
            i += 2;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Parses the output of `git diff` for a single file.
pub fn parse_file_diff(raw: &[u8], side: DiffSide) -> GitResult<FileDiff> {
    parse_file_diff_capped(raw, side, false)
}

pub(crate) fn parse_file_diff_capped(
    raw: &[u8],
    side: DiffSide,
    truncated: bool,
) -> GitResult<FileDiff> {
    let header_end: usize = raw
        .windows(4)
        .position(|window: &[u8]| window == b"\n@@ ")
        .map_or(raw.len(), |index: usize| index + 1);
    let (header, body) = raw.split_at(header_end);
    let mut diff: FileDiff = FileDiff {
        path: String::new(),
        original_path: None,
        side,
        status: DiffFileStatus::Modified,
        binary: false,
        too_large: false,
        hunks: Vec::new(),
        added: 0,
        deleted: 0,
        file_header: header.to_owned(),
    };
    for line in String::from_utf8_lossy(header).lines() {
        if line.starts_with("new file mode") {
            diff.status = DiffFileStatus::Added;
        } else if line.starts_with("deleted file mode") {
            diff.status = DiffFileStatus::Deleted;
        } else if let Some(from) = line.strip_prefix("rename from ") {
            diff.status = DiffFileStatus::Renamed;
            diff.original_path = Some(unquote_git_path(from));
        } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
            diff.binary = true;
        }
    }
    if diff.binary {
        return Ok(diff);
    }
    let lines = || body.split_inclusive(|byte: &u8| *byte == b'\n');
    if truncated || raw.len() > MAX_DIFF_BYTES || lines().count() > MAX_DIFF_LINES {
        diff.too_large = true;
        return Ok(diff);
    }

    let mut old_line: u32 = 0;
    let mut new_line: u32 = 0;
    for line in lines() {
        let line: &[u8] = line.strip_suffix(b"\n").unwrap_or(line);
        if line.starts_with(b"@@ ") {
            let hunk: DiffHunk = parse_hunk_header(&String::from_utf8_lossy(line))?;
            old_line = hunk.old_start;
            new_line = hunk.new_start;
            diff.hunks.push(hunk);
            continue;
        }
        let Some(hunk) = diff.hunks.last_mut() else {
            continue;
        };
        let (kind, content) = match line.split_first() {
            Some((b' ', content)) => (DiffLineKind::Context, content),
            Some((b'+', content)) => (DiffLineKind::Add, content),
            Some((b'-', content)) => (DiffLineKind::Delete, content),
            // Git emits `\ No newline at end of file` right after a line that lacked
            // a trailing LF; attach the flag to that preceding line instead of adding one.
            Some((b'\\', _)) => {
                if let Some(previous) = hunk.lines.last_mut() {
                    previous.no_newline_at_end = true;
                }
                continue;
            }
            // `diff.suppressBlankEmpty` drops the space of an empty line.
            None => (DiffLineKind::Context, line),
            Some(_) => {
                return Err(GitError::Parse {
                    command: "diff".to_owned(),
                    detail: format!("unexpected line in hunk: {}", String::from_utf8_lossy(line)),
                });
            }
        };
        let old: Option<u32> = (kind != DiffLineKind::Add).then_some(old_line);
        let new: Option<u32> = (kind != DiffLineKind::Delete).then_some(new_line);
        old_line += u32::from(old.is_some());
        new_line += u32::from(new.is_some());
        diff.added += u32::from(kind == DiffLineKind::Add);
        diff.deleted += u32::from(kind == DiffLineKind::Delete);
        hunk.lines.push(DiffLine::parse(kind, old, new, content));
    }
    for hunk in &mut diff.hunks {
        hunk.id = hunk_id(hunk);
    }
    Ok(diff)
}

/// A hash of everything a patch for this hunk is built from. It is compared
/// within one run of the app only, so the hasher may differ between versions.
fn hunk_id(hunk: &DiffHunk) -> String {
    let mut hasher: DefaultHasher = DefaultHasher::new();
    hunk.header.hash(&mut hasher);
    for line in &hunk.lines {
        (line.kind as u8, line.no_newline_at_end, line.bytes()).hash(&mut hasher);
    }
    format!("{:016x}", hasher.finish())
}

/// Parses `@@ -a[,b] +c[,d] @@ section`.
pub(crate) fn parse_hunk_header(line: &str) -> GitResult<DiffHunk> {
    let error = || GitError::Parse {
        command: "diff".to_owned(),
        detail: format!("invalid hunk header: {line}"),
    };
    let ranges: &str = line
        .strip_prefix("@@ ")
        .and_then(|rest: &str| rest.split(" @@").next())
        .ok_or_else(error)?;
    let mut parts = ranges.split(' ');
    let old: &str = parts
        .next()
        .and_then(|p: &str| p.strip_prefix('-'))
        .ok_or_else(error)?;
    let new: &str = parts
        .next()
        .and_then(|p: &str| p.strip_prefix('+'))
        .ok_or_else(error)?;
    let range = |value: &str| -> Option<(u32, u32)> {
        match value.split_once(',') {
            Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
            None => Some((value.parse().ok()?, 1)),
        }
    };
    let (old_start, old_lines) = range(old).ok_or_else(error)?;
    let (new_start, new_lines) = range(new).ok_or_else(error)?;
    Ok(DiffHunk {
        id: String::new(),
        header: line.to_owned(),
        old_start,
        old_lines,
        new_start,
        new_lines,
        lines: Vec::new(),
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTotals {
    pub path: String,
    /// `None` for binary files.
    pub added: Option<u32>,
    pub deleted: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeTotals {
    pub files: Vec<FileTotals>,
    pub added: u32,
    pub deleted: u32,
}

/// Line totals per file from `git diff --numstat -z` (untracked files excluded).
pub fn change_totals(git: &GitExecutor, root: &Path, side: DiffSide) -> GitResult<ChangeTotals> {
    let mut args: Vec<&str> = vec!["diff", "--numstat", "-z", "--no-color", "--find-renames"];
    if side == DiffSide::Staged {
        args.push("--cached");
    }
    let output: std::process::Output = git.run(root, args, None)?;
    parse_numstat(&output.stdout)
}

pub(crate) fn parse_numstat(raw: &[u8]) -> GitResult<ChangeTotals> {
    let mut totals: ChangeTotals = ChangeTotals::default();
    let mut records = raw
        .split(|byte: &u8| *byte == 0)
        .map(|record: &[u8]| String::from_utf8_lossy(record).into_owned());
    while let Some(record) = records.next() {
        if record.is_empty() {
            continue;
        }
        let mut fields = record.splitn(3, '\t');
        let added: Option<u32> = fields.next().and_then(|value: &str| value.parse().ok());
        let deleted: Option<u32> = fields.next().and_then(|value: &str| value.parse().ok());
        let path: String = match fields.next() {
            Some(path) if !path.is_empty() => path.to_owned(),
            // Rename: the path field is empty, followed by old and new paths.
            _ => {
                let _old: Option<String> = records.next();
                records.next().ok_or_else(|| GitError::Parse {
                    command: "diff --numstat".to_owned(),
                    detail: format!("incomplete rename record: {record}"),
                })?
            }
        };
        totals.added += added.unwrap_or(0);
        totals.deleted += deleted.unwrap_or(0);
        totals.files.push(FileTotals {
            path,
            added,
            deleted,
        });
    }
    Ok(totals)
}

#[cfg(test)]
mod section_tests {
    use super::file_section;

    #[test]
    fn picks_the_renamed_file_when_its_old_name_was_reused() {
        let raw: &[u8] = b"diff --git a/old.txt b/new.txt\nsimilarity index 90%\nrename from old.txt\nrename to new.txt\n@@ -1 +1 @@\n-a\n+b\ndiff --git a/old.txt b/old.txt\nnew file mode 100644\n--- /dev/null\n+++ b/old.txt\n@@ -0,0 +1 @@\n+fresh\n";
        let section: &[u8] = file_section(raw, "new.txt");
        assert!(section.starts_with(b"diff --git a/old.txt b/new.txt"));
        assert!(!section.windows(5).any(|window: &[u8]| window == b"fresh"));
        assert!(file_section(raw, "old.txt").ends_with(b"+fresh\n"));
    }

    #[test]
    fn leaves_a_single_file_diff_alone() {
        let raw: &[u8] = b"diff --git a/x b/x\n@@ -1 +1 @@\n-a\n+b\n";
        assert_eq!(file_section(raw, "x"), raw);
    }

    #[test]
    fn matches_c_quoted_paths_with_escapes_and_utf8() {
        let raw: &[u8] = "diff --git \"a/old.txt\" \"b/é\\\"a\\tb.txt\"\n@@ -1 +1 @@\n-a\n+b\ndiff --git \"a/é\\\"a\\tb.txt\" \"b/other.txt\"\n@@ -1 +1 @@\n+new\n".as_bytes();
        let section: &[u8] = file_section(raw, "é\"a\tb.txt");
        assert!(section.starts_with(b"diff --git \"a/old.txt\""));
        assert!(!section.windows(4).any(|window: &[u8]| window == b"+new"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "diff --git a/f.txt b/f.txt\nindex 1..2 100644\n--- a/f.txt\n+++ b/f.txt\n@@ -1,3 +1,3 @@ fn main\n a\n-b\n+B\n c\n@@ -10 +10,2 @@\n x\n+y\n\\ No newline at end of file\n";

    #[test]
    fn parses_hunks_lines_and_numbers() {
        let diff: FileDiff = parse_file_diff(SAMPLE.as_bytes(), DiffSide::Unstaged).expect("parse");
        assert_eq!(diff.status, DiffFileStatus::Modified);
        assert_eq!(diff.hunks.len(), 2);
        assert_eq!((diff.added, diff.deleted), (2, 1));

        let first: &DiffHunk = &diff.hunks[0];
        assert_eq!(first.header, "@@ -1,3 +1,3 @@ fn main");
        assert_eq!(first.lines[1].kind, DiffLineKind::Delete);
        assert_eq!(first.lines[1].old_line, Some(2));
        assert_eq!(first.lines[2].kind, DiffLineKind::Add);
        assert_eq!(first.lines[2].new_line, Some(2));
        assert_eq!(first.lines[3].old_line, Some(3));

        let second: &DiffHunk = &diff.hunks[1];
        assert_eq!((second.old_start, second.old_lines), (10, 1));
        assert!(second.lines[1].no_newline_at_end);
        assert!(diff.file_header.ends_with(b"+++ b/f.txt\n"));
    }

    #[test]
    fn keeps_the_bytes_of_lines_that_are_not_utf8() {
        let raw: &[u8] = b"diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@ Gr\xF6\xDFe\n a\n-Caf\xC3\xA9\n+Caf\xE9\r\n";
        let diff: FileDiff = parse_file_diff(raw, DiffSide::Unstaged).expect("parse");
        let lines: &[DiffLine] = &diff.hunks[0].lines;
        assert_eq!(lines[1].content, "Caf\u{e9}");
        assert_eq!(lines[1].bytes(), b"Caf\xC3\xA9");
        assert_eq!(lines[2].content, "Caf\u{fffd}\r");
        assert_eq!(lines[2].bytes(), b"Caf\xE9\r");
    }

    #[test]
    fn the_id_of_a_hunk_covers_its_header_and_every_byte() {
        let id = |body: &[u8]| -> String {
            let raw: Vec<u8> = [&b"--- a/f\n+++ b/f\n"[..], body].concat();
            let diff: FileDiff = parse_file_diff(&raw, DiffSide::Unstaged).expect("parse");
            diff.hunks[0].id.clone()
        };
        let shown: String = id(b"@@ -1 +1 @@\n-a\n+b\n");
        assert_eq!(shown, id(b"@@ -1 +1 @@\n-a\n+b\n@@ -9 +9 @@\n-x\n+y\n"));
        assert_ne!(shown, id(b"@@ -2 +2 @@\n-a\n+b\n"));
        assert_ne!(shown, id(b"@@ -1 +1 @@\n-a\n+c\n"));
        assert_ne!(
            shown,
            id(b"@@ -1 +1 @@\n-a\n+b\n\\ No newline at end of file\n")
        );
        // The same text on screen, other bytes in the file.
        assert_ne!(
            id(b"@@ -1 +1 @@\n-a\n+\xE4\n"),
            id(b"@@ -1 +1 @@\n-a\n+\xF6\n")
        );
    }

    #[test]
    fn an_empty_line_without_its_space_is_context() {
        let raw: &[u8] = b"--- a/f\n+++ b/f\n@@ -1,3 +1,3 @@\n\n-a\n+b\n\n";
        let diff: FileDiff = parse_file_diff(raw, DiffSide::Unstaged).expect("parse");
        let lines: &[DiffLine] = &diff.hunks[0].lines;
        assert_eq!(lines.len(), 4);
        assert_eq!(
            (lines[0].kind, lines[0].bytes()),
            (DiffLineKind::Context, &b""[..])
        );
        assert_eq!((lines[3].old_line, lines[3].new_line), (Some(3), Some(3)));
    }

    #[test]
    fn detects_binary_new_deleted_and_renamed() {
        let binary = parse_file_diff(
            b"diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n",
            DiffSide::Staged,
        )
        .expect("parse");
        assert!(binary.binary);
        assert!(binary.hunks.is_empty());

        let added = parse_file_diff(
            b"diff --git a/n b/n\nnew file mode 100644\nindex 0..1\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n",
            DiffSide::Staged,
        )
        .expect("parse");
        assert_eq!(added.status, DiffFileStatus::Added);
        assert_eq!(added.hunks[0].lines[0].new_line, Some(1));

        let renamed = parse_file_diff(
            b"diff --git a/o b/n\nsimilarity index 100%\nrename from o\nrename to n\n",
            DiffSide::Staged,
        )
        .expect("parse");
        assert_eq!(renamed.status, DiffFileStatus::Renamed);
        assert_eq!(renamed.original_path.as_deref(), Some("o"));

        let quoted_rename = parse_file_diff(
            b"diff --git \"a/\\303\\251\\\"x\" b/new\nsimilarity index 100%\nrename from \"\\303\\251\\\"x\"\nrename to new\n",
            DiffSide::Staged,
        )
        .expect("parse");
        assert_eq!(quoted_rename.original_path.as_deref(), Some("é\"x"));
    }

    #[test]
    fn marks_oversized_diffs() {
        let mut raw: String =
            String::from("diff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1,0 +1,20001 @@\n");
        for _ in 0..=MAX_DIFF_LINES {
            raw.push_str("+x\n");
        }
        let diff: FileDiff = parse_file_diff(raw.as_bytes(), DiffSide::Unstaged).expect("parse");
        assert!(diff.too_large);
        assert!(diff.hunks.is_empty());
    }

    #[test]
    fn parses_numstat_including_renames_and_binary() {
        let raw: &[u8] = b"3\t1\tsrc/a.rs\0-\t-\timg.png\0\x30\t0\t\0old.rs\0new.rs\0";
        let totals: ChangeTotals = parse_numstat(raw).expect("parse");
        assert_eq!(totals.files.len(), 3);
        assert_eq!(totals.files[1].added, None);
        assert_eq!(totals.files[2].path, "new.rs");
        assert_eq!((totals.added, totals.deleted), (3, 1));
    }

    #[test]
    fn rejects_malformed_hunk_header() {
        assert!(parse_hunk_header("@@ nonsense @@").is_err());
    }

    #[test]
    fn marks_truncated_stream_as_too_large_while_preserving_header() {
        let raw: &[u8] =
            b"diff --git a/big.sql b/big.sql\nnew file mode 100644\nindex 0..1\n--- /dev/null\n+++ b/big.sql\n@@ -0,0 +1,50000 @@\n+insert";
        let diff: FileDiff =
            parse_file_diff_capped(raw, DiffSide::Unstaged, true).expect("parse truncated");
        assert!(diff.too_large);
        assert_eq!(diff.status, DiffFileStatus::Added);
        assert!(diff.hunks.is_empty());
    }
}
