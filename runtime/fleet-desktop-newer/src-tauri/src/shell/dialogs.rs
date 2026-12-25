//! Native macOS dialogs (`NSAlert` modal & sheets) with exact copy and button order
//! ported from `runtime/fleet-desktop/src/boot-dialogs.ts` and `main.ts`.
#![allow(dead_code)]

use std::path::Path;

#[cfg(target_os = "macos")]
use parking_lot::Mutex;
use tauri::WebviewWindow;
#[cfg(target_os = "macos")]
use tokio::sync::oneshot;

use crate::core::types::RemoteApprovalPrompt;
use super::{
    lifecycle::{self, EXTERNAL_ESCALATION_MS},
    state::is_korean_locale,
    supervisor::{SidecarError, SidecarLockDiagnostic},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlertStyle {
    Informational,
    Warning,
    Critical,
}

#[derive(Debug, Clone)]
pub struct AlertSpec {
    pub style: AlertStyle,
    pub title: String,
    pub message: String,
    pub detail: String,
    pub buttons: Vec<String>,
    pub default_id: usize,
    pub cancel_id: usize,
    /// Mirrors Electron's `MessageBoxOptions.noLink`: when `false` (default), Windows TaskDialog
    /// renders custom buttons as command links (`TDF_USE_COMMAND_LINKS`) when there are multiple buttons.
    pub no_link: bool,
}

/// Formats a SHA-256 fingerprint into 4-character space-separated groups.
pub fn format_fingerprint(fingerprint: &str) -> String {
    let chars: Vec<char> = fingerprint.chars().collect();
    chars
        .chunks(4)
        .map(|chunk| chunk.iter().collect::<String>())
        .collect::<Vec<_>>()
        .join(" ")
}

/// D5: Remote Console approval sheet (`main.ts confirmOwnScreenRemoteApproval`).
pub fn describe_remote_approval(prompt: &RemoteApprovalPrompt, locale: &str) -> AlertSpec {
    let formatted_fp = format_fingerprint(&prompt.fingerprint);
    if is_korean_locale(locale) {
        AlertSpec {
            style: AlertStyle::Informational,
            title: if prompt.repairing {
                "원격 콘솔 다시 연결".into()
            } else {
                "원격 콘솔 연결 확인".into()
            },
            message: if prompt.repairing {
                format!("\"{}\"에 다시 연결할까요?", prompt.label)
            } else {
                format!("\"{}\"에 연결할까요?", prompt.label)
            },
            detail: format!(
                "주소: {}:{}\n인증서 SHA-256 지문:\n{}\n\n서버 화면에 표시된 지문과 일치할 때만 연결하세요.",
                prompt.hostname, prompt.port, formatted_fp
            ),
            buttons: vec!["취소".into(), "연결".into()],
            default_id: 0,
            cancel_id: 0,
            no_link: false,
        }
    } else {
        AlertSpec {
            style: AlertStyle::Informational,
            title: if prompt.repairing {
                "Reconnect remote console".into()
            } else {
                "Confirm remote console".into()
            },
            message: if prompt.repairing {
                format!("Reconnect to \"{}\"?", prompt.label)
            } else {
                format!("Connect to \"{}\"?", prompt.label)
            },
            detail: format!(
                "Address: {}:{}\nCertificate SHA-256 fingerprint:\n{}\n\nConnect only if this matches the fingerprint shown on the server.",
                prompt.hostname, prompt.port, formatted_fp
            ),
            buttons: vec!["Cancel".into(), "Connect".into()],
            default_id: 0,
            cancel_id: 0,
            no_link: false,
        }
    }
}

/// E1: Fatal boot failure error box (`boot-dialogs.ts describeBootFailure`).
pub fn describe_boot_failure(
    code: &str,
    reported_detail: Option<&str>,
    log_directory: Option<&Path>,
) -> AlertSpec {
    let where_str = log_directory
        .map(|d| format!("\n\nDiagnostic log: {}", d.display()))
        .unwrap_or_default();
    let (message, detail) = if code == "managed_node_engine_unsupported" {
        (
            "The managed Node runtime does not match what this Console build requires.".into(),
            format!(
                "Install the latest Fleet release, which ships a matching runtime.{where_str}"
            ),
        )
    } else if matches!(
        code,
        "console_lock_held" | "console_lock_ownerless" | "console_lock_refused"
    ) {
        (
            "Fleet Console's lock file is in the way, so no Console was started. The lock file was left untouched.".into(),
            format!(
                "{}{where_str}",
                reported_detail
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("Reported cause: {code}"))
            ),
        )
    } else {
        let extra = reported_detail
            .filter(|s| !s.is_empty())
            .map(|d| format!("\n{d}"))
            .unwrap_or_default();
        (
            "Startup stopped before the Console window opened.".into(),
            format!(
                "Try opening it again. If it keeps failing, reinstall from the latest release.{where_str}\n\nReported cause: {code}{extra}"
            ),
        )
    };
    AlertSpec {
        style: AlertStyle::Critical,
        title: "Fleet could not start".into(),
        message,
        detail,
        buttons: vec!["OK".into()],
        default_id: 0,
        cancel_id: 0,
        no_link: false,
    }
}

pub fn is_console_conflict(error: &SidecarError) -> bool {
    matches!(
        error,
        SidecarError::Conflict { code, .. }
            if matches!(
                code.as_str(),
                "cli_daemon_requires_confirmation"
                    | "console_lock_foreign_process_unhealthy"
                    | "console_lock_process_unverified"
                    | "console_lock_process_unhealthy"
            )
    )
}

pub fn console_lock_recover_offered(error: &SidecarError) -> bool {
    match error {
        SidecarError::StartError { code, .. } => {
            code == "console_lock_ownerless" || code == "console_lock_held"
        }
        SidecarError::Conflict { code, diagnostic } => {
            code == "console_lock_process_unverified"
                && (diagnostic.observed == "unverified" || diagnostic.observed == "untrusted")
        }
        _ => false,
    }
}

/// E2: Console lock conflict warning dialog (7 headlines, `boot-dialogs.ts describeConsoleConflict`).
pub fn describe_console_conflict(
    code: &str,
    diagnostic: Option<&SidecarLockDiagnostic>,
    log_directory: Option<&Path>,
) -> AlertSpec {
    let kind = match code {
        "cli_daemon_requires_confirmation" => "running",
        "console_lock_process_unhealthy" => "outlived-kill",
        "console_lock_foreign_process_unhealthy" => "not-responding",
        _ => match diagnostic.map(|d| d.observed.as_str()) {
            Some("untrusted") => "untrusted",
            Some("starting") => "starting",
            Some("stopping") => "stopping",
            _ => "unverified",
        },
    };
    let (title, message) = conflict_headline(kind);
    let where_str = log_directory
        .map(|d| format!("\nDiagnostic log: {}", d.display()))
        .unwrap_or_default();
    let detail = if let Some(diag) = diagnostic {
        format!(
            "{}\n\nProcess: pid {} (observed: {})\nReason: {}\nLock file: {}\nThe lock file was left untouched.{}",
            conflict_guidance(kind, diag),
            diag.pid,
            diag.observed,
            diag.reason,
            diag.lock_file.display(),
            where_str
        )
    } else {
        let lead = if kind == "running" {
            "Stop or quit the running Fleet Console before opening Fleet again."
        } else {
            "Quit any running Fleet Console (in a terminal: fleet console stop), then open Fleet again."
        };
        format!("{lead}\n\nThe lock file was left untouched.{where_str}")
    };
    AlertSpec {
        style: AlertStyle::Warning,
        title: title.into(),
        message: message.into(),
        detail,
        buttons: vec!["OK".into()],
        default_id: 0,
        cancel_id: 0,
        no_link: false,
    }
}

fn conflict_headline(kind: &str) -> (&'static str, &'static str) {
    match kind {
        "running" => (
            "Fleet Console is already running",
            "Another Fleet Console is already running.",
        ),
        "not-responding" => (
            "Fleet Console is not responding",
            "Another Fleet Console holds the lock but is not responding.",
        ),
        "untrusted" => (
            "Fleet Console's lock can't be trusted",
            "A running process holds a Fleet Console lock that failed its safety checks.",
        ),
        "starting" => (
            "Fleet Console is taking too long to start",
            "The Fleet Console holding the lock did not finish starting.",
        ),
        "stopping" => (
            "Fleet Console is still shutting down",
            "The previous Fleet Console has not finished shutting down.",
        ),
        "outlived-kill" => (
            "Fleet Console could not be stopped",
            "The previous Fleet Console kept running even after it was force-quit.",
        ),
        _ => (
            "Fleet Console's lock is in use",
            "A running process holds the Fleet Console lock but could not be confirmed as Fleet Console.",
        ),
    }
}

fn conflict_guidance(kind: &str, diag: &SidecarLockDiagnostic) -> String {
    if kind == "running" {
        return "It was not started by this copy of Fleet, so Desktop will not take it over or stop it. Quit that Console (in a terminal: fleet console stop), then open Fleet again.".into();
    }
    let lock_disp = diag.lock_file.display();
    let pid = diag.pid;
    if kind == "outlived-kill" {
        return [
            format!("Fleet Console pid {pid} did not exit after SIGKILL; {lock_disp} was left in place."),
            format!("A process that survives SIGKILL is usually waiting on the operating system (for example a disk or network drive that stopped responding) and ends when that wait does. Check it with: ps -o pid,stat,command -p {pid}   (Windows: Get-Process -Id {pid})"),
            format!("Once pid {pid} is gone, open Fleet again; the next Console reclaims the lock itself. If it never exits, restart the computer. Do not delete {lock_disp} while pid {pid} is running."),
        ]
        .join("\n");
    }
    let state = match kind {
        "not-responding" => match diag.observed.as_str() {
            "untrusted" | "starting" | "stopping" => diag.observed.as_str(),
            _ => "unverified",
        },
        other => other,
    };
    let esc_s = EXTERNAL_ESCALATION_MS / 1_000;
    let headline = match state {
        "untrusted" => format!("Fleet Console lock {lock_disp} names running pid {pid}, but the lock cannot be trusted, so that process was not signalled."),
        "starting" => format!("Fleet Console pid {pid} holds {lock_disp} and is still starting, so it was not signalled. Open Fleet again once it has finished starting."),
        "stopping" => format!("Fleet Console lock pid {pid} no longer answers at the lock's address but still held {lock_disp} {esc_s}s later (a Console still shutting down, or another process), so it was not signalled."),
        _ => format!("Fleet Console lock pid {pid} is alive but did not prove it owns {lock_disp}, so it was not signalled."),
    };
    let stuck_lead = if state == "starting" {
        "If it never finishes starting and is a stuck Fleet Console"
    } else {
        "If that process is a stuck Fleet Console"
    };
    [
        headline,
        format!("{stuck_lead}, stop it (kill -TERM {pid}; Windows: Stop-Process -Id {pid}), then open Fleet again. A suspended process (state T in ps) ignores TERM until resumed: kill -CONT {pid} lets it finish shutting down, or kill -KILL {pid} ends it."),
        format!("If it is not a Fleet Console, follow the check below and then delete {lock_disp}."),
        lifecycle::describe_lock_slot_quiescence_check(&diag.lock_file),
    ]
    .join("\n")
}

/// E3a: Lock recover confirmation dialog (`boot-dialogs.ts describeConsoleLockRecoverDialog`).
pub fn describe_lock_recover_dialog(
    error: &SidecarError,
    log_directory: Option<&Path>,
    locale: &str,
) -> Option<AlertSpec> {
    if !console_lock_recover_offered(error) {
        return None;
    }
    let ko = is_korean_locale(locale);
    let recover_label = if ko {
        "잠금 정리 후 다시 시작"
    } else {
        "Clear the lock and start again"
    };
    let cancel_label = if ko { "취소" } else { "Cancel" };
    let where_str = log_directory
        .map(|d| {
            if ko {
                format!("\n\n진단 로그: {}", d.display())
            } else {
                format!("\n\nDiagnostic log: {}", d.display())
            }
        })
        .unwrap_or_default();
    let action_note = if ko {
        format!("「{recover_label}」을 누르면 실행 중인 Console과 진행 중인 업데이트가 없는지 확인한 뒤 잠금을 정리하고 다시 시작합니다.")
    } else {
        format!("Choose \"{recover_label}\" to verify that no Fleet Console or update is active, clear the lock, and restart.")
    };

    let (title, message, detail) = match error {
        SidecarError::Conflict { diagnostic, .. } => {
            let untrusted = diagnostic.observed == "untrusted";
            let title = if ko {
                if untrusted {
                    "Fleet Console 잠금을 신뢰할 수 없습니다"
                } else {
                    "Fleet Console 잠금이 사용 중입니다"
                }
            } else if untrusted {
                conflict_headline("untrusted").0
            } else {
                conflict_headline("unverified").0
            };
            let message = if ko {
                if untrusted {
                    "안전 검사를 통과하지 못한 잠금 파일을 실행 중인 프로세스가 잡고 있어 시작하지 못했습니다."
                } else {
                    "실행 중인 프로세스가 잠금 파일을 잡고 있지만 Fleet Console인지 확인되지 않아 시작하지 못했습니다."
                }
            } else if untrusted {
                conflict_headline("untrusted").1
            } else {
                conflict_headline("unverified").1
            };
            let safety_lead = if ko {
                format!("실행 중인 Fleet Console이 없을 때만 잠금을 정리하세요. {action_note}")
            } else {
                format!("Clear the lock only if no Fleet Console is running. {action_note}")
            };
            let facts = if ko {
                format!(
                    "\n\n프로세스: pid {} ({})\n잠금 파일: {}",
                    diagnostic.pid,
                    if untrusted { "신뢰할 수 없음" } else { "미확인" },
                    diagnostic.lock_file.display()
                )
            } else {
                format!(
                    "\n\nProcess: pid {} (observed: {})\nReason: {}\nLock file: {}",
                    diagnostic.pid,
                    diagnostic.observed,
                    diagnostic.reason,
                    diagnostic.lock_file.display()
                )
            };
            (title.into(), message.into(), format!("{safety_lead}{facts}{where_str}"))
        }
        SidecarError::StartError { code, .. } => {
            let ownerless = code == "console_lock_ownerless";
            let title = if ko {
                "Fleet Console을 시작할 수 없습니다"
            } else {
                "Fleet could not start"
            };
            let message = if ko {
                if ownerless {
                    "읽을 수 없는 잠금 파일이 남아 있어 Console을 시작하지 못했습니다."
                } else {
                    "기존 잠금 파일이 남아 있어 Console을 시작하지 못했습니다."
                }
            } else if ownerless {
                "An unreadable Console lock file is blocking startup."
            } else {
                "An existing Console lock file is blocking startup."
            };
            let state_note = if ko {
                if ownerless {
                    "잠금 파일이 비어 있거나 형식이 올바르지 않아 그대로 두었습니다."
                } else {
                    "이전 실행에서 남은 잠금 파일이 슬롯을 점유하고 있어 그대로 두었습니다."
                }
            } else if ownerless {
                "The lock file is empty or cannot be read, so it was left untouched."
            } else {
                "An existing lock file is occupying the slot, so it was left untouched."
            };
            (
                title.into(),
                message.into(),
                format!("{state_note} {action_note}{where_str}"),
            )
        }
        _ => return None,
    };

    Some(AlertSpec {
        style: AlertStyle::Warning,
        title,
        message,
        detail,
        buttons: vec![recover_label.into(), cancel_label.into()],
        default_id: 1,
        cancel_id: 1,
        no_link: false,
    })
}

/// E3b: Lock recover refusal dialog (`boot-dialogs.ts describeConsoleLockRecoverRefusedDialog`).
pub fn describe_lock_recover_refused_dialog(
    refusal_code: &str,
    reason: &str,
    locale: &str,
    lock_file: Option<&Path>,
) -> AlertSpec {
    let ko = is_korean_locale(locale);
    let (msg_ko, msg_en, detail_ko) = match refusal_code {
        "live_console" => (
            "실행 중인 Console 프로세스가 있어 잠금을 지우지 않았습니다.",
            "A Fleet Console process is still running, so the lock was left in place.",
            "실행 중인 Fleet Console을 종료한 뒤 다시 시작하세요.",
        ),
        "active_update" => (
            "업데이트가 진행 중이어서 잠금을 지우지 않았습니다.",
            "A Fleet Console update is still in progress, so the lock was left in place.",
            "진행 중인 업데이트가 끝난 뒤 다시 시작하세요.",
        ),
        "symlink" => (
            "잠금 경로에 심볼릭 링크가 있어 안전을 위해 지우지 않았습니다.",
            "The lock path contains a symbolic link, so it was left untouched.",
            "심볼릭 링크는 안전을 위해 자동으로 삭제하지 않습니다. 경로를 직접 확인하세요.",
        ),
        "foreign_owner" => (
            "다른 사용자가 소유한 잠금 항목이 있어 지우지 않았습니다.",
            "The lock slot contains an entry owned by another user, so it was left untouched.",
            "현재 사용자 소유가 아닌 파일·디렉터리가 있어 자동으로 삭제하지 않습니다. 소유자와 권한을 확인하세요.",
        ),
        "not_regular_file" => (
            "잠금 경로가 일반 파일이 아니어서 지우지 않았습니다.",
            "The lock path is not a regular file, so it was left untouched.",
            "잠금 경로에 일반 파일이 아닌 항목이 있어 자동으로 삭제하지 않습니다.",
        ),
        "lock_changed" => (
            "확인하는 도중 잠금 파일 상태가 바뀌어 지우지 않았습니다.",
            "The lock file changed while Fleet was checking it, so it was left untouched.",
            "잠금 상태를 확인하는 동안 파일이 바뀌었거나 새 잠금이 생겼습니다. 잠시 뒤 다시 시도하세요.",
        ),
        _ => (
            "잠금 상태를 안전하게 확인하거나 정리하지 못해 그대로 두었습니다.",
            "Fleet could not safely verify or clear the lock, so it was left untouched.",
            "잠금 파일을 안전하게 읽거나 정리할 수 없어 기존 상태를 그대로 두었습니다.",
        ),
    };
    let detail = if ko {
        let lock_line = lock_file
            .map(|p| format!("\n\n잠금 파일: {}", p.display()))
            .unwrap_or_default();
        format!("{detail_ko}{lock_line}")
    } else {
        reason.to_string()
    };
    AlertSpec {
        style: AlertStyle::Warning,
        title: if ko {
            "잠금을 지우지 않았습니다".into()
        } else {
            "The lock was left in place".into()
        },
        message: if ko { msg_ko.into() } else { msg_en.into() },
        detail,
        buttons: vec![if ko { "확인".into() } else { "OK".into() }],
        default_id: 0,
        cancel_id: 0,
        no_link: false,
    }
}

/// E4: First-run setup failure dialog (always English, `main.ts showFirstRunFailure`).
pub fn describe_first_run_failure() -> AlertSpec {
    AlertSpec {
        style: AlertStyle::Critical,
        title: "Fleet Console setup failed".into(),
        message: "Fleet Console could not be installed.".into(),
        detail: "Check your connection and retry; nothing was left half-installed.".into(),
        buttons: vec!["Retry".into(), "Quit".into()],
        default_id: 0,
        cancel_id: 1,
        no_link: false,
    }
}

/// In-session Windows startup Console picker (`main.ts selectStartup(false)`).
/// Returns buttons `[This computer, <distro 1> (WSL), ..., Cancel]` with Cancel as default/cancel.
pub fn describe_startup_console_dialog(
    distros: &[String],
    reason: Option<&str>,
    locale: &str,
) -> AlertSpec {
    let ko = is_korean_locale(locale);
    let mut buttons = Vec::with_capacity(distros.len() + 2);
    buttons.push(if ko { "이 컴퓨터" } else { "This computer" }.to_string());
    for distro in distros {
        buttons.push(format!("{distro} (WSL)"));
    }
    buttons.push(if ko { "취소" } else { "Cancel" }.to_string());
    let cancel_id = buttons.len() - 1;
    let message = if reason == Some("failed") {
        if ko {
            "WSL을 시작하지 못했습니다. 다시 선택해 주세요."
        } else {
            "WSL could not start. Choose another Console or try again."
        }
    } else if ko {
        "어디에서 시작할까요?"
    } else {
        "Which Console should open?"
    };
    let detail = if ko {
        "지금 전환하고 다음 실행에도 이 선택을 기억합니다. WSL을 선택하면 배포판도 함께 시작됩니다."
    } else {
        "Switch now and remember this choice at launch. Choosing WSL also starts its distribution."
    };
    AlertSpec {
        style: AlertStyle::Informational,
        title: "Fleet Console".into(),
        message: message.into(),
        detail: detail.into(),
        buttons,
        default_id: cancel_id,
        cancel_id,
        no_link: true,
    }
}

/// WSL local maintenance confirmation (`main.ts confirmMaintenance`).
/// Buttons `[Cancel, Update]`; index 1 confirms.
pub fn describe_wsl_maintenance_dialog(
    label: &str,
    kind: &str,
    installed: &str,
    target: &str,
    locale: &str,
) -> AlertSpec {
    let ko = is_korean_locale(locale);
    let name = if kind == "node-only" {
        "Node.js"
    } else {
        "Fleet Console"
    };
    AlertSpec {
        style: AlertStyle::Warning,
        title: "Fleet Console".into(),
        message: format!("{label} · {name} {installed} → {target}"),
        detail: if ko {
            "이 WSL Console의 세션을 종료하고 다시 시작합니다.".into()
        } else {
            "Sessions on this WSL Console will end and the Console will restart.".into()
        },
        buttons: if ko {
            vec!["취소".into(), "업데이트".into()]
        } else {
            vec!["Cancel".into(), "Update".into()]
        },
        default_id: 0,
        cancel_id: 0,
        no_link: false,
    }
}

/// Displays a native modal dialog (`NSAlert` on macOS, `TaskDialogIndirect` on Windows).
/// Returns the 0-based clicked button index.
pub async fn show_alert(spec: AlertSpec, parent: Option<WebviewWindow>) -> usize {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = oneshot::channel::<usize>();
        let parent_visible = parent
            .as_ref()
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);

        let cancel_id = spec.cancel_id;
        if let (Some(win), true) = (parent, parent_visible) {
            let sent = win.with_webview(move |view| unsafe {
                use block2::RcBlock;
                use objc2::MainThreadMarker;
                use objc2_app_kit::{NSAlertFirstButtonReturn, NSModalResponse, NSWindow};

                let Some(mtm) = MainThreadMarker::new() else {
                    let _ = tx.send(cancel_id);
                    return;
                };
                let ns_window: &NSWindow = &*view.ns_window().cast();
                let alert = build_ns_alert(mtm, &spec);
                let tx_slot = Mutex::new(Some(tx));
                let handler = RcBlock::new(move |response: NSModalResponse| {
                    let idx = if response >= NSAlertFirstButtonReturn {
                        (response - NSAlertFirstButtonReturn) as usize
                    } else {
                        cancel_id
                    };
                    if let Some(sender) = tx_slot.lock().take() {
                        let _ = sender.send(idx);
                    }
                });
                alert.beginSheetModalForWindow_completionHandler(ns_window, Some(&handler));
            });
            if sent.is_ok() {
                return rx.await.unwrap_or(cancel_id);
            }
            return cancel_id;
        }

        dispatch2::DispatchQueue::main().exec_async(move || unsafe {
            use objc2::MainThreadMarker;
            use objc2_app_kit::NSAlertFirstButtonReturn;

            let Some(mtm) = MainThreadMarker::new() else {
                let _ = tx.send(cancel_id);
                return;
            };
            let alert = build_ns_alert(mtm, &spec);
            let response = alert.runModal();
            let idx = if response >= NSAlertFirstButtonReturn {
                (response - NSAlertFirstButtonReturn) as usize
            } else {
                cancel_id
            };
            let _ = tx.send(idx);
        });
        rx.await.unwrap_or(cancel_id)
    }
    #[cfg(target_os = "windows")]
    {
        super::dialogs_windows::show_alert(spec, parent).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = parent;
        spec.cancel_id
    }
}

/// A dialog without a parent that closes by itself once `done` holds. `None` when it did, else the clicked button.
pub async fn show_alert_until(spec: AlertSpec, done: impl Fn() -> bool + Send + 'static) -> Option<usize> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = oneshot::channel::<Option<usize>>();
        dispatch2::DispatchQueue::main().exec_async(move || unsafe {
            use objc2::MainThreadMarker;
            use objc2_app_kit::{NSAlertFirstButtonReturn, NSApplication, NSModalPanelRunLoopMode, NSModalResponseAbort};
            use objc2_foundation::{NSRunLoop, NSTimer};

            let Some(mtm) = MainThreadMarker::new() else { return };
            if done() {
                let _ = tx.send(None);
                return;
            }
            let alert = build_ns_alert(mtm, &spec);
            // The main dispatch queue is busy with this block, so only a timer of the modal loop can end it.
            let check = block2::RcBlock::new(move |_: std::ptr::NonNull<NSTimer>| {
                if done() {
                    NSApplication::sharedApplication(MainThreadMarker::new_unchecked()).abortModal();
                }
            });
            let timer = NSTimer::timerWithTimeInterval_repeats_block(0.3, true, &check);
            NSRunLoop::currentRunLoop().addTimer_forMode(&timer, NSModalPanelRunLoopMode);
            let response = alert.runModal();
            timer.invalidate();
            alert.window().orderOut(None);
            let _ = tx.send((response != NSModalResponseAbort).then(|| (response - NSAlertFirstButtonReturn).max(0) as usize));
        });
        rx.await.unwrap_or(Some(usize::MAX))
    }
    #[cfg(target_os = "windows")]
    {
        super::dialogs_windows::show_alert_until(spec, done).await
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        (!done()).then_some(spec.cancel_id)
    }
}

#[cfg(target_os = "macos")]
unsafe fn build_ns_alert(
    mtm: objc2::MainThreadMarker,
    spec: &AlertSpec,
) -> objc2::rc::Retained<objc2_app_kit::NSAlert> {
    use objc2_app_kit::{NSAlert, NSAlertStyle};
    use objc2_foundation::NSString;

    let alert = NSAlert::new(mtm);
    alert.setAlertStyle(match spec.style {
        AlertStyle::Informational => NSAlertStyle::Informational,
        AlertStyle::Warning => NSAlertStyle::Warning,
        AlertStyle::Critical => NSAlertStyle::Critical,
    });
    alert.setMessageText(&NSString::from_str(&spec.message));
    alert.setInformativeText(&NSString::from_str(&spec.detail));

    for label in &spec.buttons {
        alert.addButtonWithTitle(&NSString::from_str(label));
    }

    // Match Electron's defaultId / cancelId keyEquivalent assignment:
    // Clear implicit Return from non-default buttons, assign Return to default_id,
    // and Escape (\x1b) to cancel_id when distinct from default_id.
    let buttons = alert.buttons();
    let count = buttons.count();
    for i in 0..count {
        let btn = buttons.objectAtIndex(i);
        if i == spec.default_id {
            btn.setKeyEquivalent(&NSString::from_str("\r"));
        } else if i == spec.cancel_id {
            btn.setKeyEquivalent(&NSString::from_str("\x1b"));
        } else {
            btn.setKeyEquivalent(&NSString::from_str(""));
        }
    }

    alert
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_approval_copy_and_buttons_match_electron() {
        let prompt = RemoteApprovalPrompt {
            label: "Lab Mac".into(),
            hostname: "10.0.0.5".into(),
            port: 8443,
            fingerprint: "ABCDEF1234567890".into(),
            repairing: false,
        };
        let ko = describe_remote_approval(&prompt, "ko-KR");
        assert_eq!(ko.title, "원격 콘솔 연결 확인");
        assert_eq!(ko.buttons, vec!["취소", "연결"]);
        assert_eq!(ko.default_id, 0);
        assert_eq!(ko.cancel_id, 0);
        assert!(ko.detail.contains("ABCD EF12 3456 7890"));

        let en = describe_remote_approval(
            &RemoteApprovalPrompt { repairing: true, ..prompt },
            "en-US",
        );
        assert_eq!(en.title, "Reconnect remote console");
        assert_eq!(en.buttons, vec!["Cancel", "Connect"]);
        assert_eq!(en.default_id, 0);
    }

    #[test]
    fn lock_recover_defaults_to_cancel() {
        let err = SidecarError::StartError {
            code: "console_lock_ownerless".into(),
            detail: "empty".into(),
            ending: None,
        };
        let ko = describe_lock_recover_dialog(&err, None, "ko").unwrap();
        assert_eq!(ko.buttons, vec!["잠금 정리 후 다시 시작", "취소"]);
        assert_eq!(ko.default_id, 1);
        assert_eq!(ko.cancel_id, 1);
    }

    #[test]
    fn first_run_failure_is_english_retry_quit() {
        let spec = describe_first_run_failure();
        assert_eq!(spec.title, "Fleet Console setup failed");
        assert_eq!(spec.buttons, vec!["Retry", "Quit"]);
        assert_eq!(spec.default_id, 0);
        assert_eq!(spec.cancel_id, 1);
    }

    #[test]
    fn startup_and_wsl_maintenance_dialogs_match_electron() {
        let distros = vec!["Ubuntu".to_string(), "Debian".to_string()];
        let ko = describe_startup_console_dialog(&distros, Some("failed"), "ko-KR");
        assert_eq!(ko.buttons, vec!["이 컴퓨터", "Ubuntu (WSL)", "Debian (WSL)", "취소"]);
        assert_eq!(ko.default_id, 3);
        assert_eq!(ko.cancel_id, 3);

        let maint = describe_wsl_maintenance_dialog("Ubuntu", "node-only", "22.22.0", "22.23.1", "en");
        assert_eq!(maint.buttons, vec!["Cancel", "Update"]);
        assert_eq!(maint.default_id, 0);
        assert_eq!(maint.message, "Ubuntu · Node.js 22.22.0 → 22.23.1");
    }
}
