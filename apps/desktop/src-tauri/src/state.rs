use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use rustgit_git_engine::GitExecutor;
use tauri::{AppHandle, Manager};

use crate::commands::github::GithubState;

use rustgit_core::{
    CommandError, CommandResult, Database, OperationRegistry, PendingPrompts, RepositoryLocks,
    RepositoryWatchers,
};

/// Shared application state managed by Tauri.
pub struct AppState {
    pub git: GitExecutor,
    pub database: Arc<Database>,
    pub locks: RepositoryLocks,
    pub operations: OperationRegistry,
    pub watchers: RepositoryWatchers,
    pub prompts: Arc<PendingPrompts>,
    pub github: Arc<GithubState>,
    pub update_installing: AtomicBool,
    pub commit_graph_in_flight: Mutex<HashSet<i64>>,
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
            watchers: RepositoryWatchers::default(),
            prompts,
            github,
            update_installing: AtomicBool::new(false),
            commit_graph_in_flight: Mutex::new(HashSet::new()),
        }
    }
}

/// Schedules a deduplicated background `git commit-graph write` for `id`.
pub fn schedule_commit_graph(app: &AppHandle, id: i64) {
    let state = app.state::<AppState>();
    let inserted: bool = state
        .commit_graph_in_flight
        .lock()
        .map(|mut set| set.insert(id))
        .unwrap_or(false);
    if !inserted {
        return;
    }
    let handle: AppHandle = app.clone();
    tauri::async_runtime::spawn(async move {
        struct InFlightGuard {
            app: AppHandle,
            id: i64,
        }
        impl Drop for InFlightGuard {
            fn drop(&mut self) {
                let state = self.app.state::<AppState>();
                if let Ok(mut set) = state.commit_graph_in_flight.lock() {
                    set.remove(&self.id);
                }
            }
        }
        let _guard = InFlightGuard {
            app: handle.clone(),
            id,
        };
        let state = handle.state::<AppState>();
        // Git guards this file by itself. A lock here would hold up the next commit.
        state.locks.settled(id).await;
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
