//! Remote configuration and network operations against local `file://` remotes.

mod support;

use std::path::{Path, PathBuf};

use rustgit_git_engine::integrate::{IntegrationOutcome, IntegrationResult};
use rustgit_git_engine::remote::{
    Progress, PullMode, PushRequest, add_remote, clone, delete_remote_branch, fetch, list_remotes,
    pull_fetch, pull_integrate, push, remove_remote, set_remote_url,
};
use rustgit_git_engine::{CancelToken, GitError, GitResult, LogQuery, list_refs, log_page};
use support::{TestRepo, run_git};

fn file_url(path: &Path) -> String {
    let normalized: String = path.to_string_lossy().replace('\\', "/");
    if normalized.starts_with('/') {
        format!("file://{normalized}")
    } else {
        format!("file:///{normalized}")
    }
}

/// A bare "server" repository plus a working clone pushed to it.
struct Network {
    repo: TestRepo,
    bare: PathBuf,
}

fn network() -> Network {
    let repo: TestRepo = TestRepo::new();
    let bare: PathBuf = repo.dir.path().join("server.git");
    run_git(
        &repo.git,
        repo.dir.path(),
        &[
            "init",
            "--bare",
            "--initial-branch=main",
            bare.to_str().expect("utf8"),
        ],
    );
    repo.commit_file("a.txt", "1\n", "initial");
    repo.git_ok(&["remote", "add", "origin", &file_url(&bare)]);
    repo.git_ok(&["push", "--set-upstream", "origin", "main"]);
    Network { repo, bare }
}

fn second_clone(network: &Network, name: &str) -> PathBuf {
    let target: PathBuf = network.repo.dir.path().join(name);
    run_git(
        &network.repo.git,
        network.repo.dir.path(),
        &[
            "clone",
            &file_url(&network.bare),
            target.to_str().expect("utf8"),
        ],
    );
    for (key, value) in [
        ("user.name", "Other"),
        ("user.email", "other@rustgit.invalid"),
    ] {
        run_git(&network.repo.git, &target, &["config", key, value]);
    }
    target
}

/// Both halves of a pull, one after the other, as the app runs them.
fn pull(repo: &TestRepo, mode: PullMode) -> GitResult<IntegrationResult> {
    let fetched = pull_fetch(
        &repo.git,
        &repo.root(),
        &CancelToken::default(),
        &mut |_| {},
    )?;
    pull_integrate(&repo.git, &repo.root(), mode, &fetched)
}

#[test]
fn remote_configuration_redacts_credentials() {
    let repo: TestRepo = TestRepo::new();
    add_remote(
        &repo.git,
        &repo.root(),
        "origin",
        "https://user:s3cret@example.com/r.git",
    )
    .expect("add");
    set_remote_url(
        &repo.git,
        &repo.root(),
        "origin",
        "https://example.com/push.git",
        true,
    )
    .expect("push url");
    let remotes = list_remotes(&repo.git, &repo.root()).expect("list");
    assert_eq!(remotes.len(), 1);
    assert_eq!(
        remotes[0].fetch_url.as_deref(),
        Some("https://***@example.com/r.git")
    );
    assert_eq!(
        remotes[0].push_url.as_deref(),
        Some("https://example.com/push.git")
    );

    assert!(matches!(
        add_remote(&repo.git, &repo.root(), "-x", "https://example.com/r.git"),
        Err(GitError::InvalidRequest(_))
    ));
    assert!(matches!(
        add_remote(&repo.git, &repo.root(), "evil", "--upload-pack=touch pwned"),
        Err(GitError::InvalidRequest(_))
    ));
    remove_remote(&repo.git, &repo.root(), "origin").expect("remove");
    assert!(
        list_remotes(&repo.git, &repo.root())
            .expect("list")
            .is_empty()
    );
}

#[test]
fn fetch_reports_git_progress_and_updates_refs() {
    let network: Network = network();
    let other: PathBuf = second_clone(&network, "other");
    std::fs::write(other.join("b.txt"), "b\n").expect("write");
    run_git(&network.repo.git, &other, &["add", "b.txt"]);
    run_git(&network.repo.git, &other, &["commit", "-m", "from other"]);
    run_git(&network.repo.git, &other, &["push"]);

    let mut reports: Vec<Progress> = Vec::new();
    fetch(
        &network.repo.git,
        &network.repo.root(),
        Some("origin"),
        true,
        &CancelToken::default(),
        &mut |progress: Progress| reports.push(progress),
    )
    .expect("fetch");
    let refs = list_refs(&network.repo.git, &network.repo.root()).expect("refs");
    let main = refs
        .refs
        .iter()
        .find(|r| r.short_name == "main")
        .expect("main");
    assert_eq!((main.ahead, main.behind), (Some(0), Some(1)));
    assert!(
        reports.iter().all(|report| report.current <= report.total),
        "{reports:?}"
    );
}

#[test]
fn pull_modes() {
    let network: Network = network();
    let other: PathBuf = second_clone(&network, "other");
    std::fs::write(other.join("b.txt"), "b\n").expect("write");
    run_git(&network.repo.git, &other, &["add", "b.txt"]);
    run_git(&network.repo.git, &other, &["commit", "-m", "remote work"]);
    run_git(&network.repo.git, &other, &["push"]);

    let ff = pull(&network.repo, PullMode::FfOnly).expect("ff pull");
    assert_eq!(ff.outcome, IntegrationOutcome::FastForward);
    assert!(network.repo.root().join("b.txt").is_file());

    // Diverge: local and remote both commit; ff-only must refuse, rebase works.
    std::fs::write(other.join("c.txt"), "c\n").expect("write");
    run_git(&network.repo.git, &other, &["add", "c.txt"]);
    run_git(
        &network.repo.git,
        &other,
        &["commit", "-m", "more remote work"],
    );
    run_git(&network.repo.git, &other, &["push"]);
    network.repo.commit_file("local.txt", "l\n", "local work");

    let refused = pull(&network.repo, PullMode::FfOnly);
    assert!(matches!(refused, Err(GitError::Diverged)), "{refused:?}");

    let rebased = pull(&network.repo, PullMode::Rebase).expect("rebase pull");
    assert_eq!(rebased.outcome, IntegrationOutcome::Completed);
    assert!(network.repo.root().join("c.txt").is_file());
    assert_eq!(
        network
            .repo
            .git_ok(&["rev-list", "--count", "--merges", "HEAD"])
            .trim(),
        "0"
    );
}

#[test]
fn a_pull_with_merge_joins_both_sides_in_a_commit() {
    let network: Network = network();
    let other: PathBuf = second_clone(&network, "other");
    std::fs::write(other.join("b.txt"), "b\n").expect("write");
    run_git(&network.repo.git, &other, &["add", "b.txt"]);
    run_git(&network.repo.git, &other, &["commit", "-m", "remote work"]);
    run_git(&network.repo.git, &other, &["push"]);
    let local: String = network.repo.commit_file("local.txt", "l\n", "local work");

    let merged = pull(&network.repo, PullMode::Merge).expect("merge pull");
    assert_eq!(merged.outcome, IntegrationOutcome::Completed);
    let parents: String = network.repo.git_ok(&["log", "-1", "--format=%P"]);
    assert_eq!(parents.split_whitespace().count(), 2, "{parents}");
    assert!(parents.starts_with(local.trim()), "{parents}");
    assert!(network.repo.root().join("b.txt").is_file());
}

#[test]
fn a_shallow_clone_says_that_the_history_goes_on() {
    let network: Network = network();
    network.repo.commit_file("b.txt", "b\n", "second");
    network.repo.git_ok(&["push"]);
    let parent: PathBuf = network.repo.dir.path().join("shallow-parent");
    std::fs::create_dir(&parent).expect("mkdir");
    run_git(
        &network.repo.git,
        &parent,
        &["clone", "--depth", "1", &file_url(&network.bare), "copy"],
    );
    let query: LogQuery = LogQuery {
        limit: 10,
        ..LogQuery::default()
    };
    let short = log_page(&network.repo.git, &parent.join("copy"), &query).expect("log");
    assert_eq!(short.commits.len(), 1);
    assert!(short.shallow);
    let full = log_page(&network.repo.git, &network.repo.root(), &query).expect("log");
    assert_eq!(full.commits.len(), 2);
    assert!(!full.shallow);
}

#[test]
fn pull_without_upstream_is_rejected() {
    let repo: TestRepo = TestRepo::new();
    repo.commit_file("a.txt", "a\n", "initial");
    let result = pull(&repo, PullMode::Merge);
    assert!(
        matches!(result, Err(GitError::InvalidRequest(_))),
        "{result:?}"
    );
}

#[test]
fn a_branch_that_is_not_checked_out_goes_to_the_branch_it_follows() {
    let network: Network = network();
    let repo: &TestRepo = &network.repo;
    repo.git_ok(&["switch", "-c", "topic"]);
    repo.commit_file("t.txt", "t\n", "topic");
    repo.git_ok(&["push", "-u", "origin", "topic:review/topic"]);
    let topic: String = repo.commit_file("t.txt", "more\n", "more on the topic");
    repo.git_ok(&["switch", "main"]);
    let request = |branch: &'static str| PushRequest {
        branch: Some(branch),
        ..PushRequest::default()
    };
    push(&repo.git, &repo.root(), &request("topic"), &mut |_| {}).expect("push topic");
    assert_eq!(
        repo.git_ok(&["ls-remote", "origin", "refs/heads/review/topic"])
            .split_whitespace()
            .next(),
        Some(topic.trim())
    );

    repo.git_ok(&["branch", "alone"]);
    let refused = push(&repo.git, &repo.root(), &request("alone"), &mut |_| {});
    assert!(
        matches!(&refused, Err(GitError::InvalidRequest(text)) if text.contains("alone")),
        "{refused:?}"
    );
}

#[test]
fn a_push_takes_along_no_other_branch() {
    let network: Network = network();
    let repo: &TestRepo = &network.repo;
    repo.git_ok(&["config", "push.default", "matching"]);
    repo.git_ok(&["switch", "-c", "other"]);
    repo.commit_file("o.txt", "o\n", "other");
    repo.git_ok(&["push", "-u", "origin", "other"]);
    let on_the_server = |branch: &str| {
        repo.git_ok(&["ls-remote", "origin", &format!("refs/heads/{branch}")])
            .split_whitespace()
            .next()
            .map(str::to_owned)
    };
    let before = on_the_server("other");
    repo.git_ok(&["commit", "--amend", "-m", "not ready yet"]);
    repo.git_ok(&["switch", "main"]);
    for force_with_lease in [false, true] {
        let tip: String = repo.commit_file("a.txt", &format!("{force_with_lease}\n"), "ready");
        let request = PushRequest {
            force_with_lease,
            ..PushRequest::default()
        };
        push(&repo.git, &repo.root(), &request, &mut |_| {}).expect("push main");
        assert_eq!(on_the_server("main").as_deref(), Some(tip.trim()));
        assert_eq!(on_the_server("other"), before, "force: {force_with_lease}");
    }
}

#[test]
fn a_branch_is_pushed_by_its_whole_name() {
    let network: Network = network();
    let repo: &TestRepo = &network.repo;
    // Git itself reads the first as "main, by force" and finds two meanings in the second.
    repo.git_ok(&["branch", "+main"]);
    repo.git_ok(&["branch", "v1"]);
    repo.git_ok(&["tag", "v1"]);
    for name in ["+main", "v1"] {
        let request = PushRequest {
            remote: Some("origin"),
            branch: Some(name),
            set_upstream: true,
            ..PushRequest::default()
        };
        push(&repo.git, &repo.root(), &request, &mut |_| {}).expect("publish");
        let full: String = format!("refs/heads/{name}");
        assert!(repo.git_ok(&["ls-remote", "origin"]).contains(&full));
        repo.git_ok(&["push", "origin", "refs/tags/v1"]);
        delete_remote_branch(&repo.git, &repo.root(), "origin", name, &mut |_| {}).expect("delete");
        assert!(!repo.git_ok(&["ls-remote", "origin"]).contains(&full));
    }
}

#[test]
fn an_edited_address_keeps_what_was_hidden_in_it() {
    let repo: TestRepo = TestRepo::new();
    let set = |url: &str, push: bool| set_remote_url(&repo.git, &repo.root(), "origin", url, push);
    let stored = |key: &str| repo.git_ok(&["config", "--get", &format!("remote.origin.{key}")]);
    add_remote(
        &repo.git,
        &repo.root(),
        "origin",
        "https://user:s3cret@example.com/old.git",
    )
    .expect("add");

    set("https://***@example.com/new.git", false).expect("another repository");
    assert_eq!(
        stored("url").trim(),
        "https://user:s3cret@example.com/new.git"
    );
    // Without an address of its own, a push goes where a fetch comes from.
    set("https://***@example.com/push.git", true).expect("an address for pushes");
    assert_eq!(
        stored("pushurl").trim(),
        "https://user:s3cret@example.com/push.git"
    );

    // Another server never gets it, and nobody gets the stars.
    for elsewhere in [
        "https://***@example.org/new.git",
        "http://***@example.com/new.git",
        "https://***@example.com:8443/new.git",
    ] {
        let refused = set(elsewhere, false);
        assert!(
            matches!(refused, Err(GitError::InvalidRequest(_))),
            "{elsewhere}: {refused:?}"
        );
    }
    assert_eq!(
        stored("url").trim(),
        "https://user:s3cret@example.com/new.git"
    );
}

#[test]
fn push_new_branch_rejection_and_force_with_lease() {
    let network: Network = network();
    network.repo.git_ok(&["switch", "-c", "topic"]);
    network.repo.commit_file("t.txt", "t\n", "topic");
    push(
        &network.repo.git,
        &network.repo.root(),
        &PushRequest {
            remote: Some("origin"),
            branch: Some("topic"),
            set_upstream: true,
            force_with_lease: false,
        },
        &mut |_| {},
    )
    .expect("publish branch");
    let refs = list_refs(&network.repo.git, &network.repo.root()).expect("refs");
    let topic = refs
        .refs
        .iter()
        .find(|r| r.short_name == "topic")
        .expect("topic");
    assert_eq!(topic.upstream.as_deref(), Some("origin/topic"));

    // Rewrite history locally: a normal push is rejected, force-with-lease succeeds.
    network
        .repo
        .git_ok(&["commit", "--amend", "-m", "topic rewritten"]);
    let rejected = push(
        &network.repo.git,
        &network.repo.root(),
        &PushRequest::default(),
        &mut |_| {},
    );
    assert!(
        matches!(rejected, Err(GitError::PushRejected(text)) if text.contains("Pull")),
        "{rejected:?}"
    );
    push(
        &network.repo.git,
        &network.repo.root(),
        &PushRequest {
            force_with_lease: true,
            ..PushRequest::default()
        },
        &mut |_| {},
    )
    .expect("force with lease");

    // Someone else replaces the branch: the lease no longer holds.
    let other: PathBuf = second_clone(&network, "other");
    run_git(&network.repo.git, &other, &["switch", "topic"]);
    run_git(
        &network.repo.git,
        &other,
        &["commit", "--amend", "-m", "topic by someone else"],
    );
    run_git(&network.repo.git, &other, &["push", "--force"]);
    network
        .repo
        .git_ok(&["commit", "--amend", "-m", "topic once more"]);
    let stale = push(
        &network.repo.git,
        &network.repo.root(),
        &PushRequest {
            force_with_lease: true,
            ..PushRequest::default()
        },
        &mut |_| {},
    );
    assert!(
        matches!(stale, Err(GitError::PushRejected(text)) if text.contains("Fetch")),
        "{stale:?}"
    );

    delete_remote_branch(
        &network.repo.git,
        &network.repo.root(),
        "origin",
        "topic",
        &mut |_| {},
    )
    .expect("delete remote branch");
    let remote_branches: String = run_git(&network.repo.git, &network.bare, &["branch", "--list"]);
    assert!(!remote_branches.contains("topic"), "{remote_branches}");
}

#[test]
fn clone_registers_progress_and_refuses_non_empty_targets() {
    let network: Network = network();
    let parent: PathBuf = network.repo.dir.path().join("clones");
    std::fs::create_dir(&parent).expect("mkdir");
    let mut reports: usize = 0;
    let location = clone(
        &network.repo.git,
        &file_url(&network.bare),
        &parent,
        None,
        &CancelToken::default(),
        &mut |_| reports += 1,
    )
    .expect("clone");
    assert!(location.root.ends_with("server"), "{:?}", location.root);
    assert!(parent.join("server/a.txt").is_file());

    let again = clone(
        &network.repo.git,
        &file_url(&network.bare),
        &parent,
        Some("server"),
        &CancelToken::default(),
        &mut |_| {},
    );
    assert!(
        matches!(again, Err(GitError::AlreadyExists(_))),
        "{again:?}"
    );
}

#[test]
fn failed_clone_cleans_up() {
    let repo: TestRepo = TestRepo::new();
    let missing: String = file_url(&repo.dir.path().join("does-not-exist.git"));
    let result = clone(
        &repo.git,
        &missing,
        repo.dir.path(),
        Some("target"),
        &CancelToken::default(),
        &mut |_| {},
    );
    assert!(result.is_err());
    assert!(!repo.dir.path().join("target").exists());
}

#[test]
fn pull_refuses_to_integrate_after_a_branch_switch() {
    let network: Network = network();
    let fetched = pull_fetch(
        &network.repo.git,
        &network.repo.root(),
        &CancelToken::default(),
        &mut |_| {},
    )
    .expect("fetch phase");
    network.repo.git_ok(&["switch", "-c", "elsewhere"]);
    let refused = pull_integrate(
        &network.repo.git,
        &network.repo.root(),
        PullMode::Merge,
        &fetched,
    );
    assert!(
        matches!(refused, Err(GitError::InvalidRequest(_))),
        "{refused:?}"
    );
}

#[test]
fn a_pull_with_rebase_does_not_bring_back_what_was_removed_on_the_remote() {
    let network: Network = network();
    network
        .repo
        .commit_file("secret.txt", "s\n", "holds a secret");
    network.repo.git_ok(&["push"]);
    // Somebody takes the commit back and goes on without it.
    let other: PathBuf = second_clone(&network, "other");
    run_git(&network.repo.git, &other, &["reset", "--hard", "HEAD^"]);
    std::fs::write(other.join("b.txt"), "b\n").expect("write");
    run_git(&network.repo.git, &other, &["add", "b.txt"]);
    run_git(&network.repo.git, &other, &["commit", "-m", "instead"]);
    run_git(&network.repo.git, &other, &["push", "--force"]);
    network.repo.commit_file("local.txt", "l\n", "local work");

    let rebased = pull(&network.repo, PullMode::Rebase).expect("pull");
    assert_eq!(rebased.outcome, IntegrationOutcome::Completed);
    let log: String = network.repo.git_ok(&["log", "--format=%s"]);
    assert_eq!(
        log.lines().collect::<Vec<&str>>(),
        ["local work", "instead", "initial"]
    );
}
