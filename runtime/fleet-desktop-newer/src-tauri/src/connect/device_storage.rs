//! Main-process persistent device storage (`desktop-device-storage.json`), matching
//! `runtime/fleet-desktop/src/device-storage.ts`.

use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::task::JoinHandle;

use crate::core::bridge::BridgeError;

pub const DEFAULT_DEVICE_STORAGE_MAX_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_STORAGE_BATCH_ENTRIES: usize = 64;
pub const MAX_STORAGE_KEY_LENGTH: usize = 256;
const DEFAULT_FLUSH_DELAY_MS: u64 = 200;
const PRIVATE_DIR_MODE: u32 = 0o700;
static STORAGE_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone)]
pub struct StorageEntry {
    pub key: String,
    pub value: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct PersistedStorageFile {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    entries: BTreeMap<String, String>,
}

struct State {
    data: BTreeMap<String, String>,
    total_bytes: usize,
    dirty: bool,
    flush_task: Option<JoinHandle<()>>,
}

pub struct DeviceStorage {
    path: PathBuf,
    max_bytes: usize,
    flush_delay: Duration,
    state: Mutex<State>,
    /// Serializes snapshot + atomic rename (lock order: ALWAYS `write_lock` -> `state`).
    write_lock: Mutex<()>,
}

impl DeviceStorage {
    pub fn open(path: PathBuf) -> Arc<Self> {
        Self::open_with_options(path, DEFAULT_DEVICE_STORAGE_MAX_BYTES, Duration::from_millis(DEFAULT_FLUSH_DELAY_MS))
    }

    pub fn open_with_options(path: PathBuf, max_bytes: usize, flush_delay: Duration) -> Arc<Self> {
        let mut data = BTreeMap::new();
        let mut total_bytes = 0usize;

        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(Value::Object(root)) = serde_json::from_str::<Value>(&raw) {
                if let Some(Value::Object(entries)) = root.get("entries") {
                    for (key, value) in entries {
                        if !is_valid_storage_key(key) {
                            continue;
                        }
                        let Some(val_str) = value.as_str() else { continue };
                        let delta = key.len() + val_str.len();
                        if total_bytes.saturating_add(delta) > max_bytes {
                            continue;
                        }
                        data.insert(key.clone(), val_str.to_owned());
                        total_bytes += delta;
                    }
                }
            }
        }

        Arc::new(Self {
            path,
            max_bytes,
            flush_delay,
            state: Mutex::new(State {
                data,
                total_bytes,
                dirty: false,
                flush_task: None,
            }),
            write_lock: Mutex::new(()),
        })
    }

    pub fn snapshot(&self) -> Value {
        let state = self.state.lock();
        let mut map = Map::with_capacity(state.data.len());
        for (k, v) in &state.data {
            map.insert(k.clone(), Value::String(v.clone()));
        }
        json!({
            "entries": Value::Object(map),
            "maxBytes": self.max_bytes,
        })
    }

    #[allow(dead_code)]
    pub fn get(&self, key: &str) -> Option<String> {
        self.state.lock().data.get(key).cloned()
    }

    pub fn apply_entries(self: &Arc<Self>, entries: &[StorageEntry]) -> Value {
        if entries.is_empty() {
            return json!({ "ok": false, "reason": "invalid" });
        }

        let mut state = self.state.lock();
        let mut next = state.data.clone();
        for entry in entries {
            if !is_valid_storage_key(&entry.key) {
                return json!({ "ok": false, "reason": "invalid" });
            }
            match &entry.value {
                None => {
                    next.remove(&entry.key);
                }
                Some(v) => {
                    next.insert(entry.key.clone(), v.clone());
                }
            }
        }

        let next_bytes: usize = next.iter().map(|(k, v)| k.len() + v.len()).sum();
        if next_bytes > self.max_bytes {
            return json!({ "ok": false, "reason": "quota_exceeded" });
        }

        state.data = next;
        state.total_bytes = next_bytes;
        self.schedule_flush_locked(&mut state);
        json!({ "ok": true })
    }

    pub fn remove_prefix(self: &Arc<Self>, prefix: &str) -> usize {
        if prefix.is_empty() {
            return 0;
        }
        let mut state = self.state.lock();
        let keys: Vec<String> = state
            .data
            .keys()
            .filter(|k| k.starts_with(prefix))
            .cloned()
            .collect();
        if keys.is_empty() {
            return 0;
        }
        let mut removed = 0usize;
        for key in keys {
            if let Some(val) = state.data.remove(&key) {
                state.total_bytes = state.total_bytes.saturating_sub(key.len() + val.len());
                removed += 1;
            }
        }
        if removed > 0 {
            self.schedule_flush_locked(&mut state);
        }
        removed
    }

    pub fn flush(&self) {
        let _write_guard = self.write_lock.lock();
        let snapshot_to_write = {
            let mut state = self.state.lock();
            if let Some(handle) = state.flush_task.take() {
                handle.abort();
            }
            if !state.dirty {
                return;
            }
            state.dirty = false;
            state.data.clone()
        };
        write_storage_atomic(&self.path, &snapshot_to_write);
    }

    fn schedule_flush_locked(self: &Arc<Self>, state: &mut State) {
        state.dirty = true;
        if state.flush_task.is_some() {
            return;
        }
        let this = Arc::clone(self);
        let delay = self.flush_delay;
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            let handle = rt.spawn(async move {
                tokio::time::sleep(delay).await;
                let _ = tokio::task::spawn_blocking(move || {
                    let _write_guard = this.write_lock.lock();
                    let snapshot_to_write = {
                        let mut st = this.state.lock();
                        st.flush_task = None;
                        if !st.dirty {
                            return;
                        }
                        st.dirty = false;
                        st.data.clone()
                    };
                    write_storage_atomic(&this.path, &snapshot_to_write);
                })
                .await;
            });
            state.flush_task = Some(handle);
        } else {
            // Outside an async runtime (e.g., synchronous unit tests): flush immediately.
            state.dirty = false;
            let snapshot = state.data.clone();
            write_storage_atomic(&self.path, &snapshot);
        }
    }
}

fn ensure_private_dir(dir: &Path) -> std::io::Result<()> {
    let existed = dir.exists();
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    if !existed {
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(PRIVATE_DIR_MODE));
    }
    Ok(())
}

fn write_storage_atomic(path: &PathBuf, data: &BTreeMap<String, String>) {
    let payload = PersistedStorageFile {
        schema_version: 1,
        entries: data.clone(),
    };
    let Ok(mut json) = serde_json::to_string(&payload) else { return };
    json.push('\n');
    if let Some(parent) = path.parent() {
        if ensure_private_dir(parent).is_err() {
            return;
        }
    }
    let seq = STORAGE_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = PathBuf::from(format!("{}.{}.{}.tmp", path.display(), std::process::id(), seq));
    let ok = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp, path)?;
        Ok(())
    })()
    .is_ok();
    if !ok {
        let _ = fs::remove_file(&tmp);
    }
}

pub fn is_valid_storage_key(key: &str) -> bool {
    !key.is_empty()
        && key.encode_utf16().count() <= MAX_STORAGE_KEY_LENGTH
        && !key.contains('\0')
}

/// Validates `shell.storageSet` arguments identically to `bridge/shell.ts`.
pub fn validate_storage_set_args(raw: &Value) -> Result<Vec<StorageEntry>, BridgeError> {
    let obj = raw.as_object().ok_or(BridgeError::InvalidArgs)?;
    let arr = obj.get("entries").and_then(Value::as_array).ok_or(BridgeError::InvalidArgs)?;
    if arr.is_empty() || arr.len() > MAX_STORAGE_BATCH_ENTRIES {
        return Err(BridgeError::InvalidArgs);
    }
    let mut entries = Vec::with_capacity(arr.len());
    for item in arr {
        let rec = item.as_object().ok_or(BridgeError::InvalidArgs)?;
        let key = rec.get("key").and_then(Value::as_str).ok_or(BridgeError::InvalidArgs)?;
        if !is_valid_storage_key(key) {
            return Err(BridgeError::InvalidArgs);
        }
        let value = match rec.get("value") {
            Some(Value::Null) => None,
            Some(Value::String(s)) => Some(s.clone()),
            _ => return Err(BridgeError::InvalidArgs),
        };
        entries.push(StorageEntry {
            key: key.to_owned(),
            value,
        });
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_existing_electron_format_and_enforces_quota() {
        let dir = std::env::temp_dir().join(format!("fleet-storage-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("desktop-device-storage.json");
        fs::write(&path, "{\"schemaVersion\":1,\"entries\":{\"a\":\"1\",\"c:r1:k\":\"v\"}}\n").unwrap();

        let store = DeviceStorage::open_with_options(path.clone(), 32, Duration::from_millis(10));
        assert_eq!(store.get("a").as_deref(), Some("1"));
        assert_eq!(store.get("c:r1:k").as_deref(), Some("v"));

        // Exceeding quota leaves state untouched.
        let res = store.apply_entries(&[StorageEntry {
            key: "big".into(),
            value: Some("x".repeat(40)),
        }]);
        assert_eq!(res["ok"], false);
        assert_eq!(res["reason"], "quota_exceeded");
        assert_eq!(store.get("big"), None);

        // Prefix removal clears only matching keys.
        assert_eq!(store.remove_prefix("c:r1:"), 1);
        assert_eq!(store.get("c:r1:k"), None);
        assert_eq!(store.get("a").as_deref(), Some("1"));

        store.flush();
        let reloaded = DeviceStorage::open_with_options(path, 32, Duration::from_millis(10));
        assert_eq!(reloaded.get("a").as_deref(), Some("1"));
        assert_eq!(reloaded.get("c:r1:k"), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn creates_missing_parent_dir_with_0700_on_first_write() {
        let root = std::env::temp_dir().join(format!("fleet-storage-first-{}", uuid::Uuid::new_v4()));
        let user_data = root.join("nested").join("Fleet Console Newer");
        let path = user_data.join("desktop-device-storage.json");
        assert!(!user_data.exists());

        let store = DeviceStorage::open_with_options(path.clone(), 1024, Duration::from_millis(10));
        let res = store.apply_entries(&[StorageEntry {
            key: "theme".into(),
            value: Some("dark".into()),
        }]);
        assert_eq!(res["ok"], true);
        store.flush();

        assert!(path.exists());
        #[cfg(unix)]
        assert_eq!(fs::metadata(&user_data).unwrap().permissions().mode() & 0o777, 0o700);
        let reloaded = DeviceStorage::open_with_options(path, 1024, Duration::from_millis(10));
        assert_eq!(reloaded.get("theme").as_deref(), Some("dark"));
        let _ = fs::remove_dir_all(&root);
    }
}
