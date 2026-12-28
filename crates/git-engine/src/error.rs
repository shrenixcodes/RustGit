use std::path::PathBuf;

use serde::Serialize;

/// Errors produced while locating or running Git.
#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("Git was not found ({0}).")]
    GitNotFound(PathBuf),

    #[error("'{0}' is not inside a Git repository.")]
    NotARepository(PathBuf),

    #[error("There is no folder '{0}'.")]
    InvalidPath(PathBuf),

    #[error("{}", describe_failure(.command, *.exit_code, .stderr))]
    CommandFailed {
        command: String,
        exit_code: Option<i32>,
        stderr: String,
    },

    #[error("Unexpected output from git {command}: {detail}")]
    Parse { command: String, detail: String },

    /// Something that cannot be done. The text is a full sentence that says why.
    #[error("{0}")]
    InvalidRequest(String),

    #[error("'{0}' changed after it was shown. Look at it again, then repeat this.")]
    StaleDiff(String),

    #[error("Nothing is staged. Stage changes before committing.")]
    NothingToCommit,

    #[error("Git does not know who you are. Set user.name and user.email (missing: {0}).")]
    IdentityMissing(String),

    #[error("Your uncommitted changes{} are in the way. Commit or stash them first.", in_files(.0))]
    WouldOverwriteChanges(Vec<String>),

    #[error("Branch '{0}' is not fully merged. Deleting it may lose commits.")]
    BranchNotFullyMerged(String),

    #[error("A branch named '{0}' already exists.")]
    BranchExists(String),

    #[error("'{0}' is not a valid branch name.")]
    InvalidRefName(String),

    /// Something is already where a new thing should go. The text says what
    /// it is and what to do instead.
    #[error("{0}")]
    AlreadyExists(String),

    #[error("A {0} is in progress. Continue or abort it first.")]
    OperationInProgress(String),

    #[error("Your branch and its upstream both have commits that the other one does not have.")]
    Diverged,

    /// The remote did not take a push. The text says why, and what helps.
    #[error("{0}")]
    PushRejected(&'static str),

    #[error("The operation was cancelled.")]
    Cancelled,

    #[error("Authentication failed: {0}")]
    AuthenticationFailed(String),

    #[error("A file could not be read or written: {0}")]
    Io(#[from] std::io::Error),
}

/// " in a.txt, b.txt", or nothing when Git did not say in which files.
fn in_files(paths: &[String]) -> String {
    if paths.is_empty() {
        return String::new();
    }
    format!(" in {}", paths.join(", "))
}

/// What failed, then what Git said about it.
fn describe_failure(command: &str, exit_code: Option<i32>, stderr: &str) -> String {
    let ending: String = match exit_code {
        Some(code) => format!("failed (exit code {code})"),
        None => "was stopped".to_owned(),
    };
    if stderr.is_empty() {
        format!("git {command} {ending} and gave no reason.")
    } else {
        format!("git {command} {ending}:\n{stderr}")
    }
}

/// Stable machine-readable error category for the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GitErrorKind {
    GitNotFound,
    NotARepository,
    InvalidPath,
    CommandFailed,
    Parse,
    InvalidRequest,
    StaleDiff,
    NothingToCommit,
    IdentityMissing,
    WouldOverwriteChanges,
    BranchNotFullyMerged,
    BranchExists,
    InvalidRefName,
    AlreadyExists,
    OperationInProgress,
    Diverged,
    PushRejected,
    Cancelled,
    AuthenticationFailed,
    Io,
}

/// Fragments of Git and helper output that mean credentials were rejected or
/// unavailable (Git runs with `LC_ALL=C`).
const AUTHENTICATION_MARKERS: &[&str] = &[
    "Authentication failed",
    "could not read Username",
    "could not read Password",
    "Permission denied (publickey",
    "terminal prompts disabled",
    "Invalid username or password",
    "HTTP Basic: Access denied",
];

impl GitError {
    pub fn kind(&self) -> GitErrorKind {
        match self {
            Self::GitNotFound(_) => GitErrorKind::GitNotFound,
            Self::NotARepository(_) => GitErrorKind::NotARepository,
            Self::InvalidPath(_) => GitErrorKind::InvalidPath,
            Self::CommandFailed { .. } => GitErrorKind::CommandFailed,
            Self::Parse { .. } => GitErrorKind::Parse,
            Self::InvalidRequest(_) => GitErrorKind::InvalidRequest,
            Self::StaleDiff(_) => GitErrorKind::StaleDiff,
            Self::NothingToCommit => GitErrorKind::NothingToCommit,
            Self::IdentityMissing(_) => GitErrorKind::IdentityMissing,
            Self::WouldOverwriteChanges(_) => GitErrorKind::WouldOverwriteChanges,
            Self::BranchNotFullyMerged(_) => GitErrorKind::BranchNotFullyMerged,
            Self::BranchExists(_) => GitErrorKind::BranchExists,
            Self::InvalidRefName(_) => GitErrorKind::InvalidRefName,
            Self::AlreadyExists(_) => GitErrorKind::AlreadyExists,
            Self::OperationInProgress(_) => GitErrorKind::OperationInProgress,
            Self::Diverged => GitErrorKind::Diverged,
            Self::PushRejected(_) => GitErrorKind::PushRejected,
            Self::Cancelled => GitErrorKind::Cancelled,
            Self::AuthenticationFailed(_) => GitErrorKind::AuthenticationFailed,
            Self::Io(_) => GitErrorKind::Io,
        }
    }

    /// Exit code of a failed Git process, when known.
    pub fn exit_code(&self) -> Option<i32> {
        match self {
            Self::CommandFailed { exit_code, .. } => *exit_code,
            _ => None,
        }
    }

    /// Paths attached to the error (files that would be overwritten).
    pub fn paths(&self) -> &[String] {
        match self {
            Self::WouldOverwriteChanges(paths) => paths,
            _ => &[],
        }
    }

    /// Reclassifies credential failures of network commands.
    pub fn classify_network(self) -> Self {
        match self {
            Self::CommandFailed { ref stderr, .. }
                if AUTHENTICATION_MARKERS
                    .iter()
                    .any(|marker: &&str| stderr.contains(marker)) =>
            {
                Self::AuthenticationFailed(stderr.clone())
            }
            other => other,
        }
    }
}

pub type GitResult<T> = Result<T, GitError>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_authentication_failures() {
        let error: GitError = GitError::CommandFailed {
            command: "fetch".to_owned(),
            exit_code: Some(128),
            stderr:
                "fatal: could not read Username for 'https://github.com': terminal prompts disabled"
                    .to_owned(),
        }
        .classify_network();
        assert_eq!(error.kind(), GitErrorKind::AuthenticationFailed);

        let other: GitError = GitError::CommandFailed {
            command: "fetch".to_owned(),
            exit_code: Some(128),
            stderr: "fatal: unable to access: Could not resolve host".to_owned(),
        }
        .classify_network();
        assert_eq!(other.kind(), GitErrorKind::CommandFailed);
        assert_eq!(other.exit_code(), Some(128));
    }

    #[test]
    fn a_failure_reads_as_a_sentence() {
        let failed = |exit_code: Option<i32>, stderr: &str| {
            GitError::CommandFailed {
                command: "commit".to_owned(),
                exit_code,
                stderr: stderr.to_owned(),
            }
            .to_string()
        };
        assert_eq!(
            failed(Some(1), "blocked by policy"),
            "git commit failed (exit code 1):\nblocked by policy"
        );
        assert_eq!(
            failed(Some(1), ""),
            "git commit failed (exit code 1) and gave no reason."
        );
        assert_eq!(
            failed(None, ""),
            "git commit was stopped and gave no reason."
        );
    }
}
