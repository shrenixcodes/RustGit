//! Staging, unstaging and discarding parts of a file: the right bytes, in the
//! right order, at the right place, and only what the user was shown.

mod support;

use rustgit_git_engine::{
    DiffFileStatus, DiffHunk, DiffLineKind, DiffRequest, DiffSide, FileDiff, GitError, GitResult,
    HunkAction, HunkRequest, apply_hunk, file_diff, read_status, stage_all, unstage_paths,
};
use support::TestRepo;

fn put(repo: &TestRepo, path: &str, bytes: &[u8]) {
    let full = repo.root().join(path);
    if let Some(parent) = full.parent() {
        std::fs::create_dir_all(parent).expect("create folder");
    }
    std::fs::write(full, bytes).expect("write");
}

fn on_disk(repo: &TestRepo, path: &str) -> Vec<u8> {
    std::fs::read(repo.root().join(path)).expect("read")
}

fn in_index(repo: &TestRepo, path: &str) -> Vec<u8> {
    repo.git
        .run(
            &repo.root(),
            ["cat-file", "blob", &format!(":{path}")],
            None,
        )
        .expect("read the index")
        .stdout
}

fn commit_all(repo: &TestRepo) {
    repo.git_ok(&["add", "-A"]);
    repo.git_ok(&["commit", "-qm", "base"]);
}

/// A repository with one committed file that was then edited.
fn edited(path: &str, old: &[u8], new: &[u8]) -> TestRepo {
    let repo: TestRepo = TestRepo::new();
    put(&repo, path, old);
    commit_all(&repo);
    put(&repo, path, new);
    repo
}

fn side_of(action: HunkAction) -> DiffSide {
    match action {
        HunkAction::Unstage => DiffSide::Staged,
        HunkAction::Stage | HunkAction::Discard => DiffSide::Unstaged,
    }
}

fn diff(repo: &TestRepo, path: &str, side: DiffSide) -> FileDiff {
    file_diff(
        &repo.git,
        &repo.root(),
        &DiffRequest {
            path,
            original_path: None,
            side,
            ignore_whitespace: false,
            context_lines: 3,
        },
    )
    .expect("diff")
}

fn apply(
    repo: &TestRepo,
    path: &str,
    action: HunkAction,
    hunk: &DiffHunk,
    lines: Option<&[usize]>,
) -> GitResult<()> {
    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path,
            original_path: None,
            side: side_of(action),
            action,
            hunk_id: &hunk.id,
            line_indices: lines,
            context_lines: 3,
        },
    )
}

fn last_hunk(repo: &TestRepo, path: &str, side: DiffSide) -> DiffHunk {
    diff(repo, path, side).hunks.pop().expect("a hunk")
}

/// Bytes as text, so that a failed comparison can be read.
fn show(bytes: &[u8]) -> String {
    bytes.escape_ascii().to_string()
}

// ------------------------------------------------------------------ encodings

/// "// Größe in cm" in Latin-1.
const LATIN: &[u8] = b"// Gr\xF6\xDFe in cm";
/// A comment in Shift-JIS; one of its second bytes is a backslash.
const JAPANESE: &[u8] = b"// \x83\x65\x83\x58\x83\x67\x95\x5C\x8E\xA6";

fn around(line: &[u8]) -> Vec<u8> {
    [b"int a;\nint b;\n", line, b"\nint c;\n"].concat()
}

#[test]
fn staging_keeps_text_that_is_not_utf8() {
    for line in [LATIN, JAPANESE] {
        for lines in [None, Some(&[2usize][..])] {
            let new: Vec<u8> = around(line);
            let repo: TestRepo = edited("a.c", b"int a;\nint b;\nint c;\n", &new);
            let hunk: DiffHunk = last_hunk(&repo, "a.c", DiffSide::Unstaged);
            apply(&repo, "a.c", HunkAction::Stage, &hunk, lines).expect("stage");
            assert_eq!(show(&in_index(&repo, "a.c")), show(&new));
            assert_eq!(show(&on_disk(&repo, "a.c")), show(&new));
            let status = read_status(&repo.git, &repo.root()).expect("status");
            assert_eq!(
                status.files[0].unstaged, None,
                "nothing is left to stage: {:?}",
                status.files
            );
        }
    }
}

#[test]
fn discarding_and_unstaging_bring_back_the_original_bytes() {
    for old_line in [LATIN, JAPANESE] {
        let old: Vec<u8> = around(old_line);
        for new in [around(b"// plain"), b"int a;\nint b;\nint c;\n".to_vec()] {
            let repo: TestRepo = edited("a.c", &old, &new);
            let hunk: DiffHunk = last_hunk(&repo, "a.c", DiffSide::Unstaged);
            apply(&repo, "a.c", HunkAction::Discard, &hunk, None).expect("discard");
            assert_eq!(show(&on_disk(&repo, "a.c")), show(&old));

            put(&repo, "a.c", &new);
            repo.git_ok(&["add", "-A"]);
            let hunk: DiffHunk = last_hunk(&repo, "a.c", DiffSide::Staged);
            apply(&repo, "a.c", HunkAction::Unstage, &hunk, None).expect("unstage");
            assert_eq!(show(&in_index(&repo, "a.c")), show(&old));
        }
    }
}

#[test]
fn text_that_is_not_utf8_may_stand_next_to_the_change() {
    let old: Vec<u8> = around(LATIN);
    let new: Vec<u8> = [&old[..], b"int d;\n"].concat();
    let repo: TestRepo = edited("a.c", &old, &new);
    let hunk: DiffHunk = last_hunk(&repo, "a.c", DiffSide::Unstaged);
    apply(&repo, "a.c", HunkAction::Stage, &hunk, None).expect("stage");
    assert_eq!(show(&in_index(&repo, "a.c")), show(&new));
}

// ---------------------------------------------------------------------- places

/// A list of similar records, as YAML, JSON, CSS and test tables have them.
fn records(sizes: &[(&str, u32)]) -> String {
    sizes
        .iter()
        .map(|(name, size)| {
            format!(
                "- id: {name}\n  title: Item\n  enabled: true\n  color: blue\n  size: {size}\n  \
                 weight: 10\n  visible: true\n  locked: false\n  note: none\n"
            )
        })
        .collect()
}

fn sizes(text: &[u8]) -> String {
    let text: String = String::from_utf8(text.to_vec()).expect("utf-8");
    let mut found: Vec<String> = Vec::new();
    let mut name: &str = "";
    for line in text.lines() {
        if let Some(id) = line.strip_prefix("- id: ") {
            name = id;
        } else if let Some(size) = line.strip_prefix("  size: ") {
            found.push(format!("{name}{size}"));
        }
    }
    found.join(" ")
}

const RECORDS: [(&str, u32); 5] = [("A", 5), ("B", 5), ("C", 5), ("D", 5), ("E", 5)];

#[test]
fn a_hunk_is_staged_where_it_was_shown() {
    let repo: TestRepo = edited(
        "items.yml",
        records(&RECORDS).as_bytes(),
        records(&[("N", 5), ("A", 5), ("B", 5), ("C", 7), ("D", 5), ("E", 5)]).as_bytes(),
    );
    let hunk: DiffHunk = last_hunk(&repo, "items.yml", DiffSide::Unstaged);
    apply(&repo, "items.yml", HunkAction::Stage, &hunk, None).expect("stage");
    assert_eq!(sizes(&in_index(&repo, "items.yml")), "A5 B5 C7 D5 E5");
}

#[test]
fn one_of_two_equal_edits_is_undone_where_it_was_shown() {
    let new: String = records(&[("N", 5), ("A", 5), ("B", 5), ("C", 7), ("D", 7), ("E", 5)]);
    let repo: TestRepo = edited("items.yml", records(&RECORDS).as_bytes(), new.as_bytes());
    let hunk: DiffHunk = last_hunk(&repo, "items.yml", DiffSide::Unstaged);
    apply(&repo, "items.yml", HunkAction::Discard, &hunk, None).expect("discard");
    assert_eq!(sizes(&on_disk(&repo, "items.yml")), "N5 A5 B5 C7 D5 E5");

    put(&repo, "items.yml", new.as_bytes());
    repo.git_ok(&["add", "-A"]);
    let hunk: DiffHunk = last_hunk(&repo, "items.yml", DiffSide::Staged);
    apply(&repo, "items.yml", HunkAction::Unstage, &hunk, None).expect("unstage");
    assert_eq!(sizes(&in_index(&repo, "items.yml")), "N5 A5 B5 C7 D5 E5");
}

// ----------------------------------------------------------- order and last line

#[test]
fn one_pair_of_two_changed_lines_keeps_the_order_of_the_file() {
    let repo: TestRepo = edited("o.txt", b"a\nb\nc\nd\n", b"a\nB\nC\nd\n");
    let hunk: DiffHunk = last_hunk(&repo, "o.txt", DiffSide::Unstaged);
    // The hunk is " a -b -c +B +C d"; the user takes the pair b/B.
    apply(&repo, "o.txt", HunkAction::Stage, &hunk, Some(&[1, 3])).expect("stage");
    assert_eq!(show(&in_index(&repo, "o.txt")), show(b"a\nB\nc\nd\n"));

    repo.git_ok(&["reset", "-q"]);
    let hunk: DiffHunk = last_hunk(&repo, "o.txt", DiffSide::Unstaged);
    apply(&repo, "o.txt", HunkAction::Discard, &hunk, Some(&[2, 4])).expect("discard");
    assert_eq!(show(&on_disk(&repo, "o.txt")), show(b"a\nB\nc\nd\n"));
}

#[test]
fn a_file_without_a_final_line_break_never_gets_two_lines_joined() {
    let repo: TestRepo = edited(
        "e.conf",
        b"host=a\nport=80",
        b"host=a\nport=80\nuser=x\npass=y\n",
    );
    // " host=a -port=80(end) +port=80 +user=x +pass=y"
    let hunk: DiffHunk = last_hunk(&repo, "e.conf", DiffSide::Unstaged);
    apply(&repo, "e.conf", HunkAction::Stage, &hunk, Some(&[3])).expect("stage");
    assert_eq!(
        show(&in_index(&repo, "e.conf")),
        show(b"host=a\nport=80\nuser=x\n")
    );
}

// ------------------------------------------------------------------- stale diffs

#[test]
fn a_hunk_is_refused_when_the_file_was_saved_again() {
    let text = |value: &str| format!("1\n2\n3\n4\nvalue = {value}\n6\n7\n8\n9\n").into_bytes();
    for action in [HunkAction::Discard, HunkAction::Stage] {
        for lines in [None, Some(&[3usize, 4][..])] {
            let repo: TestRepo = edited("s.txt", &text("1"), &text("2"));
            let shown: DiffHunk = last_hunk(&repo, "s.txt", DiffSide::Unstaged);
            let newer: Vec<u8> = text("an hour of new work");
            put(&repo, "s.txt", &newer);
            let now: DiffHunk = last_hunk(&repo, "s.txt", DiffSide::Unstaged);
            assert_eq!(shown.header, now.header, "only the content differs");

            let refused = apply(&repo, "s.txt", action, &shown, lines);
            assert!(
                matches!(refused, Err(GitError::StaleDiff(_))),
                "{refused:?}"
            );
            assert_eq!(show(&on_disk(&repo, "s.txt")), show(&newer));
            assert_eq!(show(&in_index(&repo, "s.txt")), show(&text("1")));
        }
    }
}

// ------------------------------------------------------- renames, configuration

fn twenty_lines() -> String {
    (1..=20).map(|line| format!("line {line}\n")).collect()
}

#[test]
fn a_hunk_of_a_renamed_file_can_be_unstaged() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("old name.txt", &twenty_lines(), "base");
    repo.git_ok(&["mv", "old name.txt", "new name.txt"]);
    let edited: String = twenty_lines()
        .replace("line 2\n", "line two\n")
        .replace("line 19\n", "line nineteen\n");
    repo.write("new name.txt", &edited);
    repo.git_ok(&["add", "-A"]);

    let staged = |repo: &TestRepo| {
        file_diff(
            &repo.git,
            &repo.root(),
            &DiffRequest {
                path: "new name.txt",
                original_path: Some("old name.txt"),
                side: DiffSide::Staged,
                ignore_whitespace: false,
                context_lines: 3,
            },
        )
        .expect("diff")
    };
    let shown: FileDiff = staged(&repo);
    assert_eq!(shown.status, DiffFileStatus::Renamed);
    assert_eq!(shown.hunks.len(), 2);
    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "new name.txt",
            original_path: Some("old name.txt"),
            side: DiffSide::Staged,
            action: HunkAction::Unstage,
            hunk_id: &shown.hunks[1].id,
            line_indices: None,
            context_lines: 3,
        },
    )
    .expect("unstage one hunk");

    let left: FileDiff = staged(&repo);
    assert_eq!(left.status, DiffFileStatus::Renamed, "it is still renamed");
    assert_eq!(left.hunks.len(), 1);
    let index: String = String::from_utf8(in_index(&repo, "new name.txt")).expect("utf-8");
    assert_eq!(index, twenty_lines().replace("line 2\n", "line two\n"));
    assert_eq!(repo.read("new name.txt"), edited, "the file is untouched");
}

#[test]
fn the_users_diff_settings_do_not_break_partial_staging() {
    let repo: TestRepo = TestRepo::new();
    // Without the first folder, the path of the edited file names another file.
    put(&repo, "lib/config.txt", b"a\n\nb\n");
    put(&repo, "config.txt", b"a\n\nb\n");
    commit_all(&repo);
    for setting in [
        ["diff.noprefix", "true"],
        ["diff.mnemonicPrefix", "true"],
        ["diff.srcPrefix", "old/"],
        ["diff.dstPrefix", "new/"],
        ["diff.suppressBlankEmpty", "true"],
    ] {
        repo.git_ok(&["config", setting[0], setting[1]]);
    }
    put(&repo, "lib/config.txt", b"a\n\nB\n");
    let hunk: DiffHunk = last_hunk(&repo, "lib/config.txt", DiffSide::Unstaged);
    apply(&repo, "lib/config.txt", HunkAction::Stage, &hunk, None).expect("stage");
    assert_eq!(show(&in_index(&repo, "lib/config.txt")), show(b"a\n\nB\n"));
    assert_eq!(show(&in_index(&repo, "config.txt")), show(b"a\n\nb\n"));
}

// -------------------------------------------------------------- whole-file actions

#[test]
fn staging_everything_leaves_open_conflicts_alone() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("[c] onflict.txt", "base\n", "base");
    repo.git_ok(&["switch", "-qc", "other"]);
    repo.commit_file("[c] onflict.txt", "theirs\n", "theirs");
    repo.git_ok(&["switch", "-q", "main"]);
    repo.commit_file("[c] onflict.txt", "ours\n", "ours");
    let merge = repo
        .git
        .run_unchecked(&repo.root(), ["merge", "-q", "other"], None)
        .expect("merge runs");
    assert!(!merge.status.success(), "the merge stops with a conflict");
    repo.write("new.txt", "new\n");
    repo.write("sub/[c] onflict.txt", "not the conflicted one\n");

    stage_all(&repo.git, &repo.root()).expect("stage all");

    let status = read_status(&repo.git, &repo.root()).expect("status");
    let conflicted: Vec<&str> = status
        .files
        .iter()
        .filter(|file| file.conflicted)
        .map(|file| file.path.as_str())
        .collect();
    assert_eq!(conflicted, ["[c] onflict.txt"]);
    let staged: Vec<&str> = status
        .files
        .iter()
        .filter(|file| file.staged.is_some())
        .map(|file| file.path.as_str())
        .collect();
    assert_eq!(staged, ["new.txt", "sub/[c] onflict.txt"]);
}

#[test]
fn a_file_edited_after_staging_can_be_unstaged_before_the_first_commit() {
    let repo: TestRepo = TestRepo::new();
    repo.write("a.txt", "one\n");
    repo.git_ok(&["add", "-A"]);
    repo.write("a.txt", "two\n");
    unstage_paths(&repo.git, &repo.root(), &["a.txt".to_owned()]).expect("unstage");
    let status = read_status(&repo.git, &repo.root()).expect("status");
    assert_eq!(status.files[0].staged, None);
    assert_eq!(repo.read("a.txt"), "two\n");
}

// ---------------------------------------------- comparison with an exact model

fn split(bytes: &[u8]) -> Vec<Vec<u8>> {
    bytes
        .split_inclusive(|byte| *byte == b'\n')
        .map(<[u8]>::to_vec)
        .collect()
}

/// What a user means by "take these changes": the file with exactly those
/// lines changed, at the position the diff names. Old and new lines of a
/// block belong together in pairs, and only the last line of a file may end
/// without a line break.
fn expected(target: &[u8], hunk: &DiffHunk, selected: Option<&[usize]>, reverse: bool) -> Vec<u8> {
    let target: Vec<Vec<u8>> = split(target);
    let (start, count) = if reverse {
        (hunk.new_start, hunk.new_lines)
    } else {
        (hunk.old_start, hunk.old_lines)
    };
    let mut at: usize = start as usize - usize::from(count > 0);
    let mut out: Vec<Vec<u8>> = target[..at].to_vec();
    let chosen = |index: usize| selected.is_none_or(|list: &[usize]| list.contains(&index));

    // Numbers of the lines in the order of the pairs.
    let mut order: Vec<usize> = Vec::new();
    let mut old: Vec<usize> = Vec::new();
    let mut new: Vec<usize> = Vec::new();
    let flush = |old: &mut Vec<usize>, new: &mut Vec<usize>, order: &mut Vec<usize>| {
        if selected.is_none() {
            order.append(old);
            order.append(new);
        }
        for pair in 0..old.len().max(new.len()) {
            order.extend(old.get(pair));
            order.extend(new.get(pair));
        }
        old.clear();
        new.clear();
    };
    for (index, line) in hunk.lines.iter().enumerate() {
        match line.kind {
            DiffLineKind::Delete => old.push(index),
            DiffLineKind::Add => new.push(index),
            DiffLineKind::Context => {
                flush(&mut old, &mut new, &mut order);
                order.push(index);
            }
        }
    }
    flush(&mut old, &mut new, &mut order);

    for index in order {
        let line = &hunk.lines[index];
        let (present, wanted) = match (line.kind, reverse) {
            (DiffLineKind::Context, _) => (true, true),
            (DiffLineKind::Add, false) | (DiffLineKind::Delete, true) => (false, chosen(index)),
            (DiffLineKind::Delete, false) | (DiffLineKind::Add, true) => (true, !chosen(index)),
        };
        if present {
            assert_eq!(
                show(target[at].strip_suffix(b"\n").unwrap_or(&target[at])),
                show(line.content.as_bytes()),
                "the diff describes the target"
            );
            if wanted {
                out.push(target[at].clone());
            }
            at += 1;
        } else if wanted {
            let end: &[u8] = if line.no_newline_at_end { b"" } else { b"\n" };
            out.push([line.content.as_bytes(), end].concat());
        }
    }
    out.extend_from_slice(&target[at..]);
    let last: usize = out.len().saturating_sub(1);
    for line in &mut out[..last] {
        if !line.ends_with(b"\n") {
            line.push(b'\n');
        }
    }
    out.concat()
}

struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % limit.max(1) as u64).expect("small")
    }

    fn chance(&mut self, percent: usize) -> bool {
        self.below(100) < percent
    }

    /// A small file and an edited version of it. Few different words make
    /// many places look alike, which is what goes wrong first.
    fn edit(&mut self) -> (Vec<u8>, Vec<u8>) {
        const WORDS: [&str; 7] = ["a", "b", "", "}", "x = 1", "  y", "z"];
        let count: usize = self.below(26);
        let mut lines: Vec<String> = (0..count)
            .map(|_| WORDS[self.below(WORDS.len())].to_owned())
            .collect();
        let old: Vec<u8> = self.join(&lines);
        for _ in 0..=self.below(4) {
            let at: usize = self.below(lines.len() + 1);
            match self.below(3) {
                0 if at < lines.len() => {
                    lines.remove(at);
                }
                1 if at < lines.len() => lines[at] = format!("new {}", self.below(3)),
                _ => {
                    for _ in 0..=self.below(5) {
                        lines.insert(at, WORDS[self.below(WORDS.len())].to_owned());
                    }
                }
            }
        }
        let new: Vec<u8> = self.join(&lines);
        (old, new)
    }

    fn join(&mut self, lines: &[String]) -> Vec<u8> {
        let mut text: String = lines.join("\n");
        if !lines.is_empty() && self.chance(70) {
            text.push('\n');
        }
        text.into_bytes()
    }
}

fn compare_with_the_model(action: HunkAction, seed: u64) {
    let files: usize = std::env::var("RUSTGIT_STAGING_FILES")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(40);
    let mut random: Random = Random(seed);
    let pairs: Vec<(Vec<u8>, Vec<u8>)> = (0..files).map(|_| random.edit()).collect();
    let repo: TestRepo = TestRepo::new();
    let name = |number: usize| format!("f{number:03}.txt");
    for (number, (old, _)) in pairs.iter().enumerate() {
        put(&repo, &name(number), old);
    }
    commit_all(&repo);
    for (number, (_, new)) in pairs.iter().enumerate() {
        put(&repo, &name(number), new);
    }
    if action == HunkAction::Unstage {
        repo.git_ok(&["add", "-A"]);
    }
    let reverse: bool = action != HunkAction::Stage;
    for (number, (old, new)) in pairs.iter().enumerate() {
        let path: String = name(number);
        let shown: FileDiff = diff(&repo, &path, side_of(action));
        if shown.hunks.is_empty() {
            continue;
        }
        let hunk: &DiffHunk = &shown.hunks[random.below(shown.hunks.len())];
        let mut lines: Vec<usize> = (0..hunk.lines.len())
            .filter(|index| hunk.lines[*index].kind != DiffLineKind::Context)
            .collect();
        let whole: bool = shown.status != DiffFileStatus::Modified || random.chance(40);
        if !whole {
            let spare: usize = lines[random.below(lines.len())];
            lines.retain(|_| random.chance(50));
            if lines.is_empty() {
                lines.push(spare);
            }
        }
        let selected: Option<&[usize]> = (!whole).then_some(&lines[..]);
        let want: Vec<u8> = expected(if reverse { new } else { old }, hunk, selected, reverse);
        let what: String = format!(
            "{action:?} {path} {} lines {selected:?}\n  old {}\n  new {}",
            hunk.header,
            show(old),
            show(new)
        );
        apply(&repo, &path, action, hunk, selected).unwrap_or_else(|error| {
            panic!("{what}\n  {error}");
        });
        let got: Vec<u8> = if action == HunkAction::Discard {
            on_disk(&repo, &path)
        } else {
            in_index(&repo, &path)
        };
        assert_eq!(show(&got), show(&want), "{what}");
    }
}

#[test]
fn staging_random_edits_matches_the_model() {
    compare_with_the_model(HunkAction::Stage, 0x9E37_79B9_7F4A_7C15);
}

#[test]
fn unstaging_random_edits_matches_the_model() {
    compare_with_the_model(HunkAction::Unstage, 0xD1B5_4A32_D192_ED03);
}

#[test]
fn discarding_random_edits_matches_the_model() {
    compare_with_the_model(HunkAction::Discard, 0xA076_1D64_78BD_642F);
}

/// `core.autocrlf` is on in Git for Windows. A shell script with LF must not
/// come back with CRLF because one part of it was discarded.
#[test]
fn discarding_a_part_keeps_the_line_breaks_of_the_file() {
    for (setting, line_break) in [("true", "\n"), ("input", "\r\n")] {
        let lines = |second: &str| {
            [
                "#!/bin/sh",
                second,
                "3",
                "4",
                "5",
                "6",
                "7",
                "8",
                "9",
                "end",
            ]
            .map(|line| format!("{line}{line_break}"))
            .concat()
        };
        let repo: TestRepo = edited("run.sh", b"", b"");
        repo.git_ok(&["config", "core.autocrlf", setting]);
        put(&repo, "run.sh", lines("2").as_bytes());
        commit_all(&repo);
        put(&repo, "run.sh", lines("two").as_bytes());

        let changed: FileDiff = diff(&repo, "run.sh", DiffSide::Unstaged);
        apply(
            &repo,
            "run.sh",
            HunkAction::Discard,
            &changed.hunks[0],
            None,
        )
        .expect("discard");
        assert_eq!(
            String::from_utf8_lossy(&on_disk(&repo, "run.sh")),
            lines("2"),
            "autocrlf={setting}"
        );
    }
}
