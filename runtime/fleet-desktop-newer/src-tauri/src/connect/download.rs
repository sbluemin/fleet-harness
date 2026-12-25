//! Download policy, native macOS Save dialog (`NSSavePanel`), atomic temporary-file staging,
//! and custom-scheme (`fleet-desktop://app/...`) streaming downloads for Fleet documents.
//!
//! Why custom-scheme downloads run through Rust:
//! - WebKit's `WKDownload` handles `blob:` and `data:` natively (via `decide` -> temp file ->
//!   `finished` -> atomic rename).
//! - Apple's `WKDownload` (NSURLSession) rejects custom `WKURLSchemeHandler` schemes
//!   (`fleet-desktop://app/...`) with `NSURLErrorUnsupportedURL` before calling `decide`.
//! - When `finished(caller, url, false)` fires with no pending `WKDownload` entry for an allowed
//!   `fleet-desktop://app/...` URL (either `/s/<id>/api/v1/…` or a bundled static file),
//!   `DownloadManager` streams it directly through `ConnectionRelay` / contained static files
//!   into a sibling `.fleet-download-*.tmp` file and atomically renames on clean completion.
//!
//! Safety guarantees:
//! - Never deletes an existing chosen file before download completion: a failed/interrupted
//!   download removes only the `.tmp` file and leaves the original file untouched.
//! - Active `.tmp` files are tracked in `user_data/pending-downloads.json` and cleaned up on
//!   both graceful shutdown and next startup after an abrupt crash.
//! - `FLEET_E2E_DESKTOP_DOWNLOAD_DIR` (and `FLEET_E2E_DESKTOP_DOWNLOAD_OVERWRITE=1`) are strictly
//!   ignored in packaged builds (`packaged == true`).

use std::{
    collections::{HashMap, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};

use http_body_util::BodyExt;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use url::Url;

use crate::core::{
    bridge::Caller,
    log::Logger,
    types::Role,
    webhost::DownloadHandler,
};

use super::{
    app_scheme::{
        is_desktop_app_origin, parse_relay_request_url, DESKTOP_APP_HOST, DESKTOP_APP_SCHEME,
    },
    fs_util::{
        has_reparse_component_inside_root, has_unsafe_path_prefix, is_canonical_contained,
        is_symlink_or_junction, replace_file_atomic, resolve_lexically_contained,
        write_atomic_file,
    },
    relay::ConnectionRelay,
};

const TEMP_PREFIX: &str = ".fleet-download-";
const TEMP_SUFFIX: &str = ".tmp";
const PENDING_LEDGER_FILENAME: &str = "pending-downloads.json";

/// Returns `true` if a Fleet document with `role` is permitted to download `url`.
pub fn is_allowed_download_url(role: Role, url: &Url) -> bool {
    if !matches!(role, Role::Main | Role::CompanionChat) {
        return false;
    }
    match url.scheme() {
        "data" => true,
        "blob" => {
            let inner = url.path();
            inner.starts_with(&format!("{DESKTOP_APP_SCHEME}://{DESKTOP_APP_HOST}/"))
                && is_desktop_app_origin(inner)
        }
        DESKTOP_APP_SCHEME => {
            let raw = url.as_str();
            if !is_desktop_app_origin(raw) {
                return false;
            }
            let path = url.path();
            if path == "/s" || path.starts_with("/s/") {
                parse_relay_request_url(raw).is_some()
            } else {
                !path.starts_with("/__fleet/") && !path.starts_with("/__frame/")
            }
        }
        _ => false,
    }
}

pub fn sanitize_suggested_filename(raw: &str) -> String {
    #[cfg(windows)]
    {
        super::fs_util::sanitize_windows_filename(raw)
    }
    #[cfg(not(windows))]
    {
        let base = raw
            .replace('\\', "/")
            .rsplit('/')
            .next()
            .unwrap_or("")
            .trim()
            .chars()
            .filter(|&c| {
                let cp = c as u32;
                cp > 0x1f && cp != 0x7f
            })
            .collect::<String>();
        if base.is_empty() || base == "." || base == ".." {
            "download".to_owned()
        } else {
            base
        }
    }
}

/// Extracts a safe filename from a `Content-Disposition` header, preferring RFC 5987 `filename*`.
pub fn extract_filename_from_content_disposition(raw: &str) -> Option<String> {
    let mut ext_name: Option<String> = None;
    let mut legacy_name: Option<String> = None;

    for part in split_cd_params(raw).into_iter().skip(1) {
        let Some(eq) = part.find('=') else { continue };
        if eq == 0 {
            continue;
        }
        let name = part[..eq].trim().to_ascii_lowercase();
        let val = part[eq + 1..].trim();
        if name == "filename*" {
            let mut segs = val.splitn(3, '\'');
            if let (Some(_charset), Some(_lang), Some(encoded)) =
                (segs.next(), segs.next(), segs.next())
            {
                if let Ok(decoded) = percent_encoding::percent_decode_str(encoded).decode_utf8() {
                    let clean = sanitize_suggested_filename(&decoded);
                    if clean != "download" {
                        ext_name = Some(clean);
                    }
                }
            }
        } else if name == "filename" {
            let unquoted = if let Some(inner) = val.strip_prefix('"').and_then(|s| s.strip_suffix('"'))
            {
                let mut out = String::with_capacity(inner.len());
                let mut chars = inner.chars();
                while let Some(c) = chars.next() {
                    if c == '\\' {
                        if let Some(n) = chars.next() {
                            out.push(n);
                        }
                    } else {
                        out.push(c);
                    }
                }
                out
            } else {
                val.to_owned()
            };
            let clean = sanitize_suggested_filename(&unquoted);
            if clean != "download" {
                legacy_name = Some(clean);
            }
        }
    }

    ext_name.or(legacy_name)
}

fn split_cd_params(raw: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;
    let mut escaped = false;
    for ch in raw.chars() {
        if escaped {
            current.push(ch);
            escaped = false;
            continue;
        }
        if in_quotes && ch == '\\' {
            current.push(ch);
            escaped = true;
            continue;
        }
        if ch == '"' {
            in_quotes = !in_quotes;
            current.push(ch);
            continue;
        }
        if ch == ';' && !in_quotes {
            let t = current.trim();
            if !t.is_empty() {
                parts.push(t.to_owned());
            }
            current.clear();
            continue;
        }
        current.push(ch);
    }
    let t = current.trim();
    if !t.is_empty() {
        parts.push(t.to_owned());
    }
    parts
}

#[derive(Debug, Clone)]
struct PendingDownload {
    temp_path: PathBuf,
    final_path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct PendingLedgerFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    temps: Vec<String>,
}

pub struct DownloadManager {
    packaged: bool,
    screen_root: PathBuf,
    relay: Arc<ConnectionRelay>,
    ledger_path: PathBuf,
    log: Logger,
    next_seq: AtomicU64,
    pending: Mutex<HashMap<(String, String), VecDeque<PendingDownload>>>,
    /// Tracks `fleet-desktop://` downloads that already passed through `decide()` and were
    /// canceled by the user (or blocked), so WebView2's subsequent `Finished(..., false)` event
    /// does not re-trigger the Rust fallback save dialog.
    decided_cancelled: Mutex<HashMap<(String, String), usize>>,
    /// Tracks active Rust-managed custom-scheme temp files for ledger/shutdown cleanup.
    active_rust_temps: Mutex<HashMap<u64, PathBuf>>,
    ledger_lock: Mutex<()>,
}

impl DownloadManager {
    pub fn new(
        packaged: bool,
        user_data: &Path,
        screen_root: PathBuf,
        relay: Arc<ConnectionRelay>,
        log: Logger,
    ) -> Arc<Self> {
        let ledger_path = user_data.join(PENDING_LEDGER_FILENAME);
        cleanup_orphaned_temps_from_ledger(&ledger_path, &log);
        Arc::new(Self {
            packaged,
            screen_root,
            relay,
            ledger_path,
            log,
            next_seq: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            decided_cancelled: Mutex::new(HashMap::new()),
            active_rust_temps: Mutex::new(HashMap::new()),
            ledger_lock: Mutex::new(()),
        })
    }

    /// Removes any in-flight temporary download files on graceful shutdown.
    pub fn cleanup_pending(&self) {
        let mut temps: Vec<PathBuf> = {
            let mut map = self.pending.lock();
            map.drain()
                .flat_map(|(_, q)| q.into_iter().map(|p| p.temp_path))
                .collect()
        };
        self.decided_cancelled.lock().clear();
        {
            let mut rust_temps = self.active_rust_temps.lock();
            temps.extend(rust_temps.drain().map(|(_, p)| p));
        }
        for temp in temps {
            remove_temp_file_safely(&temp);
        }
        let _ = fs::remove_file(&self.ledger_path);
    }

    fn make_sibling_temp_path(&self, final_path: &Path) -> Option<PathBuf> {
        let parent = final_path.parent()?;
        let pid = std::process::id();
        for _ in 0..32 {
            let seq = self.next_seq.fetch_add(1, Ordering::Relaxed);
            let tag = &uuid::Uuid::new_v4().simple().to_string()[..8];
            let candidate = parent.join(format!("{TEMP_PREFIX}{pid}-{seq}-{tag}{TEMP_SUFFIX}"));
            if !candidate.exists() {
                return Some(candidate);
            }
        }
        None
    }

    fn persist_ledger(&self) {
        let _ledger_guard = self.ledger_lock.lock();
        let mut temps: Vec<String> = self
            .pending
            .lock()
            .values()
            .flat_map(|q| q.iter().map(|p| p.temp_path.to_string_lossy().into_owned()))
            .collect();
        temps.extend(
            self.active_rust_temps
                .lock()
                .values()
                .map(|p| p.to_string_lossy().into_owned()),
        );
        if temps.is_empty() {
            let _ = fs::remove_file(&self.ledger_path);
            return;
        }
        let payload = PendingLedgerFile {
            schema_version: 1,
            temps,
        };
        let Ok(content) = serde_json::to_string(&payload) else { return };
        let _ = write_atomic_file(&self.ledger_path, content.as_bytes(), false);
    }

    fn resolve_target_path_sync(
        &self,
        initial_dir: Option<&Path>,
        suggested_name: &str,
    ) -> Option<PathBuf> {
        if let Some(e2e_target) = self.resolve_e2e_target_path(suggested_name) {
            return e2e_target;
        }
        prompt_save_panel(initial_dir, suggested_name)
    }

    async fn resolve_target_path_async(&self, suggested_name: &str) -> Option<PathBuf> {
        if let Some(e2e_target) = self.resolve_e2e_target_path(suggested_name) {
            return e2e_target;
        }
        let initial_dir = default_downloads_dir();
        let name = suggested_name.to_owned();
        #[cfg(target_os = "macos")]
        {
            let (tx, rx) = tokio::sync::oneshot::channel();
            dispatch2::DispatchQueue::main().exec_async(move || {
                let chosen = prompt_save_panel(initial_dir.as_deref(), &name);
                let _ = tx.send(chosen);
            });
            rx.await.ok().flatten()
        }
        #[cfg(windows)]
        {
            tokio::task::spawn_blocking(move || prompt_save_panel(initial_dir.as_deref(), &name))
                .await
                .ok()
                .flatten()
        }
        #[cfg(not(any(target_os = "macos", windows)))]
        {
            let _ = (initial_dir, name);
            None
        }
    }

    /// Returns `Some(Some(path))` if E2E dir override is active & valid,
    /// `Some(None)` if E2E dir override failed to create dir, or `None` if normal UI Save panel should run.
    fn resolve_e2e_target_path(&self, suggested_name: &str) -> Option<Option<PathBuf>> {
        if self.packaged {
            return None;
        }
        let e2e_dir = std::env::var_os("FLEET_E2E_DESKTOP_DOWNLOAD_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())?;
        if fs::create_dir_all(&e2e_dir).is_err() {
            return Some(None);
        }
        let overwrite =
            std::env::var("FLEET_E2E_DESKTOP_DOWNLOAD_OVERWRITE").as_deref() == Ok("1");
        if overwrite {
            Some(Some(e2e_dir.join(suggested_name)))
        } else {
            Some(Some(unique_path_in_dir(&e2e_dir, suggested_name)))
        }
    }

    fn stage_wk_download(
        &self,
        caller: &Caller,
        url: &Url,
        final_path: PathBuf,
        destination: &mut PathBuf,
    ) -> bool {
        let Some(temp_path) = self.make_sibling_temp_path(&final_path) else {
            self.log
                .error("download blocked: could not allocate temporary file");
            return false;
        };
        let key = (caller.label.clone(), url.as_str().to_owned());
        {
            let mut map = self.pending.lock();
            map.entry(key).or_default().push_back(PendingDownload {
                temp_path: temp_path.clone(),
                final_path,
            });
        }
        self.persist_ledger();
        *destination = temp_path;
        true
    }

    fn spawn_app_scheme_download(self: &Arc<Self>, url: Url, suggested_override: Option<String>) {
        let this = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let path = url.path();
            if path == "/s" || path.starts_with("/s/") {
                this.run_relay_download(&url, suggested_override).await;
            } else {
                this.run_static_download(&url, suggested_override).await;
            }
        });
    }

    async fn run_relay_download(&self, url: &Url, suggested_override: Option<String>) {
        let Some(target) = parse_relay_request_url(url.as_str()) else {
            return;
        };
        let Ok(mut stream) = self.relay.open_download_stream(&target).await else {
            return;
        };

        let suggested_name = stream
            .content_disposition
            .as_deref()
            .and_then(extract_filename_from_content_disposition)
            .or_else(|| {
                suggested_override
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .map(sanitize_suggested_filename)
            })
            .or_else(|| {
                stream
                    .fallback_filename
                    .as_deref()
                    .map(sanitize_suggested_filename)
            })
            .unwrap_or_else(|| "download".to_owned());

        let Some(final_path) = self.resolve_target_path_async(&suggested_name).await else {
            drop(stream);
            return;
        };
        let Some(temp_path) = self.make_sibling_temp_path(&final_path) else {
            drop(stream);
            return;
        };

        let track_id = self.next_seq.fetch_add(1, Ordering::Relaxed);
        self.active_rust_temps
            .lock()
            .insert(track_id, temp_path.clone());
        self.persist_ledger();

        let write_ok = async {
            let mut file = tokio::fs::File::create(&temp_path).await.ok()?;
            while let Some(frame_res) = stream.body.frame().await {
                let frame = frame_res.ok()?;
                if let Ok(data) = frame.into_data() {
                    if !data.is_empty() {
                        file.write_all(&data).await.ok()?;
                    }
                }
            }
            file.flush().await.ok()?;
            file.sync_all().await.ok()?;
            Some(())
        }
        .await
        .is_some();

        self.active_rust_temps.lock().remove(&track_id);
        self.persist_ledger();

        if write_ok {
            stream.guard.finish_reusable();
            if replace_file_atomic(&temp_path, &final_path).is_err() {
                remove_temp_file_safely(&temp_path);
                self.log.error("download finalize failed");
            }
        } else {
            drop(stream);
            remove_temp_file_safely(&temp_path);
        }
    }

    async fn run_static_download(&self, url: &Url, suggested_override: Option<String>) {
        let decoded = match percent_encoding::percent_decode_str(url.path()).decode_utf8() {
            Ok(s) => s.into_owned(),
            Err(_) => return,
        };
        if has_unsafe_path_prefix(&decoded) {
            return;
        }
        let relative = decoded.trim_start_matches('/');
        if relative.is_empty() {
            return;
        }
        let Some(candidate) = resolve_lexically_contained(&self.screen_root, relative) else {
            return;
        };
        if has_reparse_component_inside_root(&self.screen_root, relative).unwrap_or(true) {
            return;
        }
        let Ok(canon_root) = tokio::fs::canonicalize(&self.screen_root).await else {
            return;
        };
        let Ok(canon_src) = tokio::fs::canonicalize(&candidate).await else {
            return;
        };
        if !is_canonical_contained(&canon_root, &canon_src) {
            return;
        }
        let Ok(meta) = tokio::fs::metadata(&canon_src).await else {
            return;
        };
        if !meta.is_file() {
            return;
        }

        let suggested_name = suggested_override
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(sanitize_suggested_filename)
            .or_else(|| {
                canon_src
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(sanitize_suggested_filename)
            })
            .unwrap_or_else(|| "download".to_owned());

        let Some(final_path) = self.resolve_target_path_async(&suggested_name).await else {
            return;
        };
        let Some(temp_path) = self.make_sibling_temp_path(&final_path) else {
            return;
        };

        let track_id = self.next_seq.fetch_add(1, Ordering::Relaxed);
        self.active_rust_temps
            .lock()
            .insert(track_id, temp_path.clone());
        self.persist_ledger();

        let copy_ok = tokio::fs::copy(&canon_src, &temp_path).await.is_ok();

        self.active_rust_temps.lock().remove(&track_id);
        self.persist_ledger();

        if copy_ok {
            if replace_file_atomic(&temp_path, &final_path).is_err() {
                remove_temp_file_safely(&temp_path);
                self.log.error("download finalize failed");
            }
        } else {
            remove_temp_file_safely(&temp_path);
        }
    }
}

/// Wrapper implementing `DownloadHandler` while holding `Arc<DownloadManager>` so
/// custom-scheme downloads can spawn async streaming tasks cleanly.
pub struct DownloadHandlerAdapter(pub Arc<DownloadManager>);

impl DownloadHandler for DownloadHandlerAdapter {
    fn decide(&self, caller: &Caller, url: &tauri::Url, destination: &mut PathBuf) -> bool {
        if !is_allowed_download_url(caller.role, url) {
            self.0.log.info("download blocked: disallowed url or role");
            return false;
        }
        let suggested_name = without_added_number(destination)
            .file_name()
            .and_then(|n| n.to_str())
            .map(sanitize_suggested_filename)
            .unwrap_or_else(|| "download".to_owned());

        let initial_dir = destination
            .parent()
            .filter(|p| p.is_dir())
            .map(Path::to_path_buf);

        let record_cancel = || {
            if url.scheme() == DESKTOP_APP_SCHEME {
                let key = (caller.label.clone(), url.as_str().to_owned());
                let mut map = self.0.decided_cancelled.lock();
                *map.entry(key).or_insert(0) += 1;
            }
        };

        let Some(final_path) = self
            .0
            .resolve_target_path_sync(initial_dir.as_deref(), &suggested_name)
        else {
            record_cancel();
            return false;
        };
        if !self
            .0
            .stage_wk_download(caller, url, final_path, destination)
        {
            record_cancel();
            return false;
        }
        true
    }

    fn finished(&self, caller: &Caller, url: &tauri::Url, success: bool) {
        let key = (caller.label.clone(), url.as_str().to_owned());
        let entry = {
            let mut map = self.0.pending.lock();
            let popped = map.get_mut(&key).and_then(VecDeque::pop_front);
            if map.get(&key).is_some_and(VecDeque::is_empty) {
                map.remove(&key);
            }
            popped
        };

        if let Some(pending) = entry {
            self.0.persist_ledger();
            if !success {
                remove_temp_file_safely(&pending.temp_path);
                return;
            }
            if replace_file_atomic(&pending.temp_path, &pending.final_path).is_err() {
                remove_temp_file_safely(&pending.temp_path);
                self.0.log.error("download finalize failed");
            }
            return;
        }

        if !success {
            // If `decide()` already ran and the user canceled (e.g. WebView2 fires StateChanged
            // INTERRUPTED after `SetCancel(true)`), consume the cancellation marker and stop.
            let was_cancelled = {
                let mut map = self.0.decided_cancelled.lock();
                if let Some(count) = map.get_mut(&key) {
                    if *count > 1 {
                        *count -= 1;
                    } else {
                        map.remove(&key);
                    }
                    true
                } else {
                    false
                }
            };
            if was_cancelled {
                return;
            }
        }

        // No pending entry and `decide()` was never invoked + failed `fleet-desktop://app/...`:
        // WKDownload cannot load custom schemes (NSURLErrorUnsupportedURL), so stream it directly in Rust.
        if !success
            && url.scheme() == DESKTOP_APP_SCHEME
            && is_allowed_download_url(caller.role, url)
        {
            self.0.spawn_app_scheme_download(url.clone(), None);
        }
    }

    fn start(&self, caller: &Caller, url: &tauri::Url, name: Option<String>) {
        if url.scheme() != DESKTOP_APP_SCHEME || !is_allowed_download_url(caller.role, url) {
            self.0.log.info("download blocked: disallowed url or role");
            return;
        }
        let clean_name = name
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty());
        self.0.spawn_app_scheme_download(url.clone(), clean_name);
    }
}

#[cfg(not(windows))]
fn default_downloads_dir() -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    let dl = home.join("Downloads");
    if dl.is_dir() {
        Some(dl)
    } else {
        Some(home)
    }
}

#[cfg(windows)]
fn default_downloads_dir() -> Option<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_Downloads, SHGetKnownFolderPath, KNOWN_FOLDER_FLAG},
    };

    unsafe {
        if let Ok(pwstr) = SHGetKnownFolderPath(&FOLDERID_Downloads, KNOWN_FOLDER_FLAG(0), None) {
            let parsed = pwstr.to_string().ok();
            CoTaskMemFree(Some(pwstr.0.cast()));
            if let Some(path_str) = parsed {
                let dir = PathBuf::from(path_str);
                if dir.is_dir() {
                    return Some(dir);
                }
            }
        }
    }
    let home = std::env::var_os("USERPROFILE").map(PathBuf::from)?;
    let dl = home.join("Downloads");
    if dl.is_dir() {
        Some(dl)
    } else {
        Some(home)
    }
}

/// wry and WebView2 number a name that is already taken before we are asked ("pic (1).png"). Electron offers the plain name
/// and lets the save dialog ask about replacing. The number is taken off only while the plain file is really there.
fn without_added_number(path: &Path) -> PathBuf {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else { return path.to_path_buf() };
    // wry numbers before the first dot, WebView2 before the extension.
    for dot in [name.find('.'), name.rfind('.'), Some(name.len())].into_iter().flatten() {
        let (stem, ext) = name.split_at(dot);
        let Some((plain, number)) = stem.strip_suffix(')').and_then(|s| s.rsplit_once(" (")) else { continue };
        if plain.is_empty() || number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            continue;
        }
        let candidate = path.with_file_name(format!("{plain}{ext}"));
        if candidate.exists() {
            return candidate;
        }
    }
    path.to_path_buf()
}

fn is_our_temp_filename(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| name.starts_with(TEMP_PREFIX) && name.ends_with(TEMP_SUFFIX))
}

fn remove_temp_file_safely(path: &Path) {
    if !is_our_temp_filename(path) {
        return;
    }
    if is_symlink_or_junction(path).unwrap_or(true) {
        return;
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_file() {
            let _ = fs::remove_file(path);
        }
    }
}

fn cleanup_orphaned_temps_from_ledger(ledger_path: &Path, log: &Logger) {
    let Ok(raw) = fs::read_to_string(ledger_path) else {
        return;
    };
    if let Ok(parsed) = serde_json::from_str::<PendingLedgerFile>(&raw) {
        if parsed.schema_version == 1 {
            let mut removed = 0usize;
            for item in parsed.temps {
                let path = PathBuf::from(item);
                if is_our_temp_filename(&path) && !is_symlink_or_junction(&path).unwrap_or(true) {
                    if let Ok(meta) = fs::symlink_metadata(&path) {
                        if meta.file_type().is_file() && fs::remove_file(&path).is_ok() {
                            removed += 1;
                        }
                    }
                }
            }
            if removed > 0 {
                log.info(format!("cleaned up {removed} orphaned download temp file(s)"));
            }
        }
    }
    let _ = fs::remove_file(ledger_path);
}

fn unique_path_in_dir(dir: &Path, filename: &str) -> PathBuf {
    let mut candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let (stem, ext) = match filename.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s, format!(".{e}")),
        _ => (filename, String::new()),
    };
    for counter in 1u32..10_000 {
        candidate = dir.join(format!("{stem} ({counter}){ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("{stem}-{}{ext}", uuid::Uuid::new_v4().simple()))
}

#[cfg(target_os = "macos")]
fn prompt_save_panel(initial_dir: Option<&Path>, suggested_name: &str) -> Option<PathBuf> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSSavePanel};
    use objc2_foundation::{NSString, NSURL};

    let mtm = MainThreadMarker::new()?;
    let panel = NSSavePanel::savePanel(mtm);
    panel.setCanCreateDirectories(true);
    panel.setNameFieldStringValue(&NSString::from_str(suggested_name));
    if let Some(dir) = initial_dir {
        let dir_url = NSURL::fileURLWithPath_isDirectory(
            &NSString::from_str(&dir.display().to_string()),
            true,
        );
        panel.setDirectoryURL(Some(&dir_url));
    }
    let response = panel.runModal();
    if response != NSModalResponseOK {
        return None;
    }
    let chosen_url = panel.URL()?;
    let path_str = chosen_url.path()?.to_string();
    if path_str.is_empty() {
        None
    } else {
        Some(PathBuf::from(path_str))
    }
}

#[cfg(windows)]
fn prompt_save_panel(initial_dir: Option<&Path>, suggested_name: &str) -> Option<PathBuf> {
    // Run `IFileSaveDialog` on a dedicated STA thread with `hwndOwner = None` so invoking it
    // synchronously inside WebView2's `DownloadStarting` callback never causes COM re-entrancy
    // or a cross-thread owner HWND deadlock.
    let dir_owned = initial_dir.map(Path::to_path_buf).or_else(default_downloads_dir);
    let name_owned = super::fs_util::sanitize_windows_filename(suggested_name);
    std::thread::spawn(move || show_windows_save_dialog(dir_owned.as_deref(), &name_owned))
        .join()
        .ok()
        .flatten()
}

#[cfg(windows)]
fn show_windows_save_dialog(initial_dir: Option<&Path>, suggested_name: &str) -> Option<PathBuf> {
    use windows::{
        core::HSTRING,
        Win32::{
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
            },
            UI::Shell::{
                FileSaveDialog, IFileSaveDialog, IShellItem, SHCreateItemFromParsingName,
                FOS_FORCEFILESYSTEM, FOS_NOREADONLYRETURN, FOS_OVERWRITEPROMPT, FOS_PATHMUSTEXIST,
                SIGDN_FILESYSPATH,
            },
        },
    };

    struct ComGuard(bool);
    impl Drop for ComGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    unsafe {
        let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let com_initialized = hr.is_ok();
        let _guard = ComGuard(com_initialized);

        let dialog: IFileSaveDialog =
            CoCreateInstance(&FileSaveDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        if let Ok(opts) = dialog.GetOptions() {
            let _ = dialog.SetOptions(
                opts | FOS_OVERWRITEPROMPT
                    | FOS_PATHMUSTEXIST
                    | FOS_NOREADONLYRETURN
                    | FOS_FORCEFILESYSTEM,
            );
        }
        let name_h = HSTRING::from(suggested_name);
        let _ = dialog.SetFileName(&name_h);

        if let Some(dir) = initial_dir.filter(|p| p.is_dir()) {
            let dir_h = HSTRING::from(dir.as_os_str());
            if let Ok(folder_item) = SHCreateItemFromParsingName::<_, _, IShellItem>(&dir_h, None) {
                let _ = dialog.SetFolder(&folder_item);
            }
        }

        // Returns Err (ERROR_CANCELLED) when user cancels.
        dialog.Show(None).ok()?;
        let item = dialog.GetResult().ok()?;
        let pwstr = item.GetDisplayName(SIGDN_FILESYSPATH).ok()?;
        let path_str = pwstr.to_string().ok();
        CoTaskMemFree(Some(pwstr.0.cast()));
        path_str
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn prompt_save_panel(_initial_dir: Option<&Path>, _suggested_name: &str) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::{hub::Hub, ports::ManagedConsoles, types::ManagedConnection, BoxFuture};
    use super::super::registry::ConnectionRegistry;

    struct DummyManaged;
    impl ManagedConsoles for DummyManaged {
        fn current(&self) -> Vec<ManagedConnection> { vec![] }
        fn prove(&self, _: String) -> BoxFuture<Option<ManagedConnection>> { Box::pin(async { None }) }
        fn home_origin(&self) -> Option<String> { None }
        fn resync(&self) -> BoxFuture<()> { Box::pin(async {}) }
    }

    #[test]
    fn allows_app_relay_blob_data_and_blocks_external() {
        let ok_urls = [
            "fleet-desktop://app/s/home/api/v1/objectives/shared/file?objectiveId=o1&path=a.txt&download=1",
            "blob:fleet-desktop://app/12345678-1234-1234-1234-123456789abc",
            "data:text/plain;charset=utf-8,hello",
        ];
        for raw in ok_urls {
            let u = Url::parse(raw).unwrap();
            assert!(is_allowed_download_url(Role::Main, &u), "expected allowed: {raw}");
            assert!(!is_allowed_download_url(Role::CompanionOverlay, &u), "overlay must not download");
        }

        let blocked_urls = [
            "https://evil.example/payload.dmg",
            "http://127.0.0.1:4173/api/v1/health",
            "file:///etc/passwd",
            "blob:https://evil.example/1234",
            "fleet-desktop://app/s/home/api/v1/join",
            "fleet-desktop://app/s/home/api/v1/%2e%2e/secret",
            "fleet-desktop://app/__fleet/bootstrap",
        ];
        for raw in blocked_urls {
            let u = Url::parse(raw).unwrap();
            assert!(!is_allowed_download_url(Role::Main, &u), "expected blocked: {raw}");
        }
    }

    #[test]
    fn parses_content_disposition_filenames() {
        assert_eq!(
            extract_filename_from_content_disposition("attachment; filename=\"fixture.txt\"").as_deref(),
            Some("fixture.txt")
        );
        assert_eq!(
            extract_filename_from_content_disposition(
                "attachment; filename=\"fallback.txt\"; filename*=UTF-8''%ED%95%9C%EA%B8%80.pdf"
            )
            .as_deref(),
            Some("한글.pdf")
        );
    }

    #[test]
    fn takes_the_added_number_off_only_when_the_plain_file_exists() {
        let dir = std::env::temp_dir().join(format!("fdn-name-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        for name in ["pic.png", "a.tar.gz", "note"] { fs::write(dir.join(name), b"x").unwrap(); }
        let plain = |name: &str| without_added_number(&dir.join(name)).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(plain("pic (1).png"), "pic.png");
        assert_eq!(plain("a (2).tar.gz"), "a.tar.gz");
        assert_eq!(plain("a.tar (2).gz"), "a.tar.gz");
        assert_eq!(plain("note (1)"), "note");
        assert_eq!(plain("other (1).png"), "other (1).png");
        assert_eq!(plain("pic (copy).png"), "pic (copy).png");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn stages_temp_file_preserves_existing_on_failure_and_replaces_on_success() {
        let dir = std::env::temp_dir().join(format!("fleet-dl-test-{}", uuid::Uuid::new_v4()));
        let user_data = dir.join("user_data");
        let dl_dir = dir.join("downloads");
        fs::create_dir_all(&user_data).unwrap();
        fs::create_dir_all(&dl_dir).unwrap();

        let target = dl_dir.join("existing.txt");
        fs::write(&target, "original-content").unwrap();

        let log = Logger::new(&user_data.join("logs"));
        let reg = ConnectionRegistry::open(None, None, None, None, "en".into(), log.clone());
        let relay = ConnectionRelay::new(reg, Arc::new(DummyManaged), Arc::new(Hub::new()), log.clone());
        let mgr = DownloadManager::new(false, &user_data, dir.clone(), relay.clone(), log.clone());
        let adapter = DownloadHandlerAdapter(Arc::clone(&mgr));
        let caller = Caller { label: "main".into(), role: Role::Main };
        let url = Url::parse("data:text/plain,new-content").unwrap();

        // 1. Failed download leaves existing file intact and deletes temp file.
        let mut dest = target.clone();
        assert!(mgr.stage_wk_download(&caller, &url, target.clone(), &mut dest));
        assert_ne!(dest, target);
        fs::write(&dest, "partial-corrupt").unwrap();
        adapter.finished(&caller, &url, false);
        assert!(!dest.exists(), "temp file must be deleted on failure");
        assert_eq!(fs::read_to_string(&target).unwrap(), "original-content");

        // 2. Successful download atomically replaces existing file.
        let mut dest2 = target.clone();
        assert!(mgr.stage_wk_download(&caller, &url, target.clone(), &mut dest2));
        fs::write(&dest2, "new-content").unwrap();
        adapter.finished(&caller, &url, true);
        assert!(!dest2.exists());
        assert_eq!(fs::read_to_string(&target).unwrap(), "new-content");

        // 3. Simulated crash leaves ledger; next DownloadManager::new cleans orphaned temp.
        let mut dest3 = target.clone();
        assert!(mgr.stage_wk_download(&caller, &url, target.clone(), &mut dest3));
        fs::write(&dest3, "orphaned-bytes").unwrap();
        drop(adapter);
        drop(mgr);
        assert!(dest3.exists());
        let _mgr2 = DownloadManager::new(false, &user_data, dir.clone(), relay.clone(), log.clone());
        assert!(!dest3.exists(), "orphaned temp must be cleaned on next boot");
        assert_eq!(fs::read_to_string(&target).unwrap(), "new-content");

        // 4. Packaged builds strictly ignore FLEET_E2E_DESKTOP_DOWNLOAD_DIR.
        let pkg_mgr = DownloadManager::new(true, &user_data, dir.clone(), relay, log);
        assert!(pkg_mgr.resolve_e2e_target_path("anything.txt").is_none());

        let _ = fs::remove_dir_all(&dir);
    }
}
