# RustGit backend event contract

Owner: core engineering session. Events are emitted with Tauri's event system
and received with `listen(name, handler)` from `@tauri-apps/api/event`.
Handlers must be removed with the returned unlisten function when the
component unmounts.

**Current state: all three events below are IMPLEMENTED (contract C-2) and verified in the native app.** The window capability grants `core:event:default`. All state reaches the UI through
command responses and these events. The UI should still refresh on window
focus (events can be missed while a repository is not watched).

## State invalidation rules (in force now)

| After                                         | Invalidate                          |
| --------------------------------------------- | ----------------------------------- |
| The status, whatever replaced it              | the `file_diff`s of the files whose entry is another one, and those of staged files when `branch.oid` moved; no other diff |
| Any staging command (`stage_*`, `unstage_*`, `discard_paths`, `apply_hunk`) | status (replace with response) and `change_totals`; the file's `file_diff` after lines were discarded; after a failure every `file_diff` |
| `create_commit`                               | status (replace), totals, `commit_context`, `log_page`, `list_refs` |
| `add/init/remove_repository`, `set_repository_pinned`, `open_repository` | `list_repositories` |
| Window regains focus                          | stale queries for the open repository |
| Branch mutations, merge/rebase/cherry-pick/revert, stash apply, `continue_operation`, `skip_operation`, `abort_operation` | status, diffs, `list_refs`, `log_page`, `commit_context` |
| `resolve_conflict`, `reopen_conflict`         | status (replace), diffs, totals, `commit_context`; `conflict_versions` is never served from a cache |
| `operation-finished` (fetch/pull/push)        | status, `list_refs`, `log_page`; pull also diffs |

## Events

### `repository-changed` — IMPLEMENTED

Emitted for repositories registered with `watch_repository` when the
filesystem watcher (notify) sees changes, debounced 300 ms trailing and at
most one event per 2 s of continuous activity. Includes changes RustGit made
itself (the UI's invalidation is idempotent). `.git/objects`, `.git/logs`,
`*.lock` files and top-level directories Git ignores (e.g. `node_modules`,
`target`) are not watched. Call `watch_repository({ id })` when a
repository is opened and `unwatch_repository({ id })` when it is closed. Linked worktrees: the worktree's own git
directory (index, HEAD) and the common directory (refs, config) are watched.

```ts
interface RepositoryChanged {
  repositoryId: number;
  scopes: ("worktree" | "index" | "refs" | "head" | "config")[];
  /** The edited files, relative to the repository. With the scope "worktree", null means that there are too many to name. */
  worktreePaths: string[] | null;
}
```

The UI invalidates status for every scope (how far a branch is ahead or
behind is part of it), the diffs of `worktreePaths`, branch/history queries
for `refs`/`head`, commit context for `refs`/`head`/`config`, and remotes for
`config`. If
watching fails or events overflow, the backend emits one event with every scope
so the UI performs a full refresh.

### `operation-progress` — IMPLEMENTED

For long-running operations (clone, fetch, pull, push).

```ts
interface OperationProgress {
  operationId: string;
  repositoryId: number | null;
  kind: "clone" | "fetch" | "pull" | "push" | "delete_remote_branch";
  phase: string;            // Git's own phase text, e.g. "Receiving objects"
  /** Only when Git reported counts; never synthesized. */
  progress: { current: number; total: number } | null;
}
```

### `operation-finished` — IMPLEMENTED

```ts
interface OperationFinished {
  operationId: string;
  repositoryId: number | null;   // for clone: the newly registered repository
  outcome: "succeeded" | "failed" | "cancelled";
  error: CommandError | null;
}
```

Progress values come only from Git's own progress output; the backend never
invents progress. Progress events are throttled to at most 10 per second per
operation. `operation-finished` is emitted exactly once per operation id.
