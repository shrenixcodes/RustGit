use rusqlite::{OptionalExtension, Row, params};
use serde::Serialize;

use super::{Database, DatabaseError, DatabaseResult, unix_now};
use crate::strip_verbatim_prefix;

/// A repository known to RustGit. Removing an entry never touches the files on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepositoryEntry {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub pinned: bool,
    pub added_at: i64,
    pub last_opened_at: Option<i64>,
}

const COLUMNS: &str = "id, path, name, pinned, added_at, last_opened_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<RepositoryEntry> {
    Ok(RepositoryEntry {
        id: row.get(0)?,
        path: row.get(1)?,
        name: row.get(2)?,
        pinned: row.get(3)?,
        added_at: row.get(4)?,
        last_opened_at: row.get(5)?,
    })
}

impl Database {
    /// Pinned first, then most recently opened, then by name.
    pub fn list_repositories(&self) -> DatabaseResult<Vec<RepositoryEntry>> {
        let connection = self.lock()?;
        let mut statement = connection.prepare_cached(&format!(
            "SELECT {COLUMNS} FROM repositories \
             ORDER BY pinned DESC, last_opened_at IS NULL, last_opened_at DESC, name COLLATE NOCASE"
        ))?;
        let rows = statement.query_map([], from_row)?;
        rows.collect::<rusqlite::Result<Vec<RepositoryEntry>>>()
            .map_err(DatabaseError::from)
    }

    pub fn get_repository(&self, id: i64) -> DatabaseResult<RepositoryEntry> {
        let connection = self.lock()?;
        connection
            .query_row(
                &format!("SELECT {COLUMNS} FROM repositories WHERE id = ?1"),
                params![id],
                from_row,
            )
            .optional()?
            .ok_or(DatabaseError::RepositoryNotFound(id))
    }

    /// Registers a repository root (or returns the existing entry) and marks it opened.
    pub fn upsert_repository(&self, path: &str, name: &str) -> DatabaseResult<RepositoryEntry> {
        let now: i64 = unix_now();
        self.lock()?
            .query_row(
                &format!(
                    "INSERT INTO repositories (path, name, added_at, last_opened_at) \
                     VALUES (?1, ?2, ?3, ?3) \
                     ON CONFLICT(path) DO UPDATE SET last_opened_at = excluded.last_opened_at \
                     RETURNING {COLUMNS}"
                ),
                params![path, name, now],
                from_row,
            )
            .map_err(DatabaseError::from)
    }

    pub fn touch_repository(&self, id: i64) -> DatabaseResult<RepositoryEntry> {
        self.lock()?
            .query_row(
                &format!(
                    "UPDATE repositories SET last_opened_at = ?2 WHERE id = ?1 RETURNING {COLUMNS}"
                ),
                params![id, unix_now()],
                from_row,
            )
            .optional()?
            .ok_or(DatabaseError::RepositoryNotFound(id))
    }

    pub fn set_repository_pinned(&self, id: i64, pinned: bool) -> DatabaseResult<RepositoryEntry> {
        self.lock()?
            .query_row(
                &format!("UPDATE repositories SET pinned = ?2 WHERE id = ?1 RETURNING {COLUMNS}"),
                params![id, pinned],
                from_row,
            )
            .optional()?
            .ok_or(DatabaseError::RepositoryNotFound(id))
    }

    /// Forgets a repository. The working tree on disk is not modified.
    pub fn remove_repository(&self, id: i64) -> DatabaseResult<()> {
        let changed: usize = self
            .lock()?
            .execute("DELETE FROM repositories WHERE id = ?1", params![id])?;
        if changed == 0 {
            return Err(DatabaseError::RepositoryNotFound(id));
        }
        Ok(())
    }
}

fn normalize_repo_path(path: &str) -> String {
    let normalized: String = strip_verbatim_prefix(path).replace('\\', "/");
    let trimmed: &str = normalized.trim_end_matches('/');
    let result: String = if trimmed.is_empty() && !normalized.is_empty() {
        "/".to_owned()
    } else {
        trimmed.to_owned()
    };
    let bytes: &[u8] = result.as_bytes();
    let has_drive: bool = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    if cfg!(windows) || has_drive {
        result.to_ascii_lowercase()
    } else {
        result
    }
}

/// The registered repository whose root is the longest prefix of `path`
/// (separators, verbatim prefixes, and Windows drive casing normalized),
/// e.g. to attribute a Git command's working directory to a repository.
pub fn owning_repository(repositories: &[RepositoryEntry], path: &str) -> Option<i64> {
    let normalized: String = normalize_repo_path(path);
    repositories
        .iter()
        .filter_map(|entry: &RepositoryEntry| {
            let root: String = normalize_repo_path(&entry.path);
            let matches: bool = normalized == root
                || normalized.starts_with(&format!("{}/", root.trim_end_matches('/')));
            matches.then_some((entry.id, root.len()))
        })
        .max_by_key(|&(_, len)| len)
        .map(|(id, _)| id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: i64, path: &str) -> RepositoryEntry {
        RepositoryEntry {
            id,
            path: path.to_owned(),
            name: String::new(),
            pinned: false,
            added_at: 0,
            last_opened_at: None,
        }
    }

    #[test]
    fn owning_repository_prefers_the_deepest_root() {
        let entries: Vec<RepositoryEntry> = vec![
            entry(1, "D:/code/app"),
            entry(2, "D:/code/app/vendor/lib"),
            entry(3, "D:/code/application"),
        ];
        assert_eq!(owning_repository(&entries, "D:/code/app"), Some(1));
        assert_eq!(owning_repository(&entries, r"D:\code\app\src"), Some(1));
        assert_eq!(owning_repository(&entries, r"\\?\d:\CODE\APP\src"), Some(1));
        assert_eq!(
            owning_repository(&entries, "D:/code/app/vendor/lib/x"),
            Some(2)
        );
        assert_eq!(owning_repository(&entries, "D:/code/application"), Some(3));
        assert_eq!(owning_repository(&entries, "D:/other"), None);
    }

    #[test]
    fn upsert_is_idempotent_per_path() {
        let db: Database = Database::open_in_memory().expect("db");
        let first: RepositoryEntry = db.upsert_repository("/r/alpha", "alpha").expect("insert");
        let second: RepositoryEntry = db.upsert_repository("/r/alpha", "alpha").expect("upsert");
        assert_eq!(first.id, second.id);
        assert_eq!(db.list_repositories().expect("list").len(), 1);
    }

    #[test]
    fn pinned_repositories_sort_first() {
        let db: Database = Database::open_in_memory().expect("db");
        db.upsert_repository("/r/alpha", "alpha").expect("insert");
        let beta: RepositoryEntry = db.upsert_repository("/r/beta", "beta").expect("insert");
        db.upsert_repository("/r/gamma", "gamma").expect("insert");

        db.set_repository_pinned(beta.id, true).expect("pin");
        let names: Vec<String> = db
            .list_repositories()
            .expect("list")
            .into_iter()
            .map(|entry: RepositoryEntry| entry.name)
            .collect();
        assert_eq!(names.first().map(String::as_str), Some("beta"));
    }

    #[test]
    fn remove_and_missing_ids() {
        let db: Database = Database::open_in_memory().expect("db");
        let entry: RepositoryEntry = db.upsert_repository("/r/alpha", "alpha").expect("insert");
        db.remove_repository(entry.id).expect("remove");
        assert!(db.list_repositories().expect("list").is_empty());
        assert!(matches!(
            db.remove_repository(entry.id),
            Err(DatabaseError::RepositoryNotFound(_))
        ));
        assert!(matches!(
            db.set_repository_pinned(entry.id, true),
            Err(DatabaseError::RepositoryNotFound(_))
        ));
        assert!(matches!(
            db.get_repository(entry.id),
            Err(DatabaseError::RepositoryNotFound(_))
        ));
    }
}
