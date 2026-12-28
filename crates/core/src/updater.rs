//! Application auto-updater checking GitHub Releases.

use crate::github::Http;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};

pub const DEFAULT_REPOSITORY: &str = "shrenixcodes/RustGit";

#[derive(Debug, thiserror::Error)]
pub enum UpdaterError {
    #[error("GitHub cannot be reached: {0}")]
    Network(String),
    #[error("RustGit does not understand GitHub's answer: {0}")]
    Protocol(String),
    #[error("The update could not be downloaded: {0}")]
    Download(String),
    #[error("The installer did not start: {0}")]
    Launch(String),
    #[error("The update was not installed: {0}")]
    Untrusted(String),
}

/// Recognized release asset extensions; platform-specific checks run before download.
const INSTALLER_EXTENSIONS: [&str; 5] = [".exe", ".msi", ".dmg", ".AppImage", ".deb"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub asset_name: Option<String>,
    pub download_url: Option<String>,
    /// `sha256:<hex>` as published by GitHub for the asset, when available.
    pub asset_digest: Option<String>,
    /// The release page, for when there is no installer for this platform.
    pub release_url: Option<String>,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    #[serde(default)]
    html_url: Option<String>,
    body: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubReleaseAsset>,
}

#[derive(Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

pub fn is_newer_version(latest: &str, current: &str) -> bool {
    let parse = |v: &str| -> Option<(u64, u64, u64)> {
        let s = v.trim().strip_prefix('v').unwrap_or(v.trim());
        let mut parts = s.split('.');
        let major: u64 = parts.next()?.parse().ok()?;
        let minor: u64 = parts.next()?.parse().ok()?;
        let patch_part = parts.next().unwrap_or("0");
        let patch: u64 = patch_part.split('-').next()?.parse().ok()?;
        Some((major, minor, patch))
    };
    match (parse(latest), parse(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

pub fn check_for_update(
    http: &dyn Http,
    repository: &str,
    current_version: &str,
) -> Result<UpdateCheckResult, UpdaterError> {
    let url = format!("https://api.github.com/repos/{repository}/releases/latest");
    let (status, text) = http
        .api("GET", &url, "", None)
        .map_err(|e| UpdaterError::Network(e.to_string()))?;

    if status == 404 {
        return Ok(UpdateCheckResult {
            has_update: false,
            current_version: current_version.to_owned(),
            latest_version: current_version.to_owned(),
            release_notes: None,
            published_at: None,
            asset_name: None,
            download_url: None,
            asset_digest: None,
            release_url: None,
        });
    }

    if status != 200 {
        return Err(UpdaterError::Protocol(format!("status {status}")));
    }

    let release: GitHubRelease = serde_json::from_str(&text)
        .map_err(|e| UpdaterError::Protocol(format!("unreadable release json: {e}")))?;

    let has_update = is_newer_version(&release.tag_name, current_version);
    let chosen_asset = pick_asset_for_platform(&release.assets)
        .filter(|asset| asset.digest.as_deref().is_some_and(is_supported_digest));

    Ok(UpdateCheckResult {
        has_update,
        current_version: current_version.to_owned(),
        latest_version: release.tag_name,
        release_notes: release.body,
        published_at: release.published_at,
        asset_name: chosen_asset.as_ref().map(|a| a.name.clone()),
        download_url: chosen_asset
            .as_ref()
            .map(|a| a.browser_download_url.clone()),
        asset_digest: chosen_asset.and_then(|a| a.digest.clone()),
        release_url: release.html_url,
    })
}

fn pick_asset_for_platform(assets: &[GitHubReleaseAsset]) -> Option<&GitHubReleaseAsset> {
    pick_asset_for_target(assets, std::env::consts::OS, std::env::consts::ARCH)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArchTag {
    X64,
    Arm64,
    X86,
    Universal,
    Unspecified,
}

fn detect_arch_tag(name: &str) -> ArchTag {
    let stem = name.rsplit_once('.').map_or(name, |(prefix, _)| prefix);
    let lower = stem.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|token: &&str| !token.is_empty())
        .collect();
    if tokens.windows(2).any(|pair| pair == ["x86", "64"])
        || tokens
            .iter()
            .any(|token| matches!(*token, "x64" | "amd64" | "x8664"))
    {
        ArchTag::X64
    } else if tokens
        .iter()
        .any(|token| matches!(*token, "arm64" | "aarch64"))
    {
        ArchTag::Arm64
    } else if tokens
        .iter()
        .any(|token| matches!(*token, "x86" | "i686" | "win32"))
    {
        ArchTag::X86
    } else if tokens.contains(&"universal") {
        ArchTag::Universal
    } else {
        ArchTag::Unspecified
    }
}

fn extension_rank(name: &str, os: &str) -> Option<u8> {
    match os {
        "windows" if name.ends_with(".exe") => Some(0),
        "windows" if name.ends_with(".msi") => Some(1),
        "macos" if name.ends_with(".dmg") => Some(0),
        _ => None,
    }
}

fn arch_rank(tag: ArchTag, target_arch: &str) -> Option<u8> {
    match (target_arch, tag) {
        ("x86_64", ArchTag::X64) | ("aarch64", ArchTag::Arm64) | ("x86", ArchTag::X86) => Some(0),
        (_, ArchTag::Universal) => Some(1),
        (_, ArchTag::Unspecified) => Some(2),
        _ => None,
    }
}

fn pick_asset_for_target<'a>(
    assets: &'a [GitHubReleaseAsset],
    os: &str,
    arch: &str,
) -> Option<&'a GitHubReleaseAsset> {
    assets
        .iter()
        .filter_map(|asset| {
            let ext_rank = extension_rank(&asset.name, os)?;
            let arch_rank = arch_rank(detect_arch_tag(&asset.name), arch)?;
            Some(((arch_rank, ext_rank), asset))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, asset)| asset)
}

/// Checks that an installer comes from this project's GitHub releases and
/// has a plain installer file name, before anything is downloaded.
pub fn validate_update_source(
    repository: &str,
    download_url: &str,
    file_name: &str,
) -> Result<(), UpdaterError> {
    let plain: bool = !file_name.is_empty()
        && !file_name.starts_with('.')
        && Path::new(file_name)
            .file_name()
            .and_then(|name| name.to_str())
            == Some(file_name)
        && !file_name.contains(['/', '\\', ':']);
    if !plain
        || !INSTALLER_EXTENSIONS
            .iter()
            .any(|ext| file_name.ends_with(ext))
    {
        return Err(UpdaterError::Untrusted(format!(
            "'{file_name}' is not an installer file name"
        )));
    }
    let prefix: String = format!("https://github.com/{repository}/releases/download/");
    let Some(rest) = download_url.strip_prefix(&prefix) else {
        return Err(UpdaterError::Untrusted(format!(
            "the download is not from {repository}'s GitHub releases"
        )));
    };
    // `<tag>/<file name>`: the file downloaded is the file named.
    match rest.split_once('/') {
        Some((tag, name)) if !tag.is_empty() && name == file_name => Ok(()),
        _ => Err(UpdaterError::Untrusted(
            "the download address does not match the installer name".to_owned(),
        )),
    }
}

/// Directory used to stage downloaded update installers.
fn update_folder() -> PathBuf {
    std::env::temp_dir().join("rustgit-update")
}

/// Removes previously downloaded update installers from the temp directory.
pub fn cleanup_old_installers() {
    cleanup_installers_in(&update_folder());
}

fn cleanup_installers_in(folder: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let path: PathBuf = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn is_supported_digest(digest: &str) -> bool {
    digest
        .strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// Compares a checksum with a GitHub asset digest (`sha256:<hex>`).
fn verify_hex_digest(actual_hex: &str, digest: &str) -> Result<(), UpdaterError> {
    let Some(expected) = digest.strip_prefix("sha256:") else {
        return Err(UpdaterError::Untrusted(format!(
            "unsupported digest '{digest}'"
        )));
    };
    if actual_hex.eq_ignore_ascii_case(expected) {
        Ok(())
    } else {
        Err(UpdaterError::Untrusted(
            "the downloaded installer does not match the published checksum".to_owned(),
        ))
    }
}

/// Downloads this project's installer directly to disk, verifies it against
/// the published SHA-256 checksum, and starts the installer handoff.
pub fn apply_update(
    http: &dyn Http,
    download_url: &str,
    file_name: &str,
    digest: Option<&str>,
) -> Result<(), UpdaterError> {
    if cfg!(target_os = "linux") {
        return Err(UpdaterError::Untrusted(
            "on Linux, install updates from the release page".to_owned(),
        ));
    }
    validate_update_source(DEFAULT_REPOSITORY, download_url, file_name)?;
    if !supports_automatic_install(file_name) {
        return Err(UpdaterError::Untrusted(
            "this installer is not supported on this platform".to_owned(),
        ));
    }
    let Some(digest) = digest.filter(|d| is_supported_digest(d)) else {
        return Err(UpdaterError::Untrusted(
            "this update has no published SHA-256 checksum; install it from the release page"
                .to_owned(),
        ));
    };

    let folder: PathBuf = update_folder();
    cleanup_installers_in(&folder);
    let installer: PathBuf = download_verified(http, download_url, file_name, digest, &folder)?;
    launch_installer(&installer)
}

/// Downloads an installer into `folder`. What does not have the published
/// checksum never gets its real name and does not stay.
fn download_verified(
    http: &dyn Http,
    download_url: &str,
    file_name: &str,
    digest: &str,
    folder: &Path,
) -> Result<PathBuf, UpdaterError> {
    std::fs::create_dir_all(folder).map_err(|e| UpdaterError::Download(e.to_string()))?;
    let part_file: PathBuf = folder.join(format!("{file_name}.part"));
    let installer: PathBuf = folder.join(file_name);
    let reader = http
        .download(download_url)
        .map_err(|e| UpdaterError::Download(e.to_string()))?;
    let result: Result<(), UpdaterError> = stream_to_file_with_sha256(reader, &part_file)
        .and_then(|actual_hex: String| verify_hex_digest(&actual_hex, digest))
        .and_then(|()| {
            std::fs::rename(&part_file, &installer)
                .map_err(|e| UpdaterError::Download(e.to_string()))
        });
    if result.is_err() {
        let _ = std::fs::remove_file(&part_file);
    }
    result.map(|()| installer)
}

fn stream_to_file_with_sha256<R: Read>(
    mut reader: R,
    destination: &Path,
) -> Result<String, UpdaterError> {
    let file =
        std::fs::File::create(destination).map_err(|e| UpdaterError::Download(e.to_string()))?;
    let mut writer = BufWriter::new(file);
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read: usize = reader
            .read(&mut buffer)
            .map_err(|e| UpdaterError::Download(e.to_string()))?;
        if read == 0 {
            break;
        }
        let chunk: &[u8] = &buffer[..read];
        hasher.update(chunk);
        writer
            .write_all(chunk)
            .map_err(|e| UpdaterError::Download(e.to_string()))?;
    }
    writer
        .flush()
        .map_err(|e| UpdaterError::Download(e.to_string()))?;
    let hex: String = hasher
        .finalize()
        .iter()
        .map(|byte: &u8| format!("{byte:02x}"))
        .collect();
    Ok(hex)
}

fn supports_automatic_install(file_name: &str) -> bool {
    (cfg!(target_os = "windows") && (file_name.ends_with(".exe") || file_name.ends_with(".msi")))
        || (cfg!(target_os = "macos") && file_name.ends_with(".dmg"))
}

fn launch_installer(path: &Path) -> Result<(), UpdaterError> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        // Keep the installer from replacing files until this process has exited.
        // Values are passed through the environment, never interpolated as code.
        const SCRIPT: &str = r#"Wait-Process -Id ([int]$env:RUSTGIT_UPDATE_PARENT) -ErrorAction SilentlyContinue; if ($env:RUSTGIT_UPDATE_MSI -eq '1') { Start-Process -FilePath "$env:SystemRoot\System32\msiexec.exe" -ArgumentList @('/i', ('"' + $env:RUSTGIT_UPDATE_FILE + '"')) } else { Start-Process -FilePath $env:RUSTGIT_UPDATE_FILE }"#;
        let powershell = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .ok_or_else(|| {
                UpdaterError::Launch("Windows system directory is unavailable".to_owned())
            })?
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        std::process::Command::new(powershell)
            .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
            .env("RUSTGIT_UPDATE_PARENT", std::process::id().to_string())
            .env("RUSTGIT_UPDATE_FILE", path)
            .env(
                "RUSTGIT_UPDATE_MSI",
                if path.extension().is_some_and(|ext| ext == "msi") {
                    "1"
                } else {
                    "0"
                },
            )
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| UpdaterError::Launch(e.to_string()))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| UpdaterError::Launch(e.to_string()))?;
    }
    #[cfg(target_os = "linux")]
    {
        let _ = path;
        Err(UpdaterError::Untrusted(
            "on Linux, install updates from the release page".to_owned(),
        ))
    }
    #[cfg(not(target_os = "linux"))]
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_strings() {
        assert!(is_newer_version("v0.2.0", "v0.1.0"));
        assert!(is_newer_version("0.1.1", "0.1.0"));
        assert!(is_newer_version("1.0.0", "0.9.9"));
        assert!(!is_newer_version("v0.1.0", "v0.1.0"));
        assert!(!is_newer_version("v0.1.0", "v0.2.0"));
        assert!(!is_newer_version("nightly", "0.4.70"));
        assert!(!is_newer_version("canary", "v0.4.70"));
        assert!(!is_newer_version("", "0.4.70"));
    }

    struct MockHttp {
        status: u16,
        body: String,
    }

    impl Http for MockHttp {
        fn post_form(
            &self,
            _url: &str,
            _form: &[(&str, &str)],
        ) -> Result<String, crate::github::GithubError> {
            Ok(String::new())
        }
        fn api(
            &self,
            _method: &str,
            _url: &str,
            _token: &str,
            _body: Option<&str>,
        ) -> Result<(u16, String), crate::github::GithubError> {
            Ok((self.status, self.body.clone()))
        }
        fn download(&self, _url: &str) -> Result<Box<dyn Read + Send>, crate::github::GithubError> {
            Ok(Box::new(std::io::Cursor::new(
                self.body.clone().into_bytes(),
            )))
        }
    }

    #[test]
    fn accepts_only_this_projects_release_installers() {
        let url = "https://github.com/o/r/releases/download/v1.2.0/RustGit_1.2.0_x64-setup.exe";
        assert!(validate_update_source("o/r", url, "RustGit_1.2.0_x64-setup.exe").is_ok());
        let wrong_host =
            "https://example.com/o/r/releases/download/v1.2.0/RustGit_1.2.0_x64-setup.exe";
        assert!(validate_update_source("o/r", wrong_host, "RustGit_1.2.0_x64-setup.exe").is_err());
        assert!(validate_update_source("x/y", url, "RustGit_1.2.0_x64-setup.exe").is_err());
        assert!(validate_update_source("o/r", url, "other.exe").is_err());
        for name in [
            "..\\evil.exe",
            "../evil.exe",
            "notes.txt",
            ".exe",
            "C:evil.exe",
        ] {
            assert!(validate_update_source("o/r", url, name).is_err(), "{name}");
        }
    }

    /// Downloads `content` as an installer whose published checksum is that of "hello".
    fn download_as_hello(content: &str, folder: &Path) -> Result<PathBuf, UpdaterError> {
        let http = MockHttp {
            status: 200,
            body: content.to_owned(),
        };
        let digest = "sha256:2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        download_verified(
            &http,
            "https://example.invalid/setup.exe",
            "setup.exe",
            digest,
            folder,
        )
    }

    #[test]
    fn a_download_with_another_checksum_is_refused_and_does_not_stay() {
        let dir = tempfile::tempdir().expect("tempdir");
        let refused = download_as_hello("hello!", dir.path());
        assert!(
            matches!(refused, Err(UpdaterError::Untrusted(_))),
            "{refused:?}"
        );
        assert_eq!(std::fs::read_dir(dir.path()).expect("list").count(), 0);
    }

    #[test]
    fn a_download_with_the_published_checksum_is_ready_to_start() {
        let dir = tempfile::tempdir().expect("tempdir");
        let installer = download_as_hello("hello", dir.path()).expect("download");
        assert_eq!(installer, dir.path().join("setup.exe"));
        assert_eq!(std::fs::read(&installer).expect("read"), b"hello");
        assert_eq!(std::fs::read_dir(dir.path()).expect("list").count(), 1);
    }

    #[test]
    fn streams_to_disk_with_sha256_and_cleans_old_installers() {
        let dir = tempfile::tempdir().expect("tempdir");
        let old = dir.path().join("RustGit_0.4.0_x64-setup.exe");
        std::fs::write(&old, b"old").expect("write old");
        cleanup_installers_in(dir.path());
        assert!(!old.exists());

        let dest = dir.path().join("installer.part");
        let hex =
            stream_to_file_with_sha256(std::io::Cursor::new(b"hello"), &dest).expect("stream");
        assert_eq!(
            hex,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert_eq!(std::fs::read(&dest).expect("read"), b"hello");
    }

    #[test]
    fn linux_releases_are_installed_manually() {
        let assets = vec![
            GitHubReleaseAsset {
                name: "RustGit.AppImage".to_owned(),
                browser_download_url: String::new(),
                digest: None,
            },
            GitHubReleaseAsset {
                name: "RustGit.deb".to_owned(),
                browser_download_url: String::new(),
                digest: None,
            },
            GitHubReleaseAsset {
                name: "RustGit.exe".to_owned(),
                browser_download_url: String::new(),
                digest: None,
            },
            GitHubReleaseAsset {
                name: "RustGit.dmg".to_owned(),
                browser_download_url: String::new(),
                digest: None,
            },
        ];
        assert!(pick_asset_for_target(&assets, "linux", "x86_64").is_none());
        assert_eq!(
            pick_asset_for_target(&assets, "windows", "x86_64").map(|asset| asset.name.as_str()),
            Some("RustGit.exe")
        );
        assert_eq!(
            pick_asset_for_target(&assets, "macos", "aarch64").map(|asset| asset.name.as_str()),
            Some("RustGit.dmg")
        );
    }

    #[test]
    fn picks_installer_matching_os_and_architecture() {
        let asset = |name: &str| GitHubReleaseAsset {
            name: name.to_owned(),
            browser_download_url: String::new(),
            digest: None,
        };
        let assets = vec![
            asset("RustGit_0.4.70_arm64-setup.exe"),
            asset("RustGit_0.4.70_x64_en-US.msi"),
            asset("RustGit_0.4.70_x64-setup.exe"),
            asset("RustGit_0.4.70_aarch64.dmg"),
            asset("RustGit_0.4.70_x64.dmg"),
        ];
        assert_eq!(
            pick_asset_for_target(&assets, "windows", "x86_64").map(|a| a.name.as_str()),
            Some("RustGit_0.4.70_x64-setup.exe")
        );
        assert_eq!(
            pick_asset_for_target(&assets, "windows", "aarch64").map(|a| a.name.as_str()),
            Some("RustGit_0.4.70_arm64-setup.exe")
        );
        assert_eq!(
            pick_asset_for_target(&assets, "macos", "x86_64").map(|a| a.name.as_str()),
            Some("RustGit_0.4.70_x64.dmg")
        );
        assert_eq!(
            pick_asset_for_target(&assets, "macos", "aarch64").map(|a| a.name.as_str()),
            Some("RustGit_0.4.70_aarch64.dmg")
        );

        let x64_only = vec![asset("RustGit_0.4.70_x64-setup.exe")];
        assert!(pick_asset_for_target(&x64_only, "windows", "aarch64").is_none());

        let universal_mac = vec![asset("RustGit_0.4.70_universal.dmg")];
        assert_eq!(
            pick_asset_for_target(&universal_mac, "macos", "aarch64").map(|a| a.name.as_str()),
            Some("RustGit_0.4.70_universal.dmg")
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_install_command_rejects_packages_before_downloading() {
        let http = MockHttp {
            status: 200,
            body: String::new(),
        };
        let error = apply_update(
            &http,
            "https://github.com/shrenixcodes/RustGit/releases/download/v1/RustGit.deb",
            "RustGit.deb",
            None,
        )
        .expect_err("Linux uses the release page");
        assert!(error.to_string().contains("release page"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_install_command_rejects_linux_packages_before_downloading() {
        let http = MockHttp {
            status: 200,
            body: String::new(),
        };
        let error = apply_update(
            &http,
            "https://github.com/shrenixcodes/RustGit/releases/download/v1/RustGit.AppImage",
            "RustGit.AppImage",
            None,
        )
        .expect_err("Linux packages are not Windows installers");
        assert!(error.to_string().contains("not supported"));
    }

    #[test]
    fn checks_update_detection() {
        let json = r#"{
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/shrenixcodes/RustGit/releases/tag/v0.2.0",
            "body": "New high-performance features",
            "published_at": "2026-11-19T00:00:00Z",
            "assets": [
                {
                    "name": "RustGit_0.2.0_x64-setup.exe",
                    "browser_download_url": "https://github.com/shrenixcodes/RustGit/releases/download/v0.2.0/setup.exe"
                }
            ]
        }"#;
        let http = MockHttp {
            status: 200,
            body: json.to_owned(),
        };
        let result = check_for_update(&http, "test/repo", "0.1.0").expect("check update");
        assert!(result.has_update);
        assert_eq!(result.latest_version, "v0.2.0");
        assert_eq!(
            result.release_notes.as_deref(),
            Some("New high-performance features")
        );
        // Without a published digest, automatic download fields are withheld.
        assert_eq!(result.download_url, None);
        assert_eq!(result.asset_name, None);
        assert_eq!(
            result.release_url.as_deref(),
            Some("https://github.com/shrenixcodes/RustGit/releases/tag/v0.2.0")
        );
    }

    #[test]
    fn requires_sha256_checksum_for_automatic_updates() {
        let http = MockHttp {
            status: 200,
            body: String::new(),
        };
        if cfg!(not(target_os = "linux")) {
            let file_name = if cfg!(target_os = "macos") {
                "RustGit_0.2.0.dmg"
            } else {
                "RustGit_0.2.0_x64-setup.exe"
            };
            let url = format!(
                "https://github.com/shrenixcodes/RustGit/releases/download/v0.2.0/{file_name}"
            );
            let err = apply_update(&http, &url, file_name, None)
                .expect_err("missing checksum must be rejected");
            assert!(err.to_string().contains("checksum"));
            let err_bad = apply_update(&http, &url, file_name, Some("md5:abc"))
                .expect_err("non-sha256 checksum must be rejected");
            assert!(err_bad.to_string().contains("checksum"));
        }
    }
}
