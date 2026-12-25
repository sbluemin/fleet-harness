//! Native Windows dialogs via `TaskDialogIndirect` matching Electron's `message_box_win.cc`:
//! - English common button labels (`OK`, `Yes`, `No`, `Cancel`, `Retry`, `Close`) map to
//!   `TASKDIALOG_COMMON_BUTTON_FLAGS` (rendered in the Windows OS language, e.g. `"취소"` on Korean Windows).
//! - Custom buttons render as Windows command links (`TDF_USE_COMMAND_LINKS`) when `buttons.len() > 1`
//!   and `!spec.no_link`.
//! - Falls back to `MessageBoxW` if ComCtl32 v6 is absent.

use std::{ffi::OsStr, os::windows::ffi::OsStrExt};

use tauri::WebviewWindow;
use windows::{
    core::{HRESULT, PCWSTR},
    Win32::{
        Foundation::{HWND, LPARAM, S_OK, WPARAM},
        UI::{
            Controls::{
                TaskDialogIndirect, TASKDIALOG_NOTIFICATIONS, TASKDIALOGCONFIG, TASKDIALOGCONFIG_0, TASKDIALOG_BUTTON,
                TASKDIALOG_COMMON_BUTTON_FLAGS, TDCBF_CANCEL_BUTTON, TDCBF_CLOSE_BUTTON,
                TDCBF_NO_BUTTON, TDCBF_OK_BUTTON, TDCBF_RETRY_BUTTON, TDCBF_YES_BUTTON,
                TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_SIZE_TO_CONTENT, TDM_CLICK_BUTTON, TDN_TIMER, TDF_USE_COMMAND_LINKS,
                TD_ERROR_ICON, TD_INFORMATION_ICON, TD_WARNING_ICON,
            },
            WindowsAndMessaging::{
                MessageBoxW, SendMessageW, IDCANCEL, IDCLOSE, IDNO, IDOK, IDRETRY, IDYES, MB_DEFBUTTON1,
                MB_DEFBUTTON2, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK,
                MB_OKCANCEL, MB_YESNO,
            },
        },
    },
};

use super::dialogs::{AlertSpec, AlertStyle};

const BUTTON_ID_BASE: i32 = 1000;

fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

/// Maps Electron's recognized English common button labels to Win32 TaskDialog common buttons
/// so Windows renders them as standard bottom-bar buttons in the OS display language.
fn common_button_for_label(label: &str) -> Option<(TASKDIALOG_COMMON_BUTTON_FLAGS, i32)> {
    let normalized: String = label
        .chars()
        .filter(|&c| c != '&')
        .collect::<String>()
        .trim()
        .to_ascii_lowercase();
    match normalized.as_str() {
        "ok" => Some((TDCBF_OK_BUTTON, IDOK.0)),
        "yes" => Some((TDCBF_YES_BUTTON, IDYES.0)),
        "no" => Some((TDCBF_NO_BUTTON, IDNO.0)),
        "cancel" => Some((TDCBF_CANCEL_BUTTON, IDCANCEL.0)),
        "retry" => Some((TDCBF_RETRY_BUTTON, IDRETRY.0)),
        "close" => Some((TDCBF_CLOSE_BUTTON, IDCLOSE.0)),
        _ => None,
    }
}

pub async fn show_alert(spec: AlertSpec, parent: Option<WebviewWindow>) -> usize {
    let parent_hwnd: usize = parent
        .as_ref()
        .filter(|w| w.is_visible().unwrap_or(false))
        .and_then(|w| w.hwnd().ok())
        .map(|h| h.0 as usize)
        .unwrap_or(0);
    let cancel_id = spec.cancel_id;
    tokio::task::spawn_blocking(move || show_task_dialog_blocking(&spec, parent_hwnd, None))
        .await
        .unwrap_or(cancel_id)
}

/// Closes by itself once `done` holds: `None` then, else the clicked button.
pub async fn show_alert_until(spec: AlertSpec, done: impl Fn() -> bool + Send + 'static) -> Option<usize> {
    let cancel_id = spec.cancel_id;
    tokio::task::spawn_blocking(move || {
        if done() {
            return None;
        }
        let watch = Watch { done: &done, ended: std::cell::Cell::new(false) };
        let clicked = show_task_dialog_blocking(&spec, 0, Some(&watch));
        (!watch.ended.get()).then_some(clicked)
    })
    .await
    .unwrap_or(Some(cancel_id))
}

struct Watch<'a> {
    done: &'a dyn Fn() -> bool,
    ended: std::cell::Cell<bool>,
}

/// Runs on the dialog's thread about every 200 ms.
unsafe extern "system" fn on_dialog_event(hwnd: HWND, event: TASKDIALOG_NOTIFICATIONS, _: WPARAM, _: LPARAM, data: isize) -> HRESULT {
    let watch = &*(data as *const Watch);
    if event == TDN_TIMER && !watch.ended.get() && (watch.done)() {
        watch.ended.set(true);
        SendMessageW(hwnd, TDM_CLICK_BUTTON.0 as u32, Some(WPARAM(IDCANCEL.0 as usize)), Some(LPARAM(0)));
    }
    S_OK
}

fn show_task_dialog_blocking(spec: &AlertSpec, parent_hwnd: usize, watch: Option<&Watch>) -> usize {
    let hwnd = HWND(parent_hwnd as *mut core::ffi::c_void);
    let title_w = to_wide(&spec.title);
    let message_w = to_wide(&spec.message);
    let detail_w = to_wide(&spec.detail);

    let effective_buttons: Vec<String> = if spec.buttons.is_empty() {
        vec!["OK".into()]
    } else {
        spec.buttons.clone()
    };

    let mut common_flags = TASKDIALOG_COMMON_BUTTON_FLAGS(0);
    let mut custom_wides: Vec<(i32, Vec<u16>)> = Vec::new();
    let mut button_ids: Vec<i32> = Vec::with_capacity(effective_buttons.len());

    for (idx, label) in effective_buttons.iter().enumerate() {
        if let Some((flag, win_id)) = common_button_for_label(label) {
            if (common_flags.0 & flag.0) == 0 {
                common_flags |= flag;
                button_ids.push(win_id);
                continue;
            }
        }
        let custom_id = BUTTON_ID_BASE + idx as i32;
        custom_wides.push((custom_id, to_wide(label)));
        button_ids.push(custom_id);
    }

    let custom_buttons: Vec<TASKDIALOG_BUTTON> = custom_wides
        .iter()
        .map(|(id, wide)| TASKDIALOG_BUTTON {
            nButtonID: *id,
            pszButtonText: PCWSTR(wide.as_ptr()),
        })
        .collect();

    let icon = match spec.style {
        AlertStyle::Informational => TD_INFORMATION_ICON,
        AlertStyle::Warning => TD_WARNING_ICON,
        AlertStyle::Critical => TD_ERROR_ICON,
    };

    let mut flags = TDF_ALLOW_DIALOG_CANCELLATION | TDF_SIZE_TO_CONTENT;
    if !spec.no_link && !custom_buttons.is_empty() && effective_buttons.len() > 1 {
        flags |= TDF_USE_COMMAND_LINKS;
    }

    let default_idx = spec.default_id.min(button_ids.len().saturating_sub(1));
    let mut cfg = TASKDIALOGCONFIG::default();
    cfg.cbSize = std::mem::size_of::<TASKDIALOGCONFIG>() as u32;
    cfg.hwndParent = hwnd;
    cfg.dwFlags = flags;
    cfg.dwCommonButtons = common_flags;
    cfg.pszWindowTitle = PCWSTR(title_w.as_ptr());
    cfg.Anonymous1 = TASKDIALOGCONFIG_0 { pszMainIcon: icon };
    cfg.pszMainInstruction = PCWSTR(message_w.as_ptr());
    if !spec.detail.is_empty() {
        cfg.pszContent = PCWSTR(detail_w.as_ptr());
    }
    if !custom_buttons.is_empty() {
        cfg.cButtons = custom_buttons.len() as u32;
        cfg.pButtons = custom_buttons.as_ptr();
    }
    cfg.nDefaultButton = button_ids[default_idx];

    if let Some(watch) = watch {
        cfg.dwFlags = flags | TDF_CALLBACK_TIMER;
        cfg.pfCallback = Some(on_dialog_event);
        cfg.lpCallbackData = watch as *const Watch as isize;
    }

    let mut pressed: i32 = 0;
    let res = unsafe { TaskDialogIndirect(&cfg, Some(&mut pressed), None, None) };
    if res.is_ok() {
        if let Some(idx) = button_ids.iter().position(|&id| id == pressed) {
            return idx;
        }
        return spec.cancel_id.min(effective_buttons.len().saturating_sub(1));
    }

    // Fallback to MessageBoxW when ComCtl32 v6 activation context is unavailable.
    fallback_message_box(spec, hwnd)
}

fn fallback_message_box(spec: &AlertSpec, hwnd: HWND) -> usize {
    let body = if spec.detail.is_empty() {
        spec.message.clone()
    } else {
        format!("{}\n\n{}", spec.message, spec.detail)
    };
    let title_w = to_wide(&spec.title);
    let body_w = to_wide(&body);
    let icon = match spec.style {
        AlertStyle::Informational => MB_ICONINFORMATION,
        AlertStyle::Warning => MB_ICONWARNING,
        AlertStyle::Critical => MB_ICONERROR,
    };
    let count = spec.buttons.len();
    let style = if count <= 1 {
        MB_OK | icon
    } else if spec.default_id == 0 {
        MB_OKCANCEL | MB_DEFBUTTON1 | icon
    } else {
        MB_YESNO | MB_DEFBUTTON2 | icon
    };
    let rc = unsafe {
        MessageBoxW(
            Some(hwnd),
            PCWSTR(body_w.as_ptr()),
            PCWSTR(title_w.as_ptr()),
            style,
        )
    };
    if count <= 1 {
        0
    } else if rc == IDOK || rc == IDYES {
        if spec.cancel_id == 0 { 1 } else { 0 }
    } else {
        spec.cancel_id.min(count.saturating_sub(1))
    }
}
