//! Lazy AES-256-GCM cookie encryption backed by macOS Keychain (`Fleet Console Newer`),
//! with an unpackaged-only in-memory mock (`FLEET_E2E_DESKTOP_MOCK_KEYCHAIN=1`).
//!
//! Security & UX invariants:
//! - Never touches macOS Keychain unless reading an encrypted cookie file or writing non-empty cookies.
//! - Uses service name `crate::core::env::PRODUCT_NAME` ("Fleet Console Newer") so it never collides
//!   with the shipped Electron app's keychain items.
//! - Never logs keys, ciphertexts, or cookie values.

use std::sync::{Arc, OnceLock};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::Engine;
use rand::RngCore;

use crate::core::env::PRODUCT_NAME;

use super::registry::CookieCipher;

const KEYCHAIN_ACCOUNT: &str = "desktop-relay-cookies-v1";
const CIPHER_VERSION: u8 = 1;
const NONCE_LEN: usize = 12;
const KEY_LEN: usize = 32;

pub fn build_cookie_cipher(packaged: bool) -> Arc<dyn CookieCipher> {
    let mock = !packaged
        && std::env::var("FLEET_E2E_DESKTOP_MOCK_KEYCHAIN").as_deref() == Ok("1");
    if mock {
        Arc::new(MemoryCookieCipher::new())
    } else {
        Arc::new(KeychainCookieCipher::new())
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
    out.push(CIPHER_VERSION);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    Ok(base64::engine::general_purpose::STANDARD.encode(out))
}

fn decrypt_with_key(key: &[u8; KEY_LEN], ciphertext_b64: &str) -> Result<String, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(ciphertext_b64)
        .map_err(|_| "cipher_decode_failed".to_owned())?;
    if raw.len() < 1 + NONCE_LEN + 16 || raw[0] != CIPHER_VERSION {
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
struct KeychainCookieCipher {
    cached_key: parking_lot::Mutex<Option<[u8; KEY_LEN]>>,
}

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
            security_framework::passwords::get_generic_password(PRODUCT_NAME, KEYCHAIN_ACCOUNT);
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
                    PRODUCT_NAME,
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
