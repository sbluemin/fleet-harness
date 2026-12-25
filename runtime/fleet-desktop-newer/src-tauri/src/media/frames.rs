//! Ephemeral frame store backing `GET fleet-desktop://app/__frame/<id>`.
//!
//! Large captured frames bypass the JSON/base64 bridge and are handed to the
//! requesting document once via the custom scheme handler (`connect`). Every
//! stored frame is bound to its owning webview label so another document cannot
//! read it, and stale unread frames are pruned automatically.

use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock,
    },
    time::{Duration, Instant},
};

use bytes::Bytes;
use parking_lot::Mutex;

const FRAME_TTL: Duration = Duration::from_secs(10);
const MAX_STORED_FRAMES: usize = 32;

struct Entry {
    label: String,
    #[allow(dead_code)]
    bytes: Bytes,
    inserted_at: Instant,
}

static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static FRAMES: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// Store a captured frame for `label` and return its opaque single-use id.
#[allow(dead_code)]
pub fn put(label: &str, bytes: Bytes) -> String {
    let now = Instant::now();
    let seq = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let id = format!("{seq:x}-{}", uuid::Uuid::new_v4().simple());

    let mut store = FRAMES.lock();
    store.retain(|_, entry| now.duration_since(entry.inserted_at) <= FRAME_TTL);
    while store.len() >= MAX_STORED_FRAMES {
        let oldest = store
            .iter()
            .min_by_key(|(_, entry)| entry.inserted_at)
            .map(|(key, _)| key.clone());
        let Some(oldest) = oldest else { break };
        store.remove(&oldest);
    }
    store.insert(
        id.clone(),
        Entry {
            label: label.to_owned(),
            bytes,
            inserted_at: now,
        },
    );
    id
}

/// Take a stored frame once if it exists, has not expired, and belongs to `label`.
#[allow(dead_code)]
pub fn take(id: &str, label: &str) -> Option<Bytes> {
    let now = Instant::now();
    let mut store = FRAMES.lock();
    let entry = store.get(id)?;
    if entry.label != label {
        return None;
    }
    let entry = store.remove(id)?;
    if now.duration_since(entry.inserted_at) > FRAME_TTL {
        return None;
    }
    Some(entry.bytes)
}

/// Drop all frames owned by `label` when its document navigates away or closes.
pub fn clear_label(label: &str) {
    FRAMES.lock().retain(|_, entry| entry.label != label);
}
