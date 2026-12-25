//! Windows-side verified runtime procurement helpers for WSL Consoles:
//! Node archive download + SHA-256 verification, Console tarball metadata inspection (in-process,
//! never executing package code), candidate digest verification, and Console release target lookup.

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use flate2::read::GzDecoder;
use futures_util::StreamExt;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tar::Archive;

use crate::core::{env::DesktopEnv, BoxFuture};
use super::super::runtime::{
    check_console_release, download_verified_console_tarball, select_packaged_console_procurement,
    NodeRuntimeManifest, NodeRuntimeTarget, PackagedConsoleProcurement, CONSOLE_PACKAGE_NAME,
    CONSOLE_UPDATE_CAPABILITY, DEFAULT_RELEASE_CHECK_TIMEOUT_MS,
};

const MAX_PACKAGE_JSON_BYTES: u64 = 1024 * 1024;
const NODE_ARCHIVE_DOWNLOAD_TIMEOUT_SECS: u64 = 300;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelegatedArtifact {
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslTarballMeta {
    pub version: String,
    pub capable: bool,
}

pub type TarballFetcher = Arc<dyn Fn(Option<PathBuf>) -> BoxFuture<Result<PathBuf, String>> + Send + Sync>;

#[derive(Clone)]
pub struct WslConsoleTarget {
    pub version: String,
    pub tarball: TarballFetcher,
}

pub type ConsoleTargetResolver = Arc<dyn Fn() -> BoxFuture<Result<WslConsoleTarget, String>> + Send + Sync>;
pub type CandidateVerifier = Arc<
    dyn Fn(PathBuf, String, Option<DelegatedArtifact>) -> BoxFuture<Result<(), String>>
        + Send
        + Sync,
>;

/// Validates a console version string (`^\d+\.\d+\.\d+(?:-exp\.\d+)?$`).
pub fn is_valid_wsl_console_version(version: &str) -> bool {
    let (base, exp) = match version.split_once("-exp.") {
        Some((b, e)) => (b, Some(e)),
        None => (version, None),
    };
    let mut parts = base.split('.');
    for _ in 0..3 {
        let Some(p) = parts.next() else {
            return false;
        };
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    if parts.next().is_some() {
        return false;
    }
    if let Some(e) = exp {
        if e.is_empty() || !e.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    true
}

/// Reads `package/package.json` from a `.tgz` Console tarball on the host without executing any code.
pub async fn read_console_tarball_meta(file: &Path) -> Result<WslTarballMeta, String> {
    let path = file.to_path_buf();
    tokio::task::spawn_blocking(move || read_console_tarball_meta_sync(&path))
        .await
        .map_err(|_| "wsl_console_tarball_invalid".to_string())?
}

pub fn read_console_tarball_meta_sync(file: &Path) -> Result<WslTarballMeta, String> {
    let f = File::open(file).map_err(|_| "wsl_console_tarball_invalid".to_string())?;
    let gz = GzDecoder::new(f);
    let mut archive = Archive::new(gz);
    let entries = archive
        .entries()
        .map_err(|_| "wsl_console_tarball_invalid".to_string())?;
    for entry in entries {
        let entry = entry.map_err(|_| "wsl_console_tarball_invalid".to_string())?;
        let raw_path = entry
            .path()
            .map_err(|_| "wsl_console_tarball_invalid".to_string())?;
        let normalized = raw_path.to_string_lossy().replace('\\', "/");
        if normalized == "package/package.json" || normalized == "./package/package.json" {
            if entry.size() > MAX_PACKAGE_JSON_BYTES {
                return Err("wsl_console_tarball_invalid".into());
            }
            let mut text = String::new();
            entry
                .take(MAX_PACKAGE_JSON_BYTES + 1)
                .read_to_string(&mut text)
                .map_err(|_| "wsl_console_tarball_invalid".to_string())?;
            let meta: Value = serde_json::from_str(&text)
                .map_err(|_| "wsl_console_tarball_invalid".to_string())?;
            let name = meta.get("name").and_then(Value::as_str);
            let version = meta.get("version").and_then(Value::as_str);
            if name != Some(CONSOLE_PACKAGE_NAME) {
                return Err("wsl_console_tarball_invalid".into());
            }
            let Some(version) = version.filter(|v| is_valid_wsl_console_version(v)) else {
                return Err("wsl_console_tarball_invalid".into());
            };
            let capable = meta
                .get("fleetConsoleCapabilities")
                .and_then(Value::as_array)
                .is_some_and(|arr| {
                    arr.iter()
                        .any(|v| v.as_str() == Some(CONSOLE_UPDATE_CAPABILITY))
                });
            return Ok(WslTarballMeta {
                version: version.to_string(),
                capable,
            });
        }
    }
    Err("wsl_console_tarball_invalid".into())
}

/// Verifies a staged Console tarball's optional delegated digest/size and its `package/package.json`.
pub async fn verify_wsl_candidate_tarball(
    file: &Path,
    expected_version: &str,
    artifact: Option<&DelegatedArtifact>,
) -> Result<(), String> {
    if let Some(expected) = artifact {
        let path = file.to_path_buf();
        let expected_size = expected.size;
        let expected_sha = expected.sha256.to_ascii_lowercase();
        let ok = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let meta = fs::metadata(&path).map_err(|_| "checksum_mismatch".to_string())?;
            if meta.len() != expected_size {
                return Ok(false);
            }
            let mut f = File::open(&path).map_err(|_| "checksum_mismatch".to_string())?;
            let mut hasher = Sha256::new();
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = f.read(&mut buf).map_err(|_| "checksum_mismatch".to_string())?;
                if n == 0 {
                    break;
                }
                hasher.update(&buf[..n]);
            }
            Ok(hex::encode(hasher.finalize()) == expected_sha)
        })
        .await
        .map_err(|_| "checksum_mismatch".to_string())??;
        if !ok {
            return Err("checksum_mismatch".into());
        }
    }
    let meta = read_console_tarball_meta(file).await?;
    if meta.version != expected_version || !meta.capable {
        return Err("target_changed".into());
    }
    Ok(())
}

/// Downloads and SHA-256 verifies a Linux Node archive on the Windows host before transfer into WSL.
pub async fn download_verified_node_archive(
    directory: &Path,
    manifest: &NodeRuntimeManifest,
    target: &NodeRuntimeTarget,
) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|e| format!("node_runtime_download_failed: {e}"))?;
    let archive_path = directory.join(&target.archive);
    let partial_path = directory.join(format!("{}.partial", target.archive));
    let _ = fs::remove_file(&partial_path);

    let url = format!("{}/{}", manifest.source.trim_end_matches('/'), target.archive);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(NODE_ARCHIVE_DOWNLOAD_TIMEOUT_SECS))
        .build()
        .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "node_runtime_download_failed: {}",
            resp.status().as_u16()
        ));
    }

    let mut hasher = Sha256::new();
    let mut file =
        File::create(&partial_path).map_err(|e| format!("node_runtime_download_failed: {e}"))?;
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = match chunk {
            Ok(c) => c,
            Err(err) => {
                drop(file);
                let _ = fs::remove_file(&partial_path);
                return Err(format!("node_runtime_download_failed: {err}"));
            }
        };
        hasher.update(&chunk);
        if let Err(err) = file.write_all(&chunk) {
            drop(file);
            let _ = fs::remove_file(&partial_path);
            return Err(format!("node_runtime_download_failed: {err}"));
        }
    }
    drop(file);

    let digest = hex::encode(hasher.finalize());
    if digest != target.sha256 {
        let _ = fs::remove_file(&partial_path);
        return Err("node_runtime_checksum_mismatch".into());
    }
    if archive_path.exists() {
        let _ = fs::remove_file(&archive_path);
    }
    fs::rename(&partial_path, &archive_path)
        .map_err(|e| format!("node_runtime_download_failed: {e}"))?;
    Ok(archive_path)
}

/// Parses `FLEET_DESKTOP_WSL_CONSOLE_ENV` JSON object (string values only) for development runs.
pub fn read_development_wsl_environment(raw: Option<&str>) -> HashMap<String, String> {
    let Some(raw) = raw else {
        return HashMap::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return HashMap::new();
    };
    map.into_iter()
        .filter_map(|(k, v)| v.as_str().map(|s| (k, s.to_string())))
        .collect()
}

/// Builds the default Console release target resolver matching `runtime/fleet-desktop/src/main.ts`:
/// - Packaged: latest GitHub Release via `check_console_release("")` + verified download.
/// - Development / test bundle: local tarball path from `FLEET_DESKTOP_WSL_CONSOLE_TARBALL`.
pub fn default_console_target_resolver(
    env: Arc<DesktopEnv>,
    cache_directory: PathBuf,
) -> ConsoleTargetResolver {
    Arc::new(move || {
        let env = env.clone();
        let cache_dir = cache_directory.clone();
        Box::pin(async move {
            if !env.packaged {
                let raw = std::env::var("FLEET_DESKTOP_WSL_CONSOLE_TARBALL")
                    .map_err(|_| "wsl_console_tarball_unset".to_string())?;
                let local = PathBuf::from(raw.trim());
                if raw.trim().is_empty() || !local.is_absolute() {
                    return Err("wsl_console_tarball_unset".into());
                }
                let meta = read_console_tarball_meta(&local).await?;
                let local_for_fetch = local.clone();
                let tarball: TarballFetcher = Arc::new(move |dir_opt| {
                    let src = local_for_fetch.clone();
                    Box::pin(async move {
                        match dir_opt {
                            None => Ok(src),
                            Some(dir) => {
                                fs::create_dir_all(&dir)
                                    .map_err(|e| format!("wsl_tarball_copy_failed: {e}"))?;
                                let dest = dir.join("console.tgz");
                                tokio::fs::copy(&src, &dest)
                                    .await
                                    .map_err(|e| format!("wsl_tarball_copy_failed: {e}"))?;
                                Ok(dest)
                            }
                        }
                    })
                });
                return Ok(WslConsoleTarget {
                    version: meta.version,
                    tarball,
                });
            }

            let check = check_console_release("", DEFAULT_RELEASE_CHECK_TIMEOUT_MS).await;
            let PackagedConsoleProcurement::Install(release) =
                select_packaged_console_procurement(check, None)
            else {
                return Err("console_release_unavailable".into());
            };
            let version = release.version.clone();
            let tarball: TarballFetcher = Arc::new(move |dir_opt| {
                let release = release.clone();
                let dir = dir_opt.unwrap_or_else(|| cache_dir.clone());
                Box::pin(async move { download_verified_console_tarball(&release, &dir).await })
            });
            Ok(WslConsoleTarget { version, tarball })
        })
    })
}

pub fn default_candidate_verifier() -> CandidateVerifier {
    Arc::new(|file, version, artifact| {
        Box::pin(async move { verify_wsl_candidate_tarball(&file, &version, artifact.as_ref()).await })
    })
}
