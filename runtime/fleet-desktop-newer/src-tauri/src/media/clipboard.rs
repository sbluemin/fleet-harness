//! Native macOS write-only clipboard helper for WKWebView async copy flows (W11).
//!
//! WebKit requires `navigator.clipboard.write` / `writeText` to run synchronously within a user
//! gesture, causing async flows (such as The World postcard composition before PNG copy) to fail
//! with `NotAllowedError`. This write-only bridge action writes validated UTF-8 text or PNG bytes
//! directly to `NSPasteboard.generalPasteboard()`. It never reads the clipboard.

pub const MAX_CLIPBOARD_TEXT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_CLIPBOARD_PNG_BYTES: usize = 10 * 1024 * 1024;
const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

pub fn is_valid_png(bytes: &[u8]) -> bool {
    bytes.len() >= PNG_MAGIC.len() && bytes.len() <= MAX_CLIPBOARD_PNG_BYTES && bytes.starts_with(PNG_MAGIC)
}

#[cfg(target_os = "macos")]
pub async fn write_text(text: String) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        use objc2_foundation::NSString;

        let ok = unsafe {
            let pb = NSPasteboard::generalPasteboard();
            pb.clearContents();
            pb.setString_forType(&NSString::from_str(&text), NSPasteboardTypeString)
        };
        let _ = tx.send(ok);
    });
    rx.await.unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub async fn write_png(png: Vec<u8>) -> bool {
    if !is_valid_png(&png) {
        return false;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypePNG};
        use objc2_foundation::NSData;

        let ok = unsafe {
            let pb = NSPasteboard::generalPasteboard();
            pb.clearContents();
            let data = NSData::with_bytes(&png);
            pb.setData_forType(Some(&data), NSPasteboardTypePNG)
        };
        let _ = tx.send(ok);
    });
    rx.await.unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
pub async fn write_text(_text: String) -> bool {
    false
}

#[cfg(not(target_os = "macos"))]
pub async fn write_png(_png: Vec<u8>) -> bool {
    false
}
