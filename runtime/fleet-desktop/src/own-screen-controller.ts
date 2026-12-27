import { ADMIRAL_TALK_AWAY } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { MACOS_TRAFFIC_LIGHTS } from "@fleet-console/protocol/desktop/chrome";

import {
  CHROME_BRIDGE_ACTIONS,
  POPUP_LAYER_SLOT_IDS,
  bridgeRejectionError,
  isSrgbHexColor,
  sanitizeCompanionConnectionLabel,
  type BridgeAppUpdateState,
  type BridgeAppearanceInput,
  type BridgeConnectionRecord,
  type BridgeInsets,
  type BridgeManagedPrepareCaptureInput,
  type BridgeManagedPrepareCaptureResult,
  type BridgeTitleBarCutouts,
  type BridgeWindowState,
  type ChromeBridgeActionName,
  type ChromeSnapshot,
  type ChromeSurfaceRef,
  type CompanionChatBootstrapData,
  type CompanionConnectionDescriptor,
  type CompanionOverlayBootstrapData,
  type CompanionStateSnapshot,
  type DesktopBootstrapData,
  type DesktopBridgeCallerContext,
  type DesktopBridgeHandlers,
  type DetachedWindowBootstrapData,
} from "../bridge/index.js";
import type { ChromeBridgeWireHandlerMap } from "./browser-chrome-bridge/types.js";
import type { CompanionController } from "./companion-controller.js";
import type { RemoteStreamPublisher } from "./remote-stream-publisher.js";
import type { ConnectionJoinExecutor } from "./connection-join.js";
import fs from "node:fs";
import path from "node:path";
import { isChatDocument } from "@fleet-console/protocol/features/workspace/shared/chat-file";
import { HOME_CONNECTION_ID, type ConnectionProjection, type ConnectionRegistry } from "./connection-registry.js";
import type { ConnectionRelay } from "./connection-relay.js";
import type { ConnectionSocketRelay } from "./connection-socket-relay.js";
import type { DesktopState } from "./desktop-state.js";
import type { DeviceStorage } from "./device-storage.js";
import type { ManagedLifecycleBridge } from "./managed-lifecycle-bridge.js";
import { pickDetachedThemeStorageEntries, type PageSlotController } from "./page-slot-controller.js";
import { bindChromeBridgeHandlersToDispatcher, type ScreenBridge } from "./screen-bridge.js";
import type { ShellUpdateSnapshot } from "./shell-update.js";
import { CANVAS_FAR_BACKGROUND_COLOR, CONVERSATION_TOP_ROW, INITIAL_WINDOWS_TITLE_BAR_OVERLAY } from "./window-policy.js";

export function toCompanionConnections(
  registry: ConnectionRegistry,
  cachedDetails?: ManagedLifecycleBridge["cachedDetails"],
): readonly CompanionConnectionDescriptor[] {
  const result: CompanionConnectionDescriptor[] = [];
  for (const entry of registry.listProjections()) {
    if (entry.closed) continue;
    const reg = registry.get(entry.id);
    if (!reg || !reg.approved || reg.origin === null) continue;
    const details = cachedDetails?.(entry.id);
    if (details?.lifecycle === "stopped") continue;
    const kind =
      entry.kind === "home"
        ? "home"
        : details?.path === "ssh" || entry.accessPath === "ssh"
          ? "remote"
        : (details?.path === "wsl" || (reg.managedKey !== null && reg.managedKey !== HOME_CONNECTION_ID))
          ? "wsl"
          : "remote";
    result.push({
      id: entry.id,
      kind,
      label: sanitizeCompanionConnectionLabel(entry.label, kind === "home" ? "Home" : entry.id),
    });
  }
  return result;
}

export function toBridgeAppUpdateState(snapshot: ShellUpdateSnapshot): BridgeAppUpdateState {
  if (snapshot.stage === "available" && snapshot.version) {
    return { phase: "available", version: snapshot.version };
  }
  if (snapshot.stage === "downloading" && snapshot.version) {
    return { phase: "downloading", version: snapshot.version, progress: snapshot.percent };
  }
  if (snapshot.stage === "ready" && snapshot.version) {
    return { phase: "ready", version: snapshot.version };
  }
  if (snapshot.stage === "error") {
    return { phase: "failed", reason: snapshot.failure ?? "update_failed" };
  }
  return { phase: "idle" };
}

export function toBridgeConnectionRecords(
  projections: readonly ConnectionProjection[],
  cachedDetails?: ManagedLifecycleBridge["cachedDetails"],
): readonly BridgeConnectionRecord[] {
  return projections.map((entry) => {
    const details = cachedDetails?.(entry.id);
    return {
      id: entry.id,
      machineId: entry.machineId,
      accessPath: entry.accessPath,
      kind: entry.kind,
      label: entry.label,
      status: entry.closed || details?.lifecycle === "stopped" ? "closed" : "connecting",
      contract: null,
      access: null,
      closed: entry.closed,
      requiresJoin: entry.requiresJoin,
    };
  });
}

/** Windows WCO 캡션 버튼 3개(46×3) 폭(DIP). */
const WINDOWS_CAPTION_BUTTONS_WIDTH_DIP = 138;
const DEFAULT_SIGNAL_READY_TIMEOUT_MS = 3_000;

export function computeTitleBarCutouts(params: {
  readonly platform: NodeJS.Platform;
  readonly fullscreen: boolean;
  readonly zoomFactor: number;
  readonly bandHeight: number;
}): BridgeTitleBarCutouts {
  const factor = params.zoomFactor > 0 ? params.zoomFactor : 1;
  if (params.fullscreen) {
    return { bandHeight: params.bandHeight, leading: null, trailing: null };
  }
  if (params.platform === "darwin") {
    const leadingDip = MACOS_TRAFFIC_LIGHTS.left + MACOS_TRAFFIC_LIGHTS.span + MACOS_TRAFFIC_LIGHTS.right;
    return {
      bandHeight: params.bandHeight,
      leading: { width: Math.ceil(leadingDip / factor), height: params.bandHeight },
      trailing: null,
    };
  }
  if (params.platform === "win32") {
    return {
      bandHeight: params.bandHeight,
      leading: null,
      trailing: { width: Math.ceil(WINDOWS_CAPTION_BUTTONS_WIDTH_DIP / factor), height: params.bandHeight },
    };
  }
  return { bandHeight: params.bandHeight, leading: null, trailing: null };
}

export interface OwnScreenWindowLike {
  readonly base: {
    isDestroyed(): boolean;
    isFullScreen(): boolean;
    isMaximized(): boolean;
    isFocused(): boolean;
    minimize(): void;
    maximize(): void;
    unmaximize(): void;
    close(): void;
    setBackgroundColor(color: string): void;
    on(event: string, listener: () => void): unknown;
    removeListener(event: string, listener: () => void): unknown;
  };
  readonly consoleView: {
    setBackgroundColor(color: string): void;
  };
  readonly consoleContents: {
    isDestroyed(): boolean;
    getZoomFactor(): number;
  };
}

export interface HomeServerConnectionSeam {
  readonly origin: string;
}

export interface OwnScreenConnectionsPorts {
  readonly registry: ConnectionRegistry;
  readonly relay: Pick<ConnectionRelay, "cancelRelay">;
  readonly joinExecutor: ConnectionJoinExecutor;
  readonly socketRelay: ConnectionSocketRelay;
  readonly managedLifecycle: Pick<
    ManagedLifecycleBridge,
    | "run"
    | "cachedDetails"
    | "getDetails"
    | "checkTools"
    | "requestPermission"
    | "wslList"
    | "wslInspect"
    | "wslAdd"
    | "sshList"
    | "sshConnect"
    | "sshTrust"
    | "sshDismiss"
    | "setAutostart"
    | "uninstall"
    | "takeOver"
    | "maintenance"
    | "remove"
    | "openLogsFolder"
  >;
}

export interface OwnScreenUpdatesPort {
  readonly state: () => BridgeAppUpdateState;
  readonly check: () => Promise<void> | void;
  readonly download: () => Promise<void> | void;
  readonly install: () => Promise<void> | void;
}

export type OwnScreenPagesPorts = Pick<
  PageSlotController<any>,
  | "setBounds"
  | "selectSpace"
  | "openWindow"
  | "closeWindow"
  | "setForwardedShortcuts"
  | "attachmentResult"
  | "setPopupSlots"
  | "setPopupState"
  | "completeToastMouse"
  | "getDetachedWindow"
  | "getDetachedWindowBoundsInfo"
  | "getBootstrapPages"
>;

export interface OwnScreenChromePorts {
  readonly byActionName: ChromeBridgeWireHandlerMap;
  getLatestSnapshot?(surface: ChromeSurfaceRef): ChromeSnapshot | null;
}

export interface OwnScreenCapturePort {
  readonly prepare: (input: BridgeManagedPrepareCaptureInput) => Promise<BridgeManagedPrepareCaptureResult>;
  readonly clear: () => { readonly ok: true };
}

export type OwnScreenCompanionPort = Pick<
  CompanionController,
  | "isEnabled"
  | "getState"
  | "getShortcut"
  | "getOverlayBootstrapData"
  | "getChatTarget"
  | "toggleWorkArea"
  | "getChatBootstrapData"
  | "enter"
  | "setEnabled"
  | "setShortcut"
  | "summonChat"
  | "openChat"
  | "openFlow"
  | "closeFlow"
  | "reportFlowOpen"
  | "setWorldVisible"
  | "setSnoozed"
  | "resetPosition"
  | "setPreferences"
  | "selectDisplay"
  | "dragToDisplay"
  | "stood"
  | "displayDrawn"
  | "reportAnchor"
  | "setPointerPassthrough"
  | "talk"
  | "setQuickSize"
  | "setDeck"
  | "pickImages"
  | "pointerPressed"
  | "wordsShown"
  | "resizeChat"
  | "moveChat"
  | "enlargeChat"
  | "chatHop"
  | "chatReady"
  | "savePosition"
  | "openMainWindow"
  | "setTheme"
  | "setLocale"
>;

export type OwnScreenStreamSenderPort = Pick<
  RemoteStreamPublisher,
  | "reportCapabilities"
  | "syncComputerTargets"
  | "sendPacket"
  | "reportTargetEvent"
  | "ackFrame"
>;

export interface OwnScreenControllerDeps {
  readonly platform: NodeJS.Platform;
  readonly appVersion: string;
  readonly initialLocale: string;
  readonly startupId?: () => string | null;
  readonly chooseStartupConsole?: () => Promise<string | null>;
  readonly initialBandHeight?: number;
  readonly deviceStorage: DeviceStorage;
  readonly desktopState: Pick<DesktopState, "locale">;
  readonly openLocalPath?: (path: string) => Promise<string>;
  readonly openExternal: (url: string) => Promise<void>;
  readonly getWindow: () => OwnScreenWindowLike | null;
  readonly connections?: OwnScreenConnectionsPorts;
  readonly updates?: OwnScreenUpdatesPort;
  readonly pages?: OwnScreenPagesPorts;
  readonly capture?: OwnScreenCapturePort;
  readonly streamSender?: OwnScreenStreamSenderPort;
  readonly companion?: OwnScreenCompanionPort;
  /** 필수 크롬 다리 처리기 묶음(`createOwnScreenChromeController` / `createChromeBridgeHandlers`). */
  readonly chrome: OwnScreenChromePorts;
  readonly onBandChanged?: (bandHeight: number) => void;
  readonly onSignalReady?: () => void;
  readonly onAppearanceChanged?: (appearance: BridgeAppearanceInput, backdropTransparent: boolean) => void;
  readonly onLocaleChanged?: (locale: string) => void;
  /** 집 Console이 기동·채택될 때 관리 셸 증명을 게시한다(`PUT /api/v1/desktop/shell`). */
  readonly publishShellHome?: (origin: string) => void | Promise<unknown>;
  readonly onHomeServerRegistered?: (home: HomeServerConnectionSeam) => void;
  readonly updatesEnabled?: boolean;
  readonly log?: (message: string) => void;
}

export interface OwnScreenController {
  readonly handlers: DesktopBridgeHandlers;
  getBootstrapData(): DesktopBootstrapData;
  getDetachedBootstrapData(caller: DesktopBridgeCallerContext): DetachedWindowBootstrapData;
  getCompanionOverlayBootstrapData(): CompanionOverlayBootstrapData;
  getCompanionChatBootstrapData(): CompanionChatBootstrapData;
  /** 집 Console 기동·채택 결과를 "집 서버 연결 등록" 이음매로 넘긴다. 출처는 메인에만 남긴다. */
  registerHomeServerConnection(home: HomeServerConnectionSeam): void;
  homeServerConnection(): HomeServerConnectionSeam | null;
  resetSignalReady(): void;
  waitForSignalReady(timeoutMs?: number): Promise<boolean>;
  bindWindow(window: OwnScreenWindowLike, bridge: ScreenBridge): () => void;
  notifyCutoutsChanged(): void;
  currentBandHeight(): number;
  dispose(): void;
}

export function createOwnScreenController(deps: OwnScreenControllerDeps): OwnScreenController {
  const platform: "darwin" | "win32" | "unknown" =
    deps.platform === "darwin" || deps.platform === "win32" ? deps.platform : "unknown";

  let locale = deps.desktopState.locale.load() ?? deps.initialLocale;
  let bandHeight = deps.initialBandHeight ?? CONVERSATION_TOP_ROW;
  let backdropTransparent = false;
  let appearance: BridgeAppearanceInput = {
    scheme: "dark",
    background: CANVAS_FAR_BACKGROUND_COLOR,
    foreground: INITIAL_WINDOWS_TITLE_BAR_OVERLAY.symbolColor,
  };
  let homeConnection: HomeServerConnectionSeam | null = null;
  let activeBridge: ScreenBridge | null = null;

  let readySignaled = false;
  let resolveReady: (() => void) | null = null;
  let readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  const resetSignalReady = (): void => {
    readySignaled = false;
    readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
  };

  const readWindowState = (): BridgeWindowState => {
    const win = deps.getWindow();
    if (!win || win.base.isDestroyed()) {
      return { fullscreen: false, maximized: false, focused: false };
    }
    return {
      fullscreen: win.base.isFullScreen(),
      maximized: win.base.isMaximized(),
      focused: win.base.isFocused(),
    };
  };

  const readCutouts = (): BridgeTitleBarCutouts => {
    const win = deps.getWindow();
    const fullscreen = win && !win.base.isDestroyed() ? win.base.isFullScreen() : false;
    const zoomFactor = win && !win.consoleContents.isDestroyed() ? win.consoleContents.getZoomFactor() : 1;
    return computeTitleBarCutouts({
      platform: deps.platform,
      fullscreen,
      zoomFactor,
      bandHeight,
    });
  };

  const readInsets = (): BridgeInsets => ({ top: 0, right: 0, bottom: 0, left: 0 });

  let lastWindowStateJson = "";
  let lastCutoutsJson = "";

  const emitWindowStateIfChanged = (): void => {
    if (!activeBridge) return;
    const next = readWindowState();
    const serialized = JSON.stringify(next);
    if (serialized === lastWindowStateJson) return;
    lastWindowStateJson = serialized;
    activeBridge.emit("shell.windowStateChanged", next);
  };

  const emitCutoutsIfChanged = (): void => {
    if (!activeBridge) return;
    const next = readCutouts();
    const serialized = JSON.stringify(next);
    if (serialized === lastCutoutsJson) return;
    lastCutoutsJson = serialized;
    activeBridge.emit("shell.titleBarCutoutsChanged", next);
  };

  const applyNativeAppearance = (): void => {
    const win = deps.getWindow();
    if (win && !win.base.isDestroyed()) {
      const bgHex = normalizeHexBackground(appearance.background);
      if (bgHex) {
        win.base.setBackgroundColor(bgHex);
        win.consoleView.setBackgroundColor(bgHex);
      }
    }
    deps.onAppearanceChanged?.(appearance, backdropTransparent);
  };

  const boundChromeHandlers = bindChromeBridgeHandlersToDispatcher(deps.chrome.byActionName);
  const chromeWireHandlers = {} as {
    [K in ChromeBridgeActionName]: DesktopBridgeHandlers[K];
  };
  for (const spec of Object.values(CHROME_BRIDGE_ACTIONS)) {
    const actionName = spec.name;
    const bound = boundChromeHandlers[actionName];
    if (typeof bound !== "function") {
      throw new Error(`screen_bridge_missing_handler:${actionName}`);
    }
    (chromeWireHandlers as Record<string, unknown>)[actionName] = (
      args: unknown,
      caller: DesktopBridgeCallerContext,
    ) => bound(args, caller as Parameters<typeof bound>[1]);
  }

  const handlers: DesktopBridgeHandlers = {
    ...chromeWireHandlers,
    "shell.signalReady": () => {
      if (!readySignaled) {
        readySignaled = true;
        resolveReady?.();
        resolveReady = null;
      }
      deps.onSignalReady?.();
      return { ok: true as const };
    },

    "shell.setLocale": ({ locale: nextLocale }) => {
      locale = nextLocale;
      deps.desktopState.locale.save(nextLocale);
      deps.onLocaleChanged?.(nextLocale);
      deps.companion?.setLocale(nextLocale);
      activeBridge?.emitTopic("detached.localeChanged", { locale: nextLocale });
      return { ok: true as const };
    },

    "shell.setAppearance": (nextAppearance) => {
      if (!isValidHexAppearance(nextAppearance)) {
        deps.log?.("own-screen setAppearance rejected non-sRGB-hex color; keeping last valid appearance");
        return { ok: true as const };
      }
      appearance = nextAppearance;
      applyNativeAppearance();
      deps.companion?.setTheme(appearance.scheme);
      activeBridge?.emitTopic("detached.themeChanged", { theme: appearance.scheme });
      return { ok: true as const };
    },

    "shell.storageSet": ({ entries }) => deps.deviceStorage.applyEntries(entries),

    "shell.openLocalPath": async ({ path: file }) => {
      const rejected = { ok: false, reason: "unsupported" } as const;
      if (!deps.openLocalPath || !path.isAbsolute(file) || !isChatDocument(file)) return rejected;
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o111))) return rejected;
        const real = fs.realpathSync.native(file);
        if (file !== real || !isChatDocument(real)) return rejected;
        return await deps.openLocalPath(real) ? { ok: false, reason: "failed" } : { ok: true };
      } catch { return rejected; }
    },
    "shell.openExternal": async ({ url }) => {
      try {
        await deps.openExternal(url);
        return { ok: true as const };
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : "open_external_failed";
        deps.log?.(`own-screen openExternal failed: ${reason}`);
        return { ok: false as const, reason };
      }
    },

    "shell.windowMinimize": (_args, caller) => {
      if (caller.role === "detached") {
        const detachedWin = deps.pages?.getDetachedWindow(caller.windowId) ?? null;
        if (detachedWin && !detachedWin.isDestroyed()) detachedWin.minimize();
        return { ok: true as const };
      }
      const win = deps.getWindow();
      if (win && !win.base.isDestroyed()) win.base.minimize();
      return { ok: true as const };
    },

    "shell.windowToggleMaximize": (_args, caller) => {
      if (caller.role === "detached") {
        const detachedWin = deps.pages?.getDetachedWindow(caller.windowId) ?? null;
        if (detachedWin && !detachedWin.isDestroyed()) {
          if (detachedWin.isMaximized()) detachedWin.unmaximize();
          else detachedWin.maximize();
        }
        return { ok: true as const };
      }
      const win = deps.getWindow();
      if (win && !win.base.isDestroyed()) {
        if (win.base.isMaximized()) win.base.unmaximize();
        else win.base.maximize();
      }
      return { ok: true as const };
    },

    "shell.windowClose": (_args, caller) => {
      if (caller.role === "detached") {
        const detachedWin = deps.pages?.getDetachedWindow(caller.windowId) ?? null;
        if (detachedWin && !detachedWin.isDestroyed()) detachedWin.close();
        return { ok: true as const };
      }
      const win = deps.getWindow();
      if (win && !win.base.isDestroyed()) win.base.close();
      return { ok: true as const };
    },

    "shell.titleBarSetBand": ({ height }) => {
      bandHeight = height;
      deps.onBandChanged?.(bandHeight);
      emitCutoutsIfChanged();
      return { ok: true as const };
    },

    "shell.titleBarSetBackdropTransparent": ({ transparent }) => {
      backdropTransparent = transparent;
      applyNativeAppearance();
      return { ok: true as const };
    },

    "shell.managedRun": async ({ target, action }) => {
      if (!deps.connections) {
        return { ok: false, reason: "not_managed" };
      }
      return deps.connections.managedLifecycle.run(target, action);
    },

    "shell.managedRequestPermission": ({ target, kind }) => {
      if (!deps.connections) {
        return { ok: false };
      }
      return deps.connections.managedLifecycle.requestPermission(target, kind);
    },

    "shell.managedPrepareCapture": async ({ target, windowId }) => {
      if (!deps.capture) {
        return { ok: false, reason: "unavailable" };
      }
      return deps.capture.prepare({ target, windowId });
    },

    "shell.managedClearCapture": () => {
      deps.capture?.clear();
      return { ok: true as const };
    },

    "shell.chooseStartupConsole": async () => ({ target: await deps.chooseStartupConsole?.() ?? null }),

    "shell.managedWslList": async () => {
      if (!deps.connections) {
        return { ok: false, error: "failed" };
      }
      return deps.connections.managedLifecycle.wslList();
    },

    "shell.managedWslInspect": async ({ distro }) => {
      if (!deps.connections) {
        return { ok: false, error: "failed" };
      }
      return deps.connections.managedLifecycle.wslInspect(distro);
    },

    "shell.managedWslAdd": async ({ distro }) => {
      if (!deps.connections) {
        return { ok: false, error: "failed" };
      }
      return deps.connections.managedLifecycle.wslAdd(distro);
    },

    "shell.managedGetDetails": async ({ target }) => {
      if (!deps.connections) {
        return { details: null };
      }
      return { details: await deps.connections.managedLifecycle.getDetails(target) };
    },

    "shell.managedCheckTools": async ({ target }) => {
      if (!deps.connections) {
        return { ok: false };
      }
      return deps.connections.managedLifecycle.checkTools(target);
    },

    "shell.managedTakeOver": async ({ target }) => {
      if (!deps.connections) {
        return { ok: false, reason: "not_managed" };
      }
      return deps.connections.managedLifecycle.takeOver(target);
    },

    "shell.managedMaintenance": async ({ target, kind }) => {
      if (!deps.connections) {
        return { ok: false, reason: "not_managed" };
      }
      return deps.connections.managedLifecycle.maintenance(target, kind);
    },

    "shell.managedRemove": async ({ target }) => {
      if (!deps.connections) {
        return { ok: false, reason: "not_managed" };
      }
      return deps.connections.managedLifecycle.remove(target);
    },

    "shell.managedSshList": () => deps.connections?.managedLifecycle.sshList() ?? { candidates: [], jobs: [] },

    "shell.managedSshConnect": ({ address }) => ({ job: deps.connections?.managedLifecycle.sshConnect(address) ?? null }),

    "shell.managedSshTrust": async ({ address, fingerprint }) =>
      deps.connections?.managedLifecycle.sshTrust(address, fingerprint) ?? { ok: false, reason: "not_managed" },

    "shell.managedSshDismiss": ({ address }) => {
      deps.connections?.managedLifecycle.sshDismiss(address);
      return { ok: true as const };
    },

    "shell.managedSetAutostart": async ({ target, on }) =>
      deps.connections?.managedLifecycle.setAutostart(target, on) ?? { ok: false, reason: "not_managed" },

    "shell.managedUninstall": async ({ target }) =>
      deps.connections?.managedLifecycle.uninstall(target) ?? { ok: false, reason: "not_managed" },

    "shell.managedOpenLogsFolder": async ({ target }) => {
      if (deps.connections) {
        return deps.connections.managedLifecycle.openLogsFolder(target);
      }
      return { ok: true as const };
    },

    "updates.check": async () => {
      await deps.updates?.check();
      return { ok: true as const };
    },

    "updates.download": async () => {
      await deps.updates?.download();
      return { ok: true as const };
    },

    "updates.install": async () => {
      await deps.updates?.install();
      return { ok: true as const };
    },

    "connections.add": async ({ accessLink }) => {
      if (!deps.connections) {
        return { ok: false, reason: "unreachable" };
      }
      return deps.connections.joinExecutor.add(accessLink);
    },

    "connections.forget": async ({ id }) => {
      if (!deps.connections) {
        throw new Error("bridge_rejected:invalid_args");
      }
      return deps.connections.joinExecutor.forget(id);
    },

    "connections.rename": async ({ id, label }) => {
      if (!deps.connections) {
        throw new Error("bridge_rejected:invalid_args");
      }
      return deps.connections.joinExecutor.rename(id, label);
    },

    "connections.join": async ({ id, cause }) => {
      if (!deps.connections) {
        return { kind: "unreachable", retryAfterMs: null };
      }
      return deps.connections.joinExecutor.join(id, cause);
    },

    "connections.setClosed": ({ id, closed }) => {
      if (!deps.connections) {
        throw new Error("bridge_rejected:invalid_args");
      }
      return deps.connections.joinExecutor.setClosed(id, closed);
    },

    "connections.cancelRelay": ({ relayId }) => {
      deps.connections?.relay.cancelRelay(relayId);
      return { ok: true as const };
    },

    "connections.socketOpen": async ({ id, kind, fields }, caller) => {
      const names = Object.keys(fields);
      // 컴패니언의 채팅 창은 지휘관 대화 하나를 받기만 한다. `socketSendPresence`는 `events`에만 쓰인다.
      const listens = kind === "events" ? names.length === 0
        : caller.role === "companion-chat" && kind === "chat" && names.length === 1 && Boolean(fields.objectiveId);
      if (caller.role !== "main" && !listens) {
        return { ok: false, kind: "refused", code: "forbidden" };
      }
      if (!deps.connections) {
        return { ok: false, kind: "unreachable", code: "unavailable" };
      }
      return deps.connections.socketRelay.socketOpen({ id, kind, fields }, caller.sender);
    },

    "connections.socketSend": ({ socketId, data }, caller) => {
      if (!deps.connections) {
        return { ok: false };
      }
      return deps.connections.socketRelay.socketSend(socketId, data, caller.sender);
    },

    "connections.socketSendPresence": ({ socketId, data }, caller) => {
      if (!deps.connections || caller.role !== "companion-chat") return { ok: false };
      return deps.connections.socketRelay.socketSend(socketId, data, caller.sender, "events");
    },

    "connections.socketAck": ({ socketId, bytes }, caller) => {
      deps.connections?.socketRelay.socketAck(socketId, bytes, caller.sender);
      return { ok: true as const };
    },

    "connections.socketClose": ({ socketId, code, reason }, caller) => {
      deps.connections?.socketRelay.socketClose(socketId, code, reason, caller.sender);
      return { ok: true as const };
    },

    "pages.setBounds": (args, caller) => {
      if (deps.pages) return deps.pages.setBounds(args, caller);
      if (caller.role === "detached") {
        if (
          !caller.surface
          || caller.surface.connectionId !== args.connectionId
          || caller.surface.surfaceId !== args.surfaceId
        ) {
          throw bridgeRejectionError("unauthorized_frame");
        }
      }
      return { ok: true as const };
    },

    "pages.selectSpace": (args, caller) => {
      if (deps.pages) return deps.pages.selectSpace(args, caller);
      if (caller.role !== "main") throw bridgeRejectionError("unauthorized_frame");
      return { ok: true as const };
    },

    "pages.openWindow": (args, caller) => {
      if (deps.pages) return deps.pages.openWindow(args, caller);
      if (caller.role !== "main") throw bridgeRejectionError("unauthorized_frame");
      return { ok: true as const };
    },

    "pages.closeWindow": (args, caller) => {
      if (deps.pages) return deps.pages.closeWindow(args, caller);
      if (caller.role !== "main") throw bridgeRejectionError("unauthorized_frame");
      return { ok: true as const };
    },

    "pages.setForwardedShortcuts": (args, caller) => {
      if (deps.pages) return deps.pages.setForwardedShortcuts(args, caller);
      if (caller.role !== "main") throw bridgeRejectionError("unauthorized_frame");
      return { ok: true as const };
    },

    "pages.attachmentResult": (args, caller) => {
      if (deps.pages) return deps.pages.attachmentResult(args, caller);
      if (caller.role !== "main") throw bridgeRejectionError("unauthorized_frame");
      return { ok: true as const };
    },

    "popups.setState": (args, caller) => {
      if (deps.pages) return deps.pages.setPopupState(args, caller);
      return { ok: true as const };
    },

    "popups.setSlots": (args, caller) => {
      if (deps.pages) return deps.pages.setPopupSlots(args, caller);
      return { ok: true as const };
    },

    "popups.completeToastMouse": (args, caller) => {
      if (deps.pages) return deps.pages.completeToastMouse(args, caller);
      return { ok: true as const };
    },

    "companion.getState": (): CompanionStateSnapshot => {
      if (deps.companion) return deps.companion.getState();
      return {
        enabled: false,
        overlayVisible: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        serverConnectionId: deps.connections?.registry.homeId() ?? null,
        chatOpen: false,
        chatConnectionId: null,
        chatPlanning: false,
        chatInFront: false,
      };
    },

    "companion.enter": () => deps.companion?.enter() ?? { ok: true },
    "companion.setEnabled": ({ enabled }): CompanionStateSnapshot => {
      if (deps.companion) return deps.companion.setEnabled(enabled);
      return {
        enabled: false,
        overlayVisible: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        serverConnectionId: deps.connections?.registry.homeId() ?? null,
        chatOpen: false,
        chatConnectionId: null,
        chatPlanning: false,
        chatInFront: false,
      };
    },

    "companion.setPointerPassthrough": ({ passthrough, shape }) => {
      if (deps.companion) return deps.companion.setPointerPassthrough(passthrough, shape);
      return { ok: true as const };
    },

    "companion.talk": (args) => {
      if (deps.companion) return deps.companion.talk(args);
      return { ok: true as const };
    },

    "companion.setQuickSize": (size) => {
      if (deps.companion) return deps.companion.setQuickSize(size);
      return { ok: true as const };
    },

    "companion.setDeck": (input) => deps.companion?.setDeck(input) ?? { ok: true as const },

    "companion.wordsShown": () => deps.companion?.wordsShown() ?? { ok: true as const },

    "companion.pointerPressed": () => deps.companion?.pointerPressed() ?? { pressed: false },

    "companion.pickImages": () => deps.companion?.pickImages() ?? { files: [] },

    "companion.resizeChat": (input) => {
      if (deps.companion) return deps.companion.resizeChat(input);
      return { ok: true as const };
    },

    "companion.moveChat": (input) => deps.companion?.moveChat(input) ?? { ok: true as const },

    "companion.enlargeChat": (input) => deps.companion?.enlargeChat(input) ?? { ok: true as const },
    "companion.chatHop": (input) => deps.companion?.chatHop(input) ?? { ok: true as const },

    "companion.chatReady": () => {
      if (deps.companion) return deps.companion.chatReady();
      return { ok: true as const };
    },

    "companion.openMainWindow": (args, caller) => {
      if (args.askId && caller.role !== "main" && caller.role !== "companion-chat") throw bridgeRejectionError("unauthorized_frame");
      if (deps.companion) return deps.companion.openMainWindow(args);
      return { ok: true as const };
    },

    "companion.openExternal": async ({ url }) => {
      try {
        await deps.openExternal(url);
        return { ok: true as const };
      } catch (error: unknown) {
        const reason = error instanceof Error ? error.message : "open_external_failed";
        deps.log?.(`companion openExternal failed: ${reason}`);
        return { ok: false as const, reason };
      }
    },

    "companion.savePosition": (args) => {
      if (deps.companion) return deps.companion.savePosition(args);
      return { ok: true as const };
    },

    "companion.setShortcut": (args): CompanionStateSnapshot => {
      if (deps.companion) return deps.companion.setShortcut(args);
      return {
        enabled: false,
        overlayVisible: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        serverConnectionId: deps.connections?.registry.homeId() ?? null,
        chatOpen: false,
        chatConnectionId: null,
        chatPlanning: false,
        chatInFront: false,
      };
    },

    "companion.summonChat": () => {
      if (deps.companion) return deps.companion.summonChat();
      return { ok: true as const };
    },

    "companion.openChat": (args) => {
      if (deps.companion) return deps.companion.openChat(args);
      return { ok: false as const };
    },

    "companion.openFlow": (args) => {
      if (deps.companion) return deps.companion.openFlow(args);
      return { ok: false as const };
    },

    "companion.closeFlow": () => {
      if (deps.companion) return deps.companion.closeFlow();
      return { ok: true as const };
    },

    "companion.setWorldVisible": ({ visible, active }) => {
      if (deps.companion) return deps.companion.setWorldVisible(visible, active);
      return { ok: true as const };
    },

    "companion.reportFlowOpen": ({ open }) => {
      if (deps.companion) return deps.companion.reportFlowOpen(open);
      return { ok: true as const };
    },

    "companion.setSnoozed": ({ snoozed }): CompanionStateSnapshot => {
      if (deps.companion) return deps.companion.setSnoozed(snoozed);
      return {
        enabled: false,
        overlayVisible: false,
        snoozed: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        serverConnectionId: deps.connections?.registry.homeId() ?? null,
        chatOpen: false,
        chatConnectionId: null,
        chatPlanning: false,
        chatInFront: false,
      };
    },

    "companion.resetPosition": () => {
      if (deps.companion) return deps.companion.resetPosition();
      return { ok: true as const };
    },

    "companion.setPreferences": (patch): CompanionStateSnapshot => {
      if (deps.companion) return deps.companion.setPreferences(patch);
      return {
        enabled: false,
        overlayVisible: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        serverConnectionId: deps.connections?.registry.homeId() ?? null,
        chatOpen: false,
        chatConnectionId: null,
        chatPlanning: false,
        chatInFront: false,
      };
    },

    "companion.selectDisplay": ({ displayId }) => {
      if (deps.companion) return deps.companion.selectDisplay(displayId);
      return { ok: true as const };
    },

    "companion.dragToDisplay": ({ displayId }) => deps.companion?.dragToDisplay(displayId) ?? { ok: true as const },

    "companion.stood": ({ nonce }) => deps.companion?.stood(nonce) ?? { ok: true as const },

    "companion.displayDrawn": () => deps.companion?.displayDrawn() ?? { ok: true as const },

    "companion.reportAnchor": ({ anchor }) => deps.companion?.reportAnchor(anchor) ?? { ok: true as const },

    "streamSender.reportCapabilities": ({ capabilities }) => {
      if (deps.streamSender) return deps.streamSender.reportCapabilities(capabilities);
      return { ok: true as const };
    },

    "streamSender.syncComputerTargets": (input) => {
      if (deps.streamSender) return deps.streamSender.syncComputerTargets(input);
      return { ok: true as const };
    },

    "streamSender.sendPacket": (input) => {
      if (deps.streamSender) return deps.streamSender.sendPacket(input);
      return { ok: false };
    },

    "streamSender.reportTargetEvent": (input) => {
      if (deps.streamSender) return deps.streamSender.reportTargetEvent(input);
      return { ok: true as const };
    },

    "streamSender.ackFrame": (input) => {
      if (deps.streamSender) return deps.streamSender.ackFrame(input);
      return { ok: true as const };
    },
  };

  return {
    handlers,

    getBootstrapData(): DesktopBootstrapData {
      const storage = deps.deviceStorage.snapshot();
      const registry = deps.connections?.registry ?? null;
      const startupId = deps.startupId?.();
      return {
        schemaVersion: 1,
        platform,
        appVersion: deps.appVersion,
        locale,
        storage,
        // 오직 불투명 id·종류·이름·closed·requiresJoin만 내린다. 출처·호스트·포트·지문·쿠키·토큰은 절대 싣지 않는다.
        connections: registry
          ? {
            all: toBridgeConnectionRecords(registry.listProjections(), deps.connections?.managedLifecycle.cachedDetails),
            homeId: registry.homeId(),
            preferredId: registry.preferredId(),
            ...(startupId && registry.get(startupId) ? { startupId } : {}),
          }
          : {
            all: [],
            homeId: null,
            preferredId: null,
          },
        window: {
          state: readWindowState(),
          insets: readInsets(),
          titleBar: {
            supported: platform === "darwin" || platform === "win32",
            supportsBackdropTransparent: platform === "win32",
            cutouts: readCutouts(),
          },
        },
        managed: {
          targets: registry ? registry.managedTargetIds() : [],
          states: registry?.managedTargetIds().flatMap(target => {
            const details = deps.connections?.managedLifecycle.cachedDetails(target);
            return details
              ? [{ target, lifecycle: details.lifecycle, phase: details.phase, actions: details.actions,
                  management: details.management, version: details.version, unverified: details.unverified, failure: details.failure }]
              : [];
          }) ?? [],
          canAddManaged: platform === "win32",
          canAddServers: true,
          canRequestPermission: platform === "darwin",
          canCaptureWindow: platform === "darwin" || platform === "win32",
        },
        pages: deps.pages
          ? deps.pages.getBootstrapPages()
          : {
            viewport: null,
            presentations: [],
          },
        fonts: {
          scale: 1,
        },
        updates: {
          enabled: deps.updatesEnabled === true,
          state: deps.updates?.state() ?? { phase: "idle" },
        },
        companionChat: deps.companion?.getChatTarget() ?? {
          talk: ADMIRAL_TALK_AWAY,
          connectionId: registry?.homeId() ?? null,
          card: { x: 0, y: 0, width: 0, height: 0 },
        },
        companion: (() => {
          const state = deps.companion?.getState() ?? null;
          return {
            enabled: deps.companion?.isEnabled() ?? false,
            ...(deps.companion && state
              ? {
                  alwaysOn: true,
                  snoozed: state.snoozed === true,
                  flowOpen: state.flowOpen === true,
                  flowConnectionId: state.flowOpen === true ? (state.chatConnectionId ?? null) : null,
                  shortcut: deps.companion.getShortcut(),
                  serverConnectionId: state.serverConnectionId ?? null,
                }
              : {}),
          };
        })(),
        popupLayer: {
          mode: "view-pool",
          slots: [...POPUP_LAYER_SLOT_IDS],
        },
      };
    },

    getDetachedBootstrapData(caller: DesktopBridgeCallerContext): DetachedWindowBootstrapData {
      const storage = deps.deviceStorage.snapshot();
      const detachedInfo = deps.pages?.getDetachedWindowBoundsInfo(caller.windowId) ?? null;
      const cutouts = computeTitleBarCutouts({
        platform: deps.platform,
        fullscreen: detachedInfo?.fullscreen ?? false,
        zoomFactor: detachedInfo?.zoom ?? 1,
        bandHeight,
      });
      const surface = caller.surface ?? { connectionId: "home", surfaceId: "default" };
      const latestSnapshot = deps.chrome?.getLatestSnapshot?.(surface) ?? null;
      return {
        schemaVersion: 1,
        document: "browser-window",
        platform,
        surface,
        locale,
        theme: appearance.scheme,
        storage: {
          entries: pickDetachedThemeStorageEntries(storage.entries),
        },
        titleBar: {
          cutouts,
        },
        fonts: {
          scale: 1,
        },
        ...(latestSnapshot ? { initialSnapshot: { ...latestSnapshot, mode: "window" as const } } : {}),
        popupLayer: {
          mode: "view-pool",
          slots: [...POPUP_LAYER_SLOT_IDS],
        },
      };
    },

    getCompanionOverlayBootstrapData(): CompanionOverlayBootstrapData {
      if (deps.companion) return deps.companion.getOverlayBootstrapData();
      const homeConnectionId = deps.connections?.registry.homeId() ?? null;
      return {
        schemaVersion: 1,
        document: "companion-overlay",
        platform,
        locale,
        theme: appearance.scheme,
        enabled: false,
        overlayVisible: false,
        mainWindowVisible: true,
        homeConnectionId,
        serverConnectionId: homeConnectionId,
        workArea: { x: 0, y: 0, width: 1280, height: 720, scaleFactor: 1 },
        chatOpen: false,
        chatPlanning: false,
        chatInFront: false,
        talk: ADMIRAL_TALK_AWAY,
      };
    },

    getCompanionChatBootstrapData(): CompanionChatBootstrapData {
      if (deps.companion) return deps.companion.getChatBootstrapData();
      return {
        schemaVersion: 1,
        document: "companion-chat",
        platform,
        locale,
        theme: appearance.scheme,
        enabled: false,
        mainWindowVisible: true,
        homeConnectionId: deps.connections?.registry.homeId() ?? null,
        talk: ADMIRAL_TALK_AWAY,
        connectionId: null,
        card: { x: 0, y: 0, width: 0, height: 0 },
      };
    },

    registerHomeServerConnection(home: HomeServerConnectionSeam): void {
      homeConnection = home;
      if (deps.publishShellHome) {
        void Promise.resolve(deps.publishShellHome(home.origin)).catch((error: unknown) => {
          deps.log?.(`own-screen publishShellHome failed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
      deps.onHomeServerRegistered?.(home);
    },

    homeServerConnection(): HomeServerConnectionSeam | null {
      return homeConnection;
    },

    resetSignalReady,

    async waitForSignalReady(timeoutMs: number = DEFAULT_SIGNAL_READY_TIMEOUT_MS): Promise<boolean> {
      if (readySignaled) return true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reached = await Promise.race([
        readyPromise.then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      return reached;
    },

    bindWindow(window: OwnScreenWindowLike, bridge: ScreenBridge): () => void {
      activeBridge = bridge;
      lastWindowStateJson = JSON.stringify(readWindowState());
      lastCutoutsJson = JSON.stringify(readCutouts());

      const onWindowState = (): void => {
        emitWindowStateIfChanged();
      };
      const onFullscreenState = (): void => {
        emitWindowStateIfChanged();
        emitCutoutsIfChanged();
      };

      for (const event of ["focus", "blur", "maximize", "unmaximize"]) {
        window.base.on(event, onWindowState);
      }
      for (const event of ["enter-full-screen", "leave-full-screen"]) {
        window.base.on(event, onFullscreenState);
      }

      return () => {
        if (activeBridge === bridge) activeBridge = null;
        for (const event of ["focus", "blur", "maximize", "unmaximize"]) {
          window.base.removeListener(event, onWindowState);
        }
        for (const event of ["enter-full-screen", "leave-full-screen"]) {
          window.base.removeListener(event, onFullscreenState);
        }
      };
    },

    notifyCutoutsChanged(): void {
      emitCutoutsIfChanged();
    },

    currentBandHeight(): number {
      return bandHeight;
    },

    dispose(): void {
      activeBridge = null;
      deps.deviceStorage.flush();
    },
  };
}

function isValidHexAppearance(input: BridgeAppearanceInput): boolean {
  if (!isSrgbHexColor(input.background) || !isSrgbHexColor(input.foreground)) return false;
  if (input.surfaces !== undefined) {
    const { bg, bgDeep, surface, scrim } = input.surfaces;
    if (!isSrgbHexColor(bg) || !isSrgbHexColor(bgDeep) || !isSrgbHexColor(surface) || !isSrgbHexColor(scrim)) {
      return false;
    }
  }
  return true;
}

function normalizeHexBackground(color: string): string | null {
  return isSrgbHexColor(color) ? color : null;
}

export interface OwnScreenStartNavigationResetTargets {
  readonly clearComputerCapture: () => void;
  readonly markDocumentNotReady: () => void;
  readonly cancelAllRelays: () => void;
  readonly closeSenderSockets: () => void;
}

export function createOwnScreenStartNavigationHandler(
  targets: OwnScreenStartNavigationResetTargets,
): (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => void {
  return (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      targets.clearComputerCapture();
      targets.markDocumentNotReady();
      targets.cancelAllRelays();
      targets.closeSenderSockets();
    }
  };
}
