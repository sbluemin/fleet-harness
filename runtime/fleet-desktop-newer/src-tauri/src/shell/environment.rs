//! Managed Console environment, owner id, child-env sanitization, and dev runtime resolution.
//! Ports `runtime/fleet-desktop/src/environment.ts`, `child-env.ts`, and `resource-paths.ts`.
#![allow(dead_code)]

use std::{
    collections::{HashMap, HashSet},
    env,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
#[cfg(target_os = "macos")]
use std::{process::Stdio, time::Duration};

use serde_json::Value;

use crate::core::{env::DesktopEnv, Result};
use super::lifecycle::DESKTOP_PROTOCOL_VERSION;

pub const DESKTOP_OWNER_ID_ENV: &str = "FLEET_CONSOLE_OWNER_ID";
pub const DESKTOP_OWNER_KIND_ENV: &str = "FLEET_CONSOLE_OWNER_KIND";
pub const DESKTOP_PROTOCOL_VERSION_ENV: &str = "FLEET_CONSOLE_PROTOCOL_VERSION";
pub const DESKTOP_RESOURCE_ROOT_ENV: &str = "FLEET_CONSOLE_RESOURCE_ROOT";
pub const DESKTOP_DEVELOPMENT_ENV: &str = "FLEET_CONSOLE_DESKTOP_DEVELOPMENT";
pub const DESKTOP_CONSOLE_SOURCE_ENV: &str = "FLEET_DESKTOP_CONSOLE_SOURCE";
pub const DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE: &str = "github-release";
pub const UPDATE_MANAGER_ENV: &str = "FLEET_DESKTOP_UPDATE_MANAGER";
pub const CONSOLE_RELEASE_TAG_OVERRIDE_ENV: &str = "FLEET_CONSOLE_RELEASE_TAG";
pub const CONSOLE_RELEASE_EXPERIMENT_TAG_PREFIX: &str = "console-exp-";

const NODE_USE_SYSTEM_CA_ENV: &str = "NODE_USE_SYSTEM_CA";
const LOGIN_SHELL_PATH_TIMEOUT_MS: u64 = 1_000;
const LOGIN_SHELL_PATH_MAX_BYTES: usize = 8 * 1024;

const DESKTOP_CONTROL_ENV_KEYS: &[&str] = &[
    CONSOLE_RELEASE_TAG_OVERRIDE_ENV,
    DESKTOP_CONSOLE_SOURCE_ENV,
    UPDATE_MANAGER_ENV,
    DESKTOP_DEVELOPMENT_ENV,
    DESKTOP_OWNER_ID_ENV,
    DESKTOP_OWNER_KIND_ENV,
    DESKTOP_PROTOCOL_VERSION_ENV,
    DESKTOP_RESOURCE_ROOT_ENV,
    "FLEET_CONSOLE_DESKTOP_VERSION",
    "FLEET_COMPUTER_USE_HELPER",
    "FLEET_COMPUTER_USE_PLATFORM_VERSION",
    "FLEET_CONSOLE_DIR",
    "FLEET_CONSOLE_DATA_DIR",
    // Console agent-session internal keys (prevent leakage when launched inside an existing Console session).
    "FLEET_CONSOLE_SESSION_ID",
    "FLEET_CONSOLE_WORKSPACE_SESSION_ID",
    "FLEET_CONSOLE_AGENT_CALL_SESSION_ID",
    "FLEET_CONSOLE_WORKSPACE_RUN_ID",
    "FLEET_CONSOLE_PACKAGE_ROOT",
];

#[derive(Debug, Clone)]
pub struct SidecarRuntime {
    pub node_path: PathBuf,
    pub cli_path: PathBuf,
    pub service_root: PathBuf,
    pub service_version: String,
}

/// Reads or creates `<user_data>/desktop-owner-id` (dir 0700, file 0600 on POSIX).
pub fn resolve_owner_id(user_data: &Path) -> Result<String> {
    fs::create_dir_all(user_data)?;
    #[cfg(unix)]
    let _ = fs::set_permissions(user_data, fs::Permissions::from_mode(0o700));
    let owner_file = user_data.join("desktop-owner-id");
    if let Ok(existing) = fs::read_to_string(&owner_file) {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    let owner_id = uuid::Uuid::new_v4().to_string();
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts.open(&owner_file)?;
    file.write_all(format!("{owner_id}\n").as_bytes())?;
    #[cfg(unix)]
    let _ = fs::set_permissions(&owner_file, fs::Permissions::from_mode(0o600));
    Ok(owner_id)
}

/// Resolves this worktree's `runtime/fleet-console` dist and Node binary for development runs.
pub fn resolve_dev_runtime() -> Result<SidecarRuntime> {
    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    let service_root = manifest_dir
        .parent()
        .and_then(Path::parent)
        .map(|runtime_dir| runtime_dir.join("fleet-console"))
        .ok_or("could not locate worktree runtime/fleet-console")?;
    let service_root = fs::canonicalize(&service_root).unwrap_or(service_root);
    let cli_path = service_root.join("dist").join("cli.mjs");
    if !cli_path.is_file() {
        return Err(format!(
            "development fleet-console dist missing at {}",
            cli_path.display()
        )
        .into());
    }
    let node_path = resolve_development_node_path()?;
    let service_version = read_installed_version(&service_root).unwrap_or_default();
    Ok(SidecarRuntime {
        node_path,
        cli_path,
        service_root,
        service_version,
    })
}

pub fn read_installed_version(root: &Path) -> Option<String> {
    let text = fs::read_to_string(root.join("package.json")).ok()?;
    let parsed: Value = serde_json::from_str(&text).ok()?;
    parsed.get("version")?.as_str().map(ToOwned::to_owned)
}

fn resolve_development_node_path() -> Result<PathBuf> {
    for var in ["FLEET_CONSOLE_NODE_PATH", "npm_node_execpath"] {
        if let Some(val) = env::var_os(var).filter(|v| !v.is_empty()) {
            return Ok(PathBuf::from(val));
        }
    }
    let binary_name = if cfg!(target_os = "windows") { "node.exe" } else { "node" };
    if let Some(path_var) = env::var_os("PATH") {
        for dir in env::split_paths(&path_var) {
            let candidate = dir.join(binary_name);
            if is_executable_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        for fallback in [
            r"C:\Program Files\nodejs\node.exe",
            r"C:\Program Files (x86)\nodejs\node.exe",
        ] {
            let candidate = PathBuf::from(fallback);
            if is_executable_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        // Common macOS/POSIX fallback locations when launched outside an interactive shell.
        if let Some(home) = env::var_os("HOME") {
            let local_node = PathBuf::from(home).join(".local/bin/node");
            if is_executable_file(&local_node) {
                return Ok(local_node);
            }
        }
        for fallback in ["/opt/homebrew/bin/node", "/usr/local/bin/node"] {
            let candidate = PathBuf::from(fallback);
            if is_executable_file(&candidate) {
                return Ok(candidate);
            }
        }
    }
    Err("development_node_path_missing: set FLEET_CONSOLE_NODE_PATH or run through pnpm/npm".into())
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        meta.is_file() && (meta.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// Drops `NODE_OPTIONS`, `ELECTRON_*`, Desktop control variables, and inherited Console
/// session/hook variables (`FLEET_MOD_*`, `FLEET_COMPACT_*`) before passing to child.
pub fn sanitize_environment(source: &HashMap<String, String>) -> HashMap<String, String> {
    let mut next = HashMap::with_capacity(source.len());
    for (key, value) in source {
        let upper = key.to_ascii_uppercase();
        if upper == "NODE_OPTIONS"
            || upper.starts_with("ELECTRON_")
            || upper.starts_with("FLEET_MOD_")
            || upper.starts_with("FLEET_COMPACT_")
            || DESKTOP_CONTROL_ENV_KEYS.contains(&upper.as_str())
        {
            continue;
        }
        next.insert(key.clone(), value.clone());
    }
    next
}

/// Injects `NODE_USE_SYSTEM_CA=1` unless already explicitly set.
pub fn with_node_system_ca(mut env_map: HashMap<String, String>) -> HashMap<String, String> {
    let has_explicit = env_map
        .keys()
        .any(|k| k.eq_ignore_ascii_case(NODE_USE_SYSTEM_CA_ENV));
    if !has_explicit {
        env_map.insert(NODE_USE_SYSTEM_CA_ENV.into(), "1".into());
    }
    env_map
}

pub fn prepend_path_entries(
    env_map: HashMap<String, String>,
    entries: &[String],
) -> HashMap<String, String> {
    prepend_path_entries_for(env_map, entries, cfg!(target_os = "windows"))
}

/// Exact port of `child-env.ts prependPathEntries`:
/// On Windows, uses `;`, deduplicates case-insensitively, and preserves the existing `Path`/`PATH` key casing.
pub fn prepend_path_entries_for(
    mut env_map: HashMap<String, String>,
    entries: &[String],
    is_windows: bool,
) -> HashMap<String, String> {
    let separator = if is_windows { ';' } else { ':' };
    let path_key = if is_windows {
        env_map
            .keys()
            .find(|k| k.eq_ignore_ascii_case("path"))
            .cloned()
            .unwrap_or_else(|| "Path".into())
    } else {
        "PATH".into()
    };
    let existing = if is_windows {
        env_map
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("path"))
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    } else {
        env_map.get("PATH").cloned().unwrap_or_default()
    };
    let mut seen = HashSet::new();
    let mut merged = Vec::new();
    for entry in entries
        .iter()
        .map(String::as_str)
        .chain(existing.split(separator))
    {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let identity = if is_windows {
            trimmed.to_ascii_lowercase()
        } else {
            trimmed.to_string()
        };
        if !seen.insert(identity) {
            continue;
        }
        merged.push(trimmed.to_string());
    }
    if is_windows {
        let stale_keys: Vec<String> = env_map
            .keys()
            .filter(|k| k.eq_ignore_ascii_case("path"))
            .cloned()
            .collect();
        for k in stale_keys {
            env_map.remove(&k);
        }
    }
    if !merged.is_empty() {
        let sep_str = if is_windows { ";" } else { ":" };
        env_map.insert(path_key, merged.join(sep_str));
    }
    env_map
}

fn desktop_executable_search_paths(home: &Path, env_map: &HashMap<String, String>) -> Vec<String> {
    desktop_executable_search_paths_for(home, env_map, cfg!(target_os = "windows"))
}

pub fn desktop_executable_search_paths_for(
    home: &Path,
    env_map: &HashMap<String, String>,
    is_windows: bool,
) -> Vec<String> {
    let mut paths = Vec::new();
    if is_windows {
        if let Some(prefix) = read_env_ci(env_map, "npm_config_prefix") {
            let trimmed = prefix.trim();
            if !trimmed.is_empty() {
                paths.push(trimmed.to_string());
            }
        }
        if let Some(pnpm) = read_env_ci(env_map, "PNPM_HOME") {
            let trimmed = pnpm.trim();
            if !trimmed.is_empty() {
                paths.push(trimmed.to_string());
            }
        }
        if let Some(app_data) = read_env_ci(env_map, "APPDATA") {
            let trimmed = app_data.trim().trim_end_matches(['\\', '/']);
            if !trimmed.is_empty() {
                paths.push(format!("{trimmed}\\npm"));
            }
        }
        return paths;
    }
    if let Some(prefix) = read_env_ci(env_map, "npm_config_prefix") {
        if !prefix.trim().is_empty() {
            paths.push(Path::new(prefix).join("bin").display().to_string());
        }
    }
    if let Some(pnpm) = read_env_ci(env_map, "PNPM_HOME") {
        if !pnpm.trim().is_empty() {
            paths.push(pnpm.to_string());
        }
    }
    paths.push(home.join(".local/bin").display().to_string());
    paths.push(home.join("Library/pnpm").display().to_string());
    paths.push("/opt/homebrew/bin".into());
    paths.push("/usr/local/bin".into());
    paths
}

/// Reads the hydrated PATH for packaged launches:
/// - macOS: interactive login shell PATH (`$SHELL -ilc 'printf "%s" "$PATH"'`, 1s timeout)
/// - Windows: Registry Machine + User PATH (`HKLM\...\Environment\Path` + `HKCU\Environment\Path`)
pub async fn read_interactive_login_shell_path(
    packaged: bool,
    source_env: &HashMap<String, String>,
) -> Option<String> {
    if !packaged {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let sanitized = sanitize_environment(source_env);
        let shell_path = read_env_ci(&sanitized, "SHELL")?;
        if !Path::new(shell_path).is_absolute() {
            return None;
        }
        let fut = tokio::process::Command::new(shell_path)
            .args(["-ilc", "printf '%s' \"$PATH\""])
            .env_clear()
            .envs(&sanitized)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .output();
        let output = tokio::time::timeout(Duration::from_millis(LOGIN_SHELL_PATH_TIMEOUT_MS), fut)
            .await
            .ok()?
            .ok()?;
        if !output.status.success() || output.stdout.len() > LOGIN_SHELL_PATH_MAX_BYTES {
            return None;
        }
        let text = String::from_utf8(output.stdout).ok()?;
        if text.trim().is_empty() || text.bytes().any(|b| b < 0x20 || b == 0x7f) {
            return None;
        }
        Some(text)
    }
    #[cfg(target_os = "windows")]
    {
        let _ = source_env;
        super::environment_windows::read_windows_registry_path()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = source_env;
        None
    }
}

/// Builds the full sanitized child environment for the managed Console.
pub fn build_service_env(
    desktop_env: &DesktopEnv,
    uses_managed_runtime: bool,
    app_version: &str,
    service_root: &Path,
    owner_id: &str,
    agent_env: &[(String, String)],
    hydrated_path: Option<&str>,
) -> HashMap<String, String> {
    let raw_env: HashMap<String, String> = env::vars().collect();
    let sanitized = sanitize_environment(&raw_env);
    let is_windows = cfg!(target_os = "windows");
    let sep = if is_windows { ';' } else { ':' };
    let sep_str = if is_windows { ";" } else { ":" };
    let service_base = if uses_managed_runtime {
        let fallbacks = desktop_executable_search_paths(&desktop_env.home, &sanitized);
        if let Some(extra_path) = hydrated_path {
            let mut entries: Vec<String> = Vec::new();
            if is_windows {
                // Windows: deterministic search fallbacks first (npm_config_prefix, PNPM_HOME, %APPDATA%\npm),
                // then fresh Registry PATH (Machine;User), then inherited process PATH.
                entries.extend(fallbacks);
                entries.extend(extra_path.split(sep).map(ToOwned::to_owned));
                prepend_path_entries_for(sanitized, &entries, true)
            } else {
                let mut inherited = Vec::new();
                if let Some(p) = sanitized.get("PATH") {
                    inherited.push(p.clone());
                }
                inherited.extend(fallbacks);
                let mut with_inherited = sanitized.clone();
                with_inherited.insert("PATH".into(), inherited.join(sep_str));
                let login_entries: Vec<String> = extra_path.split(sep).map(ToOwned::to_owned).collect();
                prepend_path_entries_for(with_inherited, &login_entries, false)
            }
        } else {
            prepend_path_entries_for(sanitized, &fallbacks, is_windows)
        }
    } else {
        sanitized
    };

    let no_system_ca = read_env_ci(&raw_env, "FLEET_CONSOLE_NO_SYSTEM_CA") == Some("1");
    let mut service_env = if no_system_ca {
        service_base
    } else {
        with_node_system_ca(service_base)
    };

    for (k, v) in agent_env {
        service_env.insert(k.clone(), v.clone());
    }

    service_env.insert(DESKTOP_OWNER_ID_ENV.into(), owner_id.into());
    service_env.insert(DESKTOP_OWNER_KIND_ENV.into(), "desktop".into());
    service_env.insert(
        DESKTOP_PROTOCOL_VERSION_ENV.into(),
        DESKTOP_PROTOCOL_VERSION.to_string(),
    );
    service_env.insert(
        DESKTOP_RESOURCE_ROOT_ENV.into(),
        service_root.display().to_string(),
    );
    if !desktop_env.packaged {
        service_env.insert(DESKTOP_DEVELOPMENT_ENV.into(), "1".into());
    }

    // In the shared slot the Console finds its data and lock itself. Naming the data folder would move its lock out of the
    // slot the Electron Desktop and a terminal `fleet` look at.
    service_env.insert(
        "FLEET_DATA_DIR".into(),
        desktop_env.data_dir.display().to_string(),
    );
    if desktop_env.console_pinned {
        let console_dir_str = desktop_env.console_dir.display().to_string();
        service_env.insert("FLEET_CONSOLE_DIR".into(), console_dir_str.clone());
        service_env.insert("FLEET_CONSOLE_DATA_DIR".into(), console_dir_str);
    }

    service_env.insert("FLEET_CONSOLE_DESKTOP_VERSION".into(), app_version.into());
    service_env.insert(UPDATE_MANAGER_ENV.into(), "home-v1".into());
    if uses_managed_runtime {
        service_env.insert(
            DESKTOP_CONSOLE_SOURCE_ENV.into(),
            DESKTOP_CONSOLE_SOURCE_GITHUB_RELEASE.into(),
        );
    }

    if let Some(raw_tag) = read_env_ci(&raw_env, CONSOLE_RELEASE_TAG_OVERRIDE_ENV) {
        let trimmed = raw_tag.trim();
        if !trimmed.is_empty() {
            // Valid or invalid non-empty tags are both forwarded so the child enforces the same gate.
            service_env.insert(CONSOLE_RELEASE_TAG_OVERRIDE_ENV.into(), trimmed.into());
        }
    }

    service_env
}

fn read_env_ci<'a>(env_map: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    env_map
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_control_and_electron_vars() {
        let mut raw = HashMap::new();
        raw.insert("PATH".into(), "/usr/bin".into());
        raw.insert("NODE_OPTIONS".into(), "--inspect".into());
        raw.insert("ELECTRON_RUN_AS_NODE".into(), "1".into());
        raw.insert("FLEET_CONSOLE_OWNER_ID".into(), "spoof".into());
        raw.insert("FLEET_CONSOLE_SESSION_ID".into(), "s1".into());
        raw.insert("FLEET_CONSOLE_WORKSPACE_SESSION_ID".into(), "ws1".into());
        raw.insert("FLEET_CONSOLE_AGENT_CALL_SESSION_ID".into(), "ac1".into());
        raw.insert("FLEET_CONSOLE_WORKSPACE_RUN_ID".into(), "wr1".into());
        raw.insert("FLEET_CONSOLE_PACKAGE_ROOT".into(), "/old/console".into());
        raw.insert("FLEET_MOD_TOKEN".into(), "tok".into());
        raw.insert("FLEET_COMPACT_HOOK_TOKEN".into(), "ctok".into());
        raw.insert("FLEET_DATA_DIR".into(), "/tmp/isolated".into());
        let cleaned = sanitize_environment(&raw);
        assert_eq!(cleaned.get("PATH").map(String::as_str), Some("/usr/bin"));
        assert_eq!(
            cleaned.get("FLEET_DATA_DIR").map(String::as_str),
            Some("/tmp/isolated")
        );
        for dropped in [
            "NODE_OPTIONS",
            "ELECTRON_RUN_AS_NODE",
            "FLEET_CONSOLE_OWNER_ID",
            "FLEET_CONSOLE_SESSION_ID",
            "FLEET_CONSOLE_WORKSPACE_SESSION_ID",
            "FLEET_CONSOLE_AGENT_CALL_SESSION_ID",
            "FLEET_CONSOLE_WORKSPACE_RUN_ID",
            "FLEET_CONSOLE_PACKAGE_ROOT",
            "FLEET_MOD_TOKEN",
            "FLEET_COMPACT_HOOK_TOKEN",
        ] {
            assert!(!cleaned.contains_key(dropped), "expected stripped: {dropped}");
        }
    }

    #[test]
    fn system_ca_respects_explicit_override() {
        let empty = HashMap::new();
        assert_eq!(
            with_node_system_ca(empty).get("NODE_USE_SYSTEM_CA").map(String::as_str),
            Some("1")
        );
        let mut explicit = HashMap::new();
        explicit.insert("NODE_USE_SYSTEM_CA".into(), "0".into());
        assert_eq!(
            with_node_system_ca(explicit).get("NODE_USE_SYSTEM_CA").map(String::as_str),
            Some("0")
        );
    }

    #[test]
    fn windows_path_merging_preserves_key_and_deduplicates_case_insensitively() {
        let mut env = HashMap::new();
        env.insert("Path".into(), r"C:\Windows\System32;c:\users\dev\AppData\Roaming\npm".into());
        env.insert("APPDATA".into(), r"C:\Users\dev\AppData\Roaming".into());
        env.insert("PNPM_HOME".into(), r"C:\Users\dev\AppData\Local\pnpm".into());

        let fallbacks = desktop_executable_search_paths_for(Path::new(r"C:\Users\dev"), &env, true);
        assert_eq!(
            fallbacks,
            vec![
                r"C:\Users\dev\AppData\Local\pnpm",
                r"C:\Users\dev\AppData\Roaming\npm",
            ]
        );
        let merged = prepend_path_entries_for(env, &fallbacks, true);
        assert!(!merged.contains_key("PATH"));
        assert_eq!(
            merged.get("Path").map(String::as_str),
            Some(r"C:\Users\dev\AppData\Local\pnpm;C:\Users\dev\AppData\Roaming\npm;C:\Windows\System32")
        );
    }
}
