//! Packaged managed Node runtime bootstrap, GitHub Releases Console procurement,
//! staging/rollback installer, and home Console `/api/v1/contract` compatibility recovery.
//! Ports `runtime/runtime-paths.ts`, `node-bootstrap.ts`, `release-check.ts`,
//! `console-installer.ts`, and `home-contract.ts`.
#![allow(dead_code)]

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use flate2::read::GzDecoder;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tar::Archive;

use crate::core::{env::DesktopEnv, log::Logger};
use super::{
    environment::{
        read_installed_version, with_node_system_ca, SidecarRuntime,
        CONSOLE_RELEASE_EXPERIMENT_TAG_PREFIX, CONSOLE_RELEASE_TAG_OVERRIDE_ENV,
    },
    lifecycle::DESKTOP_PROTOCOL_VERSION,
    veil::EntryState,
};

pub const CONSOLE_PACKAGE_NAME: &str = "@dotobokuri/fleet-console";
pub const CONSOLE_RELEASE_SCHEMA_VERSION: u64 = 1;
pub const CONSOLE_RELEASE_MANIFEST_ASSET: &str = "fleet-console-release.json";
pub const CONSOLE_RELEASE_REPO_OWNER: &str = "sbluemin";
pub const CONSOLE_RELEASE_REPO_NAME: &str = "fleet-harness";
pub const MAX_CONSOLE_RELEASE_MANIFEST_BYTES: usize = 64 * 1024;
pub const MAX_CONSOLE_RELEASE_TARBALL_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_CONSOLE_RELEASE_REDIRECTS: usize = 5;
pub const DESKTOP_RESOURCE_ROOT_MARKER: &str = ".fleet-console-resource-root";
pub const CONSOLE_UPDATE_CAPABILITY: &str = "console-update-v1";
pub const HOME_REQUIRED_API_MINOR: i64 = 1;
pub const DEFAULT_RELEASE_CHECK_TIMEOUT_MS: u64 = 3_000;
pub const REQUIRED_UPDATE_RELEASE_TIMEOUT_MS: u64 = 15_000;
const DEFAULT_TARBALL_DOWNLOAD_TIMEOUT_MS: u64 = 5 * 60_000;
const DEFAULT_CONTRACT_PROBE_TIMEOUT_MS: u64 = 5_000;

const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "release-assets.githubusercontent.com",
    "objects.githubusercontent.com",
];

// ---------- Runtime paths ----------

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub root: PathBuf,
    pub node: PathBuf,
    pub console: PathBuf,
    pub latest: PathBuf,
}

impl RuntimePaths {
    pub fn from_root(root: PathBuf) -> Self {
        let node = root.join("node");
        let console = root.join("console");
        let latest = console.join("latest");
        Self { root, node, console, latest }
    }

    pub fn node_binary(&self) -> PathBuf {
        #[cfg(target_os = "windows")]
        {
            self.node.join("node.exe")
        }
        #[cfg(not(target_os = "windows"))]
        {
            self.node.join("bin").join("node")
        }
    }

    pub fn npm_cli(&self) -> PathBuf {
        #[cfg(target_os = "windows")]
        {
            self.node.join("node_modules/npm/bin/npm-cli.js")
        }
        #[cfg(not(target_os = "windows"))]
        {
            self.node.join("lib/node_modules/npm/bin/npm-cli.js")
        }
    }
}

// ---------- Node runtime manifest & bootstrap ----------

#[derive(Debug, Clone, Deserialize)]
pub struct NodeRuntimeTarget {
    pub archive: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NodeRuntimeManifest {
    pub version: String,
    pub source: String,
    pub targets: HashMap<String, NodeRuntimeTarget>,
}

pub fn load_node_runtime_manifest(env: &DesktopEnv) -> Result<NodeRuntimeManifest, String> {
    let packaged = env.resources.join("build").join("node-runtime.json");
    let path = if packaged.is_file() {
        packaged
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../build/node-runtime.json")
    };
    let text = fs::read_to_string(&path)
        .map_err(|e| format!("node_runtime_manifest_unreadable: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("node_runtime_manifest_invalid: {e}"))
}

pub fn current_node_target_key() -> &'static str {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    { "darwin-arm64" }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    { "darwin-x64" }
    #[cfg(target_os = "windows")]
    { "win32-x64" }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    { "linux-x64" }
}

pub fn satisfies_node_engine(version: &str, engine: Option<&str>) -> bool {
    let Some(engine) = engine else { return true };
    let Some(rest) = engine.trim().strip_prefix(">=") else {
        return false;
    };
    let (Some(cur), Some(min)) = (parse_triplet(version), parse_triplet(rest.trim())) else {
        return false;
    };
    cur >= min
}

fn parse_triplet(s: &str) -> Option<(u64, u64, u64)> {
    let mut parts = s.split('.');
    let a = parts.next()?.parse().ok()?;
    let b = parts.next()?.parse().ok()?;
    let c = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

pub fn read_console_node_engine(root: &Path) -> Option<String> {
    let text = fs::read_to_string(root.join("package.json")).ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    parsed
        .get("engines")?
        .get("node")?
        .as_str()
        .map(ToOwned::to_owned)
}

pub fn is_managed_node_runtime_valid(paths: &RuntimePaths, manifest: &NodeRuntimeManifest) -> bool {
    let Ok(version) = fs::read_to_string(paths.node.join(".runtime-version")) else {
        return false;
    };
    version.trim() == manifest.version && paths.node_binary().is_file()
}

pub fn reconcile_node_runtime(paths: &RuntimePaths) -> Result<(), String> {
    let backup = sibling_with_suffix(&paths.node, ".rollback");
    let has_node = paths.node.exists();
    let has_backup = backup.exists();
    if !has_node && has_backup {
        fs::rename(&backup, &paths.node).map_err(|e| format!("node_rollback_restore_failed: {e}"))?;
        return Ok(());
    }
    if has_backup {
        let _ = fs::remove_dir_all(&backup);
    }
    Ok(())
}

pub async fn bootstrap_node_runtime(
    paths: &RuntimePaths,
    manifest: &NodeRuntimeManifest,
) -> Result<PathBuf, String> {
    let key = current_node_target_key();
    let target = manifest
        .targets
        .get(key)
        .ok_or_else(|| format!("node_runtime_target_unsupported: {key}"))?;
    let staging = sibling_with_suffix(&paths.node, ".staging");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| format!("node_staging_mkdir_failed: {e}"))?;

    let result: Result<PathBuf, String> = async {
        let archive_path = staging.join(&target.archive);
        let url = format!("{}/{}", manifest.source.trim_end_matches('/'), target.archive);
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("node_runtime_download_failed: {}", resp.status().as_u16()));
        }
        let mut hasher = Sha256::new();
        let mut file = File::create(&archive_path)
            .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| format!("node_runtime_download_failed: {e}"))?;
            hasher.update(&chunk);
            file.write_all(&chunk)
                .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
        }
        drop(file);

        let digest = hex::encode(hasher.finalize());
        if digest != target.sha256 {
            let _ = fs::remove_file(&archive_path);
            return Err("node_runtime_checksum_mismatch".into());
        }

        let arch_clone = archive_path.clone();
        let stage_clone = staging.clone();
        tokio::task::spawn_blocking(move || extract_node_archive(&arch_clone, &stage_clone))
            .await
            .map_err(|e| format!("node_runtime_extract_failed: {e}"))??;
        let _ = fs::remove_file(&archive_path);
        fs::write(
            staging.join(".runtime-version"),
            format!("{}\n", manifest.version),
        )
        .map_err(|e| format!("node_runtime_marker_failed: {e}"))?;
        replace_dir_with_rollback(&paths.node, &staging)?;
        Ok(paths.node_binary())
    }
    .await;

    if result.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    result
}

fn extract_node_archive(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let is_zip = archive_path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"));
    if is_zip {
        extract_zip_strip1(archive_path, dest)
    } else {
        extract_tar_gz_strip1(archive_path, dest)
    }
}

#[cfg(target_os = "windows")]
fn extract_zip_strip1(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("zip_open_failed: {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("zip_invalid: {e}"))?;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("zip_entry_failed: {e}"))?;
        let raw_name = entry.name().replace('\\', "/");
        let mut comps = Path::new(&raw_name).components();
        // Strip first path component (e.g. `node-v22.23.1-win-x64/`).
        let _ = comps.next();
        let mut rel = PathBuf::new();
        for comp in comps {
            match comp {
                Component::Normal(part) => rel.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err("zip_path_traversal_refused".into());
                }
            }
        }
        if rel.as_os_str().is_empty() {
            continue;
        }
        let out_path = dest.join(&rel);
        if entry.is_dir() || raw_name.ends_with('/') {
            fs::create_dir_all(&out_path).map_err(|e| format!("zip_mkdir_failed: {e}"))?;
        } else {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("zip_mkdir_failed: {e}"))?;
            }
            let mut out = File::create(&out_path).map_err(|e| format!("zip_create_failed: {e}"))?;
            std::io::copy(&mut entry, &mut out).map_err(|e| format!("zip_copy_failed: {e}"))?;
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn extract_zip_strip1(_archive_path: &Path, _dest: &Path) -> Result<(), String> {
    Err("zip_unsupported_on_this_platform".into())
}

/// Safely extracts a `.tar.gz` archive stripping 1 leading component and rejecting path traversal.
fn extract_tar_gz_strip1(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("tar_open_failed: {e}"))?;
    let gz = GzDecoder::new(file);
    let mut archive = Archive::new(gz);
    for entry in archive.entries().map_err(|e| format!("tar_entries_failed: {e}"))? {
        let mut entry = entry.map_err(|e| format!("tar_entry_failed: {e}"))?;
        let raw_path = entry.path().map_err(|e| format!("tar_path_failed: {e}"))?.into_owned();
        let mut comps = raw_path.components();
        // Strip first path component (e.g. `node-v22.23.1-darwin-arm64/`).
        let _ = comps.next();
        let mut rel = PathBuf::new();
        for comp in comps {
            match comp {
                Component::Normal(part) => rel.push(part),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err("tar_path_traversal_refused".into());
                }
            }
        }
        if rel.as_os_str().is_empty() {
            continue;
        }
        let out_path = dest.join(&rel);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("tar_mkdir_failed: {e}"))?;
        }
        entry
            .unpack(&out_path)
            .map_err(|e| format!("tar_unpack_failed: {e}"))?;
    }
    Ok(())
}

fn retry_windows_lock<F, T>(mut op: F) -> std::io::Result<T>
where
    F: FnMut() -> std::io::Result<T>,
{
    if !cfg!(target_os = "windows") {
        return op();
    }
    let delays = [50u64, 100, 200, 400];
    for (idx, &wait_ms) in delays.iter().enumerate() {
        match op() {
            Ok(v) => return Ok(v),
            Err(err) => {
                let retryable = matches!(
                    err.kind(),
                    std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::WouldBlock
                ) || matches!(err.raw_os_error(), Some(5 | 32 | 33));
                if !retryable || idx + 1 == delays.len() {
                    return Err(err);
                }
                std::thread::sleep(Duration::from_millis(wait_ms));
            }
        }
    }
    op()
}

fn replace_dir_with_rollback(target: &Path, staging: &Path) -> Result<(), String> {
    let backup = sibling_with_suffix(target, ".rollback");
    let mut moved_current = false;
    let res: Result<(), String> = (|| {
        if target.exists() {
            if backup.exists() {
                retry_windows_lock(|| fs::remove_dir_all(&backup))
                    .map_err(|e| format!("rollback_cleanup_failed: {e}"))?;
            }
            retry_windows_lock(|| fs::rename(target, &backup))
                .map_err(|e| format!("rollback_move_failed: {e}"))?;
            moved_current = true;
        } else if backup.exists() {
            moved_current = true;
        }
        retry_windows_lock(|| fs::rename(staging, target))
            .map_err(|e| format!("promote_rename_failed: {e}"))?;
        Ok(())
    })();
    if res.is_err() && moved_current && !target.exists() {
        let _ = retry_windows_lock(|| fs::rename(&backup, target));
    }
    if res.is_ok() && moved_current {
        let _ = retry_windows_lock(|| fs::remove_dir_all(&backup));
    }
    res
}

// ---------- GitHub Release manifest & tarball verification ----------

#[derive(Debug, Clone)]
pub struct ConsoleReleaseTarball {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Clone)]
pub struct ConsoleReleaseManifest {
    pub version: String,
    pub tag: String,
    pub tarball: ConsoleReleaseTarball,
    pub node_engine: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ReleaseCheckResult {
    pub release: Option<ConsoleReleaseManifest>,
    pub unavailable: bool,
}

#[derive(Debug, Clone)]
pub enum PackagedConsoleProcurement {
    Install(ConsoleReleaseManifest),
    Keep { version: String, unavailable: bool },
    Refuse,
}

pub fn select_packaged_console_procurement(
    result: ReleaseCheckResult,
    installed_version: Option<&str>,
) -> PackagedConsoleProcurement {
    if let Some(release) = result.release {
        return PackagedConsoleProcurement::Install(release);
    }
    match installed_version.filter(|v| !v.is_empty()) {
        Some(version) => PackagedConsoleProcurement::Keep {
            version: version.to_string(),
            unavailable: result.unavailable,
        },
        None => PackagedConsoleProcurement::Refuse,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReleaseTagOverride {
    None,
    Tag(String),
    Invalid,
}

pub fn read_release_tag_override() -> ReleaseTagOverride {
    let Ok(raw) = std::env::var(CONSOLE_RELEASE_TAG_OVERRIDE_ENV) else {
        return ReleaseTagOverride::None;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return ReleaseTagOverride::None;
    }
    if console_version_from_release_tag(trimmed).is_some() {
        ReleaseTagOverride::Tag(trimmed.to_string())
    } else {
        ReleaseTagOverride::Invalid
    }
}

pub fn is_stable_console_version(version: &str) -> bool {
    parse_numeric_triplet(version).is_some()
}

pub fn is_experiment_console_version(version: &str) -> bool {
    let Some((base, exp)) = version.split_once("-exp.") else {
        return false;
    };
    parse_numeric_triplet(base).is_some() && parse_numeric_part(exp).is_some()
}

fn parse_numeric_part(s: &str) -> Option<u64> {
    if s.is_empty() || s.len() > 9 || (s.len() > 1 && s.starts_with('0')) {
        return None;
    }
    if !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse().ok()
}

fn parse_numeric_triplet(s: &str) -> Option<(u64, u64, u64)> {
    let mut parts = s.split('.');
    let a = parse_numeric_part(parts.next()?)?;
    let b = parse_numeric_part(parts.next()?)?;
    let c = parse_numeric_part(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

pub fn console_version_from_release_tag(tag: &str) -> Option<&str> {
    if let Some(ver) = tag.strip_prefix('v') {
        return is_stable_console_version(ver).then_some(ver);
    }
    if let Some(ver) = tag.strip_prefix(CONSOLE_RELEASE_EXPERIMENT_TAG_PREFIX) {
        return is_experiment_console_version(ver).then_some(ver);
    }
    None
}

pub fn is_newer_console_version(candidate: &str, current: &str) -> bool {
    let Some(next) = parse_console_version_rank(candidate) else {
        return false;
    };
    if current.is_empty() {
        return true;
    }
    let Some(installed) = parse_console_version_rank(current) else {
        return false;
    };
    next > installed
}

fn parse_console_version_rank(version: &str) -> Option<(u64, u64, u64, u64)> {
    if let Some((a, b, c)) = parse_numeric_triplet(version) {
        return Some((a, b, c, u64::MAX));
    }
    let (base, exp) = version.split_once("-exp.")?;
    let (a, b, c) = parse_numeric_triplet(base)?;
    let n = parse_numeric_part(exp)?;
    Some((a, b, c, n))
}

pub fn is_allowed_release_download_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else {
        return false;
    };
    parsed.scheme() == "https"
        && parsed.port().is_none()
        && parsed.username().is_empty()
        && parsed.password().is_none()
        && parsed
            .host_str()
            .is_some_and(|h| ALLOWED_DOWNLOAD_HOSTS.contains(&h))
}

pub fn parse_release_manifest(
    value: &Value,
    expected_tag: Option<&str>,
) -> Option<ConsoleReleaseManifest> {
    let obj = value.as_object()?;
    if obj.get("schema")?.as_u64()? != CONSOLE_RELEASE_SCHEMA_VERSION {
        return None;
    }
    if obj.get("package")?.as_str()? != CONSOLE_PACKAGE_NAME {
        return None;
    }
    let version = obj.get("version")?.as_str()?;
    let tag = obj.get("tag")?.as_str()?;
    match expected_tag {
        None => {
            if !is_stable_console_version(version) || tag != format!("v{version}") {
                return None;
            }
        }
        Some(req_tag) => {
            let expected_ver = console_version_from_release_tag(req_tag)?;
            if tag != req_tag || version != expected_ver {
                return None;
            }
        }
    }
    let tb = obj.get("tarball")?.as_object()?;
    let name = tb.get("name")?.as_str()?;
    if name != format!("fleet-console-{version}.tgz") {
        return None;
    }
    let size = tb.get("size")?.as_u64()?;
    if size == 0 || size > MAX_CONSOLE_RELEASE_TARBALL_BYTES {
        return None;
    }
    let sha256 = tb.get("sha256")?.as_str()?;
    if sha256.len() != 64 || !sha256.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let node_engine = match obj.get("engines") {
        None => None,
        Some(eng) => {
            let eobj = eng.as_object()?;
            match eobj.get("node") {
                None => None,
                Some(n) => {
                    let s = n.as_str()?;
                    if s.is_empty() || s.len() > 128 {
                        return None;
                    }
                    Some(s.to_string())
                }
            }
        }
    };
    Some(ConsoleReleaseManifest {
        version: version.to_string(),
        tag: tag.to_string(),
        tarball: ConsoleReleaseTarball {
            name: name.to_string(),
            size,
            sha256: sha256.to_string(),
        },
        node_engine,
    })
}

fn release_manifest_url(tag: Option<&str>) -> String {
    match tag {
        None => format!(
            "https://github.com/{CONSOLE_RELEASE_REPO_OWNER}/{CONSOLE_RELEASE_REPO_NAME}/releases/latest/download/{CONSOLE_RELEASE_MANIFEST_ASSET}"
        ),
        Some(t) => format!(
            "https://github.com/{CONSOLE_RELEASE_REPO_OWNER}/{CONSOLE_RELEASE_REPO_NAME}/releases/download/{t}/{CONSOLE_RELEASE_MANIFEST_ASSET}"
        ),
    }
}

fn release_tarball_url(manifest: &ConsoleReleaseManifest) -> String {
    format!(
        "https://github.com/{CONSOLE_RELEASE_REPO_OWNER}/{CONSOLE_RELEASE_REPO_NAME}/releases/download/{}/{}",
        manifest.tag, manifest.tarball.name
    )
}

async fn fetch_release_asset(url: &str, timeout_ms: u64) -> Result<reqwest::Response, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| format!("console_release_request_failed: {e}"))?;
    let mut current = url.to_string();
    for _ in 0..=MAX_CONSOLE_RELEASE_REDIRECTS {
        if !is_allowed_release_download_url(&current) {
            return Err("console_release_host_refused".into());
        }
        let resp = client
            .get(&current)
            .send()
            .await
            .map_err(|e| format!("console_release_request_failed: {e}"))?;
        let status = resp.status().as_u16();
        if (300..400).contains(&status) {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "console_release_redirect_invalid".to_string())?;
            let base = url::Url::parse(&current).map_err(|_| "console_release_redirect_invalid")?;
            current = base
                .join(loc)
                .map_err(|_| "console_release_redirect_invalid")?
                .to_string();
            continue;
        }
        if !(200..300).contains(&status) {
            return Err(format!("console_release_request_failed: {status}"));
        }
        return Ok(resp);
    }
    Err("console_release_redirect_limit".into())
}

pub async fn check_console_release(
    current_version: &str,
    timeout_ms: u64,
) -> ReleaseCheckResult {
    let tag = match read_release_tag_override() {
        ReleaseTagOverride::Invalid => {
            return ReleaseCheckResult {
                release: None,
                unavailable: true,
            };
        }
        ReleaseTagOverride::None => None,
        ReleaseTagOverride::Tag(t) => Some(t),
    };
    let url = release_manifest_url(tag.as_deref());
    let Ok(resp) = fetch_release_asset(&url, timeout_ms).await else {
        return ReleaseCheckResult {
            release: None,
            unavailable: true,
        };
    };
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::new();
    while let Some(chunk) = stream.next().await {
        let Ok(chunk) = chunk else {
            return ReleaseCheckResult {
                release: None,
                unavailable: true,
            };
        };
        if buf.len() + chunk.len() > MAX_CONSOLE_RELEASE_MANIFEST_BYTES {
            return ReleaseCheckResult {
                release: None,
                unavailable: true,
            };
        }
        buf.extend_from_slice(&chunk);
    }
    let Ok(parsed_json) = serde_json::from_slice::<Value>(&buf) else {
        return ReleaseCheckResult {
            release: None,
            unavailable: true,
        };
    };
    let Some(manifest) = parse_release_manifest(&parsed_json, tag.as_deref()) else {
        return ReleaseCheckResult {
            release: None,
            unavailable: true,
        };
    };
    let newer = is_newer_console_version(&manifest.version, current_version);
    ReleaseCheckResult {
        release: newer.then_some(manifest),
        unavailable: false,
    }
}

pub async fn download_verified_console_tarball(
    manifest: &ConsoleReleaseManifest,
    directory: &Path,
) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|e| format!("console_release_download_failed: {e}"))?;
    #[cfg(unix)]
    let _ = fs::set_permissions(directory, fs::Permissions::from_mode(0o700));
    let tarball_path = directory.join(&manifest.tarball.name);
    let partial_path = directory.join(format!("{}.partial", manifest.tarball.name));
    let _ = fs::remove_file(&partial_path);

    let resp = fetch_release_asset(
        &release_tarball_url(manifest),
        DEFAULT_TARBALL_DOWNLOAD_TIMEOUT_MS,
    )
    .await
    .map_err(|e| format!("console_release_download_failed: {e}"))?;

    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts
        .open(&partial_path)
        .map_err(|e| format!("console_release_download_failed: {e}"))?;

    let mut hasher = Sha256::new();
    let mut total: u64 = 0;
    let mut stream = resp.bytes_stream();
    let mut exceeded = false;
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(err) => {
                drop(file);
                let _ = fs::remove_file(&partial_path);
                return Err(format!("console_release_download_failed: {err}"));
            }
        };
        total = total.saturating_add(chunk.len() as u64);
        if total > manifest.tarball.size {
            exceeded = true;
            break;
        }
        hasher.update(&chunk);
        if let Err(err) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&partial_path);
            return Err(format!("console_release_download_failed: {err}"));
        }
    }
    drop(file);

    let digest = hex::encode(hasher.finalize());
    if exceeded || total != manifest.tarball.size || digest != manifest.tarball.sha256 {
        let _ = fs::remove_file(&partial_path);
        return Err("console_release_checksum_mismatch".into());
    }
    fs::rename(&partial_path, &tarball_path)
        .map_err(|e| format!("console_release_download_failed: {e}"))?;
    Ok(tarball_path)
}

// ---------- Console installer (staging -> verify -> rollback promote) ----------

pub fn reconcile_console_installations(paths: &RuntimePaths) -> Result<(), String> {
    let backup = sibling_with_suffix(&paths.latest, ".rollback");
    let has_latest = paths.latest.exists();
    let has_backup = backup.exists();
    if !has_latest && has_backup {
        fs::rename(&backup, &paths.latest)
            .map_err(|e| format!("console_rollback_restore_failed: {e}"))?;
    } else if has_latest && has_backup {
        let _ = fs::remove_dir_all(&backup);
    }
    if let Ok(entries) = fs::read_dir(&paths.console) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(".staging-") {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }
    Ok(())
}

pub async fn install_console_release<F, Fut>(
    paths: &RuntimePaths,
    manifest: &ConsoleReleaseManifest,
    node_runtime_version: &str,
    allow_experiment: bool,
    pre_downloaded_tarball: Option<&Path>,
    before_promote: Option<F>,
    can_promote: impl Fn() -> bool,
) -> Result<String, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let version = &manifest.version;
    if !is_stable_console_version(version)
        && !(allow_experiment && is_experiment_console_version(version))
    {
        return Err("console_install_version_invalid".into());
    }
    fs::create_dir_all(&paths.console).map_err(|e| format!("console_install_mkdir_failed: {e}"))?;
    reconcile_console_installations(paths)?;

    let suffix = &uuid::Uuid::new_v4().simple().to_string()[..12];
    let staging = paths.console.join(format!(".staging-{suffix}"));
    let download_dir = paths.console.join(format!(".staging-{suffix}.download"));
    let _ = fs::remove_dir_all(&staging);
    let _ = fs::remove_dir_all(&download_dir);
    fs::create_dir_all(&staging).map_err(|e| format!("console_staging_mkdir_failed: {e}"))?;

    let install_res: Result<String, String> = async {
        let tarball_path = match pre_downloaded_tarball {
            Some(p) => p.to_path_buf(),
            None => download_verified_console_tarball(manifest, &download_dir).await?,
        };
        let npm_user = staging.join(".npmrc");
        let npm_global = staging.join(".npmrc-global");
        fs::write(&npm_user, "").map_err(|e| format!("console_npmrc_failed: {e}"))?;
        fs::write(&npm_global, "").map_err(|e| format!("console_npmrc_failed: {e}"))?;

        let node_bin = paths.node_binary();
        let npm_cli = paths.npm_cli();
        let node_bin_dir = node_bin.parent().unwrap_or(&paths.node);
        let npm_cache = paths.console.join(".npm-cache");
        let installer_env =
            build_console_installer_env(&npm_user, &npm_global, &npm_cache, node_bin_dir);

        let mut npm_cmd = tokio::process::Command::new(&node_bin);
        npm_cmd
            .arg(&npm_cli)
            .args([
                "install",
                "--prefix",
                &staging.to_string_lossy(),
                "--global=false",
                "--force=false",
                "--package-lock=false",
                "--no-audit",
                "--no-fund",
            ])
            .arg(&tarball_path)
            .env_clear()
            .envs(&installer_env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            npm_cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let output = npm_cmd
            .output()
            .await
            .map_err(|e| format!("console_npm_spawn_failed: {e}"))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail: String = stderr.chars().rev().take(600).collect::<String>().chars().rev().collect();
            return Err(format!("console_npm_install_failed: {}", tail.trim()));
        }

        let _ = fs::remove_file(&npm_user);
        let _ = fs::remove_file(&npm_global);

        normalize_prefix_installation(&staging)?;
        verify_console_installation(&staging, version, node_runtime_version)?;

        if let Some(hook) = before_promote {
            hook().await?;
        }
        if !can_promote() {
            return Err("handoff_aborted".into());
        }
        replace_dir_with_rollback(&paths.latest, &staging)?;
        Ok(version.clone())
    }
    .await;

    let _ = fs::remove_dir_all(&download_dir);
    if install_res.is_err() {
        let _ = fs::remove_dir_all(&staging);
    }
    install_res
}

fn build_console_installer_env(
    npm_user: &Path,
    npm_global: &Path,
    npm_cache: &Path,
    node_bin_dir: &Path,
) -> HashMap<String, String> {
    let is_windows = cfg!(target_os = "windows");
    let mut env_map = HashMap::new();
    let mut path_key = if is_windows { "Path".to_string() } else { "PATH".to_string() };
    let mut existing_path: Option<String> = None;
    let mut no_system_ca = false;
    for (k, v) in std::env::vars() {
        let lower = k.to_ascii_lowercase();
        if lower == "fleet_console_no_system_ca" && v == "1" {
            no_system_ca = true;
        }
        if lower == "node_options" || lower.starts_with("npm_config_") {
            continue;
        }
        let is_path_key = if is_windows { lower == "path" } else { k == "PATH" };
        if is_path_key {
            path_key = k;
            existing_path = Some(v);
            continue;
        }
        env_map.insert(k, v);
    }
    let sep = if is_windows { ";" } else { ":" };
    let resolved_path = match existing_path {
        Some(p) if !p.is_empty() => format!("{}{sep}{p}", node_bin_dir.display()),
        _ => node_bin_dir.display().to_string(),
    };
    env_map.insert(path_key, resolved_path);
    env_map.insert("npm_config_registry".into(), "https://registry.npmjs.org/".into());
    env_map.insert("npm_config_userconfig".into(), npm_user.display().to_string());
    env_map.insert("npm_config_globalconfig".into(), npm_global.display().to_string());
    env_map.insert("npm_config_cache".into(), npm_cache.display().to_string());
    if no_system_ca {
        env_map
    } else {
        with_node_system_ca(env_map)
    }
}

fn normalize_prefix_installation(root: &Path) -> Result<(), String> {
    let pkg_root = root.join("node_modules").join(CONSOLE_PACKAGE_NAME);
    let held = sibling_with_suffix(root, ".package");
    let _ = retry_windows_lock(|| fs::remove_dir_all(&held));
    retry_windows_lock(|| fs::rename(&pkg_root, &held))
        .map_err(|e| format!("console_normalize_move_failed: {e}"))?;
    let move_res: Result<(), String> = (|| {
        for entry in fs::read_dir(&held).map_err(|e| format!("console_normalize_readdir_failed: {e}"))? {
            let entry = entry.map_err(|e| format!("console_normalize_entry_failed: {e}"))?;
            let dest = root.join(entry.file_name());
            if dest.exists() {
                if dest.is_dir() {
                    let _ = retry_windows_lock(|| fs::remove_dir_all(&dest));
                } else {
                    let _ = retry_windows_lock(|| fs::remove_file(&dest));
                }
            }
            retry_windows_lock(|| fs::rename(entry.path(), &dest))
                .map_err(|e| format!("console_normalize_rename_failed: {e}"))?;
        }
        Ok(())
    })();
    let _ = retry_windows_lock(|| fs::remove_dir_all(&held));
    move_res?;
    fs::write(
        root.join(DESKTOP_RESOURCE_ROOT_MARKER),
        format!("{DESKTOP_PROTOCOL_VERSION}\n"),
    )
    .map_err(|e| format!("console_marker_write_failed: {e}"))?;
    Ok(())
}

fn verify_console_installation(
    root: &Path,
    expected_version: &str,
    node_runtime_version: &str,
) -> Result<(), String> {
    if !root.join("dist/cli.mjs").is_file()
        || !root.join("dist/desktop-protocol.mjs").is_file()
        || !root.join("node_modules/ws").exists()
    {
        return Err("console_install_incomplete".into());
    }
    let installed_ver = read_installed_version(root).ok_or("console_install_version_mismatch")?;
    if installed_ver != expected_version {
        return Err("console_install_version_mismatch".into());
    }
    let engine = read_console_node_engine(root);
    if !satisfies_node_engine(node_runtime_version, engine.as_deref()) {
        return Err("console_install_node_engine_incompatible".into());
    }
    let marker = fs::read_to_string(root.join(DESKTOP_RESOURCE_ROOT_MARKER))
        .map_err(|_| "console_install_marker_invalid")?;
    if marker.trim() != DESKTOP_PROTOCOL_VERSION.to_string() {
        return Err("console_install_marker_invalid".into());
    }
    Ok(())
}

// ---------- Home Console API contract check (`home-contract.ts`) ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HomeContractCheck {
    Compatible,
    UpdateServer,
    UpdateScreen,
    Unreachable,
}

#[derive(Debug, Clone)]
pub struct ApiContractInfo {
    pub major: i64,
    pub minor: i64,
    pub server_id: String,
    pub server_version: String,
    pub capabilities: Vec<String>,
}

pub fn parse_api_contract_info(value: &Value) -> Option<ApiContractInfo> {
    let obj = value.as_object()?;
    let contract = obj.get("contract")?.as_object()?;
    let server = obj.get("server")?.as_object()?;
    let caps_arr = obj.get("capabilities")?.as_array()?;
    let major = contract.get("major")?.as_i64()?;
    let minor = contract.get("minor")?.as_i64()?;
    let server_id = server.get("id")?.as_str()?.to_string();
    let server_version = server.get("version")?.as_str()?.to_string();
    let mut capabilities = Vec::with_capacity(caps_arr.len());
    for item in caps_arr {
        capabilities.push(item.as_str()?.to_string());
    }
    Some(ApiContractInfo {
        major,
        minor,
        server_id,
        server_version,
        capabilities,
    })
}

/// `API_CONTRACT_MAJOR` of `fleet-protocol/api/contract.ts`; a test holds the two together.
const API_CONTRACT_MAJOR: i64 = 2;

pub fn judge_api_contract(info: Option<&ApiContractInfo>, required_minor: i64) -> HomeContractCheck {
    let Some(info) = info else {
        return HomeContractCheck::UpdateServer;
    };
    if info.major < API_CONTRACT_MAJOR {
        return HomeContractCheck::UpdateServer;
    }
    if info.major > API_CONTRACT_MAJOR {
        return HomeContractCheck::UpdateScreen;
    }
    if info.minor < required_minor {
        return HomeContractCheck::UpdateServer;
    }
    HomeContractCheck::Compatible
}

pub async fn check_home_console_contract(origin: &str) -> HomeContractCheck {
    let client = match reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(DEFAULT_CONTRACT_PROBE_TIMEOUT_MS))
        .build()
    {
        Ok(c) => c,
        Err(_) => return HomeContractCheck::Unreachable,
    };
    let resp = match client
        .get(format!("{origin}/api/v1/contract"))
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => return HomeContractCheck::Unreachable,
    };
    let status = resp.status().as_u16();
    if status == 404 {
        return HomeContractCheck::UpdateServer;
    }
    if !(200..300).contains(&status) {
        return HomeContractCheck::Unreachable;
    }
    let parsed = resp.json::<Value>().await.ok();
    let info = parsed.as_ref().and_then(parse_api_contract_info);
    judge_api_contract(info.as_ref(), HOME_REQUIRED_API_MINOR)
}

pub async fn read_managed_contract(origin: &str, timeout_ms: u64) -> Result<ApiContractInfo, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|_| "target_changed".to_string())?;
    let resp = client
        .get(format!("{origin}/api/v1/contract"))
        .send()
        .await
        .map_err(|_| "target_changed".to_string())?;
    if resp.status().as_u16() != 200 {
        return Err("target_changed".into());
    }
    let val = resp.json::<Value>().await.map_err(|_| "target_changed".to_string())?;
    let info = parse_api_contract_info(&val).ok_or_else(|| "target_changed".to_string())?;
    if judge_api_contract(Some(&info), HOME_REQUIRED_API_MINOR) != HomeContractCheck::Compatible {
        return Err("target_changed".into());
    }
    Ok(info)
}

pub async fn read_home_running_version(origin: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(DEFAULT_CONTRACT_PROBE_TIMEOUT_MS))
        .build()
        .ok()?;
    let resp = client
        .get(format!("{origin}/api/v1/status"))
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let val: Value = resp.json().await.ok()?;
    val.get("version")?
        .as_str()
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
}

// ---------- Full packaged runtime resolution ----------

pub async fn resolve_packaged_runtime<P, PFut>(
    env: &DesktopEnv,
    skip_release_check: bool,
    mut on_progress: P,
    log: &Logger,
) -> Result<SidecarRuntime, String>
where
    P: FnMut(EntryState, Option<String>, Option<f64>) -> PFut,
    PFut: std::future::Future<Output = ()>,
{
    let paths = RuntimePaths::from_root(env.runtime_root.clone());
    let manifest = load_node_runtime_manifest(env)?;

    let res: Result<SidecarRuntime, String> = async {
        if !skip_release_check {
            on_progress(EntryState::Checking, None, None).await;
        }
        reconcile_node_runtime(&paths)?;
        if !is_managed_node_runtime_valid(&paths, &manifest) {
            on_progress(EntryState::Node, None, Some(0.0)).await;
            bootstrap_node_runtime(&paths, &manifest).await?;
        }
        let existing_engine = read_console_node_engine(&paths.latest);
        if !satisfies_node_engine(&manifest.version, existing_engine.as_deref()) {
            return Err("managed_node_engine_unsupported".into());
        }
        reconcile_console_installations(&paths)?;
        let installed_ver = read_installed_version(&paths.latest);
        if !skip_release_check || installed_ver.is_none() {
            let check = check_console_release(
                installed_ver.as_deref().unwrap_or(""),
                DEFAULT_RELEASE_CHECK_TIMEOUT_MS,
            )
            .await;
            match select_packaged_console_procurement(check, installed_ver.as_deref()) {
                PackagedConsoleProcurement::Refuse => {
                    return Err("console_runtime_unavailable".into());
                }
                PackagedConsoleProcurement::Install(release) => {
                    on_progress(
                        EntryState::Installing,
                        Some(format!("Fleet Console {}", release.version)),
                        Some(0.0),
                    )
                    .await;
                    let allow_exp = matches!(read_release_tag_override(), ReleaseTagOverride::Tag(_));
                    let install = install_console_release::<fn() -> std::future::Ready<Result<(), String>>, _>(
                        &paths,
                        &release,
                        &manifest.version,
                        allow_exp,
                        None,
                        None,
                        || true,
                    )
                    .await;
                    if let Err(err) = install {
                        if installed_ver.is_some() {
                            log.error(format!("console update install failed; keeping installed version: {err}"));
                            on_progress(EntryState::Offline, Some("install-failed".into()), None).await;
                        } else {
                            return Err(err);
                        }
                    }
                }
                PackagedConsoleProcurement::Keep { unavailable: true, .. } => {
                    on_progress(EntryState::Offline, Some("unreachable".into()), None).await;
                }
                PackagedConsoleProcurement::Keep { unavailable: false, .. } => {}
            }
        }
        let service_version =
            read_installed_version(&paths.latest).ok_or_else(|| "console_runtime_unavailable".to_string())?;
        let final_engine = read_console_node_engine(&paths.latest);
        if !satisfies_node_engine(&manifest.version, final_engine.as_deref()) {
            return Err("managed_node_engine_unsupported".into());
        }
        Ok(SidecarRuntime {
            node_path: paths.node_binary(),
            cli_path: paths.latest.join("dist").join("cli.mjs"),
            service_root: paths.latest.clone(),
            service_version,
        })
    }
    .await;

    if let Err(err) = res {
        log.error(format!("console runtime procurement failed: {err}"));
        if read_installed_version(&paths.latest).is_none() && err != "managed_node_engine_unsupported" {
            return Err("console_runtime_unavailable".into());
        }
        return Err(err);
    }
    res
}

fn sibling_with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_ordering_and_node_engine_checks() {
        assert!(is_newer_console_version("1.371.0", "1.370.9"));
        assert!(is_newer_console_version("1.371.0", "1.371.0-exp.5"));
        assert!(!is_newer_console_version("1.371.0-exp.5", "1.371.0"));
        assert!(is_newer_console_version("1.371.0-exp.2", "1.371.0-exp.1"));
        assert!(satisfies_node_engine("22.23.1", Some(">=22.0.0")));
        assert!(!satisfies_node_engine("20.18.0", Some(">=22.0.0")));
    }

    #[test]
    fn release_download_host_allowlist_is_strict() {
        assert!(is_allowed_release_download_url(
            "https://github.com/sbluemin/fleet-harness/releases/latest/download/fleet-console-release.json"
        ));
        assert!(is_allowed_release_download_url(
            "https://objects.githubusercontent.com/some/path"
        ));
        assert!(!is_allowed_release_download_url("http://github.com/foo"));
        assert!(!is_allowed_release_download_url("https://evil.example/foo"));
        assert!(!is_allowed_release_download_url("https://github.com:8443/foo"));
    }

    #[test]
    fn api_contract_judgement_matches_home_contract() {
        assert_eq!(judge_api_contract(None, 1), HomeContractCheck::UpdateServer);
        let ok = ApiContractInfo {
            major: API_CONTRACT_MAJOR,
            minor: 1,
            server_id: "srv-1".into(),
            server_version: "1.371.0".into(),
            capabilities: vec!["console-update-v1".into()],
        };
        assert_eq!(judge_api_contract(Some(&ok), 1), HomeContractCheck::Compatible);
        let old = ApiContractInfo { minor: 0, ..ok.clone() };
        assert_eq!(judge_api_contract(Some(&old), 1), HomeContractCheck::UpdateServer);
        let past = ApiContractInfo { major: API_CONTRACT_MAJOR - 1, ..ok.clone() };
        assert_eq!(judge_api_contract(Some(&past), 1), HomeContractCheck::UpdateServer);
        let future = ApiContractInfo { major: API_CONTRACT_MAJOR + 1, ..ok };
        assert_eq!(judge_api_contract(Some(&future), 1), HomeContractCheck::UpdateScreen);
        // A stale major refuses every current Console: no managed updates, on any platform.
        let protocol = include_str!("../../../../fleet-protocol/api/contract.ts");
        assert!(protocol.contains(&format!("export const API_CONTRACT_MAJOR = {API_CONTRACT_MAJOR};")));
    }

    #[test]
    fn reconcile_restores_rollback_when_latest_missing() {
        let tmp = std::env::temp_dir().join(format!("fleet-rt-test-{}", uuid::Uuid::new_v4()));
        let paths = RuntimePaths::from_root(tmp.clone());
        let backup = sibling_with_suffix(&paths.latest, ".rollback");
        fs::create_dir_all(&backup).unwrap();
        fs::write(backup.join("marker.txt"), "ok").unwrap();
        reconcile_console_installations(&paths).unwrap();
        assert!(paths.latest.join("marker.txt").is_file());
        assert!(!backup.exists());
        let _ = fs::remove_dir_all(&tmp);
    }
}
