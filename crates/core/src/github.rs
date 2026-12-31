//! GitHub sign-in (OAuth device flow) and the few REST calls RustGit needs.
//!
//! The device flow needs only the application's public client id: nothing
//! secret ships in the binary. The access token is kept in the operating
//! system's credential store, never in the database or in logs, and is handed
//! to Git only through the credential prompt broker.

use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const API: &str = "https://api.github.com";
const SCOPE: &str = "repo";
const SERVICE: &str = "RustGit";
const ACCOUNT: &str = "github-token";
/// Largest response body read from GitHub.
const MAX_BODY: u64 = 4 * 1024 * 1024;
const DOWNLOAD_HEADER_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_READ_TIMEOUT: Duration = Duration::from_secs(60);
const DOWNLOAD_TOTAL_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, thiserror::Error)]
pub enum GithubError {
    #[error("GitHub cannot be reached: {0}")]
    Network(String),
    #[error("RustGit does not understand GitHub's answer: {0}")]
    Protocol(String),
    #[error("The code is no longer valid. Start again to get a new one.")]
    Expired,
    #[error("The sign-in was refused on GitHub.")]
    Denied,
    #[error("The sign-in was cancelled.")]
    Cancelled,
    #[error("GitHub does not accept the saved token any more. Sign in again.")]
    Unauthorized,
    #[error("GitHub refused: {0}")]
    Rejected(String),
    #[error("You already have a repository called {0} on GitHub.")]
    NameTaken(String),
    #[error("The credential store of this computer failed: {0}")]
    Store(String),
}

/// What the person must do to finish signing in.
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DeviceCode {
    /// Secret handed to GitHub when polling; never sent to the webview.
    #[serde(skip_serializing)]
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

impl std::fmt::Debug for DeviceCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DeviceCode")
            .field("device_code", &"[REDACTED]")
            .field("user_code", &self.user_code)
            .field("verification_uri", &self.verification_uri)
            .field("expires_in", &self.expires_in)
            .field("interval", &self.interval)
            .finish()
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GithubAccount {
    pub login: String,
}

/// Read from GitHub's snake_case JSON, sent to the UI in camelCase.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all(serialize = "camelCase", deserialize = "snake_case"))]
pub struct GithubRepository {
    pub full_name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub private: bool,
    pub clone_url: String,
}

/// Minimal HTTP surface, so the flow can be tested without a network.
pub trait Http: Send + Sync {
    /// `POST` with a form body; returns the response body whatever the status.
    fn post_form(&self, url: &str, form: &[(&str, &str)]) -> Result<String, GithubError>;
    /// API request; an empty token sends no authorization header. Returns `(status, body)`.
    fn api(
        &self,
        method: &str,
        url: &str,
        token: &str,
        body: Option<&str>,
    ) -> Result<(u16, String), GithubError>;
    /// Streams a response body (such as a release installer) with download timeouts.
    fn download(&self, url: &str) -> Result<Box<dyn Read + Send>, GithubError>;
}

/// `ureq`-backed implementation.
pub struct UreqHttp {
    agent: ureq::Agent,
}

impl UreqHttp {
    fn download_with_timeouts(
        &self,
        url: &str,
        header_timeout: Duration,
        read_timeout: Duration,
        total_timeout: Duration,
    ) -> Result<Box<dyn Read + Send>, GithubError> {
        let response = self
            .agent
            .get(url)
            .config()
            .http_status_as_error(true)
            .timeout_connect(Some(header_timeout))
            .timeout_recv_response(Some(header_timeout))
            .timeout_per_read(Some(read_timeout))
            .timeout_global(Some(total_timeout))
            .build()
            .call()
            .map_err(|error| GithubError::Network(error.to_string()))?;
        Ok(Box::new(response.into_body().into_reader()))
    }
}

impl Default for UreqHttp {
    fn default() -> Self {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            .user_agent("RustGit")
            .build()
            .into();
        Self { agent }
    }
}

fn read_body(mut response: ureq::http::Response<ureq::Body>) -> Result<(u16, String), GithubError> {
    let status: u16 = response.status().as_u16();
    let mut text: String = String::new();
    response
        .body_mut()
        .as_reader()
        .take(MAX_BODY)
        .read_to_string(&mut text)
        .map_err(|error| GithubError::Network(error.to_string()))?;
    Ok((status, text))
}

impl Http for UreqHttp {
    fn post_form(&self, url: &str, form: &[(&str, &str)]) -> Result<String, GithubError> {
        let response = self
            .agent
            .post(url)
            .header("Accept", "application/json")
            .send_form(form.iter().copied())
            .map_err(|error| GithubError::Network(error.to_string()))?;
        read_body(response).map(|(_, body)| body)
    }

    fn api(
        &self,
        method: &str,
        url: &str,
        token: &str,
        body: Option<&str>,
    ) -> Result<(u16, String), GithubError> {
        let token: &str = token.trim();
        let auth: Option<String> = (!token.is_empty()).then(|| format!("Bearer {token}"));
        let upper: String = method.to_ascii_uppercase();
        let response = match upper.as_str() {
            "GET" | "HEAD" | "DELETE" => {
                let mut request = match upper.as_str() {
                    "GET" => self.agent.get(url),
                    "HEAD" => self.agent.head(url),
                    _ => self.agent.delete(url),
                }
                .header("Accept", "application/vnd.github+json");
                if let Some(auth) = &auth {
                    request = request.header("Authorization", auth.as_str());
                }
                request.call()
            }
            "POST" | "PUT" | "PATCH" => {
                let mut request = match upper.as_str() {
                    "POST" => self.agent.post(url),
                    "PUT" => self.agent.put(url),
                    _ => self.agent.patch(url),
                }
                .header("Accept", "application/vnd.github+json");
                if let Some(auth) = &auth {
                    request = request.header("Authorization", auth.as_str());
                }
                if let Some(body) = body {
                    request
                        .header("Content-Type", "application/json")
                        .send(body)
                } else {
                    request.send_empty()
                }
            }
            other => {
                return Err(GithubError::Protocol(format!(
                    "unsupported HTTP method: {other}"
                )));
            }
        }
        .map_err(|error| GithubError::Network(error.to_string()))?;
        read_body(response)
    }

    fn download(&self, url: &str) -> Result<Box<dyn Read + Send>, GithubError> {
        self.download_with_timeouts(
            url,
            DOWNLOAD_HEADER_TIMEOUT,
            DOWNLOAD_READ_TIMEOUT,
            DOWNLOAD_TOTAL_TIMEOUT,
        )
    }
}

#[derive(Deserialize)]
struct TokenReply {
    access_token: Option<String>,
    error: Option<String>,
    interval: Option<u64>,
}

/// Step 1: asks GitHub for a user code to show the person.
pub fn start_device_flow(http: &dyn Http, client_id: &str) -> Result<DeviceCode, GithubError> {
    let body: String = http.post_form(
        DEVICE_CODE_URL,
        &[("client_id", client_id), ("scope", SCOPE)],
    )?;
    serde_json::from_str(&body)
        .map_err(|_| GithubError::Protocol("no device code in the reply".to_owned()))
}

/// Step 2: polls until the person approves, denies, or the code expires.
/// `sleep` is a parameter so tests do not wait.
pub fn wait_for_token(
    http: &dyn Http,
    client_id: &str,
    code: &DeviceCode,
    cancelled: &AtomicBool,
    sleep: &dyn Fn(Duration),
) -> Result<String, GithubError> {
    let deadline: Option<Instant> =
        Instant::now().checked_add(Duration::from_secs(code.expires_in));
    let mut interval: u64 = code.interval.max(1);
    let mut waited: u64 = 0;
    loop {
        if cancelled.load(Ordering::SeqCst) {
            return Err(GithubError::Cancelled);
        }
        let sleep_for: Duration = match deadline {
            Some(deadline) => {
                let remaining: Duration = deadline
                    .checked_duration_since(Instant::now())
                    .ok_or(GithubError::Expired)?;
                if remaining.is_zero() {
                    return Err(GithubError::Expired);
                }
                Duration::from_secs(interval).min(remaining)
            }
            None => Duration::from_secs(interval),
        };
        sleep(sleep_for);
        waited = waited.saturating_add(interval);
        if cancelled.load(Ordering::SeqCst) {
            return Err(GithubError::Cancelled);
        }
        let body: String = http.post_form(
            TOKEN_URL,
            &[
                ("client_id", client_id),
                ("device_code", &code.device_code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ],
        )?;
        let reply: TokenReply = serde_json::from_str(&body)
            .map_err(|_| GithubError::Protocol("unreadable token reply".to_owned()))?;
        if let Some(token) = reply.access_token {
            return Ok(token);
        }
        match reply.error.as_deref() {
            Some("authorization_pending") => {}
            Some("slow_down") => {
                interval = reply
                    .interval
                    .unwrap_or_else(|| interval.saturating_add(5))
                    .max(1);
            }
            Some("expired_token") => return Err(GithubError::Expired),
            Some("access_denied") => return Err(GithubError::Denied),
            Some(other) => return Err(GithubError::Rejected(other.to_owned())),
            None => return Err(GithubError::Protocol("empty token reply".to_owned())),
        }
        // Track both elapsed sleep intervals (for instant test sleeps) and wall-clock time.
        if waited > code.expires_in || deadline.is_some_and(|d| Instant::now() >= d) {
            return Err(GithubError::Expired);
        }
    }
}

fn authorised(
    http: &dyn Http,
    method: &str,
    url: &str,
    token: &str,
    body: Option<&str>,
) -> Result<String, GithubError> {
    let (status, text): (u16, String) = http.api(method, url, token, body)?;
    match status {
        200 | 201 => Ok(text),
        401 => Err(GithubError::Unauthorized),
        _ => Err(GithubError::Rejected(
            refusal(&text).unwrap_or_else(|| format!("status {status}")),
        )),
    }
}

/// GitHub's own words: the message, and what is wrong with each field.
fn refusal(body: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    let mut parts: Vec<&str> = vec![value["message"].as_str()?];
    if let Some(errors) = value["errors"].as_array() {
        parts.extend(errors.iter().filter_map(|error| error["message"].as_str()));
    }
    Some(parts.join(" "))
}

pub fn current_account(http: &dyn Http, token: &str) -> Result<GithubAccount, GithubError> {
    let text: String = authorised(http, "GET", &format!("{API}/user"), token, None)?;
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| GithubError::Protocol("unreadable user reply".to_owned()))?;
    let login: &str = value["login"]
        .as_str()
        .ok_or_else(|| GithubError::Protocol("no login in the user reply".to_owned()))?;
    Ok(GithubAccount {
        login: login.to_owned(),
    })
}

/// One page (up to 100) of repositories the account can access, most recently pushed first.
pub fn list_repositories(
    http: &dyn Http,
    token: &str,
    page: u32,
) -> Result<Vec<GithubRepository>, GithubError> {
    let url: String = format!(
        "{API}/user/repos?per_page=100&page={}&sort=pushed&affiliation=owner,collaborator,organization_member",
        page.max(1)
    );
    let text: String = authorised(http, "GET", &url, token, None)?;
    serde_json::from_str(&text)
        .map_err(|_| GithubError::Protocol("unreadable repository list".to_owned()))
}

/// Creates a repository under the signed-in account.
pub fn create_repository(
    http: &dyn Http,
    token: &str,
    name: &str,
    description: Option<&str>,
    private: bool,
) -> Result<GithubRepository, GithubError> {
    let mut body_map = serde_json::json!({ "name": name, "private": private });
    if let Some(desc) = description.filter(|d| !d.trim().is_empty()) {
        body_map["description"] = serde_json::Value::String(desc.trim().to_owned());
    }
    let body: String = body_map.to_string();
    let text: String = authorised(
        http,
        "POST",
        &format!("{API}/user/repos"),
        token,
        Some(&body),
    )
    .map_err(|error| match error {
        GithubError::Rejected(message) if message.contains("name already exists") => {
            GithubError::NameTaken(name.to_owned())
        }
        other => other,
    })?;
    serde_json::from_str(&text)
        .map_err(|_| GithubError::Protocol("unreadable repository reply".to_owned()))
}

/// `owner/name` of a remote on github.com, whichever way its address is written.
pub fn repository_of(url: &str) -> Option<String> {
    let url: &str = url.trim();
    let (authority, path): (&str, &str) = match url.split_once("://") {
        Some((_, rest)) => rest.split_once('/')?,
        None => url.split_once(':')?,
    };
    let host_and_port: &str = authority.rsplit('@').next()?;
    let host: &str = match host_and_port.split_once(':') {
        None => host_and_port,
        Some((host, port)) if !port.is_empty() && port.parse::<u16>().is_ok() => host,
        Some(_) => return None,
    };
    if !host.eq_ignore_ascii_case("github.com") {
        return None;
    }
    let path: &str = path.trim_matches('/');
    let (owner, name) = path.strip_suffix(".git").unwrap_or(path).split_once('/')?;
    let plain = |part: &str| {
        !part.is_empty()
            && !part.starts_with('.')
            && !part.ends_with('.')
            && !part.contains("..")
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    };
    (plain(owner) && plain(name)).then(|| format!("{owner}/{name}"))
}

/// The account GitHub knows the author of a commit by. `None` when the address
/// belongs to no account, or when GitHub does not have or show the commit.
pub fn commit_author(
    http: &dyn Http,
    token: &str,
    repository: &str,
    oid: &str,
) -> Result<Option<String>, GithubError> {
    if oid.is_empty() || !oid.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(GithubError::Rejected("not the id of a commit".to_owned()));
    }
    let url: String = format!("{API}/repos/{repository}/commits/{oid}");
    let (status, text): (u16, String) = http.api("GET", &url, token, None)?;
    match status {
        200 => {}
        404 | 409 | 422 => return Ok(None),
        401 => return Err(GithubError::Unauthorized),
        _ => {
            return Err(GithubError::Rejected(
                refusal(&text).unwrap_or_else(|| format!("status {status}")),
            ));
        }
    }
    let value: serde_json::Value = serde_json::from_str(&text)
        .map_err(|_| GithubError::Protocol("unreadable commit reply".to_owned()))?;
    Ok(value["author"]["login"].as_str().map(str::to_owned))
}

/// Where the access token lives between runs.
pub trait TokenStore: Send + Sync {
    fn load(&self) -> Result<Option<String>, GithubError>;
    fn save(&self, token: &str) -> Result<(), GithubError>;
    fn clear(&self) -> Result<(), GithubError>;
}

/// The operating system's credential store (Windows Credential Manager, macOS Keychain).
#[derive(Debug, Default)]
pub struct KeychainStore;

impl KeychainStore {
    fn entry() -> Result<keyring::Entry, GithubError> {
        keyring::Entry::new(SERVICE, ACCOUNT).map_err(|error| GithubError::Store(error.to_string()))
    }
}

const DISCONNECTED_SENTINEL: &str = "__DISCONNECTED__";

/// A program that is asked for a saved login while nobody is waiting for it.
/// It shows no window and asks no questions: what is not there is not there.
fn quiet(program: &str) -> std::process::Command {
    let mut command: std::process::Command = std::process::Command::new(program);
    command
        .stdin(std::process::Stdio::null())
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_TERMINAL_PROMPT", "0")
        // Empty rather than absent: Git would look for another program then.
        .env("GIT_ASKPASS", "")
        .env("GH_PROMPT_DISABLED", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::CREATE_NO_WINDOW);
    }
    command
}

/// Probes the local operating system and tool configuration for an existing GitHub token.
///
/// Sources checked in order:
/// 1. GITHUB_TOKEN or GH_TOKEN environment variables
/// 2. GitHub CLI (`gh auth token`)
/// 3. GitHub CLI configuration file (`hosts.yml`)
/// 4. GitHub Desktop credential store entry
/// 5. Git Credential Manager entry
/// 6. Git credential helper (`git credential fill`)
pub fn probe_local_github_token() -> Option<String> {
    // 1. Environment variables (fall through when the first is unset or invalid)
    for name in ["GITHUB_TOKEN", "GH_TOKEN"] {
        if let Ok(token) = std::env::var(name) {
            let trimmed: &str = token.trim();
            if is_valid_token_shape(trimmed) {
                return Some(trimmed.to_owned());
            }
        }
    }

    // 2. GitHub CLI (gh auth token)
    if let Ok(output) = quiet("gh")
        .args(["auth", "token", "--hostname", "github.com"])
        .output()
        && output.status.success()
    {
        let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        if is_valid_token_shape(&token) {
            return Some(token);
        }
    }

    // 3. GitHub CLI configuration file
    if let Some(token) = read_gh_hosts_file()
        && is_valid_token_shape(&token)
    {
        return Some(token);
    }

    // 4. GitHub Desktop credential store entry
    if let Ok(entry) = keyring::Entry::new("GitHub - https://api.github.com", "")
        && let Ok(token) = entry.get_password()
        && is_valid_token_shape(&token)
    {
        return Some(token);
    }

    // 5. Git Credential Manager entry
    if let Ok(entry) = keyring::Entry::new("git:https://github.com", "")
        && let Ok(token) = entry.get_password()
        && is_valid_token_shape(&token)
    {
        return Some(token);
    }

    // 6. Git credential helper query
    if let Some(token) = query_git_credential_helper()
        && is_valid_token_shape(&token)
    {
        return Some(token);
    }

    None
}

/// Checks whether a string resembles a valid GitHub personal or OAuth access token.
pub fn is_valid_token_shape(token: &str) -> bool {
    let t = token.trim();
    if t.len() < 16 {
        return false;
    }
    t.starts_with("ghp_")
        || t.starts_with("gho_")
        || t.starts_with("github_pat_")
        || t.starts_with("ghu_")
        || t.starts_with("ghs_")
        || (t.len() == 40 && t.chars().all(|c| c.is_ascii_hexdigit()))
}

fn read_gh_hosts_file() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(appdata) = std::env::var("APPDATA") {
        candidates.push(PathBuf::from(appdata).join("GitHub CLI").join("hosts.yml"));
    }
    if let Ok(userprofile) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let p = PathBuf::from(userprofile);
        candidates.push(p.join(".config").join("gh").join("hosts.yml"));
    }
    for path in candidates {
        if let Ok(content) = std::fs::read_to_string(&path)
            && let Some(token) = parse_oauth_token_from_hosts(&content)
        {
            return Some(token);
        }
    }
    None
}

fn strip_yaml_value(raw: &str) -> &str {
    let trimmed: &str = raw.trim();
    if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split_once('"').map_or(rest, |(value, _)| value)
    } else if let Some(rest) = trimmed.strip_prefix('\'') {
        rest.split_once('\'').map_or(rest, |(value, _)| value)
    } else {
        trimmed.split('#').next().unwrap_or("").trim()
    }
}

fn strip_yaml_comment(line: &str) -> &str {
    line.split('#').next().unwrap_or("").trim_end()
}

fn parse_oauth_token_from_hosts(content: &str) -> Option<String> {
    let mut in_github: bool = false;
    for line in content.lines() {
        let trimmed: &str = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if !line.starts_with(' ') && !line.starts_with('\t') {
            let header: &str = strip_yaml_comment(line);
            let key: &str = header.strip_suffix(':').map(str::trim).unwrap_or("");
            let unquoted: &str = key
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .or_else(|| key.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
                .unwrap_or(key);
            in_github = header.ends_with(':') && unquoted.eq_ignore_ascii_case("github.com");
            continue;
        }
        if in_github && let Some(rest) = trimmed.strip_prefix("oauth_token:") {
            let tok: &str = strip_yaml_value(rest);
            if !tok.is_empty() {
                return Some(tok.to_owned());
            }
        }
    }
    None
}

fn query_git_credential_helper() -> Option<String> {
    use std::io::Write;
    let mut child = quiet("git")
        .args(["credential", "fill"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
        .ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"protocol=https\nhost=github.com\n\n");
    }
    let output = child.wait_with_output().ok()?;
    if output.status.success() {
        let text = String::from_utf8_lossy(&output.stdout);
        for line in text.lines() {
            if let Some(rest) = line.strip_prefix("password=") {
                let tok = rest.trim();
                if !tok.is_empty() {
                    return Some(tok.to_owned());
                }
            }
        }
    }
    None
}

impl TokenStore for KeychainStore {
    fn load(&self) -> Result<Option<String>, GithubError> {
        match Self::entry()?.get_password() {
            Ok(token) => {
                if token == DISCONNECTED_SENTINEL {
                    Ok(None)
                } else {
                    Ok(Some(token))
                }
            }
            Err(keyring::Error::NoEntry) => {
                if let Some(detected) = probe_local_github_token() {
                    let _ = self.save(&detected);
                    return Ok(Some(detected));
                }
                Ok(None)
            }
            Err(error) => Err(GithubError::Store(error.to_string())),
        }
    }

    fn save(&self, token: &str) -> Result<(), GithubError> {
        Self::entry()?
            .set_password(token)
            .map_err(|error| GithubError::Store(error.to_string()))
    }

    fn clear(&self) -> Result<(), GithubError> {
        Self::entry()?
            .set_password(DISCONNECTED_SENTINEL)
            .map_err(|error| GithubError::Store(error.to_string()))
    }
}

/// The answer to a Git prompt for github.com, when the stored token can give
/// it: any username works with a token, and the token is the password.
pub fn answer_for_prompt(prompt: &str, token: &str) -> Option<String> {
    let lower: String = prompt.to_ascii_lowercase();
    if !host_is_github_lower(&lower) {
        return None;
    }
    if lower.starts_with("username for") {
        Some("x-access-token".to_owned())
    } else if lower.starts_with("password for") {
        Some(token.to_owned())
    } else {
        None
    }
}

/// True only for HTTPS prompts targeting `github.com` (optional `:443`),
/// rejecting look-alikes such as `evilgithub.com` or unexpected ports.
pub fn host_is_github(prompt: &str) -> bool {
    host_is_github_lower(&prompt.to_ascii_lowercase())
}

fn host_is_github_lower(lower_prompt: &str) -> bool {
    let Some(start) = lower_prompt.find("https://") else {
        return false;
    };
    let rest: &str = &lower_prompt[start + "https://".len()..];
    let authority: &str = rest
        .split(|c: char| matches!(c, '/' | '\'' | '"' | '?' | '#') || c.is_whitespace())
        .next()
        .unwrap_or("");
    let host_and_port: &str = authority.rsplit('@').next().unwrap_or("");
    match host_and_port.split_once(':') {
        None => host_and_port == "github.com",
        Some((host, port)) => host == "github.com" && port == "443",
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::VecDeque;

    use super::*;

    #[test]
    fn the_search_for_a_saved_login_opens_no_window_and_asks_nobody() {
        let command: std::process::Command = quiet("git");
        for (name, expected) in [
            ("GCM_INTERACTIVE", "never"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_ASKPASS", ""),
        ] {
            let value = command
                .get_envs()
                .find(|(key, _)| *key == name)
                .and_then(|(_, value)| value);
            assert_eq!(value, Some(std::ffi::OsStr::new(expected)), "{name}");
        }
    }

    #[test]
    fn api_sends_authorization_only_when_a_token_is_present() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        for token in ["", "  ", "test-token", "  test-token  "] {
            let listener = TcpListener::bind("127.0.0.1:0").expect("bind listener");
            let address = listener.local_addr().expect("listener address");
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().expect("accept request");
                let mut request = [0; 4096];
                let size = stream.read(&mut request).expect("read request");
                stream
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
                    )
                    .expect("write response");
                String::from_utf8(request[..size].to_vec()).expect("UTF-8 request")
            });
            UreqHttp::default()
                .api("GET", &format!("http://{address}/"), token, None)
                .expect("request");
            let request = server.join().expect("server").to_ascii_lowercase();
            assert_eq!(
                request.contains("authorization: bearer test-token"),
                !token.trim().is_empty()
            );
            if token.trim().is_empty() {
                assert!(!request.contains("authorization:"));
            }
        }
    }

    struct Scripted {
        replies: std::sync::Mutex<VecDeque<String>>,
        api_reply: (u16, String),
    }

    impl Scripted {
        fn new(replies: &[&str], api_reply: (u16, &str)) -> Self {
            Self {
                replies: std::sync::Mutex::new(replies.iter().map(|r| (*r).to_owned()).collect()),
                api_reply: (api_reply.0, api_reply.1.to_owned()),
            }
        }
    }

    impl Http for Scripted {
        fn post_form(&self, _url: &str, _form: &[(&str, &str)]) -> Result<String, GithubError> {
            self.replies
                .lock()
                .expect("lock")
                .pop_front()
                .ok_or_else(|| GithubError::Network("no more replies".to_owned()))
        }

        fn api(
            &self,
            _m: &str,
            _u: &str,
            _t: &str,
            _b: Option<&str>,
        ) -> Result<(u16, String), GithubError> {
            Ok(self.api_reply.clone())
        }

        fn download(&self, _url: &str) -> Result<Box<dyn Read + Send>, GithubError> {
            Ok(Box::new(std::io::empty()))
        }
    }

    fn code() -> DeviceCode {
        DeviceCode {
            device_code: "dc".to_owned(),
            user_code: "ABCD-1234".to_owned(),
            verification_uri: "https://github.com/login/device".to_owned(),
            expires_in: 900,
            interval: 5,
        }
    }

    #[test]
    fn polls_until_the_person_approves() {
        let http = Scripted::new(
            &[
                r#"{"error":"authorization_pending"}"#,
                r#"{"error":"slow_down","interval":10}"#,
                r#"{"access_token":"tok"}"#,
            ],
            (200, ""),
        );
        let slept: RefCell<Vec<u64>> = RefCell::new(Vec::new());
        let sleep = |duration: Duration| slept.borrow_mut().push(duration.as_secs());
        let token = wait_for_token(&http, "id", &code(), &AtomicBool::new(false), &sleep);
        assert_eq!(token.expect("token"), "tok");
        assert_eq!(*slept.borrow(), vec![5, 5, 10]);
    }

    #[test]
    fn reports_denial_expiry_and_cancel() {
        let sleep = |_: Duration| {};
        let denied = Scripted::new(&[r#"{"error":"access_denied"}"#], (200, ""));
        assert!(matches!(
            wait_for_token(&denied, "id", &code(), &AtomicBool::new(false), &sleep),
            Err(GithubError::Denied)
        ));
        let expired = Scripted::new(&[r#"{"error":"expired_token"}"#], (200, ""));
        assert!(matches!(
            wait_for_token(&expired, "id", &code(), &AtomicBool::new(false), &sleep),
            Err(GithubError::Expired)
        ));
        let idle = Scripted::new(&[], (200, ""));
        assert!(matches!(
            wait_for_token(&idle, "id", &code(), &AtomicBool::new(true), &sleep),
            Err(GithubError::Cancelled)
        ));
    }

    #[test]
    fn parses_the_device_code() {
        let http = Scripted::new(
            &[
                r#"{"device_code":"dc","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#,
            ],
            (200, ""),
        );
        assert_eq!(start_device_flow(&http, "id").expect("code"), code());
    }

    #[test]
    fn maps_api_failures() {
        let unauthorised = Scripted::new(&[], (401, "{}"));
        assert!(matches!(
            current_account(&unauthorised, "t"),
            Err(GithubError::Unauthorized)
        ));
        let taken = Scripted::new(
            &[],
            (
                422,
                r#"{"message":"Repository creation failed.","errors":[{"resource":"Repository","code":"custom","field":"name","message":"name already exists on this account"}]}"#,
            ),
        );
        assert!(matches!(
            create_repository(&taken, "t", "x", None, true),
            Err(GithubError::NameTaken(name)) if name == "x"
        ));
        let refused = Scripted::new(
            &[],
            (
                422,
                r#"{"message":"Validation Failed","errors":[{"message":"description is too long"}]}"#,
            ),
        );
        let error = create_repository(&refused, "t", "x", None, true).expect_err("refused");
        assert_eq!(
            error.to_string(),
            "GitHub refused: Validation Failed description is too long"
        );
        let account = Scripted::new(&[], (200, r#"{"login":"octo"}"#));
        assert_eq!(current_account(&account, "t").expect("user").login, "octo");
    }

    #[test]
    fn lists_repositories() {
        let http = Scripted::new(
            &[],
            (
                200,
                r#"[{"full_name":"o/r","description":null,"private":true,"clone_url":"https://github.com/o/r.git","extra":1}]"#,
            ),
        );
        let repositories = list_repositories(&http, "t", 1).expect("list");
        assert_eq!(repositories.len(), 1);
        assert_eq!(repositories[0].full_name, "o/r");
    }

    #[test]
    fn finds_the_repository_in_the_address_of_a_remote() {
        for url in [
            "https://github.com/octo/app.git",
            "https://user@github.com/octo/app/",
            "git@github.com:octo/app.git",
            "ssh://git@github.com:22/octo/app",
        ] {
            assert_eq!(repository_of(url).as_deref(), Some("octo/app"), "{url}");
        }
        for url in [
            "https://gitlab.com/octo/app.git",
            "https://github.com.evil.io/octo/app",
            "https://github.com:evil/octo/app",
            "https://github.com:/octo/app",
            "https://github.com/octo",
            "https://github.com/octo/app..bad",
            "https://github.com/octo/app.",
            "https://github.com/octo/app/../../user",
            "https://github.com/octo/app?x=1",
            "D:/projects/app",
        ] {
            assert_eq!(repository_of(url), None, "{url}");
        }
    }

    #[test]
    fn names_the_account_of_an_author() {
        let author = |status: u16, body: &str| {
            commit_author(
                &Scripted::new(&[], (status, body)),
                "",
                "octo/app",
                "abc123",
            )
        };
        assert_eq!(
            author(200, r#"{"author":{"login":"octo"}}"#).expect("author"),
            Some("octo".to_owned())
        );
        // An address that belongs to no account, and a commit that was not pushed.
        assert_eq!(author(200, r#"{"author":null}"#).expect("none"), None);
        assert_eq!(author(422, "{}").expect("unknown"), None);
        assert!(matches!(
            author(403, r#"{"message":"rate limit"}"#),
            Err(GithubError::Rejected(message)) if message == "rate limit"
        ));
        let http = Scripted::new(&[], (200, "{}"));
        assert!(commit_author(&http, "", "octo/app", "../x").is_err());
    }

    #[test]
    fn answers_only_github_https_prompts() {
        assert_eq!(
            answer_for_prompt("Username for 'https://github.com': ", "tok").as_deref(),
            Some("x-access-token")
        );
        assert_eq!(
            answer_for_prompt("Password for 'https://x-access-token@github.com': ", "tok")
                .as_deref(),
            Some("tok")
        );
        assert_eq!(
            answer_for_prompt("Password for 'https://evilgithub.com': ", "tok"),
            None
        );
        assert_eq!(
            answer_for_prompt("Password for 'https://github.com.evil.io': ", "tok"),
            None
        );
        assert_eq!(
            answer_for_prompt("Enter passphrase for key 'k': ", "tok"),
            None
        );
    }

    #[test]
    fn validates_token_shapes() {
        assert!(is_valid_token_shape("ghp_1234567890abcdef"));
        assert!(is_valid_token_shape("gho_1234567890abcdef"));
        assert!(is_valid_token_shape("github_pat_1234567890abcdef"));
        assert!(is_valid_token_shape(
            "0123456789abcdef0123456789abcdef01234567"
        ));
        assert!(!is_valid_token_shape("short"));
        assert!(!is_valid_token_shape("not_a_valid_token_hex_1234567890"));
    }

    #[test]
    fn parses_token_from_hosts_yaml() {
        let sample = "github.com:\n    user: testuser\n    oauth_token: gho_testtoken12345678\n";
        assert_eq!(
            parse_oauth_token_from_hosts(sample).as_deref(),
            Some("gho_testtoken12345678")
        );
        let quoted = "github.com: # work\n    oauth_token: \"gho_quotedtoken12345\" # inline\n";
        assert_eq!(
            parse_oauth_token_from_hosts(quoted).as_deref(),
            Some("gho_quotedtoken12345")
        );
        let other_host = "github.com:   \n    user: testuser\nghe.example.com:   # corp\n    oauth_token: gho_wronghost1234567\n";
        assert_eq!(parse_oauth_token_from_hosts(other_host), None);
        let sample_empty = "github.com:\n    user: testuser\n";
        assert_eq!(parse_oauth_token_from_hosts(sample_empty), None);
    }

    #[test]
    fn redacts_device_code_in_debug_output() {
        let debug = format!("{:?}", code());
        assert!(debug.contains("[REDACTED]"));
        assert!(!debug.contains("\"dc\""));
    }

    #[test]
    fn download_times_out_when_server_stalls() {
        use std::io::Write;
        use std::net::TcpListener;
        use std::sync::mpsc;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let server = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhello");
                let _ = done_rx.recv_timeout(Duration::from_secs(5));
            }
        });

        let http = UreqHttp::default();
        let url = format!("http://{addr}/installer.exe");
        let mut reader = http
            .download_with_timeouts(
                &url,
                Duration::from_millis(500),
                Duration::from_millis(150),
                Duration::from_secs(2),
            )
            .expect("headers arrive");
        let mut buf = Vec::new();
        let err = reader
            .read_to_end(&mut buf)
            .expect_err("stalled body times out");
        let _ = done_tx.send(());
        let _ = server.join();
        assert!(!buf.is_empty());
        let _ = err;
    }
}
