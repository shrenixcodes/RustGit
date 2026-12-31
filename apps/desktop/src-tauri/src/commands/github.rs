//! GitHub account commands: device-flow sign-in, repository list and creation.
//!
//! The access token lives in the operating system's credential store and is
//! never returned to the webview. Git receives it through the credential
//! prompt broker (see `start_credential_broker`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use rustgit_core::github::{
    self, DeviceCode, GithubAccount, GithubError, GithubRepository, Http, TokenStore, UreqHttp,
};
use rustgit_core::{CommandError, CommandResult, ErrorKind};
use rustgit_git_engine::remote::{self, Remote};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use super::changes::read;
use crate::state::{AppState, blocking};

pub const SIGN_IN_EVENT: &str = "github-sign-in-finished";

/// Interruptible cancellation primitive for the device-flow polling loop.
#[derive(Default)]
struct SignInCancel {
    flag: AtomicBool,
    state: Mutex<bool>,
    signal: Condvar,
}

impl SignInCancel {
    fn cancel(&self) {
        self.flag.store(true, Ordering::SeqCst);
        let mut cancelled = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *cancelled = true;
        self.signal.notify_all();
    }

    fn wait(&self, duration: Duration) {
        let cancelled = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !*cancelled {
            let _ = self.signal.wait_timeout(cancelled, duration);
        }
    }
}

/// Shared GitHub services.
pub struct GithubState {
    pub http: Arc<dyn Http>,
    pub store: Arc<dyn TokenStore>,
    pub client_id: Option<String>,
    sign_in: Mutex<Option<Arc<SignInCancel>>>,
}

impl GithubState {
    pub fn new(store: Arc<dyn TokenStore>) -> Self {
        Self {
            http: Arc::new(UreqHttp::default()),
            store,
            client_id: configured_client_id(),
            sign_in: Mutex::new(None),
        }
    }

    /// Cancels and clears any in-progress device-flow sign-in.
    pub fn cancel_all(&self) {
        let previous = self
            .sign_in
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(cancel) = previous {
            cancel.cancel();
        }
    }

    fn replace_sign_in(&self, next: Arc<SignInCancel>) {
        let previous = self
            .sign_in
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .replace(next);
        if let Some(cancel) = previous {
            cancel.cancel();
        }
    }

    fn clear_sign_in_if_current(&self, current: &Arc<SignInCancel>) {
        let mut slot = self
            .sign_in
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if slot
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, current))
        {
            *slot = None;
        }
    }
}

/// The public OAuth client id: set at build time or in the environment.
fn configured_client_id() -> Option<String> {
    std::env::var("RUSTGIT_GITHUB_CLIENT_ID")
        .ok()
        .or_else(|| option_env!("RUSTGIT_GITHUB_CLIENT_ID").map(str::to_owned))
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
}

fn command_error(error: GithubError) -> CommandError {
    let kind: ErrorKind = match error {
        GithubError::Unauthorized | GithubError::Denied => ErrorKind::AuthenticationFailed,
        GithubError::Cancelled => ErrorKind::OperationCancelled,
        GithubError::NameTaken(_) => ErrorKind::AlreadyExists,
        GithubError::Rejected(_) | GithubError::Expired => ErrorKind::InvalidRequest,
        _ => ErrorKind::Internal,
    };
    CommandError::new(kind, error.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubStatus {
    /// False when this build has no OAuth client id, so sign-in is unavailable.
    pub configured: bool,
    pub account: Option<GithubAccount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInFinished {
    pub account: Option<GithubAccount>,
    pub error: Option<String>,
}

async fn with_github<T, F>(state: &AppState, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&GithubState) -> CommandResult<T> + Send + 'static,
{
    let github: Arc<GithubState> = Arc::clone(&state.github);
    blocking(move || work(&github)).await
}

fn stored_token(github: &GithubState) -> CommandResult<String> {
    github.store.load().map_err(command_error)?.ok_or_else(|| {
        CommandError::new(
            ErrorKind::AuthenticationFailed,
            "RustGit is not signed in to GitHub.",
        )
    })
}

fn with_loaded_token<T>(
    github: &GithubState,
    token: &str,
    call: impl FnOnce(&dyn Http, &str) -> Result<T, GithubError>,
) -> CommandResult<T> {
    match call(github.http.as_ref(), token) {
        Err(GithubError::Unauthorized) => {
            let _ = github.store.clear();
            Err(command_error(GithubError::Unauthorized))
        }
        other => other.map_err(command_error),
    }
}

/// Runs a GitHub call with the stored token; a rejected token is forgotten.
fn with_token<T>(
    github: &GithubState,
    call: impl FnOnce(&dyn Http, &str) -> Result<T, GithubError>,
) -> CommandResult<T> {
    let token: String = stored_token(github)?;
    with_loaded_token(github, &token, call)
}

#[tauri::command]
pub async fn github_status(state: State<'_, AppState>) -> CommandResult<GithubStatus> {
    with_github(&state, |github| {
        let configured: bool = github.client_id.is_some();
        let Some(token) = github.store.load().map_err(command_error)? else {
            return Ok(GithubStatus {
                configured,
                account: None,
            });
        };
        let account: GithubAccount = with_loaded_token(github, &token, github::current_account)?;
        Ok(GithubStatus {
            configured,
            account: Some(account),
        })
    })
    .await
}

/// Starts the device flow: returns the code to show, then finishes in the
/// background and emits `github-sign-in-finished`.
#[tauri::command]
pub async fn github_start_sign_in(
    app: AppHandle,
    state: State<'_, AppState>,
) -> CommandResult<DeviceCode> {
    let github: Arc<GithubState> = Arc::clone(&state.github);
    let client_id: String = github.client_id.clone().ok_or_else(|| {
        CommandError::new(
            ErrorKind::InvalidRequest,
            "This build of RustGit cannot sign in with the browser. Use a token instead.",
        )
    })?;
    // Validate and request the new device code before cancelling any active flow.
    let flow_client_id: String = client_id.clone();
    let code: DeviceCode = with_github(&state, move |github| {
        github::start_device_flow(github.http.as_ref(), &flow_client_id).map_err(command_error)
    })
    .await?;
    if state.is_shutting_down() {
        return Err(command_error(GithubError::Cancelled));
    }

    let cancel: Arc<SignInCancel> = Arc::new(SignInCancel::default());
    github.replace_sign_in(Arc::clone(&cancel));

    let pending: DeviceCode = code.clone();
    tauri::async_runtime::spawn_blocking(move || {
        struct SignInGuard {
            github: Arc<GithubState>,
            cancel: Arc<SignInCancel>,
        }
        impl Drop for SignInGuard {
            fn drop(&mut self) {
                self.github.clear_sign_in_if_current(&self.cancel);
            }
        }
        let _guard = SignInGuard {
            github: Arc::clone(&github),
            cancel: Arc::clone(&cancel),
        };
        let result: Result<GithubAccount, GithubError> = (|| {
            let token: String = github::wait_for_token(
                github.http.as_ref(),
                &client_id,
                &pending,
                &cancel.flag,
                &|duration: Duration| cancel.wait(duration),
            )?;
            let account: GithubAccount = github::current_account(github.http.as_ref(), &token)?;
            if cancel.flag.load(Ordering::SeqCst) {
                return Err(GithubError::Cancelled);
            }
            github.store.save(&token)?;
            Ok(account)
        })();
        let payload: SignInFinished = match result {
            Ok(account) => SignInFinished {
                account: Some(account),
                error: None,
            },
            Err(GithubError::Cancelled) => return,
            Err(error) => SignInFinished {
                account: None,
                error: Some(error.to_string()),
            },
        };
        if let Err(error) = app.emit(SIGN_IN_EVENT, payload) {
            tracing::warn!(%error, "could not emit the GitHub sign-in result");
        }
    });
    Ok(code)
}

#[tauri::command]
pub fn github_cancel_sign_in(state: State<'_, AppState>) {
    state.github.cancel_all();
}

#[tauri::command]
pub async fn github_save_pat(
    app: AppHandle,
    state: State<'_, AppState>,
    token: String,
) -> CommandResult<GithubAccount> {
    let trimmed: String = token.trim().to_owned();
    if !github::is_valid_token_shape(&trimmed) {
        return Err(CommandError::new(
            ErrorKind::InvalidRequest,
            "This does not look like a GitHub token. Expected a token starting with ghp_, gho_, ghu_, ghs_, or github_pat_, or a 40-character hexadecimal token.",
        ));
    }
    let account: GithubAccount = with_github(&state, move |github| {
        let account: GithubAccount =
            github::current_account(github.http.as_ref(), &trimmed).map_err(command_error)?;
        github.cancel_all();
        github.store.save(&trimmed).map_err(command_error)?;
        Ok(account)
    })
    .await?;
    let _ = app.emit(
        SIGN_IN_EVENT,
        SignInFinished {
            account: Some(account.clone()),
            error: None,
        },
    );
    Ok(account)
}

#[tauri::command]
pub async fn github_sign_out(state: State<'_, AppState>) -> CommandResult<()> {
    state.github.cancel_all();
    with_github(&state, |github| github.store.clear().map_err(command_error)).await
}

#[tauri::command]
pub async fn github_list_repositories(
    state: State<'_, AppState>,
    page: u32,
) -> CommandResult<Vec<GithubRepository>> {
    with_github(&state, move |github| {
        with_token(github, |http, token| {
            github::list_repositories(http, token, page)
        })
    })
    .await
}

#[tauri::command]
pub async fn github_create_repository(
    state: State<'_, AppState>,
    name: String,
    description: Option<String>,
    private: bool,
) -> CommandResult<GithubRepository> {
    with_github(&state, move |github| {
        with_token(github, |http, token| {
            github::create_repository(http, token, name.trim(), description.as_deref(), private)
        })
    })
    .await
}

/// The GitHub account behind a commit, for repositories with a remote there.
/// Without a sign-in it is asked anonymously, which does for public ones.
#[tauri::command]
pub async fn github_commit_author(
    state: State<'_, AppState>,
    id: i64,
    oid: String,
) -> CommandResult<Option<String>> {
    let mut remotes: Vec<Remote> = read(&state, id, remote::list_remotes).await?;
    remotes.sort_by_key(|remote| remote.name != "origin");
    let Some(repository) = remotes
        .iter()
        .filter_map(|remote| remote.fetch_url.as_deref())
        .find_map(github::repository_of)
    else {
        return Ok(None);
    };
    with_github(&state, move |github| {
        let token: String = github
            .store
            .load()
            .map_err(command_error)?
            .unwrap_or_default();
        github::commit_author(github.http.as_ref(), &token, &repository, &oid)
            .map_err(command_error)
    })
    .await
}
