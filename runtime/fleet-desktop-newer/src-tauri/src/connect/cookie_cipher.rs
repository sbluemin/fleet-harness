//! Lazy cookie encryption for `desktop-relay-cookies.json`:
//! - macOS: AES-256-GCM backed by macOS Keychain (`Fleet Desktop`).
//! - Windows: DPAPI (`CryptProtectData` / `CryptUnprotectData`, Current User scope,
//!   `CRYPTPROTECT_UI_FORBIDDEN`, bound with application entropy).
//! - Unpackaged E2E mock: in-memory AES-256-GCM when `FLEET_E2E_DESKTOP_MOCK_KEYCHAIN=1`
//!   (works identically on macOS and Windows).
//!
//! Security & UX invariants:
//! - Never touches macOS Keychain or Windows DPAPI unless reading an encrypted cookie file
//!   or writing non-empty cookies.
//! - Uses `crate::core::env::APP_DATA_DIRECTORY` ("Fleet Desktop") so it never collides with
//!   the shipped Electron app's secrets.
//! - Never logs keys, ciphertexts, or cookie values.

use std::sync::{Arc, OnceLock};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::Engine;
use rand::RngCore;

#[cfg(any(target_os = "macos", windows))]
use crate::core::env::APP_DATA_DIRECTORY;

use super::registry::CookieCipher;

#[cfg(target_os = "macos")]
const KEYCHAIN_ACCOUNT: &str = "desktop-relay-cookies-v1";
const CIPHER_VERSION_AES_GCM: u8 = 1;
#[cfg(windows)]
const CIPHER_VERSION_DPAPI: u8 = 2;
#[cfg(windows)]
const DPAPI_ENTROPY_SUFFIX: &str = "::desktop-relay-cookies-v1";
const NONCE_LEN: usize = 12;
const KEY_LEN: usize = 32;

pub fn build_cookie_cipher(packaged: bool) -> Arc<dyn CookieCipher> {
    let mock = !packaged
        && std::env::var("FLEET_E2E_DESKTOP_MOCK_KEYCHAIN").as_deref() == Ok("1");
    if mock {
        return Arc::new(MemoryCookieCipher::new());
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(KeychainCookieCipher::new())
    }
    #[cfg(windows)]
    {
        Arc::new(DpapiCookieCipher::new())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        Arc::new(UnavailableCookieCipher)
    }
}

fn encrypt_with_key(key: &[u8; KEY_LEN], plaintext: &str) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "cipher_init_failed".to_owned())?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let ciphertext = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plaintext.as_bytes())
        .map_err(|_| "cipher_encrypt_failed".to_owned())?;
    let mut out = Vec::with_capacity(1 + NONCE_LEN + ciphertext.len());
    out.push(CIPHER_VERSION_AES_GCM);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

fn decrypt_with_key(key: &[u8; KEY_LEN], ciphertext_b64: &str) -> Result<String, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(ciphertext_b64)
        .map_err(|_| "cipher_decode_failed".to_owned())?;
    if raw.len() < 1 + NONCE_LEN + 16 || raw[0] != CIPHER_VERSION_AES_GCM {
        return Err("cipher_invalid_format".to_owned());
    }
    let nonce = Nonce::from_slice(&raw[1..1 + NONCE_LEN]);
    let ct = &raw[1 + NONCE_LEN..];
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "cipher_init_failed".to_owned())?;
    let plain = cipher
        .decrypt(nonce, ct)
        .map_err(|_| "cipher_decrypt_failed".to_owned())?;
    String::from_utf8(plain).map_err(|_| "cipher_utf8_failed".to_owned())
}

/// In-memory AES-256-GCM cipher used only when `FLEET_E2E_DESKTOP_MOCK_KEYCHAIN=1` on unpackaged builds.
struct MemoryCookieCipher {
    key: OnceLock<[u8; KEY_LEN]>,
}

impl MemoryCookieCipher {
    fn new() -> Self {
        Self {
            key: OnceLock::new(),
        }
    }

    fn key(&self) -> &[u8; KEY_LEN] {
        self.key.get_or_init(|| {
            let mut k = [0u8; KEY_LEN];
            rand::rng().fill_bytes(&mut k);
            k
        })
    }
}

impl CookieCipher for MemoryCookieCipher {
    fn encrypt(&self, plaintext: &str) -> Result<String, String> {
        encrypt_with_key(self.key(), plaintext)
    }

    fn decrypt(&self, ciphertext: &str) -> Result<String, String> {
        decrypt_with_key(self.key(), ciphertext)
    }
}

/// Lazy macOS Keychain-backed AES-256-GCM cipher.
#[cfg(target_os = "macos")]
struct KeychainCookieCipher {
    cached_key: parking_lot::Mutex<Option<[u8; KEY_LEN]>>,
}

#[cfg(target_os = "macos")]
impl KeychainCookieCipher {
    fn new() -> Self {
        Self {
            cached_key: parking_lot::Mutex::new(None),
        }
    }

    fn load_key(&self, create_if_missing: bool) -> Result<[u8; KEY_LEN], String> {
        {
            let guard = self.cached_key.lock();
            if let Some(k) = *guard {
                return Ok(k);
            }
        }

        let existing =
            security_framework::passwords::get_generic_password(APP_DATA_DIRECTORY, KEYCHAIN_ACCOUNT);
        let key: [u8; KEY_LEN] = match existing {
            Ok(bytes) if bytes.len() == KEY_LEN => {
                let mut arr = [0u8; KEY_LEN];
                arr.copy_from_slice(&bytes);
                arr
            }
            _ if create_if_missing => {
                let mut arr = [0u8; KEY_LEN];
                rand::rng().fill_bytes(&mut arr);
                security_framework::passwords::set_generic_password(
                    APP_DATA_DIRECTORY,
                    KEYCHAIN_ACCOUNT,
                    &arr,
                )
                .map_err(|_| "keychain_store_failed".to_owned())?;
                arr
            }
            _ => return Err("keychain_key_missing".to_owned()),
        };

        *self.cached_key.lock() = Some(key);
        Ok(key)
    }
}

#[cfg(target_os = "macos")]
impl CookieCipher for KeychainCookieCipher {
    fn encrypt(&self, plaintext: &str) -> Result<String, String> {
        let key = self.load_key(true)?;
        encrypt_with_key(&key, plaintext)
    }

    fn decrypt(&self, ciphertext: &str) -> Result<String, String> {
        let key = self.load_key(false)?;
        decrypt_with_key(&key, ciphertext)
    }
}

/// Lazy Windows DPAPI (Current User scope) cookie cipher.
/// Performs zero Win32 calls on construction; calls `CryptProtectData` / `CryptUnprotectData`
/// only when encrypting non-empty cookies or decrypting an existing encrypted store.
#[cfg(windows)]
struct DpapiCookieCipher {
    entropy: Vec<u8>,
    description: Vec<u16>,
}

#[cfg(windows)]
impl DpapiCookieCipher {
    fn new() -> Self {
        let mut entropy = Vec::with_capacity(APP_DATA_DIRECTORY.len() + DPAPI_ENTROPY_SUFFIX.len());
        entropy.extend_from_slice(APP_DATA_DIRECTORY.as_bytes());
        entropy.extend_from_slice(DPAPI_ENTROPY_SUFFIX.as_bytes());
        let description: Vec<u16> = APP_DATA_DIRECTORY
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        Self {
            entropy,
            description,
        }
    }
}

#[cfg(windows)]
impl CookieCipher for DpapiCookieCipher {
    fn encrypt(&self, plaintext: &str) -> Result<String, String> {
        use windows::{
            core::PCWSTR,
            Win32::{
                Foundation::{LocalFree, HLOCAL},
                Security::Cryptography::{
                    CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
                },
            },
        };

        let in_bytes = plaintext.as_bytes();
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(in_bytes.len()).map_err(|_| "dpapi_input_too_large".to_owned())?,
            pbData: in_bytes.as_ptr().cast_mut(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: self.entropy.len() as u32,
            pbData: self.entropy.as_ptr().cast_mut(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB::default();

        unsafe {
            // Current-user scope (CRYPTPROTECT_LOCAL_MACHINE is NOT set) + UI forbidden.
            CryptProtectData(
                &in_blob,
                PCWSTR(self.description.as_ptr()),
                Some(&entropy_blob),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
            .map_err(|_| "dpapi_encrypt_failed".to_owned())?;
        }

        let result = if out_blob.pbData.is_null() || out_blob.cbData == 0 {
            Err("dpapi_encrypt_empty".to_owned())
        } else {
            let slice =
                unsafe { std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize) };
            let mut framed = Vec::with_capacity(1 + slice.len());
            framed.push(CIPHER_VERSION_DPAPI);
            framed.extend_from_slice(slice);
            Ok(base64::engine::general_purpose::STANDARD.encode(framed))
        };

        if !out_blob.pbData.is_null() {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(out_blob.pbData.cast())));
            }
        }
        result
    }

    fn decrypt(&self, ciphertext_b64: &str) -> Result<String, String> {
        use windows::Win32::{
            Foundation::{LocalFree, HLOCAL},
            Security::Cryptography::{
                CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
            },
        };

        let raw = base64::engine::general_purpose::STANDARD
            .decode(ciphertext_b64)
            .map_err(|_| "dpapi_decode_failed".to_owned())?;
        if raw.len() < 2 || raw[0] != CIPHER_VERSION_DPAPI {
            return Err("dpapi_invalid_format".to_owned());
        }
        let ct = &raw[1..];
        let in_blob = CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(ct.len()).map_err(|_| "dpapi_input_too_large".to_owned())?,
            pbData: ct.as_ptr().cast_mut(),
        };
        let entropy_blob = CRYPT_INTEGER_BLOB {
            cbData: self.entropy.len() as u32,
            pbData: self.entropy.as_ptr().cast_mut(),
        };
        let mut out_blob = CRYPT_INTEGER_BLOB::default();

        unsafe {
            CryptUnprotectData(
                &in_blob,
                None,
                Some(&entropy_blob),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
            .map_err(|_| "dpapi_decrypt_failed".to_owned())?;
        }

        let result = if out_blob.pbData.is_null() {
            Err("dpapi_decrypt_empty".to_owned())
        } else {
            let slice = unsafe {
                std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize)
            };
            let plain = String::from_utf8(slice.to_vec())
                .map_err(|_| "dpapi_utf8_failed".to_owned());
            // Zeroize DPAPI plaintext buffer before freeing.
            slice.fill(0);
            plain
        };

        if !out_blob.pbData.is_null() {
            unsafe {
                let _ = LocalFree(Some(HLOCAL(out_blob.pbData.cast())));
            }
        }
        result
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
struct UnavailableCookieCipher;

#[cfg(not(any(target_os = "macos", windows)))]
impl CookieCipher for UnavailableCookieCipher {
    fn encrypt(&self, _plaintext: &str) -> Result<String, String> {
        Err("cookie_cipher_unavailable".to_owned())
    }

    fn decrypt(&self, _ciphertext: &str) -> Result<String, String> {
        Err("cookie_cipher_unavailable".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_cipher_roundtrips_and_rejects_tampering() {
        let cipher = MemoryCookieCipher::new();
        let ct = cipher.encrypt("{\"r1\":{\"cookies\":[]}}").unwrap();
        assert_ne!(ct, "{\"r1\":{\"cookies\":[]}}");
        let pt = cipher.decrypt(&ct).unwrap();
        assert_eq!(pt, "{\"r1\":{\"cookies\":[]}}");

        // Tampered ciphertext must fail authentication.
        let mut raw = base64::engine::general_purpose::STANDARD.decode(&ct).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0xff;
        let bad = base64::engine::general_purpose::STANDARD.encode(raw);
        assert!(cipher.decrypt(&bad).is_err());
    }
}
