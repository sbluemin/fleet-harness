//! The one place Desktop talks to WSL.
//!
//! Port of `runtime/fleet-desktop/src/wsl-host.ts`.
//! Everything here goes through `wsl.exe`, so a command acts inside one distribution as one Linux
//! user; nothing here ends a distribution (`--terminate`, `--shutdown`) or reads a Linux pid as a
//! Windows one.

use std::{path::PathBuf, sync::Arc};

use serde::{Deserialize, Serialize};

use crate::core::BoxFuture;

pub const WSL_LIST_TIMEOUT_MS: u64 = 5_000;
pub const WSL_DEFAULT_TIMEOUT_MS: u64 = 30_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WslDistro {
    pub name: String,
    /// `wsl.exe --list --verbose` says Running. Asking never starts a distribution.
    pub running: bool,
    pub version: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WslRunResult {
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// What `pipe` feeds a command.
///
/// - `File`: fed as-is into stdin.
/// - `ArchiveMember`: Windows `tar.exe -xOf <archive> <member>` writes only that member's contents.
/// - `ArchiveStream`: Windows `tar.exe -cf - [--exclude <exclude>] @<archive>` writes a plain tar
///   stream to stdout (so minimal distros do not need `xz`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WslPipeSource {
    File(PathBuf),
    ArchiveMember {
        archive: PathBuf,
        member: String,
    },
    ArchiveStream {
        archive: PathBuf,
        exclude: Option<String>,
    },
}

pub trait WslHost: Send + Sync {
    /// Like `distros`, but `None` when `wsl.exe` could not list them (an error, non-zero exit, or timeout).
    fn list_distros(&self) -> BoxFuture<Option<Vec<WslDistro>>>;

    /// The distributions `wsl.exe` lists; empty when it could not list them.
    fn distros(&self) -> BoxFuture<Vec<WslDistro>> {
        let fut = self.list_distros();
        Box::pin(async move { fut.await.unwrap_or_default() })
    }

    /// True only when `wsl.exe --status` definitively reports WSL 2 virtualization/platform unavailability.
    /// Starts no distribution.
    fn wsl2_unavailable(&self) -> BoxFuture<bool> {
        Box::pin(async { false })
    }

    /// Runs a POSIX sh script handed over on stdin so no quoting crosses `wsl.exe`.
    /// Starts a stopped distribution.
    fn sh(
        &self,
        distro: &str,
        user: Option<&str>,
        script: &str,
        timeout_ms: Option<u64>,
    ) -> BoxFuture<Result<WslRunResult, String>>;

    /// Pipes a Windows-side file or `tar.exe` stream into `command` inside the distribution.
    /// `command` travels as an argument and must be free of quotes.
    fn pipe(
        &self,
        distro: &str,
        user: &str,
        source: WslPipeSource,
        command: &str,
        timeout_ms: Option<u64>,
    ) -> BoxFuture<Result<WslRunResult, String>>;

    /// The Windows UNC path of a file inside a running distribution (`\\wsl.localhost\<distro>\...`).
    /// Touching the returned path starts a stopped distribution.
    fn windows_path(&self, distro: &str, linux_path: &str) -> Result<PathBuf, String>;
}

/// Validates a distribution name (`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`) and excludes utility
/// distributions (`docker-desktop*`, `rancher-desktop*`) that have no user to run a Console as.
pub fn is_usable_wsl_distro_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    if bytes.is_empty() || bytes.len() > 64 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    if !bytes[1..]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return false;
    }
    !name.starts_with("docker-desktop") && !name.starts_with("rancher-desktop")
}

/// Validates a Linux username (`^[a-z_][a-z0-9_.-]{0,31}$`).
pub fn is_valid_linux_user(user: &str) -> bool {
    let bytes = user.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    if !(bytes[0].is_ascii_lowercase() || bytes[0] == b'_') {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'.' | b'-'))
}

/// Validates a quote-free `sh -c` command (`^[A-Za-z0-9 _./:=@&>|+-]+$`).
pub fn is_quote_free_command(command: &str) -> bool {
    !command.is_empty()
        && command.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || matches!(
                    b,
                    b' ' | b'_' | b'.' | b'/' | b':' | b'=' | b'@' | b'&' | b'>' | b'|' | b'+' | b'-'
                )
        })
}

/// Decodes output from `wsl.exe`: UTF-16LE by default (ASCII paired with `0x00`), or UTF-8 when
/// `WSL_UTF8=1`. Strips leading BOM (`\u{FEFF}`) and any embedded NUL characters.
pub fn decode_wsl_text(buf: &[u8]) -> String {
    if buf.len() >= 2 && buf.contains(&0) {
        let units: Vec<u16> = buf
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        let decoded = String::from_utf16_lossy(&units);
        decoded
            .strip_prefix('\u{feff}')
            .unwrap_or(&decoded)
            .replace('\0', "")
    } else {
        let decoded = String::from_utf8_lossy(buf);
        decoded
            .strip_prefix('\u{feff}')
            .unwrap_or(&decoded)
            .to_string()
    }
}

/// True only when `wsl.exe --status` emits one of the locale-independent WSL 2 unavailability markers.
pub fn is_wsl2_unavailable_status(output: &str) -> bool {
    let cleaned = output.replace('\0', "");
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("aka.ms/enablevirtualization") {
        return true;
    }
    if contains_wsl_install_no_distribution(&lower) {
        return true;
    }
    for marker in [
        "hcs_e_hyperv_not_installed",
        "wsl_e_hyperv_not_present",
        "wsl_e_virtualization_not_enabled",
        "0x80370102",
    ] {
        if contains_word(&lower, marker) {
            return true;
        }
    }
    false
}

fn contains_wsl_install_no_distribution(lower: &str) -> bool {
    let mut rest = lower;
    while let Some(idx) = rest.find("wsl.exe") {
        let after_exe = &rest[idx + "wsl.exe".len()..];
        let trimmed1 = after_exe.trim_start_matches(|c: char| c.is_whitespace());
        if trimmed1.len() < after_exe.len() {
            if let Some(after_install) = trimmed1.strip_prefix("--install") {
                let trimmed2 = after_install.trim_start_matches(|c: char| c.is_whitespace());
                if trimmed2.len() < after_install.len()
                    && trimmed2.starts_with("--no-distribution")
                {
                    return true;
                }
            }
        }
        rest = &rest[idx + "wsl.exe".len()..];
    }
    false
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    let bytes = haystack.as_bytes();
    let is_word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    let mut start = 0;
    while let Some(rel) = haystack[start..].find(needle) {
        let pos = start + rel;
        let end = pos + needle.len();
        let before_ok = pos == 0 || !is_word(bytes[pos - 1]);
        let after_ok = end == bytes.len() || !is_word(bytes[end]);
        if before_ok && after_ok {
            return true;
        }
        start = pos + 1;
    }
    false
}

/// Parses `wsl.exe --list --verbose` (`NAME STATE VERSION` rows; default distro starts with `*`).
pub fn parse_wsl_distro_list(output: &str) -> Vec<WslDistro> {
    let cleaned = output.replace('\0', "");
    let mut distros = Vec::new();
    for line in cleaned.lines().skip(1) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let body = trimmed.strip_prefix('*').map(str::trim_start).unwrap_or(trimmed);
        let parts: Vec<&str> = body.split_whitespace().collect();
        if parts.len() != 3 {
            continue;
        }
        let name = parts[0];
        let state = parts[1];
        let ver_str = parts[2];
        if ver_str.len() != 1 || !ver_str.as_bytes()[0].is_ascii_digit() {
            continue;
        }
        if !is_usable_wsl_distro_name(name) {
            continue;
        }
        let version = match ver_str {
            "1" => Some(1),
            "2" => Some(2),
            _ => None,
        };
        distros.push(WslDistro {
            name: name.to_string(),
            running: state == "Running",
            version,
        });
    }
    distros
}

/// Windows `tar.exe` (bsdtar) arguments corresponding to [`WslPipeSource`].
/// Returns `None` for [`WslPipeSource::File`].
pub fn archive_arguments(source: &WslPipeSource) -> Option<Vec<String>> {
    match source {
        WslPipeSource::File(_) => None,
        WslPipeSource::ArchiveMember { archive, member } => Some(vec![
            "-xOf".to_string(),
            archive.to_string_lossy().into_owned(),
            member.clone(),
        ]),
        WslPipeSource::ArchiveStream { archive, exclude } => {
            let mut args = vec!["-cf".to_string(), "-".to_string()];
            if let Some(ex) = exclude {
                args.push("--exclude".to_string());
                args.push(ex.clone());
            }
            args.push(format!("@{}", archive.to_string_lossy()));
            Some(args)
        }
    }
}

/// Converts a Linux path inside `distro` to its Windows UNC path (`\\wsl.localhost\<distro>\...`).
pub fn wsl_windows_path(distro: &str, linux_path: &str) -> Result<PathBuf, String> {
    if !is_usable_wsl_distro_name(distro) || !linux_path.starts_with('/') {
        return Err("wsl_target_invalid".into());
    }
    let mut joined = format!(r"\\wsl.localhost\{distro}");
    for segment in linux_path.split('/').filter(|s| !s.is_empty()) {
        if segment == ".." || segment.contains('\\') || segment.contains('\0') {
            return Err("wsl_target_invalid".into());
        }
        joined.push('\\');
        joined.push_str(segment);
    }
    Ok(PathBuf::from(joined))
}

/// Returns the platform [`WslHost`] implementation (`Some` on Windows, `None` elsewhere).
pub fn create_wsl_host() -> Option<Arc<dyn WslHost>> {
    #[cfg(target_os = "windows")]
    {
        Some(Arc::new(windows_impl::WindowsWslHost::from_env()))
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use std::{env, path::PathBuf, process::Stdio, time::Duration};

    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::{
        archive_arguments, decode_wsl_text, is_quote_free_command, is_usable_wsl_distro_name,
        is_valid_linux_user, is_wsl2_unavailable_status, parse_wsl_distro_list, wsl_windows_path,
        WslDistro, WslHost, WslPipeSource, WslRunResult, WSL_DEFAULT_TIMEOUT_MS,
        WSL_LIST_TIMEOUT_MS,
    };
    use crate::core::BoxFuture;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    pub struct WindowsWslHost {
        wsl_exe: PathBuf,
        tar_exe: PathBuf,
    }

    enum RunInput {
        Text(String),
        Pipe(WslPipeSource),
    }

    impl WindowsWslHost {
        pub fn from_env() -> Self {
            let root = env::var("SystemRoot")
                .or_else(|_| env::var("WINDIR"))
                .unwrap_or_else(|_| r"C:\Windows".to_string());
            let system32 = PathBuf::from(root).join("System32");
            Self {
                wsl_exe: system32.join("wsl.exe"),
                tar_exe: system32.join("tar.exe"),
            }
        }

        fn target_args(distro: &str, user: Option<&str>) -> Result<Vec<String>, String> {
            if !is_usable_wsl_distro_name(distro) {
                return Err("wsl_target_invalid".into());
            }
            if let Some(u) = user {
                if !is_valid_linux_user(u) {
                    return Err("wsl_target_invalid".into());
                }
            }
            let mut args = vec!["-d".to_string(), distro.to_string()];
            if let Some(u) = user {
                args.push("-u".to_string());
                args.push(u.to_string());
            }
            Ok(args)
        }

        async fn run(
            &self,
            args: Vec<String>,
            input: RunInput,
            timeout_ms: u64,
            utf16le: bool,
        ) -> WslRunResult {
            let mut cmd = tokio::process::Command::new(&self.wsl_exe);
            cmd.args(&args)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true)
                .creation_flags(CREATE_NO_WINDOW);

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(err) => {
                    return WslRunResult {
                        code: None,
                        stdout: String::new(),
                        stderr: format!("\n{err}"),
                    };
                }
            };

            let mut child_stdin = child.stdin.take();
            let mut child_stdout = child.stdout.take();
            let mut child_stderr = child.stderr.take();

            let tar_exe = self.tar_exe.clone();
            let feed_task = tokio::spawn(async move {
                let Some(mut stdin) = child_stdin.take() else {
                    return;
                };
                match input {
                    RunInput::Text(text) => {
                        if !text.is_empty() {
                            let _ = stdin.write_all(text.as_bytes()).await;
                        }
                        let _ = stdin.shutdown().await;
                    }
                    RunInput::Pipe(WslPipeSource::File(path)) => {
                        if let Ok(mut file) = tokio::fs::File::open(path).await {
                            let _ = tokio::io::copy(&mut file, &mut stdin).await;
                        }
                        let _ = stdin.shutdown().await;
                    }
                    RunInput::Pipe(source) => {
                        if let Some(tar_args) = archive_arguments(&source) {
                            let mut tar_cmd = tokio::process::Command::new(&tar_exe);
                            tar_cmd
                                .args(&tar_args)
                                .stdin(Stdio::null())
                                .stdout(Stdio::piped())
                                .stderr(Stdio::null())
                                .kill_on_drop(true)
                                .creation_flags(CREATE_NO_WINDOW);
                            if let Ok(mut tar_child) = tar_cmd.spawn() {
                                if let Some(mut tar_out) = tar_child.stdout.take() {
                                    let _ = tokio::io::copy(&mut tar_out, &mut stdin).await;
                                }
                                let _ = stdin.shutdown().await;
                                let _ = tar_child.wait().await;
                            } else {
                                let _ = stdin.shutdown().await;
                            }
                        }
                    }
                }
            });

            let out_task = tokio::spawn(async move {
                let mut buf = Vec::new();
                if let Some(mut out) = child_stdout.take() {
                    let _ = out.read_to_end(&mut buf).await;
                }
                buf
            });
            let err_task = tokio::spawn(async move {
                let mut buf = Vec::new();
                if let Some(mut err) = child_stderr.take() {
                    let _ = err.read_to_end(&mut buf).await;
                }
                buf
            });

            let wait_res = tokio::time::timeout(Duration::from_millis(timeout_ms), child.wait()).await;
            let (code, timed_out) = match wait_res {
                Ok(Ok(status)) => (status.code(), false),
                Ok(Err(_)) => (None, false),
                Err(_) => {
                    // Abandon the wsl.exe wrapper only; never hunt or signal processes inside Linux.
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
                    (None, true)
                }
            };

            feed_task.abort();
            let out_bytes = tokio::time::timeout(Duration::from_millis(500), out_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            let err_bytes = tokio::time::timeout(Duration::from_millis(500), err_task)
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();

            let stdout = if utf16le {
                decode_wsl_text(&out_bytes)
            } else {
                String::from_utf8_lossy(&out_bytes).into_owned()
            };
            let mut stderr = if utf16le {
                decode_wsl_text(&err_bytes)
            } else {
                String::from_utf8_lossy(&err_bytes).into_owned()
            };
            if timed_out {
                stderr.push_str("\nwsl_command_timed_out");
            }

            WslRunResult {
                code,
                stdout,
                stderr,
            }
        }
    }

    impl WslHost for WindowsWslHost {
        fn list_distros(&self) -> BoxFuture<Option<Vec<WslDistro>>> {
            let wsl_exe = self.wsl_exe.clone();
            let tar_exe = self.tar_exe.clone();
            Box::pin(async move {
                let host = WindowsWslHost { wsl_exe, tar_exe };
                let listed = host
                    .run(
                        vec!["--list".into(), "--verbose".into()],
                        RunInput::Text(String::new()),
                        WSL_LIST_TIMEOUT_MS,
                        true,
                    )
                    .await;
                (listed.code == Some(0)).then(|| parse_wsl_distro_list(&listed.stdout))
            })
        }

        fn wsl2_unavailable(&self) -> BoxFuture<bool> {
            let wsl_exe = self.wsl_exe.clone();
            let tar_exe = self.tar_exe.clone();
            Box::pin(async move {
                let host = WindowsWslHost { wsl_exe, tar_exe };
                let status = host
                    .run(
                        vec!["--status".into()],
                        RunInput::Text(String::new()),
                        WSL_LIST_TIMEOUT_MS,
                        true,
                    )
                    .await;
                is_wsl2_unavailable_status(&format!("{}\n{}", status.stdout, status.stderr))
            })
        }

        fn sh(
            &self,
            distro: &str,
            user: Option<&str>,
            script: &str,
            timeout_ms: Option<u64>,
        ) -> BoxFuture<Result<WslRunResult, String>> {
            let target = Self::target_args(distro, user);
            let script = script.to_string();
            let timeout = timeout_ms.unwrap_or(WSL_DEFAULT_TIMEOUT_MS);
            let wsl_exe = self.wsl_exe.clone();
            let tar_exe = self.tar_exe.clone();
            Box::pin(async move {
                let mut args = target?;
                args.extend(["-e".into(), "sh".into(), "-s".into()]);
                let host = WindowsWslHost { wsl_exe, tar_exe };
                Ok(host.run(args, RunInput::Text(script), timeout, false).await)
            })
        }

        fn pipe(
            &self,
            distro: &str,
            user: &str,
            source: WslPipeSource,
            command: &str,
            timeout_ms: Option<u64>,
        ) -> BoxFuture<Result<WslRunResult, String>> {
            let target = Self::target_args(distro, Some(user));
            let command_ok = is_quote_free_command(command);
            let command = command.to_string();
            let timeout = timeout_ms.unwrap_or(WSL_DEFAULT_TIMEOUT_MS);
            let wsl_exe = self.wsl_exe.clone();
            let tar_exe = self.tar_exe.clone();
            Box::pin(async move {
                if !command_ok {
                    return Err("wsl_command_invalid".into());
                }
                let mut args = target?;
                args.extend(["-e".into(), "sh".into(), "-c".into(), command]);
                let host = WindowsWslHost { wsl_exe, tar_exe };
                Ok(host.run(args, RunInput::Pipe(source), timeout, false).await)
            })
        }

        fn windows_path(&self, distro: &str, linux_path: &str) -> Result<PathBuf, String> {
            wsl_windows_path(distro, linux_path)
        }
    }
}
