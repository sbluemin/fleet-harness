//! Safe Console lock slot recovery (`fleet console start --recover` / Desktop recover button).
//! Ports `runtime/fleet-protocol/foundation/lifecycle/lock-recover.ts` verbatim:
//! never deletes symlinks, foreign-owned entries, a live Console's lock, or an active update's lock.

use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, PermissionsExt};

use chrono::DateTime;
use serde_json::Value;

use super::lifecycle::{
    self, current_boot_session, is_lock_author_replaced, is_pid_alive, now_epoch_ms,
    observe_lock_file_with_boot, LockFileObservation,
};

const UPDATE_PROGRESS_FILE: &str = "update-progress.json";
const UPDATE_RUNNING_PHASES: &[&str] = &[
    "starting",
    "preflight-ok",
    "stopping-console",
    "installing",
    "starting-daemon",
];
const UPDATE_PROGRESS_STALE_MS: i64 = 10 * 60 * 1_000;

#[derive(Debug, Clone)]
pub enum LockRecoverResult {
    Cleared { removed: Vec<PathBuf> },
    Absent,
    Refused { code: &'static str, reason: String },
}

enum ExpectedLock {
    Absent,
    Present(Vec<u8>),
}

/// Clears one Console slot's lock, reclaim markers, and dead staging leftovers after user confirmation.
pub async fn recover_console_lock_slot(lock_file: &Path, data_dir: &Path) -> LockRecoverResult {
    let observed = observe_lock_file_with_boot(lock_file, current_boot_session());
    if let LockFileObservation::Refused { reason } = observed {
        let code = if reason == "it is a symbolic link" {
            "symlink"
        } else {
            "foreign_owner"
        };
        return LockRecoverResult::Refused {
            code,
            reason: lifecycle::describe_refused_console_lock(lock_file, &reason),
        };
    }

    let expected = match &observed {
        LockFileObservation::Absent => ExpectedLock::Absent,
        LockFileObservation::Owner { instance, .. } => ExpectedLock::Present(instance.bytes.clone()),
        LockFileObservation::Unknown { .. } => match read_owned_regular_lock_bytes(lock_file) {
            Ok(bytes) => ExpectedLock::Present(bytes),
            Err((code, reason)) => return LockRecoverResult::Refused { code, reason },
        },
        LockFileObservation::Refused { .. } => unreachable!(),
    };

    if let Some(reason) = active_update_reason(data_dir, now_epoch_ms()) {
        return LockRecoverResult::Refused {
            code: "active_update",
            reason,
        };
    }

    if let LockFileObservation::Owner {
        instance,
        alive: true,
        previous_boot: false,
        ..
    } = &observed
    {
        if !is_lock_author_replaced(&instance.payload).await {
            return LockRecoverResult::Refused {
                code: "live_console",
                reason: format!(
                    "pid {} is still running and was not shown to be a previous boot's process, so {} was left in place. Stop that Fleet Console before recovering the lock.",
                    instance.pid,
                    lock_file.display()
                ),
            };
        }
    }

    let Some(dir) = lock_file.parent() else {
        return LockRecoverResult::Refused {
            code: "unreadable",
            reason: "lock directory missing".into(),
        };
    };
    let names = list_dir_names(dir);
    if let Some((code, reason)) = foreign_slot_entry(dir, lock_file, &names) {
        return LockRecoverResult::Refused { code, reason };
    }
    if let Some((code, reason)) = verify_expected_lock(lock_file, &expected) {
        return LockRecoverResult::Refused { code, reason };
    }

    let targets = slot_entries(lock_file, &names);
    if matches!(observed, LockFileObservation::Absent) && targets.is_empty() {
        return LockRecoverResult::Absent;
    }

    let backup = dir.join(format!(
        ".console.lock.recover-{}-{}",
        now_epoch_ms(),
        &uuid::Uuid::new_v4().simple().to_string()[..8]
    ));
    if let Err(err) = fs::create_dir(&backup) {
        return LockRecoverResult::Refused {
            code: "unreadable",
            reason: format!("could not create recovery backup ({err}); nothing was removed."),
        };
    }
    set_private_dir_mode(&backup);

    let mut removed = Vec::new();
    let lock_base = lock_file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("console.lock");

    for name in &targets {
        if let Err(err) = copy_owned_entry(&dir.join(name), &backup.join(name)) {
            let _ = fs::remove_dir_all(&backup);
            return LockRecoverResult::Refused {
                code: "unreadable",
                reason: format!("recovery stopped before the slot was cleared ({err})."),
            };
        }
    }

    if let Some(reason) = active_update_reason(data_dir, now_epoch_ms()) {
        let _ = fs::remove_dir_all(&backup);
        return LockRecoverResult::Refused {
            code: "active_update",
            reason,
        };
    }
    if let Some((code, reason)) = verify_expected_lock(lock_file, &expected) {
        let _ = fs::remove_dir_all(&backup);
        return LockRecoverResult::Refused { code, reason };
    }

    for name in &targets {
        let entry = dir.join(name);
        if name == lock_base {
            if let Some((code, reason)) = verify_expected_lock(lock_file, &expected) {
                if removed.is_empty() {
                    let _ = fs::remove_dir_all(&backup);
                }
                return LockRecoverResult::Refused { code, reason };
            }
        } else if !is_owned_non_symlink(&entry) {
            continue;
        }
        let rm_res = if entry.is_dir() {
            fs::remove_dir_all(&entry)
        } else {
            fs::remove_file(&entry)
        };
        match rm_res {
            Ok(()) => removed.push(entry),
            Err(err) if err.kind() == ErrorKind::NotFound => {}
            Err(err) => {
                if removed.is_empty() {
                    let _ = fs::remove_dir_all(&backup);
                }
                return LockRecoverResult::Refused {
                    code: "unreadable",
                    reason: format!(
                        "recovery stopped before the slot was cleared ({err}). Already copied entries are in {}.",
                        backup.display()
                    ),
                };
            }
        }
    }

    LockRecoverResult::Cleared { removed }
}

fn read_owned_regular_lock_bytes(lock_file: &Path) -> Result<Vec<u8>, (&'static str, String)> {
    let meta = fs::symlink_metadata(lock_file).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            (
                "lock_changed",
                "the lock changed while recovery was checking it; nothing was removed.".into(),
            )
        } else {
            (
                "unreadable",
                format!("the lock could not be read ({err}); nothing was removed."),
            )
        }
    })?;
    if meta.file_type().is_symlink() {
        return Err((
            "symlink",
            lifecycle::describe_refused_console_lock(lock_file, "it is a symbolic link"),
        ));
    }
    if let Some(other_uid) = foreign_owner_uid(&meta) {
        return Err((
            "foreign_owner",
            lifecycle::describe_refused_console_lock(
                lock_file,
                &format!("it is owned by uid {other_uid}"),
            ),
        ));
    }
    if !meta.file_type().is_file() {
        return Err((
            "not_regular_file",
            format!(
                "the lock {} is not a regular file; nothing was removed.",
                lock_file.display()
            ),
        ));
    }
    fs::read(lock_file).map_err(|err| {
        if err.kind() == ErrorKind::NotFound {
            (
                "lock_changed",
                "the lock changed while recovery was checking it; nothing was removed.".into(),
            )
        } else {
            (
                "unreadable",
                format!("the lock could not be read ({err}); nothing was removed."),
            )
        }
    })
}

fn verify_expected_lock(lock_file: &Path, expected: &ExpectedLock) -> Option<(&'static str, String)> {
    let meta = match fs::symlink_metadata(lock_file) {
        Ok(m) => m,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return match expected {
                ExpectedLock::Absent => None,
                ExpectedLock::Present(_) => Some((
                    "lock_changed",
                    "the lock changed while recovery was checking it; nothing was removed.".into(),
                )),
            };
        }
        Err(err) => {
            return Some((
                "unreadable",
                format!("the lock could not be verified ({err}); nothing was removed."),
            ));
        }
    };
    let ExpectedLock::Present(expected_bytes) = expected else {
        return Some((
            "lock_changed",
            "a new lock appeared while recovery was checking the slot; nothing was removed.".into(),
        ));
    };
    if meta.file_type().is_symlink() {
        return Some((
            "symlink",
            lifecycle::describe_refused_console_lock(lock_file, "it is a symbolic link"),
        ));
    }
    if let Some(other_uid) = foreign_owner_uid(&meta) {
        return Some((
            "foreign_owner",
            lifecycle::describe_refused_console_lock(
                lock_file,
                &format!("it is owned by uid {other_uid}"),
            ),
        ));
    }
    if !meta.file_type().is_file() {
        return Some((
            "not_regular_file",
            "the lock changed into something that is not a regular lock file; nothing was removed."
                .into(),
        ));
    }
    let current_bytes = match fs::read(lock_file) {
        Ok(b) => b,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Some((
                "lock_changed",
                "the lock changed while recovery was checking it; nothing was removed.".into(),
            ));
        }
        Err(err) => {
            return Some((
                "unreadable",
                format!("the lock could not be verified ({err}); nothing was removed."),
            ));
        }
    };
    if current_bytes != *expected_bytes {
        return Some((
            "lock_changed",
            "the lock changed while recovery was checking it; nothing was removed.".into(),
        ));
    }
    None
}

fn active_update_reason(data_dir: &Path, now_ms: i64) -> Option<String> {
    let raw = fs::read_to_string(data_dir.join(UPDATE_PROGRESS_FILE)).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let obj = val.as_object()?;
    let phase = obj.get("phase")?.as_str()?;
    if !UPDATE_RUNNING_PHASES.contains(&phase) {
        return None;
    }
    if let Some(pid) = obj.get("workerPid").and_then(Value::as_u64).filter(|&p| p > 0) {
        if !is_pid_alive(pid as u32) {
            return None;
        }
        return Some(format!(
            "an update is still running (worker pid {pid}); the lock was left in place."
        ));
    }
    if let Some(updated_at) = obj.get("updatedAt").and_then(Value::as_str) {
        if let Ok(dt) = DateTime::parse_from_rfc3339(updated_at) {
            if now_ms - dt.timestamp_millis() > UPDATE_PROGRESS_STALE_MS {
                return None;
            }
        }
    }
    Some("an update progress record is still running and its worker could not be shown to have exited; the lock was left in place.".into())
}

fn list_dir_names(dir: &Path) -> Vec<String> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect()
}

fn is_slot_name(base: &str, name: &str) -> bool {
    name == base
        || name.starts_with(&format!(".{base}.claim-"))
        || name.starts_with(&format!(".{base}.tmp-"))
        || name.starts_with(&format!(".{base}.ctmp-"))
}

fn foreign_slot_entry(
    dir: &Path,
    lock_file: &Path,
    names: &[String],
) -> Option<(&'static str, String)> {
    let base = lock_file.file_name().and_then(|n| n.to_str()).unwrap_or("console.lock");
    for name in names {
        if !is_slot_name(base, name) {
            continue;
        }
        let entry = dir.join(name);
        let Ok(meta) = fs::symlink_metadata(&entry) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            return Some((
                "symlink",
                format!("Refusing {}: it is a symbolic link. It was not removed.", entry.display()),
            ));
        }
        if let Some(other_uid) = foreign_owner_uid(&meta) {
            return Some((
                "foreign_owner",
                format!(
                    "Refusing {}: it is owned by uid {other_uid}. It was not removed.",
                    entry.display(),
                ),
            ));
        }
        if meta.is_dir() {
            let owner = entry.join("owner.json");
            if let Ok(om) = fs::symlink_metadata(&owner) {
                if om.file_type().is_symlink() {
                    return Some((
                        "symlink",
                        format!("Refusing {}: it is a symbolic link. It was not removed.", owner.display()),
                    ));
                }
                if let Some(other_uid) = foreign_owner_uid(&om) {
                    return Some((
                        "foreign_owner",
                        format!(
                            "Refusing {}: it is owned by uid {other_uid}. It was not removed.",
                            owner.display(),
                        ),
                    ));
                }
            }
        }
    }
    None
}

fn slot_entries(lock_file: &Path, names: &[String]) -> Vec<String> {
    let base = lock_file.file_name().and_then(|n| n.to_str()).unwrap_or("console.lock");
    let mut selected = Vec::new();
    if names.iter().any(|n| n == base) {
        selected.push(base.to_string());
    }
    for name in names {
        if name == base || !is_slot_name(base, name) {
            continue;
        }
        if is_live_staging(name, base) {
            continue;
        }
        selected.push(name.clone());
    }
    selected
}

fn is_live_staging(name: &str, base: &str) -> bool {
    let tmp_prefix = format!(".{base}.tmp-");
    let ctmp_prefix = format!(".{base}.ctmp-");
    let rest = name
        .strip_prefix(&tmp_prefix)
        .or_else(|| name.strip_prefix(&ctmp_prefix));
    let Some(rest) = rest else { return false };
    let Some((pid_str, _)) = rest.split_once('-') else {
        return false;
    };
    let Ok(pid) = pid_str.parse::<u32>() else {
        return false;
    };
    pid > 0 && is_pid_alive(pid)
}

fn is_owned_non_symlink(entry: &Path) -> bool {
    let Ok(meta) = fs::symlink_metadata(entry) else {
        return false;
    };
    !meta.file_type().is_symlink() && foreign_owner_uid(&meta).is_none()
}

fn foreign_owner_uid(meta: &fs::Metadata) -> Option<u32> {
    #[cfg(unix)]
    {
        let uid = unsafe { libc::getuid() };
        (meta.uid() != uid).then_some(meta.uid())
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn set_private_dir_mode(path: &Path) {
    #[cfg(unix)]
    {
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
}

fn copy_owned_entry(from: &Path, to: &Path) -> std::io::Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        return Err(std::io::Error::new(
            ErrorKind::PermissionDenied,
            format!("refusing to copy symbolic link {}", from.display()),
        ));
    }
    if meta.is_dir() {
        fs::create_dir_all(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_owned_entry(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else {
        fs::copy(from, to)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn recover_clears_ownerless_and_refuses_symlink_and_live_process() {
        let tmp = std::env::temp_dir().join(format!("fleet-recover-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        set_private_dir_mode(&tmp);

        let lock = tmp.join("console.lock");

        // 1) Ownerless empty lock -> cleared.
        fs::write(&lock, "").unwrap();
        #[cfg(unix)]
        fs::set_permissions(&lock, fs::Permissions::from_mode(0o600)).unwrap();
        match recover_console_lock_slot(&lock, &tmp).await {
            LockRecoverResult::Cleared { removed } => assert!(!removed.is_empty()),
            other => panic!("expected cleared, got {other:?}"),
        }
        assert!(!lock.exists());

        // 2) Symlink lock -> refused with symlink, never removed.
        #[cfg(unix)]
        {
            let target = tmp.join("real");
            fs::write(&target, "keep").unwrap();
            std::os::unix::fs::symlink(&target, &lock).unwrap();
            match recover_console_lock_slot(&lock, &tmp).await {
                LockRecoverResult::Refused { code, .. } => assert_eq!(code, "symlink"),
                other => panic!("expected symlink refusal, got {other:?}"),
            }
            assert!(fs::symlink_metadata(&lock).is_ok());
            fs::remove_file(&lock).unwrap();
        }

        // 3) Active update progress with live workerPid (self) -> refused with active_update.
        fs::write(&lock, "").unwrap();
        fs::write(
            tmp.join("update-progress.json"),
            serde_json::json!({ "phase": "installing", "workerPid": std::process::id() }).to_string(),
        )
        .unwrap();
        match recover_console_lock_slot(&lock, &tmp).await {
            LockRecoverResult::Refused { code, .. } => assert_eq!(code, "active_update"),
            other => panic!("expected active_update refusal, got {other:?}"),
        }
        assert!(lock.exists());

        let _ = fs::remove_dir_all(&tmp);
    }
}
