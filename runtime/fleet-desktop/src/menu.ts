import type { Menu, MenuItemConstructorOptions } from "electron";
import { DEFAULT_CONSOLE_MOTION_LEVEL, type ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";

import {
  COMPANION_MAX_ACTOR_SIZE,
  COMPANION_MIN_ACTOR_SIZE,
  type CompanionActorSize,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionMotionMode,
} from "../bridge/companion.js";
import type { NativeUpdateActions } from "./update-controller.js";

export interface NativeCompanionMenuActions {
  readonly isSnoozed?: () => boolean;
  readonly toggleSnoozed?: () => void;
  readonly resetPosition?: () => void;
  readonly summonChat?: () => void;
  readonly openPlanning?: () => void;
  readonly getPreferences?: () => CompanionBehaviorPreferences;
  readonly setPreferences?: (patch: CompanionBehaviorPreferencesPatch) => void;
  readonly getMotion?: () => ConsoleMotionLevel;
  readonly setMotion?: (motion: ConsoleMotionLevel) => void;
  readonly getShortcutAccelerator?: () => string | null;
  readonly listDisplays?: () => readonly { readonly id: number; readonly label: string; readonly active: boolean }[];
  readonly selectDisplay?: (displayId: number) => void;
  readonly getLocale?: () => string;
}

export interface ApplicationMenuActions {
  readonly show: () => void;
  readonly quit: () => void;
  readonly diagnostics: () => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly actualSize: () => void;
  readonly reloadConsole: () => void;
  readonly consoleReady: () => boolean;
  readonly updates: NativeUpdateActions;
  readonly companion?: NativeCompanionMenuActions;
  readonly getLocale?: () => string;
}

export interface NativeMenuLabels {
  readonly show: string;
  readonly showFleetConsole: string;
  readonly takeAdmiralOut: string;
  readonly putAdmiralBack: string;
  readonly resetCompanionPosition: string;
  readonly summonCompanionChat: string;
  readonly companionPlan: string;
  readonly companionSize: string;
  readonly companionSizeAuto: string;
  readonly companionSizeSmall: string;
  readonly companionSizeMedium: string;
  readonly companionSizeLarge: string;
  readonly companionRoam: string;
  readonly companionMotion: string;
  readonly companionMotionCalm: string;
  readonly companionMotionLively: string;
  readonly companionMotionStill: string;
  readonly companionMotionLight: string;
  readonly companionMotionDefault: string;
  readonly companionMotionSmooth: string;
  readonly companionHideOnFullScreen: string;
  readonly companionStillOnBattery: string;
  readonly companionDisplay: string;
  readonly diagnostics: string;
  readonly hideApp: string;
  readonly hideOthers: string;
  readonly unhide: string;
  readonly quit: string;
  readonly quitApp: string;
  readonly edit: string;
  readonly undo: string;
  readonly redo: string;
  readonly cut: string;
  readonly copy: string;
  readonly paste: string;
  readonly selectAll: string;
  readonly view: string;
  readonly window: string;
  readonly minimize: string;
  readonly closeWindow: string;
  readonly reloadConsole: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly actualSize: string;
  readonly downloadingUpdate: string;
  readonly checkingForUpdates: string;
  readonly restartToUpdate: (version: string) => string;
  readonly downloadUpdate: (version: string) => string;
  readonly checkForUpdates: string;
}

export function isKoreanMenuLocale(locale?: string | null): boolean {
  return typeof locale === "string" && locale.trim().toLowerCase().startsWith("ko");
}

export function resolveNativeMenuLabels(locale?: string | null): NativeMenuLabels {
  if (isKoreanMenuLocale(locale)) {
    return {
      show: "열기",
      showFleetConsole: "Fleet Console 열기",
      takeAdmiralOut: "제독 바탕화면에 꺼내기",
      putAdmiralBack: "제독 바탕화면에서 넣기",
      resetCompanionPosition: "위치 초기화",
      summonCompanionChat: "제독 채팅 열기/닫기",
      companionPlan: "작전 입안",
      companionSize: "크기",
      companionSizeAuto: "자동",
      companionSizeSmall: "작게",
      companionSizeMedium: "보통",
      companionSizeLarge: "크게",
      companionRoam: "돌아다니기",
      companionMotion: "움직임",
      companionMotionCalm: "차분하게",
      companionMotionLively: "활발하게",
      companionMotionStill: "가만히",
      companionMotionLight: "절약",
      companionMotionDefault: "기본",
      companionMotionSmooth: "부드럽게",
      companionHideOnFullScreen: "전체 화면에서 숨기기",
      companionStillOnBattery: "배터리 사용 시 멈춤",
      companionDisplay: "모니터 전환",
      diagnostics: "진단 로그",
      hideApp: "Fleet Console 가리기",
      hideOthers: "기타 가리기",
      unhide: "모두 보기",
      quit: "종료",
      quitApp: "Fleet Console 종료",
      edit: "편집",
      undo: "실행 취소",
      redo: "다시 실행",
      cut: "오려두기",
      copy: "복사하기",
      paste: "붙여넣기",
      selectAll: "전체 선택",
      view: "보기",
      window: "창",
      minimize: "최소화",
      closeWindow: "창 닫기",
      reloadConsole: "콘솔 새로고침",
      zoomIn: "확대",
      zoomOut: "축소",
      actualSize: "실제 크기",
      downloadingUpdate: "업데이트 다운로드 중…",
      checkingForUpdates: "업데이트 확인 중…",
      restartToUpdate: (version) => `${version} 업데이트 재시작`,
      downloadUpdate: (version) => `${version} 업데이트 다운로드…`,
      checkForUpdates: "업데이트 확인",
    };
  }
  return {
    show: "Show",
    showFleetConsole: "Show Fleet Console",
    takeAdmiralOut: "Bring Admiral to desktop",
    putAdmiralBack: "Return Admiral to console",
    resetCompanionPosition: "Reset Position",
    summonCompanionChat: "Toggle Admiral Chat",
    companionPlan: "Plan an Operation",
    companionSize: "Size",
    companionSizeAuto: "Auto",
    companionSizeSmall: "Small",
    companionSizeMedium: "Medium",
    companionSizeLarge: "Large",
    companionRoam: "Roaming",
    companionMotion: "Motion",
    companionMotionCalm: "Calm",
    companionMotionLively: "Lively",
    companionMotionStill: "Still",
    companionMotionLight: "Light",
    companionMotionDefault: "Default",
    companionMotionSmooth: "Smooth",
    companionHideOnFullScreen: "Hide in Full Screen",
    companionStillOnBattery: "Stop on Battery",
    companionDisplay: "Switch Display",
    diagnostics: "Diagnostics",
    hideApp: "Hide Fleet Console",
    hideOthers: "Hide Others",
    unhide: "Show All",
    quit: "Quit",
    quitApp: "Quit Fleet Console",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    view: "View",
    window: "Window",
    minimize: "Minimize",
    closeWindow: "Close Window",
    reloadConsole: "Reload Console",
    zoomIn: "Zoom In",
    zoomOut: "Zoom Out",
    actualSize: "Actual Size",
    downloadingUpdate: "Downloading Update…",
    checkingForUpdates: "Checking for Updates…",
    restartToUpdate: (version) => `Restart to Update to ${version}`,
    downloadUpdate: (version) => `Download Update ${version}…`,
    checkForUpdates: "Check for Updates",
  };
}

export function buildCompanionMenuItems(
  companion?: NativeCompanionMenuActions,
  locale?: string | null,
): MenuItemConstructorOptions[] {
  if (!companion) return [];
  const labels = resolveNativeMenuLabels(locale ?? companion.getLocale?.());
  const items: MenuItemConstructorOptions[] = [];
  const separator = { type: "separator" as const };
  const snoozed = companion.isSnoozed?.() === true;
  if (companion.summonChat) {
    const accelerator = companion.getShortcutAccelerator?.();
    items.push({
      label: labels.summonCompanionChat,
      ...(accelerator ? { accelerator } : {}),
      click: companion.summonChat,
    });
  }
  if (companion.openPlanning) items.push({ label: labels.companionPlan, click: companion.openPlanning });
  const { setPreferences } = companion;
  const prefs = setPreferences && companion.getPreferences?.();
  if (setPreferences && prefs) {
    const sizes: readonly (readonly [CompanionActorSize, string])[] = [
      ["auto", labels.companionSizeAuto],
      [COMPANION_MIN_ACTOR_SIZE, labels.companionSizeSmall],
      [45, labels.companionSizeMedium],
      [COMPANION_MAX_ACTOR_SIZE, labels.companionSizeLarge],
    ];
    const roams: readonly (readonly [CompanionMotionMode, string])[] = [
      ["still", labels.companionMotionStill],
      ["calm", labels.companionMotionCalm],
      ["lively", labels.companionMotionLively],
    ];
    const motionLevels: readonly (readonly [ConsoleMotionLevel, string])[] = [
      ["light", labels.companionMotionLight],
      ["default", labels.companionMotionDefault],
      ["smooth", labels.companionMotionSmooth],
    ];
    const currentMotion = companion.getMotion?.() ?? DEFAULT_CONSOLE_MOTION_LEVEL;
    const custom = !sizes.some(([size]) => size === prefs.actorSize);
    items.push(
      separator,
      {
        // 바탕화면 메뉴의 슬라이더로 고른 크기는 네 칸 중 어느 것도 아니므로 값을 적어 준다.
        label: custom ? `${labels.companionSize} (${prefs.actorSize})` : labels.companionSize,
        submenu: sizes.map(([size, label]) => ({
          label,
          type: custom ? "normal" as const : "radio" as const,
          ...(custom ? {} : { checked: prefs.actorSize === size }),
          click: () => setPreferences({ actorSize: size }),
        })),
      },
      {
        label: labels.companionRoam,
        submenu: roams.map(([motionMode, label]) => ({
          label,
          type: "radio" as const,
          checked: prefs.motionMode === motionMode,
          click: () => setPreferences({ motionMode }),
        })),
      },
      ...(companion.setMotion
        ? [{
            label: labels.companionMotion,
            submenu: motionLevels.map(([level, label]) => ({
              label,
              type: "radio" as const,
              checked: currentMotion === level,
              click: () => companion.setMotion?.(level),
            })),
          }]
        : []),
      separator,
      {
        label: labels.companionStillOnBattery,
        type: "checkbox",
        checked: prefs.stillOnBattery,
        click: () => setPreferences({ stillOnBattery: !prefs.stillOnBattery }),
      },
      {
        label: labels.companionHideOnFullScreen,
        type: "checkbox",
        checked: prefs.hideOnFullScreen,
        click: () => setPreferences({ hideOnFullScreen: !prefs.hideOnFullScreen }),
      },
    );
  }
  const displays = companion.listDisplays?.() ?? [];
  if (displays.length > 1 && companion.selectDisplay) {
    items.push({
      label: labels.companionDisplay,
      submenu: displays.map((display) => ({
        label: display.label,
        type: "radio" as const,
        checked: display.active,
        click: () => companion.selectDisplay?.(display.id),
      })),
    });
  }
  if (companion.resetPosition) items.push({ label: labels.resetCompanionPosition, click: companion.resetPosition });
  if (companion.toggleSnoozed) {
    items.push(separator, {
      label: snoozed ? labels.takeAdmiralOut : labels.putAdmiralBack,
      click: companion.toggleSnoozed,
    });
  }
  return items;
}

interface MenuBarHost {
  setMenu?(menu: Menu): void;
  setMenuBarVisibility?(visible: boolean): void;
}

export function installApplicationMenu(MenuCtor: typeof Menu, actions: ApplicationMenuActions, platform: NodeJS.Platform, window?: MenuBarHost): void {
  const locale = actions.getLocale?.() ?? actions.companion?.getLocale?.();
  const labels = resolveNativeMenuLabels(locale);
  if (platform !== "darwin") {
    const menu = MenuCtor.buildFromTemplate([{
      label: "Fleet Console",
      submenu: [
        ...nonDarwinConsoleActions(actions, labels),
        { type: "separator" },
        { label: labels.closeWindow, role: "close" },
      ],
    }]);
    MenuCtor.setApplicationMenu(menu);
    window?.setMenu?.(menu);
    window?.setMenuBarVisibility?.(false);
    return;
  }
  const companionItems = buildCompanionMenuItems(actions.companion, locale);
  const template: MenuItemConstructorOptions[] = [
    {
      role: "appMenu",
      submenu: [
        { label: labels.show, click: actions.show },
        ...(companionItems.length > 0 ? [{ type: "separator" as const }, ...companionItems] : []),
        { type: "separator" },
        ...buildUpdateMenuItems(actions),
        { type: "separator" },
        { label: labels.diagnostics, click: actions.diagnostics },
        { type: "separator" },
        { label: labels.hideApp, role: "hide" },
        { label: labels.hideOthers, role: "hideOthers" },
        { label: labels.unhide, role: "unhide" },
        { type: "separator" },
        { label: labels.quitApp, role: "quit", click: actions.quit },
      ],
    },
    {
      label: labels.edit,
      submenu: [
        { label: labels.undo, role: "undo" },
        { label: labels.redo, role: "redo" },
        { type: "separator" },
        { label: labels.cut, role: "cut" },
        { label: labels.copy, role: "copy" },
        { label: labels.paste, role: "paste" },
        { label: labels.selectAll, role: "selectAll" },
      ],
    },
    { label: labels.view, submenu: darwinConsoleActions(actions, labels) },
    {
      label: labels.window,
      role: "windowMenu",
      submenu: [
        { label: labels.minimize, role: "minimize" },
        { label: labels.closeWindow, role: "close" },
      ],
    },
  ];
  MenuCtor.setApplicationMenu(MenuCtor.buildFromTemplate(template));
}

/**
 * 네이티브 메뉴는 창 안의 알림과 같은 상태를 말한다. 받아 둔 것이 없으면 내려받기를, 받아 두었으면
 * 재시작을 내준다 — 둘을 한 항목으로 합치면 누르는 사람이 무엇이 일어날지 모른 채 누른다.
 * 트레이·메뉴에서 직접 확인을 누르면 콘솔이 닫혀 있어도 결과를 알 수 있도록 `update-controller`가 응답한다.
 */
export function buildUpdateMenuItems(actions: ApplicationMenuActions): MenuItemConstructorOptions[] {
  if (!actions.updates.enabled()) return [];
  const labels = resolveNativeMenuLabels(actions.getLocale?.() ?? actions.companion?.getLocale?.());
  const version = actions.updates.version();
  const stage = actions.updates.stage();
  if (stage === "downloading") return [{ label: labels.downloadingUpdate, enabled: false }];
  if (actions.updates.checking?.()) return [{ label: labels.checkingForUpdates, enabled: false }];
  if (stage === "ready" && version) return [{ label: labels.restartToUpdate(version), click: actions.updates.restart }];
  if (stage === "available" && version) return [{ label: labels.downloadUpdate(version), click: actions.updates.download }];
  return [{ label: labels.checkForUpdates, click: actions.updates.check }];
}

function darwinConsoleActions(actions: ApplicationMenuActions, labels: NativeMenuLabels): MenuItemConstructorOptions[] {
  return [
    consoleAction(labels.reloadConsole, "Command+R", actions.reloadConsole, actions),
    { type: "separator" },
    consoleAction(labels.zoomIn, "Command+Plus", actions.zoomIn, actions),
    consoleAction(labels.zoomIn, "Command+=", actions.zoomIn, actions, true),
    consoleAction(labels.zoomIn, "Command+numadd", actions.zoomIn, actions, true),
    consoleAction(labels.zoomOut, "Command+-", actions.zoomOut, actions),
    consoleAction(labels.zoomOut, "Command+numsub", actions.zoomOut, actions, true),
    consoleAction(labels.actualSize, "Command+0", actions.actualSize, actions),
    consoleAction(labels.actualSize, "Command+num0", actions.actualSize, actions, true),
  ];
}

function nonDarwinConsoleActions(actions: ApplicationMenuActions, labels: NativeMenuLabels): MenuItemConstructorOptions[] {
  return [
    consoleAction(labels.reloadConsole, "Ctrl+R", actions.reloadConsole, actions),
    consoleAction(labels.reloadConsole, "F5", actions.reloadConsole, actions),
    { type: "separator" },
    consoleAction(labels.zoomIn, "Ctrl+=", actions.zoomIn, actions),
    consoleAction(labels.zoomIn, "Ctrl+Shift+=", actions.zoomIn, actions),
    consoleAction(labels.zoomIn, "Ctrl+numadd", actions.zoomIn, actions),
    consoleAction(labels.zoomOut, "Ctrl+-", actions.zoomOut, actions),
    consoleAction(labels.zoomOut, "Ctrl+numsub", actions.zoomOut, actions),
    consoleAction(labels.actualSize, "Ctrl+0", actions.actualSize, actions),
    consoleAction(labels.actualSize, "Ctrl+num0", actions.actualSize, actions),
  ];
}

function consoleAction(label: string, accelerator: string, action: () => void, actions: ApplicationMenuActions, hidden = false): MenuItemConstructorOptions {
  const enabled = actions.consoleReady();
  return {
    label,
    accelerator,
    enabled,
    ...(hidden ? { visible: false } : {}),
    click: () => { if (actions.consoleReady()) action(); },
  };
}
