//! Shell self-updater. Ports runtime/fleet-desktop/src/shell-update.ts with
//! `latest-fleet-desktop-mac.yml` / `latest-fleet-desktop.yml` feeds, SHA-512/SHA-256
//! verification, codesign + TeamIdentifier verification, and safe atomic `.app` swap on macOS.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    time::Duration,
};

use base64::Engine;
use futures_util::StreamExt;
use parking_lot::Mutex;
use semver::Version;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256, Sha512};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::core::{
    bridge::To,
    ctx::Ctx,
    env::DesktopEnv,
    hub::Fact,
    ports,
};
#[cfg(any(not(target_os = "windows"), test))]
use crate::core::env::{BUNDLE_ID, ELECTRON_BUNDLE_ID};

#[cfg(target_os = "windows")]
pub const FEED_FILENAME: &str = "latest-fleet-desktop.yml";
#[cfg(not(target_os = "windows"))]
pub const FEED_FILENAME: &str = "latest-fleet-desktop-mac.yml";
const PROD_FEED_BASE: &str = "https://github.com/sbluemin/fleet-harness/releases/latest/download";
const PERIODIC_CHECK_INTERVAL: Duration = Duration::from_secs(60 * 60);
const FEED_TIMEOUT: Duration = Duration::from_secs(15);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MAX_FEED_BYTES: usize = 512 * 1024;
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateStage {
    Idle,
    Available { version: String },
    Downloading { version: String, percent: u8 },
    Ready { version: String, staged_app: PathBuf },
    Error { version: Option<String>, failure: String },
}

impl UpdateStage {
    pub fn to_bridge_json(&self) -> Value {
        match self {
            UpdateStage::Idle => json!({ "phase": "idle" }),
            UpdateStage::Available { version } => json!({ "phase": "available", "version": version }),
            UpdateStage::Downloading { version, percent } => {
                json!({ "phase": "downloading", "version": version, "progress": percent })
            }
            UpdateStage::Ready { version, .. } => json!({ "phase": "ready", "version": version }),
            UpdateStage::Error { failure, .. } => json!({ "phase": "failed", "reason": failure }),
        }
    }

    pub fn version(&self) -> Option<&str> {
        match self {
            UpdateStage::Idle => None,
            UpdateStage::Available { version }
            | UpdateStage::Downloading { version, .. }
            | UpdateStage::Ready { version, .. } => Some(version.as_str()),
            UpdateStage::Error { version, .. } => version.as_deref(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
struct FeedYaml {
    version: String,
    #[serde(default)]
    files: Vec<FeedFileYaml>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    sha512: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct FeedFileYaml {
    url: String,
    #[serde(default)]
    sha512: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
    #[serde(default)]
    size: Option<u64>,
}

#[derive(Debug, Clone)]
pub struct ResolvedRelease {
    pub version: String,
    pub artifact_url: String,
    pub sha512: Option<String>,
    pub sha256: Option<String>,
    pub size: Option<u64>,
}

#[derive(Debug, Clone)]
pub enum FeedSource {
    Http { base_url: String, feed_url: String },
    LocalDir { dir: PathBuf, feed_file: PathBuf },
}

impl FeedSource {
    pub fn resolve(env: &DesktopEnv, dev_feed: Option<&str>) -> Option<Self> {
        if !env.packaged {
            let raw = dev_feed?.trim();
            if raw.is_empty() {
                return None;
            }
            return Self::parse_feed_spec(raw);
        }
        Some(Self::Http {
            base_url: PROD_FEED_BASE.to_owned(),
            feed_url: format!("{PROD_FEED_BASE}/{FEED_FILENAME}"),
        })
    }

    pub fn parse_feed_spec(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().trim_end_matches('/');
        // Never allow reading the shipped Electron app's feed (`latest-mac.yml` or `latest.yml`).
        if trimmed.ends_with("/latest-mac.yml")
            || trimmed == "latest-mac.yml"
            || trimmed.ends_with("/latest.yml")
            || trimmed == "latest.yml"
        {
            return None;
        }
        if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
            let (base_url, feed_url) = if trimmed.ends_with(".yml") || trimmed.ends_with(".yaml") {
                let base = trimmed.rsplit_once('/')?.0.to_owned();
                (base, trimmed.to_owned())
            } else {
                (trimmed.to_owned(), format!("{trimmed}/{FEED_FILENAME}"))
            };
            return Some(Self::Http { base_url, feed_url });
        }
        let path_str = trimmed.strip_prefix("file://").unwrap_or(trimmed);
        let p = PathBuf::from(path_str);
        if !p.is_absolute() {
            return None;
        }
        if p.extension().is_some_and(|ext| ext == "yml" || ext == "yaml") {
            let dir = p.parent()?.to_path_buf();
            Some(Self::LocalDir { dir, feed_file: p })
        } else {
            let feed_file = p.join(FEED_FILENAME);
            Some(Self::LocalDir { dir: p, feed_file })
        }
    }

    fn resolve_artifact(&self, rel_url: &str) -> Option<String> {
        let clean = rel_url.trim();
        if clean.is_empty() || clean.contains("..") || clean.contains('\\') {
            return None;
        }
        if clean.starts_with("https://") || clean.starts_with("http://") {
            return Some(clean.to_owned());
        }
        let rel = clean.trim_start_matches('/');
        match self {
            FeedSource::Http { base_url, .. } => Some(format!("{base_url}/{rel}")),
            FeedSource::LocalDir { dir, .. } => Some(format!("file://{}", dir.join(rel).to_string_lossy())),
        }
    }
}

pub fn is_newer_version(candidate: &str, baseline: &str) -> bool {
    let Ok(next) = Version::parse(candidate.trim().trim_start_matches('v')) else { return false };
    let Ok(curr) = Version::parse(baseline.trim().trim_start_matches('v')) else { return false };
    next > curr
}

pub fn parse_feed_yaml(yaml: &str, feed: &FeedSource, current_version: &str, arch: &str) -> Option<ResolvedRelease> {
    let parsed: FeedYaml = serde_yaml_ng::from_str(yaml.trim_start_matches('\u{feff}')).ok()?;
    if !is_newer_version(&parsed.version, current_version) {
        return None;
    }

    // On Windows select `.exe` NSIS installer; on macOS select arch-matching `.zip`.
    let required_ext = if cfg!(target_os = "windows") { ".exe" } else { ".zip" };
    let arch_token = if cfg!(target_os = "windows") || arch == "x86_64" || arch == "x64" {
        "x64"
    } else {
        "arm64"
    };
    let chosen = parsed
        .files
        .iter()
        .find(|f| f.url.ends_with(required_ext) && f.url.contains(arch_token))
        .or_else(|| parsed.files.iter().find(|f| f.url.ends_with(required_ext)))
        .cloned()
        .or_else(|| {
            parsed.path.clone().filter(|p| p.ends_with(required_ext)).map(|url| FeedFileYaml {
                url,
                sha512: parsed.sha512.clone(),
                sha256: parsed.sha256.clone(),
                size: None,
            })
        })?;

    if chosen.sha512.is_none() && chosen.sha256.is_none() {
        return None;
    }
    let artifact_url = feed.resolve_artifact(&chosen.url)?;
    Some(ResolvedRelease {
        version: parsed.version.trim().trim_start_matches('v').to_owned(),
        artifact_url,
        sha512: chosen.sha512,
        sha256: chosen.sha256,
        size: chosen.size,
    })
}

pub fn verify_digest(bytes: &[u8], expected_sha512: Option<&str>, expected_sha256: Option<&str>) -> bool {
    let mut checked = false;
    if let Some(exp) = expected_sha512.map(str::trim).filter(|s| !s.is_empty()) {
        let digest = Sha512::digest(bytes);
        let b64 = base64::engine::general_purpose::STANDARD.encode(digest);
        let hex_str = hex::encode(digest);
        if exp != b64 && !exp.eq_ignore_ascii_case(&hex_str) {
            return false;
        }
        checked = true;
    }
    if let Some(exp) = expected_sha256.map(str::trim).filter(|s| !s.is_empty()) {
        let digest = Sha256::digest(bytes);
        let b64 = base64::engine::general_purpose::STANDARD.encode(digest);
        let hex_str = hex::encode(digest);
        if exp != b64 && !exp.eq_ignore_ascii_case(&hex_str) {
            return false;
        }
        checked = true;
    }
    checked
}

#[cfg(any(not(target_os = "windows"), test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodesignInfo {
    pub identifier: Option<String>,
    pub team_id: Option<String>,
    pub adhoc: bool,
}

#[cfg(any(not(target_os = "windows"), test))]
pub fn parse_codesign_dvv(stderr: &str) -> CodesignInfo {
    let mut identifier = None;
    let mut team_id = None;
    let mut adhoc = false;
    for line in stderr.lines() {
        if let Some(rest) = line.strip_prefix("Identifier=") {
            identifier = Some(rest.trim().to_owned());
        } else if let Some(rest) = line.strip_prefix("TeamIdentifier=") {
            let v = rest.trim();
            if !v.is_empty() && v != "not set" {
                team_id = Some(v.to_owned());
            }
        } else if line.trim() == "Signature=adhoc" {
            adhoc = true;
        }
    }
    CodesignInfo { identifier, team_id, adhoc }
}

#[cfg(not(target_os = "windows"))]
fn inspect_codesign(app_path: &Path) -> Result<CodesignInfo, String> {
    let verify = Command::new("/usr/bin/codesign")
        .args(["--verify", "--deep", "--strict"])
        .arg(app_path)
        .output()
        .map_err(|e| format!("codesign_verify_exec: {e}"))?;
    if !verify.status.success() {
        return Err("codesign_verify_failed".into());
    }
    let details = Command::new("/usr/bin/codesign")
        .arg("-dvv")
        .arg(app_path)
        .output()
        .map_err(|e| format!("codesign_dvv_exec: {e}"))?;
    if !details.status.success() {
        return Err("codesign_dvv_failed".into());
    }
    let stderr = String::from_utf8_lossy(&details.stderr);
    Ok(parse_codesign_dvv(&stderr))
}

#[cfg(any(not(target_os = "windows"), test))]
fn app_bundle_for_exe(exe: &Path) -> Option<PathBuf> {
    let contents = exe.parent()?.parent()?;
    if contents.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let app = contents.parent()?;
    if app.extension()?.to_str()? == "app" {
        Some(app.to_path_buf())
    } else {
        None
    }
}

#[cfg(any(not(target_os = "windows"), test))]
pub fn is_allowed_bundle_id(id: Option<&str>) -> bool {
    matches!(id, Some(id) if id == BUNDLE_ID || id == ELECTRON_BUNDLE_ID)
}

#[cfg(any(not(target_os = "windows"), test))]
pub fn find_single_staged_app(extract_dir: &Path) -> Result<PathBuf, String> {
    let mut apps = Vec::new();
    let entries = fs::read_dir(extract_dir).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if !file_type.is_dir() {
            continue;
        }
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("app") {
            apps.push(path);
        }
    }
    match apps.len() {
        0 => Err("staged_app_missing".into()),
        1 => Ok(apps.pop().unwrap()),
        _ => Err("multiple_staged_apps".into()),
    }
}

#[cfg(any(not(target_os = "windows"), test))]
fn validate_executable_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err("invalid_bundle_executable".into());
    }
    Ok(name.to_owned())
}

#[cfg(not(target_os = "windows"))]
pub fn read_bundle_executable(app_path: &Path) -> Result<String, String> {
    let plist = app_path.join("Contents/Info.plist");
    if !plist.is_file() {
        return Err("info_plist_missing".into());
    }
    let out = Command::new("/usr/bin/plutil")
        .args(["-convert", "json", "-o", "-"])
        .arg(&plist)
        .output()
        .map_err(|e| format!("plutil_exec_failed: {e}"))?;
    if !out.status.success() {
        return Err("info_plist_parse_failed".into());
    }
    let parsed: Value = serde_json::from_slice(&out.stdout)
        .map_err(|e| format!("info_plist_json_failed: {e}"))?;
    let raw = parsed
        .get("CFBundleExecutable")
        .and_then(Value::as_str)
        .ok_or_else(|| "bundle_executable_missing".to_owned())?;
    let exec_name = validate_executable_name(raw)?;
    let exec_path = app_path.join("Contents/MacOS").join(&exec_name);
    if !exec_path.is_file() {
        return Err("bundle_executable_not_found".into());
    }
    Ok(exec_name)
}

#[cfg(any(not(target_os = "windows"), test))]
fn verify_macos_bundle_signature_with<F>(
    packaged: bool,
    current_exe: Result<PathBuf, String>,
    staged_app: &Path,
    mut inspect: F,
) -> Result<(), String>
where
    F: FnMut(&Path) -> Result<CodesignInfo, String>,
{
    let staged_sig = inspect(staged_app)?;
    if !is_allowed_bundle_id(staged_sig.identifier.as_deref()) {
        return Err("bundle_identifier_mismatch".into());
    }
    let current_exe = current_exe.map_err(|e| format!("current_exe_failed: {e}"))?;
    match app_bundle_for_exe(&current_exe) {
        Some(current_app) => {
            let current_sig = inspect(&current_app).map_err(|e| format!("current_app_{e}"))?;
            if let Some(expected_team) = current_sig.team_id {
                if staged_sig.adhoc || staged_sig.team_id.as_deref() != Some(expected_team.as_str()) {
                    return Err("signing_team_mismatch".into());
                }
            } else if !current_sig.adhoc {
                return Err("current_app_signing_team_missing".into());
            }
            Ok(())
        }
        None if packaged => Err("current_app_bundle_unavailable".into()),
        None => Ok(()),
    }
}

#[cfg(not(target_os = "windows"))]
fn unregister_launch_services(app_path: &Path) {
    let lsregister = Path::new("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister");
    if lsregister.is_file() {
        let _ = Command::new(lsregister).args(["-u"]).arg(app_path).output();
    }
}

struct Inner {
    state: UpdateStage,
    checking: bool,
    downloading: bool,
    restarting: bool,
}

pub struct ShellUpdater {
    ctx: Ctx,
    lifecycle: Arc<dyn ports::Lifecycle>,
    feed: Option<FeedSource>,
    current_version: String,
    client: reqwest::Client,
    inner: Mutex<Inner>,
}

impl ShellUpdater {
    pub fn new(ctx: Ctx, lifecycle: Arc<dyn ports::Lifecycle>) -> Arc<Self> {
        let dev_feed = std::env::var("FLEET_DESKTOP_DEV_UPDATE_FEED").ok();
        let feed = FeedSource::resolve(&ctx.env, dev_feed.as_deref());
        let client = reqwest::Client::builder()
            .timeout(FEED_TIMEOUT)
            .build()
            .expect("reqwest client");

        let updater = Arc::new(Self {
            ctx,
            lifecycle,
            feed,
            current_version: env!("FLEET_DESKTOP_VERSION").to_owned(),
            client,
            inner: Mutex::new(Inner {
                state: UpdateStage::Idle,
                checking: false,
                downloading: false,
                restarting: false,
            }),
        });

        if updater.is_enabled() {
            let bg = updater.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    bg.check().await;
                    tokio::time::sleep(PERIODIC_CHECK_INTERVAL).await;
                }
            });
        }
        updater
    }

    pub fn is_enabled(&self) -> bool {
        self.feed.is_some()
    }

    pub fn state_json(&self) -> Option<Value> {
        if !self.is_enabled() {
            return None;
        }
        Some(self.inner.lock().state.to_bridge_json())
    }

    pub fn bootstrap_json(&self) -> Value {
        let state = self.inner.lock().state.to_bridge_json();
        json!({
            "enabled": self.is_enabled(),
            "state": state,
        })
    }

    fn publish(&self, next: UpdateStage) {
        let (payload, phase_changed) = {
            let mut s = self.inner.lock();
            if s.state == next {
                return;
            }
            let same_downloading = matches!(
                (&s.state, &next),
                (UpdateStage::Downloading { version: a, .. }, UpdateStage::Downloading { version: b, .. }) if a == b
            );
            s.state = next;
            (s.state.to_bridge_json(), !same_downloading)
        };
        self.ctx.bridge.emit("updates.stateChanged", payload, To::Audience);
        if phase_changed {
            self.ctx.hub.announce(Fact::UpdateChanged);
        }
    }

    async fn fetch_feed(&self) -> Result<Option<ResolvedRelease>, String> {
        let Some(feed) = &self.feed else { return Ok(None) };
        let yaml = match feed {
            FeedSource::Http { feed_url, .. } => {
                let resp = self
                    .client
                    .get(feed_url)
                    .timeout(FEED_TIMEOUT)
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                if resp.status().as_u16() == 404 {
                    // Missing feed file means no new version is published yet.
                    return Ok(None);
                }
                if !resp.status().is_success() {
                    return Err(format!("feed_http_{}", resp.status().as_u16()));
                }
                let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
                if bytes.len() > MAX_FEED_BYTES {
                    return Err("feed_too_large".into());
                }
                String::from_utf8_lossy(&bytes).into_owned()
            }
            FeedSource::LocalDir { feed_file, .. } => {
                if !feed_file.is_file() {
                    return Ok(None);
                }
                fs::read_to_string(feed_file).map_err(|e| e.to_string())?
            }
        };
        Ok(parse_feed_yaml(&yaml, feed, &self.current_version, std::env::consts::ARCH))
    }

    pub async fn check(self: &Arc<Self>) {
        if !self.is_enabled() {
            return;
        }
        {
            let mut s = self.inner.lock();
            if s.restarting || s.downloading || s.checking || matches!(s.state, UpdateStage::Downloading { .. }) {
                return;
            }
            s.checking = true;
        }

        let res = self.fetch_feed().await;

        let next_action = {
            let mut s = self.inner.lock();
            s.checking = false;
            if s.restarting || s.downloading {
                return;
            }
            match res {
                Err(err) => {
                    self.ctx.log.error(format!("shell update check failed: {err}"));
                    if matches!(s.state, UpdateStage::Ready { .. } | UpdateStage::Available { .. }) {
                        None
                    } else {
                        Some(Err(()))
                    }
                }
                Ok(latest) => match &s.state {
                    UpdateStage::Ready { version, .. } => {
                        if let Some(rel) = latest {
                            if is_newer_version(&rel.version, version) {
                                s.downloading = true;
                                Some(Ok(Some(rel)))
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    }
                    _ => Some(Ok(latest)),
                },
            }
        };

        match next_action {
            None => {}
            Some(Err(())) => self.publish(UpdateStage::Idle),
            Some(Ok(None)) => self.publish(UpdateStage::Idle),
            Some(Ok(Some(rel))) => {
                let is_auto_replace = self.inner.lock().downloading;
                if is_auto_replace {
                    self.download_target(rel).await;
                } else {
                    self.publish(UpdateStage::Available { version: rel.version });
                }
            }
        }
    }

    pub async fn download(self: &Arc<Self>) {
        if !self.is_enabled() {
            return;
        }
        let fallback_version = {
            let mut s = self.inner.lock();
            if s.restarting || s.downloading {
                return;
            }
            if !matches!(s.state, UpdateStage::Available { .. } | UpdateStage::Error { .. }) {
                return;
            }
            s.downloading = true;
            s.state.version().map(str::to_owned)
        };

        // Re-query feed at download time to ensure we download the latest release.
        let latest = match self.fetch_feed().await {
            Ok(rel) => rel,
            Err(err) => {
                self.ctx.log.error(format!("shell update check failed before download: {err}"));
                let mut s = self.inner.lock();
                s.downloading = false;
                let restarting = s.restarting;
                drop(s);
                if !restarting {
                    self.publish(UpdateStage::Error {
                        version: fallback_version,
                        failure: "download_failed".into(),
                    });
                }
                return;
            }
        };

        let Some(rel) = latest else {
            self.inner.lock().downloading = false;
            self.publish(UpdateStage::Idle);
            return;
        };

        self.download_target(rel).await;
    }

    async fn download_target(&self, rel: ResolvedRelease) {
        self.publish(UpdateStage::Downloading {
            version: rel.version.clone(),
            percent: 0,
        });

        let outcome = self.download_verify_and_stage(&rel).await;
        let restarting = {
            let mut s = self.inner.lock();
            s.downloading = false;
            s.restarting
        };
        if restarting {
            return;
        }

        match outcome {
            Ok(staged_app) => {
                self.publish(UpdateStage::Ready {
                    version: rel.version,
                    staged_app,
                });
            }
            Err(err) => {
                self.ctx.log.error(format!("shell update download failed: {err}"));
                self.publish(UpdateStage::Error {
                    version: Some(rel.version),
                    failure: "download_failed".into(),
                });
            }
        }
    }

    async fn download_verify_and_stage(&self, rel: &ResolvedRelease) -> Result<PathBuf, String> {
        let updates_dir = self.ctx.env.user_data.join("updates");
        fs::create_dir_all(&updates_dir).map_err(|e| e.to_string())?;
        let job_id = Uuid::new_v4().to_string();
        let archive_ext = if cfg!(target_os = "windows") { "exe" } else { "zip" };
        let archive_path = updates_dir.join(format!("staging-{job_id}.{archive_ext}"));
        let extract_dir = updates_dir.join(format!("extracted-{job_id}"));

        let cleanup_on_err = |err: String| -> Result<PathBuf, String> {
            let _ = fs::remove_file(&archive_path);
            let _ = fs::remove_dir_all(&extract_dir);
            Err(err)
        };

        // 1. Download archive bytes with progress reporting.
        let downloaded_bytes: Vec<u8> = if let Some(local_path) = rel.artifact_url.strip_prefix("file://") {
            let bytes = fs::read(local_path).map_err(|e| e.to_string())?;
            if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
                return cleanup_on_err("archive_too_large".into());
            }
            fs::write(&archive_path, &bytes).map_err(|e| e.to_string())?;
            self.publish(UpdateStage::Downloading { version: rel.version.clone(), percent: 100 });
            bytes
        } else {
            let resp = self
                .client
                .get(&rel.artifact_url)
                .timeout(DOWNLOAD_TIMEOUT)
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return cleanup_on_err(format!("download_http_{}", resp.status().as_u16()));
            }
            let total = resp.content_length().or(rel.size);
            if total.is_some_and(|t| t > MAX_ARCHIVE_BYTES) {
                return cleanup_on_err("archive_too_large".into());
            }
            let mut file = tokio::fs::File::create(&archive_path).await.map_err(|e| e.to_string())?;
            let mut all = Vec::new();
            let mut stream = resp.bytes_stream();
            let mut last_pct = 0u8;
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|e| e.to_string())?;
                if (all.len() + chunk.len()) as u64 > MAX_ARCHIVE_BYTES {
                    drop(file);
                    return cleanup_on_err("archive_too_large".into());
                }
                file.write_all(&chunk).await.map_err(|e| e.to_string())?;
                all.extend_from_slice(&chunk);
                if let Some(t) = total.filter(|&t| t > 0) {
                    let pct = ((all.len() as u128 * 100) / t as u128).min(100) as u8;
                    if pct != last_pct {
                        last_pct = pct;
                        self.publish(UpdateStage::Downloading { version: rel.version.clone(), percent: pct });
                    }
                }
            }
            file.flush().await.map_err(|e| e.to_string())?;
            all
        };

        // 2. Verify SHA-512 / SHA-256 hash off the async executor.
        let exp_sha512 = rel.sha512.clone();
        let exp_sha256 = rel.sha256.clone();
        let digest_ok = tokio::task::spawn_blocking(move || {
            verify_digest(&downloaded_bytes, exp_sha512.as_deref(), exp_sha256.as_deref())
        })
        .await
        .unwrap_or(false);
        if !digest_ok {
            return cleanup_on_err("hash_mismatch".into());
        }

        #[cfg(target_os = "windows")]
        {
            // Verify Authenticode publisher match if current executable is signed (off the async executor).
            let sig_path = archive_path.clone();
            let sig_res = tokio::task::spawn_blocking(move || verify_windows_installer_signature(&sig_path))
                .await
                .unwrap_or_else(|e| Err(format!("signature_check_join: {e}")));
            if let Err(err) = sig_res {
                return cleanup_on_err(err);
            }
            return Ok(archive_path);
        }

        #[cfg(not(target_os = "windows"))]
        {
            let packaged = self.ctx.env.packaged;
            let archive = archive_path.clone();
            let extract = extract_dir.clone();
            let stage_res = tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
                // 3. Extract zip with ditto and require exactly one `.app` bundle.
                fs::create_dir_all(&extract).map_err(|e| e.to_string())?;
                let ditto = Command::new("/usr/bin/ditto")
                    .args(["-x", "-k"])
                    .arg(&archive)
                    .arg(&extract)
                    .output()
                    .map_err(|e| e.to_string())?;
                let _ = fs::remove_file(&archive);
                if !ditto.status.success() {
                    return Err("ditto_extract_failed".into());
                }

                let staged_app = find_single_staged_app(&extract)?;
                let _ = read_bundle_executable(&staged_app)?;

                // 4. Verify codesign integrity, allowed bundle ID, and signing TeamIdentifier (fail-closed).
                let current_exe = std::env::current_exe().map_err(|e| e.to_string());
                verify_macos_bundle_signature_with(packaged, current_exe, &staged_app, inspect_codesign)?;

                // Keep LaunchServices clean of staged update bundles.
                unregister_launch_services(&staged_app);

                Ok(staged_app)
            })
            .await
            .unwrap_or_else(|e| Err(format!("macos_stage_join: {e}")));

            match stage_res {
                Ok(staged_app) => Ok(staged_app),
                Err(err) => cleanup_on_err(err),
            }
        }
    }

    pub async fn install(self: &Arc<Self>) {
        let staged_app = {
            let mut s = self.inner.lock();
            if s.restarting {
                return;
            }
            let staged = match &s.state {
                UpdateStage::Ready { staged_app, .. } => staged_app.clone(),
                _ => return,
            };
            s.restarting = true;
            staged
        };

        if let Err(err) = self.lifecycle.prepare_restart().await {
            self.ctx.log.error(format!("shell update restart prepare failed: {err}"));
            self.inner.lock().restarting = false;
            return;
        }

        #[cfg(target_os = "windows")]
        {
            if let Err(err) = spawn_windows_silent_installer(&staged_app) {
                self.ctx.log.error(format!("shell update installer spawn failed: {err}"));
                self.inner.lock().restarting = false;
                return;
            }
            self.ctx.app.exit(0);
            return;
        }

        #[cfg(not(target_os = "windows"))]
        {
            let target_app = std::env::current_exe()
                .ok()
                .and_then(|exe| app_bundle_for_exe(&exe))
                .or_else(|| {
                    if !self.ctx.env.packaged {
                        std::env::var("FLEET_DESKTOP_DEV_UPDATE_TARGET_APP")
                            .ok()
                            .map(PathBuf::from)
                            .filter(|p| p.is_absolute() && p.extension().is_some_and(|e| e == "app"))
                    } else {
                        None
                    }
                });

            if let Some(target) = target_app {
                let exec_name = match read_bundle_executable(&staged_app) {
                    Ok(name) => name,
                    Err(err) => {
                        self.ctx.log.error(format!("shell update executable lookup failed: {err}"));
                        self.inner.lock().restarting = false;
                        return;
                    }
                };
                if let Err(err) = spawn_atomic_app_swap(&staged_app, &target, &exec_name, self.ctx.env.packaged) {
                    self.ctx.log.error(format!("shell update swap spawn failed: {err}"));
                    self.inner.lock().restarting = false;
                    return;
                }
            }
            self.ctx.app.exit(0);
        }
    }

    pub fn command(self: &Arc<Self>, cmd: &str) {
        let this = self.clone();
        match cmd {
            "check" => {
                tauri::async_runtime::spawn(async move { this.check().await; });
            }
            "download" => {
                tauri::async_runtime::spawn(async move { this.download().await; });
            }
            "install" | "restart" => {
                tauri::async_runtime::spawn(async move { this.install().await; });
            }
            _ => {}
        }
    }
}

#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthenticodeStatus {
    NotSigned,
    Valid { thumbprint: String },
    Other(String),
}

#[cfg(any(target_os = "windows", test))]
pub fn parse_authenticode_output(stdout: &str) -> Result<AuthenticodeStatus, String> {
    let mut status: Option<&str> = None;
    let mut thumb: Option<&str> = None;
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("STATUS=") {
            status = Some(rest.trim());
        } else if let Some(rest) = trimmed.strip_prefix("THUMB=") {
            let v = rest.trim();
            if !v.is_empty() {
                thumb = Some(v);
            }
        }
    }
    let Some(status) = status.filter(|s| !s.is_empty()) else {
        return Err("authenticode_status_missing".into());
    };
    match status {
        "NotSigned" => Ok(AuthenticodeStatus::NotSigned),
        "Valid" => match thumb {
            Some(t) => Ok(AuthenticodeStatus::Valid { thumbprint: t.to_owned() }),
            None => Err("authenticode_thumbprint_missing".into()),
        },
        other => Ok(AuthenticodeStatus::Other(other.to_owned())),
    }
}

#[cfg(target_os = "windows")]
fn inspect_authenticode(path: &Path) -> Result<AuthenticodeStatus, String> {
    use std::os::windows::process::CommandExt;
    let escaped = path.to_string_lossy().replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference = 'Stop'; $s = Get-AuthenticodeSignature -LiteralPath '{escaped}'; Write-Output ('STATUS=' + $s.Status); if ($s.SignerCertificate) {{ Write-Output ('THUMB=' + $s.SignerCertificate.Thumbprint) }}"
    );
    let out = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .stdin(std::process::Stdio::null())
        .creation_flags(0x0800_0000)
        .output()
        .map_err(|e| format!("authenticode_exec_failed: {e}"))?;
    if !out.status.success() {
        return Err(format!("authenticode_exit_{}", out.status.code().unwrap_or(-1)));
    }
    parse_authenticode_output(&String::from_utf8_lossy(&out.stdout))
}

#[cfg(any(target_os = "windows", test))]
fn verify_windows_installer_signature_with<F>(
    current_exe: Result<PathBuf, String>,
    installer_path: &Path,
    mut inspect: F,
) -> Result<(), String>
where
    F: FnMut(&Path) -> Result<AuthenticodeStatus, String>,
{
    let current_exe = current_exe.map_err(|e| format!("current_exe_failed: {e}"))?;
    let current_sig = inspect(&current_exe).map_err(|e| format!("current_app_{e}"))?;
    match current_sig {
        AuthenticodeStatus::NotSigned => {
            // Current executable is confirmed unsigned (dev/local build); SHA-512/SHA-256 verification already succeeded.
            Ok(())
        }
        AuthenticodeStatus::Valid { thumbprint: expected_thumb } => match inspect(installer_path)? {
            AuthenticodeStatus::Valid { thumbprint: actual }
                if actual.eq_ignore_ascii_case(&expected_thumb) =>
            {
                Ok(())
            }
            AuthenticodeStatus::Valid { .. } => Err("authenticode_signer_mismatch".into()),
            AuthenticodeStatus::NotSigned => Err("installer_not_signed".into()),
            AuthenticodeStatus::Other(status) => Err(format!("installer_authenticode_{status}")),
        },
        AuthenticodeStatus::Other(status) => Err(format!("current_app_authenticode_{status}")),
    }
}

#[cfg(target_os = "windows")]
fn verify_windows_installer_signature(installer_path: &Path) -> Result<(), String> {
    let current_exe = std::env::current_exe().map_err(|e| e.to_string());
    verify_windows_installer_signature_with(current_exe, installer_path, inspect_authenticode)
}

#[cfg(target_os = "windows")]
fn spawn_windows_silent_installer(installer_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    Command::new(installer_path)
        .args(["/S", "--force-run"])
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Spawns a detached shell helper that waits for this PID to exit, atomically swaps
/// `staged_app` into `target_app` (rolling back on failure), and relaunches the app's
/// `CFBundleExecutable`.
#[cfg(not(target_os = "windows"))]
fn spawn_atomic_app_swap(
    staged_app: &Path,
    target_app: &Path,
    executable_name: &str,
    relaunch_open: bool,
) -> Result<(), String> {
    let pid = std::process::id();
    let backup = target_app.with_extension("app.updating-old");
    let relaunch_cmd = if relaunch_open {
        // Relaunch binary directly (using CFBundleExecutable from Info.plist) to avoid altering LaunchServices registrations unexpectedly.
        "\"$TARGET/Contents/MacOS/$EXEC_NAME\" >/dev/null 2>&1 &".to_owned()
    } else {
        ":".to_owned()
    };
    let script = format!(
        r#"
PID="$1"
TARGET="$2"
STAGED="$3"
BACKUP="$4"
EXEC_NAME="$5"
i=0
while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.1
  i=$((i + 1))
done
rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$STAGED" "$TARGET"; then
    rm -rf "$BACKUP"
    {relaunch_cmd}
  else
    mv "$BACKUP" "$TARGET"
  fi
fi
"#
    );
    Command::new("/bin/sh")
        .args(["-c", &script, "fleet-update-swap", &pid.to_string()])
        .arg(target_app)
        .arg(staged_app)
        .arg(backup)
        .arg(executable_name)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_electron_feed_and_resolves_newer_feed() {
        assert!(FeedSource::parse_feed_spec("https://example.com/latest-mac.yml").is_none());
        assert!(FeedSource::parse_feed_spec("https://example.com/latest.yml").is_none());
        let http = FeedSource::parse_feed_spec("https://example.com/releases").unwrap();
        let expected = format!("https://example.com/releases/{FEED_FILENAME}");
        match &http {
            FeedSource::Http { feed_url, .. } => assert_eq!(feed_url, &expected),
            _ => panic!("expected http"),
        }
    }

    #[test]
    fn parses_yaml_verifies_hash_and_codesign_output() {
        let feed = FeedSource::parse_feed_spec("https://example.com/releases").unwrap();
        let payload = b"test-archive-bytes";
        let sha512_b64 = base64::engine::general_purpose::STANDARD.encode(Sha512::digest(payload));
        let artifact = if cfg!(target_os = "windows") {
            "Fleet-Desktop-0.95.0-win-x64.exe"
        } else {
            "Fleet-Desktop-0.95.0-mac-arm64.zip"
        };
        let yaml = format!(
            "version: 0.95.0\nfiles:\n  - url: {artifact}\n    sha512: {sha512_b64}\n    size: 18\n"
        );
        let rel = parse_feed_yaml(&yaml, &feed, "0.94.0", "aarch64").unwrap();
        assert_eq!(rel.version, "0.95.0");
        assert_eq!(rel.artifact_url, format!("https://example.com/releases/{artifact}"));
        assert!(verify_digest(payload, rel.sha512.as_deref(), rel.sha256.as_deref()));
        assert!(!verify_digest(b"tampered", rel.sha512.as_deref(), rel.sha256.as_deref()));
        assert!(parse_feed_yaml(&yaml, &feed, "0.95.0", "aarch64").is_none());

        let sig = parse_codesign_dvv(
            "Identifier=com.dotobokuri.fleet-desktop\nAuthority=Apple Development: Test\nTeamIdentifier=8TJ9GTYF8J\n",
        );
        assert_eq!(sig.identifier.as_deref(), Some(BUNDLE_ID));
        assert_eq!(sig.team_id.as_deref(), Some("8TJ9GTYF8J"));
        assert!(!sig.adhoc);
    }

    #[test]
    fn windows_signature_verification_fails_closed_unless_confirmed_not_signed() {
        assert_eq!(parse_authenticode_output("STATUS=NotSigned\n"), Ok(AuthenticodeStatus::NotSigned));
        assert_eq!(
            parse_authenticode_output("STATUS=Valid\nTHUMB=AABBCC\n"),
            Ok(AuthenticodeStatus::Valid { thumbprint: "AABBCC".into() }),
        );
        assert_eq!(
            parse_authenticode_output("STATUS=HashMismatch\n"),
            Ok(AuthenticodeStatus::Other("HashMismatch".into())),
        );
        assert!(parse_authenticode_output("").is_err());
        assert!(parse_authenticode_output("STATUS=Valid\n").is_err());

        let cur = PathBuf::from("C:\\app\\Fleet.exe");
        let inst = PathBuf::from("C:\\tmp\\staging.exe");

        // Confirmed NotSigned proceeds on hash verification alone.
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |_| {
            Ok(AuthenticodeStatus::NotSigned)
        })
        .is_ok());

        // Valid requires installer to be Valid with matching thumbprint.
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |_| {
            Ok(AuthenticodeStatus::Valid { thumbprint: "aabb".into() })
        })
        .is_ok());
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |p| {
            if p == cur.as_path() {
                Ok(AuthenticodeStatus::Valid { thumbprint: "AABB".into() })
            } else {
                Ok(AuthenticodeStatus::Valid { thumbprint: "CCDD".into() })
            }
        })
        .is_err());
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |p| {
            if p == cur.as_path() {
                Ok(AuthenticodeStatus::Valid { thumbprint: "AABB".into() })
            } else {
                Ok(AuthenticodeStatus::NotSigned)
            }
        })
        .is_err());

        // Broken status, query failure, or missing current_exe all fail closed.
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |_| {
            Ok(AuthenticodeStatus::Other("HashMismatch".into()))
        })
        .is_err());
        assert!(verify_windows_installer_signature_with(Ok(cur.clone()), &inst, |_| {
            Err("authenticode_exec_failed".into())
        })
        .is_err());
        assert!(verify_windows_installer_signature_with(Err("no_exe".into()), &inst, |_| {
            Ok(AuthenticodeStatus::NotSigned)
        })
        .is_err());
    }

    #[test]
    fn macos_signature_verification_allows_both_ids_rejects_others_and_enforces_team() {
        let cur_exe = PathBuf::from("/Applications/Fleet.app/Contents/MacOS/Fleet");
        let staged = PathBuf::from("/tmp/staged/Fleet.app");
        let team_sig = |id: &str, team: &str| CodesignInfo {
            identifier: Some(id.into()),
            team_id: Some(team.into()),
            adhoc: false,
        };
        let adhoc_sig = |id: &str| CodesignInfo {
            identifier: Some(id.into()),
            team_id: None,
            adhoc: true,
        };

        // Both BUNDLE_ID and ELECTRON_BUNDLE_ID pass when TeamIdentifier matches.
        assert!(verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |_| {
            Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
        })
        .is_ok());
        assert!(verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
            Ok(if p == staged.as_path() {
                team_sig(ELECTRON_BUNDLE_ID, "8TJ9GTYF8J")
            } else {
                team_sig(BUNDLE_ID, "8TJ9GTYF8J")
            })
        })
        .is_ok());

        // Unrecognized bundle ID is rejected even with matching TeamIdentifier.
        assert_eq!(
            verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
                Ok(if p == staged.as_path() {
                    team_sig("com.example.untrusted", "8TJ9GTYF8J")
                } else {
                    team_sig(BUNDLE_ID, "8TJ9GTYF8J")
                })
            }),
            Err("bundle_identifier_mismatch".into()),
        );

        // Different TeamIdentifier is rejected for both allowed IDs.
        assert_eq!(
            verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
                Ok(if p == staged.as_path() {
                    team_sig(BUNDLE_ID, "OTHERTEAM1")
                } else {
                    team_sig(BUNDLE_ID, "8TJ9GTYF8J")
                })
            }),
            Err("signing_team_mismatch".into()),
        );
        assert_eq!(
            verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
                Ok(if p == staged.as_path() {
                    team_sig(ELECTRON_BUNDLE_ID, "OTHERTEAM1")
                } else {
                    team_sig(BUNDLE_ID, "8TJ9GTYF8J")
                })
            }),
            Err("signing_team_mismatch".into()),
        );
        assert_eq!(
            verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
                Ok(if p == staged.as_path() {
                    adhoc_sig(BUNDLE_ID)
                } else {
                    team_sig(BUNDLE_ID, "8TJ9GTYF8J")
                })
            }),
            Err("signing_team_mismatch".into()),
        );

        // Inspecting current app failing or returning non-adhoc missing team fails closed.
        assert!(verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
            if p == staged.as_path() {
                Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
            } else {
                Err("codesign_verify_failed".into())
            }
        })
        .is_err());
        assert!(verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |p| {
            if p == staged.as_path() {
                Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
            } else {
                Ok(CodesignInfo { identifier: Some(BUNDLE_ID.into()), team_id: None, adhoc: false })
            }
        })
        .is_err());

        // Confirmed adhoc current app allows valid allowed-ID staged bundle.
        assert!(verify_macos_bundle_signature_with(true, Ok(cur_exe.clone()), &staged, |_| {
            Ok(adhoc_sig(ELECTRON_BUNDLE_ID))
        })
        .is_ok());

        // Packaged app outside a .app bundle or missing current_exe fails closed; unpackaged dev binary allowed.
        let dev_exe = PathBuf::from("/work/target/debug/fleet-desktop-newer");
        assert!(verify_macos_bundle_signature_with(true, Ok(dev_exe.clone()), &staged, |_| {
            Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
        })
        .is_err());
        assert!(verify_macos_bundle_signature_with(false, Ok(dev_exe), &staged, |_| {
            Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
        })
        .is_ok());
        assert!(verify_macos_bundle_signature_with(false, Err("no_exe".into()), &staged, |_| {
            Ok(team_sig(BUNDLE_ID, "8TJ9GTYF8J"))
        })
        .is_err());
    }

    #[test]
    fn staged_app_lookup_requires_exactly_one_app_bundle() {
        let root = std::env::temp_dir().join(format!("fleet-updater-apps-{}", Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();

        // Zero .app directories -> error.
        fs::create_dir_all(root.join("__MACOSX")).unwrap();
        assert_eq!(find_single_staged_app(&root), Err("staged_app_missing".into()));

        // Exactly one .app directory (even with a renamed bundle name) -> Ok.
        let console_app = root.join("Fleet Console.app");
        fs::create_dir_all(&console_app).unwrap();
        assert_eq!(find_single_staged_app(&root), Ok(console_app.clone()));

        // Two .app directories -> rejected.
        let fleet_app = root.join("Fleet.app");
        fs::create_dir_all(&fleet_app).unwrap();
        assert_eq!(find_single_staged_app(&root), Err("multiple_staged_apps".into()));

        let _ = fs::remove_dir_all(&root);
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn reads_bundle_executable_from_info_plist() {
        let root = std::env::temp_dir().join(format!("fleet-updater-plist-{}", Uuid::new_v4()));
        let app = root.join("Fleet Console.app");
        fs::create_dir_all(app.join("Contents/MacOS")).unwrap();
        fs::write(app.join("Contents/MacOS/Fleet Console"), b"bin").unwrap();
        fs::write(
            app.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Fleet Console</string>
</dict></plist>"#,
        )
        .unwrap();
        assert_eq!(read_bundle_executable(&app), Ok("Fleet Console".into()));

        // Rejects path traversal in CFBundleExecutable.
        fs::write(
            app.join("Contents/Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>../evil</string>
</dict></plist>"#,
        )
        .unwrap();
        assert_eq!(read_bundle_executable(&app), Err("invalid_bundle_executable".into()));

        let _ = fs::remove_dir_all(&root);
    }
}
