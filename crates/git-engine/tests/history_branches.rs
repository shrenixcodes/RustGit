//! History, references, branch operations and integrations against real repositories.

mod support;

use rustgit_git_engine::compare::compare_revisions;
use rustgit_git_engine::history::{LogPage, LogQuery, LogSearch};
use rustgit_git_engine::integrate::{IntegrationOutcome, MergeStrategy};
use rustgit_git_engine::refs::{CheckoutMode, HeadState, RefKind};
use rustgit_git_engine::{
    ChangeKind, ConflictResolution, GitError, InProgress, StatusSnapshot, TextEncoding,
    abort_operation, checkout_branch, cherry_pick, commit_details, commit_file_diff,
    conflict_versions, continue_operation, create_branch, delete_branch, list_refs, log_page,
    merge_branch, read_status, rebase_branch, refresh_commit_graph, rename_branch,
    resolve_conflict, revert_commit, set_upstream, skip_operation,
};
use support::TestRepo;

fn query(limit: u32) -> LogQuery {
    LogQuery {
        limit,
        ..LogQuery::default()
    }
}

#[test]
fn log_pages_are_ordered_and_complete() {
    let repo: TestRepo = TestRepo::new();
    let mut oids: Vec<String> = Vec::new();
    for index in 0..5 {
        oids.push(repo.commit_file("f.txt", &format!("{index}\n"), &format!("commit {index}")));
    }
    let first = log_page(&repo.git, &repo.root(), &query(3)).expect("page 1");
    assert_eq!(first.commits.len(), 3);
    assert!(first.has_more);
    assert_eq!(first.commits[0].oid, oids[4]);
    assert_eq!(first.commits[0].parents, [oids[3].clone()]);
    assert_eq!(first.commits[0].summary, "commit 4");

    let second = log_page(
        &repo.git,
        &repo.root(),
        &LogQuery {
            skip: 3,
            ..query(3)
        },
    )
    .expect("page 2");
    assert_eq!(second.commits.len(), 2);
    assert!(!second.has_more);
    assert!(second.commits[1].parents.is_empty(), "root commit");
}

#[test]
fn log_handles_unborn_branch_and_search() {
    let repo: TestRepo = TestRepo::new();
    let empty = log_page(&repo.git, &repo.root(), &query(10)).expect("empty");
    assert!(empty.commits.is_empty());

    repo.commit_file("a.txt", "a\n", "Add feature [x]");
    let target: String = repo.commit_file("b.txt", "b\n", "Fix bug in the feature");
    repo.commit_file("c.txt", "c\n", "Paint the facade beige");
    let search = |words: &[&str], author: Option<&str>| -> Vec<String> {
        let page: LogPage = log_page(
            &repo.git,
            &repo.root(),
            &LogQuery {
                search: Some(LogSearch {
                    words: words.iter().map(|word| (*word).to_owned()).collect(),
                    author: author.map(str::to_owned),
                }),
                ..query(10)
            },
        )
        .expect("search");
        page.commits.into_iter().map(|c| c.summary).collect()
    };
    let author: String = repo.git_ok(&["log", "-1", "--format=%an"]);
    let author: &str = author.trim();
    assert_eq!(search(&["Feature [X]"], None), ["Add feature [x]"]);
    assert_eq!(
        search(&["feature", "bug"], None),
        ["Fix bug in the feature"],
        "every word, in any order"
    );
    assert!(search(&["feature", "beige"], None).is_empty());
    assert_eq!(
        search(&["feature"], Some(&author.to_lowercase())).len(),
        2,
        "words and author together"
    );
    assert!(search(&["feature"], Some("nobody")).is_empty());
    assert_eq!(search(&[], Some(author)).len(), 3);

    assert_eq!(search(&[&target[..8]], None), ["Fix bug in the feature"]);
    assert_eq!(search(&["beige"], None), search(&["paint"], None), "a word");
    assert_eq!(
        search(&["facade"], None),
        ["Paint the facade beige"],
        "a word that could be an id but is none"
    );

    let bad = log_page(
        &repo.git,
        &repo.root(),
        &LogQuery {
            revisions: Some(vec!["--output=x".to_owned()]),
            ..query(10)
        },
    );
    assert!(matches!(bad, Err(GitError::InvalidRequest(_))));
}

#[test]
fn commit_details_and_file_diff() {
    let repo: TestRepo = TestRepo::new();
    let original: &str = "1\n2\n3\n4\n5\n6\n7\n8\n";
    let root_oid: String = repo.commit_file("a.txt", original, "initial");
    repo.write("a.txt", &original.replace("2\n", "TWO\n"));
    repo.git_ok(&["mv", "a.txt", "b.txt"]);
    repo.git_ok(&["add", "-A"]);
    repo.git_ok(&["commit", "-m", "Rename and edit\n\nDetails here."]);
    let head: String = repo.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();

    let details = commit_details(&repo.git, &repo.root(), &head).expect("details");
    assert_eq!(details.parents, std::slice::from_ref(&root_oid));
    assert_eq!(details.message, "Rename and edit\n\nDetails here.");
    assert_eq!(details.files.len(), 1);
    assert_eq!(details.files[0].kind, ChangeKind::Renamed);
    assert_eq!(details.files[0].original_path.as_deref(), Some("a.txt"));
    assert_eq!(
        (details.files[0].additions, details.files[0].deletions),
        (Some(1), Some(1))
    );

    let root_details = commit_details(&repo.git, &repo.root(), &root_oid).expect("root");
    assert_eq!(root_details.files[0].kind, ChangeKind::Added);

    let diff =
        commit_file_diff(&repo.git, &repo.root(), &head, "b.txt", Some("a.txt"), 3).expect("diff");
    assert_eq!((diff.added, diff.deleted), (1, 1));
    let root_diff =
        commit_file_diff(&repo.git, &repo.root(), &root_oid, "a.txt", None, 3).expect("root diff");
    assert_eq!(root_diff.added, 8);
}

#[test]
fn refs_report_branches_upstreams_and_tags() {
    let repo: TestRepo = TestRepo::new();
    let first: String = repo.commit_file("a.txt", "a\n", "initial");
    repo.git_ok(&["tag", "-a", "v1", "-m", "Release 1"]);
    create_branch(&repo.git, &repo.root(), "feature", None, false).expect("branch");
    repo.commit_file("a.txt", "b\n", "second");
    set_upstream(&repo.git, &repo.root(), "main", Some("feature")).expect("upstream");

    let refs = list_refs(&repo.git, &repo.root()).expect("refs");
    assert_eq!(
        refs.head,
        HeadState::Branch {
            name: "main".to_owned()
        }
    );
    let main = refs
        .refs
        .iter()
        .find(|r| r.short_name == "main")
        .expect("main");
    assert_eq!(main.upstream.as_deref(), Some("feature"));
    assert_eq!((main.ahead, main.behind), (Some(1), Some(0)));
    let tag = refs
        .refs
        .iter()
        .find(|r| r.kind == RefKind::Tag)
        .expect("tag");
    assert_eq!(tag.oid, first, "annotated tags are peeled to the commit");

    set_upstream(&repo.git, &repo.root(), "main", None).expect("unset");
    let refs = list_refs(&repo.git, &repo.root()).expect("refs");
    assert_eq!(
        refs.refs
            .iter()
            .find(|r| r.short_name == "main")
            .expect("main")
            .ahead,
        None
    );
}

#[test]
fn branch_create_rename_delete_rules() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    assert!(matches!(
        create_branch(&repo.git, &repo.root(), "bad..name", None, false),
        Err(GitError::InvalidRefName(_))
    ));
    create_branch(&repo.git, &repo.root(), "topic", None, true).expect("create+checkout");
    assert!(matches!(
        create_branch(&repo.git, &repo.root(), "topic", None, false),
        Err(GitError::BranchExists(_))
    ));
    repo.commit_file("t.txt", "t\n", "topic work");
    checkout_branch(&repo.git, &repo.root(), "main", CheckoutMode::KeepChanges).expect("main");

    assert!(matches!(
        delete_branch(&repo.git, &repo.root(), "topic", false),
        Err(GitError::BranchNotFullyMerged(_))
    ));
    rename_branch(&repo.git, &repo.root(), "topic", "renamed").expect("rename");
    delete_branch(&repo.git, &repo.root(), "renamed", true).expect("force delete");
    assert!(
        list_refs(&repo.git, &repo.root())
            .expect("refs")
            .refs
            .iter()
            .all(|r| r.short_name != "renamed")
    );
}

#[test]
fn checkout_never_discards_changes() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "main\n", "initial");
    create_branch(&repo.git, &repo.root(), "other", None, true).expect("other");
    repo.commit_file("a.txt", "other\n", "other change");
    checkout_branch(&repo.git, &repo.root(), "main", CheckoutMode::KeepChanges).expect("main");

    repo.write("a.txt", "local edit\n");
    let refused = checkout_branch(&repo.git, &repo.root(), "other", CheckoutMode::KeepChanges);
    assert!(
        matches!(&refused, Err(GitError::WouldOverwriteChanges(paths)) if paths == &["a.txt"]),
        "{refused:?}"
    );
    assert_eq!(repo.read("a.txt"), "local edit\n");

    let dirty = checkout_branch(&repo.git, &repo.root(), "other", CheckoutMode::AbortIfDirty);
    assert!(matches!(dirty, Err(GitError::WouldOverwriteChanges(_))));
}

#[test]
fn checkout_remote_branch_creates_tracking_branch() {
    let origin: TestRepo = TestRepo::new();
    origin.commit_file("a.txt", "a\n", "initial");
    origin.git_ok(&["branch", "feature"]);
    let repo: TestRepo = TestRepo::new();
    repo.git_ok(&[
        "remote",
        "add",
        "origin",
        origin.root().to_str().expect("utf8"),
    ]);
    repo.git_ok(&["fetch", "origin"]);

    checkout_branch(
        &repo.git,
        &repo.root(),
        "origin/feature",
        CheckoutMode::KeepChanges,
    )
    .expect("checkout remote");
    let refs = list_refs(&repo.git, &repo.root()).expect("refs");
    assert_eq!(
        refs.head,
        HeadState::Branch {
            name: "feature".to_owned()
        }
    );
    let local = refs
        .refs
        .iter()
        .find(|r| r.short_name == "feature")
        .expect("local");
    assert_eq!(local.upstream.as_deref(), Some("origin/feature"));
}

fn diverged_repo(conflicting: bool) -> TestRepo {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("shared.txt", "base\n", "base");
    repo.git_ok(&["switch", "-c", "feature"]);
    repo.commit_file(
        if conflicting {
            "shared.txt"
        } else {
            "feature.txt"
        },
        "feature\n",
        "feature change",
    );
    repo.git_ok(&["switch", "main"]);
    repo.commit_file("shared.txt", "main\n", "main change");
    repo
}

#[test]
fn merge_outcomes() {
    let repo: TestRepo = diverged_repo(false);
    let merged =
        merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default).expect("merge");
    assert_eq!(merged.outcome, IntegrationOutcome::Completed);
    assert_eq!(
        repo.git_ok(&["log", "-1", "--format=%s"]).trim(),
        "Merge branch 'feature'"
    );
    let again =
        merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default).expect("again");
    assert_eq!(again.outcome, IntegrationOutcome::UpToDate);

    let ff_repo: TestRepo = TestRepo::new();
    ff_repo.commit_file("a.txt", "a\n", "base");
    ff_repo.git_ok(&["branch", "ahead"]);
    ff_repo.git_ok(&["switch", "ahead"]);
    ff_repo.commit_file("b.txt", "b\n", "ahead");
    ff_repo.git_ok(&["switch", "main"]);
    let ff = merge_branch(
        &ff_repo.git,
        &ff_repo.root(),
        "ahead",
        MergeStrategy::FfOnly,
    )
    .expect("ff");
    assert_eq!(ff.outcome, IntegrationOutcome::FastForward);
}

/// Resolves `shared.txt` with what its versions say right now.
fn resolve(repo: &TestRepo, resolution: ConflictResolution) -> StatusSnapshot {
    let versions = conflict_versions(&repo.git, &repo.root(), "shared.txt").expect("versions");
    resolve_conflict(
        &repo.git,
        &repo.root(),
        "shared.txt",
        &versions.working_id,
        &resolution,
    )
    .expect("resolve")
}

#[test]
fn merge_conflict_resolution_and_continue() {
    let repo: TestRepo = diverged_repo(true);
    let result = merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default)
        .expect("merge runs");
    assert_eq!(result.outcome, IntegrationOutcome::Conflicts);
    assert_eq!(result.conflicted, ["shared.txt"]);
    assert_eq!(result.status.in_progress, InProgress::Merging);

    assert!(matches!(
        merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default),
        Err(GitError::OperationInProgress(_))
    ));

    let versions = conflict_versions(&repo.git, &repo.root(), "shared.txt").expect("versions");
    assert_eq!(versions.base.as_deref(), Some("base\n"));
    assert_eq!(versions.ours.as_deref(), Some("main\n"));
    assert_eq!(versions.theirs.as_deref(), Some("feature\n"));
    assert!(versions.working.contains("<<<<<<<"));
    assert!(!versions.binary);

    let blocked = continue_operation(&repo.git, &repo.root()).expect("continue runs");
    assert_eq!(blocked.outcome, IntegrationOutcome::Conflicts);

    resolve(
        &repo,
        ConflictResolution::Text {
            content: "merged\n".to_owned(),
            encoding: TextEncoding::Utf8,
        },
    );
    let done = continue_operation(&repo.git, &repo.root()).expect("continue");
    assert_eq!(done.outcome, IntegrationOutcome::Completed);
    assert_eq!(done.status.in_progress, InProgress::None);
    assert_eq!(repo.read("shared.txt"), "merged\n");
    assert_eq!(
        repo.git_ok(&["rev-list", "--count", "--merges", "HEAD"])
            .trim(),
        "1"
    );
}

#[test]
fn abort_restores_state() {
    let repo: TestRepo = diverged_repo(true);
    let before: String = repo.git_ok(&["rev-parse", "HEAD"]);
    merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default).expect("merge");
    let status = abort_operation(&repo.git, &repo.root()).expect("abort");
    assert_eq!(status.in_progress, InProgress::None);
    assert_eq!(repo.git_ok(&["rev-parse", "HEAD"]), before);
    assert_eq!(repo.read("shared.txt"), "main\n");
}

#[test]
fn rebase_with_conflict_take_side_and_continue() {
    let repo: TestRepo = diverged_repo(true);
    repo.git_ok(&["switch", "feature"]);
    let result = rebase_branch(&repo.git, &repo.root(), "main").expect("rebase runs");
    assert_eq!(result.outcome, IntegrationOutcome::Conflicts);
    assert_eq!(
        read_status(&repo.git, &repo.root())
            .expect("status")
            .in_progress,
        InProgress::Rebasing
    );

    let versions = conflict_versions(&repo.git, &repo.root(), "shared.txt").expect("versions");
    assert!(versions.ours_label.starts_with("Base being rebased onto"));

    resolve(&repo, ConflictResolution::Theirs);
    let done = continue_operation(&repo.git, &repo.root()).expect("continue");
    assert_eq!(done.outcome, IntegrationOutcome::Completed);
    assert_eq!(repo.read("shared.txt"), "feature\n");
    assert_eq!(
        repo.git_ok(&["rev-list", "--count", "HEAD"]).trim(),
        "3",
        "linear history"
    );
}

#[test]
fn cherry_pick_and_revert() {
    let repo: TestRepo = diverged_repo(false);
    let feature_commit: String = repo.git_ok(&["rev-parse", "feature"]).trim().to_owned();
    let picked = cherry_pick(&repo.git, &repo.root(), &[feature_commit]).expect("pick");
    assert_eq!(picked.outcome, IntegrationOutcome::Completed);
    assert_eq!(repo.read("feature.txt"), "feature\n");

    let head: String = repo.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let reverted = revert_commit(&repo.git, &repo.root(), &head).expect("revert");
    assert_eq!(reverted.outcome, IntegrationOutcome::Completed);
    assert!(!repo.root().join("feature.txt").exists());
}

#[test]
fn a_commit_whose_changes_are_there_already_is_no_open_question() {
    let repo: TestRepo = diverged_repo(false);
    let feature_commit: String = repo.git_ok(&["rev-parse", "feature"]).trim().to_owned();
    cherry_pick(
        &repo.git,
        &repo.root(),
        std::slice::from_ref(&feature_commit),
    )
    .expect("pick");
    let head: String = repo.git_ok(&["rev-parse", "HEAD"]);
    // Work that has nothing to do with it stays as it is.
    repo.write("shared.txt", "not committed yet\n");
    repo.write("new.txt", "new\n");

    let again = cherry_pick(&repo.git, &repo.root(), &[feature_commit]).expect("pick again");
    assert_eq!(again.outcome, IntegrationOutcome::UpToDate);
    assert_eq!(again.status.in_progress, InProgress::None);
    assert_eq!(repo.git_ok(&["rev-parse", "HEAD"]), head);
    assert_eq!(repo.read("shared.txt"), "not committed yet\n");
    assert_eq!(repo.read("new.txt"), "new\n");

    let reverted = revert_commit(&repo.git, &repo.root(), head.trim()).expect("revert");
    assert_eq!(reverted.outcome, IntegrationOutcome::Completed);
    let reverted_again = revert_commit(&repo.git, &repo.root(), head.trim()).expect("revert again");
    assert_eq!(reverted_again.outcome, IntegrationOutcome::UpToDate);
    assert_eq!(reverted_again.status.in_progress, InProgress::None);
    assert_eq!(repo.read("shared.txt"), "not committed yet\n");
}

#[test]
fn picking_several_commits_leaves_out_those_that_are_there_already() {
    let repo: TestRepo = diverged_repo(false);
    let first: String = repo.git_ok(&["rev-parse", "feature"]).trim().to_owned();
    repo.git_ok(&["switch", "feature"]);
    repo.commit_file("second.txt", "second\n", "second change");
    let second: String = repo.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    repo.git_ok(&["switch", "main"]);
    cherry_pick(&repo.git, &repo.root(), std::slice::from_ref(&first)).expect("pick");

    let picked =
        cherry_pick(&repo.git, &repo.root(), &[first.clone(), second.clone()]).expect("pick both");
    assert_eq!(picked.outcome, IntegrationOutcome::Completed);
    assert_eq!(repo.read("second.txt"), "second\n");
    let picked_again =
        cherry_pick(&repo.git, &repo.root(), &[first, second]).expect("pick both again");
    assert_eq!(picked_again.outcome, IntegrationOutcome::UpToDate);
    assert_eq!(picked_again.status.in_progress, InProgress::None);
}

#[test]
fn a_pick_that_a_hook_refuses_stays_open() {
    let repo: TestRepo = diverged_repo(false);
    let feature_commit: String = repo.git_ok(&["rev-parse", "feature"]).trim().to_owned();
    repo.write(".git/hooks/prepare-commit-msg", "#!/bin/sh\nexit 1\n");
    #[cfg(unix)]
    std::fs::set_permissions(
        repo.root().join(".git/hooks/prepare-commit-msg"),
        std::os::unix::fs::PermissionsExt::from_mode(0o755),
    )
    .expect("make the hook runnable");
    let picked = cherry_pick(&repo.git, &repo.root(), &[feature_commit]).expect("pick runs");
    assert_eq!(picked.outcome, IntegrationOutcome::Conflicts);
    assert_eq!(picked.status.in_progress, InProgress::CherryPicking);
    assert!(repo.root().join("feature.txt").exists());
}

#[test]
fn reverting_a_merge_commit_uses_the_mainline() {
    let repo: TestRepo = diverged_repo(false);
    merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::NoFf).expect("merge");
    let merge: String = repo.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let reverted = revert_commit(&repo.git, &repo.root(), &merge).expect("revert merge");
    assert_eq!(reverted.outcome, IntegrationOutcome::Completed);
    assert!(!repo.root().join("feature.txt").exists());
}

#[test]
fn delete_modify_conflict_can_keep_the_deletion() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("shared.txt", "base\n", "base");
    repo.git_ok(&["switch", "-c", "feature"]);
    repo.commit_file("shared.txt", "feature\n", "edit on feature");
    repo.git_ok(&["switch", "main"]);
    repo.git_ok(&["rm", "--quiet", "--", "shared.txt"]);
    repo.git_ok(&["commit", "-m", "delete on main"]);
    let result = merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default)
        .expect("merge runs");
    assert_eq!(result.outcome, IntegrationOutcome::Conflicts);

    let versions = conflict_versions(&repo.git, &repo.root(), "shared.txt").expect("versions");
    assert_eq!(versions.ours, None);
    let status = resolve(&repo, ConflictResolution::Ours);
    assert!(status.files.iter().all(|file| !file.conflicted));
    assert!(!repo.root().join("shared.txt").exists());
    let done = continue_operation(&repo.git, &repo.root()).expect("continue");
    assert_eq!(done.outcome, IntegrationOutcome::Completed);
}

#[test]
fn skip_drops_a_cherry_pick_that_resolved_to_nothing() {
    let repo: TestRepo = diverged_repo(true);
    let feature_commit: String = repo.git_ok(&["rev-parse", "feature"]).trim().to_owned();
    let picked = cherry_pick(&repo.git, &repo.root(), &[feature_commit]).expect("pick runs");
    assert_eq!(picked.outcome, IntegrationOutcome::Conflicts);
    let head: String = repo.git_ok(&["rev-parse", "HEAD"]);

    // Keeping our side leaves the pick with nothing to commit.
    resolve(&repo, ConflictResolution::Ours);
    let skipped = skip_operation(&repo.git, &repo.root()).expect("skip");
    assert_eq!(skipped.status.in_progress, InProgress::None);
    assert_eq!(repo.git_ok(&["rev-parse", "HEAD"]), head);

    merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default).expect("merge");
    assert!(matches!(
        skip_operation(&repo.git, &repo.root()),
        Err(GitError::InvalidRequest(_))
    ));
}

#[test]
fn log_lists_the_commits_of_a_range() {
    let repo: TestRepo = diverged_repo(false);
    let page = log_page(
        &repo.git,
        &repo.root(),
        &LogQuery {
            revisions: Some(vec!["main..feature".to_owned()]),
            ..query(10)
        },
    )
    .expect("range log");
    let summaries: Vec<&str> = page
        .commits
        .iter()
        .map(|commit| commit.summary.as_str())
        .collect();
    assert_eq!(summaries, ["feature change"]);
}

#[test]
fn log_cursor_walks_branched_history_without_duplicates_and_writes_commit_graph() {
    let repo: TestRepo = diverged_repo(false);
    for i in 0..5 {
        repo.commit_file("f.txt", &format!("f{i}\n"), &format!("f {i}"));
    }
    repo.git_ok(&["checkout", "main"]);
    for i in 0..4 {
        repo.commit_file("m.txt", &format!("m{i}\n"), &format!("m {i}"));
    }

    let mut via_cursor: Vec<String> = Vec::new();
    let mut cursor: Option<Vec<String>> = None;
    loop {
        let page = log_page(
            &repo.git,
            &repo.root(),
            &LogQuery {
                limit: 3,
                cursor: cursor.clone(),
                ..LogQuery::default()
            },
        )
        .expect("cursor page");
        via_cursor.extend(page.commits.iter().map(|c| c.oid.clone()));
        if !page.has_more {
            assert!(page.next_cursor.is_none());
            break;
        }
        assert!(page.next_cursor.is_some());
        cursor = page.next_cursor;
    }

    let full = log_page(&repo.git, &repo.root(), &query(100)).expect("full log");
    let mut cursor_sorted = via_cursor.clone();
    cursor_sorted.sort();
    cursor_sorted.dedup();
    assert_eq!(
        cursor_sorted.len(),
        via_cursor.len(),
        "cursor pages must not duplicate commits"
    );
    let mut full_sorted: Vec<String> = full.commits.iter().map(|c| c.oid.clone()).collect();
    full_sorted.sort();
    assert_eq!(
        cursor_sorted, full_sorted,
        "cursor traversal must cover the exact same commits"
    );

    refresh_commit_graph(&repo.git, &repo.root()).expect("commit-graph");
    assert!(
        repo.root()
            .join(".git/objects/info/commit-graphs/commit-graph-chain")
            .exists()
    );
}

#[test]
fn log_cursor_pages_a_single_revision() {
    let repo: TestRepo = TestRepo::new();
    let mut oids: Vec<String> = Vec::new();
    for index in 0..8 {
        oids.push(repo.commit_file(
            "f.txt",
            &format!(
                "{index}
"
            ),
            &format!("c {index}"),
        ));
    }
    let revisions: Option<Vec<String>> = Some(vec!["main".to_owned()]);
    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<Vec<String>> = None;
    loop {
        let page = log_page(
            &repo.git,
            &repo.root(),
            &LogQuery {
                revisions: revisions.clone(),
                skip: u32::try_from(seen.len()).expect("small"),
                cursor: cursor.clone(),
                ..query(3)
            },
        )
        .expect("revision page");
        seen.extend(page.commits.iter().map(|commit| commit.oid.clone()));
        if !page.has_more {
            break;
        }
        let next = page.next_cursor.expect("cursor for the next page");
        assert!(
            next.iter()
                .all(|oid| oid.chars().all(|c| c.is_ascii_hexdigit())),
            "cursor holds only commit ids: {next:?}"
        );
        cursor = Some(next);
    }
    oids.reverse();
    assert_eq!(seen, oids);
}

#[test]
fn a_branch_wins_over_a_tag_of_the_same_name() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    repo.git_ok(&["tag", "v1"]);
    repo.git_ok(&["branch", "v1"]);
    repo.git_ok(&["switch", "v1"]);
    let tip: String = repo.commit_file("b.txt", "b\n", "work on the branch");
    let refs = list_refs(&repo.git, &repo.root()).expect("refs");
    assert!(
        matches!(&refs.head, HeadState::Branch { name } if name == "v1"),
        "{:?}",
        refs.head
    );

    repo.git_ok(&["switch", "main"]);
    let compared = compare_revisions(&repo.git, &repo.root(), "main", "v1", true).expect("compare");
    assert_eq!(compared.head, tip);
    repo.commit_file("c.txt", "c\n", "work on main");
    let merged =
        merge_branch(&repo.git, &repo.root(), "v1", MergeStrategy::Default).expect("merge");
    assert_eq!(merged.outcome, IntegrationOutcome::Completed);
    assert!(repo.root().join("b.txt").is_file());
    assert_eq!(
        repo.git_ok(&["log", "-1", "--format=%s"]).trim(),
        "Merge branch 'heads/v1'"
    );

    repo.git_ok(&["reset", "--hard", "HEAD^1"]);
    let rebased = rebase_branch(&repo.git, &repo.root(), "v1").expect("rebase");
    assert_eq!(rebased.outcome, IntegrationOutcome::Completed);
    assert_eq!(repo.git_ok(&["rev-parse", "HEAD^1"]).trim(), tip);
}

#[test]
fn a_merge_that_a_hook_stops_says_what_the_hook_said() {
    let repo: TestRepo = diverged_repo(false);
    repo.write(
        ".git/hooks/pre-merge-commit",
        "#!/bin/sh\nfor i in 1 2 3 4 5 6 7 8 9; do echo \"test $i of 9 passed without a complaint\" >&2; done\necho 'the tests are red' >&2\nexit 1\n",
    );
    #[cfg(unix)]
    std::fs::set_permissions(
        repo.root().join(".git/hooks/pre-merge-commit"),
        std::os::unix::fs::PermissionsExt::from_mode(0o755),
    )
    .expect("make the hook runnable");
    let stopped =
        merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default).expect("runs");
    assert_eq!(stopped.outcome, IntegrationOutcome::Conflicts);
    assert_eq!(stopped.status.in_progress, InProgress::Merging);
    assert!(stopped.conflicted.is_empty());
    // What matters is at the end, and the beginning of a long story is left out.
    let reason: String = stopped.reason.expect("a reason");
    assert!(
        reason.contains("the tests are red")
            && reason.starts_with('…')
            && !reason.contains("test 1 of 9"),
        "{reason:?}"
    );
}

#[test]
fn a_rebase_that_a_new_file_stops_names_the_file() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "base");
    repo.git_ok(&["switch", "-c", "feature"]);
    repo.commit_file("one.txt", "1\n", "first");
    repo.commit_file("two.txt", "2\n", "second");
    repo.git_ok(&["switch", "main"]);
    repo.commit_file("b.txt", "b\n", "on main");
    repo.git_ok(&["switch", "feature"]);
    // On this branch the file is gone again. The one that is there now is new,
    // and in the way of the second step.
    repo.git_ok(&["rm", "--quiet", "two.txt"]);
    repo.git_ok(&["commit", "-m", "third"]);
    repo.write("two.txt", "mine\n");

    let stopped = rebase_branch(&repo.git, &repo.root(), "main").expect("runs");
    assert_eq!(stopped.outcome, IntegrationOutcome::Conflicts);
    assert_eq!(stopped.status.in_progress, InProgress::Rebasing);
    assert!(stopped.conflicted.is_empty());
    assert!(
        stopped
            .reason
            .as_deref()
            .is_some_and(|text: &str| text.contains("two.txt")),
        "{:?}",
        stopped.reason
    );
    assert_eq!(repo.read("two.txt"), "mine\n");
}

#[test]
fn a_commit_that_is_called_up_to_date_is_picked_all_the_same() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    repo.git_ok(&["switch", "-c", "topic"]);
    let oid: String = repo.commit_file("b.txt", "b\n", "Fast-forward: keep it up to date");
    repo.git_ok(&["switch", "main"]);

    let picked = cherry_pick(&repo.git, &repo.root(), &[oid]).expect("pick");
    assert_eq!(picked.outcome, IntegrationOutcome::Completed);
}

#[test]
fn a_refusal_names_the_changes_that_are_in_the_way() {
    let repo: TestRepo = diverged_repo(false);
    let topic: String = repo
        .git_ok(&["rev-parse", "refs/heads/feature"])
        .trim()
        .to_owned();
    let named = |result: rustgit_git_engine::GitResult<_>| match result {
        Err(GitError::WouldOverwriteChanges(paths)) => paths,
        other => panic!("not refused because of changes: {other:?}"),
    };
    repo.commit_file("staged.txt", "1\n", "a file");
    repo.commit_file("edited.txt", "1\n", "another file");
    repo.write("staged.txt", "2\n");
    repo.git_ok(&["add", "staged.txt"]);
    repo.write("edited.txt", "2\n");
    repo.write("new.txt", "never committed\n");

    let pick = cherry_pick(&repo.git, &repo.root(), std::slice::from_ref(&topic));
    assert_eq!(named(pick), ["staged.txt"]);
    let merge = merge_branch(&repo.git, &repo.root(), "feature", MergeStrategy::Default);
    assert_eq!(named(merge), ["staged.txt"]);
    let rebase = rebase_branch(&repo.git, &repo.root(), "feature");
    assert_eq!(named(rebase), ["edited.txt", "staged.txt"]);
}
