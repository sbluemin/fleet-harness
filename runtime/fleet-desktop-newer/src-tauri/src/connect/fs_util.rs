//! Cross-platform filesystem security, atomic replacement, and Windows path/filename validation
//! shared by `connect` modules (`registry`, `device_storage`, `app_scheme`, `download`).
//!
//! Platform guarantees:
//! - Unix: private directories (`0700`) and private files (`0600`), POSIX atomic `rename`.
//! - Windows:
//!   - Protected current-user-only DACL (equivalent to `0700` dirs / `0600` files, zero-race
//!     creation via `SECURITY_ATTRIBUTES` on `CreateFileW` for private files).
//!   - Atomic replace via `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` with
//!     bounded retry on transient `ERROR_SHARING_VIOLATION` / `ERROR_LOCK_VIOLATION` /
//!     `ERROR_ACCESS_DENIED`.
//!   - Strict path containment rejecting drive letters, UNC/device prefixes, Windows reserved
//!     device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), Alternate Data
//!     Streams (`:`), trailing dots/spaces, invalid filename characters, symlinks, and NTFS
//!     junctions / reparse points.

use std::{
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
#[cfg(any(windows, test))]
use std::time::Duration;
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

pub const PRIVATE_DIR_MODE: u32 = 0o700;
pub const PRIVATE_FILE_MODE: u32 = 0o600;

static ATOMIC_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[cfg(windows)]
const REPLACE_RETRY_DELAYS_MS: &[u64] = &[10, 20, 40, 80, 120, 160, 200];

/// Ensures `dir` exists; if it did not exist before, applies owner-only permissions
/// (`0700` on Unix, protected current-user-only ACL on Windows).
pub fn ensure_private_dir(dir: &Path) -> io::Result<()> {
    let existed = dir.exists();
    fs::create_dir_all(dir)?;
    if !existed {
        #[cfg(unix)]
        {
            let _ = fs::set_permissions(dir, fs::Permissions::from_mode(PRIVATE_DIR_MODE));
        }
        #[cfg(windows)]
        {
            let _ = win_acl::apply_user_only_acl(dir, true);
        }
    }
    Ok(())
}

/// Atomically writes `bytes` to `path` via a unique sibling `.tmp` file, `sync_all`, and atomic
/// replace (overwriting any existing file and retrying Windows sharing violations).
/// When `private_file` is true, applies owner-only permissions (`0600` on Unix, protected
/// current-user-only DACL at `CreateFileW` creation time on Windows).
pub fn write_atomic_file(path: &Path, bytes: &[u8], private_file: bool) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        ensure_private_dir(parent)?;
    }
    let seq = ATOMIC_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!(
        "{}.{}.{}.tmp",
        path.display(),
        std::process::id(),
        seq
    ));
    let result = (|| -> io::Result<()> {
        let mut file = create_new_temp_file(&tmp, private_file)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        #[cfg(unix)]
        if private_file {
            fs::set_permissions(&tmp, fs::Permissions::from_mode(PRIVATE_FILE_MODE))?;
        }
        replace_file_atomic(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn create_new_temp_file(path: &Path, private_file: bool) -> io::Result<fs::File> {
    #[cfg(unix)]
    {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        if private_file {
            opts.mode(PRIVATE_FILE_MODE);
        }
        opts.open(path)
    }
    #[cfg(windows)]
    {
        if private_file {
            win_acl::create_new_private_file(path)
        } else {
            fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let _ = private_file;
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
    }
}

/// Atomically replaces `dest` with `src`, overwriting any existing file.
/// On Windows uses `MoveFileExW(MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH)` and retries
/// transient sharing/lock/access violations caused by AV scanners, indexers, or concurrent readers.
pub fn replace_file_atomic(src: &Path, dest: &Path) -> io::Result<()> {
    #[cfg(not(windows))]
    {
        fs::rename(src, dest)
    }
    #[cfg(windows)]
    {
        retry_on_transient_replace_error(REPLACE_RETRY_DELAYS_MS, || {
            win_replace::move_file_replace(src, dest)
        })
    }
}

#[cfg(any(windows, test))]
fn is_transient_windows_replace_error(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

#[cfg(any(windows, test))]
fn retry_on_transient_replace_error<F>(delays_ms: &[u64], mut op: F) -> io::Result<()>
where
    F: FnMut() -> io::Result<()>,
{
    let mut attempt = 0usize;
    loop {
        match op() {
            Ok(()) => return Ok(()),
            Err(err)
                if attempt < delays_ms.len() && is_transient_windows_replace_error(&err) =>
            {
                let delay = delays_ms[attempt];
                attempt += 1;
                if delay > 0 {
                    std::thread::sleep(Duration::from_millis(delay));
                }
            }
            Err(err) => return Err(err),
        }
    }
}

// ─── Windows Path & Filename Rules (compiled & tested on all platforms) ───────

/// Returns `true` if `name` (before its first `.`, case-insensitive, ignoring trailing spaces/dots)
/// matches a Windows reserved DOS device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`,
/// `LPT1`–`LPT9`, including Win11 superscript digits `¹²³`).
pub fn is_windows_reserved_device_name(name: &str) -> bool {
    let trimmed = name.trim_end_matches([' ', '.']);
    let stem = trimmed.split('.').next().unwrap_or("");
    let stem = stem.trim_end_matches(' ');
    if stem.is_empty() {
        return false;
    }
    let upper = stem.to_ascii_uppercase();
    if matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return true;
    }
    let rest = if let Some(r) = upper.strip_prefix("COM") {
        r
    } else if let Some(r) = upper.strip_prefix("LPT") {
        r
    } else {
        return false;
    };
    let mut chars = rest.chars();
    let Some(digit) = chars.next() else {
        return false;
    };
    if chars.next().is_some() {
        return false;
    }
    matches!(digit, '1'..='9' | '\u{00B9}' | '\u{00B2}' | '\u{00B3}')
}

fn has_windows_invalid_filename_char(s: &str) -> bool {
    s.chars().any(|c| {
        let cp = c as u32;
        cp <= 0x1f
            || cp == 0x7f
            || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
    })
}

/// Validates a single relative path segment against Windows filesystem rules:
/// rejects empty, `.`, `..`, drive letters (`C:`), Alternate Data Streams (`:`), invalid
/// characters (`<>:"/\|?*`, control chars), trailing dots or spaces, and reserved DOS device names.
pub fn is_safe_windows_path_segment(segment: &str) -> bool {
    if segment.is_empty() || segment == "." || segment == ".." {
        return false;
    }
    // Reject trailing dots or spaces (Windows silently strips them, causing bypasses/collisions).
    if segment.ends_with('.') || segment.ends_with(' ') {
        return false;
    }
    // Reject control chars, path separators, ADS / drive colons (`:`), and Win32 forbidden chars.
    if has_windows_invalid_filename_char(segment) {
        return false;
    }
    if is_windows_reserved_device_name(segment) {
        return false;
    }
    true
}

/// Returns `true` if a decoded URL path has Windows-specific escape patterns before relative
/// resolution (backslashes, UNC/device prefixes `//` or `\\`, drive letters `C:`, NUL/control).
pub fn has_unsafe_path_prefix(decoded_path: &str) -> bool {
    if decoded_path.contains('\0') || decoded_path.contains('\\') {
        return true;
    }
    // Leading `//server/share` (UNC-style double slash) or interior `//`.
    if decoded_path.starts_with("//") {
        return true;
    }
    let stripped = decoded_path.trim_start_matches('/');
    // Drive letter prefix like `C:` or `c:/foo`.
    let bytes = stripped.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    false
}

/// Lexically resolves `root` + `relative` without touching the filesystem, enforcing both POSIX
/// traversal containment and Windows path segment rules (no drive letters, UNC, ADS `:`,
/// reserved device names, or trailing dots/spaces).
pub fn resolve_lexically_contained(root: &Path, relative: &str) -> Option<PathBuf> {
    if relative.is_empty()
        || relative.starts_with('/')
        || relative.starts_with('\\')
        || relative.contains('\\')
        || relative.contains('\0')
        || relative.contains("//")
    {
        return None;
    }

    let trimmed = relative.strip_suffix('/').unwrap_or(relative);
    if trimmed.is_empty() {
        return None;
    }

    let mut normalized = root.to_path_buf();
    let mut depth = 0usize;

    for raw_seg in trimmed.split('/') {
        if raw_seg.is_empty() {
            return None;
        }
        if !is_safe_windows_path_segment(raw_seg) {
            return None;
        }
        // Double-check with `std::path::Path::components` to reject any platform prefix/root.
        let mut comps = Path::new(raw_seg).components();
        match (comps.next(), comps.next()) {
            (Some(Component::Normal(part)), None) => {
                normalized.push(part);
                depth += 1;
            }
            _ => return None,
        }
    }

    if depth == 0 {
        None
    } else {
        Some(normalized)
    }
}

/// Returns `true` if `path` itself is a symbolic link or (on Windows) an NTFS reparse point
/// such as a directory junction or volume mount point.
pub fn is_symlink_or_junction(path: &Path) -> io::Result<bool> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Ok(true);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Checks every path component inside `root` along `relative` for symlinks or Windows junctions
/// (without checking ancestors above `root`, so `/var -> /private/var` or junctions above the
/// bundle root remain valid).
pub fn has_reparse_component_inside_root(root: &Path, relative: &str) -> io::Result<bool> {
    let mut cur = root.to_path_buf();
    for seg in relative.split('/') {
        if seg.is_empty() {
            continue;
        }
        cur.push(seg);
        match is_symlink_or_junction(&cur) {
            Ok(true) => return Ok(true),
            Ok(false) => {}
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(err) => return Err(err),
        }
    }
    Ok(false)
}

/// Checks whether `canonical_target` is strictly contained inside `canonical_root`.
/// On Windows compares normalized path components case-insensitively and handles `\\?\` verbatim
/// prefixes consistently.
pub fn is_canonical_contained(canonical_root: &Path, canonical_target: &Path) -> bool {
    #[cfg(not(windows))]
    {
        canonical_target.starts_with(canonical_root) && canonical_target != canonical_root
    }
    #[cfg(windows)]
    {
        let root_str = normalize_windows_canonical_for_compare(canonical_root);
        let target_str = normalize_windows_canonical_for_compare(canonical_target);
        if target_str.len() <= root_str.len() {
            return false;
        }
        if !target_str.starts_with(&root_str) {
            return false;
        }
        let rest = &target_str[root_str.len()..];
        root_str.ends_with('\\') || rest.starts_with('\\')
    }
}

#[cfg(any(windows, test))]
pub fn normalize_windows_canonical_for_compare(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let stripped = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(local) = raw.strip_prefix(r"\\?\") {
        local.to_owned()
    } else {
        raw.into_owned()
    };
    stripped.replace('/', "\\").to_lowercase()
}

/// Sanitizes a suggested download filename according to Windows filename rules:
/// - strips path components (`/` and `\`) and control characters
/// - replaces Windows forbidden characters (`<>:"|?*`) with `_` (neutralizing ADS `:`)
/// - strips trailing dots and spaces
/// - prefixes Windows reserved device names (`CON`, `NUL.txt`, `COM1`, ...) with `_`
/// - falls back to `"download"` when empty or `.` / `..`.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn sanitize_windows_filename(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or("").trim();

    let mut cleaned = String::with_capacity(base.len());
    for c in base.chars() {
        let cp = c as u32;
        if cp <= 0x1f || cp == 0x7f {
            continue;
        }
        if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            cleaned.push('_');
        } else {
            cleaned.push(c);
        }
    }

    let trimmed = cleaned.trim_end_matches(['.', ' ']).trim_start();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "download".to_owned();
    }

    let mut result = if is_windows_reserved_device_name(trimmed) {
        format!("_{trimmed}")
    } else {
        trimmed.to_owned()
    };

    // Keep filename comfortably within Windows 255-char path component limit while preserving extension.
    const MAX_FILENAME_CHARS: usize = 200;
    if result.chars().count() > MAX_FILENAME_CHARS {
        if let Some((stem, ext)) = result.rsplit_once('.') {
            let ext_chars = ext.chars().count();
            if !stem.is_empty() && ext_chars > 0 && ext_chars <= 32 {
                let keep_stem = MAX_FILENAME_CHARS.saturating_sub(ext_chars + 1);
                let short_stem: String = stem.chars().take(keep_stem).collect();
                let short_stem = short_stem.trim_end_matches(['.', ' ']);
                if !short_stem.is_empty() {
                    result = format!("{short_stem}.{ext}");
                } else {
                    result = result.chars().take(MAX_FILENAME_CHARS).collect();
                }
            } else {
                result = result.chars().take(MAX_FILENAME_CHARS).collect();
            }
        } else {
            result = result.chars().take(MAX_FILENAME_CHARS).collect();
        }
    }

    result
}

// ─── Windows Win32 Implementation ─────────────────────────────────────────────

#[cfg(windows)]
mod win_replace {
    use std::{io, os::windows::ffi::OsStrExt, path::Path};
    use windows::{
        core::PCWSTR,
        Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        },
    };

    pub fn move_file_replace(src: &Path, dest: &Path) -> io::Result<()> {
        let src_w = to_wide_null(src);
        let dest_w = to_wide_null(dest);
        unsafe {
            MoveFileExW(
                PCWSTR(src_w.as_ptr()),
                PCWSTR(dest_w.as_ptr()),
                MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
            )
            .map_err(|_| io::Error::last_os_error())
        }
    }

    pub fn to_wide_null(path: &Path) -> Vec<u16> {
        path.as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }
}

#[cfg(windows)]
mod win_acl {
    use std::{
        fs, io,
        os::windows::io::FromRawHandle,
        path::Path,
        ptr,
    };

    use windows::{
        core::{PCWSTR, PWSTR},
        Win32::{
            Foundation::{
                CloseHandle, LocalFree, ERROR_INSUFFICIENT_BUFFER, ERROR_SUCCESS, HANDLE, HLOCAL,
            },
            Security::{
                Authorization::{
                    SetEntriesInAclW, SetNamedSecurityInfoW, EXPLICIT_ACCESS_W,
                    NO_MULTIPLE_TRUSTEE, SET_ACCESS, SE_FILE_OBJECT, TRUSTEE_IS_SID,
                    TRUSTEE_IS_USER, TRUSTEE_W,
                },
                GetTokenInformation, InitializeSecurityDescriptor, SetSecurityDescriptorControl,
                SetSecurityDescriptorDacl, TokenUser, ACL, DACL_SECURITY_INFORMATION,
                NO_INHERITANCE, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
                SECURITY_ATTRIBUTES, SECURITY_DESCRIPTOR, SE_DACL_PROTECTED,
                SUB_CONTAINERS_AND_OBJECTS_INHERIT, TOKEN_QUERY, TOKEN_USER,
            },
            Storage::FileSystem::{
                CreateFileW, CREATE_NEW, FILE_ALL_ACCESS, FILE_ATTRIBUTE_NORMAL,
                FILE_GENERIC_WRITE, FILE_SHARE_NONE,
            },
            System::Threading::{GetCurrentProcess, OpenProcessToken},
        },
    };

    use super::win_replace::to_wide_null;

    struct OwnedDacl(*mut ACL);

    impl Drop for OwnedDacl {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    let _ = LocalFree(Some(HLOCAL(self.0.cast())));
                }
            }
        }
    }

    struct OwnedHandle(HANDLE);

    impl Drop for OwnedHandle {
        fn drop(&mut self) {
            if !self.0.is_invalid() {
                unsafe {
                    let _ = CloseHandle(self.0);
                }
            }
        }
    }

    /// Queries the current process user's SID and builds a single-ACE DACL granting
    /// `FILE_ALL_ACCESS` strictly to the current user.
    fn build_current_user_dacl(inherit_for_dir: bool) -> io::Result<OwnedDacl> {
        unsafe {
            let mut raw_token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw_token)
                .map_err(|_| io::Error::last_os_error())?;
            let token = OwnedHandle(raw_token);

            let mut needed: u32 = 0;
            let first = GetTokenInformation(token.0, TokenUser, None, 0, &mut needed);
            if first.is_ok() || needed == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::Other,
                    "unexpected TokenUser length",
                ));
            }
            let last_err = io::Error::last_os_error();
            if last_err.raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER.0 as i32) {
                return Err(last_err);
            }

            let mut buf = vec![0u8; needed as usize];
            GetTokenInformation(
                token.0,
                TokenUser,
                Some(buf.as_mut_ptr().cast()),
                needed,
                &mut needed,
            )
            .map_err(|_| io::Error::last_os_error())?;

            let token_user = &*(buf.as_ptr() as *const TOKEN_USER);
            let user_sid = token_user.User.Sid;

            let ea = EXPLICIT_ACCESS_W {
                grfAccessPermissions: FILE_ALL_ACCESS.0,
                grfAccessMode: SET_ACCESS,
                grfInheritance: if inherit_for_dir {
                    SUB_CONTAINERS_AND_OBJECTS_INHERIT
                } else {
                    NO_INHERITANCE
                },
                Trustee: TRUSTEE_W {
                    pMultipleTrustee: ptr::null_mut(),
                    MultipleTrusteeOperation: NO_MULTIPLE_TRUSTEE,
                    TrusteeForm: TRUSTEE_IS_SID,
                    TrusteeType: TRUSTEE_IS_USER,
                    ptstrName: PWSTR(user_sid.0.cast()),
                },
            };

            let mut dacl: *mut ACL = ptr::null_mut();
            let err = SetEntriesInAclW(Some(&[ea]), None, &mut dacl);
            if err != ERROR_SUCCESS || dacl.is_null() {
                return Err(io::Error::from_raw_os_error(err.0 as i32));
            }
            Ok(OwnedDacl(dacl))
        }
    }

    /// Applies a protected current-user-only DACL (blocking parent inheritance) to an existing
    /// directory or file.
    pub fn apply_user_only_acl(path: &Path, is_dir: bool) -> io::Result<()> {
        let dacl = build_current_user_dacl(is_dir)?;
        let wide = to_wide_null(path);
        let err = unsafe {
            SetNamedSecurityInfoW(
                PCWSTR(wide.as_ptr()),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(dacl.0),
                None,
            )
        };
        if err != ERROR_SUCCESS {
            return Err(io::Error::from_raw_os_error(err.0 as i32));
        }
        Ok(())
    }

    /// Atomically creates a brand-new file (`CREATE_NEW`) whose initial security descriptor
    /// already carries a protected current-user-only DACL (zero exposure window).
    pub fn create_new_private_file(path: &Path) -> io::Result<fs::File> {
        const SECURITY_DESCRIPTOR_REVISION: u32 = 1;
        let dacl = build_current_user_dacl(false)?;
        let wide = to_wide_null(path);

        unsafe {
            let mut sd = SECURITY_DESCRIPTOR::default();
            let psd = PSECURITY_DESCRIPTOR((&mut sd as *mut SECURITY_DESCRIPTOR).cast());
            InitializeSecurityDescriptor(psd, SECURITY_DESCRIPTOR_REVISION)
                .map_err(|_| io::Error::last_os_error())?;
            SetSecurityDescriptorDacl(psd, true, Some(dacl.0), false)
                .map_err(|_| io::Error::last_os_error())?;
            SetSecurityDescriptorControl(psd, SE_DACL_PROTECTED, SE_DACL_PROTECTED)
                .map_err(|_| io::Error::last_os_error())?;

            let sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: psd.0,
                bInheritHandle: false.into(),
            };

            let handle = CreateFileW(
                PCWSTR(wide.as_ptr()),
                FILE_GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                Some(&sa),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
            .map_err(|_| io::Error::last_os_error())?;

            Ok(fs::File::from_raw_handle(handle.0))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_windows_path_hazards_in_lexical_containment() {
        let root = Path::new("/bundle/screen");
        // Safe relative paths (including trailing-slash SPA routes) pass; double-slashes do not.
        assert!(resolve_lexically_contained(root, "index.html").is_some());
        assert!(resolve_lexically_contained(root, "assets/app-123.js").is_some());
        assert!(resolve_lexically_contained(root, "assets/console.woff2").is_some());
        assert!(resolve_lexically_contained(root, "objectives/").is_some());
        assert!(resolve_lexically_contained(root, "objectives//").is_none());
        assert!(resolve_lexically_contained(root, "assets//app.js").is_none());

        // Drive letters, UNC, backslashes.
        assert!(resolve_lexically_contained(root, "C:/Windows/win.ini").is_none());
        assert!(resolve_lexically_contained(root, "c:foo.txt").is_none());
        assert!(resolve_lexically_contained(root, r"\\server\share\a").is_none());
        assert!(resolve_lexically_contained(root, "assets\\app.js").is_none());
        assert!(has_unsafe_path_prefix("//server/share/file"));
        assert!(has_unsafe_path_prefix("/C:/Windows/win.ini"));
        assert!(has_unsafe_path_prefix("/c:relative"));
        assert!(!has_unsafe_path_prefix("/assets/app.js"));

        // Alternate Data Streams (`:`).
        assert!(resolve_lexically_contained(root, "index.html::$DATA").is_none());
        assert!(resolve_lexically_contained(root, "assets/foo.js:hidden").is_none());

        // Reserved DOS device names (with or without extensions, case-insensitive).
        for bad in [
            "CON",
            "con",
            "CON.txt",
            "assets/PRN.html",
            "assets/aux",
            "NUL.tar.gz",
            "COM1",
            "com9.js",
            "LPT1.css",
            "lpt9",
            "assets/COM\u{00B2}.txt",
        ] {
            assert!(
                resolve_lexically_contained(root, bad).is_none(),
                "expected reserved name rejected: {bad}"
            );
        }

        // Trailing dots and spaces on any segment.
        for bad in [
            "index.html.",
            "index.html ",
            "assets./app.js",
            "assets /app.js",
            "assets/app.js...",
        ] {
            assert!(
                resolve_lexically_contained(root, bad).is_none(),
                "expected trailing dot/space rejected: {bad}"
            );
        }

        // Similar non-reserved names remain allowed.
        assert!(resolve_lexically_contained(root, "console.js").is_some());
        assert!(resolve_lexically_contained(root, "COM10.js").is_some());
        assert!(resolve_lexically_contained(root, "COM0.js").is_some());
        assert!(resolve_lexically_contained(root, "assets/.well-known").is_some());
    }

    #[test]
    fn sanitizes_windows_download_filenames() {
        assert_eq!(sanitize_windows_filename("report.pdf"), "report.pdf");
        assert_eq!(sanitize_windows_filename("한글 파일.txt"), "한글 파일.txt");
        assert_eq!(sanitize_windows_filename("index.html::$DATA"), "index.html__$DATA");
        assert_eq!(sanitize_windows_filename("a<b>c:d\"e|f?g*h.txt"), "a_b_c_d_e_f_g_h.txt");
        assert_eq!(sanitize_windows_filename("trailing.txt...  "), "trailing.txt");
        assert_eq!(sanitize_windows_filename("CON"), "_CON");
        assert_eq!(sanitize_windows_filename("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_windows_filename("COM1 .log"), "_COM1 .log");
        assert_eq!(sanitize_windows_filename("   ...  "), "download");
        assert_eq!(sanitize_windows_filename("..\\..\\evil.exe"), "evil.exe");
    }

    #[test]
    fn retries_windows_sharing_violation_and_stops_on_non_transient() {
        let mut calls = 0usize;
        let ok = retry_on_transient_replace_error(&[0, 0, 0], || {
            calls += 1;
            if calls < 3 {
                Err(io::Error::from_raw_os_error(32)) // ERROR_SHARING_VIOLATION
            } else {
                Ok(())
            }
        });
        assert!(ok.is_ok());
        assert_eq!(calls, 3);

        let mut fatal_calls = 0usize;
        let err = retry_on_transient_replace_error(&[0, 0, 0], || {
            fatal_calls += 1;
            Err(io::Error::from_raw_os_error(2)) // ERROR_FILE_NOT_FOUND
        });
        assert!(err.is_err());
        assert_eq!(fatal_calls, 1);
    }

    #[test]
    fn normalizes_windows_verbatim_paths_for_case_insensitive_containment() {
        let root = normalize_windows_canonical_for_compare(Path::new(r"\\?\C:\Users\Test\Screen"));
        let child = normalize_windows_canonical_for_compare(Path::new(r"\\?\c:\users\test\screen\Assets\App.js"));
        let sibling = normalize_windows_canonical_for_compare(Path::new(r"\\?\C:\Users\Test\Screen2\App.js"));
        assert!(child.starts_with(&root) && child[root.len()..].starts_with('\\'));
        assert!(!sibling[root.len()..].starts_with('\\'));
    }
}
