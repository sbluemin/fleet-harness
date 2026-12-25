//! Native macOS application menu and tray menu builder + menu event dispatcher.
//! Ports `runtime/fleet-desktop/src/menu.ts` and `tray.ts` verbatim (ko/en labels, accelerators,
//! companion submenus, updater state items, edit roles for WKWebView shortcuts, dynamic rebuilds).

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
    AppHandle, Wry,
};

use crate::core::{ctx::Ctx, ports, Result};
use super::{state::is_korean_locale, Base};

const COMPANION_MIN_ACTOR_SIZE: i64 = 30;
const COMPANION_MEDIUM_ACTOR_SIZE: i64 = 45;
const COMPANION_MAX_ACTOR_SIZE: i64 = 112;

#[allow(dead_code)]
pub struct NativeMenuLabels {
    pub show: &'static str,
    pub show_fleet_console: &'static str,
    pub desktop_companion: &'static str,
    pub return_to_console: &'static str,
    pub enter_companion: &'static str,
    pub snooze_companion: &'static str,
    pub reset_companion_position: &'static str,
    pub summon_companion_chat: &'static str,
    pub companion_plan: &'static str,
    pub companion_size: &'static str,
    pub companion_size_auto: &'static str,
    pub companion_size_small: &'static str,
    pub companion_size_medium: &'static str,
    pub companion_size_large: &'static str,
    pub companion_motion: &'static str,
    pub companion_motion_calm: &'static str,
    pub companion_motion_lively: &'static str,
    pub companion_motion_still: &'static str,
    pub companion_hide_on_full_screen: &'static str,
    pub companion_still_on_battery: &'static str,
    pub companion_display: &'static str,
    pub diagnostics: &'static str,
    pub quit: &'static str,
    pub quit_app: &'static str,
    pub edit: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view: &'static str,
    pub window: &'static str,
    pub close_window: &'static str,
    pub reload_console: &'static str,
    pub zoom_in: &'static str,
    pub zoom_out: &'static str,
    pub actual_size: &'static str,
    pub downloading_update: &'static str,
    pub check_for_updates: &'static str,
    pub is_ko: bool,
}

impl NativeMenuLabels {
    pub fn restart_to_update(&self, version: &str) -> String {
        if self.is_ko {
            format!("{version} 업데이트 재시작")
        } else {
            format!("Restart to Update to {version}")
        }
    }

    pub fn download_update(&self, version: &str) -> String {
        if self.is_ko {
            format!("{version} 업데이트 다운로드…")
        } else {
            format!("Download Update {version}…")
        }
    }
}

pub fn resolve_labels(locale: &str) -> NativeMenuLabels {
    if is_korean_locale(locale) {
        NativeMenuLabels {
            show: "열기",
            show_fleet_console: "Fleet Console 열기",
            desktop_companion: "데스크톱 컴패니언",
            return_to_console: "Fleet Console로 돌아가기",
            enter_companion: "데스크톱 컴패니언으로 전환",
            snooze_companion: "잠시 숨기기",
            reset_companion_position: "위치 초기화",
            summon_companion_chat: "제독 채팅 열기/닫기",
            companion_plan: "작전 입안",
            companion_size: "크기",
            companion_size_auto: "자동",
            companion_size_small: "작게",
            companion_size_medium: "보통",
            companion_size_large: "크게",
            companion_motion: "움직임",
            companion_motion_calm: "차분하게",
            companion_motion_lively: "활발하게",
            companion_motion_still: "가만히",
            companion_hide_on_full_screen: "전체 화면에서 숨기기",
            companion_still_on_battery: "배터리 사용 시 멈춤",
            companion_display: "모니터 전환",
            diagnostics: "진단 로그",
            quit: "종료",
            quit_app: "Fleet Console 종료",
            edit: "편집",
            undo: "실행 취소",
            redo: "다시 실행",
            cut: "오려두기",
            copy: "복사하기",
            paste: "붙여넣기",
            select_all: "전체 선택",
            view: "보기",
            window: "창",
            close_window: "창 닫기",
            reload_console: "콘솔 새로고침",
            zoom_in: "확대",
            zoom_out: "축소",
            actual_size: "실제 크기",
            downloading_update: "업데이트 다운로드 중…",
            check_for_updates: "업데이트 확인",
            is_ko: true,
        }
    } else {
        NativeMenuLabels {
            show: "Show",
            show_fleet_console: "Show Fleet Console",
            desktop_companion: "Desktop Companion",
            return_to_console: "Return to Fleet Console",
            enter_companion: "Enter Desktop Companion",
            snooze_companion: "Hide for Now",
            reset_companion_position: "Reset Position",
            summon_companion_chat: "Toggle Admiral Chat",
            companion_plan: "Plan an Operation",
            companion_size: "Size",
            companion_size_auto: "Auto",
            companion_size_small: "Small",
            companion_size_medium: "Medium",
            companion_size_large: "Large",
            companion_motion: "Motion",
            companion_motion_calm: "Calm",
            companion_motion_lively: "Lively",
            companion_motion_still: "Still",
            companion_hide_on_full_screen: "Hide in Full Screen",
            companion_still_on_battery: "Stop on Battery",
            companion_display: "Switch Display",
            diagnostics: "Diagnostics",
            quit: "Quit",
            quit_app: "Quit Fleet Console",
            edit: "Edit",
            undo: "Undo",
            redo: "Redo",
            cut: "Cut",
            copy: "Copy",
            paste: "Paste",
            select_all: "Select All",
            view: "View",
            window: "Window",
            close_window: "Close Window",
            reload_console: "Reload Console",
            zoom_in: "Zoom In",
            zoom_out: "Zoom Out",
            actual_size: "Actual Size",
            downloading_update: "Downloading Update…",
            check_for_updates: "Check for Updates",
            is_ko: false,
        }
    }
}

/// Builds and installs the macOS application menu bar (no visible menu bar on Windows).
pub fn install_app_menu(
    ctx: &Ctx,
    locale: &str,
    console_ready: bool,
    companion_state: &Value,
    update_state: Option<&Value>,
) -> Result<()> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (ctx, locale, console_ready, companion_state, update_state);
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
    let app = &ctx.app;
    let labels = resolve_labels(locale);
    let app_title = if ctx.env.packaged {
        "Fleet Console"
    } else {
        "Fleet Console Dev"
    };

    // 1) App Menu
    let app_sub = Submenu::new(app, app_title, true)?;
    app_sub.append(&MenuItem::with_id(app, "menu.show", labels.show, true, None::<&str>)?)?;
    app_sub.append(&PredefinedMenuItem::separator(app)?)?;
    append_companion_items(app, &app_sub, companion_state, &labels, "app")?;
    app_sub.append(&PredefinedMenuItem::separator(app)?)?;
    if let Some(upd) = update_state {
        append_update_item(app, &app_sub, upd, &labels, "app")?;
        app_sub.append(&PredefinedMenuItem::separator(app)?)?;
    }
    app_sub.append(&MenuItem::with_id(app, "menu.diagnostics", labels.diagnostics, true, None::<&str>)?)?;
    // Use standard macOS quit role (terminate:) so macOS automatically adds the alternate
    // "Quit and Keep Windows" (⌥⌘Q) item while terminate.rs routes terminate: to the graceful quit.
    app_sub.append(&PredefinedMenuItem::quit(app, Some(labels.quit_app))?)?;

    // 2) Edit Menu (required so WKWebView receives Cmd+Z/Shift+Z/X/C/V/A)
    let edit_sub = Submenu::new(app, labels.edit, true)?;
    edit_sub.append(&PredefinedMenuItem::undo(app, Some(labels.undo))?)?;
    edit_sub.append(&PredefinedMenuItem::redo(app, Some(labels.redo))?)?;
    edit_sub.append(&PredefinedMenuItem::separator(app)?)?;
    edit_sub.append(&PredefinedMenuItem::cut(app, Some(labels.cut))?)?;
    edit_sub.append(&PredefinedMenuItem::copy(app, Some(labels.copy))?)?;
    edit_sub.append(&PredefinedMenuItem::paste(app, Some(labels.paste))?)?;
    edit_sub.append(&PredefinedMenuItem::select_all(app, Some(labels.select_all))?)?;

    // 3) View Menu (visible items + hidden alternate zoom accelerators)
    let view_sub = Submenu::new(app, labels.view, true)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.reload",
        labels.reload_console,
        console_ready,
        Some("CmdOrCtrl+R"),
    )?)?;
    view_sub.append(&PredefinedMenuItem::separator(app)?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.zoom_in",
        labels.zoom_in,
        console_ready,
        None::<&str>,
    )?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.zoom_in_eq",
        "__hidden_zoom_in_eq",
        console_ready,
        None::<&str>,
    )?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.zoom_in_num",
        "__hidden_zoom_in_num",
        console_ready,
        None::<&str>,
    )?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.zoom_out",
        labels.zoom_out,
        console_ready,
        Some("CmdOrCtrl+-"),
    )?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.zoom_out_num",
        "__hidden_zoom_out_num",
        console_ready,
        None::<&str>,
    )?)?;
    view_sub.append(&MenuItem::with_id(
        app,
        "menu.view.actual_size",
        labels.actual_size,
        console_ready,
        Some("CmdOrCtrl+0"),
    )?)?;

    // 4) Window Menu
    let win_sub = Submenu::new(app, labels.window, true)?;
    win_sub.append(&PredefinedMenuItem::close_window(app, Some(labels.close_window))?)?;

    let menu = Menu::with_items(app, &[&app_sub, &edit_sub, &view_sub, &win_sub])?;
    app.set_menu(menu)?;

    configure_macos_menu_items(app, labels.view, labels.zoom_in);
    Ok(())
    }
}

/// Builds the right-click context menu for the macOS menu bar icon (tray.ts).
pub fn build_tray_menu(
    app: &AppHandle<Wry>,
    locale: &str,
    console_ready: bool,
    companion_state: &Value,
    update_state: Option<&Value>,
) -> Result<Menu<Wry>> {
    let labels = resolve_labels(locale);
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.show",
        labels.show_fleet_console,
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    append_companion_items(app, &menu, companion_state, &labels, "tray")?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.view.zoom_in",
        labels.zoom_in,
        console_ready,
        Some("Ctrl+Equal"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.view.zoom_out",
        labels.zoom_out,
        console_ready,
        Some("Ctrl+-"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.view.actual_size",
        labels.actual_size,
        console_ready,
        Some("Ctrl+0"),
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.view.reload",
        labels.reload_console,
        console_ready,
        Some("Ctrl+R"),
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    if let Some(upd) = update_state {
        append_update_item(app, &menu, upd, &labels, "tray")?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "tray.diagnostics",
        labels.diagnostics,
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&MenuItem::with_id(
        app,
        "tray.quit",
        labels.quit,
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

trait MenuContainer {
    fn add_item(&self, item: &dyn tauri::menu::IsMenuItem<Wry>) -> tauri::Result<()>;
}

impl MenuContainer for Submenu<Wry> {
    fn add_item(&self, item: &dyn tauri::menu::IsMenuItem<Wry>) -> tauri::Result<()> {
        self.append(item)
    }
}

impl MenuContainer for Menu<Wry> {
    fn add_item(&self, item: &dyn tauri::menu::IsMenuItem<Wry>) -> tauri::Result<()> {
        self.append(item)
    }
}

fn append_companion_items<C: MenuContainer>(
    app: &AppHandle<Wry>,
    container: &C,
    state: &Value,
    labels: &NativeMenuLabels,
    prefix: &str,
) -> Result<()> {
    let enabled = state.get("enabled").and_then(Value::as_bool).unwrap_or(false);
    container.add_item(&CheckMenuItem::with_id(
        app,
        format!("{prefix}.companion.toggle_enabled"),
        labels.desktop_companion,
        true,
        enabled,
        None::<&str>,
    )?)?;
    if !enabled {
        return Ok(());
    }
    let overlay_visible = state
        .get("overlayVisible")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let snoozed = state.get("snoozed").and_then(Value::as_bool).unwrap_or(false);
    let active = overlay_visible || snoozed;

    let accel = state
        .get("shortcutAccelerator")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty());
    container.add_item(&MenuItem::with_id(
        app,
        format!("{prefix}.companion.summon_chat"),
        labels.summon_companion_chat,
        true,
        accel,
    )?)?;
    container.add_item(&MenuItem::with_id(
        app,
        format!("{prefix}.companion.open_planning"),
        labels.companion_plan,
        true,
        None::<&str>,
    )?)?;
    container.add_item(&MenuItem::with_id(
        app,
        format!("{prefix}.companion.toggle_session"),
        if active {
            labels.return_to_console
        } else {
            labels.enter_companion
        },
        true,
        None::<&str>,
    )?)?;

    if let Some(prefs) = state.get("preferences").and_then(Value::as_object) {
        container.add_item(&PredefinedMenuItem::separator(app)?)?;
        let actor_size = prefs.get("actorSize");
        let is_auto = actor_size.and_then(Value::as_str) == Some("auto");
        let size_num = actor_size.and_then(Value::as_i64);
        let custom_num = size_num.filter(|&n| {
            n != COMPANION_MIN_ACTOR_SIZE
                && n != COMPANION_MEDIUM_ACTOR_SIZE
                && n != COMPANION_MAX_ACTOR_SIZE
        });
        let size_title = match custom_num {
            Some(n) => format!("{} ({n})", labels.companion_size),
            None => labels.companion_size.to_string(),
        };
        let size_sub = Submenu::new(app, size_title, true)?;
        let size_choices: [(&str, &str, bool); 4] = [
            ("auto", labels.companion_size_auto, is_auto),
            (
                "30",
                labels.companion_size_small,
                size_num == Some(COMPANION_MIN_ACTOR_SIZE),
            ),
            (
                "45",
                labels.companion_size_medium,
                size_num == Some(COMPANION_MEDIUM_ACTOR_SIZE),
            ),
            (
                "112",
                labels.companion_size_large,
                size_num == Some(COMPANION_MAX_ACTOR_SIZE),
            ),
        ];
        for (val_key, label, checked) in size_choices {
            size_sub.append(&CheckMenuItem::with_id(
                app,
                format!("{prefix}.companion.size.{val_key}"),
                label,
                true,
                custom_num.is_none() && checked,
                None::<&str>,
            )?)?;
        }
        container.add_item(&size_sub)?;

        let motion = prefs.get("motionMode").and_then(Value::as_str).unwrap_or("calm");
        let motion_sub = Submenu::new(app, labels.companion_motion, true)?;
        for (mode, label) in [
            ("still", labels.companion_motion_still),
            ("calm", labels.companion_motion_calm),
            ("lively", labels.companion_motion_lively),
        ] {
            motion_sub.append(&CheckMenuItem::with_id(
                app,
                format!("{prefix}.companion.motion.{mode}"),
                label,
                true,
                motion == mode,
                None::<&str>,
            )?)?;
        }
        container.add_item(&motion_sub)?;

        container.add_item(&PredefinedMenuItem::separator(app)?)?;
        let still_on_battery = prefs
            .get("stillOnBattery")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        container.add_item(&CheckMenuItem::with_id(
            app,
            format!("{prefix}.companion.still_on_battery"),
            labels.companion_still_on_battery,
            true,
            still_on_battery,
            None::<&str>,
        )?)?;
        let hide_on_fs = prefs
            .get("hideOnFullScreen")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        container.add_item(&CheckMenuItem::with_id(
            app,
            format!("{prefix}.companion.hide_on_fullscreen"),
            labels.companion_hide_on_full_screen,
            true,
            hide_on_fs,
            None::<&str>,
        )?)?;
    }

    if let Some(displays) = state.get("displays").and_then(Value::as_array) {
        if displays.len() > 1 {
            let disp_sub = Submenu::new(app, labels.companion_display, true)?;
            for disp in displays {
                if let (Some(id), Some(label)) = (
                    disp.get("id").and_then(Value::as_i64),
                    disp.get("label").and_then(Value::as_str),
                ) {
                    let active = disp.get("active").and_then(Value::as_bool).unwrap_or(false);
                    disp_sub.append(&CheckMenuItem::with_id(
                        app,
                        format!("{prefix}.companion.display.{id}"),
                        label,
                        true,
                        active,
                        None::<&str>,
                    )?)?;
                }
            }
            container.add_item(&disp_sub)?;
        }
    }

    container.add_item(&MenuItem::with_id(
        app,
        format!("{prefix}.companion.reset_position"),
        labels.reset_companion_position,
        true,
        None::<&str>,
    )?)?;
    if active {
        container.add_item(&PredefinedMenuItem::separator(app)?)?;
        container.add_item(&CheckMenuItem::with_id(
            app,
            format!("{prefix}.companion.toggle_snoozed"),
            labels.snooze_companion,
            true,
            snoozed,
            None::<&str>,
        )?)?;
    }
    Ok(())
}

fn append_update_item<C: MenuContainer>(
    app: &AppHandle<Wry>,
    container: &C,
    update_state: &Value,
    labels: &NativeMenuLabels,
    prefix: &str,
) -> Result<()> {
    let phase = update_state
        .get("phase")
        .or_else(|| update_state.get("stage"))
        .and_then(Value::as_str)
        .unwrap_or("idle");
    let version = update_state.get("version").and_then(Value::as_str);

    match (phase, version) {
        ("downloading", _) => {
            container.add_item(&MenuItem::with_id(
                app,
                format!("{prefix}.update.downloading"),
                labels.downloading_update,
                false,
                None::<&str>,
            )?)?;
        }
        ("ready", Some(ver)) => {
            container.add_item(&MenuItem::with_id(
                app,
                format!("{prefix}.update.install"),
                labels.restart_to_update(ver),
                true,
                None::<&str>,
            )?)?;
        }
        ("available", Some(ver)) => {
            container.add_item(&MenuItem::with_id(
                app,
                format!("{prefix}.update.download"),
                labels.download_update(ver),
                true,
                None::<&str>,
            )?)?;
        }
        _ => {
            container.add_item(&MenuItem::with_id(
                app,
                format!("{prefix}.update.check"),
                labels.check_for_updates,
                true,
                None::<&str>,
            )?)?;
        }
    }
    Ok(())
}

/// Applies macOS AppKit menu adjustments that `muda` cannot express directly:
/// - Visible Zoom In gets exact `⌘+` (`keyEquivalent = "+"`, `Command`)
/// - Hidden alternate zoom items (`⌘=`, `⌘Num+`, `⌘Num-`) get `hidden = true` AND
///   `allowsKeyEquivalentWhenHidden = true` so AppKit honors all 5 zoom shortcuts
/// - Registers `NSApp.windowsMenu` exactly once per `NSMenu` (avoiding duplicate
///   separators before the window list across repeated rebuilds/locale switches)
/// - Inserts a `toggleFullScreen:` item (`⌃⌘F`) if AppKit has not already added one
///   anywhere in `mainMenu` (so switching UI language on Korean macOS never drops it
///   and automatic insertion never duplicates it)
#[cfg(target_os = "macos")]
fn configure_macos_menu_items(
    app: &AppHandle<Wry>,
    view_title: &'static str,
    zoom_in_title: &'static str,
) {
    #[cfg(target_os = "macos")]
    {
        // `app.set_menu` queues `init_app_menu` via `app.run_on_main_thread`; scheduling our
        // AppKit adjustments on the same FIFO main-thread queue ensures they run right after
        // the new NSMenu is installed as NSApp.mainMenu.
        let _ = app.run_on_main_thread(move || {
            if let Some(mtm) = objc2::MainThreadMarker::new() {
                apply_macos_menu_items(mtm, view_title, zoom_in_title);
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, view_title, zoom_in_title);
    }
}

#[cfg(target_os = "macos")]
const FALLBACK_FULLSCREEN_ITEM_TAG: isize = 0x464C_4653;

#[cfg(target_os = "macos")]
static MENU_OBSERVERS_INSTALLED: std::sync::Once = std::sync::Once::new();

#[cfg(target_os = "macos")]
fn apply_macos_menu_items(
    mtm: objc2::MainThreadMarker,
    view_title: &'static str,
    zoom_in_title: &'static str,
) {
    use objc2::sel;
    use objc2_app_kit::{NSApplication, NSEventModifierFlags, NSMenu, NSMenuItem};
    use objc2_foundation::{ns_string, NSString};

    install_macos_menu_observers();

    let app = NSApplication::sharedApplication(mtm);
    let Some(main_menu) = app.mainMenu() else { return };
    let count = main_menu.numberOfItems();

    let mut view_menu: Option<objc2::rc::Retained<NSMenu>> = None;
    let mut win_menu: Option<objc2::rc::Retained<NSMenu>> = None;

    for i in 0..count {
        let Some(top_item) = main_menu.itemAtIndex(i) else { continue };
        let Some(sub) = top_item.submenu() else { continue };
        // Menu order: App=0, Edit=1, View=2, Window=3.
        if i == 2 {
            view_menu = Some(sub.clone());
        } else if i == 3 {
            win_menu = Some(sub.clone());
        }
        let sub_count = sub.numberOfItems();
        for j in 0..sub_count {
            let Some(item) = sub.itemAtIndex(j) else { continue };
            let title = item.title().to_string();
            if title == zoom_in_title {
                item.setKeyEquivalent(&NSString::from_str("+"));
                item.setKeyEquivalentModifierMask(NSEventModifierFlags::Command);
            } else if title == "__hidden_zoom_in_eq" {
                item.setKeyEquivalent(&NSString::from_str("="));
                item.setKeyEquivalentModifierMask(NSEventModifierFlags::Command);
                item.setHidden(true);
                item.setAllowsKeyEquivalentWhenHidden(true);
            } else if title == "__hidden_zoom_in_num" {
                item.setKeyEquivalent(&NSString::from_str("+"));
                item.setKeyEquivalentModifierMask(
                    NSEventModifierFlags::Command | NSEventModifierFlags::NumericPad,
                );
                item.setHidden(true);
                item.setAllowsKeyEquivalentWhenHidden(true);
            } else if title == "__hidden_zoom_out_num" {
                item.setKeyEquivalent(&NSString::from_str("-"));
                item.setKeyEquivalentModifierMask(
                    NSEventModifierFlags::Command | NSEventModifierFlags::NumericPad,
                );
                item.setHidden(true);
                item.setAllowsKeyEquivalentWhenHidden(true);
            }
        }
    }

    if let Some(ref wm) = win_menu {
        // Guard against calling setWindowsMenu: twice on the same NSMenu, which causes
        // AppKit to append an extra separator before the window list on each call.
        let already_windows = app
            .windowsMenu()
            .as_deref()
            .is_some_and(|existing| std::ptr::eq(existing, &**wm));
        if !already_windows {
            app.setWindowsMenu(Some(wm));
        }
        collapse_duplicate_separators(wm);
    }

    deduplicate_full_screen_items(&main_menu);

    if count_toggle_full_screen_items(&main_menu) == 0 {
        let fs_title = localized_enter_full_screen_title();
        let fs_item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                mtm.alloc(),
                &NSString::from_str(&fs_title),
                Some(sel!(toggleFullScreen:)),
                ns_string!("f"),
            )
        };
        fs_item.setTag(FALLBACK_FULLSCREEN_ITEM_TAG);
        fs_item.setKeyEquivalentModifierMask(
            NSEventModifierFlags::Control | NSEventModifierFlags::Command,
        );
        fs_item.setEnabled(true);

        let sys_view_title = localized_system_view_title();
        if view_title == sys_view_title {
            if let Some(ref vm) = view_menu {
                vm.addItem(&fs_item);
            }
        } else if let Some(ref wm) = win_menu {
            wm.insertItem_atIndex(&fs_item, 0);
        }
    }

    // Re-check on the next main-thread turn so if AppKit auto-inserts its own
    // toggleFullScreen: item right after setMainMenu:/setWindowsMenu:, Accessibility
    // readers still observe a single entry even before any menu is opened.
    dispatch2::DispatchQueue::main().exec_async(|| {
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let app = NSApplication::sharedApplication(mtm);
            if let Some(main_menu) = app.mainMenu() {
                deduplicate_full_screen_items(&main_menu);
                cleanup_view_and_window_separators(&main_menu);
            }
        }
    });
}

#[cfg(target_os = "macos")]
fn install_macos_menu_observers() {
    MENU_OBSERVERS_INSTALLED.call_once(|| unsafe {
        use block2::RcBlock;
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSApplication;
        use objc2_foundation::{ns_string, NSNotification, NSNotificationCenter};

        let center = NSNotificationCenter::defaultCenter();

        // Right before any menu opens (including View/Window), ensure at most one
        // toggleFullScreen: item exists synchronously.
        let on_begin_tracking = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
            if let Some(mtm) = MainThreadMarker::new() {
                let app = NSApplication::sharedApplication(mtm);
                if let Some(main_menu) = app.mainMenu() {
                    deduplicate_full_screen_items(&main_menu);
                    cleanup_view_and_window_separators(&main_menu);
                }
            }
        });
        let obs1 = center.addObserverForName_object_queue_usingBlock(
            Some(ns_string!("NSMenuDidBeginTrackingNotification")),
            None,
            None,
            &on_begin_tracking,
        );
        std::mem::forget(obs1);

        // Whenever AppKit auto-inserts a system toggleFullScreen: item into any menu
        // (even without user interaction, e.g. before Accessibility inspection), drop
        // our fallback item on the next main-thread micro-turn to avoid re-entrant mutation.
        let on_did_add_item = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
            let Some(mtm) = MainThreadMarker::new() else { return };
            let app = NSApplication::sharedApplication(mtm);
            let Some(main_menu) = app.mainMenu() else { return };
            if count_toggle_full_screen_items(&main_menu) >= 2
                || view_or_window_has_dangling_separator(&main_menu)
            {
                dispatch2::DispatchQueue::main().exec_async(|| {
                    if let Some(mtm) = MainThreadMarker::new() {
                        let app = NSApplication::sharedApplication(mtm);
                        if let Some(main_menu) = app.mainMenu() {
                            deduplicate_full_screen_items(&main_menu);
                            cleanup_view_and_window_separators(&main_menu);
                        }
                    }
                });
            }
        });
        let obs2 = center.addObserverForName_object_queue_usingBlock(
            Some(ns_string!("NSMenuDidAddItemNotification")),
            None,
            None,
            &on_did_add_item,
        );
        std::mem::forget(obs2);

        // Re-check after entering or exiting full screen.
        for name in [
            ns_string!("NSWindowDidEnterFullScreenNotification"),
            ns_string!("NSWindowDidExitFullScreenNotification"),
        ] {
            let on_fs = RcBlock::new(move |_notif: std::ptr::NonNull<NSNotification>| {
                if let Some(mtm) = MainThreadMarker::new() {
                    let app = NSApplication::sharedApplication(mtm);
                    if let Some(main_menu) = app.mainMenu() {
                        deduplicate_full_screen_items(&main_menu);
                        cleanup_view_and_window_separators(&main_menu);
                    }
                }
            });
            let obs = center.addObserverForName_object_queue_usingBlock(
                Some(name),
                None,
                None,
                &on_fs,
            );
            std::mem::forget(obs);
        }
    });
}

#[cfg(target_os = "macos")]
fn view_or_window_has_dangling_separator(main_menu: &objc2_app_kit::NSMenu) -> bool {
    for idx in [2isize, 3isize] {
        let Some(top) = main_menu.itemAtIndex(idx) else { continue };
        let Some(sub) = top.submenu() else { continue };
        let count = sub.numberOfItems();
        if count == 0 {
            continue;
        }
        if sub.itemAtIndex(0).is_some_and(|i| i.isSeparatorItem())
            || sub.itemAtIndex(count - 1).is_some_and(|i| i.isSeparatorItem())
        {
            return true;
        }
        let mut prev_sep = false;
        for j in 0..count {
            let is_sep = sub.itemAtIndex(j).is_some_and(|i| i.isSeparatorItem());
            if is_sep && prev_sep {
                return true;
            }
            prev_sep = is_sep;
        }
    }
    false
}

#[cfg(target_os = "macos")]
fn cleanup_view_and_window_separators(main_menu: &objc2_app_kit::NSMenu) {
    for idx in [2isize, 3isize] {
        if let Some(top) = main_menu.itemAtIndex(idx) {
            if let Some(sub) = top.submenu() {
                collapse_duplicate_separators(&sub);
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn count_toggle_full_screen_items(main_menu: &objc2_app_kit::NSMenu) -> usize {
    let target = objc2::sel!(toggleFullScreen:);
    let mut total = 0;
    for i in 0..main_menu.numberOfItems() {
        let Some(top) = main_menu.itemAtIndex(i) else { continue };
        let Some(sub) = top.submenu() else { continue };
        for j in 0..sub.numberOfItems() {
            let Some(item) = sub.itemAtIndex(j) else { continue };
            if item.action() == Some(target) {
                total += 1;
            }
        }
    }
    total
}

/// If AppKit added its own `toggleFullScreen:` item alongside our fallback item (or if
/// multiple `toggleFullScreen:` items ever appear across menus), removes our tagged
/// fallback item(s) so exactly one entry remains regardless of insertion order.
#[cfg(target_os = "macos")]
fn deduplicate_full_screen_items(main_menu: &objc2_app_kit::NSMenu) {
    let target = objc2::sel!(toggleFullScreen:);
    let mut total = 0usize;
    let mut has_system_item = false;
    let mut ours: Vec<(isize, isize)> = Vec::new();

    for i in 0..main_menu.numberOfItems() {
        let Some(top) = main_menu.itemAtIndex(i) else { continue };
        let Some(sub) = top.submenu() else { continue };
        for j in 0..sub.numberOfItems() {
            let Some(item) = sub.itemAtIndex(j) else { continue };
            if item.action() == Some(target) {
                total += 1;
                if item.tag() == FALLBACK_FULLSCREEN_ITEM_TAG {
                    ours.push((i, j));
                } else {
                    has_system_item = true;
                }
            }
        }
    }

    if total < 2 {
        return;
    }

    // If a system-provided item exists, remove all of our fallback items; otherwise keep the first.
    let to_remove = if has_system_item {
        &ours[..]
    } else if ours.len() > 1 {
        &ours[1..]
    } else {
        &[]
    };

    let mut touched_menus = Vec::new();
    for &(top_idx, item_idx) in to_remove.iter().rev() {
        let Some(top) = main_menu.itemAtIndex(top_idx) else { continue };
        let Some(sub) = top.submenu() else { continue };
        if item_idx < sub.numberOfItems() {
            sub.removeItemAtIndex(item_idx);
            touched_menus.push(top_idx);
        }
    }
    for top_idx in touched_menus {
        if let Some(top) = main_menu.itemAtIndex(top_idx) {
            if let Some(sub) = top.submenu() {
                collapse_duplicate_separators(&sub);
            }
        }
    }
}

#[cfg(target_os = "macos")]
fn collapse_duplicate_separators(menu: &objc2_app_kit::NSMenu) {
    let mut prev_sep = true; // also drop any leading separator
    let mut i: isize = 0;
    while i < menu.numberOfItems() {
        let Some(item) = menu.itemAtIndex(i) else { break };
        if item.isSeparatorItem() {
            if prev_sep {
                menu.removeItemAtIndex(i);
                continue;
            }
            prev_sep = true;
        } else {
            prev_sep = false;
        }
        i += 1;
    }
    // Drop any trailing separator left behind when an item at the end was removed.
    while menu.numberOfItems() > 0 {
        let last_idx = menu.numberOfItems() - 1;
        let Some(last) = menu.itemAtIndex(last_idx) else { break };
        if last.isSeparatorItem() {
            menu.removeItemAtIndex(last_idx);
        } else {
            break;
        }
    }
}

#[cfg(target_os = "macos")]
fn appkit_menu_command_string(key: &str) -> Option<String> {
    use objc2_foundation::{ns_string, NSBundle, NSString};
    let bundle = NSBundle::bundleWithIdentifier(ns_string!("com.apple.AppKit"))?;
    let k = NSString::from_str(key);
    let localized = bundle.localizedStringForKey_value_table(
        &k,
        None,
        Some(ns_string!("MenuCommands")),
    );
    Some(localized.to_string())
}

#[cfg(target_os = "macos")]
fn system_prefers_korean() -> bool {
    use objc2_foundation::NSLocale;
    let langs = NSLocale::preferredLanguages();
    langs
        .firstObject()
        .map(|s| s.to_string().to_ascii_lowercase().starts_with("ko"))
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
fn localized_enter_full_screen_title() -> String {
    if let Some(s) = appkit_menu_command_string("Enter Full Screen") {
        if s != "Enter Full Screen" {
            return s;
        }
    }
    if system_prefers_korean() {
        "전체 화면 시작".to_string()
    } else {
        "Enter Full Screen".to_string()
    }
}

#[cfg(target_os = "macos")]
fn localized_system_view_title() -> String {
    if let Some(s) = appkit_menu_command_string("View") {
        if s != "View" {
            return s;
        }
    }
    if system_prefers_korean() {
        "보기".to_string()
    } else {
        "View".to_string()
    }
}

/// Dispatches any application menu or tray menu click event.
pub fn handle_menu_event(base: &Arc<Base>, event: &MenuEvent) {
    let id = event.id().as_ref();
    match id {
        "menu.show" | "tray.show" => base.window_ctrl.show_main_window(),
        "menu.diagnostics" | "tray.diagnostics" => {
            let logs = base.ctx.env.user_data.join("logs");
            super::window::open_folder_in_os(&logs);
        }
        "menu.quit" | "tray.quit" => {
            super::begin_graceful_quit(base.clone(), base.ctx.app.clone());
        }
        "menu.view.reload" | "tray.view.reload" => base.window_ctrl.reload_console(),
        "menu.view.zoom_in"
        | "menu.view.zoom_in_eq"
        | "menu.view.zoom_in_num"
        | "tray.view.zoom_in" => base.window_ctrl.zoom_in(),
        "menu.view.zoom_out" | "menu.view.zoom_out_num" | "tray.view.zoom_out" => {
            base.window_ctrl.zoom_out();
        }
        "menu.view.actual_size" | "tray.view.actual_size" => base.window_ctrl.actual_size(),
        "app.update.check" | "tray.update.check" => {
            if let Some(deps) = base.deps.get() {
                deps.updates.command("check");
            }
        }
        "app.update.download" | "tray.update.download" => {
            if let Some(deps) = base.deps.get() {
                deps.updates.command("download");
            }
        }
        "app.update.install" | "tray.update.install" => {
            if let Some(deps) = base.deps.get() {
                deps.updates.command("install");
            }
        }
        _ => {
            if let Some(rest) = id
                .strip_prefix("app.companion.")
                .or_else(|| id.strip_prefix("tray.companion."))
            {
                if let Some(deps) = base.deps.get() {
                    dispatch_companion_menu(&deps.companion, rest);
                }
            }
        }
    }
}

fn dispatch_companion_menu(companion: &Arc<dyn ports::Companion>, action: &str) {
    let state = companion.menu_state();
    match action {
        "toggle_enabled" => companion.menu_command("toggleEnabled", Value::Null),
        "summon_chat" => companion.menu_command("summonChat", Value::Null),
        "open_planning" => companion.menu_command("openPlanning", Value::Null),
        "toggle_session" => companion.menu_command("toggleSession", Value::Null),
        "reset_position" => companion.menu_command("resetPosition", Value::Null),
        "toggle_snoozed" => companion.menu_command("toggleSnoozed", Value::Null),
        "still_on_battery" => {
            let cur = state
                .get("preferences")
                .and_then(|p| p.get("stillOnBattery"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            companion.menu_command("setPreferences", json!({ "stillOnBattery": !cur }));
        }
        "hide_on_fullscreen" => {
            let cur = state
                .get("preferences")
                .and_then(|p| p.get("hideOnFullScreen"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            companion.menu_command("setPreferences", json!({ "hideOnFullScreen": !cur }));
        }
        _ if action.starts_with("size.") => {
            let key = &action["size.".len()..];
            let val = if key == "auto" {
                json!("auto")
            } else if let Ok(n) = key.parse::<i64>() {
                json!(n)
            } else {
                return;
            };
            companion.menu_command("setPreferences", json!({ "actorSize": val }));
        }
        _ if action.starts_with("motion.") => {
            let mode = &action["motion.".len()..];
            companion.menu_command("setPreferences", json!({ "motionMode": mode }));
        }
        _ if action.starts_with("display.") => {
            if let Ok(id) = action["display.".len()..].parse::<i64>() {
                companion.menu_command("selectDisplay", json!(id));
            }
        }
        _ => {}
    }
}
