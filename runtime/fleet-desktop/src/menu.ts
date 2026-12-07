import type { Menu, MenuItemConstructorOptions } from "electron";

import {
  DEFAULT_COMPANION_QUEUE_SHORTCUT_ACCELERATOR,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
} from "../bridge/companion.js";
import type { NativeUpdateActions } from "./update-controller.js";

export interface NativeCompanionMenuActions {
  readonly isEnabled: () => boolean;
  readonly isOverlayVisible: () => boolean;
  readonly isSnoozed?: () => boolean;
  readonly toggleEnabled: () => void;
  readonly toggleSession: () => void;
  readonly toggleSnoozed?: () => void;
  readonly gatherToEdge?: () => void;
  readonly resetPositions?: () => void;
  readonly summonChat?: () => void;
  readonly openAttentionQueue?: () => void;
  readonly getPreferences?: () => CompanionBehaviorPreferences;
  readonly setPreferences?: (patch: CompanionBehaviorPreferencesPatch) => void;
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
  readonly desktopCompanion: string;
  readonly returnToConsole: string;
  readonly enterCompanion: string;
  readonly snoozeCompanion: string;
  readonly gatherCompanionToEdge: string;
  readonly resetCompanionPositions: string;
  readonly summonCompanionChat: string;
  readonly openAttentionQueue: string;
  readonly companionMotion: string;
  readonly companionMotionCalm: string;
  readonly companionMotionLively: string;
  readonly companionMotionStill: string;
  readonly companionRange: string;
  readonly companionRangeEdgeBand: string;
  readonly companionRangeFree: string;
  readonly companionRangePinned: string;
  readonly companionInteractions: string;
  readonly companionCursorYield: string;
  readonly companionBottomSafeMargin: string;
  readonly companionRemoteIndicator: string;
  readonly companionHideOnFullScreen: string;
  readonly companionStillOnBattery: string;
  readonly companionTaskforceNotify: string;
  readonly companionCommandReactions: string;
  readonly companionDisplay: string;
  readonly diagnostics: string;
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
  readonly closeWindow: string;
  readonly reloadConsole: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly actualSize: string;
  readonly downloadingUpdate: string;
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
      desktopCompanion: "데스크톱 컴패니언",
      returnToConsole: "Fleet Console로 돌아가기",
      enterCompanion: "데스크톱 컴패니언으로 전환",
      snoozeCompanion: "잠시 숨기기 (방해 금지)",
      gatherCompanionToEdge: "가장자리로 모으기",
      resetCompanionPositions: "배치 초기화",
      summonCompanionChat: "확인 대기 사령관 채팅 열기/닫기",
      openAttentionQueue: "통합 결재함 열기",
      companionMotion: "움직임",
      companionMotionCalm: "차분하게",
      companionMotionLively: "활발하게",
      companionMotionStill: "가만히",
      companionRange: "이동 범위",
      companionRangeEdgeBand: "가장자리 산책",
      companionRangeFree: "화면 자유 배회",
      companionRangePinned: "현재 자리 고정",
      companionInteractions: "사령관끼리 상호작용",
      companionCursorYield: "커서 근접 시 비켜주기",
      companionBottomSafeMargin: "하단 입력줄 안전 여백",
      companionRemoteIndicator: "원격 서버 미세 표식",
      companionHideOnFullScreen: "전체화면 앱 위에서 자동 숨기기",
      companionStillOnBattery: "배터리 사용 시 가만히 전환",
      companionTaskforceNotify: "단체방 오버레이 알림",
      companionCommandReactions: "지휘 이벤트 반응",
      companionDisplay: "컴패니언 디스플레이",
      diagnostics: "진단 로그",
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
      closeWindow: "창 닫기",
      reloadConsole: "콘솔 새로고침",
      zoomIn: "확대",
      zoomOut: "축소",
      actualSize: "실제 크기",
      downloadingUpdate: "업데이트 다운로드 중…",
      restartToUpdate: (version) => `${version} 업데이트 재시작`,
      downloadUpdate: (version) => `${version} 업데이트 다운로드…`,
      checkForUpdates: "업데이트 확인",
    };
  }
  return {
    show: "Show",
    showFleetConsole: "Show Fleet Console",
    desktopCompanion: "Desktop Companion",
    returnToConsole: "Return to Fleet Console",
    enterCompanion: "Enter Desktop Companion",
    snoozeCompanion: "Snooze Overlay (Do Not Disturb)",
    gatherCompanionToEdge: "Gather to Edge",
    resetCompanionPositions: "Reset Positions",
    summonCompanionChat: "Toggle Attention Commodore Chat",
    openAttentionQueue: "Open Attention Queue",
    companionMotion: "Motion",
    companionMotionCalm: "Calm",
    companionMotionLively: "Lively",
    companionMotionStill: "Still",
    companionRange: "Roam Range",
    companionRangeEdgeBand: "Edge Stroll",
    companionRangeFree: "Free Roam",
    companionRangePinned: "Pinned in Place",
    companionInteractions: "Commodore Interactions",
    companionCursorYield: "Yield Near Cursor",
    companionBottomSafeMargin: "Bottom Input Safe Margin",
    companionRemoteIndicator: "Remote Server Indicator",
    companionHideOnFullScreen: "Auto-Hide Over Full-Screen Apps",
    companionStillOnBattery: "Switch to Still on Battery",
    companionTaskforceNotify: "Taskforce Overlay Notifications",
    companionCommandReactions: "Command Event Reactions",
    companionDisplay: "Companion Display",
    diagnostics: "Diagnostics",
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
    closeWindow: "Close Window",
    reloadConsole: "Reload Console",
    zoomIn: "Zoom In",
    zoomOut: "Zoom Out",
    actualSize: "Actual Size",
    downloadingUpdate: "Downloading Update…",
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
  const enabled = companion.isEnabled();
  const overlayVisible = companion.isOverlayVisible();
  const items: MenuItemConstructorOptions[] = [
    {
      label: labels.desktopCompanion,
      type: "checkbox",
      checked: enabled,
      click: companion.toggleEnabled,
    },
  ];
  if (enabled) {
    const snoozed = companion.isSnoozed?.() === true;
    items.push({
      label: (overlayVisible || snoozed) ? labels.returnToConsole : labels.enterCompanion,
      click: companion.toggleSession,
    });
    if ((overlayVisible || snoozed) && companion.toggleSnoozed) {
      items.push({
        label: labels.snoozeCompanion,
        type: "checkbox",
        checked: snoozed,
        click: companion.toggleSnoozed,
      });
    }
    if (overlayVisible && companion.gatherToEdge) {
      items.push({
        label: labels.gatherCompanionToEdge,
        click: companion.gatherToEdge,
      });
    }
    if (companion.resetPositions) {
      items.push({
        label: labels.resetCompanionPositions,
        click: companion.resetPositions,
      });
    }
    if (companion.summonChat) {
      const accelerator = companion.getShortcutAccelerator?.();
      items.push({
        label: labels.summonCompanionChat,
        ...(accelerator ? { accelerator } : {}),
        click: companion.summonChat,
      });
    }
    if (companion.openAttentionQueue) {
      items.push({
        label: labels.openAttentionQueue,
        accelerator: DEFAULT_COMPANION_QUEUE_SHORTCUT_ACCELERATOR,
        click: companion.openAttentionQueue,
      });
    }
    if (companion.getPreferences && companion.setPreferences) {
      const prefs = companion.getPreferences();
      items.push({
        label: labels.companionMotion,
        submenu: [
          {
            label: labels.companionMotionCalm,
            type: "radio",
            checked: prefs.motionMode === "calm",
            click: () => companion.setPreferences?.({ motionMode: "calm" }),
          },
          {
            label: labels.companionMotionLively,
            type: "radio",
            checked: prefs.motionMode === "lively",
            click: () => companion.setPreferences?.({ motionMode: "lively" }),
          },
          {
            label: labels.companionMotionStill,
            type: "radio",
            checked: prefs.motionMode === "still",
            click: () => companion.setPreferences?.({ motionMode: "still" }),
          },
        ],
      });
      items.push({
        label: labels.companionRange,
        submenu: [
          {
            label: labels.companionRangeEdgeBand,
            type: "radio",
            checked: prefs.roamRange === "edge-band",
            click: () => companion.setPreferences?.({ roamRange: "edge-band" }),
          },
          {
            label: labels.companionRangeFree,
            type: "radio",
            checked: prefs.roamRange === "free",
            click: () => companion.setPreferences?.({ roamRange: "free" }),
          },
          {
            label: labels.companionRangePinned,
            type: "radio",
            checked: prefs.roamRange === "pinned",
            click: () => companion.setPreferences?.({ roamRange: "pinned" }),
          },
        ],
      });
      items.push({
        label: labels.companionInteractions,
        type: "checkbox",
        checked: prefs.interactionsEnabled,
        click: () => companion.setPreferences?.({ interactionsEnabled: !prefs.interactionsEnabled }),
      });
      items.push({
        label: labels.companionCursorYield,
        type: "checkbox",
        checked: prefs.cursorYieldEnabled,
        click: () => companion.setPreferences?.({ cursorYieldEnabled: !prefs.cursorYieldEnabled }),
      });
      items.push({
        label: labels.companionBottomSafeMargin,
        type: "checkbox",
        checked: prefs.bottomSafeMarginEnabled,
        click: () => companion.setPreferences?.({ bottomSafeMarginEnabled: !prefs.bottomSafeMarginEnabled }),
      });
      items.push({
        label: labels.companionRemoteIndicator,
        type: "checkbox",
        checked: prefs.remoteIndicatorEnabled,
        click: () => companion.setPreferences?.({ remoteIndicatorEnabled: !prefs.remoteIndicatorEnabled }),
      });
      items.push({
        label: labels.companionHideOnFullScreen,
        type: "checkbox",
        checked: prefs.hideOnFullScreen,
        click: () => companion.setPreferences?.({ hideOnFullScreen: !prefs.hideOnFullScreen }),
      });
      items.push({
        label: labels.companionStillOnBattery,
        type: "checkbox",
        checked: prefs.stillOnBattery,
        click: () => companion.setPreferences?.({ stillOnBattery: !prefs.stillOnBattery }),
      });
      items.push({
        label: labels.companionTaskforceNotify,
        type: "checkbox",
        checked: prefs.taskforceNotifyEnabled,
        click: () => companion.setPreferences?.({ taskforceNotifyEnabled: !prefs.taskforceNotifyEnabled }),
      });
      items.push({
        label: labels.companionCommandReactions,
        type: "checkbox",
        checked: prefs.commandReactionsEnabled,
        click: () => companion.setPreferences?.({ commandReactionsEnabled: !prefs.commandReactionsEnabled }),
      });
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
        { label: labels.closeWindow, role: "close" },
      ],
    },
  ];
  MenuCtor.setApplicationMenu(MenuCtor.buildFromTemplate(template));
}

/**
 * 네이티브 메뉴는 창 안의 알림과 같은 상태를 말한다. 받아 둔 것이 없으면 내려받기를, 받아 두었으면
 * 재시작을 내준다 — 둘을 한 항목으로 합치면 누르는 사람이 무엇이 일어날지 모른 채 누른다.
 * 확인·내려받기는 창을 가리는 대화를 띄우지 않는다. 결과는 언제나 콘솔 화면이 말한다.
 */
export function buildUpdateMenuItems(actions: ApplicationMenuActions): MenuItemConstructorOptions[] {
  if (!actions.updates.enabled()) return [];
  const labels = resolveNativeMenuLabels(actions.getLocale?.() ?? actions.companion?.getLocale?.());
  const version = actions.updates.version();
  const stage = actions.updates.stage();
  if (stage === "downloading") return [{ label: labels.downloadingUpdate, enabled: false }];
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
