# RustGit

**Git, without the overhead.**

A lightweight, fast, cross-platform Git desktop client built with Rust, Tauri 2, React, and the Git CLI directly—combining one continuous history, commits that open code first, side-by-side conflict resolution, and full keyboard control in a small native binary.

> **Status: 0.6.1.** Installers for Windows, macOS, and Linux are available on the
> [releases page](https://github.com/shrenixcodes/RustGit/releases) (currently unsigned,
> so OS Gatekeeper/SmartScreen warnings appear on first launch). RustGit also checks
> GitHub Releases for newer versions. On Windows and macOS, RustGit prepares the
> installer and closes; on Linux, install updates from the release page.

## Features

- **Like an Instrument:** A dark display says which repository and branch you are in, what there is to pull and to push, and how much has been going on. Four keys do what you do all day: fetch, pull, push, commit. The light on a key is on when there is something to do.
- **The History as Lines:** Every branch is a line in its own colour, every commit a ring on it, and an orange light marks the one that is checked out. Your next commit is the first row, at the end of a dashed line. The **Map** shows the same history from far away.
- **Commit Chart:** A square for every day, coloured by who committed, mixed for two people and white for more. Point at a day for its commits and GitHub usernames, scroll to go back in time, and click to jump to that day in the history.
- **Code First:** Click a commit, and the history folds back to its lines at the left. What the commit did becomes the headline, and all of its code is there to read, with its files beside it. Your uncommitted changes open the same way.
- **Review & Staging in Place:** Unified and split diffs shared across working changes, commits, comparisons, and stashes, with word-level change emphasis, staged `+`/`−` line counts beside the commit message, optional whitespace ignoring, and staging/unstaging/discarding by file, hunk, or `Shift`-selected line ranges.
- **History Search & Per-Commit Inspection:** Search commits by words of the message, `author:`, `branch:`, `since:`, `until:`, or SHA prefix; inspect commit metadata and changed files, with full-width diffs and wrapped lines, and cherry-pick or revert inline.
- **Branches & Conflict Resolution:** Create, switch, rename, delete (with undo), track upstream branches, merge, and rebase. Conflicts are solved block by block with both sides next to each other: take one, take both, or write your own. A resolved file can be opened again, and nothing is written over a file that changed in the meantime.
- **Compare, Stash, Worktrees & Remotes:** Compare any two revisions (commits unique to each side plus file diffs), preview stashed file diffs before applying/popping/dropping, manage linked worktrees, and edit remotes.
- **Sync & GitHub Integration:** Fetch, pull (fast-forward, merge, or rebase), push, publish, clone, and optional automatic background fetching with live Git progress and cancellation. Sign in via GitHub OAuth device flow or PAT (reusing tokens from `gh`, GitHub Desktop, or Git Credential Manager when present) with OS keychain storage on Windows/macOS. Git passwords go through your Git credential helper (`askpass` prompt fallback; never stored by RustGit) and secrets are redacted from errors and command logs.
- **Appearance, Density & Motion Controls:**
  - **Themes:** System, Light, and Dark. A test checks the contrast of both, and Windows contrast themes work too.
  - **Workspace modes:** `Quiet` (spacious daily workflow) and `Deep` (denser history investigation), toggled with `Ctrl/Cmd+Shift+D`.
  - **Size:** Everything larger or smaller with `Ctrl/Cmd +` and `Ctrl/Cmd -`.
  - **Motion preferences:** `Full`, OS-matching (`Follow Windows` / `Follow system`), or `Reduced`.
- **Keyboard-First Workflow:** Global command palette (`Ctrl/Cmd+K`), quick switchers for repositories (`Ctrl/Cmd+P`) and branches (`Ctrl/Cmd+B`), full shortcut reference (`?`), and an Activity panel showing live Git operations and command history.

> **Direct Git execution:** RustGit spawns the Git CLI with explicit arguments (never through a shell).
>
> **Not yet supported:** Pull requests, interactive rebase, submodules, Git LFS.

## Lightweight & Low-End Performance Design

RustGit is engineered to stay responsive even on dual-core CPUs, 4–8 GB RAM laptops, integrated graphics, and large working trees:

- **Native Tauri 2 footprint:** Uses the platform's system WebView instead of bundling Chromium, with `unsafe_code = "forbid"` workspace lints and size/LTO release optimization (`opt-level = "s"`, `lto = true`, a Windows installer of about 3 MiB).
- **Virtualization & chunked DOM rendering:** Commit rows and the lines of uncommitted changes render inside virtualized windows; read-only commit, compare, and stash diffs load incrementally (`250` rows initially, then in chunks) to limit synchronous DOM work. Diffs larger than 2 MiB or 20,000 lines are not loaded.
- **Light by design:** No blur, no glow, no animated backgrounds. The keys get their depth from one solid shadow, things move only with `transform` and `opacity`, and there is no component or animation library. See the [design guide](docs/DESIGN.md).
- **Bounded backend captures & smart watching:** `GitExecutor::run_capped` short-circuits oversized modified, untracked, or committed diff streams right past the `2 MiB` / `20,000`-line limit, commit numstat joins use O(1) hash lookups, query caches garbage-collect inactive diffs/history in `60s`–`90s`, and the filesystem watcher batches and FIFO-caches ignore lookups so ignored build directories (`target/`, `node_modules/`) do not spawn Git subprocess storms.

## Keyboard Shortcuts

Press `?` anywhere in the app for the complete shortcut reference. Highlights:

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd + K` | Open Command Palette |
| `Ctrl/Cmd + F` or `/` | Search Commits |
| `Ctrl/Cmd + 1` / `2` | History / Map |
| `Ctrl/Cmd + P` / `B` | Switch Repository / Branch |
| `Ctrl/Cmd + Shift + F` / `L` / `U` | Fetch / Pull / Push |
| `Ctrl/Cmd + N` / `O` | Create or Open Repository |
| `C` | Write the Next Commit |
| `Ctrl/Cmd + Enter` | Commit Staged Changes |
| `Ctrl/Cmd + J` | Toggle Activity Panel |
| `Ctrl/Cmd + +` / `-` / `0` | Larger, Smaller, Normal Size |
| `Ctrl/Cmd + Shift + D` | Toggle Quiet / Deep Workspace |
| `Ctrl/Cmd + ,` | Open Settings |
| `Ctrl/Cmd + R` or `F5` | Read the Repository Again |

## Technology Stack

| Area | Choice |
| --- | --- |
| **Desktop** | Tauri 2 (native system WebView) |
| **Backend** | Rust (edition 2024, MSRV 1.88, `unsafe_code = "forbid"`), SQLite (`rusqlite`), Git CLI |
| **Frontend** | React 19, TypeScript 7, TanStack Query 5, Zustand 5, Tailwind CSS 4, Vite 8 |
| **Fonts** | Geist, Geist Mono, and Geist Pixel (self-hosted, SIL OFL 1.1) |
| **Tooling** | pnpm 12, Node.js >= 22, Cargo, Vitest 5, GitHub Actions |

## Repository Structure

```text
crates/
  git-engine/    Git CLI execution wrapper, porcelain parsers, diff/patch/status/history engines
  core/          SQLite metadata store, filesystem watcher, askpass broker, GitHub & updater logic
apps/
  desktop/
    src/         React UI, commit graph renderer, virtualized history and changes, state & tests
    src-tauri/   Tauri 2 commands, state management, and native desktop bundle setup
docs/            Design guide, backend contracts, and the project's history
scripts/         Measurements
```

## Building from Source

### Prerequisites

- Rust stable (`rustup`, minimum 1.88)
- Node.js 22+ and pnpm 12.21.0 (the version specified in `package.json`)
- Git
- [Tauri 2 platform prerequisites](https://tauri.app/start/prerequisites/)

### Development & Release Build

```bash
pnpm install
pnpm dev
```

`pnpm dev` starts the Vite development server and launches the native Tauri window. To build an optimized release executable and OS installer bundles:

```bash
pnpm build
```

### Configuration & GitHub Sign-In

- **`RUSTGIT_GITHUB_CLIENT_ID`**: Optional public GitHub OAuth App client ID (with device flow enabled, no secret required) to enable GitHub device-flow sign-in in Settings. Without it, GitHub CLI/GCM token reuse, PAT entry, credential prompts, and all local/remote Git operations continue to work normally.
- **`RUSTGIT_DATA_DIR`**: Optional override directory for isolated local database/state storage.
- **`RUSTGIT_LOG`**: Tracing log filter (defaults to `info`).

## Verification & Testing

```bash
pnpm typecheck
pnpm test
pnpm lint:rust
cargo test --workspace
```

Rust integration tests spin up disposable repositories in temporary directories and never modify user repositories.

The Windows native smoke test launches the built executable against a disposable
repository and exercises the application through WebView2:

```bash
pnpm --filter @rustgit/desktop test:native
```

This command expects `target/debug/rustgit.exe` to have been built first. See
the script's usage comment to test another executable. It also runs on GitHub's
Windows runners in CI and before every release (`native-smoke.yml` and
`release.yml`). Linux and macOS builds are checked by CI, but do not have
equivalent native smoke coverage.

## Documentation

The [design guide](docs/DESIGN.md) describes how the interface looks and
behaves, and the rules that keep it light. The
[IPC contract](docs/integration/API_CONTRACT.md) and
[event contract](docs/integration/EVENT_CONTRACT.md) describe backend interfaces.
The dated audit, progress, acceptance and planning documents retain historical
findings; their status tables are not a current release certification.

## License

Dual-licensed under either [Apache License 2.0](LICENSE-APACHE) or [MIT License](LICENSE-MIT) at your option.

The bundled fonts are licensed under the SIL Open Font License 1.1:
[Geist and Geist Mono](apps/desktop/src/styles/fonts/Geist-OFL.txt) and
[Geist Pixel](apps/desktop/src/styles/fonts/GeistPixel-OFL.txt), the unchanged files of the npm packages
named in [`fonts.css`](apps/desktop/src/styles/fonts.css).
