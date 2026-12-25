//! Download policy and native macOS Save dialog (`NSSavePanel`) for Fleet documents,
//! matching Electron's default download save behavior (native Save dialog defaulting to ~/Downloads
//! with the suggested filename).
//!
//! Allowed download sources:
//! - `fleet-desktop://app/s/<connectionId>/api/v1/…` (validated through `parse_relay_request_url`)
//! - `fleet-desktop://app/…` (same-origin static assets, non-`/s/`)
//! - `blob:fleet-desktop://app/…`
//! - `data:…`
//! All external origins (`http:`, `https:`, `file:`, foreign `blob:`) are refused.

use std::path::{Path, PathBuf};

use url::Url;

use crate::core::{
    bridge::Caller,
    log::Logger,
    types::Role,
};

use super::app_scheme::{is_desktop_app_origin, parse_relay_request_url, DESKTOP_APP_HOST, DESKTOP_APP_SCHEME};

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

/// Decides the destination path for a WKWebView download on the main thread.
/// Returns `true` to proceed writing to `*destination`, or `false` to cancel.
#[allow(dead_code)]
pub fn decide_download(
    packaged: bool,
    caller: &Caller,
    url: &Url,
    destination: &mut PathBuf,
    log: &Logger,
) -> bool {
    if !is_allowed_download_url(caller.role, url) {
        log.info("download blocked: disallowed url or role");
        return false;
    }

    let suggested_name = destination
        .file_name()
        .and_then(|n| n.to_str())
        .map(sanitize_suggested_filename)
        .unwrap_or_else(|| "download".to_owned());

    // Unpackaged E2E convenience: if `FLEET_E2E_DESKTOP_DOWNLOAD_DIR` is an absolute path,
    // save directly there without blocking on a native modal panel.
    if !packaged {
        if let Some(e2e_dir) = std::env::var_os("FLEET_E2E_DESKTOP_DOWNLOAD_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
        {
            if std::fs::create_dir_all(&e2e_dir).is_err() {
                return false;
            }
            let target = unique_path_in_dir(&e2e_dir, &suggested_name);
            *destination = target;
            return true;
        }
    }

    let initial_dir = destination
        .parent()
        .filter(|p| p.is_dir())
        .map(Path::to_path_buf);

    match prompt_save_panel(initial_dir.as_deref(), &suggested_name) {
        Some(chosen) => {
            // macOS `WKDownload` fails with NSFileWriteFileExistsError if a file already exists
            // at the destination URL even after the user confirmed Replace in NSSavePanel.
            if chosen.is_file() {
                let _ = std::fs::remove_file(&chosen);
            }
            *destination = chosen;
            true
        }
        None => false,
    }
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

#[cfg(not(target_os = "macos"))]
fn prompt_save_panel(_initial_dir: Option<&Path>, _suggested_name: &str) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn sanitizes_suggested_filenames() {
        assert_eq!(sanitize_suggested_filename("report.pdf"), "report.pdf");
        assert_eq!(sanitize_suggested_filename("../../evil.txt"), "evil.txt");
        assert_eq!(sanitize_suggested_filename(".."), "download");
        assert_eq!(sanitize_suggested_filename("   "), "download");
        assert_eq!(sanitize_suggested_filename("한글 보고서.txt"), "한글 보고서.txt");
    }
}
