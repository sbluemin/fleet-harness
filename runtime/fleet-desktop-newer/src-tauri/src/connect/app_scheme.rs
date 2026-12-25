//! Custom `fleet-desktop://app` scheme handler: static bundled screen serving with
//! path containment, CSP, SPA fallback, `/__frame/<id>` routing, and `/s/<id>/api/v1/…` relay
//! path validation. Mirrors `runtime/fleet-desktop/src/app-scheme.ts`.

use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use bytes::Bytes;
use tokio::io::AsyncReadExt;
use url::Url;

use crate::core::{
    log::Logger,
    types::Role,
    webhost::{AppReply, AppRequest, SchemeHandler, APP_ORIGIN},
};

use super::{
    fs_util::{
        has_reparse_component_inside_root, has_unsafe_path_prefix, is_canonical_contained,
        resolve_lexically_contained,
    },
    registry::is_valid_connection_id,
    relay::ConnectionRelay,
};

pub const DESKTOP_APP_SCHEME: &str = "fleet-desktop";
pub const DESKTOP_APP_HOST: &str = "app";

/// `PUBLIC_READ_ADDRESSES` from `runtime/fleet-protocol/api/public-addresses.ts`.
pub const PUBLIC_READ_ADDRESSES: &[&str] = &[
    "https://api.github.com/repos/sbluemin/fleet-harness",
];

/// Exact `DESKTOP_APP_CSP` from `runtime/fleet-desktop/src/app-scheme.ts`.
pub fn desktop_app_csp() -> String {
    let mut connect_src = String::from("'self'");
    for addr in PUBLIC_READ_ADDRESSES {
        connect_src.push(' ');
        connect_src.push_str(addr);
    }
    [
        "default-src 'self'".to_owned(),
        format!("script-src {APP_ORIGIN}/assets/ {APP_ORIGIN}/theme-boot.js"),
        format!("style-src {APP_ORIGIN}/assets/ {APP_ORIGIN}/popup.css 'unsafe-inline'"),
        "img-src 'self' data: blob:".to_owned(),
        format!("font-src {APP_ORIGIN}/assets/ {APP_ORIGIN}/__font/ data:"),
        format!("connect-src {connect_src}"),
        "object-src 'none'".to_owned(),
        "frame-src 'none'".to_owned(),
        format!("worker-src {APP_ORIGIN}/assets/ blob:"),
        "base-uri 'none'".to_owned(),
        "form-action 'none'".to_owned(),
    ]
    .join("; ")
}

const RELAY_BLOCKED_CONTRACT_PATHS: &[&str] = &[
    "/api/v1/join",
    "/api/v1/desktop/update-manager",
];
const MAX_DOUBLE_DECODE_PASSES: usize = 4;
const FILE_STREAM_CHUNK: usize = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedRelayPath {
    pub connection_id: String,
    pub contract_path: String,
    pub search: String,
}

fn has_control_or_nul(s: &str) -> bool {
    s.bytes().any(|b| b <= 0x1f || b == 0x7f)
}

fn contains_percent_hex(s: &str) -> bool {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i + 2 < bytes.len() {
        if bytes[i] == b'%'
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            return true;
        }
        i += 1;
    }
    false
}

/// Strict percent-decoding matching JavaScript `decodeURIComponent`: rejects incomplete or non-hex
/// `%` sequences and invalid UTF-8 byte sequences.
fn strict_decode_uri_component(raw: &str) -> Option<String> {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hi = hex_val(bytes[i + 1])?;
            let lo = hex_val(bytes[i + 2])?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn is_unsafe_decoded_segment(value: &str) -> bool {
    value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
        || has_control_or_nul(value)
}

/// Mirrors `decodeSafeSegment` in `app-scheme.ts`.
pub fn decode_safe_segment(raw_segment: &str) -> Option<String> {
    if raw_segment.is_empty() || raw_segment.contains('\\') || has_control_or_nul(raw_segment) {
        return None;
    }
    let decoded = strict_decode_uri_component(raw_segment)?;
    if is_unsafe_decoded_segment(&decoded) {
        return None;
    }
    let mut current = decoded;
    for _ in 0..MAX_DOUBLE_DECODE_PASSES {
        if !contains_percent_hex(&current) {
            return Some(current);
        }
        let next = match strict_decode_uri_component(&current) {
            Some(n) => n,
            None => return Some(current),
        };
        if is_unsafe_decoded_segment(&next) {
            return None;
        }
        if next == current {
            return Some(current);
        }
        current = next;
    }
    if contains_percent_hex(&current) {
        None
    } else {
        Some(current)
    }
}

fn is_blocked_relay_contract_path(decoded_path: &str) -> bool {
    let trimmed = if decoded_path.len() > 1 {
        decoded_path.trim_end_matches('/')
    } else {
        decoded_path
    };
    let lower = trimmed.to_ascii_lowercase();
    for blocked in RELAY_BLOCKED_CONTRACT_PATHS {
        if lower == *blocked || lower.starts_with(&format!("{blocked}/")) {
            return true;
        }
    }
    false
}

pub fn validate_relay_contract_path(contract_path: &str, search: &str) -> Option<(String, String)> {
    if !contract_path.starts_with("/api/v1/") {
        return None;
    }
    if contract_path.contains('\\') || has_control_or_nul(contract_path) {
        return None;
    }
    if !search.is_empty()
        && (!search.starts_with('?') || search.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')))
    {
        return None;
    }

    let segments: Vec<&str> = contract_path[1..].split('/').collect();
    if segments.len() < 3 || segments[0] != "api" || segments[1] != "v1" {
        return None;
    }
    let mut decoded_segments = Vec::with_capacity(segments.len());
    for seg in segments {
        let dec = decode_safe_segment(seg)?;
        decoded_segments.push(dec);
    }
    let normalized_decoded = format!("/{}", decoded_segments.join("/"));
    if is_blocked_relay_contract_path(&normalized_decoded) {
        return None;
    }
    Some((contract_path.to_owned(), search.to_owned()))
}

pub fn is_desktop_app_origin(raw_url: &str) -> bool {
    let Ok(parsed) = Url::parse(raw_url) else { return false };
    parsed.scheme() == DESKTOP_APP_SCHEME
        && parsed.host_str() == Some(DESKTOP_APP_HOST)
        && parsed.port().is_none()
        && parsed.username().is_empty()
        && parsed.password().is_none()
}

pub fn extract_raw_app_path_and_search(raw_url: &str) -> Option<(String, String)> {
    let prefix = format!("{APP_ORIGIN}/");
    if raw_url.len() < prefix.len()
        || !raw_url[..prefix.len()].eq_ignore_ascii_case(&prefix)
    {
        return None;
    }
    let tail = &raw_url[APP_ORIGIN.len()..];
    let without_hash = tail.split('#').next().unwrap_or(tail);
    match without_hash.find('?') {
        Some(idx) => Some((without_hash[..idx].to_owned(), without_hash[idx..].to_owned())),
        None => Some((without_hash.to_owned(), String::new())),
    }
}

pub fn parse_relay_path(pathname: &str, search: &str) -> Option<ParsedRelayPath> {
    if !pathname.starts_with("/s/") {
        return None;
    }
    if pathname.contains('\\') || has_control_or_nul(pathname) {
        return None;
    }
    let rest = &pathname[3..];
    let slash_idx = rest.find('/')?;
    if slash_idx == 0 {
        return None;
    }
    let raw_connection_id = &rest[..slash_idx];
    let connection_id = decode_safe_segment(raw_connection_id)?;
    if !is_valid_connection_id(&connection_id) {
        return None;
    }
    let (contract_path, search) = validate_relay_contract_path(&rest[slash_idx..], search)?;
    Some(ParsedRelayPath {
        connection_id,
        contract_path,
        search,
    })
}

pub fn parse_relay_request_url(raw_url: &str) -> Option<ParsedRelayPath> {
    if !is_desktop_app_origin(raw_url) {
        return None;
    }
    let (pathname, search) = extract_raw_app_path_and_search(raw_url)?;
    parse_relay_path(&pathname, &search)
}

fn has_traversal_segment(decoded_path: &str) -> bool {
    decoded_path.split('/').any(|s| s == "..")
}

fn is_extensionless_spa_path(decoded_path: &str) -> bool {
    let trimmed = decoded_path.trim_end_matches('/');
    if trimmed.is_empty() {
        return true;
    }
    let last_segment = trimmed.rsplit('/').next().unwrap_or("");
    if last_segment.is_empty() {
        return true;
    }
    if last_segment.starts_with('.') {
        return false;
    }
    !last_segment.contains('.')
}

fn mime_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => "application/octet-stream",
    }
}

enum ResolvedFile {
    Ok { path: PathBuf, size: u64 },
    Forbidden(&'static str),
    Missing,
}

async fn resolve_contained_file(root: &Path, relative: &str) -> ResolvedFile {
    let Some(candidate) = resolve_lexically_contained(root, relative) else {
        return ResolvedFile::Forbidden("traversal");
    };
    if let Ok(true) = has_reparse_component_inside_root(root, relative) {
        return ResolvedFile::Forbidden("symlink");
    }
    let Ok(canonical_root) = tokio::fs::canonicalize(root).await else {
        return ResolvedFile::Missing;
    };
    let Ok(canonical_target) = tokio::fs::canonicalize(&candidate).await else {
        return ResolvedFile::Missing;
    };
    if !is_canonical_contained(&canonical_root, &canonical_target) {
        return ResolvedFile::Forbidden("symlink");
    }
    match tokio::fs::metadata(&canonical_target).await {
        Ok(meta) if meta.is_file() => ResolvedFile::Ok {
            path: canonical_target,
            size: meta.len(),
        },
        _ => ResolvedFile::Missing,
    }
}

fn reply_text(reply: AppReply, status: u16, body: &'static str) {
    reply.head(
        status,
        vec![
            ("Content-Type".into(), "text/plain; charset=utf-8".into()),
            ("X-Content-Type-Options".into(), "nosniff".into()),
            ("Referrer-Policy".into(), "no-referrer".into()),
            ("Cache-Control".into(), "no-store".into()),
        ],
    );
    tauri::async_runtime::spawn(async move {
        let _ = reply.chunk(Bytes::from_static(body.as_bytes())).await;
        reply.finish();
    });
}

/// Routes `GET fleet-desktop://app/__frame/<id>` to `media::frames::take(id, label)`.
fn take_media_frame(id: &str, label: &str) -> Option<Bytes> {
    crate::media::frames::take(id, label)
}

pub struct AppSchemeHandler {
    screen_root: PathBuf,
    relay: Arc<ConnectionRelay>,
    csp: String,
    log: Logger,
}

impl AppSchemeHandler {
    pub fn new(screen_root: PathBuf, relay: Arc<ConnectionRelay>, log: Logger) -> Arc<Self> {
        Arc::new(Self {
            screen_root,
            relay,
            csp: desktop_app_csp(),
            log,
        })
    }
}

impl SchemeHandler for AppSchemeHandler {
    fn handle(&self, request: AppRequest, reply: AppReply) {
        let Ok(parsed) = Url::parse(&request.url) else {
            reply_text(reply, 400, "Bad Request");
            return;
        };
        if parsed.scheme() != DESKTOP_APP_SCHEME
            || parsed.host_str() != Some(DESKTOP_APP_HOST)
            || parsed.port().is_some()
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            reply_text(reply, 404, "Not Found");
            return;
        }

        let raw_parts = extract_raw_app_path_and_search(&request.url);
        let raw_pathname = raw_parts.as_ref().map(|(p, _)| p.as_str());
        let norm_pathname = parsed.path();

        // Relay lane: `/s/<connectionId>/api/v1/…`
        if norm_pathname == "/s"
            || norm_pathname.starts_with("/s/")
            || raw_pathname == Some("/s")
            || raw_pathname.is_some_and(|p| p.starts_with("/s/"))
        {
            match parse_relay_request_url(&request.url) {
                Some(target) => self.relay.handle(request, target, reply),
                None => reply_text(reply, 404, "Not Found"),
            }
            return;
        }

        // Large-frame lane: `GET fleet-desktop://app/__frame/<id>` -> `media::frames::take(id, label)`
        if norm_pathname == "/__frame"
            || norm_pathname.starts_with("/__frame/")
            || raw_pathname == Some("/__frame")
            || raw_pathname.is_some_and(|p| p.starts_with("/__frame/"))
        {
            if !request.method.eq_ignore_ascii_case("GET") {
                reply_text(reply, 405, "Method Not Allowed");
                return;
            }
            let frame_id = raw_pathname
                .and_then(|p| p.strip_prefix("/__frame/"))
                .filter(|id| !id.is_empty() && !id.contains('/'))
                .and_then(decode_safe_segment);
            match frame_id.and_then(|id| take_media_frame(&id, &request.caller.label)) {
                Some(bytes) => {
                    reply.head(
                        200,
                        vec![
                            ("Content-Type".into(), "application/octet-stream".into()),
                            ("Content-Length".into(), bytes.len().to_string()),
                            ("X-Content-Type-Options".into(), "nosniff".into()),
                            ("Referrer-Policy".into(), "no-referrer".into()),
                            ("Cache-Control".into(), "no-store".into()),
                        ],
                    );
                    tauri::async_runtime::spawn(async move {
                        let _ = reply.chunk(bytes).await;
                        reply.finish();
                    });
                }
                None => reply_text(reply, 404, "Not Found"),
            }
            return;
        }

        // User-installed device font lane:
        // - `GET fleet-desktop://app/__font/family?name=<family>` -> opaque face descriptors
        // - `GET|HEAD fleet-desktop://app/__font/<opaque-id>` -> standalone font bytes (only IDs minted by Rust)
        if norm_pathname == "/__font"
            || norm_pathname.starts_with("/__font/")
            || raw_pathname == Some("/__font")
            || raw_pathname.is_some_and(|p| p.starts_with("/__font/"))
        {
            if !matches!(
                request.caller.role,
                Role::Main | Role::CompanionChat | Role::CompanionOverlay
            ) {
                reply_text(reply, 403, "Forbidden");
                return;
            }
            let method = request.method.to_ascii_uppercase();
            if method != "GET" && method != "HEAD" {
                reply_text(reply, 405, "Method Not Allowed");
                return;
            }
            let raw_tail = raw_pathname.and_then(|p| p.strip_prefix("/__font/"));
            if raw_tail == Some("family") && method == "GET" {
                let family = parsed
                    .query_pairs()
                    .find(|(k, _)| k == "name")
                    .map(|(_, v)| v.into_owned())
                    .unwrap_or_default();
                tauri::async_runtime::spawn(async move {
                    let faces = tokio::task::spawn_blocking(move || {
                        crate::media::fonts::resolve_family_faces(&family)
                    })
                    .await
                    .unwrap_or_default();
                    let body = serde_json::json!({ "faces": faces }).to_string();
                    let bytes = Bytes::from(body);
                    reply.head(
                        200,
                        vec![
                            ("Content-Type".into(), "application/json; charset=utf-8".into()),
                            ("Content-Length".into(), bytes.len().to_string()),
                            ("X-Content-Type-Options".into(), "nosniff".into()),
                            ("Referrer-Policy".into(), "no-referrer".into()),
                            ("Cache-Control".into(), "no-store".into()),
                        ],
                    );
                    let _ = reply.chunk(bytes).await;
                    reply.finish();
                });
                return;
            }
            let Some(font_id) = raw_tail
                .filter(|id| !id.is_empty() && !id.contains('/'))
                .filter(|id| crate::media::fonts::is_valid_opaque_font_id(id))
                .map(str::to_owned)
            else {
                reply_text(reply, 404, "Not Found");
                return;
            };
            let is_head = method == "HEAD";
            tauri::async_runtime::spawn(async move {
                let asset = tokio::task::spawn_blocking(move || {
                    crate::media::fonts::read_font_asset(&font_id)
                })
                .await
                .ok()
                .flatten();
                let Some(asset) = asset else {
                    reply_text(reply, 404, "Not Found");
                    return;
                };
                reply.head(
                    200,
                    vec![
                        ("Content-Type".into(), asset.content_type.into()),
                        ("Content-Length".into(), asset.bytes.len().to_string()),
                        ("X-Content-Type-Options".into(), "nosniff".into()),
                        ("Referrer-Policy".into(), "no-referrer".into()),
                        ("Cache-Control".into(), "private, max-age=3600, immutable".into()),
                    ],
                );
                if !is_head {
                    let _ = reply.chunk(asset.bytes).await;
                }
                reply.finish();
            });
            return;
        }

        // Fleet Browser chrome frames are dropped; never fall back to SPA.
        if norm_pathname == "/chrome-frames"
            || norm_pathname.starts_with("/chrome-frames/")
            || raw_pathname == Some("/chrome-frames")
            || raw_pathname.is_some_and(|p| p.starts_with("/chrome-frames/"))
        {
            reply_text(reply, 404, "Not Found");
            return;
        }

        let method = request.method.to_ascii_uppercase();
        if method != "GET" && method != "HEAD" {
            reply_text(reply, 405, "Method Not Allowed");
            return;
        }

        let Some(decoded_path) = strict_decode_uri_component(raw_pathname.unwrap_or(norm_pathname))
        else {
            reply_text(reply, 400, "Bad Request");
            return;
        };
        if has_unsafe_path_prefix(&decoded_path) {
            reply_text(reply, 403, "Forbidden");
            return;
        }
        if has_traversal_segment(&decoded_path) {
            self.log
                .info(format!("app-scheme blocked path traversal: {}", parsed.path()));
            reply_text(reply, 403, "Forbidden");
            return;
        }

        let relative = {
            let trimmed = decoded_path.trim_start_matches('/');
            if trimmed.is_empty() {
                "index.html".to_owned()
            } else {
                trimmed.to_owned()
            }
        };

        let root = self.screen_root.clone();
        let csp = self.csp.clone();
        let log = self.log.clone();
        let norm_path_owned = parsed.path().to_owned();
        let is_head = method == "HEAD";

        tauri::async_runtime::spawn(async move {
            let resolved = match resolve_contained_file(&root, &relative).await {
                ResolvedFile::Forbidden(reason) => {
                    log.info(format!("app-scheme blocked {reason}: {norm_path_owned}"));
                    reply_text(reply, 403, "Forbidden");
                    return;
                }
                ResolvedFile::Ok { path, size } => Some((path, size)),
                ResolvedFile::Missing => {
                    if !is_head && is_extensionless_spa_path(&decoded_path) {
                        match resolve_contained_file(&root, "index.html").await {
                            ResolvedFile::Ok { path, size } => Some((path, size)),
                            _ => None,
                        }
                    } else {
                        None
                    }
                }
            };

            let Some((file_path, size)) = resolved else {
                reply_text(reply, 404, "Not Found");
                return;
            };

            let headers = vec![
                ("Content-Type".into(), mime_type_for(&file_path).into()),
                ("Content-Length".into(), size.to_string()),
                ("X-Content-Type-Options".into(), "nosniff".into()),
                ("Content-Security-Policy".into(), csp),
                ("Referrer-Policy".into(), "no-referrer".into()),
                ("Cache-Control".into(), "no-store".into()),
            ];
            reply.head(200, headers);
            if is_head {
                reply.finish();
                return;
            }

            let Ok(mut file) = tokio::fs::File::open(&file_path).await else {
                reply.fail();
                return;
            };
            let mut buf = vec![0u8; FILE_STREAM_CHUNK];
            loop {
                if reply.cancelled.is_cancelled() {
                    break;
                }
                match file.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => {
                        if !reply.chunk(Bytes::copy_from_slice(&buf[..n])).await {
                            break;
                        }
                    }
                    Err(_) => {
                        reply.fail();
                        return;
                    }
                }
            }
            reply.finish();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_and_rejects_malicious_relay_paths() {
        let ok = parse_relay_request_url("fleet-desktop://app/s/home/api/v1/health?foo=1").unwrap();
        assert_eq!(ok.connection_id, "home");
        assert_eq!(ok.contract_path, "/api/v1/health");
        assert_eq!(ok.search, "?foo=1");

        // Traversal, encoded slashes, double-encoded dots, blocked endpoints
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/../secret").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/%2e%2e/secret").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/%252e%252e/secret").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/a%2fb").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/join").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/JOIN/extra").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/desktop/update-manager").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/../api/v1/health").is_none());
        assert!(parse_relay_request_url("fleet-desktop://app/s/home/api/v1/a%00b").is_none());
    }

    #[test]
    fn rejects_symlink_escape_and_traversal_in_static_root() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let base = std::env::temp_dir().join(format!("fleet-scheme-test-{}", uuid::Uuid::new_v4()));
            let root = base.join("screen");
            let outside = base.join("outside.txt");
            std::fs::create_dir_all(&root).unwrap();
            std::fs::write(root.join("index.html"), "<h1>ok</h1>").unwrap();
            std::fs::write(&outside, "secret").unwrap();
            #[cfg(unix)]
            std::os::unix::fs::symlink(&outside, root.join("link.txt")).unwrap();

            assert!(matches!(resolve_contained_file(&root, "index.html").await, ResolvedFile::Ok { .. }));
            assert!(matches!(resolve_contained_file(&root, "../outside.txt").await, ResolvedFile::Forbidden("traversal")));
            #[cfg(unix)]
            assert!(matches!(resolve_contained_file(&root, "link.txt").await, ResolvedFile::Forbidden("symlink")));
            // Windows path rules: drive letters, ADS, reserved device names, trailing dots/spaces.
            assert!(matches!(resolve_contained_file(&root, "C:/Windows/win.ini").await, ResolvedFile::Forbidden("traversal")));
            assert!(matches!(resolve_contained_file(&root, "index.html::$DATA").await, ResolvedFile::Forbidden("traversal")));
            assert!(matches!(resolve_contained_file(&root, "CON.txt").await, ResolvedFile::Forbidden("traversal")));
            assert!(matches!(resolve_contained_file(&root, "index.html.").await, ResolvedFile::Forbidden("traversal")));
            assert!(matches!(resolve_contained_file(&root, "index.html ").await, ResolvedFile::Forbidden("traversal")));

            let _ = std::fs::remove_dir_all(&base);
        });
    }
}
