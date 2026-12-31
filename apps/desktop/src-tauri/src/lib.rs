mod commands;
mod state;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rustgit_core::askpass::{self, PromptHandler, is_secret_prompt};
use rustgit_core::github::{KeychainStore, TokenStore, answer_for_prompt, host_is_github};
use rustgit_core::{AskpassBroker, CredentialRequest, Database, PendingPrompts, ThemePreference};
use rustgit_git_engine::GitExecutor;
use rustgit_git_engine::redact::redact_credentials;
use tauri::window::Color;
use tauri::{Emitter, Manager, RunEvent, Theme, WindowEvent};
use tracing_subscriber::EnvFilter;

use crate::commands::github::GithubState;
use crate::state::AppState;

const DATABASE_FILE: &str = "rustgit.sqlite3";
const CREDENTIAL_EVENT: &str = "credential-requested";
const CREDENTIAL_EXPIRED_EVENT: &str = "credential-expired";
/// How long a credential prompt waits for the user before Git gives up.
const PROMPT_TIMEOUT: Duration = Duration::from_secs(300);

/// What the window shows until the page has been drawn: `--rg-bg` in
/// `styles/tokens.css`, dark and light.
const DARK_BACKGROUND: Color = Color(0x15, 0x1a, 0x2c, 0xff);
const LIGHT_BACKGROUND: Color = Color(0xe6, 0xe9, 0xf2, 0xff);

/// Builds and runs the RustGit desktop application.
pub fn run() {
    // Git and ssh start this executable to ask for a password or passphrase.
    let arguments: Vec<String> = std::env::args().collect();
    if let Some(code) = askpass::run_helper(&arguments) {
        std::process::exit(code);
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("RUSTGIT_LOG").unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app: &mut tauri::App| {
            // RUSTGIT_DATA_DIR isolates state for portable use and automated tests.
            let custom_data_dir: Option<PathBuf> =
                std::env::var_os("RUSTGIT_DATA_DIR").map(PathBuf::from);
            let data_dir: PathBuf = match &custom_data_dir {
                Some(dir) => dir.clone(),
                None => app.path().app_data_dir()?,
            };
            let database_path: PathBuf = data_dir.join(DATABASE_FILE);
            tracing::debug!(path = %database_path.display(), "opening database");
            let database: Database = Database::open(&database_path)?;
            let theme: Option<Theme> = match database.settings().map(|settings| settings.theme) {
                Ok(ThemePreference::Dark) => Some(Theme::Dark),
                Ok(ThemePreference::Light) => Some(Theme::Light),
                Ok(ThemePreference::System) | Err(_) => None,
            };
            let prompts: Arc<PendingPrompts> = Arc::new(PendingPrompts::default());
            let git: GitExecutor = GitExecutor::new(resolve_git());
            let store: Arc<dyn TokenStore> = Arc::new(KeychainStore);
            std::thread::spawn(|| {
                rustgit_core::cleanup_old_installers();
            });
            let (git, askpass_broker): (GitExecutor, Option<AskpassBroker>) =
                match start_credential_broker(app.handle(), &prompts, &store) {
                    Ok((environment, broker)) => (git.with_env(environment), Some(broker)),
                    Err(error) => {
                        tracing::warn!(%error, "credential prompts are unavailable");
                        (git, None)
                    }
                };
            let state: AppState =
                AppState::new(git, database, prompts, Arc::new(GithubState::new(store)));
            if let Some(broker) = askpass_broker {
                state.set_askpass_broker(broker);
            }
            app.manage(state);
            if let Some(window_config) = app.config().app.windows.first().cloned() {
                #[allow(unused_mut)]
                let mut builder =
                    tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                        .theme(theme)
                        .visible(false);
                if let Some(ref custom_dir) = custom_data_dir {
                    builder = builder.data_directory(custom_dir.join("webview2"));
                }
                #[cfg(all(windows, debug_assertions))]
                if let Some(args) = smoke_browser_args() {
                    tracing::debug!(args = %args, "applying smoke browser arguments");
                    builder = builder.additional_browser_args(&args);
                }
                let window = builder.build()?;
                // Only the window knows whether the system is dark now.
                let dark: bool = window.theme().map_or(true, |theme| theme != Theme::Light);
                window.set_background_color(Some(if dark {
                    DARK_BACKGROUND
                } else {
                    LIGHT_BACKGROUND
                }))?;
                window.show()?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, WindowEvent::Destroyed)
                && window.label() == "main"
                && let Some(state) = window.app_handle().try_state::<AppState>()
            {
                state.shutdown();
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::git_info,
            commands::credentials::respond_credential,
            commands::github::github_status,
            commands::github::github_start_sign_in,
            commands::github::github_cancel_sign_in,
            commands::github::github_save_pat,
            commands::github::github_sign_out,
            commands::github::github_list_repositories,
            commands::github::github_create_repository,
            commands::github::github_commit_author,
            commands::system::get_settings,
            commands::system::set_theme,
            commands::system::check_for_update,
            commands::system::install_update,
            commands::system::open_github_page,
            commands::repositories::list_repositories,
            commands::repositories::add_repository,
            commands::repositories::init_repository,
            commands::repositories::open_repository,
            commands::repositories::set_repository_pinned,
            commands::repositories::remove_repository,
            commands::repositories::repository_status,
            commands::changes::list_untracked_dir,
            commands::changes::stage_paths,
            commands::changes::unstage_paths,
            commands::changes::stage_all,
            commands::changes::unstage_all,
            commands::changes::discard_paths,
            commands::changes::file_diff,
            commands::changes::apply_hunk,
            commands::changes::change_totals,
            commands::changes::commit_context,
            commands::changes::set_commit_identity,
            commands::changes::create_commit,
            commands::changes::command_history,
            commands::history::log_page,
            commands::history::commit_details,
            commands::history::commit_file_diff,
            commands::history::compare_revisions,
            commands::history::compare_file_diff,
            commands::history::list_refs,
            commands::history::create_branch,
            commands::history::checkout_branch,
            commands::history::rename_branch,
            commands::history::delete_branch,
            commands::history::set_upstream,
            commands::history::merge_branch,
            commands::history::rebase_branch,
            commands::history::cherry_pick,
            commands::history::revert_commit,
            commands::history::continue_operation,
            commands::history::skip_operation,
            commands::history::abort_operation,
            commands::history::conflict_versions,
            commands::history::resolve_conflict,
            commands::history::reopen_conflict,
            commands::network::list_remotes,
            commands::network::add_remote,
            commands::network::set_remote_url,
            commands::network::remove_remote,
            commands::network::start_fetch,
            commands::network::start_pull,
            commands::network::start_push,
            commands::network::start_delete_remote_branch,
            commands::network::start_clone,
            commands::network::cancel_operation,
            commands::workspace::list_stashes,
            commands::workspace::create_stash,
            commands::workspace::apply_stash,
            commands::workspace::drop_stash,
            commands::workspace::stash_details,
            commands::workspace::stash_file_diff,
            commands::workspace::list_worktrees,
            commands::workspace::add_worktree,
            commands::workspace::remove_worktree,
            commands::workspace::prune_worktrees,
            commands::repositories::watch_repository,
            commands::repositories::unwatch_repository,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build the RustGit application")
        .run(|app, event| {
            if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit)
                && let Some(state) = app.try_state::<AppState>()
            {
                state.shutdown();
            }
        });
}

/// Resolves `git` against absolute `PATH` entries, with fallback checks for
/// standard system installation directories (including Git for Windows and
/// GitHub Desktop's bundled Git). Falls back to the bare name if none are found.
fn resolve_git() -> PathBuf {
    let names: &[&str] = if cfg!(windows) {
        &["git.exe", "git.cmd"]
    } else {
        &["git"]
    };
    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path).filter(|directory| directory.is_absolute()) {
            for name in names {
                let candidate: PathBuf = directory.join(name);
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }

    if cfg!(windows) {
        let mut candidates: Vec<PathBuf> = Vec::new();
        let bases = [
            std::env::var_os("ProgramFiles").map(PathBuf::from),
            std::env::var_os("ProgramFiles(x86)").map(PathBuf::from),
            std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Programs")),
        ];
        for base in bases.into_iter().flatten() {
            for subdir in ["cmd", "bin"] {
                candidates.push(base.join("Git").join(subdir).join("git.exe"));
            }
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            // GitHub Desktop's bundled Git
            let gh_desktop: PathBuf = PathBuf::from(local).join("GitHubDesktop");
            if gh_desktop.is_dir()
                && let Ok(entries) = std::fs::read_dir(&gh_desktop)
            {
                for entry in entries.flatten() {
                    let path: PathBuf = entry.path();
                    if path.is_dir()
                        && path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|s| s.starts_with("app-"))
                    {
                        candidates.push(
                            path.join("resources")
                                .join("app")
                                .join("git")
                                .join("cmd")
                                .join("git.exe"),
                        );
                    }
                }
            }
        }
        if let Some(found) = candidates.into_iter().find(|path| path.is_file()) {
            return found;
        }
    } else {
        let candidates: &[&str] = if cfg!(target_os = "macos") {
            &[
                "/usr/local/bin/git",
                "/opt/homebrew/bin/git",
                "/usr/bin/git",
            ]
        } else {
            &["/usr/bin/git", "/usr/local/bin/git"]
        };
        if let Some(found) = candidates
            .iter()
            .map(PathBuf::from)
            .find(|path| path.is_file())
        {
            return found;
        }
    }

    PathBuf::from("git")
}

/// Starts the prompt broker and returns the environment that points Git and
/// ssh at this executable alongside the broker handle for clean shutdown.
fn start_credential_broker(
    app: &tauri::AppHandle,
    prompts: &Arc<PendingPrompts>,
    store: &Arc<dyn TokenStore>,
) -> std::io::Result<(Vec<(std::ffi::OsString, std::ffi::OsString)>, AskpassBroker)> {
    let helper: PathBuf = std::env::current_exe()?;
    let handle: tauri::AppHandle = app.clone();
    let pending: Arc<PendingPrompts> = Arc::clone(prompts);
    let store: Arc<dyn TokenStore> = Arc::clone(store);
    let handler: PromptHandler = Arc::new(move |prompt: &str| {
        let is_closing = || {
            handle
                .try_state::<AppState>()
                .is_some_and(|state| state.is_shutting_down())
                || handle.get_webview_window("main").is_none()
        };
        if is_closing() {
            return None;
        }
        // Only touch the credential store (which may probe `gh` or `git credential fill`)
        // for HTTPS github.com prompts, never for SSH passphrases or other hosts.
        if host_is_github(prompt)
            && let Ok(Some(token)) = store.load()
            && let Some(answer) = answer_for_prompt(prompt, &token)
        {
            return Some(answer);
        }
        let (request_id, receiver) = pending.register();
        let request: CredentialRequest = CredentialRequest {
            request_id: request_id.clone(),
            prompt: redact_credentials(prompt),
            secret: is_secret_prompt(prompt),
        };
        if is_closing() || handle.emit(CREDENTIAL_EVENT, request).is_err() {
            pending.forget(&request_id);
            return None;
        }
        if is_closing() {
            pending.forget(&request_id);
            return None;
        }
        pending.wait_for_answer(&request_id, receiver, PROMPT_TIMEOUT, |expired| {
            let _ = handle.emit(CREDENTIAL_EXPIRED_EVENT, expired);
        })
    });
    let broker: AskpassBroker = AskpassBroker::start(handler)?;
    Ok((broker.environment(&helper), broker))
}

#[cfg(all(windows, debug_assertions))]
fn smoke_browser_args() -> Option<String> {
    let port: u16 = std::env::var("RUSTGIT_SMOKE_CDP_PORT")
        .ok()
        .and_then(|value| value.trim().parse().ok())?;
    Some(format!(
        "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port} --remote-allow-origins=*"
    ))
}
