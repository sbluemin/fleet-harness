//! Windows environment hydration: reads System and User `Path` values from the Windows Registry
//! (`REG_SZ` / `REG_EXPAND_SZ`, expanded via `ExpandEnvironmentStringsW`), and OS locale via
//! `GetUserDefaultLocaleName`.
#![allow(dead_code)]

use std::{
    ffi::{OsStr, OsString},
    os::windows::ffi::{OsStrExt, OsStringExt},
    ptr,
};

type Hkey = *mut std::ffi::c_void;
type Dword = u32;

const HKEY_CURRENT_USER: Hkey = 0x8000_0001_usize as Hkey;
const HKEY_LOCAL_MACHINE: Hkey = 0x8000_0002_usize as Hkey;
const KEY_READ: Dword = 0x0002_0019;
const REG_SZ: Dword = 1;
const REG_EXPAND_SZ: Dword = 2;
const LOCALE_NAME_MAX_LENGTH: usize = 85;

#[link(name = "advapi32")]
extern "system" {
    fn RegOpenKeyExW(
        hkey: Hkey,
        sub_key: *const u16,
        options: Dword,
        sam_desired: Dword,
        result: *mut Hkey,
    ) -> i32;
    fn RegQueryValueExW(
        hkey: Hkey,
        value_name: *const u16,
        reserved: *mut Dword,
        kind: *mut Dword,
        data: *mut u8,
        data_len: *mut Dword,
    ) -> i32;
    fn RegCloseKey(hkey: Hkey) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn ExpandEnvironmentStringsW(src: *const u16, dst: *mut u16, size: Dword) -> Dword;
    fn GetUserDefaultLocaleName(locale_name: *mut u16, cch_locale_name: i32) -> i32;
}

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

fn from_wide_nul(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    OsString::from_wide(&buf[..end]).to_string_lossy().into_owned()
}

fn read_registry_path_value(root: Hkey, sub_key: &str, value_name: &str) -> Option<String> {
    let sub_w = to_wide(sub_key);
    let val_w = to_wide(value_name);
    unsafe {
        let mut hkey: Hkey = ptr::null_mut();
        if RegOpenKeyExW(root, sub_w.as_ptr(), 0, KEY_READ, &mut hkey) != 0 {
            return None;
        }
        let mut kind: Dword = 0;
        let mut byte_len: Dword = 0;
        let rc1 = RegQueryValueExW(
            hkey,
            val_w.as_ptr(),
            ptr::null_mut(),
            &mut kind,
            ptr::null_mut(),
            &mut byte_len,
        );
        if rc1 != 0 || byte_len == 0 || (kind != REG_SZ && kind != REG_EXPAND_SZ) {
            RegCloseKey(hkey);
            return None;
        }
        // Cap at 64 KiB to guard against malformed registry values.
        if byte_len > 65_536 {
            RegCloseKey(hkey);
            return None;
        }
        let u16_len = (byte_len as usize).div_ceil(2) + 1;
        let mut wide = vec![0u16; u16_len];
        let mut actual_bytes = (u16_len * 2) as Dword;
        let rc2 = RegQueryValueExW(
            hkey,
            val_w.as_ptr(),
            ptr::null_mut(),
            &mut kind,
            wide.as_mut_ptr().cast::<u8>(),
            &mut actual_bytes,
        );
        RegCloseKey(hkey);
        if rc2 != 0 {
            return None;
        }
        let raw = from_wide_nul(&wide);
        let value = if kind == REG_EXPAND_SZ {
            expand_env_strings(&raw).unwrap_or(raw)
        } else {
            raw
        };
        let trimmed = value.trim();
        if trimmed.is_empty() || trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return None;
        }
        Some(trimmed.to_string())
    }
}

fn expand_env_strings(input: &str) -> Option<String> {
    let src = to_wide(input);
    unsafe {
        let needed = ExpandEnvironmentStringsW(src.as_ptr(), ptr::null_mut(), 0);
        if needed == 0 || needed > 32_768 {
            return None;
        }
        let mut dst = vec![0u16; needed as usize];
        let written = ExpandEnvironmentStringsW(src.as_ptr(), dst.as_mut_ptr(), needed);
        if written == 0 || written > needed {
            return None;
        }
        Some(from_wide_nul(&dst))
    }
}

/// Reads Windows System + User PATH from Registry (`Machine;User`, matching Windows process PATH construction).
pub fn read_windows_registry_path() -> Option<String> {
    let machine = read_registry_path_value(
        HKEY_LOCAL_MACHINE,
        r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment",
        "Path",
    );
    let user = read_registry_path_value(HKEY_CURRENT_USER, "Environment", "Path");
    match (machine, user) {
        (Some(m), Some(u)) => Some(format!("{m};{u}")),
        (Some(m), None) => Some(m),
        (None, Some(u)) => Some(u),
        (None, None) => None,
    }
}

/// Reads the Windows user default BCP 47 locale tag (e.g. `ko-KR`, `en-US`).
pub fn detect_windows_locale() -> Option<String> {
    let mut buf = [0u16; LOCALE_NAME_MAX_LENGTH];
    let len = unsafe { GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    if len <= 1 {
        return None;
    }
    let tag = from_wide_nul(&buf[..(len as usize)]);
    if tag.is_empty() {
        None
    } else {
        Some(tag)
    }
}
