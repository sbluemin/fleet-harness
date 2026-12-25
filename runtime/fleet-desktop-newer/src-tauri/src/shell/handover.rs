//! Taking the shared Console over from the Electron Desktop (Fleet Console).
//!
//! Both apps use `~/.fleet`, and one Console has one managing Desktop (docs/console-lifecycle-contract.md). This app
//! never stops a Console another Desktop manages. It asks that Desktop to quit, which ends its own Console, and only
//! then touches the shared folders: building the shell already opens the Fleet Chrome socket there.

#[cfg(target_os = "macos")]
use crate::core::env::ELECTRON_BUNDLE_ID;
use crate::core::{env::DesktopEnv, log::Logger};

use super::{
    dialogs::{self, AlertSpec, AlertStyle},
    state::{detect_os_locale, is_korean_locale},
};

/// Only the shared Console slot can conflict; an isolated run may sit beside the Electron Desktop.
pub fn needed(env: &DesktopEnv) -> bool {
    !env.console_pinned && electron_desktop_runs()
}

/// True once the Electron Desktop is gone. False when the person cancels.
pub async fn take_over(env: &DesktopEnv, log: &Logger) -> bool {
    log.info("the Electron Desktop is running; asking the person before taking its Console over");
    if env.start_inactive {
        log.error("a background run cannot ask, so it ends here");
        return false;
    }
    let korean = is_korean_locale(&detect_os_locale());
    if CAN_ASK_TO_QUIT {
        match dialogs::show_alert_until(describe_offer(korean), || !electron_desktop_runs()).await {
            Some(0) => ask_to_quit(log),
            Some(_) => return cancelled(log),
            None => {}
        }
    }
    let gone = dialogs::show_alert_until(describe_wait(korean, CAN_ASK_TO_QUIT), || !electron_desktop_runs()).await.is_none();
    if !gone {
        return cancelled(log);
    }
    log.info("the Electron Desktop quit; starting");
    true
}

fn cancelled(log: &Logger) -> bool {
    log.info("the person kept the Electron Desktop");
    false
}

/// macOS delivers a normal Quit to another app. Windows has no such request: closing Electron's window only hides it.
const CAN_ASK_TO_QUIT: bool = cfg!(target_os = "macos");

fn describe_offer(korean: bool) -> AlertSpec {
    let (message, detail, buttons) = if korean {
        ("Fleet Console이 켜져 있어요", "Fleet은 Fleet Console과 같은 데이터를 쓰고, 콘솔은 한 번에 앱 하나만 관리할 수 있어요.\n\nFleet Console을 종료하면 Fleet이 이어서 열려요. 대화와 목표는 그대로 남지만 지금 진행 중인 작업은 멈춰요.", ["Fleet Console 종료하고 열기", "취소"])
    } else {
        ("Fleet Console is open", "Fleet uses the same data as Fleet Console, and only one app can manage the Console at a time.\n\nFleet opens once Fleet Console quits. Your chats and objectives stay, but work in progress stops.", ["Quit Fleet Console and Open", "Cancel"])
    };
    alert(message, detail, &buttons, 1)
}

fn describe_wait(korean: bool, asked: bool) -> AlertSpec {
    let (message, detail, cancel) = match (korean, asked) {
        (true, true) => ("Fleet Console을 종료하고 있어요", "종료되면 Fleet이 자동으로 열려요. 오래 걸리면 Fleet Console에서 직접 종료해 주세요.", "취소"),
        (false, true) => ("Fleet Console is quitting", "Fleet opens by itself when it is done. If this takes long, quit Fleet Console yourself.", "Cancel"),
        (true, false) => ("Fleet Console을 먼저 종료해 주세요", "Fleet은 Fleet Console과 같은 데이터를 쓰고, 콘솔은 한 번에 앱 하나만 관리할 수 있어요.\n\n작업 표시줄 오른쪽의 Fleet Console 아이콘을 오른쪽 클릭하고 종료를 누르세요. 종료되면 Fleet이 자동으로 열려요. 대화와 목표는 그대로 남지만 지금 진행 중인 작업은 멈춰요.", "취소"),
        (false, false) => ("Quit Fleet Console first", "Fleet uses the same data as Fleet Console, and only one app can manage the Console at a time.\n\nRight-click the Fleet Console icon at the right end of the taskbar and choose Quit. Fleet then opens by itself. Your chats and objectives stay, but work in progress stops.", "Cancel"),
    };
    alert(message, detail, &[cancel], 0)
}

fn alert(message: &str, detail: &str, buttons: &[&str], cancel_id: usize) -> AlertSpec {
    AlertSpec {
        style: AlertStyle::Informational,
        title: crate::core::env::PRODUCT_NAME.into(),
        message: message.into(),
        detail: detail.into(),
        buttons: buttons.iter().map(|label| (*label).into()).collect(),
        default_id: cancel_id,
        cancel_id,
        no_link: true,
    }
}

#[cfg(target_os = "macos")]
fn electron_desktops() -> Vec<objc2::rc::Retained<objc2_app_kit::NSRunningApplication>> {
    use objc2_foundation::NSString;
    objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(ELECTRON_BUNDLE_ID))
        .iter()
        .filter(|app| !app.isTerminated() && app.processIdentifier() != std::process::id() as i32)
        .collect()
}

#[cfg(target_os = "macos")]
pub fn electron_desktop_runs() -> bool {
    !electron_desktops().is_empty()
}

#[cfg(target_os = "macos")]
fn ask_to_quit(log: &Logger) {
    for app in electron_desktops() {
        log.info(format!("asked pid {} to quit: {}", app.processIdentifier(), app.terminate()));
    }
}

/// Electron keeps one process per window and service, all under the installed executable's name. Other signed-in people
/// have their own data, so only this session counts.
#[cfg(target_os = "windows")]
pub fn electron_desktop_runs() -> bool {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::{
            Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
            RemoteDesktop::ProcessIdToSessionId,
        },
    };
    let session = |pid: u32| {
        let mut id = 0;
        unsafe { ProcessIdToSessionId(pid, &mut id) }.ok().map(|_| id)
    };
    let own = session(std::process::id());
    let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else { return false };
    let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
    let mut found = false;
    let mut more = unsafe { Process32FirstW(snapshot, &mut entry) }.is_ok();
    while more && !found {
        let length = entry.szExeFile.iter().position(|unit| *unit == 0).unwrap_or(entry.szExeFile.len());
        found = String::from_utf16_lossy(&entry.szExeFile[..length]).eq_ignore_ascii_case("Fleet Console.exe") && session(entry.th32ProcessID) == own;
        more = unsafe { Process32NextW(snapshot, &mut entry) }.is_ok();
    }
    let _ = unsafe { CloseHandle(snapshot) };
    found
}

#[cfg(not(target_os = "macos"))]
fn ask_to_quit(_log: &Logger) {}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn electron_desktop_runs() -> bool {
    false
}
