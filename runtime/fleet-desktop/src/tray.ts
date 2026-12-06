import type { Menu, Tray } from "electron";

import {
  buildCompanionMenuItems,
  buildUpdateMenuItems,
  resolveNativeMenuLabels,
  type NativeCompanionMenuActions,
} from "./menu.js";
import type { DesktopResourcePaths } from "./resource-paths.js";
import type { NativeUpdateActions } from "./update-controller.js";

export interface TrayActions {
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

export interface TrayConstructor {
  new (image: string): Tray;
}

export function createDesktopTray(
  platform: NodeJS.Platform,
  TrayCtor: TrayConstructor,
  resources: DesktopResourcePaths,
  actions: TrayActions,
  MenuCtor?: typeof Menu,
): Tray {
  const tray = new TrayCtor(platform === "darwin" ? resources.trayIconPath : resources.iconPath);
  tray.on("click", actions.show);
  if (platform === "darwin" && MenuCtor) {
    // macOS에서는 setContextMenu가 좌클릭을 가로채므로 우클릭 시에만 즉석 컨텍스트 메뉴를 띄운다.
    tray.on("right-click", () => {
      tray.popUpContextMenu(buildTrayMenu(MenuCtor, actions));
    });
  }
  return tray;
}

export function shouldConfigureTray(platform: NodeJS.Platform): boolean {
  return platform !== "darwin";
}

function buildTrayMenu(MenuCtor: typeof Menu, actions: TrayActions): Menu {
  const locale = actions.getLocale?.() ?? actions.companion?.getLocale?.();
  const labels = resolveNativeMenuLabels(locale);
  const companionItems = buildCompanionMenuItems(actions.companion, locale);
  return MenuCtor.buildFromTemplate([
    { label: labels.showFleetConsole, click: actions.show },
    ...(companionItems.length > 0 ? [{ type: "separator" as const }, ...companionItems] : []),
    { type: "separator" },
    consoleAction(labels.zoomIn, "Ctrl+=", actions.zoomIn, actions),
    consoleAction(labels.zoomOut, "Ctrl+-", actions.zoomOut, actions),
    consoleAction(labels.actualSize, "Ctrl+0", actions.actualSize, actions),
    consoleAction(labels.reloadConsole, "Ctrl+R", actions.reloadConsole, actions),
    { type: "separator" },
    ...buildUpdateMenuItems(actions),
    { type: "separator" },
    { label: labels.diagnostics, click: actions.diagnostics },
    { type: "separator" },
    { label: labels.quit, click: actions.quit },
  ]);
}

export function configureTray(tray: Tray, MenuCtor: typeof Menu, actions: TrayActions): void {
  tray.setContextMenu(buildTrayMenu(MenuCtor, actions));
}

function consoleAction(label: string, accelerator: string, action: () => void, actions: TrayActions): { label: string; accelerator: string; enabled: boolean; click: () => void } {
  return {
    label,
    accelerator,
    enabled: actions.consoleReady(),
    click: () => { if (actions.consoleReady()) action(); },
  };
}
