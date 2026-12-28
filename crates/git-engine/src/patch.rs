//! Partial staging, unstaging and discarding by rebuilding a patch from the
//! current diff and applying it with `git apply`.

use std::path::{Path, PathBuf};

use serde::Deserialize;

use crate::diff::{
    DiffFileStatus, DiffHunk, DiffLine, DiffLineKind, DiffRequest, DiffSide, FileDiff, file_diff,
};
use crate::error::{GitError, GitResult};
use crate::executor::GitExecutor;
use crate::index::{discard_paths, stage_paths};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HunkAction {
    Stage,
    Unstage,
    Discard,
}

#[derive(Debug, Clone)]
pub struct HunkRequest<'a> {
    pub path: &'a str,
    /// The old name of a renamed file, as in the diff that was displayed.
    pub original_path: Option<&'a str>,
    pub side: DiffSide,
    pub action: HunkAction,
    /// `DiffHunk::id` of the hunk the user was shown.
    pub hunk_id: &'a str,
    /// Indices into `DiffHunk::lines` of add/delete lines; `None` = whole hunk.
    pub line_indices: Option<&'a [usize]>,
    /// Must match the context of the diff the hunk came from.
    pub context_lines: u32,
}

/// Applies one hunk (or a selection of its lines) to the index or worktree.
pub fn apply_hunk(git: &GitExecutor, root: &Path, request: &HunkRequest<'_>) -> GitResult<()> {
    let expected_side: DiffSide = match request.action {
        HunkAction::Stage | HunkAction::Discard => DiffSide::Unstaged,
        HunkAction::Unstage => DiffSide::Staged,
    };
    if request.side != expected_side {
        return Err(GitError::InvalidRequest(format!(
            "{:?} works on the {:?} diff only.",
            request.action, expected_side
        )));
    }

    let diff: FileDiff = file_diff(
        git,
        root,
        &DiffRequest {
            path: request.path,
            original_path: request.original_path,
            side: request.side,
            ignore_whitespace: false,
            context_lines: request.context_lines,
        },
    )?;
    if diff.binary || diff.too_large {
        return Err(GitError::InvalidRequest(
            "A binary or very large file can only be staged as a whole.".to_owned(),
        ));
    }
    let hunk: &DiffHunk = diff
        .hunks
        .iter()
        .find(|hunk: &&DiffHunk| hunk.id == request.hunk_id)
        .ok_or_else(|| GitError::StaleDiff(request.path.to_owned()))?;

    let line_edits: bool = matches!(
        diff.status,
        DiffFileStatus::Modified | DiffFileStatus::Renamed
    );
    if request.line_indices.is_some() && !line_edits {
        return Err(GitError::InvalidRequest(
            "Single lines can only be chosen in files that were there before.".to_owned(),
        ));
    }

    // Git has no index entry to patch for an untracked file: whole-file only.
    if diff.status == DiffFileStatus::Untracked {
        let paths: [String; 1] = [request.path.to_owned()];
        return match request.action {
            HunkAction::Stage => stage_paths(git, root, &paths),
            HunkAction::Discard => discard_paths(git, root, &paths),
            HunkAction::Unstage => Err(GitError::InvalidRequest(
                "Nothing of a new file is staged yet.".to_owned(),
            )),
        };
    }

    let reverse: bool = request.action != HunkAction::Stage;
    let renamed_header: Vec<u8>;
    let header: &[u8] = if diff.status == DiffFileStatus::Renamed {
        // With the rename in its header the patch would undo the rename too.
        renamed_header = without_rename(&diff.file_header);
        &renamed_header
    } else {
        &diff.file_header
    };
    let patch: Vec<u8> = build_patch(header, hunk, request.line_indices, reverse)?;
    let mut args: Vec<&str> = vec!["apply", "--whitespace=nowarn"];
    if request.action != HunkAction::Discard {
        args.push("--cached");
    }
    if reverse {
        args.push("--reverse");
    }
    args.push("-");
    if request.action != HunkAction::Discard {
        git.run(root, args, Some(&patch))?;
        return Ok(());
    }
    let file: PathBuf = root.join(request.path);
    let before: Option<&[u8]> = uniform_line_break(&file);
    git.run(root, args, Some(&patch))?;
    if let Some(before) = before {
        restore_line_breaks(&file, before)?;
    }
    Ok(())
}

/// The line break that every line of the file has. `None` when they differ,
/// when there is none, and for anything that is not an ordinary file.
fn uniform_line_break(file: &Path) -> Option<&'static [u8]> {
    if !std::fs::symlink_metadata(file).ok()?.is_file() {
        return None;
    }
    let content: Vec<u8> = std::fs::read(file).ok()?;
    let breaks: usize = content.iter().filter(|byte: &&u8| **byte == b'\n').count();
    let windows: usize = content
        .windows(2)
        .filter(|pair: &&[u8]| *pair == b"\r\n")
        .count();
    match windows {
        _ if breaks == 0 => None,
        0 => Some(b"\n"),
        _ if windows == breaks => Some(b"\r\n"),
        _ => None,
    }
}

/// Git writes the whole file anew, with the line breaks it would check it out
/// with. A script that has LF on disk keeps LF, whatever `core.autocrlf` says.
fn restore_line_breaks(file: &Path, before: &[u8]) -> GitResult<()> {
    if uniform_line_break(file).is_none_or(|now: &[u8]| now == before) {
        return Ok(());
    }
    let mut restored: Vec<u8> = Vec::new();
    for line in std::fs::read(file)?.split_inclusive(|byte: &u8| *byte == b'\n') {
        match line.strip_suffix(b"\n") {
            Some(text) => {
                restored.extend_from_slice(text.strip_suffix(b"\r").unwrap_or(text));
                restored.extend_from_slice(before);
            }
            None => restored.extend_from_slice(line),
        }
    }
    std::fs::write(file, restored)?;
    Ok(())
}

/// The header of a renamed file's diff, reduced to an edit of the new name.
fn without_rename(header: &[u8]) -> Vec<u8> {
    let new_side: Option<&[u8]> = header
        .split(|byte: &u8| *byte == b'\n')
        .find_map(|line: &[u8]| line.strip_prefix(b"+++ "));
    let Some(new_name) = new_side else {
        return header.to_owned();
    };
    // `b/name` or `"b/quoted name"`: the old side differs in that one letter.
    let mut old_name: Vec<u8> = new_name.to_owned();
    if let Some(prefix) = old_name.iter_mut().find(|byte| **byte == b'b') {
        *prefix = b'a';
    }
    [b"--- ", old_name.as_slice(), b"\n+++ ", new_name, b"\n"].concat()
}

/// One line of a patch: how it is marked, and whether the patch says that the
/// file ends right behind it, without a line break.
struct PatchLine<'a> {
    kind: DiffLineKind,
    bytes: &'a [u8],
    ends_file: bool,
}

/// Builds a single-hunk patch. With a line selection, unselected changes are
/// neutralized: for forward application unselected additions are dropped and
/// unselected deletions become context; for reverse application (the target
/// already contains the new side) unselected additions become context and
/// unselected deletions are dropped.
pub(crate) fn build_patch(
    file_header: &[u8],
    hunk: &DiffHunk,
    line_indices: Option<&[usize]>,
    reverse: bool,
) -> GitResult<Vec<u8>> {
    let body: Vec<PatchLine<'_>> = match line_indices {
        None => hunk
            .lines
            .iter()
            .map(|line: &DiffLine| patch_line(line.kind, line))
            .collect(),
        Some(indices) => selected_lines(hunk, &selection(hunk, indices)?, reverse),
    };
    let body: Vec<PatchLine<'_>> = end_every_inner_line(body, reverse);

    let count = |other: DiffLineKind| -> usize {
        body.iter()
            .filter(|line: &&PatchLine<'_>| line.kind != other)
            .count()
    };
    let old_count: usize = count(DiffLineKind::Add);
    let new_count: usize = count(DiffLineKind::Delete);
    // `git apply` looks for the hunk at the start of its new side first, then
    // at the nearest place with the same text. Only this one hunk is applied,
    // so both sides start at the line the target has now: the old side
    // forward, the new side in reverse. The header Git printed would count
    // the lines of the hunks above, and can lead to a similar block nearby.
    let start: u32 = if reverse {
        hunk.new_start
    } else {
        hunk.old_start
    };

    let mut patch: Vec<u8> = Vec::with_capacity(
        file_header.len()
            + 64
            + body
                .iter()
                .map(|line: &PatchLine<'_>| line.bytes.len() + 2)
                .sum::<usize>(),
    );
    patch.extend_from_slice(file_header);
    patch
        .extend_from_slice(format!("@@ -{start},{old_count} +{start},{new_count} @@\n").as_bytes());
    for line in &body {
        patch.push(match line.kind {
            DiffLineKind::Context => b' ',
            DiffLineKind::Add => b'+',
            DiffLineKind::Delete => b'-',
        });
        patch.extend_from_slice(line.bytes);
        patch.push(b'\n');
        if line.ends_file {
            patch.extend_from_slice(b"\\ No newline at end of file\n");
        }
    }
    Ok(patch)
}

fn patch_line(kind: DiffLineKind, line: &DiffLine) -> PatchLine<'_> {
    PatchLine {
        kind,
        bytes: line.bytes(),
        ends_file: line.no_newline_at_end,
    }
}

/// Which lines of the hunk are selected. Only added and deleted lines may be.
fn selection(hunk: &DiffHunk, indices: &[usize]) -> GitResult<Vec<bool>> {
    if indices.is_empty() {
        return Err(GitError::InvalidRequest("No lines are chosen.".to_owned()));
    }
    let mut chosen: Vec<bool> = vec![false; hunk.lines.len()];
    for &index in indices {
        match hunk.lines.get(index).map(|line: &DiffLine| line.kind) {
            Some(DiffLineKind::Add | DiffLineKind::Delete) => chosen[index] = true,
            Some(DiffLineKind::Context) => {
                return Err(GitError::InvalidRequest(format!(
                    "Line {index} of this part did not change."
                )));
            }
            None => {
                return Err(GitError::InvalidRequest(format!(
                    "This part has no line {index}."
                )));
            }
        }
    }
    Ok(chosen)
}

/// The lines of a patch that makes only the selected changes.
///
/// Git lists a changed block as all its old lines followed by all its new
/// ones. Taken apart in that order, a new line would land behind old lines
/// that stay, and the file would get an order it never had. The n-th old line
/// is therefore paired with the n-th new one, as the split view shows them.
fn selected_lines<'a>(hunk: &'a DiffHunk, chosen: &[bool], reverse: bool) -> Vec<PatchLine<'a>> {
    let mut body: Vec<PatchLine<'a>> = Vec::with_capacity(hunk.lines.len());
    let mut take = |index: usize| {
        let line: &DiffLine = &hunk.lines[index];
        let kind: DiffLineKind = match (line.kind, chosen[index], reverse) {
            (kind, true, _) => kind,
            (DiffLineKind::Context, false, _)
            | (DiffLineKind::Delete, false, false)
            | (DiffLineKind::Add, false, true) => DiffLineKind::Context,
            (DiffLineKind::Add, false, false) | (DiffLineKind::Delete, false, true) => return,
        };
        body.push(patch_line(kind, line));
    };
    let run = |start: usize, kind: DiffLineKind| -> usize {
        hunk.lines[start..]
            .iter()
            .take_while(|line: &&DiffLine| line.kind == kind)
            .count()
    };
    let mut index: usize = 0;
    while index < hunk.lines.len() {
        let old: usize = run(index, DiffLineKind::Delete);
        let new: usize = run(index + old, DiffLineKind::Add);
        for pair in 0..old.max(new) {
            if pair < old {
                take(index + pair);
            }
            if pair < new {
                take(index + old + pair);
            }
        }
        index += old + new;
        if old + new == 0 {
            take(index);
            index += 1;
        }
    }
    body
}

/// A file without a final line break has one line that ends in nothing. When
/// a selection puts another line behind it, that line needs a line break, or
/// the two would be joined.
fn end_every_inner_line(body: Vec<PatchLine<'_>>, reverse: bool) -> Vec<PatchLine<'_>> {
    // Lines of this kind are only in the result, not yet in the target.
    let (added, removed): (DiffLineKind, DiffLineKind) = if reverse {
        (DiffLineKind::Delete, DiffLineKind::Add)
    } else {
        (DiffLineKind::Add, DiffLineKind::Delete)
    };
    let last: Option<usize> = body
        .iter()
        .rposition(|line: &PatchLine<'_>| line.kind != removed);
    let mut lines: Vec<PatchLine<'_>> = Vec::with_capacity(body.len() + 1);
    for (index, line) in body.into_iter().enumerate() {
        let inner: bool = line.ends_file && Some(index) < last;
        if !inner || line.kind == removed {
            lines.push(line);
            continue;
        }
        if line.kind == DiffLineKind::Context {
            // Present in the target without a line break: replace it.
            lines.push(PatchLine {
                kind: removed,
                ..line
            });
        }
        lines.push(PatchLine {
            kind: added,
            ends_file: false,
            ..line
        });
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff::parse_file_diff;

    const DIFF: &str = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n a\n-b\n-c\n+B\n+C\n d\n";

    fn parsed(diff: &str) -> (Vec<u8>, DiffHunk) {
        let diff: FileDiff = parse_file_diff(diff.as_bytes(), DiffSide::Unstaged).expect("parse");
        let hunk: DiffHunk = diff.hunks.last().expect("hunk").clone();
        (diff.file_header, hunk)
    }

    fn patch(diff: &str, selected: Option<&[usize]>, reverse: bool) -> String {
        let (header, hunk) = parsed(diff);
        String::from_utf8(build_patch(&header, &hunk, selected, reverse).expect("patch"))
            .expect("utf-8")
    }

    fn body(diff: &str, selected: Option<&[usize]>, reverse: bool) -> String {
        let patch: String = patch(diff, selected, reverse);
        patch[patch.find("@@ ").expect("hunk")..].to_owned()
    }

    #[test]
    fn whole_hunk_is_reproduced() {
        assert_eq!(patch(DIFF, None, false), DIFF);
    }

    #[test]
    fn a_later_hunk_starts_where_the_target_has_it() {
        // Three lines were added above: the new side is at line 23.
        let diff: &str = "--- a/f\n+++ b/f\n@@ -1,1 +1,4 @@\n+x\n+y\n+z\n a\n@@ -20,3 +23,2 @@ fn f\n k\n-l\n m\n";
        assert!(body(diff, None, false).starts_with("@@ -20,3 +20,2 @@\n k\n-l\n"));
        assert!(body(diff, None, true).starts_with("@@ -23,3 +23,2 @@\n k\n-l\n"));
    }

    #[test]
    fn forward_selection_keeps_the_order_of_the_pairs() {
        // Select "-b" (1) and "+B" (3), the first pair of the split view.
        assert_eq!(
            body(DIFF, Some(&[1, 3]), false),
            "@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n d\n"
        );
        // The second pair.
        assert_eq!(
            body(DIFF, Some(&[2, 4]), false),
            "@@ -1,4 +1,4 @@\n a\n b\n-c\n+C\n d\n"
        );
    }

    #[test]
    fn reverse_selection_keeps_unselected_additions_and_drops_deletions() {
        // Revert only "+C" (4): "-c" unselected is dropped, "+B" becomes context.
        assert_eq!(
            body(DIFF, Some(&[4]), true),
            "@@ -1,3 +1,4 @@\n a\n B\n+C\n d\n"
        );
        assert_eq!(
            body(DIFF, Some(&[2, 4]), true),
            "@@ -1,4 +1,4 @@\n a\n B\n-c\n+C\n d\n"
        );
    }

    #[test]
    fn a_line_that_ended_the_file_gets_a_line_break_when_another_follows() {
        const APPENDED: &str =
            "--- a/f\n+++ b/f\n@@ -1,2 +1,4 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n+d\n";
        // Only "+c": the old last line stays, and "c" comes behind it.
        assert_eq!(
            body(APPENDED, Some(&[3]), false),
            "@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n"
        );
        // Restoring only the old line: "b", "c" and "d" follow it.
        assert_eq!(
            body(APPENDED, Some(&[1]), true),
            "@@ -1,5 +1,4 @@\n a\n-b\n b\n c\n d\n"
        );
        const SHORTENED: &str =
            "--- a/f\n+++ b/f\n@@ -1,3 +1,2 @@\n a\n-b\n-c\n+B\n\\ No newline at end of file\n";
        // "B" replaces "b" but "c" stays: "B" is no longer the last line.
        assert_eq!(
            body(SHORTENED, Some(&[1, 3]), false),
            "@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"
        );
        // Restoring "c" behind "B", which has no line break in the target.
        assert_eq!(
            body(SHORTENED, Some(&[2]), true),
            "@@ -1,3 +1,2 @@\n a\n+B\n\\ No newline at end of file\n-B\n-c\n"
        );
    }

    #[test]
    fn a_renamed_file_is_patched_under_its_new_name() {
        let header: &[u8] = b"diff --git a/old b/new\nsimilarity index 90%\nrename from old\nrename to new\nindex 1..2 100644\n--- a/old\n+++ b/new\n";
        assert_eq!(without_rename(header), b"--- a/new\n+++ b/new\n");
        let quoted: &[u8] = b"rename to \"\\303\\251\"\n--- a/old\n+++ \"b/\\303\\251\"\n";
        assert_eq!(
            without_rename(quoted),
            b"--- \"a/\\303\\251\"\n+++ \"b/\\303\\251\"\n"
        );
    }

    #[test]
    fn rejects_invalid_selections() {
        let (header, hunk) = parsed(DIFF);
        assert!(build_patch(&header, &hunk, Some(&[]), false).is_err());
        assert!(build_patch(&header, &hunk, Some(&[0]), false).is_err());
        assert!(build_patch(&header, &hunk, Some(&[99]), false).is_err());
    }
}
