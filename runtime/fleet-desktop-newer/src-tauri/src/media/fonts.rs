//! macOS device font family enumeration via CoreText (W2).
//!
//! WKWebView does not expose `window.queryLocalFonts()`. CoreText returns the installed font
//! family list directly from the OS (excluding dot-prefixed hidden system families, deduplicated
//! and sorted) without touching the network or persisting the list.

use std::collections::HashSet;

#[cfg(target_os = "macos")]
pub fn list_device_font_families() -> Vec<String> {
    use objc2_core_foundation::{CFArray, CFString};
    use objc2_core_text::CTFontManagerCopyAvailableFontFamilyNames;

    let raw = unsafe { CTFontManagerCopyAvailableFontFamilyNames() };
    let typed: &CFArray<CFString> = unsafe { raw.cast_unchecked() };

    let mut seen = HashSet::new();
    let mut families = Vec::with_capacity(typed.len());
    for item in typed.iter() {
        let name = item.to_string();
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.starts_with('.') {
            continue;
        }
        if seen.insert(trimmed.to_owned()) {
            families.push(trimmed.to_owned());
        }
    }
    families.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b)));
    families
}

#[cfg(not(target_os = "macos"))]
pub fn list_device_font_families() -> Vec<String> {
    Vec::new()
}
