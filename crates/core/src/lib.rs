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
