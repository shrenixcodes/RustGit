//! RustGit application services that do not depend on the desktop shell.

pub mod askpass;
pub mod database;
pub mod error;
pub mod github;
pub mod locks;
pub mod operations;
pub mod updater;
pub mod watcher;

pub use askpass::{AskpassBroker, CredentialExpired, CredentialRequest, PendingPrompts};
pub use database::{
    Database, DatabaseError, RepositoryEntry, Settings, ThemePreference, owning_repository,
};
pub use error::{CommandError, CommandResult, ErrorDetails, ErrorKind};
pub use locks::RepositoryLocks;
pub use operations::{
    OperationFinished, OperationKind, OperationOutcome, OperationProgress, OperationRegistry,
    OperationStarted, ProgressCounts, ProgressThrottle,
};
pub use updater::{
    DEFAULT_REPOSITORY, UpdateCheckResult, UpdaterError, apply_update, check_for_update,
    cleanup_old_installers,
};
pub use watcher::{ChangeScope, RepositoryChanged, RepositoryWatchers, WatchError};

/// Windows process creation flag that suppresses spawning a console window.
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Strips a Windows verbatim prefix (`\\?\` or `\\?\UNC\`) while preserving case.
pub(crate) fn strip_verbatim_prefix(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_owned()
    } else {
        raw.to_owned()
    }
}
