//! Staging, diff, partial staging and commit tests against real repositories.

mod support;

use rustgit_git_engine::commit::SigningMode;
use rustgit_git_engine::{
    ChangeKind, DiffFileStatus, DiffHunk, DiffLineKind, DiffRequest, DiffSide, FileDiff,
    FileStatus, GitError, HunkAction, HunkRequest, StatusSnapshot, UntrackedDirectory, apply_hunk,
    change_totals, commit_context, create_commit, discard_paths, file_diff,
    list_untracked_directory, read_status, set_commit_identity, stage_all, stage_paths,
    unstage_all, unstage_paths,
};
use support::TestRepo;

fn paths(values: &[&str]) -> Vec<String> {
    values
        .iter()
        .map(|value: &&str| (*value).to_owned())
        .collect()
}

fn status_of(repo: &TestRepo, path: &str) -> Option<FileStatus> {
    read_status(&repo.git, &repo.root())
        .expect("status")
        .files
        .into_iter()
        .find(|file: &FileStatus| file.path == path)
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

const TEN_LINES: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";

#[test]
fn stage_and_unstage_individual_paths() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    repo.write("a.txt", "changed\n");
    repo.write("new file.txt", "new\n");

    stage_paths(&repo.git, &repo.root(), &paths(&["a.txt", "new file.txt"])).expect("stage");
    assert_eq!(
        status_of(&repo, "a.txt").expect("a").staged,
        Some(ChangeKind::Modified)
    );
    assert_eq!(
        status_of(&repo, "new file.txt").expect("n").staged,
        Some(ChangeKind::Added)
    );

    unstage_paths(&repo.git, &repo.root(), &paths(&["a.txt"])).expect("unstage");
    let a: FileStatus = status_of(&repo, "a.txt").expect("a");
    assert_eq!((a.staged, a.unstaged), (None, Some(ChangeKind::Modified)));
    assert_eq!(repo.read("a.txt"), "changed\n", "working tree untouched");
}

#[test]
fn staging_a_deletion() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("gone.txt", "x\n", "initial");
    std::fs::remove_file(repo.root().join("gone.txt")).expect("remove");
    stage_paths(&repo.git, &repo.root(), &paths(&["gone.txt"])).expect("stage");
    assert_eq!(
        status_of(&repo, "gone.txt").expect("gone").staged,
        Some(ChangeKind::Deleted)
    );
}

#[test]
fn paths_are_literal_not_globs() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("keep.txt", "k\n", "initial");
    repo.write("[ab].txt", "literal\n");
    repo.write("a.txt", "glob match\n");

    stage_paths(&repo.git, &repo.root(), &paths(&["[ab].txt"])).expect("stage");
    assert_eq!(
        status_of(&repo, "[ab].txt").expect("lit").staged,
        Some(ChangeKind::Added)
    );
    assert_eq!(
        status_of(&repo, "a.txt").expect("a").staged,
        None,
        "glob must not expand"
    );
}

#[test]
fn unstage_before_first_commit() {
    let repo: TestRepo = TestRepo::new();
    repo.write("first.txt", "1\n");
    stage_paths(&repo.git, &repo.root(), &paths(&["first.txt"])).expect("stage");
    unstage_paths(&repo.git, &repo.root(), &paths(&["first.txt"])).expect("unstage");
    assert_eq!(
        status_of(&repo, "first.txt").expect("f").unstaged,
        Some(ChangeKind::Untracked)
    );
}

#[test]
fn stage_all_and_unstage_all() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    repo.write("a.txt", "b\n");
    repo.write("b.txt", "b\n");
    stage_all(&repo.git, &repo.root()).expect("stage all");
    let staged: usize = read_status(&repo.git, &repo.root())
        .expect("status")
        .files
        .iter()
        .filter(|file: &&FileStatus| file.staged.is_some())
        .count();
    assert_eq!(staged, 2);

    unstage_all(&repo.git, &repo.root()).expect("unstage all");
    let status: StatusSnapshot = read_status(&repo.git, &repo.root()).expect("status");
    assert!(
        status
            .files
            .iter()
            .all(|file: &FileStatus| file.staged.is_none())
    );
}

#[test]
fn rejects_paths_outside_the_repository() {
    let repo: TestRepo = TestRepo::new();
    for bad in ["../outside.txt", "/etc/passwd", "C:/Windows/win.ini"] {
        let result = stage_paths(&repo.git, &repo.root(), &paths(&[bad]));
        assert!(
            matches!(result, Err(GitError::InvalidRequest(_))),
            "{bad}: {result:?}"
        );
    }
    assert!(matches!(
        discard_paths(&repo.git, &repo.root(), &[]),
        Err(GitError::InvalidRequest(_))
    ));
}

#[test]
fn discard_restores_tracked_deletes_untracked_and_keeps_staged() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("t.txt", "original\n", "initial");
    repo.write("t.txt", "staged\n");
    repo.git_ok(&["add", "t.txt"]);
    repo.write("t.txt", "staged\nunstaged\n");
    repo.write("junk.log", "junk\n");

    discard_paths(&repo.git, &repo.root(), &paths(&["t.txt", "junk.log"])).expect("discard");

    assert_eq!(
        repo.read("t.txt"),
        "staged\n",
        "restored from the index, not HEAD"
    );
    assert!(!repo.root().join("junk.log").exists());
    let t: FileStatus = status_of(&repo, "t.txt").expect("t");
    assert_eq!((t.staged, t.unstaged), (Some(ChangeKind::Modified), None));
}

/// A converter that cannot run, or that shows something else, must not come
/// between the user and a new file.
#[test]
fn a_new_file_is_shown_as_it_is() {
    let repo: TestRepo = TestRepo::new();
    repo.git_ok(&["config", "diff.pretty.textconv", "no-such-program"]);
    repo.write(".gitattributes", "*.txt diff=pretty\n");
    repo.write("new.txt", "as written\n");
    let diff = file_diff(
        &repo.git,
        &repo.root(),
        &DiffRequest {
            path: "new.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            ignore_whitespace: false,
            context_lines: 3,
        },
    )
    .expect("diff");
    assert_eq!(diff.hunks[0].lines[0].content, "as written");
}

#[test]
fn diffs_for_each_side_and_untracked_files() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("f.txt", "one\ntwo\n", "initial");
    repo.write("f.txt", "one\nTWO\n");
    repo.git_ok(&["add", "f.txt"]);
    repo.write("f.txt", "one\nTWO\nthree\n");
    repo.write("new.txt", "hello\nworld\n");

    let staged: FileDiff = diff(&repo, "f.txt", DiffSide::Staged);
    assert_eq!((staged.added, staged.deleted), (1, 1));
    assert_eq!(staged.status, DiffFileStatus::Modified);

    let unstaged: FileDiff = diff(&repo, "f.txt", DiffSide::Unstaged);
    assert_eq!((unstaged.added, unstaged.deleted), (1, 0));
    let added_line = unstaged.hunks[0]
        .lines
        .iter()
        .find(|line| line.kind == DiffLineKind::Add)
        .expect("add line");
    assert_eq!(added_line.content, "three");
    assert_eq!(added_line.new_line, Some(3));

    let untracked: FileDiff = diff(&repo, "new.txt", DiffSide::Unstaged);
    assert_eq!(untracked.status, DiffFileStatus::Untracked);
    assert_eq!(untracked.added, 2);
}

#[test]
fn binary_files_are_flagged() {
    let repo: TestRepo = TestRepo::new();
    std::fs::write(repo.root().join("blob.bin"), [0u8, 1, 2, 3, 0, 255]).expect("write");
    repo.git_ok(&["add", "blob.bin"]);
    let staged: FileDiff = diff(&repo, "blob.bin", DiffSide::Staged);
    assert!(staged.binary);
    assert!(staged.hunks.is_empty());
}

fn two_hunk_repo() -> TestRepo {
    let repo: TestRepo = TestRepo::new();
    let original: String = format!("{TEN_LINES}11\n12\n13\n14\n15\n16\n17\n18\n19\n20\n");
    repo.commit_file("f.txt", &original, "initial");
    repo.write(
        "f.txt",
        &original
            .replace("2\n", "two\n")
            .replace("19\n", "nineteen\n"),
    );
    repo
}

#[test]
fn stage_and_unstage_a_single_hunk() {
    let repo: TestRepo = two_hunk_repo();
    let before: FileDiff = diff(&repo, "f.txt", DiffSide::Unstaged);
    assert_eq!(before.hunks.len(), 2);
    let second: String = before.hunks[1].id.clone();

    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            action: HunkAction::Stage,
            hunk_id: &second,
            line_indices: None,
            context_lines: 3,
        },
    )
    .expect("stage hunk");

    let staged: FileDiff = diff(&repo, "f.txt", DiffSide::Staged);
    assert_eq!(staged.hunks.len(), 1);
    assert!(
        staged.hunks[0]
            .lines
            .iter()
            .any(|line| line.content == "nineteen")
    );
    let f: FileStatus = status_of(&repo, "f.txt").expect("f");
    assert!(
        f.staged.is_some() && f.unstaged.is_some(),
        "partially staged"
    );

    let staged_id: String = staged.hunks[0].id.clone();
    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Staged,
            action: HunkAction::Unstage,
            hunk_id: &staged_id,
            line_indices: None,
            context_lines: 3,
        },
    )
    .expect("unstage hunk");
    assert_eq!(status_of(&repo, "f.txt").expect("f").staged, None);
}

#[test]
fn the_status_tells_one_staged_version_from_the_next() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("f.txt", "one\n", "initial");
    let edited_after_staging = |staged: &str| -> FileStatus {
        repo.write("f.txt", staged);
        stage_paths(&repo.git, &repo.root(), &paths(&["f.txt"])).expect("stage");
        repo.write("f.txt", "four\n");
        status_of(&repo, "f.txt").expect("f")
    };
    let first: FileStatus = edited_after_staging("two\n");
    assert_eq!(first, edited_after_staging("two\n"));
    let second: FileStatus = edited_after_staging("three\n");
    assert_eq!(
        (first.staged, first.unstaged),
        (second.staged, second.unstaged)
    );
    assert_ne!(first.index_id, second.index_id);
}

#[test]
fn stage_selected_lines_only() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("f.txt", "a\nb\nc\nd\n", "initial");
    repo.write("f.txt", "a\nB\nC\nd\n");
    let hunk: DiffHunk = diff(&repo, "f.txt", DiffSide::Unstaged).hunks[0].clone();
    let pick: Vec<usize> = hunk
        .lines
        .iter()
        .enumerate()
        .filter(|(_, line)| matches!(line.content.as_str(), "b" | "B"))
        .map(|(index, _)| index)
        .collect();

    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            action: HunkAction::Stage,
            hunk_id: &hunk.id,
            line_indices: Some(&pick),
            context_lines: 3,
        },
    )
    .expect("stage lines");

    let index_content: String = repo.git_ok(&["show", ":f.txt"]);
    assert_eq!(index_content, "a\nB\nc\nd\n");
    assert_eq!(repo.read("f.txt"), "a\nB\nC\nd\n", "working tree untouched");
}

#[test]
fn discard_selected_lines_only() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("f.txt", "a\nb\nc\n", "initial");
    repo.write("f.txt", "a\nX\nb\nY\nc\n");
    let hunk: DiffHunk = diff(&repo, "f.txt", DiffSide::Unstaged).hunks[0].clone();
    let x: usize = hunk
        .lines
        .iter()
        .position(|line| line.content == "X")
        .expect("X");

    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            action: HunkAction::Discard,
            hunk_id: &hunk.id,
            line_indices: Some(&[x]),
            context_lines: 3,
        },
    )
    .expect("discard line");
    assert_eq!(repo.read("f.txt"), "a\nb\nY\nc\n");
}

#[test]
fn stale_hunks_and_invalid_combinations_are_rejected() {
    let repo: TestRepo = two_hunk_repo();
    let stale = apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            action: HunkAction::Stage,
            hunk_id: "0000000000000000",
            line_indices: None,
            context_lines: 3,
        },
    );
    assert!(matches!(stale, Err(GitError::StaleDiff(_))), "{stale:?}");

    let wrong_side = apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "f.txt",
            original_path: None,
            side: DiffSide::Staged,
            action: HunkAction::Stage,
            hunk_id: "0000000000000000",
            line_indices: None,
            context_lines: 3,
        },
    );
    assert!(matches!(wrong_side, Err(GitError::InvalidRequest(_))));
}

#[test]
fn staging_a_hunk_of_an_untracked_file_stages_the_file() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("base.txt", "b\n", "initial");
    repo.write("new.txt", "1\n2\n");
    let id: String = diff(&repo, "new.txt", DiffSide::Unstaged).hunks[0]
        .id
        .clone();
    apply_hunk(
        &repo.git,
        &repo.root(),
        &HunkRequest {
            path: "new.txt",
            original_path: None,
            side: DiffSide::Unstaged,
            action: HunkAction::Stage,
            hunk_id: &id,
            line_indices: None,
            context_lines: 3,
        },
    )
    .expect("stage untracked");
    assert_eq!(
        status_of(&repo, "new.txt").expect("n").staged,
        Some(ChangeKind::Added)
    );
}

#[test]
fn totals_count_staged_lines() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("f.txt", "a\nb\n", "initial");
    repo.write("f.txt", "a\nB\nc\n");
    repo.git_ok(&["add", "f.txt"]);
    let totals = change_totals(&repo.git, &repo.root(), DiffSide::Staged).expect("totals");
    assert_eq!((totals.added, totals.deleted), (2, 1));
    assert_eq!(totals.files[0].path, "f.txt");
}

#[test]
fn commit_amend_and_context() {
    let repo: TestRepo = TestRepo::new();
    let empty = commit_context(&repo.git, &repo.root()).expect("context");
    assert_eq!(empty.head, None);
    assert_eq!(empty.author_name.as_deref(), Some("RustGit Test"));
    assert_eq!(empty.signing, SigningMode::Off);

    repo.write(
        "a.txt", "a
",
    );
    stage_paths(&repo.git, &repo.root(), &paths(&["a.txt"])).expect("stage");
    let created = create_commit(
        &repo.git,
        &repo.root(),
        "Add a

Body text.",
        false,
    )
    .expect("commit");
    assert_eq!(created.summary, "Add a");
    assert_eq!(created.oid, repo.git_ok(&["rev-parse", "HEAD"]).trim());
    let context = commit_context(&repo.git, &repo.root()).expect("context");
    let head = context.head.expect("head");
    assert_eq!(
        head.message,
        "Add a

Body text."
    );
    assert_eq!(head.summary, "Add a");
    assert_eq!(head.on_upstream, None);

    let amended = create_commit(&repo.git, &repo.root(), "Add file a", true).expect("amend");
    assert_eq!(amended.summary, "Add file a");
    assert_eq!(repo.git_ok(&["rev-list", "--count", "HEAD"]).trim(), "1");
}

/// `commit.cleanup=strip` is meant for the comment lines of an editor.
#[test]
fn a_message_may_begin_with_a_number_sign() {
    let repo: TestRepo = TestRepo::new();
    repo.git_ok(&["config", "commit.cleanup", "strip"]);
    repo.write("a.txt", "a\n");
    stage_paths(&repo.git, &repo.root(), &paths(&["a.txt"])).expect("stage");
    let message: &str = "#123 Fix the crash\n\n# Details\n- item";
    let created = create_commit(&repo.git, &repo.root(), message, false).expect("commit");
    assert_eq!(created.summary, "#123 Fix the crash");
    assert_eq!(
        repo.git_ok(&["log", "-1", "--format=%B"]).trim_end(),
        message
    );
}

#[test]
fn commit_requires_identity() {
    let repo: TestRepo = TestRepo::new();
    repo.git_ok(&["config", "user.email", ""]);
    repo.write(
        "a.txt", "a
",
    );
    stage_paths(&repo.git, &repo.root(), &paths(&["a.txt"])).expect("stage");
    // An empty value counts as missing. (Global config could still supply a
    // value on a developer machine, so only assert the typed error when the
    // effective value is empty.)
    let context = commit_context(&repo.git, &repo.root()).expect("context");
    if context.author_email.is_none() {
        let result = create_commit(&repo.git, &repo.root(), "msg", false);
        assert!(
            matches!(result, Err(GitError::IdentityMissing(_))),
            "{result:?}"
        );
    }
}

#[test]
fn commit_failures_are_reported_with_stderr() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");

    let empty = create_commit(&repo.git, &repo.root(), "nothing staged", false);
    assert!(matches!(empty, Err(GitError::NothingToCommit)), "{empty:?}");

    assert!(matches!(
        create_commit(&repo.git, &repo.root(), "   ", false),
        Err(GitError::InvalidRequest(_))
    ));

    let hook = repo.root().join(".git/hooks/pre-commit");
    std::fs::write(&hook, "#!/bin/sh\necho 'blocked by policy' >&2\nexit 1\n").expect("hook");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).expect("chmod");
    }
    repo.write("a.txt", "b\n");
    stage_paths(&repo.git, &repo.root(), &paths(&["a.txt"])).expect("stage");
    let rejected = create_commit(&repo.git, &repo.root(), "should fail", false);
    match rejected {
        Err(GitError::CommandFailed { stderr, .. }) => {
            assert!(stderr.contains("blocked by policy"), "{stderr}")
        }
        other => panic!("expected hook failure, got {other:?}"),
    }
    assert_eq!(
        status_of(&repo, "a.txt").expect("a").staged,
        Some(ChangeKind::Modified),
        "index kept"
    );
}

#[test]
fn commit_context_reports_the_configured_signing_format() {
    let repo: TestRepo = TestRepo::new();
    repo.git_ok(&["config", "commit.gpgSign", "yes"]);
    repo.git_ok(&["config", "gpg.format", "ssh"]);
    let context = commit_context(&repo.git, &repo.root()).expect("context");
    assert_eq!(context.signing, SigningMode::Ssh);

    repo.git_ok(&["config", "commit.gpgSign", "0"]);
    let context = commit_context(&repo.git, &repo.root()).expect("context");
    assert_eq!(context.signing, SigningMode::Off);
}

#[test]
fn diff_of_a_rename_whose_old_name_was_reused() {
    let repo: TestRepo = TestRepo::new();
    let original: String = (1..=20).map(|line: u32| format!("line {line}\n")).collect();
    repo.commit_file("old.txt", &original, "initial");
    repo.git_ok(&["mv", "old.txt", "new.txt"]);
    repo.write("new.txt", &format!("{original}one more\n"));
    repo.write("old.txt", "a different file\n");
    repo.git_ok(&["add", "--", "new.txt", "old.txt"]);

    let diff: FileDiff = file_diff(
        &repo.git,
        &repo.root(),
        &DiffRequest {
            path: "new.txt",
            original_path: Some("old.txt"),
            side: DiffSide::Staged,
            ignore_whitespace: false,
            context_lines: 3,
        },
    )
    .expect("diff of the renamed file");
    // Only new.txt's diff is parsed; old.txt (now a different file) is not mixed in.
    // With old.txt still present Git reports new.txt as a new file.
    assert_eq!(diff.path, "new.txt");
    assert_eq!((diff.added, diff.deleted), (21, 0));
}

#[test]
fn repository_identity_is_saved_used_for_commits_and_validated() {
    let repo = TestRepo::new();
    let context = set_commit_identity(
        &repo.git,
        &repo.root(),
        "Example Author",
        "author@example.test",
    )
    .expect("save identity");
    assert_eq!(context.author_name.as_deref(), Some("Example Author"));
    assert_eq!(context.author_email.as_deref(), Some("author@example.test"));
    assert!(matches!(
        set_commit_identity(&repo.git, &repo.root(), "Bad\nName", "a@example.test"),
        Err(GitError::InvalidRequest(_))
    ));
    assert!(matches!(
        set_commit_identity(&repo.git, &repo.root(), "Other", "  "),
        Err(GitError::InvalidRequest(_))
    ));
    assert_eq!(
        repo.git_ok(&["config", "--local", "user.name"]).trim(),
        "Example Author"
    );
    repo.write("identity.txt", "content\n");
    stage_all(&repo.git, &repo.root()).expect("stage");
    create_commit(&repo.git, &repo.root(), "Identity test", false).expect("commit");
    assert_eq!(
        repo.git_ok(&["log", "-1", "--format=%an <%ae>"]).trim(),
        "Example Author <author@example.test>"
    );
}

#[test]
fn untracked_directories_collapse_expand_and_discard() {
    let repo = TestRepo::new();
    repo.commit_file("tracked.txt", "ok\n", "initial");
    repo.write("new_dir/a.txt", "a\n");
    repo.write("new_dir/sub/b.txt", "b\n");
    repo.write("new_dir/sub/c.txt", "c\n");

    let status = read_status(&repo.git, &repo.root()).expect("status");
    let dir_entry = status
        .files
        .iter()
        .find(|file| file.path == "new_dir/")
        .expect("collapsed folder entry");
    assert_eq!(dir_entry.unstaged, Some(ChangeKind::Untracked));
    assert_eq!(dir_entry.untracked_count, Some(3));
    assert!(!dir_entry.untracked_count_capped);

    let listing: UntrackedDirectory =
        list_untracked_directory(&repo.git, &repo.root(), "new_dir/", 2).expect("list");
    assert_eq!(listing.files, vec!["new_dir/a.txt", "new_dir/sub/b.txt"]);
    assert!(listing.truncated);

    // Discarding one file inside a collapsed untracked folder keeps siblings intact.
    discard_paths(&repo.git, &repo.root(), &paths(&["new_dir/a.txt"])).expect("discard one");
    assert!(!repo.root().join("new_dir/a.txt").exists());
    assert!(repo.root().join("new_dir/sub/b.txt").exists());

    // Discarding the collapsed folder removes all remaining untracked files inside it.
    discard_paths(&repo.git, &repo.root(), &paths(&["new_dir/"])).expect("discard dir");
    assert!(!repo.root().join("new_dir").exists());
}

#[test]
fn discarding_a_new_folder_keeps_ignored_files_in_it() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file(".gitignore", "*.env\n", "ignore");
    repo.write("new/a.txt", "a\n");
    repo.write("new/secret.env", "key\n");
    discard_paths(&repo.git, &repo.root(), &paths(&["new/"])).expect("discard");
    assert!(!repo.root().join("new/a.txt").exists());
    assert!(repo.root().join("new/secret.env").is_file());
}

#[test]
fn untracked_folder_counts_leave_out_ignored_files() {
    let repo = TestRepo::new();
    repo.commit_file(
        ".gitignore",
        "node_modules/
*.log
",
        "ignore",
    );
    repo.write(
        "newpkg/index.js",
        "x
",
    );
    repo.write(
        "newpkg/debug.log",
        "x
",
    );
    for index in 0..20 {
        repo.write(
            &format!("newpkg/node_modules/dep/{index}.js"),
            "x
",
        );
    }
    repo.write(
        "other/a.txt",
        "a
",
    );
    repo.write(
        "other/b.txt",
        "b
",
    );

    let status = read_status(&repo.git, &repo.root()).expect("status");
    let count = |path: &str| {
        let folder = status
            .files
            .iter()
            .find(|file| file.path == path)
            .unwrap_or_else(|| panic!("{path} missing from {:?}", status.files));
        assert!(!folder.untracked_count_capped);
        folder.untracked_count
    };
    assert_eq!(count("newpkg/"), Some(1));
    assert_eq!(count("other/"), Some(2));
}

#[test]
fn a_folder_that_took_the_name_of_a_deleted_file_is_not_deleted_with_it() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("config", "old\n", "a file");
    std::fs::remove_file(repo.root().join("config")).expect("delete the file");
    repo.write("config/new.txt", "never committed\n");

    let refused = discard_paths(&repo.git, &repo.root(), &paths(&["config"]));
    assert!(
        matches!(&refused, Err(GitError::InvalidRequest(text)) if text.contains("config/new.txt")),
        "{refused:?}"
    );
    assert_eq!(repo.read("config/new.txt"), "never committed\n");

    // An empty folder holds nothing to lose.
    std::fs::remove_file(repo.root().join("config/new.txt")).expect("empty it");
    discard_paths(&repo.git, &repo.root(), &paths(&["config"])).expect("discard");
    assert_eq!(repo.read("config"), "old\n");
}

#[test]
fn a_file_that_took_the_name_of_a_deleted_folder_is_not_deleted_with_it() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("lib/a.txt", "a\n", "a folder");
    std::fs::remove_dir_all(repo.root().join("lib")).expect("delete the folder");
    repo.write("lib", "never committed\n");

    let refused = discard_paths(&repo.git, &repo.root(), &paths(&["lib/a.txt"]));
    assert!(
        matches!(refused, Err(GitError::InvalidRequest(_))),
        "{refused:?}"
    );
    assert_eq!(repo.read("lib"), "never committed\n");

    // Whoever gives up both gets the folder back.
    discard_paths(&repo.git, &repo.root(), &paths(&["lib", "lib/a.txt"])).expect("discard both");
    assert_eq!(repo.read("lib/a.txt"), "a\n");
}

#[test]
fn a_name_that_begins_with_a_space_is_not_taken_for_another_one() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    repo.write(" notes.txt", "to be deleted\n");
    repo.write("notes.txt", "never committed\n");

    let listed = status_of(&repo, " notes.txt").expect("listed as it is called");
    discard_paths(&repo.git, &repo.root(), &[listed.path]).expect("discard");
    assert_eq!(repo.read("notes.txt"), "never committed\n");
    assert!(status_of(&repo, " notes.txt").is_none(), "it is deleted");
}

#[cfg(windows)]
#[test]
fn deleting_a_file_never_hits_the_one_that_windows_opens_instead() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("data", "committed\n", "initial");
    repo.write("data", "edited\n");
    // Only in this form does Windows keep the dot, as WSL does.
    let real: String = format!(r"\\?\{}\data.", repo.root().display());
    std::fs::write(&real, "from elsewhere\n").expect("write");
    assert!(status_of(&repo, "data.").is_some(), "Git lists it");

    let refused = discard_paths(&repo.git, &repo.root(), &paths(&["data."]));
    assert!(
        matches!(&refused, Err(GitError::InvalidRequest(text)) if text.contains("'data.'")),
        "{refused:?}"
    );
    assert_eq!(repo.read("data"), "edited\n");
    std::fs::remove_file(&real).expect("clean up");
}
