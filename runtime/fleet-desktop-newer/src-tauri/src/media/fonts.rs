//! macOS device font family enumeration, CoreText face resolution, `.ttc` single-face SFNT
//! extraction, and opaque-ID font asset registry for WKWebView `@font-face` serving.
//!
//! WKWebView on macOS 27 does not expose `window.queryLocalFonts()` and ignores user-installed
//! fonts in detached canvas / restricted font-registry contexts. CoreText resolves the chosen
//! family's font files on the host, mints session-scoped opaque IDs (the screen never sees file
//! paths and can never request arbitrary paths), and serves standalone SFNT bytes via `/__font/<id>`.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::LazyLock,
};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::collections::HashSet;
#[cfg(target_os = "macos")]
use std::path::Path;

use bytes::Bytes;
use parking_lot::RwLock;
#[cfg(target_os = "macos")]
use rand::RngCore;
use serde::Serialize;

#[cfg(target_os = "macos")]
const MAX_FAMILY_NAME_LEN: usize = 128;
const MAX_FONT_FILE_BYTES: u64 = 64 * 1024 * 1024;
#[cfg(target_os = "macos")]
const MAX_REGISTERED_ASSETS: usize = 4096;
const OPAQUE_ID_HEX_LEN: usize = 24;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontFaceMeta {
    pub id: String,
    pub weight: String,
    pub style: String,
    pub stretch: String,
    pub format: &'static str,
}

pub struct FontAssetBytes {
    pub bytes: Bytes,
    pub content_type: &'static str,
}

#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Hash, PartialEq, Eq)]
struct FontAssetKey {
    path: PathBuf,
    face_index: Option<usize>,
}

#[derive(Debug, Clone)]
struct FontAssetEntry {
    path: PathBuf,
    face_index: Option<usize>,
    content_type: &'static str,
}

#[derive(Default)]
struct FontRegistry {
    #[cfg(target_os = "macos")]
    by_key: HashMap<FontAssetKey, String>,
    by_id: HashMap<String, FontAssetEntry>,
}

static FONT_REGISTRY: LazyLock<RwLock<FontRegistry>> = LazyLock::new(|| RwLock::new(FontRegistry::default()));

#[cfg(target_os = "macos")]
fn mint_opaque_id() -> String {
    let mut raw = [0u8; OPAQUE_ID_HEX_LEN / 2];
    rand::rng().fill_bytes(&mut raw);
    hex::encode(raw)
}

pub fn is_valid_opaque_font_id(id: &str) -> bool {
    id.len() == OPAQUE_ID_HEX_LEN && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

#[cfg(target_os = "macos")]
fn register_font_asset(path: PathBuf, face_index: Option<usize>, content_type: &'static str) -> Option<String> {
    let key = FontAssetKey { path: path.clone(), face_index };
    {
        let guard = FONT_REGISTRY.read();
        if let Some(existing) = guard.by_key.get(&key) {
            return Some(existing.clone());
        }
    }
    let mut guard = FONT_REGISTRY.write();
    if let Some(existing) = guard.by_key.get(&key) {
        return Some(existing.clone());
    }
    if guard.by_id.len() >= MAX_REGISTERED_ASSETS {
        return None;
    }
    let mut id = mint_opaque_id();
    while guard.by_id.contains_key(&id) {
        id = mint_opaque_id();
    }
    guard.by_key.insert(key, id.clone());
    guard.by_id.insert(
        id.clone(),
        FontAssetEntry {
            path,
            face_index,
            content_type,
        },
    );
    Some(id)
}

#[cfg(target_os = "macos")]
fn sanitize_family_query(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > MAX_FAMILY_NAME_LEN
        || trimmed.starts_with('.')
        || trimmed.bytes().any(|b| b <= 0x1f || b == 0x7f)
    {
        return None;
    }
    Some(trimmed)
}

/// Reads bytes for an opaque ID previously minted by `resolve_family_faces`.
/// Returns `None` for any unknown or malformed ID.
pub fn read_font_asset(id: &str) -> Option<FontAssetBytes> {
    if !is_valid_opaque_font_id(id) {
        return None;
    }
    let entry = FONT_REGISTRY.read().by_id.get(id)?.clone();
    let meta = std::fs::metadata(&entry.path).ok()?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FONT_FILE_BYTES {
        return None;
    }
    let raw = std::fs::read(&entry.path).ok()?;
    match entry.face_index {
        None => Some(FontAssetBytes {
            bytes: Bytes::from(raw),
            content_type: entry.content_type,
        }),
        Some(idx) => {
            let (bytes, content_type) = extract_ttc_face(&raw, idx)?;
            Some(FontAssetBytes { bytes, content_type })
        }
    }
}

#[cfg(target_os = "macos")]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FontContainer {
    Single { content_type: &'static str, format: &'static str },
    Collection,
}

#[cfg(target_os = "macos")]
fn classify_font_extension(path: &Path) -> Option<FontContainer> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "ttf" => Some(FontContainer::Single { content_type: "font/ttf", format: "truetype" }),
        "otf" => Some(FontContainer::Single { content_type: "font/otf", format: "opentype" }),
        "woff2" => Some(FontContainer::Single { content_type: "font/woff2", format: "woff2" }),
        "woff" => Some(FontContainer::Single { content_type: "font/woff", format: "woff" }),
        "ttc" | "otc" => Some(FontContainer::Collection),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// TrueType Collection (.ttc / .otc) face lookup & single-face SFNT extraction
// ---------------------------------------------------------------------------

#[cfg(any(target_os = "macos", test))]
#[derive(Debug, Clone)]
struct TtcFaceInfo {
    #[cfg(target_os = "macos")]
    index: usize,
    postscript_names: Vec<String>,
    is_cff_opentype: bool,
}

fn read_be_u16(data: &[u8], offset: usize) -> Option<u16> {
    let slice = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_be_u32(data: &[u8], offset: usize) -> Option<u32> {
    let slice = data.get(offset..offset + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

#[cfg(any(target_os = "macos", test))]
fn decode_name_record_string(platform_id: u16, encoding_id: u16, raw: &[u8]) -> Option<String> {
    match platform_id {
        // Unicode (0) or Windows BMP (3) -> UTF-16BE
        0 | 3 => {
            if raw.len() % 2 != 0 {
                return None;
            }
            let units: Vec<u16> = raw
                .chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                .collect();
            String::from_utf16(&units).ok()
        }
        // Macintosh Roman (1, encoding 0) -> ASCII/Latin-1 subset (PostScript names are ASCII)
        1 if encoding_id == 0 => {
            if raw.iter().all(|&b| b.is_ascii() && b >= 0x20) {
                std::str::from_utf8(raw).ok().map(str::to_owned)
            } else {
                None
            }
        }
        _ => None,
    }
}

#[cfg(any(target_os = "macos", test))]
fn parse_postscript_names_from_name_table(table: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    let Some(count) = read_be_u16(table, 2) else { return names };
    let Some(string_offset) = read_be_u16(table, 4) else { return names };
    let storage_base = string_offset as usize;
    let records_base = 6usize;

    for i in 0..count as usize {
        let rec_off = records_base + i * 12;
        let Some(platform_id) = read_be_u16(table, rec_off) else { break };
        let Some(encoding_id) = read_be_u16(table, rec_off + 2) else { break };
        let Some(name_id) = read_be_u16(table, rec_off + 6) else { break };
        if name_id != 6 {
            continue;
        }
        let Some(len) = read_be_u16(table, rec_off + 8) else { continue };
        let Some(str_off) = read_be_u16(table, rec_off + 10) else { continue };
        let Some(start) = storage_base.checked_add(str_off as usize) else { continue };
        let Some(end) = start.checked_add(len as usize) else { continue };
        let Some(raw) = table.get(start..end) else { continue };
        if let Some(decoded) = decode_name_record_string(platform_id, encoding_id, raw) {
            let trimmed = decoded.trim();
            if !trimmed.is_empty() && !names.iter().any(|existing| existing == trimmed) {
                names.push(trimmed.to_owned());
            }
        }
    }
    names
}

#[cfg(any(target_os = "macos", test))]
fn parse_ttc_index(data: &[u8]) -> Option<Vec<TtcFaceInfo>> {
    if data.get(0..4) != Some(b"ttcf") {
        return None;
    }
    let num_fonts = read_be_u32(data, 8)? as usize;
    if num_fonts == 0 || num_fonts > 1024 {
        return None;
    }
    let mut faces = Vec::with_capacity(num_fonts);
    for idx in 0..num_fonts {
        let face_offset = read_be_u32(data, 12 + idx * 4)? as usize;
        let sfnt_version = read_be_u32(data, face_offset)?;
        let is_cff_opentype = sfnt_version == u32::from_be_bytes(*b"OTTO");
        let num_tables = read_be_u16(data, face_offset + 4)? as usize;
        let mut ps_names = Vec::new();
        for t in 0..num_tables {
            let rec_off = face_offset.checked_add(12)?.checked_add(t.checked_mul(16)?)?;
            let tag = data.get(rec_off..rec_off + 4)?;
            if tag == b"name" {
                let tbl_offset = read_be_u32(data, rec_off + 8)? as usize;
                let tbl_len = read_be_u32(data, rec_off + 12)? as usize;
                let end = tbl_offset.checked_add(tbl_len)?;
                if let Some(tbl_slice) = data.get(tbl_offset..end) {
                    ps_names = parse_postscript_names_from_name_table(tbl_slice);
                }
                break;
            }
        }
        faces.push(TtcFaceInfo {
            #[cfg(target_os = "macos")]
            index: idx,
            postscript_names: ps_names,
            is_cff_opentype,
        });
    }
    Some(faces)
}

fn sfnt_checksum(slice: &[u8]) -> u32 {
    let mut sum = 0u32;
    let mut chunks = slice.chunks_exact(4);
    for chunk in &mut chunks {
        sum = sum.wrapping_add(u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    let rem = chunks.remainder();
    if !rem.is_empty() {
        let mut tail = [0u8; 4];
        tail[..rem.len()].copy_from_slice(rem);
        sum = sum.wrapping_add(u32::from_be_bytes(tail));
    }
    sum
}

/// Extracts a single face from a TrueType/OpenType Collection (`.ttc` / `.otc`) into a valid
/// standalone SFNT (`.ttf` or `.otf`) byte stream with recomputed table offsets and `head`
/// `checkSumAdjustment`.
pub fn extract_ttc_face(data: &[u8], face_index: usize) -> Option<(Bytes, &'static str)> {
    if data.get(0..4) != Some(b"ttcf") {
        return None;
    }
    let num_fonts = read_be_u32(data, 8)? as usize;
    if face_index >= num_fonts {
        return None;
    }
    let face_offset = read_be_u32(data, 12 + face_index * 4)? as usize;
    let sfnt_version = read_be_u32(data, face_offset)?;
    let num_tables = read_be_u16(data, face_offset + 4)? as usize;
    if num_tables == 0 || num_tables > 512 {
        return None;
    }
    let header_slice = data.get(face_offset..face_offset + 12)?;

    struct TableRecord<'a> {
        tag: [u8; 4],
        checksum: u32,
        bytes: &'a [u8],
    }

    let mut records = Vec::with_capacity(num_tables);
    let mut total_payload_size: usize = 0;
    for t in 0..num_tables {
        let rec_off = face_offset.checked_add(12)?.checked_add(t.checked_mul(16)?)?;
        let tag_slice = data.get(rec_off..rec_off + 4)?;
        let tag = [tag_slice[0], tag_slice[1], tag_slice[2], tag_slice[3]];
        let checksum = read_be_u32(data, rec_off + 4)?;
        let tbl_offset = read_be_u32(data, rec_off + 8)? as usize;
        let tbl_len = read_be_u32(data, rec_off + 12)? as usize;
        let tbl_end = tbl_offset.checked_add(tbl_len)?;
        let tbl_bytes = data.get(tbl_offset..tbl_end)?;
        let padded = (tbl_len.checked_add(3)?) & !3;
        total_payload_size = total_payload_size.checked_add(padded)?;
        records.push(TableRecord {
            tag,
            checksum,
            bytes: tbl_bytes,
        });
    }

    let dir_size = 12usize.checked_add(num_tables.checked_mul(16)?)?;
    let total_size = dir_size.checked_add(total_payload_size)?;
    if total_size as u64 > MAX_FONT_FILE_BYTES {
        return None;
    }

    let mut out = Vec::with_capacity(total_size);
    out.extend_from_slice(header_slice);

    let mut next_offset = dir_size;
    let mut head_offset_in_out: Option<usize> = None;
    let mut head_record_checksum_pos: Option<usize> = None;

    for rec in &records {
        let len = rec.bytes.len();
        let padded = (len + 3) & !3;
        if &rec.tag == b"head" && len >= 12 {
            head_offset_in_out = Some(next_offset);
            head_record_checksum_pos = Some(out.len() + 4);
        }
        out.extend_from_slice(&rec.tag);
        out.extend_from_slice(&rec.checksum.to_be_bytes());
        out.extend_from_slice(&(next_offset as u32).to_be_bytes());
        out.extend_from_slice(&(len as u32).to_be_bytes());
        next_offset += padded;
    }

    for rec in &records {
        out.extend_from_slice(rec.bytes);
        let pad = (4 - (rec.bytes.len() % 4)) % 4;
        for _ in 0..pad {
            out.push(0);
        }
    }

    // Recompute head table checksum (with checkSumAdjustment zeroed) and whole-font adjustment.
    if let Some(head_off) = head_offset_in_out {
        if let Some(head_rec_len_rec) = records.iter().find(|r| &r.tag == b"head") {
            let head_len = head_rec_len_rec.bytes.len();
            if head_off + head_len <= out.len() && head_len >= 12 {
                out[head_off + 8..head_off + 12].copy_from_slice(&0u32.to_be_bytes());
                let head_cs = sfnt_checksum(&out[head_off..head_off + head_len]);
                if let Some(cs_pos) = head_record_checksum_pos {
                    out[cs_pos..cs_pos + 4].copy_from_slice(&head_cs.to_be_bytes());
                }
                let file_sum = sfnt_checksum(&out);
                let adjustment = 0xB1B0_AFBAu32.wrapping_sub(file_sum);
                out[head_off + 8..head_off + 12].copy_from_slice(&adjustment.to_be_bytes());
            }
        }
    }

    let content_type = if sfnt_version == u32::from_be_bytes(*b"OTTO") {
        "font/otf"
    } else {
        "font/ttf"
    };
    Some((Bytes::from(out), content_type))
}

#[cfg(target_os = "macos")]
fn map_ct_weight_trait(weight: f64) -> u16 {
    if weight <= -0.7 {
        100
    } else if weight <= -0.5 {
        200
    } else if weight <= -0.2 {
        300
    } else if weight < 0.15 {
        400
    } else if weight < 0.27 {
        500
    } else if weight < 0.35 {
        600
    } else if weight < 0.5 {
        700
    } else if weight < 0.62 {
        800
    } else {
        900
    }
}

#[cfg(target_os = "macos")]
fn map_os2_width_class(width_class: u16) -> &'static str {
    match width_class {
        1 => "50%",
        2 => "62.5%",
        3 => "75%",
        4 => "87.5%",
        6 => "112.5%",
        7 => "125%",
        8 => "150%",
        9 => "200%",
        _ => "100%",
    }
}

#[cfg(target_os = "macos")]
fn format_axis_number(value: f64) -> String {
    let rounded = (value * 100.0).round() / 100.0;
    if (rounded - rounded.round()).abs() < 1e-6 {
        format!("{}", rounded.round() as i64)
    } else {
        let s = format!("{rounded:.2}");
        s.trim_end_matches('0').trim_end_matches('.').to_owned()
    }
}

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

#[cfg(target_os = "windows")]
pub fn list_device_font_families() -> Vec<String> {
    use windows::{
        core::{w, Interface, BOOL},
        Win32::Graphics::DirectWrite::{
            DWriteCreateFactory, IDWriteFactory, IDWriteFont3, IDWriteFontCollection,
            DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_SIMULATIONS_NONE, DWRITE_LOCALITY_LOCAL,
        },
    };

    unsafe {
        let Ok(factory): windows::core::Result<IDWriteFactory> =
            DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)
        else {
            return Vec::new();
        };

        let mut collection: Option<IDWriteFontCollection> = None;
        if factory
            .GetSystemFontCollection(&mut collection, false)
            .is_err()
        {
            return Vec::new();
        }
        let Some(collection) = collection else {
            return Vec::new();
        };

        let family_count = collection.GetFontFamilyCount();
        let mut seen = HashSet::with_capacity(family_count as usize);
        let mut families = Vec::with_capacity(family_count as usize);

        for i in 0..family_count {
            let Ok(family) = collection.GetFontFamily(i) else {
                continue;
            };

            // Match Chromium's FontEnumerationDataSourceWin: keep families that have at least one
            // locally installed, non-simulated font face.
            let font_count = family.GetFontCount();
            let mut has_usable_face = false;
            for j in 0..font_count {
                let Ok(font) = family.GetFont(j) else {
                    continue;
                };
                if font.GetSimulations() != DWRITE_FONT_SIMULATIONS_NONE {
                    continue;
                }
                if let Ok(font3) = font.cast::<IDWriteFont3>() {
                    if font3.GetLocality() != DWRITE_LOCALITY_LOCAL {
                        continue;
                    }
                }
                has_usable_face = true;
                break;
            }
            if !has_usable_face {
                continue;
            }

            let Ok(names) = family.GetFamilyNames() else {
                continue;
            };
            let mut index: u32 = 0;
            let mut exists = BOOL(0);
            let _ = names.FindLocaleName(w!("en-us"), &mut index, &mut exists);
            let name_index = if exists.as_bool() { index } else { 0 };
            let Ok(len) = names.GetStringLength(name_index) else {
                continue;
            };
            if len == 0 {
                continue;
            }
            let mut buf = vec![0u16; (len as usize) + 1];
            if names.GetString(name_index, &mut buf).is_err() {
                continue;
            }
            let name = String::from_utf16_lossy(&buf[..len as usize]);
            let trimmed = name.trim();
            if trimmed.is_empty() || trimmed.starts_with('.') || trimmed.starts_with('@') {
                continue;
            }
            if seen.insert(trimmed.to_owned()) {
                families.push(trimmed.to_owned());
            }
        }

        families.sort_by(|a, b| a.to_lowercase().cmp(&b.to_lowercase()).then_with(|| a.cmp(b)));
        families
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn list_device_font_families() -> Vec<String> {
    Vec::new()
}

/// Resolves all usable font faces for `family_name` via CoreText, registers their files (and
/// `.ttc` face indices) under session-scoped opaque IDs, and returns CSS `@font-face` metadata.
/// Variable fonts with a `wght` axis collapse CoreText's named instances into one entry per
/// distinct `(file, face_index, style)` with a `min max` weight range.
#[cfg(target_os = "macos")]
pub fn resolve_family_faces(family_name: &str) -> Vec<FontFaceMeta> {
    use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFString, CFType, CFURL};
    use objc2_core_text::{
        kCTFontFamilyNameAttribute, kCTFontNameAttribute, kCTFontSlantTrait, kCTFontSymbolicTrait,
        kCTFontTraitsAttribute, kCTFontURLAttribute, kCTFontVariationAxisIdentifierKey,
        kCTFontVariationAxisMaximumValueKey, kCTFontVariationAxisMinimumValueKey,
        kCTFontWeightTrait, CTFont, CTFontDescriptor, CTFontTableOptions,
    };

    const ITALIC_SYMBOLIC_BIT: u32 = 1 << 0;
    const TAG_OS2: u32 = u32::from_be_bytes(*b"OS/2");
    const TAG_WGHT: u32 = u32::from_be_bytes(*b"wght");
    const TAG_WDTH: u32 = u32::from_be_bytes(*b"wdth");
    const TAG_SLNT: u32 = u32::from_be_bytes(*b"slnt");

    let Some(family) = sanitize_family_query(family_name) else {
        return Vec::new();
    };
    let cf_family = CFString::from_str(family);

    let matches = unsafe {
        let attrs = CFDictionary::from_slices(&[kCTFontFamilyNameAttribute], &[&*cf_family]);
        let desc = CTFontDescriptor::with_attributes(attrs.as_opaque());
        desc.matching_font_descriptors(None)
    };
    let Some(matches_array) = matches else {
        return Vec::new();
    };
    let descriptors: &CFArray<CTFontDescriptor> = unsafe { matches_array.cast_unchecked() };

    let mut ttc_cache: HashMap<PathBuf, Option<Vec<TtcFaceInfo>>> = HashMap::new();
    let mut seen_variable_file_style: HashSet<(PathBuf, Option<usize>, String)> = HashSet::new();
    let mut seen_css_slot: HashSet<(String, String, String)> = HashSet::new();
    let mut result = Vec::new();

    for desc in descriptors.iter() {
        // Confirm exact family match (case-insensitive) so CoreText never returns unrelated fallbacks.
        let matched_family = unsafe {
            desc.attribute(kCTFontFamilyNameAttribute)
                .and_then(|v| v.downcast::<CFString>().ok())
                .map(|s| s.to_string())
        };
        if !matched_family
            .as_deref()
            .is_some_and(|f| f.trim().eq_ignore_ascii_case(family))
        {
            continue;
        }

        let Some(raw_path) = (unsafe {
            desc.attribute(kCTFontURLAttribute)
                .and_then(|v| v.downcast::<CFURL>().ok())
                .and_then(|u| u.to_file_path())
        }) else {
            continue;
        };
        let Ok(canonical_path) = std::fs::canonicalize(&raw_path) else {
            continue;
        };
        let Ok(file_meta) = std::fs::metadata(&canonical_path) else {
            continue;
        };
        if !file_meta.is_file() || file_meta.len() == 0 || file_meta.len() > MAX_FONT_FILE_BYTES {
            continue;
        }
        let Some(container) = classify_font_extension(&canonical_path) else {
            continue;
        };

        let ps_name = unsafe {
            desc.attribute(kCTFontNameAttribute)
                .and_then(|v| v.downcast::<CFString>().ok())
                .map(|s| s.to_string())
                .unwrap_or_default()
        };

        // Read CoreText traits (symbolic italic, fallback weight, slant).
        let (mut is_italic, mut ct_weight) = (false, 0.0_f64);
        unsafe {
            if let Some(traits_obj) = desc.attribute(kCTFontTraitsAttribute) {
                if let Ok(traits) = traits_obj.downcast::<CFDictionary>() {
                    let typed: &CFDictionary<CFString, CFType> = traits.cast_unchecked();
                    if let Some(sym_num) = typed
                        .get(kCTFontSymbolicTrait)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_i64())
                    {
                        if (sym_num as u32 & ITALIC_SYMBOLIC_BIT) != 0 {
                            is_italic = true;
                        }
                    }
                    if let Some(slant) = typed
                        .get(kCTFontSlantTrait)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_f64())
                    {
                        if slant.abs() > 0.01 {
                            is_italic = true;
                        }
                    }
                    if let Some(w) = typed
                        .get(kCTFontWeightTrait)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_f64())
                    {
                        ct_weight = w;
                    }
                }
            }
        }

        // Inspect CTFont variation axes & OS/2 table for exact CSS weight/style/stretch.
        let font = unsafe { CTFont::with_font_descriptor(&desc, 12.0, std::ptr::null()) };
        let mut var_weight: Option<String> = None;
        let mut var_stretch: Option<String> = None;
        let mut var_style: Option<String> = None;

        unsafe {
            if let Some(axes_raw) = font.variation_axes() {
                let axes: &CFArray<CFDictionary> = axes_raw.cast_unchecked();
                for axis_dict in axes.iter() {
                    let typed: &CFDictionary<CFString, CFType> = axis_dict.cast_unchecked();
                    let Some(tag) = typed
                        .get(kCTFontVariationAxisIdentifierKey)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_i64())
                        .map(|v| v as u32)
                    else {
                        continue;
                    };
                    let min_v = typed
                        .get(kCTFontVariationAxisMinimumValueKey)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_f64());
                    let max_v = typed
                        .get(kCTFontVariationAxisMaximumValueKey)
                        .and_then(|v| v.downcast::<CFNumber>().ok())
                        .and_then(|n| n.as_f64());
                    let (Some(min_v), Some(max_v)) = (min_v, max_v) else {
                        continue;
                    };
                    if tag == TAG_WGHT && max_v > min_v {
                        let lo = min_v.clamp(1.0, 1000.0);
                        let hi = max_v.clamp(lo, 1000.0);
                        var_weight = Some(format!("{} {}", format_axis_number(lo), format_axis_number(hi)));
                    } else if tag == TAG_WDTH && max_v > min_v {
                        let lo = min_v.clamp(50.0, 200.0);
                        let hi = max_v.clamp(lo, 200.0);
                        var_stretch = Some(format!("{}% {}%", format_axis_number(lo), format_axis_number(hi)));
                    } else if tag == TAG_SLNT && max_v > min_v {
                        // OpenType slnt uses negative angles for clockwise slant; CSS oblique uses positive.
                        let css_lo = (-max_v).clamp(-90.0, 90.0);
                        let css_hi = (-min_v).clamp(css_lo, 90.0);
                        if css_hi > css_lo {
                            var_style = Some(format!(
                                "oblique {}deg {}deg",
                                format_axis_number(css_lo),
                                format_axis_number(css_hi)
                            ));
                        }
                    }
                }
            }
        }

        let mut os2_weight: Option<u16> = None;
        let mut os2_stretch: Option<&'static str> = None;
        unsafe {
            if let Some(os2_data) = font.table(TAG_OS2, CTFontTableOptions(0)) {
                let bytes = os2_data.to_vec();
                if bytes.len() >= 8 {
                    let w = u16::from_be_bytes([bytes[4], bytes[5]]);
                    if (1..=1000).contains(&w) {
                        os2_weight = Some(w);
                    }
                    let wd = u16::from_be_bytes([bytes[6], bytes[7]]);
                    if (1..=9).contains(&wd) {
                        os2_stretch = Some(map_os2_width_class(wd));
                    }
                }
            }
        }

        let has_wght_axis = var_weight.is_some();
        let weight = var_weight.unwrap_or_else(|| {
            os2_weight
                .unwrap_or_else(|| map_ct_weight_trait(ct_weight))
                .to_string()
        });
        let style = var_style.unwrap_or_else(|| {
            if is_italic { "italic".to_owned() } else { "normal".to_owned() }
        });
        let stretch = var_stretch.unwrap_or_else(|| os2_stretch.unwrap_or("100%").to_owned());

        // Resolve single-file vs .ttc face index + MIME/format.
        let (face_index, content_type, format) = match container {
            FontContainer::Single { content_type, format } => (None, content_type, format),
            FontContainer::Collection => {
                if ps_name.is_empty() {
                    continue;
                }
                let parsed = ttc_cache.entry(canonical_path.clone()).or_insert_with(|| {
                    let data = std::fs::read(&canonical_path).ok()?;
                    parse_ttc_index(&data)
                });
                let Some(faces) = parsed.as_ref() else {
                    continue;
                };
                let found = faces
                    .iter()
                    .find(|f| f.postscript_names.iter().any(|n| n == &ps_name))
                    .or_else(|| {
                        faces.iter().find(|f| {
                            f.postscript_names
                                .iter()
                                .any(|n| n.eq_ignore_ascii_case(&ps_name))
                        })
                    });
                let Some(face) = found else {
                    continue;
                };
                if face.is_cff_opentype {
                    (Some(face.index), "font/otf", "opentype")
                } else {
                    (Some(face.index), "font/ttf", "truetype")
                }
            }
        };

        // Collapse variable font named instances sharing the same (file, face_index, style).
        if has_wght_axis
            && !seen_variable_file_style.insert((canonical_path.clone(), face_index, style.clone()))
        {
            continue;
        }
        if !seen_css_slot.insert((weight.clone(), style.clone(), stretch.clone())) {
            continue;
        }

        let Some(id) = register_font_asset(canonical_path, face_index, content_type) else {
            break;
        };

        result.push(FontFaceMeta {
            id,
            weight,
            style,
            stretch,
            format,
        });
    }

    result
}

#[cfg(not(target_os = "macos"))]
pub fn resolve_family_faces(_family_name: &str) -> Vec<FontFaceMeta> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Builds a minimal valid 2-face `.ttc` binary containing two SFNT faces with distinct
    /// `name` (PostScript name) and `head` tables to test collection parsing and extraction.
    fn build_synthetic_ttc() -> Vec<u8> {
        fn make_name_table(ps_name: &str) -> Vec<u8> {
            let mut tbl = Vec::new();
            let utf16: Vec<u16> = ps_name.encode_utf16().collect();
            let str_bytes: Vec<u8> = utf16.iter().flat_map(|u| u.to_be_bytes()).collect();
            tbl.extend_from_slice(&0u16.to_be_bytes()); // format
            tbl.extend_from_slice(&1u16.to_be_bytes()); // count
            tbl.extend_from_slice(&18u16.to_be_bytes()); // stringOffset = 6 + 12
            // NameRecord: platform=3 (Windows), encoding=1, lang=0x0409, nameID=6 (PostScript)
            tbl.extend_from_slice(&3u16.to_be_bytes());
            tbl.extend_from_slice(&1u16.to_be_bytes());
            tbl.extend_from_slice(&0x0409u16.to_be_bytes());
            tbl.extend_from_slice(&6u16.to_be_bytes());
            tbl.extend_from_slice(&(str_bytes.len() as u16).to_be_bytes());
            tbl.extend_from_slice(&0u16.to_be_bytes());
            tbl.extend_from_slice(&str_bytes);
            tbl
        }

        let head_tbl = vec![0u8; 54];
        let name0 = make_name_table("SynthTest-Regular");
        let name1 = make_name_table("SynthTest-Bold");

        // Header: ttcf (4) + version (4) + numFonts=2 (4) + 2 offsets (8) = 20 bytes
        let face0_off = 20u32;
        let face_dir_len = 12 + 2 * 16; // 44 bytes
        let face1_off = face0_off + face_dir_len as u32;
        let payload_start = face1_off as usize + face_dir_len;

        let pad4 = |n: usize| (n + 3) & !3;
        let head_off = payload_start;
        let name0_off = head_off + pad4(head_tbl.len());
        let name1_off = name0_off + pad4(name0.len());

        let mut buf = Vec::new();
        buf.extend_from_slice(b"ttcf");
        buf.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        buf.extend_from_slice(&2u32.to_be_bytes());
        buf.extend_from_slice(&face0_off.to_be_bytes());
        buf.extend_from_slice(&face1_off.to_be_bytes());

        let write_face_dir = |out: &mut Vec<u8>, sfnt: [u8; 4], name_off: usize, name_len: usize| {
            out.extend_from_slice(&sfnt);
            out.extend_from_slice(&2u16.to_be_bytes()); // numTables
            out.extend_from_slice(&32u16.to_be_bytes());
            out.extend_from_slice(&1u16.to_be_bytes());
            out.extend_from_slice(&0u16.to_be_bytes());
            // head record
            out.extend_from_slice(b"head");
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&(head_off as u32).to_be_bytes());
            out.extend_from_slice(&(head_tbl.len() as u32).to_be_bytes());
            // name record
            out.extend_from_slice(b"name");
            out.extend_from_slice(&0u32.to_be_bytes());
            out.extend_from_slice(&(name_off as u32).to_be_bytes());
            out.extend_from_slice(&(name_len as u32).to_be_bytes());
        };

        write_face_dir(&mut buf, [0, 1, 0, 0], name0_off, name0.len());
        write_face_dir(&mut buf, *b"OTTO", name1_off, name1.len());

        let push_padded = |out: &mut Vec<u8>, slice: &[u8]| {
            out.extend_from_slice(slice);
            while out.len() % 4 != 0 {
                out.push(0);
            }
        };
        push_padded(&mut buf, &head_tbl);
        push_padded(&mut buf, &name0);
        push_padded(&mut buf, &name1);
        buf
    }

    #[test]
    fn parses_and_extracts_individual_ttc_faces_with_valid_checksum() {
        let ttc = build_synthetic_ttc();
        let index = parse_ttc_index(&ttc).expect("parse ttc");
        assert_eq!(index.len(), 2);
        assert_eq!(index[0].postscript_names, vec!["SynthTest-Regular"]);
        assert!(!index[0].is_cff_opentype);
        assert_eq!(index[1].postscript_names, vec!["SynthTest-Bold"]);
        assert!(index[1].is_cff_opentype);

        let (ttf, mime0) = extract_ttc_face(&ttc, 0).expect("extract face 0");
        assert_eq!(mime0, "font/ttf");
        assert_eq!(&ttf[0..4], &[0, 1, 0, 0]);
        // Whole-file checksum after checkSumAdjustment must equal 0xB1B0AFBA.
        assert_eq!(sfnt_checksum(&ttf), 0xB1B0_AFBA);

        let (otf, mime1) = extract_ttc_face(&ttc, 1).expect("extract face 1");
        assert_eq!(mime1, "font/otf");
        assert_eq!(&otf[0..4], b"OTTO");
        assert_eq!(sfnt_checksum(&otf), 0xB1B0_AFBA);

        assert!(extract_ttc_face(&ttc, 2).is_none());
    }

    #[test]
    fn rejects_unregistered_or_malformed_opaque_font_ids() {
        assert!(!is_valid_opaque_font_id(""));
        assert!(!is_valid_opaque_font_id("../etc/passwd"));
        assert!(!is_valid_opaque_font_id("ABCDEF012345678901234567")); // uppercase rejected
        assert!(read_font_asset("000000000000000000000000").is_none());
        assert!(read_font_asset("../../Library/Fonts/a.ttf").is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn resolves_installed_ttc_system_font_and_extracts_valid_face() {
        // Menlo is a standard macOS .ttc collection present on every macOS system.
        let faces = resolve_family_faces("Menlo");
        assert!(faces.len() >= 2, "expected Menlo faces, got {}", faces.len());
        for face in &faces {
            assert!(is_valid_opaque_font_id(&face.id));
            let asset = read_font_asset(&face.id).expect("registered Menlo face readable");
            assert_eq!(asset.content_type, "font/ttf");
            assert!(asset.bytes.len() > 1024);
            // Extracted standalone SFNT must NOT begin with "ttcf".
            assert_ne!(&asset.bytes[0..4], b"ttcf");
        }
    }
}
