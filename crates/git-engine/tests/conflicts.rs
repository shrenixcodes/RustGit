//! Resolving a conflicted file: no byte is lost that the user did not change,
//! and nothing is written over content the user has not seen.

mod support;

use rustgit_git_engine::{
    ConflictResolution, ConflictVersions, GitError, GitResult, StatusSnapshot, TextEncoding,
    conflict_versions, read_status, reopen_conflict, resolve_conflict,
};
use support::TestRepo;

const FILE: &str = "file.txt";

/// A merge that stopped because both sides changed `file.txt`.
/// `None` for a side means that it deleted the file.
fn conflicted(base: &[u8], ours: Option<&[u8]>, theirs: Option<&[u8]>) -> TestRepo {
    let repo: TestRepo = TestRepo::new();
    let commit = |content: Option<&[u8]>| {
        let path = repo.root().join(FILE);
        match content {
            Some(content) => std::fs::write(path, content).expect("write"),
            None => std::fs::remove_file(path).expect("delete"),
        }
        repo.git_ok(&["add", "-A"]);
        repo.git_ok(&["commit", "-qm", "change"]);
    };
    commit(Some(base));
    repo.git_ok(&["switch", "-qc", "other"]);
    commit(theirs);
    repo.git_ok(&["switch", "-q", "main"]);
    commit(ours);
    let merge = repo
        .git
        .run_unchecked(&repo.root(), ["merge", "-q", "other"], None)
        .expect("merge runs");
    assert!(!merge.status.success(), "the merge stops with a conflict");
    repo
}

fn versions(repo: &TestRepo) -> ConflictVersions {
    conflict_versions(&repo.git, &repo.root(), FILE).expect("versions")
}

fn resolve(
    repo: &TestRepo,
    based_on: &ConflictVersions,
    resolution: &ConflictResolution,
) -> GitResult<StatusSnapshot> {
    resolve_conflict(
        &repo.git,
        &repo.root(),
        FILE,
        &based_on.working_id,
        resolution,
    )
}

fn on_disk(repo: &TestRepo) -> Vec<u8> {
    std::fs::read(repo.root().join(FILE)).expect("read")
}

fn in_index(repo: &TestRepo) -> Vec<u8> {
    repo.git
        .run(&repo.root(), ["cat-file", "blob", ":file.txt"], None)
        .expect("one version in the index")
        .stdout
}

/// "// Größe", a number, "// Übergabe" in Latin-1.
fn legacy(number: u8) -> Vec<u8> {
    [
        &b"// Gr\xF6\xDFe\nint a = "[..],
        &[b'0' + number],
        b";\n// \xDCbergabe\n",
    ]
    .concat()
}

#[test]
fn a_file_that_is_not_utf8_keeps_every_byte() {
    let repo: TestRepo = conflicted(&legacy(1), Some(&legacy(2)), Some(&legacy(3)));
    let shown: ConflictVersions = versions(&repo);
    assert!(!shown.binary);
    assert_eq!(shown.encoding, TextEncoding::Bytes);
    assert!(
        shown.working.starts_with("// Gr\u{f6}\u{df}e\n<<<<<<<"),
        "{}",
        shown.working
    );

    // What the resolver sends after one block was decided.
    let content: String = shown.ours.clone().expect("our side");
    let status: StatusSnapshot = resolve(
        &repo,
        &shown,
        &ConflictResolution::Text {
            content,
            encoding: shown.encoding,
        },
    )
    .expect("resolve");
    assert!(status.files.iter().all(|file| !file.conflicted));
    assert_eq!(on_disk(&repo), legacy(2));
    assert_eq!(in_index(&repo), legacy(2));
}

#[test]
fn a_file_fixed_in_an_editor_is_not_overwritten() {
    let choices: [ConflictResolution; 3] = [
        ConflictResolution::Text {
            content: "from the resolver\n".to_owned(),
            encoding: TextEncoding::Utf8,
        },
        ConflictResolution::Ours,
        ConflictResolution::Theirs,
    ];
    for choice in choices {
        let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), Some(b"theirs\n"));
        let shown: ConflictVersions = versions(&repo);
        repo.write(FILE, "merged by hand\n");

        let refused = resolve(&repo, &shown, &choice);
        assert!(
            matches!(refused, Err(GitError::StaleDiff(_))),
            "{choice:?}: {refused:?}"
        );
        assert_eq!(on_disk(&repo), b"merged by hand\n");

        // Read again, the file can be taken as it is.
        resolve(&repo, &versions(&repo), &ConflictResolution::OnDisk).expect("take it");
        assert_eq!(on_disk(&repo), b"merged by hand\n");
        assert_eq!(in_index(&repo), b"merged by hand\n");
    }
}

#[test]
fn a_binary_file_says_which_side_still_has_it() {
    let repo: TestRepo = conflicted(b"\0base", Some(b"\0ours!"), Some(b"\0theirs!!"));
    let shown: ConflictVersions = versions(&repo);
    assert!(shown.binary);
    assert_eq!((shown.ours.as_ref(), shown.theirs.as_ref()), (None, None));
    assert_eq!((shown.ours_size, shown.theirs_size), (Some(6), Some(9)));
    resolve(&repo, &shown, &ConflictResolution::Theirs).expect("take theirs");
    assert_eq!(on_disk(&repo), b"\0theirs!!");

    let repo: TestRepo = conflicted(b"\0base", None, Some(b"\0theirs!!"));
    let shown: ConflictVersions = versions(&repo);
    assert_eq!((shown.ours_size, shown.theirs_size), (None, Some(9)));
    resolve(&repo, &shown, &ConflictResolution::Ours).expect("keep the deletion");
    assert!(!repo.root().join(FILE).exists());
}

#[test]
fn a_deleted_file_can_stay_deleted() {
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), None);
    std::fs::remove_file(repo.root().join(FILE)).expect("delete");
    let status: StatusSnapshot =
        resolve(&repo, &versions(&repo), &ConflictResolution::OnDisk).expect("resolve");
    assert!(status.files.iter().all(|file| !file.conflicted));
    assert!(!repo.root().join(FILE).exists());
}

fn reopen(repo: &TestRepo) -> GitResult<StatusSnapshot> {
    reopen_conflict(&repo.git, &repo.root(), FILE)
}

fn is_conflicted(status: &StatusSnapshot) -> bool {
    status
        .files
        .iter()
        .any(|file| file.path == FILE && file.conflicted)
}

#[test]
fn a_resolved_conflict_can_be_opened_again() {
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), Some(b"theirs\n"));
    let before: ConflictVersions = versions(&repo);
    assert!(
        read_status(&repo.git, &repo.root())
            .expect("status")
            .resolved
            .is_empty()
    );

    // The result is the last commit's version, so the file is in no list of changes any more.
    let status: StatusSnapshot =
        resolve(&repo, &before, &ConflictResolution::Ours).expect("take ours");
    assert!(status.files.is_empty());
    assert_eq!(status.resolved, [FILE]);

    let status: StatusSnapshot = reopen(&repo).expect("open again");
    assert!(is_conflicted(&status));
    assert!(status.resolved.is_empty());
    let again: ConflictVersions = versions(&repo);
    assert_eq!(
        (again.base, again.ours, again.theirs),
        (before.base, before.ours, before.theirs)
    );
    assert!(again.working.starts_with("<<<<<<< "), "{}", again.working);

    // And a second time, with another answer.
    let status: StatusSnapshot =
        resolve(&repo, &versions(&repo), &ConflictResolution::Theirs).expect("take theirs");
    assert_eq!(status.resolved, [FILE]);
    assert_eq!(on_disk(&repo), b"theirs\n");
}

#[test]
fn a_decision_about_a_deleted_file_can_be_taken_back() {
    for (ours, theirs, delete) in [
        (Some(&b"ours\n"[..]), None, ConflictResolution::Theirs),
        (None, Some(&b"theirs\n"[..]), ConflictResolution::Ours),
    ] {
        let repo: TestRepo = conflicted(b"base\n", ours, theirs);
        let kept: Vec<u8> = on_disk(&repo);
        let status: StatusSnapshot =
            resolve(&repo, &versions(&repo), &delete).expect("delete the file");
        assert!(!repo.root().join(FILE).exists());
        assert_eq!(status.resolved, [FILE]);

        assert!(is_conflicted(&reopen(&repo).expect("open again")));
        assert_eq!(on_disk(&repo), kept);
        let again: ConflictVersions = versions(&repo);
        assert_eq!(
            (again.ours_size.is_some(), again.theirs_size.is_some()),
            (ours.is_some(), theirs.is_some())
        );
    }
}

#[test]
fn opening_a_conflict_again_never_replaces_unsaved_work() {
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), Some(b"theirs\n"));
    assert!(matches!(reopen(&repo), Err(GitError::InvalidRequest(_))));

    resolve(&repo, &versions(&repo), &ConflictResolution::Ours).expect("take ours");
    repo.write(FILE, "edited afterwards\n");
    assert!(matches!(reopen(&repo), Err(GitError::InvalidRequest(_))));
    assert_eq!(on_disk(&repo), b"edited afterwards\n");
    assert_eq!(in_index(&repo), b"ours\n");

    // The same for a file that came back after its deletion was chosen.
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), None);
    resolve(&repo, &versions(&repo), &ConflictResolution::Theirs).expect("delete");
    repo.write(FILE, "written anew\n");
    assert!(matches!(reopen(&repo), Err(GitError::InvalidRequest(_))));
    assert_eq!(on_disk(&repo), b"written anew\n");
}

#[test]
fn a_finished_merge_leaves_no_resolved_files_behind() {
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), Some(b"theirs\n"));
    resolve(&repo, &versions(&repo), &ConflictResolution::Theirs).expect("take theirs");
    repo.git_ok(&["commit", "-qm", "merged"]);
    let status: StatusSnapshot = read_status(&repo.git, &repo.root()).expect("status");
    assert!(status.resolved.is_empty());
}

#[test]
fn a_very_large_file_is_not_sent_as_text() {
    let large = |line: &str| line.repeat(300_000).into_bytes();
    let repo: TestRepo = conflicted(
        &large("base line\n"),
        Some(&large("our line\n")),
        Some(&large("their line\n")),
    );
    let shown: ConflictVersions = versions(&repo);
    assert!(shown.too_large && !shown.binary);
    assert_eq!((shown.working.as_str(), shown.ours.as_ref()), ("", None));
    assert_eq!(shown.ours_size, Some(2_700_000));
}

/// A file another program holds open must not look like an empty file.
#[cfg(windows)]
#[test]
fn a_locked_file_is_an_error() {
    use std::os::windows::fs::OpenOptionsExt;
    let repo: TestRepo = conflicted(b"base\n", Some(b"ours\n"), Some(b"theirs\n"));
    let shown: ConflictVersions = versions(&repo);
    let lock: std::fs::File = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(repo.root().join(FILE))
        .expect("lock");
    let read = conflict_versions(&repo.git, &repo.root(), FILE);
    assert!(matches!(read, Err(GitError::Io(_))), "{read:?}");
    let written = resolve(&repo, &shown, &ConflictResolution::Ours);
    assert!(matches!(written, Err(GitError::Io(_))), "{written:?}");
    drop(lock);
}
