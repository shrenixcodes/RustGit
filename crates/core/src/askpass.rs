//! Credential prompts for Git and ssh.
//!
//! Git processes run without a terminal, so a missing password or key
//! passphrase would just fail. Instead every Git process is started with
//! `GIT_ASKPASS` / `SSH_ASKPASS` pointing at this executable. In that mode
//! it connects to the broker below, over loopback and with a random token,
//! and prints whatever the user typed into the application. Answers pass
//! through memory only: they are never stored, logged or put in a command
//! line. Git credential helpers (Git Credential Manager) still run first.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{self, BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::locks::lock_unpoisoned;

pub const ADDRESS_VARIABLE: &str = "RUSTGIT_ASKPASS_ADDR";
pub const TOKEN_VARIABLE: &str = "RUSTGIT_ASKPASS_TOKEN";

const MAX_LINE: usize = 8 * 1024;
/// Stands for a line break inside a prompt, which is one line on the wire.
const LINE_BREAK: char = '\u{1e}';
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// Slightly longer than the UI prompt timeout (300 s) so expiry events fire first
/// while still bounding waits if the broker stalls.
const PROMPT_READ_TIMEOUT: Duration = Duration::from_secs(330);

/// Payload of the `credential-requested` event. The prompt has any
/// credentials embedded in URLs removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialRequest {
    pub request_id: String,
    pub prompt: String,
    /// The answer should be hidden while it is typed.
    pub secret: bool,
}

/// Payload of the `credential-expired` event when a prompt times out before
/// the user responds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialExpired {
    pub request_id: String,
}

/// Prompts waiting for an answer from the user interface.
#[derive(Debug, Default)]
pub struct PendingPrompts {
    next: AtomicU64,
    cancelled: AtomicBool,
    waiting: Mutex<HashMap<String, Sender<Option<String>>>>,
}

impl PendingPrompts {
    /// Registers a prompt; the receiver yields the user's answer.
    pub fn register(&self) -> (String, Receiver<Option<String>>) {
        let id: String = format!("credential-{}", self.next.fetch_add(1, Ordering::Relaxed));
        let (sender, receiver) = mpsc::channel();
        if self.cancelled.load(Ordering::SeqCst) {
            let _ = sender.send(None);
            return (id, receiver);
        }
        lock_unpoisoned(&self.waiting).insert(id.clone(), sender);
        (id, receiver)
    }

    /// Delivers an answer (`None` = declined). False if the prompt is gone.
    pub fn answer(&self, id: &str, answer: Option<String>) -> bool {
        let sender: Option<Sender<Option<String>>> = lock_unpoisoned(&self.waiting).remove(id);
        sender.is_some_and(|sender| sender.send(answer).is_ok())
    }

    pub fn forget(&self, id: &str) {
        lock_unpoisoned(&self.waiting).remove(id);
    }

    /// Cancels all waiting prompts and rejects subsequent registrations so
    /// shutdown never blocks waiting on a closed window.
    pub fn cancel_all(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let mut waiting = lock_unpoisoned(&self.waiting);
        for (_, sender) in waiting.drain() {
            let _ = sender.send(None);
        }
    }

    /// Waits up to `timeout` for an answer, cleaning up the pending entry and
    /// notifying `on_expired` if no answer arrives in time.
    pub fn wait_for_answer(
        &self,
        id: &str,
        receiver: Receiver<Option<String>>,
        timeout: Duration,
        on_expired: impl FnOnce(CredentialExpired),
    ) -> Option<String> {
        if self.cancelled.load(Ordering::SeqCst) {
            self.forget(id);
            return None;
        }
        let answer = receiver.recv_timeout(timeout);
        self.forget(id);
        match answer {
            Ok(answer) => answer,
            Err(_) => {
                on_expired(CredentialExpired {
                    request_id: id.to_owned(),
                });
                None
            }
        }
    }
}

/// Answers one prompt; `None` means the user declined. May block for a long time.
pub type PromptHandler = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Listens for prompts from helper processes started by Git.
#[derive(Debug, Clone)]
pub struct AskpassBroker {
    address: SocketAddr,
    token: String,
    shutdown: Arc<AtomicBool>,
}

impl AskpassBroker {
    /// Starts the listener thread until [`Self::shutdown`] is called or the process exits.
    pub fn start(handler: PromptHandler) -> io::Result<Self> {
        let listener: TcpListener = TcpListener::bind(("127.0.0.1", 0))?;
        let address: SocketAddr = listener.local_addr()?;
        let token: String = random_token()?;
        let expected: String = token.clone();
        let shutdown: Arc<AtomicBool> = Arc::new(AtomicBool::new(false));
        let stop: Arc<AtomicBool> = Arc::clone(&shutdown);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                let handler: PromptHandler = Arc::clone(&handler);
                let expected: String = expected.clone();
                let stop_conn: Arc<AtomicBool> = Arc::clone(&stop);
                std::thread::spawn(move || {
                    if let Err(error) = serve(stream, &expected, &stop_conn, &handler) {
                        tracing::debug!(%error, "askpass request failed");
                    }
                });
            }
        });
        Ok(Self {
            address,
            token,
            shutdown,
        })
    }

    /// Signals the accept loop and active handlers to stop accepting prompts.
    pub fn shutdown(&self) {
        if self.shutdown.swap(true, Ordering::SeqCst) {
            return;
        }
        // Wake the blocking `listener.incoming()` call so the listener thread exits promptly.
        let _ = TcpStream::connect_timeout(&self.address, Duration::from_millis(200));
    }

    /// Environment that makes Git and ssh use `helper` for prompts.
    pub fn environment(&self, helper: &Path) -> Vec<(OsString, OsString)> {
        vec![
            ("GIT_ASKPASS".into(), helper.as_os_str().to_owned()),
            ("SSH_ASKPASS".into(), helper.as_os_str().to_owned()),
            ("SSH_ASKPASS_REQUIRE".into(), "force".into()),
            (ADDRESS_VARIABLE.into(), self.address.to_string().into()),
            (TOKEN_VARIABLE.into(), self.token.clone().into()),
        ]
    }
}

fn random_token() -> io::Result<String> {
    let mut bytes: [u8; 16] = [0; 16];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Reads one line bounded by both `MAX_LINE` and an absolute wall-clock `deadline`
/// so slow-drip clients cannot reset the socket timeout indefinitely.
fn read_line_with_deadline(
    reader: &mut BufReader<TcpStream>,
    deadline: Instant,
) -> io::Result<String> {
    let mut bytes: Vec<u8> = Vec::new();
    loop {
        if bytes.len() >= MAX_LINE {
            break;
        }
        let remaining: Duration = deadline
            .checked_duration_since(Instant::now())
            .ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "askpass read timed out"))?;
        if remaining.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "askpass read timed out",
            ));
        }
        reader.get_ref().set_read_timeout(Some(remaining))?;
        let chunk: &[u8] = match reader.fill_buf() {
            Ok([]) => break,
            Ok(chunk) => chunk,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        let space: usize = MAX_LINE - bytes.len();
        let search: &[u8] = &chunk[..chunk.len().min(space)];
        if let Some(newline) = search.iter().position(|&b| b == b'\n') {
            bytes.extend_from_slice(&search[..=newline]);
            reader.consume(newline + 1);
            break;
        }
        let taken: usize = search.len();
        bytes.extend_from_slice(search);
        reader.consume(taken);
    }
    let line: String = String::from_utf8(bytes)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok(line.trim_end_matches(['\r', '\n']).to_owned())
}

fn serve(
    stream: TcpStream,
    expected_token: &str,
    shutdown: &AtomicBool,
    handler: &PromptHandler,
) -> io::Result<()> {
    let deadline: Instant = Instant::now() + REQUEST_TIMEOUT;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let mut reader: BufReader<TcpStream> = BufReader::new(stream.try_clone()?);
    let token: String = read_line_with_deadline(&mut reader, deadline)?;
    let prompt: String = read_line_with_deadline(&mut reader, deadline)?.replace(LINE_BREAK, "\n");
    let mut stream: TcpStream = stream;
    if token != expected_token || shutdown.load(Ordering::SeqCst) {
        return stream.write_all(b"CANCEL\n");
    }
    match handler(&prompt) {
        Some(answer) => {
            let answer: String = answer.replace(['\r', '\n'], "");
            stream.write_all(format!("OK\n{answer}\n").as_bytes())
        }
        None => stream.write_all(b"CANCEL\n"),
    }
}

/// Asks the broker at `address`; `Ok(None)` when the user declined.
pub fn ask(address: &str, token: &str, prompt: &str) -> io::Result<Option<String>> {
    let socket_addr: SocketAddr = address
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid askpass address"))?;
    let mut stream: TcpStream = TcpStream::connect_timeout(&socket_addr, REQUEST_TIMEOUT)?;
    stream.set_write_timeout(Some(REQUEST_TIMEOUT))?;
    let prompt: String = prompt
        .replace("\r\n", "\n")
        .replace(['\r', '\n'], &LINE_BREAK.to_string());
    stream.write_all(format!("{token}\n{prompt}\n").as_bytes())?;
    let deadline: Instant = Instant::now() + PROMPT_READ_TIMEOUT;
    let mut reader: BufReader<TcpStream> = BufReader::new(stream);
    if read_line_with_deadline(&mut reader, deadline)? != "OK" {
        return Ok(None);
    }
    Ok(Some(read_line_with_deadline(&mut reader, deadline)?))
}

/// Entry point for the helper mode of the executable. Returns `None` when
/// the process was not started as a prompt helper, otherwise its exit code.
pub fn run_helper(arguments: &[String]) -> Option<i32> {
    let address = std::env::var_os(ADDRESS_VARIABLE);
    let token = std::env::var_os(TOKEN_VARIABLE);
    if address.is_none() && token.is_none() {
        return None;
    }
    // Once either askpass variable is set, never fall through to spawning the full GUI.
    let (Some(address), Some(token)) = (
        address.and_then(|v| v.into_string().ok()),
        token.and_then(|v| v.into_string().ok()),
    ) else {
        return Some(1);
    };
    let Some(prompt) = arguments.get(1) else {
        return Some(1);
    };
    match ask(&address, &token, prompt) {
        Ok(Some(answer)) => {
            let mut out = io::stdout().lock();
            if writeln!(out, "{answer}").and_then(|()| out.flush()).is_ok() {
                Some(0)
            } else {
                Some(1)
            }
        }
        _ => Some(1),
    }
}

fn contains_word(haystack: &str, word: &str) -> bool {
    haystack
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|token: &str| token == word)
}

/// Whether the answer to `prompt` should be hidden while typing.
pub fn is_secret_prompt(prompt: &str) -> bool {
    let lower: String = prompt.to_ascii_lowercase();
    if lower.trim_start().starts_with("username for") {
        return false;
    }
    lower.contains("password")
        || lower.contains("passphrase")
        || lower.contains("api key")
        || lower.contains("api_key")
        || lower.contains("api-key")
        || ["pin", "token", "secret", "otp", "totp", "mfa", "code"]
            .iter()
            .any(|word| contains_word(&lower, word))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn broker(answer: Option<&'static str>) -> AskpassBroker {
        AskpassBroker::start(Arc::new(move |_prompt: &str| answer.map(str::to_owned)))
            .expect("broker starts")
    }

    #[test]
    fn answers_a_prompt_with_the_right_token() {
        let broker: AskpassBroker = broker(Some("hunter2"));
        let answer = ask(
            &broker.address.to_string(),
            &broker.token,
            "Password for 'x': ",
        );
        assert_eq!(answer.expect("asks"), Some("hunter2".to_owned()));
    }

    #[test]
    fn declining_gives_no_answer() {
        let broker: AskpassBroker = broker(None);
        let answer = ask(
            &broker.address.to_string(),
            &broker.token,
            "Username for 'x': ",
        );
        assert_eq!(answer.expect("asks"), None);
    }

    #[test]
    fn a_wrong_token_never_reaches_the_handler() {
        let broker: AskpassBroker = broker(Some("secret"));
        let answer = ask(&broker.address.to_string(), "not-the-token", "Password: ");
        assert_eq!(answer.expect("asks"), None);
    }

    #[test]
    fn a_question_of_several_lines_keeps_them() {
        let (sender, receiver) = mpsc::channel();
        let broker: AskpassBroker = AskpassBroker::start(Arc::new(move |prompt: &str| {
            sender.send(prompt.to_owned()).expect("received");
            None
        }))
        .expect("broker starts");
        let question: &str = "The authenticity of host 'x' can't be established.\r\nED25519 key.\n";
        ask(&broker.address.to_string(), &broker.token, question).expect("asks");
        assert_eq!(
            receiver.recv().expect("prompt"),
            "The authenticity of host 'x' can't be established.\nED25519 key.\n"
        );
    }

    #[test]
    fn newlines_in_answers_are_removed() {
        let broker: AskpassBroker = broker(Some("a\nb"));
        let answer = ask(&broker.address.to_string(), &broker.token, "Password: ");
        assert_eq!(answer.expect("asks"), Some("ab".to_owned()));
    }

    #[test]
    fn pending_prompts_deliver_one_answer() {
        let pending: PendingPrompts = PendingPrompts::default();
        let (id, receiver) = pending.register();
        assert!(pending.answer(&id, Some("typed".to_owned())));
        assert_eq!(receiver.recv().expect("answer"), Some("typed".to_owned()));
        assert!(!pending.answer(&id, None));
        assert!(!pending.answer("credential-unknown", None));
    }

    #[test]
    fn expired_prompt_notifies_listener_and_returns_none() {
        let pending = PendingPrompts::default();
        let (request_id, receiver) = pending.register();
        let mut expired_id: Option<String> = None;

        let answer =
            pending.wait_for_answer(&request_id, receiver, Duration::from_millis(20), |event| {
                expired_id = Some(event.request_id)
            });

        assert_eq!(answer, None);
        assert_eq!(expired_id.as_deref(), Some(request_id.as_str()));
        assert!(!pending.answer(&request_id, Some("late".to_owned())));
    }

    #[test]
    fn answered_prompt_does_not_fire_expiry() {
        let pending = PendingPrompts::default();
        let (request_id, receiver) = pending.register();
        assert!(pending.answer(&request_id, Some("secret".to_owned())));
        let mut expired = false;

        let answer = pending.wait_for_answer(&request_id, receiver, Duration::from_secs(1), |_| {
            expired = true;
        });

        assert_eq!(answer.as_deref(), Some("secret"));
        assert!(!expired);
    }

    #[test]
    fn classifies_secret_prompts() {
        assert!(is_secret_prompt("Password for 'https://github.com': "));
        assert!(is_secret_prompt(
            "Enter passphrase for key '/home/me/.ssh/id_ed25519': "
        ));
        assert!(is_secret_prompt("Enter PIN for authenticator: "));
        assert!(is_secret_prompt("PIN: "));
        assert!(is_secret_prompt("GitHub token: "));
        assert!(is_secret_prompt("Client secret: "));
        assert!(is_secret_prompt("API key: "));
        assert!(is_secret_prompt("Enter OTP: "));
        assert!(is_secret_prompt("TOTP code: "));
        assert!(is_secret_prompt("MFA verification: "));
        assert!(is_secret_prompt("Verification code: "));
        assert!(!is_secret_prompt("Username for 'https://github.com': "));
        assert!(!is_secret_prompt(
            "Username for 'https://shopping.example.com': "
        ));
        assert!(!is_secret_prompt("Username for 'https://pinboard.in': "));
        assert!(!is_secret_prompt(
            "Username for 'https://code.example.com': "
        ));
    }

    #[test]
    fn cancel_all_wakes_waiters_without_expiry() {
        let pending = PendingPrompts::default();
        let (request_id, receiver) = pending.register();
        pending.cancel_all();
        let mut expired = false;
        let answer = pending.wait_for_answer(&request_id, receiver, Duration::from_secs(5), |_| {
            expired = true;
        });
        assert_eq!(answer, None);
        assert!(!expired);
        let (after_id, after_rx) = pending.register();
        assert_eq!(
            pending.wait_for_answer(&after_id, after_rx, Duration::from_secs(5), |_| {
                expired = true;
            }),
            None
        );
        assert!(!expired);
    }

    #[test]
    fn environment_names_the_helper_and_broker() {
        let broker: AskpassBroker = broker(None);
        let environment = broker.environment(Path::new("helper"));
        let names: Vec<String> = environment
            .iter()
            .map(|(name, _)| name.to_string_lossy().into_owned())
            .collect();
        assert!(names.contains(&"GIT_ASKPASS".to_owned()));
        assert!(names.contains(&ADDRESS_VARIABLE.to_owned()));
    }
}
