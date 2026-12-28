use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::{
    Mutex as AsyncMutex, OwnedMutexGuard, OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock,
};

/// How long a network operation waits for the one before it.
const PATIENCE: Duration = Duration::from_secs(3);

/// Per-repository reader/writer locks, and turns on the network.
///
/// Reads (status, log, diff) may run concurrently; mutations (stage, commit,
/// checkout, ...) take the write lock so they never overlap with each other or
/// with reads of the same repository. Different repositories never block
/// each other.
#[derive(Default)]
pub struct RepositoryLocks {
    locks: Mutex<HashMap<i64, Arc<RwLock<()>>>>,
    network: Mutex<HashMap<i64, Arc<AsyncMutex<()>>>>,
}

impl RepositoryLocks {
    fn lock_for(&self, repository_id: i64) -> Arc<RwLock<()>> {
        let mut locks = self
            .locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        Arc::clone(locks.entry(repository_id).or_default())
    }

    pub async fn read(&self, repository_id: i64) -> OwnedRwLockReadGuard<()> {
        self.lock_for(repository_id).read_owned().await
    }

    pub async fn write(&self, repository_id: i64) -> OwnedRwLockWriteGuard<()> {
        self.lock_for(repository_id).write_owned().await
    }

    /// Waits until no other network operation runs in the repository. A pull
    /// during an automatic fetch would fail on the lock files of the branches
    /// that both update. What takes longer than a moment hangs or still
    /// downloads, and updates nothing yet: `None` says to go ahead beside it,
    /// so that a dead connection never holds up what somebody asked for.
    /// Take the turn before `read` or `write`, never after.
    pub async fn network(&self, repository_id: i64) -> Option<OwnedMutexGuard<()>> {
        let turn: Arc<AsyncMutex<()>> = {
            let mut network = self
                .network
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            Arc::clone(network.entry(repository_id).or_default())
        };
        tokio::time::timeout(PATIENCE, turn.lock_owned()).await.ok()
    }

    /// Waits for the mutations that were asked for before, and holds nothing
    /// afterwards: a push after a commit takes the new commit along, while
    /// neither looks nor commits wait for the network.
    pub async fn settled(&self, repository_id: i64) {
        drop(self.read(repository_id).await);
    }

    /// Drops the lock entries for a repository that is no longer tracked.
    pub fn forget(&self, repository_id: i64) {
        if let Ok(mut locks) = self.locks.lock() {
            locks.remove(&repository_id);
        }
        if let Ok(mut network) = self.network.lock() {
            network.remove(&repository_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[tokio::test]
    async fn reads_share_and_writes_exclude() {
        let locks: Arc<RepositoryLocks> = Arc::new(RepositoryLocks::default());
        let first_read = locks.read(1).await;
        let _second_read = locks.read(1).await;

        let writer_locks: Arc<RepositoryLocks> = Arc::clone(&locks);
        let writer = tokio::spawn(async move {
            let _guard = writer_locks.write(1).await;
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!writer.is_finished(), "write must wait for readers");

        // Another repository is independent.
        let _other = tokio::time::timeout(Duration::from_millis(100), locks.write(2))
            .await
            .expect("different repository is not blocked");

        drop(first_read);
        drop(_second_read);
        tokio::time::timeout(Duration::from_secs(1), writer)
            .await
            .expect("writer finishes")
            .expect("writer task");
    }

    #[tokio::test]
    async fn network_operations_take_turns_and_reads_go_on() {
        let locks: Arc<RepositoryLocks> = Arc::new(RepositoryLocks::default());
        let first = locks.network(1).await;

        let waiting_locks: Arc<RepositoryLocks> = Arc::clone(&locks);
        let second = tokio::spawn(async move {
            let _turn = waiting_locks.network(1).await;
        });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!second.is_finished(), "the second one waits for its turn");

        // Neither another repository nor a look at this one waits for it.
        tokio::time::timeout(Duration::from_millis(100), async {
            let _other = locks.network(2).await;
            let _read = locks.read(1).await;
        })
        .await
        .expect("nothing else is blocked");

        drop(first);
        tokio::time::timeout(Duration::from_secs(1), second)
            .await
            .expect("the second one runs")
            .expect("second task");
    }

    #[tokio::test(start_paused = true)]
    async fn a_network_operation_that_hangs_holds_up_nobody() {
        let locks: RepositoryLocks = RepositoryLocks::default();
        let hanging = locks.network(1).await;
        assert!(hanging.is_some(), "the first one has its turn");
        let before: tokio::time::Instant = tokio::time::Instant::now();
        assert!(locks.network(1).await.is_none(), "the next one goes ahead");
        assert_eq!(before.elapsed().as_secs(), PATIENCE.as_secs());
    }

    #[tokio::test]
    async fn a_push_waits_for_the_commit_before_it_and_then_blocks_nothing() {
        let locks: Arc<RepositoryLocks> = Arc::new(RepositoryLocks::default());
        let commit = locks.write(1).await;
        let pushing: Arc<RepositoryLocks> = Arc::clone(&locks);
        let push = tokio::spawn(async move { pushing.settled(1).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!push.is_finished(), "the commit comes first");
        drop(commit);
        push.await.expect("push task");
        tokio::time::timeout(Duration::from_millis(100), locks.write(1))
            .await
            .expect("the next commit does not wait for the network");
    }
}
