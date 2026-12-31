//! Registry of running long operations (clone, fetch, pull, push) so they
//! can be cancelled by id and reported exactly once when they finish.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use rustgit_git_engine::CancelToken;
use serde::Serialize;

use crate::error::CommandError;
use crate::locks::lock_unpoisoned;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationKind {
    Clone,
    Fetch,
    Pull,
    Push,
    DeleteRemoteBranch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum OperationOutcome {
    Succeeded,
    Failed,
    Cancelled,
}

/// Payload of the `operation-progress` event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationProgress {
    pub operation_id: String,
    pub repository_id: Option<i64>,
    pub kind: OperationKind,
    pub phase: String,
    pub progress: Option<ProgressCounts>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ProgressCounts {
    pub current: u64,
    pub total: u64,
}

/// Payload of the `operation-finished` event.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationFinished {
    pub operation_id: String,
    pub repository_id: Option<i64>,
    pub outcome: OperationOutcome,
    pub error: Option<CommandError>,
    /// True when a fetch completed with no ref updates.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unchanged: bool,
}

/// Response of every `start_*` command.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationStarted {
    pub operation_id: String,
}

struct RunningOperation {
    repository_id: Option<i64>,
    token: CancelToken,
}

#[derive(Default)]
pub struct OperationRegistry {
    next: AtomicU64,
    running: Mutex<HashMap<String, RunningOperation>>,
}

impl OperationRegistry {
    /// Registers a new operation and returns its id.
    pub fn start(&self, repository_id: Option<i64>, token: CancelToken) -> String {
        let id: String = format!("op-{}", self.next.fetch_add(1, Ordering::SeqCst) + 1);
        lock_unpoisoned(&self.running).insert(
            id.clone(),
            RunningOperation {
                repository_id,
                token,
            },
        );
        id
    }

    /// Requests cancellation. `false` when the operation is unknown, already
    /// finished, or past the point where it can be cancelled.
    pub fn cancel(&self, operation_id: &str) -> bool {
        lock_unpoisoned(&self.running)
            .get(operation_id)
            .is_some_and(|op| op.token.cancel())
    }

    /// Requests cancellation for all active operations targeting `repository_id`.
    pub fn cancel_for_repository(&self, repository_id: i64) -> usize {
        lock_unpoisoned(&self.running)
            .values()
            .filter(|op| op.repository_id == Some(repository_id))
            .filter(|op| op.token.cancel())
            .count()
    }

    /// Requests cancellation for every active operation (used during shutdown).
    pub fn cancel_all(&self) -> usize {
        lock_unpoisoned(&self.running)
            .values()
            .filter(|op| op.token.cancel())
            .count()
    }

    pub fn finish(&self, operation_id: &str) {
        lock_unpoisoned(&self.running).remove(operation_id);
    }
}

/// Limits progress events to one per interval, but always lets a new phase
/// or the first completion of a non-empty phase through.
pub struct ProgressThrottle {
    interval: Duration,
    last_emit: Option<Instant>,
    last_phase: String,
    emitted_complete: bool,
}

impl ProgressThrottle {
    pub fn new(interval: Duration) -> Self {
        Self {
            interval,
            last_emit: None,
            last_phase: String::new(),
            emitted_complete: false,
        }
    }

    pub fn should_emit(
        &mut self,
        phase: &str,
        counts: Option<ProgressCounts>,
        now: Instant,
    ) -> bool {
        let phase_changed: bool = phase != self.last_phase;
        if phase_changed {
            self.emitted_complete = false;
        }
        let complete: bool =
            counts.is_some_and(|counts| counts.total > 0 && counts.current >= counts.total);
        let first_complete: bool = complete && !self.emitted_complete;
        let due: bool = !complete
            && self
                .last_emit
                .is_none_or(|last: Instant| now.duration_since(last) >= self.interval);
        if phase_changed || first_complete || due {
            self.last_emit = Some(now);
            self.emitted_complete = complete;
            phase.clone_into(&mut self.last_phase);
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_by_id_and_finish() {
        let registry: OperationRegistry = OperationRegistry::default();
        let token: CancelToken = CancelToken::default();
        let id: String = registry.start(Some(1), token.clone());
        assert!(registry.cancel(&id));
        assert!(token.is_cancelled());
        registry.finish(&id);
        assert!(
            !registry.cancel(&id),
            "finished operations cannot be cancelled"
        );
        assert!(!registry.cancel("op-unknown"));
    }

    #[test]
    fn cancels_by_repository_and_all() {
        let registry: OperationRegistry = OperationRegistry::default();
        let repo_one: CancelToken = CancelToken::default();
        let repo_two: CancelToken = CancelToken::default();
        let clone_op: CancelToken = CancelToken::default();
        registry.start(Some(1), repo_one.clone());
        registry.start(Some(2), repo_two.clone());
        registry.start(None, clone_op.clone());

        assert_eq!(registry.cancel_for_repository(1), 1);
        assert!(repo_one.is_cancelled());
        assert!(!repo_two.is_cancelled());
        assert!(!clone_op.is_cancelled());

        assert_eq!(registry.cancel_all(), 2);
        assert!(repo_two.is_cancelled());
        assert!(clone_op.is_cancelled());
    }

    #[test]
    fn uncancellable_operations_report_false() {
        let registry: OperationRegistry = OperationRegistry::default();
        let id: String = registry.start(Some(1), CancelToken::uncancellable());
        assert!(!registry.cancel(&id));
    }

    #[test]
    fn ids_are_unique() {
        let registry: OperationRegistry = OperationRegistry::default();
        let first: String = registry.start(Some(1), CancelToken::default());
        let second: String = registry.start(Some(1), CancelToken::default());
        assert_ne!(first, second);
    }

    #[test]
    fn throttle_limits_rate_but_passes_phase_changes_and_completion_once() {
        let mut throttle: ProgressThrottle = ProgressThrottle::new(Duration::from_millis(100));
        let start: Instant = Instant::now();
        let counts = |current: u64| Some(ProgressCounts { current, total: 10 });
        assert!(throttle.should_emit("Receiving", counts(1), start));
        assert!(!throttle.should_emit("Receiving", counts(2), start + Duration::from_millis(10)));
        assert!(throttle.should_emit("Receiving", counts(3), start + Duration::from_millis(150)));
        assert!(throttle.should_emit("Resolving", counts(1), start + Duration::from_millis(160)));
        assert!(throttle.should_emit("Resolving", counts(10), start + Duration::from_millis(170)));
        assert!(!throttle.should_emit("Resolving", counts(10), start + Duration::from_millis(400)));
        assert!(throttle.should_emit(
            "Checking",
            Some(ProgressCounts {
                current: 0,
                total: 0
            }),
            start + Duration::from_millis(410)
        ));
        assert!(!throttle.should_emit(
            "Checking",
            Some(ProgressCounts {
                current: 0,
                total: 0
            }),
            start + Duration::from_millis(420)
        ));
    }
}
