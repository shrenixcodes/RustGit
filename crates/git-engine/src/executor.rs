use std::collections::VecDeque;
use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::error::{GitError, GitResult};
use crate::redact::redact_credentials;

/// Maximum number of command records kept in memory for the command inspector.
const HISTORY_CAPACITY: usize = 200;

/// Settings that change what Git prints. The parsers rely on Git's defaults,
/// so a user's own configuration must not reach them.
const OUTPUT_FORMAT: [&str; 8] = [
    "core.quotepath=false",
    "color.ui=false",
    "diff.noprefix=false",
    "diff.mnemonicPrefix=false",
    "diff.srcPrefix=a/",
    "diff.dstPrefix=b/",
    "diff.suppressBlankEmpty=false",
    "log.showSignature=false",
];

/// A completed Git invocation, with credentials redacted, for display in the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRecord {
    /// Monotonically increasing per executor (per process in the app).
    pub sequence: u64,
    /// Unix time in milliseconds when the command started.
    pub started_at: u64,
    pub args: Vec<String>,
    pub cwd: String,
    pub duration_ms: u64,
    pub exit_code: Option<i32>,
    pub stderr: String,
}

const TOKEN_ACTIVE: u8 = 0;
const TOKEN_CANCELLED: u8 = 1;
const TOKEN_COMMITTED: u8 = 2;

/// Cooperative cancellation for long-running commands. Cloning shares the state.
///
/// Once an operation reaches a step that must not be interrupted it calls
/// [`CancelToken::commit`]; from then on [`CancelToken::cancel`] refuses, so
/// callers can tell the user truthfully whether cancelling took effect.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicU8>);

impl CancelToken {
    /// A token that can never be cancelled (e.g. for push).
    pub fn uncancellable() -> Self {
        Self(Arc::new(AtomicU8::new(TOKEN_COMMITTED)))
    }

    /// Requests cancellation. Returns `false` if the operation already
    /// committed to finishing (or was cancelled before).
    pub fn cancel(&self) -> bool {
        self.0
            .compare_exchange(
                TOKEN_ACTIVE,
                TOKEN_CANCELLED,
                Ordering::SeqCst,
                Ordering::SeqCst,
            )
            .is_ok()
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst) == TOKEN_CANCELLED
    }

    /// Marks the start of a non-cancellable step. Returns `false` if
    /// cancellation was requested first, in which case the step must not run.
    pub fn commit(&self) -> bool {
        match self.0.compare_exchange(
            TOKEN_ACTIVE,
            TOKEN_COMMITTED,
            Ordering::SeqCst,
            Ordering::SeqCst,
        ) {
            Ok(_) => true,
            Err(state) => state == TOKEN_COMMITTED,
        }
    }
}

/// Output captured up to a stdout byte ceiling so huge diffs cannot exhaust memory.
#[derive(Debug, Clone)]
pub struct CappedOutput {
    pub output: Output,
    pub truncated: bool,
}

/// Runs the Git executable with explicit arguments. Never uses a shell.
#[derive(Debug, Clone)]
pub struct GitExecutor {
    git_path: PathBuf,
    history: Arc<Mutex<VecDeque<CommandRecord>>>,
    sequence: Arc<AtomicU64>,
    /// Extra environment for every Git process (the credential prompt helper).
    extra_env: Arc<Vec<(OsString, OsString)>>,
}

impl GitExecutor {
    /// Returns a copy that also sets `variables` on every Git process it starts.
    #[must_use]
    pub fn with_env(mut self, variables: Vec<(OsString, OsString)>) -> Self {
        self.extra_env = Arc::new(variables);
        self
    }

    /// Returns a copy for unattended work (background fetches): no prompt
    /// helper is offered and Git Credential Manager is told not to open its
    /// own windows, so missing credentials fail instead of interrupting the
    /// user. Command history stays shared with `self`.
    #[must_use]
    pub fn without_prompts(&self) -> Self {
        const PROMPT_VARIABLES: [&str; 3] = ["GIT_ASKPASS", "SSH_ASKPASS", "SSH_ASKPASS_REQUIRE"];
        let mut variables: Vec<(OsString, OsString)> = self
            .extra_env
            .iter()
            .filter(|(name, _)| !PROMPT_VARIABLES.iter().any(|prompt| name == prompt))
            .cloned()
            .collect();
        variables.push(("GCM_INTERACTIVE".into(), "never".into()));
        Self {
            extra_env: Arc::new(variables),
            ..self.clone()
        }
    }

    /// Creates an executor for the given Git binary (`git` resolves through `PATH`).
    pub fn new(git_path: impl Into<PathBuf>) -> Self {
        Self {
            git_path: git_path.into(),
            history: Arc::new(Mutex::new(VecDeque::with_capacity(HISTORY_CAPACITY))),
            sequence: Arc::new(AtomicU64::new(0)),
            extra_env: Arc::new(Vec::new()),
        }
    }

    pub fn git_path(&self) -> &Path {
        &self.git_path
    }

    /// Returns the installed Git version string, e.g. `2.54.0.windows.1`.
    pub fn version(&self) -> GitResult<String> {
        let current_dir: PathBuf = std::env::current_dir()?;
        let stdout: String = self.run_text(&current_dir, ["--version"])?;
        stdout
            .trim()
            .strip_prefix("git version ")
            .map(str::to_owned)
            .ok_or_else(|| GitError::Parse {
                command: "--version".to_owned(),
                detail: stdout.trim().to_owned(),
            })
    }

    /// Runs Git and returns stdout as UTF-8 (lossy) text when the exit code is zero.
    pub fn run_text<I, S>(&self, cwd: &Path, args: I) -> GitResult<String>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let output: Output = self.run(cwd, args, None)?;
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }

    /// Runs Git, optionally writing `stdin`, and fails on a non-zero exit code.
    pub fn run<I, S>(&self, cwd: &Path, args: I, stdin: Option<&[u8]>) -> GitResult<Output>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let args: Vec<OsString> = collect_args(args);
        let output: Output = self.execute(cwd, &args, stdin)?;
        check_success(&args, output)
    }

    /// Runs Git and returns its output regardless of exit code.
    pub fn run_unchecked<I, S>(
        &self,
        cwd: &Path,
        args: I,
        stdin: Option<&[u8]>,
    ) -> GitResult<Output>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let args: Vec<OsString> = collect_args(args);
        self.execute(cwd, &args, stdin)
    }

    /// Runs Git and caps stdout at `max_stdout_bytes`, killing the process early if exceeded.
    pub fn run_capped<I, S>(
        &self,
        cwd: &Path,
        args: I,
        max_stdout_bytes: usize,
        allowed_codes: &[i32],
    ) -> GitResult<CappedOutput>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        let args: Vec<OsString> = collect_args(args);
        let started: Instant = Instant::now();
        let started_at: u64 = unix_millis();
        let mut child: Child = self.spawn_with(cwd, &args, false, true)?;
        let stderr_reader: JoinHandle<Vec<u8>> = read_all_in_thread(child.stderr.take());

        let (stdout, truncated) = child
            .stdout
            .take()
            .map(|pipe| read_capped(pipe, max_stdout_bytes))
            .unwrap_or_default();
        if truncated {
            kill_process_tree(&mut child);
        }
        let status: ExitStatus = child.wait()?;
        let output: Output = Output {
            status,
            stdout,
            stderr: stderr_reader.join().unwrap_or_default(),
        };
        self.record(cwd, &args, started_at, started.elapsed(), &output);
        if !truncated
            && !output.status.success()
            && !output
                .status
                .code()
                .is_some_and(|code: i32| allowed_codes.contains(&code))
        {
            return check_success(&args, output).map(|output| CappedOutput {
                output,
                truncated: false,
            });
        }
        Ok(CappedOutput { output, truncated })
    }

    /// Runs Git, delivering each stderr progress line (split on `\r` and `\n`)
    /// to `on_stderr_line` as it arrives. When `cancel` is triggered the Git
    /// process is killed and [`GitError::Cancelled`] is returned.
    pub fn run_streaming<I, S>(
        &self,
        cwd: &Path,
        args: I,
        cancel: &CancelToken,
        on_stderr_line: &mut dyn FnMut(&str),
    ) -> GitResult<Output>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<OsStr>,
    {
        if cancel.is_cancelled() {
            return Err(GitError::Cancelled);
        }
        let args: Vec<OsString> = collect_args(args);
        let started: Instant = Instant::now();
        let started_at: u64 = unix_millis();
        let mut child: Child = self.spawn_with(cwd, &args, false, true)?;

        let stdout_reader: JoinHandle<Vec<u8>> = read_all_in_thread(child.stdout.take());
        let (sender, receiver): (Sender<String>, Receiver<String>) = mpsc::channel();
        let stderr_pipe: Option<std::process::ChildStderr> = child.stderr.take();
        let stderr_reader: JoinHandle<Vec<u8>> =
            std::thread::spawn(move || stream_lines(stderr_pipe, &sender));

        let mut cancelled: bool = false;
        let status: ExitStatus = loop {
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(line) => on_stderr_line(&line),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => {
                    if let Some(status) = child.try_wait()? {
                        break status;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
            if cancel.is_cancelled() && !cancelled {
                cancelled = true;
                kill_process_tree(&mut child);
            }
            if cancelled {
                break child.wait()?;
            }
        };
        // Drain lines still queued after exit.
        while let Ok(line) = receiver.try_recv() {
            on_stderr_line(&line);
        }

        let output: Output = Output {
            status,
            stdout: stdout_reader.join().unwrap_or_default(),
            stderr: stderr_reader.join().unwrap_or_default(),
        };
        self.record(cwd, &args, started_at, started.elapsed(), &output);
        if cancelled {
            return Err(GitError::Cancelled);
        }
        check_success(&args, output)
    }

    fn spawn(&self, cwd: &Path, args: &[OsString], piped_stdin: bool) -> GitResult<Child> {
        self.spawn_with(cwd, args, piped_stdin, false)
    }

    /// `own_group` puts the process in a new process group (Unix) so the
    /// whole tree (remote helpers, ssh, diff filters) can be killed on
    /// cancellation or truncation.
    fn spawn_with(
        &self,
        cwd: &Path,
        args: &[OsString],
        piped_stdin: bool,
        own_group: bool,
    ) -> GitResult<Child> {
        let mut command: Command = Command::new(&self.git_path);
        for setting in OUTPUT_FORMAT {
            command.args(["-c", setting]);
        }
        command
            .args(args)
            .current_dir(cwd)
            // Never block on an interactive credential prompt or terminal editor.
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_EDITOR", "true")
            // Stable English messages so failures can be classified. Paths and
            // commit text are unaffected (-z, core.quotepath=false).
            .env("LC_ALL", "C")
            .env("LANG", "C")
            .stdin(if piped_stdin {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command.envs(self.extra_env.iter().map(|(k, v)| (k, v)));
        hide_console_window(&mut command);
        if own_group {
            new_process_group(&mut command);
        }
        command.spawn().map_err(|error: std::io::Error| {
            if !cwd.is_dir() {
                // Moved, renamed or on a disk that is gone. The system reports it like a missing Git.
                GitError::InvalidPath(cwd.to_path_buf())
            } else if error.kind() == ErrorKind::NotFound {
                GitError::GitNotFound(self.git_path.clone())
            } else {
                GitError::Io(error)
            }
        })
    }

    fn execute(&self, cwd: &Path, args: &[OsString], stdin: Option<&[u8]>) -> GitResult<Output> {
        let started: Instant = Instant::now();
        let started_at: u64 = unix_millis();
        let mut child: Child = self.spawn(cwd, args, stdin.is_some())?;

        // Write stdin from another thread so a child that fills its stdout
        // pipe before reading all input cannot deadlock us.
        let writer: Option<JoinHandle<std::io::Result<()>>> = match (stdin, child.stdin.take()) {
            (Some(input), Some(mut pipe)) => {
                let input: Vec<u8> = input.to_vec();
                Some(std::thread::spawn(move || pipe.write_all(&input)))
            }
            _ => None,
        };
        let output: Output = child.wait_with_output()?;
        // Record before joining stdin so a write failure still appears in command history.
        self.record(cwd, args, started_at, started.elapsed(), &output);
        if let Some(writer) = writer {
            // A child may exit without reading all input (e.g. on error);
            // its exit status is what matters, so a broken pipe is ignored.
            match writer.join() {
                Ok(Err(error)) if error.kind() != ErrorKind::BrokenPipe => {
                    return Err(GitError::Io(error));
                }
                _ => {}
            }
        }
        Ok(output)
    }

    fn record(
        &self,
        cwd: &Path,
        args: &[OsString],
        started_at: u64,
        elapsed: Duration,
        output: &Output,
    ) {
        let record: CommandRecord = CommandRecord {
            sequence: self.sequence.fetch_add(1, Ordering::SeqCst) + 1,
            started_at,
            args: args
                .iter()
                .map(|arg: &OsString| redact_credentials(&arg.to_string_lossy()))
                .collect(),
            cwd: cwd.to_string_lossy().into_owned(),
            duration_ms: u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX),
            exit_code: output.status.code(),
            stderr: redact_credentials(String::from_utf8_lossy(&output.stderr).trim()),
        };
        tracing::debug!(
            args = ?record.args,
            duration_ms = record.duration_ms,
            exit_code = ?record.exit_code,
            "git command finished"
        );
        if let Ok(mut history) = self.history.lock() {
            if history.len() == HISTORY_CAPACITY {
                history.pop_front();
            }
            history.push_back(record);
        }
    }

    /// Returns the most recent command records, oldest first.
    pub fn history(&self) -> Vec<CommandRecord> {
        self.history
            .lock()
            .map(|history| history.iter().cloned().collect())
            .unwrap_or_default()
    }
}

fn check_success(args: &[OsString], output: Output) -> GitResult<Output> {
    if output.status.success() {
        Ok(output)
    } else {
        Err(GitError::CommandFailed {
            command: command_label(args),
            exit_code: output.status.code(),
            stderr: redact_credentials(String::from_utf8_lossy(&output.stderr).trim()),
        })
    }
}

fn read_all_in_thread<R: Read + Send + 'static>(pipe: Option<R>) -> JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buffer: Vec<u8> = Vec::new();
        if let Some(mut pipe) = pipe {
            // Read errors end the stream; the exit status reports failures.
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    })
}

/// Grow normally for small reads, but avoid doubling past the cap on the last allocation.
fn read_capped(mut pipe: impl Read, cap: usize) -> (Vec<u8>, bool) {
    let mut bytes = Vec::new();
    let mut chunk = [0; 8192];
    while let Some(read) = read_chunk(&mut pipe, &mut chunk) {
        let remaining = cap - bytes.len();
        let take = read.min(remaining);
        if bytes.len() + take > bytes.capacity() && bytes.capacity() > cap / 2 {
            bytes.reserve_exact(remaining);
        }
        bytes.extend_from_slice(&chunk[..take]);
        // At exactly the cap we still need one read to distinguish EOF from truncation.
        if read > remaining {
            return (bytes, true);
        }
    }
    (bytes, false)
}

/// Reads one chunk, retrying on `Interrupted` (EINTR) so signals never look like EOF.
fn read_chunk<R: Read>(pipe: &mut R, chunk: &mut [u8]) -> Option<usize> {
    loop {
        match pipe.read(chunk) {
            Ok(0) => return None,
            Ok(read) => return Some(read),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
}

/// Reads `pipe` to the end, sending each `\r`- or `\n`-terminated line, and
/// returns everything read.
fn stream_lines<R: Read>(pipe: Option<R>, sender: &Sender<String>) -> Vec<u8> {
    let mut all: Vec<u8> = Vec::new();
    let Some(mut pipe) = pipe else {
        return all;
    };
    let mut line: Vec<u8> = Vec::new();
    let mut chunk: [u8; 4096] = [0; 4096];
    while let Some(read) = read_chunk(&mut pipe, &mut chunk) {
        all.extend_from_slice(&chunk[..read]);
        for byte in &chunk[..read] {
            if *byte == b'\r' || *byte == b'\n' {
                if !line.is_empty() {
                    // The receiver may be gone after cancellation.
                    let _ = sender.send(String::from_utf8_lossy(&line).into_owned());
                    line.clear();
                }
            } else {
                line.push(*byte);
            }
        }
    }
    if !line.is_empty() {
        let _ = sender.send(String::from_utf8_lossy(&line).into_owned());
    }
    all
}

fn unix_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

fn collect_args<I, S>(args: I) -> Vec<OsString>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.into_iter()
        .map(|arg: S| arg.as_ref().to_os_string())
        .collect()
}

fn command_label(args: &[OsString]) -> String {
    let joined: Vec<String> = args
        .iter()
        .map(|arg: &OsString| arg.to_string_lossy().into_owned())
        .collect();
    redact_credentials(&joined.join(" "))
}

/// Kills `child` and every process it started (Git's remote helpers and ssh
/// keep its pipes open otherwise). Errors mean the processes already exited.
fn kill_process_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let pid: String = child.id().to_string();
        let mut taskkill: Command = Command::new("taskkill");
        taskkill
            .args(["/T", "/F", "/PID", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut taskkill);
        let _ = taskkill.status();
    }
    // A system call, never the `kill` program: the one Ubuntu 24.04 ships
    // (procps 4.0.4) reads only the first digit of a group id, so `-1443247`
    // becomes `-1`, which is every process the user owns.
    #[cfg(unix)]
    {
        use rustix::process::{Pid, Signal, kill_process_group};
        // macOS can miss a process that is being forked while the group is
        // signalled. `child` is not reaped yet, so its group id is still ours.
        let rounds: u32 = if cfg!(target_os = "macos") { 5 } else { 1 };
        for round in 0..rounds {
            if round > 0 {
                std::thread::sleep(Duration::from_millis(10));
            }
            let _ = kill_process_group(Pid::from_child(child), Signal::KILL);
        }
    }
    let _ = child.kill();
}

#[cfg(unix)]
fn new_process_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
fn new_process_group(_command: &mut Command) {}

#[cfg(windows)]
fn hide_console_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_console_window(_command: &mut Command) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_prompts_drops_the_prompt_helper_only() {
        let git: GitExecutor = GitExecutor::new("git").with_env(vec![
            ("GIT_ASKPASS".into(), "helper".into()),
            ("SSH_ASKPASS".into(), "helper".into()),
            ("SSH_ASKPASS_REQUIRE".into(), "force".into()),
            ("RUSTGIT_ASKPASS_ADDR".into(), "127.0.0.1:1".into()),
        ]);
        let quiet: GitExecutor = git.without_prompts();
        let names: Vec<&OsString> = quiet.extra_env.iter().map(|(name, _)| name).collect();
        assert_eq!(names, ["RUSTGIT_ASKPASS_ADDR", "GCM_INTERACTIVE"]);
        assert!(Arc::ptr_eq(&quiet.history, &git.history));
    }

    #[test]
    fn run_capped_truncates_stdout_past_limit() {
        let git: GitExecutor = GitExecutor::new("git");
        let dir: PathBuf = std::env::current_dir().expect("cwd");
        let full = git
            .run_capped(&dir, ["--version"], 4096, &[0])
            .expect("full --version");
        assert!(!full.truncated);
        assert!(full.output.stdout.starts_with(b"git version "));

        let capped = git
            .run_capped(&dir, ["--version"], 4, &[0])
            .expect("capped --version");
        assert!(capped.truncated);
        assert_eq!(capped.output.stdout.len(), 4);
    }

    #[test]
    fn capped_reads_stop_at_the_limit_without_doubling_the_last_buffer() {
        let cap = crate::diff::SINGLE_DIFF_CAPTURE_CAP;
        let input = vec![42; cap + 1];
        for len in [cap - 1, cap, cap + 1] {
            let (bytes, truncated) = read_capped(&input[..len], cap);
            assert_eq!(bytes, &input[..len.min(cap)]);
            assert_eq!(truncated, len > cap);
            assert!(bytes.capacity() <= cap);
        }
        let (small, truncated) = read_capped(&b"tiny"[..], cap);
        assert!(!truncated);
        assert!(small.capacity() < 8192);
    }

    #[test]
    fn read_chunk_retries_interrupted_reads() {
        struct FlakyReader {
            step: usize,
        }

        impl Read for FlakyReader {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                self.step += 1;
                match self.step {
                    1 => Err(std::io::Error::from(ErrorKind::Interrupted)),
                    2 => {
                        buf[..2].copy_from_slice(b"ok");
                        Ok(2)
                    }
                    _ => Ok(0),
                }
            }
        }

        let mut reader = FlakyReader { step: 0 };
        let mut buf: [u8; 8] = [0; 8];
        assert_eq!(read_chunk(&mut reader, &mut buf), Some(2));
        assert_eq!(&buf[..2], b"ok");
        assert_eq!(read_chunk(&mut reader, &mut buf), None);
    }
}
