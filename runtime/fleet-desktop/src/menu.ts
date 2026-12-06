import type { Menu, MenuItemConstructorOptions } from "electron";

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
  readonly companionDisplay: string;
  readonly diagnostics: string;
  readonly quit: string;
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
      companionDisplay: "컴패니언 디스플레이",
      diagnostics: "진단 로그",
      quit: "종료",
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
    companionDisplay: "Companion Display",
    diagnostics: "Diagnostics",
    quit: "Quit",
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
        { role: "quit", click: actions.quit },
      ],
    },
    { role: "editMenu" },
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
