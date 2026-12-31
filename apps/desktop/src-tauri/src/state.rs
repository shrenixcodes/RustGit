use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use rustgit_git_engine::GitExecutor;
use tauri::{AppHandle, Manager};

use crate::commands::github::GithubState;

use rustgit_core::{
    AskpassBroker, CommandError, CommandResult, Database, OperationRegistry, PendingPrompts,
    RepositoryLocks, RepositoryWatchers,
};

/// Shared application state managed by Tauri.
pub struct AppState {
    pub git: GitExecutor,
    pub database: Arc<Database>,
    pub locks: RepositoryLocks,
    pub operations: OperationRegistry,
    pub watchers: Arc<RepositoryWatchers>,
    pub prompts: Arc<PendingPrompts>,
    pub github: Arc<GithubState>,
    askpass: Mutex<Option<AskpassBroker>>,
    pub shutting_down: AtomicBool,
    pub update_installing: AtomicBool,
    pub commit_graph_in_flight: Arc<Mutex<HashSet<i64>>>,
}

impl AppState {
    pub fn new(
        git: GitExecutor,
        database: Database,
        prompts: Arc<PendingPrompts>,
        github: Arc<GithubState>,
    ) -> Self {
        Self {
            git,
            database: Arc::new(database),
            locks: RepositoryLocks::default(),
            operations: OperationRegistry::default(),
            watchers: Arc::new(RepositoryWatchers::default()),
            prompts,
            github,
            askpass: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
            update_installing: AtomicBool::new(false),
            commit_graph_in_flight: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    pub fn set_askpass_broker(&self, broker: AskpassBroker) {
        *self
            .askpass
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(broker);
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    /// Idempotently cancels background prompts, sign-ins, operations, and
    /// watchers so closing the window never leaves a hanging process behind.
    pub fn shutdown(&self) {
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return;
        }
        self.prompts.cancel_all();
        if let Some(broker) = self
            .askpass
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()
        {
            broker.shutdown();
        }
        self.github.cancel_all();
        self.operations.cancel_all();
        self.watchers.unwatch_all();
    }
}

/// Schedules a deduplicated background `git commit-graph write` for `id`.
pub fn schedule_commit_graph(app: &AppHandle, id: i64) {
    let state = app.state::<AppState>();
    if state.is_shutting_down() {
        return;
    }
    let inserted: bool = state
        .commit_graph_in_flight
        .lock()
        .map(|mut set| set.insert(id))
        .unwrap_or(false);
    if !inserted {
        return;
    }
    let in_flight: Arc<Mutex<HashSet<i64>>> = Arc::clone(&state.commit_graph_in_flight);
    let handle: AppHandle = app.clone();
    tauri::async_runtime::spawn(async move {
        struct InFlightGuard {
            in_flight: Arc<Mutex<HashSet<i64>>>,
            id: i64,
        }
        impl Drop for InFlightGuard {
            fn drop(&mut self) {
                let mut set = self
                    .in_flight
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                set.remove(&self.id);
            }
        }
        let _guard = InFlightGuard { in_flight, id };
        let Some(state) = handle.try_state::<AppState>() else {
            return;
        };
        // Git guards this file by itself. A lock here would hold up the next commit.
        state.locks.settled(id).await;
        if state.is_shutting_down() {
            return;
        }
        let git: GitExecutor = state.git.clone();
        let database: Arc<Database> = Arc::clone(&state.database);
        let result = blocking(move || {
            let entry = database.get_repository(id)?;
            rustgit_git_engine::refresh_commit_graph(&git, &PathBuf::from(entry.path))?;
            Ok(())
        })
        .await;
        if let Err(error) = result {
            tracing::debug!(
                repository = id,
                ?error,
                "background commit-graph refresh skipped"
            );
        }
    });
}

/// Runs blocking work (Git processes, SQLite) off the async runtime threads.
pub async fn blocking<T, F>(work: F) -> CommandResult<T>
where
    F: FnOnce() -> CommandResult<T> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| {
            CommandError::internal(format!("Something failed inside RustGit: {error}"))
        })?
}
