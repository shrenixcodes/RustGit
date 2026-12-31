//! Remote configuration and long-running network operations (C-2).
//!
//! `start_*` commands return an operation id immediately and report through
//! the `operation-progress` and `operation-finished` events.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rustgit_core::{
    CommandResult, Database, OperationFinished, OperationKind, OperationOutcome, OperationProgress,
    OperationStarted, ProgressCounts, ProgressThrottle,
};
use rustgit_git_engine::remote::{self, Progress, PullFetch, PullMode, PushRequest, Remote};
use rustgit_git_engine::{
    CancelToken, GitError, GitExecutor, GitResult, InProgress, IntegrationOutcome,
    IntegrationResult, RepositoryLocation,
};
use tauri::{AppHandle, Emitter, Manager, State};

use super::changes::{read, repository_root, write};
use super::repositories::register;
use crate::state::{AppState, blocking, schedule_commit_graph};

pub const PROGRESS_EVENT: &str = "operation-progress";
pub const FINISHED_EVENT: &str = "operation-finished";
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

#[tauri::command]
pub async fn list_remotes(state: State<'_, AppState>, id: i64) -> CommandResult<Vec<Remote>> {
    read(&state, id, remote::list_remotes).await
}

async fn mutate_remotes<F>(
    state: &AppState,
    id: i64,
    wait_for_network: bool,
    operation: F,
) -> CommandResult<Vec<Remote>>
where
    F: FnOnce(&GitExecutor, &Path) -> GitResult<()> + Send + 'static,
{
    let _turn = if wait_for_network {
        state.locks.network(id).await
    } else {
        None
    };
    write(state, id, move |git, root| {
        operation(git, root)?;
        remote::list_remotes(git, root)
    })
    .await
}

#[tauri::command]
pub async fn add_remote(
    state: State<'_, AppState>,
    id: i64,
    name: String,
    url: String,
) -> CommandResult<Vec<Remote>> {
    mutate_remotes(&state, id, false, move |git, root| {
        remote::add_remote(git, root, &name, &url)
    })
    .await
}

#[tauri::command]
pub async fn set_remote_url(
    state: State<'_, AppState>,
    id: i64,
    name: String,
    url: String,
    push: bool,
) -> CommandResult<Vec<Remote>> {
    mutate_remotes(&state, id, true, move |git, root| {
        remote::set_remote_url(git, root, &name, &url, push)
    })
    .await
}

#[tauri::command]
pub async fn remove_remote(
    state: State<'_, AppState>,
    id: i64,
    name: String,
) -> CommandResult<Vec<Remote>> {
    // A fetch that still runs would bring its branches back.
    mutate_remotes(&state, id, true, move |git, root| {
        remote::remove_remote(git, root, &name)
    })
    .await
}

/// Ensures an operation is always removed from `OperationRegistry` even if the
/// spawned task exits early or panics.
struct OperationGuard {
    app: AppHandle,
    operation_id: String,
    finished: bool,
}

impl OperationGuard {
    fn new(app: AppHandle, operation_id: String) -> Self {
        Self {
            app,
            operation_id,
            finished: false,
        }
    }

    fn finish<T>(
        mut self,
        state: &AppState,
        repository_id: Option<i64>,
        result: CommandResult<T>,
        unchanged: bool,
    ) {
        self.finished = true;
        finish(
            &self.app,
            state,
            &self.operation_id,
            repository_id,
            result,
            unchanged,
        );
    }

    fn cancel(self, state: &AppState, repository_id: Option<i64>) {
        self.finish::<()>(state, repository_id, Err(GitError::Cancelled.into()), false);
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        if !self.finished
            && let Some(state) = self.app.try_state::<AppState>()
        {
            state.operations.finish(&self.operation_id);
        }
    }
}

/// `None`: ref-change tracking not applicable (push, delete remote branch).
/// `Some(true)`: fetch updated refs (refresh commit graph).
/// `Some(false)`: fetch completed with no ref updates.
type OperationWork = Box<
    dyn FnOnce(
            &GitExecutor,
            &Path,
            &CancelToken,
            &mut dyn FnMut(Progress),
        ) -> GitResult<Option<bool>>
        + Send,
>;

/// Registers and starts a repository-scoped operation in the background. These
/// operations update refs only (fetch, push), which Git guards by itself, so
/// they hold no lock: one that waits for the network would hold up the next
/// commit, and with it everything that is read after it.
fn start_repository_operation(
    app: AppHandle,
    state: &AppState,
    id: i64,
    kind: OperationKind,
    token: CancelToken,
    interactive: bool,
    work: OperationWork,
) -> OperationStarted {
    let operation_id: String = state.operations.start(Some(id), token.clone());
    let task_id: String = operation_id.clone();
    tauri::async_runtime::spawn(async move {
        let guard = OperationGuard::new(app.clone(), task_id.clone());
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        if state.is_shutting_down() {
            guard.cancel(&state, Some(id));
            return;
        }
        let turn = state.locks.network(id).await;
        state.locks.settled(id).await;
        if state.is_shutting_down() {
            drop(turn);
            guard.cancel(&state, Some(id));
            return;
        }
        let git: GitExecutor = if interactive {
            state.git.clone()
        } else {
            state.git.without_prompts()
        };
        let database: Arc<Database> = Arc::clone(&state.database);
        let emitter: AppHandle = app.clone();
        let progress_id: String = task_id;
        let result: CommandResult<Option<bool>> = blocking(move || {
            let root: PathBuf = repository_root(&database, id)?;
            let mut report = progress_reporter(emitter, progress_id, Some(id), kind);
            Ok(work(&git, &root, &token, &mut report)?)
        })
        .await;
        drop(turn);
        let changed: bool = matches!(result, Ok(Some(true)));
        let unchanged: bool = matches!(result, Ok(Some(false)));
        if changed {
            schedule_commit_graph(&app, id);
        }
        guard.finish(&state, Some(id), result, unchanged);
    });
    OperationStarted { operation_id }
}

fn progress_reporter(
    app: AppHandle,
    operation_id: String,
    repository_id: Option<i64>,
    kind: OperationKind,
) -> impl FnMut(Progress) {
    let mut throttle: ProgressThrottle = ProgressThrottle::new(PROGRESS_INTERVAL);
    move |progress: Progress| {
        let counts: ProgressCounts = ProgressCounts {
            current: progress.current,
            total: progress.total,
        };
        if throttle.should_emit(&progress.phase, Some(counts), Instant::now()) {
            let payload: OperationProgress = OperationProgress {
                operation_id: operation_id.clone(),
                repository_id,
                kind,
                phase: progress.phase,
                progress: Some(counts),
            };
            if let Err(error) = app.emit(PROGRESS_EVENT, payload) {
                tracing::warn!(%error, "could not emit operation progress");
            }
        }
    }
}

fn finish<T>(
    app: &AppHandle,
    state: &AppState,
    operation_id: &str,
    repository_id: Option<i64>,
    result: CommandResult<T>,
    unchanged: bool,
) {
    state.operations.finish(operation_id);
    let (outcome, error) = match result {
        Ok(_) => (OperationOutcome::Succeeded, None),
        Err(error) if error.kind == rustgit_core::ErrorKind::OperationCancelled => {
            (OperationOutcome::Cancelled, None)
        }
        Err(error) => (OperationOutcome::Failed, Some(error)),
    };
    let payload: OperationFinished = OperationFinished {
        operation_id: operation_id.to_owned(),
        repository_id,
        outcome,
        error,
        unchanged,
    };
    if let Err(error) = app.emit(FINISHED_EVENT, payload) {
        tracing::error!(%error, operation_id, "could not emit operation-finished");
    }
}

#[tauri::command]
pub fn start_fetch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    remote: Option<String>,
    prune: bool,
    background: Option<bool>,
) -> OperationStarted {
    // Background fetches never ask for credentials: they fail quietly instead.
    let interactive: bool = background != Some(true);
    start_repository_operation(
        app,
        &state,
        id,
        OperationKind::Fetch,
        CancelToken::default(),
        interactive,
        Box::new(move |git, root, token, report| {
            remote::fetch_checked(git, root, remote.as_deref(), prune, token, report).map(Some)
        }),
    )
}

/// Pulls in two phases: the fetch holds no lock, so everything else goes on
/// during a slow download; the write lock is taken just for the fast-forward,
/// merge or rebase.
#[tauri::command]
pub fn start_pull(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    mode: PullMode,
) -> OperationStarted {
    let token: CancelToken = CancelToken::default();
    let operation_id: String = state.operations.start(Some(id), token.clone());
    let task_id: String = operation_id.clone();
    tauri::async_runtime::spawn(async move {
        let guard = OperationGuard::new(app.clone(), task_id.clone());
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        if state.is_shutting_down() {
            guard.cancel(&state, Some(id));
            return;
        }
        let kind: OperationKind = OperationKind::Pull;
        let database: Arc<Database> = Arc::clone(&state.database);

        let turn = state.locks.network(id).await;
        state.locks.settled(id).await;
        if state.is_shutting_down() {
            drop(turn);
            guard.cancel(&state, Some(id));
            return;
        }
        let git: GitExecutor = state.git.clone();
        let fetch_token: CancelToken = token.clone();
        let emitter: AppHandle = app.clone();
        let progress_id: String = task_id;
        let fetched: CommandResult<(PathBuf, PullFetch)> = blocking(move || {
            let root: PathBuf = repository_root(&database, id)?;
            let mut report = progress_reporter(emitter, progress_id, Some(id), kind);
            let fetched: PullFetch = remote::pull_fetch(&git, &root, &fetch_token, &mut report)?;
            Ok((root, fetched))
        })
        .await;

        let result: CommandResult<()> = match fetched {
            Err(error) => Err(error),
            // From here on the working tree changes; cancelling is no longer possible.
            Ok(_) if state.is_shutting_down() || !token.commit() => Err(GitError::Cancelled.into()),
            Ok((root, fetched)) => {
                let write_guard = state.locks.write(id).await;
                let git: GitExecutor = state.git.clone();
                let integrated: CommandResult<()> = blocking(move || {
                    let result: IntegrationResult =
                        remote::pull_integrate(&git, &root, mode, &fetched)?;
                    Ok(stopped_with_conflicts(&result)?)
                })
                .await;
                drop(write_guard);
                integrated
            }
        };
        drop(turn);
        if result.is_ok() {
            schedule_commit_graph(&app, id);
        }
        guard.finish(&state, Some(id), result, false);
    });
    OperationStarted { operation_id }
}

/// A pull that stopped part-way leaves a merge or rebase in progress: report
/// that as the outcome rather than a plain success.
fn stopped_with_conflicts(result: &IntegrationResult) -> GitResult<()> {
    if result.outcome != IntegrationOutcome::Conflicts {
        return Ok(());
    }
    let operation: &str = match result.status.in_progress {
        InProgress::Rebasing => "rebase",
        _ => "merge",
    };
    if let Some(reason) = &result.reason {
        return Err(GitError::InvalidRequest(format!(
            "The {operation} stopped and waits for you. Git says:\n{reason}"
        )));
    }
    let count: usize = result.conflicted.len();
    Err(GitError::OperationInProgress(format!(
        "{operation} with {count} conflicted file{} from this pull",
        if count == 1 { "" } else { "s" }
    )))
}

#[tauri::command]
pub fn start_push(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    remote: Option<String>,
    branch: Option<String>,
    set_upstream: bool,
    force_with_lease: bool,
) -> OperationStarted {
    start_repository_operation(
        app,
        &state,
        id,
        OperationKind::Push,
        CancelToken::uncancellable(),
        true,
        Box::new(move |git, root, _token, report| {
            remote::push(
                git,
                root,
                &PushRequest {
                    remote: remote.as_deref(),
                    branch: branch.as_deref(),
                    set_upstream,
                    force_with_lease,
                },
                report,
            )
            .map(|()| None)
        }),
    )
}

#[tauri::command]
pub fn start_delete_remote_branch(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    remote: String,
    branch: String,
) -> OperationStarted {
    start_repository_operation(
        app,
        &state,
        id,
        OperationKind::DeleteRemoteBranch,
        CancelToken::uncancellable(),
        true,
        Box::new(move |git, root, _token, report| {
            remote::delete_remote_branch(git, root, &remote, &branch, report).map(|()| None)
        }),
    )
}

/// Clones and registers the repository; `operation-finished` carries its id.
#[tauri::command]
pub fn start_clone(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    parent_directory: String,
    directory_name: Option<String>,
) -> OperationStarted {
    let token: CancelToken = CancelToken::default();
    let operation_id: String = state.operations.start(None, token.clone());
    let task_id: String = operation_id.clone();
    tauri::async_runtime::spawn(async move {
        let guard = OperationGuard::new(app.clone(), task_id.clone());
        let Some(state) = app.try_state::<AppState>() else {
            return;
        };
        if state.is_shutting_down() {
            guard.cancel(&state, None);
            return;
        }
        let git: GitExecutor = state.git.clone();
        let database: Arc<Database> = Arc::clone(&state.database);
        let emitter: AppHandle = app.clone();
        let progress_id: String = task_id;
        let result: CommandResult<i64> = blocking(move || {
            let mut report = progress_reporter(emitter, progress_id, None, OperationKind::Clone);
            let location: RepositoryLocation = remote::clone(
                &git,
                &url,
                Path::new(&parent_directory),
                directory_name.as_deref(),
                &token,
                &mut report,
            )?;
            Ok(register(&database, &location)?.id)
        })
        .await;
        let repository_id: Option<i64> = result.as_ref().ok().copied();
        guard.finish(&state, repository_id, result, false);
    });
    OperationStarted { operation_id }
}

/// `true` if cancellation was accepted; `false` if the operation is unknown,
/// finished, or past the point where it can be cancelled.
#[tauri::command]
pub fn cancel_operation(state: State<'_, AppState>, operation_id: String) -> bool {
    state.operations.cancel(&operation_id)
}
