import { machineConnectionId } from "@fleet-console/protocol/remote/machines";
import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  CHROME_BRIDGE_ACTIONS,
  COMPANION_BRIDGE_ACTIONS,
  DESKTOP_BRIDGE_ACTIONS_BY_NAME,
  DESKTOP_BRIDGE_EVENTS,
  type CompanionAnchor,
  type DesktopBootstrapData,
  type CompanionChatTarget,
  type CompanionDeskPerson,
  type CompanionDeskView,
  type CompanionOverlayBootstrapData,
  type CompanionStateSnapshot,
  type CompanionWorkArea,
} from "../bridge/index.js";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import { FLEET_FEED_ROW_ID } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_COMPANION_OVERLAY_URL,
  DESKTOP_SCREEN_ENTRY_URL,
} from "../src/app-scheme.js";
import {
  COMPANION_CHAT_DEFAULT_HEIGHT,
  COMPANION_CHAT_DEFAULT_WIDTH,
  computeCompanionChatBounds,
  type CompanionBounds,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import {
  createCompanionController,
  createElectronCompanionDisplaySource,
  type CompanionScreenLike,
  type CompanionController,
  type CompanionDisplaySource,
  type CompanionOverlayWindowLike,
  type CompanionWebContentsLike,
} from "../src/companion-controller.js";
import type { CompanionPrefs, CompanionStateStore } from "../src/desktop-state.js";
import { installApplicationMenu } from "../src/menu.js";
import {
  createOwnScreenController,
  toCompanionConnections,
  type OwnScreenChromePorts,
} from "../src/own-screen-controller.js";
import { createManagedLifecycleBridge, type ManagedWslTargetSnapshot } from "../src/managed-lifecycle-bridge.js";
import { createDeviceStorage, type DeviceStorageFileSystem } from "../src/device-storage.js";
import {
  createScreenBridge,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type ScreenBridge,
} from "../src/screen-bridge.js";
import { createShellUpdater } from "../src/shell-update.js";
import { createDesktopLifecycle } from "../src/app-lifecycle.js";
import { isMacFullScreenSpace, type MacWindowRow } from "../src/macos-fullscreen.js";
import { applyOwnScreenWindowPolicy } from "../src/window-policy.js";
import { createConnectionRegistry } from "../src/connection-registry.js";
import { configureTray } from "../src/tray.js";
import { isAdmiralOnDeck } from "../bridge/companion.js";
import { createQuickPanelHost } from "../src/companion-window.js";
import type { BaseWindow, WebContents } from "electron";

interface FakeWebContents extends CompanionWebContentsLike {
  readonly sent: Array<{ readonly channel: string; readonly envelope: { readonly topic: string; readonly payload: unknown } }>;
  emit(event: string, ...args: unknown[]): void;
  destroy(): void;
}

function createFakeWebContents(
  url: string,
  onSend?: (channel: string, envelope: { readonly topic: string; readonly payload: unknown }) => void,
): FakeWebContents {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const sent: Array<{ readonly channel: string; readonly envelope: { readonly topic: string; readonly payload: unknown } }> = [];
  let destroyed = false;
  const mainFrame: BridgeSenderFrame = {
    url,
    origin: DESKTOP_APP_ORIGIN,
    send(channel, ...args) {
      const envelope = args[0] as { readonly topic: string; readonly payload: unknown };
      sent.push({ channel, envelope });
      onSend?.(channel, envelope);
    },
  };
  return {
    sent,
    get mainFrame() {
      return destroyed ? null : mainFrame;
    },
    isDestroyed: () => destroyed,
    setBackgroundThrottling: vi.fn(),
    on(event: string, listener: (...args: unknown[]) => void) {
      let bucket = listeners.get(event);
      if (!bucket) {
        bucket = new Set();
        listeners.set(event, bucket);
      }
      bucket.add(listener);
    },
    removeListener(event: string, listener: (...args: unknown[]) => void) {
      listeners.get(event)?.delete(listener);
    },
    emit(event: string, ...args: unknown[]) {
      for (const listener of [...(listeners.get(event) ?? [])]) {
        listener(...args);
      }
    },
    destroy() {
      destroyed = true;
    },
  };
}

function createFakeOverlayWindow(
  initialWorkArea: CompanionWorkArea,
  onSend?: (channel: string, envelope: { readonly topic: string; readonly payload: unknown }) => void,
) {
  const webContents = createFakeWebContents(DESKTOP_COMPANION_OVERLAY_URL, onSend);
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let destroyed = false;
  let visible = false;
  let bounds: CompanionBounds = {
    x: initialWorkArea.x,
    y: initialWorkArea.y,
    width: initialWorkArea.width,
    height: initialWorkArea.height,
  };
  const ignoreCalls: Array<{ readonly ignore: boolean; readonly forward?: boolean }> = [];
  const alwaysOnTopCalls: Array<{ readonly flag: boolean; readonly level?: string; readonly relativeLevel?: number }> = [];
  const workspacesCalls: Array<{ readonly visible: boolean; readonly options?: unknown }> = [];
  const moveTopCalls = vi.fn();
  const loadedUrls: string[] = [];

  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const win: CompanionOverlayWindowLike = {
    webContents,
    isDestroyed: () => destroyed,
    isVisible: () => visible && !destroyed,
    setBounds: (next) => { bounds = { ...next }; },
    setIgnoreMouseEvents: (ignore, options) => {
      ignoreCalls.push({ ignore, ...(options?.forward !== undefined ? { forward: options.forward } : {}) });
    },
    setAlwaysOnTop: (flag, level, relativeLevel) => {
      alwaysOnTopCalls.push({ flag, ...(level ? { level } : {}), ...(relativeLevel !== undefined ? { relativeLevel } : {}) });
    },
    setVisibleOnAllWorkspaces: (flag, options) => {
      workspacesCalls.push({ visible: flag, options });
    },
    showInactive: () => { visible = true; },
    moveTop: moveTopCalls,
    hide: () => { visible = false; },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      visible = false;
      webContents.destroy();
      emit("closed");
    },
    loadURL: async (url) => { loadedUrls.push(url); },
    on(event, listener) {
      let bucket = listeners.get(event);
      if (!bucket) {
        bucket = new Set();
        listeners.set(event, bucket);
      }
      bucket.add(listener);
    },
    once(event, listener) {
      const wrapped = (...args: unknown[]) => {
        listeners.get(event)?.delete(wrapped);
        listener(...args);
      };
      this.on(event, wrapped);
    },
  };

  return {
    win,
    webContents,
    ignoreCalls,
    alwaysOnTopCalls,
    workspacesCalls,
    moveTopCalls,
    loadedUrls,
    getBounds: () => bounds,
    emit,
  };
}

function createFakeHostWindow() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let visible = false;
  let bounds: CompanionBounds = { x: 0, y: 0, width: 1, height: 1 };
  const on = (event: string, listener: (...args: unknown[]) => void): void => {
    listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
  };
  const removeListener = (event: string, listener: (...args: unknown[]) => void): void => {
    listeners.get(event)?.delete(listener);
  };
  const showCalls = vi.fn(() => { visible = true; });
  const hideCalls = vi.fn(() => { visible = false; });
  const focusCalls = vi.fn();
  const blurCalls = vi.fn();
  const ignoreCalls: boolean[] = [];
  const win = {
    isDestroyed: () => false,
    isVisible: () => visible,
    isFocused: () => visible,
    isMaximized: () => false,
    isFullScreen: () => false,
    setOpacity: vi.fn(),
    getBounds: () => ({ ...bounds }),
    getContentBounds: () => ({ ...bounds }),
    getNormalBounds: () => ({ ...bounds }),
    setBounds: (next: CompanionBounds) => { bounds = { ...next }; },
    setIgnoreMouseEvents: (ignore: boolean) => { ignoreCalls.push(ignore); },
    setShape: vi.fn(),
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    show: showCalls,
    showInactive: showCalls,
    focus: focusCalls,
    blur: blurCalls,
    hide: hideCalls,
    on,
    once: on,
    removeListener,
  };
  return {
    win, showCalls, hideCalls, focusCalls, blurCalls, ignoreCalls,
    getBounds: () => bounds,
    emit(event: string, ...args: unknown[]) { for (const listener of [...(listeners.get(event) ?? [])]) listener(...args); },
  };
}

/** One document that stands in the ordinary console window or in the clear quick panel. Bare members read the window it stands in now. */
function createFakeScreen() {
  const webContents = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
  const consoleWindow = createFakeHostWindow();
  const panel = createFakeHostWindow();
  const fullScreenPanel = createFakeHostWindow();
  let host = consoleWindow;
  let quickSlotHost: "panel" | "fullscreen-panel" = "panel";
  const win: CompanionScreenLike = {
    webContents,
    console: consoleWindow.win,
    panel: panel.win,
    fullScreenPanel: fullScreenPanel.win,
    host: (where) => { host = where === "panel" ? panel : where === "fullscreen-panel" ? fullScreenPanel : consoleWindow; },
    hostQuickSlot: (where) => { quickSlotHost = where; },
  };
  return {
    win, webContents, console: consoleWindow, panel, fullScreenPanel,
    get quickSlotHost() { return quickSlotHost; },
    get live() { return host.win; },
    get showCalls() { return host.showCalls; },
    get hideCalls() { return host.hideCalls; },
    get focusCalls() { return host.focusCalls; },
    get blurCalls() { return host.blurCalls; },
    get ignoreCalls() { return host.ignoreCalls; },
    getBounds: () => host.getBounds(),
    emit(event: string, ...args: unknown[]) { host.emit(event, ...args); },
  };
}

/** What a person sees on the screen: the whole console window, or the quick card inside its clear panel. */
function cardOnScreen(chat: ReturnType<typeof createFakeScreen>, controller: Pick<CompanionController, "getChatTarget">): CompanionBounds {
  const { talk, card } = controller.getChatTarget();
  if (talk.form === "chat") return chat.console.getBounds();
  const { x, y } = chat.panel.getBounds();
  return { ...card, x: x + card.x, y: y + card.y };
}

function createFakeIpcMain() {
  let bootstrapListener: ((event: BridgeIpcMainEvent) => void) | null = null;
  let callListener: ((event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>) | null = null;
  const ipcMain: BridgeIpcMainLike = {
    on(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL) bootstrapListener = listener;
    },
    removeListener(channel) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL) bootstrapListener = null;
    },
    handle(channel, listener) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = listener;
    },
    removeHandler(channel) {
      if (channel === BRIDGE_CALL_CHANNEL) callListener = null;
    },
  };
  return {
    ipcMain,
    sendSyncBootstrap(sender: FakeWebContents) {
      const event: BridgeIpcMainEvent = { sender, senderFrame: sender.mainFrame, returnValue: undefined };
      bootstrapListener?.(event);
      return event.returnValue;
    },
    async invokeCall(sender: FakeWebContents, action: string, args: unknown) {
      if (!callListener) throw new Error("no_call_listener");
      return callListener({ sender, senderFrame: sender.mainFrame }, action, args);
    },
  };
}

function createInMemoryCompanionStore(initial: CompanionPrefs = { enabled: false }): CompanionStateStore {
  let current: CompanionPrefs = { ...initial };
  return {
    load: () => ({ ...current }),
    save: (next) => { current = { ...next }; },
  };
}

function createFakeDisplays(initial: CompanionWorkArea) {
  let area = { ...initial };
  const listeners = new Set<() => void>();
  const source: CompanionDisplaySource = {
    getPrimaryWorkArea: () => ({ ...area }),
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return {
    source,
    setWorkArea(next: CompanionWorkArea) {
      area = { ...next };
      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}

describe("companion controller: always-on lifecycle, overlay visibility, click-through, chat focus, and quit/update", () => {
  const workArea: CompanionWorkArea = { x: 0, y: 25, width: 1440, height: 875, scaleFactor: 2 };

  it("persists hidden (snoozed) state across restarts and opens chat/Flow without unhiding the floating Admiral", async () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeScreen>[] = [];
    const displays = createFakeDisplays(workArea);
    const emitted: Array<{ topic: string; payload: unknown }> = [];
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
      emitTopic: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ScreenBridge;
    let saved: CompanionPrefs = { enabled: false };
    const store: CompanionStateStore = {
      load: () => saved,
      save: (next) => { saved = next; },
    };
    const makeController = () => createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      initialMainWindowVisible: true,
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => {
        const fake = createFakeScreen();
        chats.push(fake);
        return fake.win;
      },
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });

    // Legacy enabled: false upgrades cleanly to always-on companion on start().
    const first = makeController();
    expect(first.isEnabled()).toBe(true);
    first.start();
    expect(first.getState()).toMatchObject({ enabled: true, snoozed: false, overlayVisible: true, mainWindowVisible: true });
    expect(overlays).toHaveLength(1);

    // Pre-update snoozed config (without admiralDefaultRestored) brings Admiral back out once and records the marker.
    saved = { enabled: true, snoozed: true };
    const upgraded = makeController();
    upgraded.start();
    expect(upgraded.getState()).toMatchObject({ enabled: true, snoozed: false, overlayVisible: true });
    expect(saved.snoozed).toBeUndefined();
    expect(saved.admiralDefaultRestored).toBe(true);
    upgraded.dispose();

    // Hiding Admiral persists snoozed: true with the marker and survives a restart (including quit/update).
    first.setSnoozed(true);
    expect(saved.snoozed).toBe(true);
    expect(saved.admiralDefaultRestored).toBe(true);
    expect(first.getState()).toMatchObject({ snoozed: true, overlayVisible: false });
    first.prepareForQuit();
    expect(saved.snoozed).toBe(true);
    first.dispose();

    const restarted = makeController();
    restarted.start();
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false });
    expect(overlays).toHaveLength(2);

    // While hidden, openFlow / openChat / summonChat open only the window and keep the floating Admiral hidden.
    expect(restarted.openFlow({ connectionId: "home", direct: true })).toEqual({ ok: true });
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false, chatOpen: false });
    expect(restarted.getChatTarget().desk).toMatchObject({ center: true, ask: { to: "flow" } });
    expect(overlays).toHaveLength(2);
    expect(chats).toHaveLength(1);
    restarted.closeFlow();
    expect(emitted.some((e) => e.topic === "companion.flowClosed")).toBe(true);

    restarted.summonChat();
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false, chatOpen: true });
    restarted.talk({ event: { type: "close" } });

    // Unhiding from the menu restores the floating Admiral and clears persisted snoozed.
    restarted.setSnoozed(false);
    expect(saved.snoozed).toBeUndefined();
    expect(restarted.getState()).toMatchObject({ snoozed: false, overlayVisible: true });
    expect(overlays).toHaveLength(3);
    restarted.dispose();
  });

  it("runs always-on alongside the main window, steps back only while The World is visible, and stays visible over own full-screen Console", () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeScreen>[] = [];
    const displays = createFakeDisplays(workArea);
    const showMainWindow = vi.fn();
    let bridge: ScreenBridge | null = null;
    let ownFullScreen = false;

    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore(),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      initialMainWindowVisible: true,
      displays: displays.source,
      isOwnMainWindowFullScreenOnDisplay: () => ownFullScreen,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => {
        const fake = createFakeScreen();
        chats.push(fake);
        return fake.win;
      },
      showMainWindow,
      getBridge: () => bridge,
    });

    // Always-on: start() creates the overlay while leaving the main window open.
    controller.start();
    expect(controller.getState()).toMatchObject({ enabled: true, overlayVisible: true, mainWindowVisible: true });
    expect(overlays).toHaveLength(1);

    const overlay = overlays[0]!;
    expect(overlay.loadedUrls).toEqual([DESKTOP_COMPANION_OVERLAY_URL]);
    expect(overlay.workspacesCalls).toEqual([{ visible: true, options: { visibleOnFullScreen: true, skipTransformProcessType: true } }]);
    expect(overlay.ignoreCalls).toEqual([{ ignore: true, forward: true }]);

    // Initial bootstrap read BEFORE did-finish-load already reports overlayVisible: true (no race).
    const overlayBootstrap = controller.getOverlayBootstrapData();
    expect(overlayBootstrap.overlayVisible).toBe(true);
    expect(overlayBootstrap.enabled).toBe(true);
    expect(overlayBootstrap.homeConnectionId).toBe("home");
    expect(overlayBootstrap.serverConnectionId).toBe("home");

    // The Admiral of the fleet is the home Console's, whatever machines join it.
    const home = { id: "home", kind: "home", label: "Home" } as const;
    controller.setConnections([home, { id: "wsl-1", kind: "wsl", label: "Ubuntu" }]);
    expect(controller.getState()).toMatchObject({ homeConnectionId: "home", serverConnectionId: "home", enabled: true, overlayVisible: true });
    expect(controller.getChatTarget().connectionId).toBe("home");
    controller.setConnections([home]);

    // Hovering a 3D character turns passthrough off; duplicate calls are deduped; leaving restores forward click-through.
    controller.setPointerPassthrough(false);
    controller.setPointerPassthrough(false);
    controller.setPointerPassthrough(true);
    expect(overlay.ignoreCalls).toEqual([
      { ignore: true, forward: true },
      { ignore: false },
      { ignore: true, forward: true },
    ]);

    // Closing/hiding or showing the main window keeps the single companion overlay alive.
    controller.setMainWindowVisible(false);
    expect(controller.getState().overlayVisible).toBe(true);
    expect(controller.getState().mainWindowVisible).toBe(false);
    controller.openMainWindow({ commodoreId: "f2878677-5f2f-4c08-859f-06731367fe32" });
    expect(showMainWindow).toHaveBeenCalledWith("f2878677-5f2f-4c08-859f-06731367fe32");
    controller.setMainWindowVisible(true);
    expect(controller.getState().overlayVisible).toBe(true);

    // Entering The World keeps the desktop Admiral out, just like Commodores.
    controller.openChat();
    controller.setWorldVisible(true);
    expect(controller.getState().chatOpen).toBe(true);
    expect(chats[0]!.live.isVisible()).toBe(true);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });
    expect(controller.getOverlayBootstrapData().overlayVisible).toBe(true);
    controller.setMainWindowMinimized(true);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });
    controller.setMainWindowMinimized(false);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });
    controller.setWorldVisible(false);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });

    // Own full-screen Console stays exempted even with hideOnFullScreen enabled.
    ownFullScreen = true;
    controller.notifyMainWindowFullScreenChanged();
    expect(overlay.workspacesCalls.at(-1)).toEqual({ visible: true, options: { visibleOnFullScreen: true, skipTransformProcessType: true } });

    // Leaving a full-screen window, for the deck or for good, waits until macOS has left the Space.
    const pending: Array<() => void> = [];
    chats[0]!.win.console.deferFullScreenClose = (close) => { if (!ownFullScreen) return false; pending.push(close); return true; };
    controller.talk({ event: { type: "planning", on: true } });
    expect(controller.getChatTarget().talk.form).toBe("chat");
    ownFullScreen = false;
    pending.pop()!();
    expect(controller.getChatTarget().talk.form).toBe("deck");
    controller.talk({ event: { type: "console" } });
    ownFullScreen = true;
    controller.closeScreen();
    expect(controller.getState().chatOpen).toBe(true);
    ownFullScreen = false;
    pending.pop()!();
    expect(controller.getState().chatOpen).toBe(false);

    // Display workArea change resizes overlay immediately.
    displays.setWorkArea({ x: 0, y: 0, width: 1920, height: 1040, scaleFactor: 1 });
    expect(overlay.getBounds()).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });

    // Explicit quit tears down overlay and releases display subscription.
    controller.prepareForQuit();
    expect(controller.getState()).toMatchObject({ overlayVisible: false, chatOpen: false });
    expect(overlay.win.isDestroyed()).toBe(true);
    expect(displays.listenerCount()).toBe(0);
    controller.dispose();
  });

  it("eliminates first-select and in-flight re-select bootstrap/event races and releases focus on close", async () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeScreen>[] = [];
    const displays = createFakeDisplays(workArea);
    const ipc = createFakeIpcMain();
    let bridge: ScreenBridge | null = null;

    const controller = createCompanionController({
      platform: "win32",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "en",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        fake.win.setShape = vi.fn();
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => {
        const fake = createFakeScreen();
        chats.push(fake);
        return fake.win;
      },
      showMainWindow: vi.fn(),
      getBridge: () => bridge,
    });

    const stubChrome: OwnScreenChromePorts = {
      byActionName: Object.fromEntries(
        Object.values(CHROME_BRIDGE_ACTIONS).map((spec) => [spec.name, () => ({ ok: true })]),
      ) as unknown as OwnScreenChromePorts["byActionName"],
    };

    const ownScreen = createOwnScreenController({
      platform: "win32",
      appVersion: "1.0.0",
      initialLocale: "en",
      deviceStorage: createDeviceStorage("/nonexistent/device-storage.json"),
      desktopState: { locale: { load: () => "en", save: () => undefined } },
      openExternal: async () => undefined,
      getWindow: () => null,
      companion: controller,
      chrome: stubChrome,
    });

    bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role, caller) => {
        if (role === "detached") return ownScreen.getDetachedBootstrapData(caller);
        if (role === "companion-overlay") return ownScreen.getCompanionOverlayBootstrapData();
        return ownScreen.getBootstrapData();
      },
      handlers: ownScreen.handlers,
    });

    controller.enter();
    const overlay = overlays[0]!;

    // Windows must take the first touch without a preceding hover, but never intercept the whole desktop.
    const input = COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name;
    const shape = [{ x: 1350, y: 750, width: 60, height: 60 }];
    await ipc.invokeCall(overlay.webContents, input, { passthrough: true, shape });
    expect(overlay.win.setShape).toHaveBeenCalledWith(shape);
    expect(overlay.ignoreCalls.at(-1)?.ignore).toBe(false);

    // First selection: authoritative state is set BEFORE chat document finishes loading.
    controller.talk({
      event: { type: "console" },
      anchor: { x: 1380, y: 780 },
    });
    expect(chats).toHaveLength(1);
    const chat = chats[0]!;
    expect(chat.showCalls).toHaveBeenCalledTimes(1);
    expect(chat.focusCalls).toHaveBeenCalledTimes(1);

    // The window opens at a comfortable centered default size inside the workArea, wherever it was called from.
    const chatBounds = cardOnScreen(chat, controller);
    expect(chatBounds).toEqual(computeCompanionChatBounds(workArea, { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT }));
    expect(chatBounds).toMatchObject({ width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT });
    expect(chatBounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(chatBounds.x + chatBounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(chatBounds.y).toBeGreaterThanOrEqual(workArea.y);
    expect(chatBounds.y + chatBounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);
    // Smaller screens clamp safely within the workArea with edge margins.
    expect(computeCompanionChatBounds({ x: 0, y: 0, width: 1024, height: 640 }, { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT }))
      .toEqual({ x: 12, y: 12, width: 1000, height: 616 });

    // Preload synchronous bootstrap sees the first request immediately.
    bridge.attach(chat.webContents, { role: "main", windowId: "main" });
    const initialBootstrap = ipc.sendSyncBootstrap(chat.webContents) as DesktopBootstrapData;
    expect(initialBootstrap.companionChat.talk.form).toBe("chat");
    expect(initialBootstrap.companionChat.connectionId).toBe("home");

    chat.win.console.setBounds({ ...chatBounds, width: 530, height: 485 });
    // In-flight re-selection BEFORE did-finish-load updates authoritative state and re-emits on did-finish-load.
    controller.talk({ event: { type: "pick", notice: { kind: "ask", id: "branch:ask" } }, anchor: { x: 200, y: 200 } });
    expect(chats).toHaveLength(1);
    expect(cardOnScreen(chat, controller)).toMatchObject({ width: 530, height: 485 });
    chat.webContents.sent.length = 0;
    chat.webContents.emit("did-finish-load");

    const targetPush = chat.webContents.sent.find((m) => m.envelope.topic === "companion.chatTargetChanged");
    expect(targetPush?.envelope.payload).toMatchObject({
      talk: { ...ADMIRAL_TALK_AWAY, form: "chat", notice: { kind: "ask", id: "branch:ask" }, selectionNonce: 2 },
      connectionId: "home",
    });

    // Closing chat blurs + hides chat window (returning input to underlying app) and leaves the Admiral reachable.
    controller.setPointerPassthrough(false);
    controller.talk({ event: { type: "close" } });
    expect(chat.hideCalls).toHaveBeenCalledTimes(1);
    expect(overlay.ignoreCalls.at(-1)?.ignore).toBe(false);
    await ipc.invokeCall(overlay.webContents, input, { passthrough: true, shape: [] });
    expect(overlay.ignoreCalls.at(-1)?.ignore).toBe(true);
    expect(overlay.win.setShape).not.toHaveBeenCalledWith([]);
    expect(controller.getState().chatOpen).toBe(false);
    expect(controller.getState().chatConnectionId).toBeNull();

    // Switching to another app leaves the chat visible without taking focus back.
    controller.talk({ event: { type: "console" }, anchor: { x: 300, y: 300 } });
    expect(chat.live.isVisible()).toBe(true);
    expect(chat.webContents.sent.findLast((m) => m.envelope.topic === "companion.chatTargetChanged")?.envelope.payload)
      .toMatchObject({
        talk: { ...ADMIRAL_TALK_AWAY, form: "chat", openComposer: true, selectionNonce: 3 },
        connectionId: "home",
      });
    chat.emit("blur");
    expect(chat.live.isVisible()).toBe(true);
    expect(controller.getState().chatOpen).toBe(true);

    controller.talk({ event: { type: "console" }, anchor: { x: 200, y: 200 } });
    expect(controller.closeScreen()).toBe(true);
    expect(chat.live.isDestroyed()).toBe(false);
    expect(controller.getState().chatOpen).toBe(false);

    // Quick input stands in the clear panel. Growing into the chat hands the same document to the ordinary window.
    controller.talk({ event: { type: "press" }, anchor: { x: 1380, y: 780 } });
    const room = chat.getBounds();
    const quickCard = cardOnScreen(chat, controller);
    controller.setQuickSize({
      height: quickCard.height + 60,
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      drawn: false,
      bubbles: [
        { x: quickCard.x - room.x, y: quickCard.y - room.y - 120, width: 220, height: 42 },
        { x: quickCard.x - room.x, y: quickCard.y - room.y - 72, width: 260, height: 48 },
      ],
    });
    expect(cardOnScreen(chat, controller)).toMatchObject({ width: quickCard.width, height: quickCard.height + 60 });
    expect(chat.getBounds()).toEqual(room);
    // Windows setShape includes each quick bubble with shadow margin alongside the card rect.
    const latestWinShape = (chat.live.setShape as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as CompanionBounds[];
    expect(latestWinShape.length).toBe(3);
    expect(controller.getChatTarget().quickOccupied?.y).toBeLessThan(quickCard.y);
    controller.talk({ event: { type: "console" } });
    expect(controller.getChatTarget().talk.form).toBe("chat");
    expect(chat.console.getBounds()).toMatchObject({ width: 530, height: 485 });
    expect([chat.console.win.isVisible(), chat.panel.win.isVisible()]).toEqual([true, false]);
    controller.talk({ event: { type: "close" } });

    // Ordinary companion.enter() rejects unexpected resume payloads, keeps main window visible, and keeps admiral select validation intact.
    controller.setMainWindowVisible(true);
    const main = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    bridge.attach(main, { role: "main", windowId: "main" });
    await expect(ipc.invokeCall(main, "companion.enter", { resume: { connectionId: "home", target: { kind: "admiral" } } }))
      .rejects.toThrow("bridge_rejected:invalid_args");
    await ipc.invokeCall(main, "companion.enter", {});
    expect(controller.getState().mainWindowVisible).toBe(true);
    const validate = COMPANION_BRIDGE_ACTIONS.talk.validate;
    const ask = { event: { type: "chat", openAsk: true, mode: "ask" }, connectionId: "home", anchor: { x: 1, y: 2 } };
    expect(validate(ask)).toEqual(ask);
    expect(validate({ ...ask, connectionId: "../rogue" })).toBeNull();
    expect(validate({ ...ask, event: { type: "chat", mode: "objectives" } })).toBeNull();
    expect(validate({ ...ask, event: { type: "pick", notice: { kind: "ask", id: "branch:ask" } } })).toMatchObject({ event: { notice: { kind: "ask", id: "branch:ask" } } });
    expect(validate({ ...ask, event: { type: "pick", notice: { kind: "ask", id: "<script>" } } })).toBeNull();
    expect(validate({ ...ask, anchor: { x: "1", y: 2 } })).toBeNull();

    bridge.dispose();
    controller.dispose();
  });

  it("never blocks explicit quit or shell updater quitAndInstall with close guards", async () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeScreen>[] = [];
    const displays = createFakeDisplays(workArea);

    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => {
        const fake = createFakeScreen();
        chats.push(fake);
        return fake.win;
      },
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });

    const appListeners = new Map<string, (...args: unknown[]) => void>();
    const app = {
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => appListeners.set(event, listener)),
      quit: vi.fn(),
    };
    const mainCloseListeners: Array<(event: { preventDefault(): void }) => void> = [];
    const mainWindow = {
      base: { on: vi.fn((event: string, listener: (e: { preventDefault(): void }) => void) => { if (event === "close") mainCloseListeners.push(listener); }) },
      isDestroyed: () => false,
      show: vi.fn(),
      focus: vi.fn(),
      hide: vi.fn(),
    };
    const lifecycle = createDesktopLifecycle(
      app as never,
      async () => mainWindow as never,
      async () => undefined,
      {
        shouldKeepAliveOnWindowAllClosed: () => controller.isEnabled(),
        onBeforeQuit: () => controller.prepareForQuit(),
        onQuitPreparationFailed: () => controller.recoverFromFailedQuit(),
      },
    );
    await lifecycle.start();
    controller.enter();
    controller.talk({ event: { type: "console" }, anchor: { x: 100, y: 100 } });
    expect(overlays[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.live.isDestroyed()).toBe(false);

    // While companion is enabled and not quitting, closing the main window hides it and keeps both companion windows alive.
    const beforeQuitCloseEvent = { preventDefault: vi.fn() };
    for (const listener of mainCloseListeners) listener(beforeQuitCloseEvent);
    expect(beforeQuitCloseEvent.preventDefault).toHaveBeenCalledOnce();
    expect(mainWindow.hide).toHaveBeenCalledTimes(1);
    expect(overlays[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.live.isDestroyed()).toBe(false);
    expect(overlays[0]!.win.isVisible()).toBe(true);
    expect(chats[0]!.live.isVisible()).toBe(true);

    // Shell updater restart path (`prepareToQuit` -> `quitAndInstall`) drops the overlay and releases the screen for
    // `quitAndInstall` and drops the main close guard so Squirrel/NSIS window shutdown is never blocked.
    const updaterListeners = new Map<string, (...args: unknown[]) => void>();
    const observedAtQuitAndInstall: {
      overlayDestroyed: boolean;
      chatDestroyed: boolean;
      isQuitting: boolean;
      mainClosePrevented: boolean;
    } = {
      overlayDestroyed: false,
      chatDestroyed: false,
      isQuitting: false,
      mainClosePrevented: true,
    };
    const fakeAutoUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      logger: {},
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => updaterListeners.set(event, listener)),
      checkForUpdates: vi.fn(async () => ({ updateInfo: { version: "2.0.0" } })),
      downloadUpdate: vi.fn(async () => undefined),
      quitAndInstall: vi.fn(() => {
        const duringQuitCloseEvent = { preventDefault: vi.fn() };
        for (const listener of mainCloseListeners) listener(duringQuitCloseEvent);
        observedAtQuitAndInstall.overlayDestroyed = overlays[0]!.win.isDestroyed();
        observedAtQuitAndInstall.chatDestroyed = chats[0]!.live.isDestroyed();
        observedAtQuitAndInstall.isQuitting = lifecycle.isQuitting();
        observedAtQuitAndInstall.mainClosePrevented = duringQuitCloseEvent.preventDefault.mock.calls.length > 0;
      }),
    };
    const shellUpdater = createShellUpdater({
      updater: fakeAutoUpdater as never,
      currentVersion: () => "1.0.0",
      publish: vi.fn(),
      log: vi.fn(),
      prepareToQuit: () => lifecycle.prepareToQuit(),
    });
    await shellUpdater.check();
    updaterListeners.get("update-downloaded")?.({ version: "2.0.0" });
    await shellUpdater.restart();

    expect(fakeAutoUpdater.quitAndInstall).toHaveBeenCalledOnce();
    expect(observedAtQuitAndInstall).toEqual({
      overlayDestroyed: true,
      chatDestroyed: false,
      isQuitting: true,
      mainClosePrevented: false,
    });
    expect(mainWindow.hide).toHaveBeenCalledTimes(1);
    expect(overlays[0]!.win.isDestroyed()).toBe(true);
    expect(chats[0]!.live.isDestroyed()).toBe(false);
  });

  it("keeps open companion windows in bounds across DPI changes", () => {
    const shrunk125: CompanionWorkArea = { x: 0, y: 0, width: 1580, height: 850, scaleFactor: 1.25 };
    const shrunk150: CompanionWorkArea = { x: 0, y: 0, width: 1316, height: 709, scaleFactor: 1.5 };
    vi.useFakeTimers();
    try {
      const area100: CompanionWorkArea = { x: 0, y: 0, width: 1974, height: 1063, scaleFactor: 1 };
      const displays = createFakeDisplays(area100);
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeScreen>[] = [];
      const targets: CompanionChatTarget[] = [];
      const controller = createCompanionController({
        platform: "win32",
        store: createInMemoryCompanionStore({ enabled: true }),
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: displays.source,
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => {
          const fake = createFakeScreen();
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: vi.fn(),
        getBridge: () => ({
          attach: () => () => undefined,
          emit: (topic: string, payload: unknown) => {
            if (topic === "companion.chatTargetChanged") targets.push(payload as CompanionChatTarget);
          },
        }) as unknown as ScreenBridge,
      });

      controller.enter();
      controller.talk({ event: { type: "press" }, anchor: { x: 1804, y: 900, actorSize: 45 } });
      const overlay = overlays[0]!;
      const chat = chats[0]!;

      // 150% -> 100%: simulate Windows WM_DPICHANGED reverting both clear windows back to the 150% size.
      displays.setWorkArea(shrunk150);
      displays.setWorkArea(area100);
      overlay.win.setBounds({ x: 0, y: 0, width: shrunk150.width, height: shrunk150.height });
      chat.win.panel.setBounds({ x: 0, y: 0, width: shrunk150.width, height: shrunk150.height });
      const shapesBeforeSettle = vi.mocked(chat.win.panel.setShape).mock.calls.length;
      vi.advanceTimersByTime(200);
      expect(overlay.getBounds()).toEqual({ x: 0, y: 0, width: area100.width, height: area100.height });
      expect(chat.getBounds()).toEqual({ x: 0, y: 0, width: area100.width, height: area100.height - 1 });
      expect(vi.mocked(chat.win.panel.setShape).mock.calls.length).toBeGreaterThan(shapesBeforeSettle);

      // Quick input and planning deck stay inside the scaled workArea.
      displays.setWorkArea(shrunk150);
      const quick150 = cardOnScreen(chat, controller);
      expect(quick150.x).toBeGreaterThanOrEqual(0);
      expect(quick150.x + quick150.width).toBeLessThanOrEqual(shrunk150.width);
      expect(quick150.y).toBeGreaterThanOrEqual(0);
      expect(quick150.y + quick150.height).toBeLessThanOrEqual(shrunk150.height);

      controller.talk({ event: { type: "planning", on: true } });
      displays.setWorkArea(shrunk125);
      expect(chat.getBounds()).toEqual({ x: 0, y: 0, width: shrunk125.width, height: shrunk125.height - 1 });
      expect(targets.at(-1)?.deck?.area).toEqual({ x: 0, y: 0, width: shrunk125.width, height: shrunk125.height });
      expect(targets.at(-1)?.deck?.anchor?.x).toBeLessThan(shrunk125.width);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hides the macOS Admiral only on the display showing a full-screen app, and brings it back when that ends", async () => {
    // Layers and positions recorded on macOS 27.2.1, for a display of this size at the given origin.
    const at = (x: number) => ({ x, y: 0, width: 3200, height: 1410 });
    const full = (x: number, ...layers: number[]): MacWindowRow[] => layers.map((layer) => [layer, x, 0, 3200, 1410]);
    const menuBar = (x: number): MacWindowRow => [24, x, 0, 3200, 30];
    const desktop = (x: number): MacWindowRow[] => [[0, x + 466, 402, 877, 499], ...full(x, 20, -2147483603, -2147483624, -2147483625, -2147483626)];
    const behindFullScreen = (x: number) => full(x, -2147483622, -2147483624, -2147483626);
    const fullScreen = (x: number): MacWindowRow[] => [[0, x, 0, 3200, 1410], ...behindFullScreen(x)];

    expect(isMacFullScreenSpace([menuBar(0), ...desktop(0)], at(0))).toBe(false);
    // Desktop items and the menu bar are both hidden, and a window fills the screen.
    expect(isMacFullScreenSpace([[0, 0, 0, 3200, 1410], ...desktop(0)], at(0))).toBe(false);
    // Either desktop layer is enough.
    for (const layer of [-2147483603, -2147483625]) {
      expect(isMacFullScreenSpace([...fullScreen(0), ...full(0, layer)], at(0))).toBe(false);
    }
    expect(isMacFullScreenSpace(fullScreen(0), at(0))).toBe(true);
    // The menu bar can be set to stay in full screen.
    expect(isMacFullScreenSpace([menuBar(0), [0, 0, 30, 3200, 1380], ...behindFullScreen(0)], at(0))).toBe(true);
    // Split view.
    expect(isMacFullScreenSpace([[0, 0, 0, 2319, 1410], [0, 2331, 0, 869, 1410], ...behindFullScreen(0)], at(0))).toBe(true);
    // Each display answers for itself, and one with no app keeps the Admiral.
    expect(isMacFullScreenSpace([...fullScreen(3200), ...desktop(0)], at(0))).toBe(false);
    expect(isMacFullScreenSpace([...fullScreen(3200), ...desktop(0)], at(3200))).toBe(true);
    expect(isMacFullScreenSpace([...fullScreen(3200), ...full(0, -2147483626)], at(0))).toBe(false);

    vi.useFakeTimers();
    try {
      let answer: boolean | null = false;
      let changeSpace = (): void => {};
      const detect = vi.fn(async () => answer);
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const controller = createCompanionController({
        platform: "darwin",
        store: createInMemoryCompanionStore({ enabled: true }),
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: createFakeDisplays(workArea).source,
        subscribeActiveSpace: (listener) => { changeSpace = listener; return () => undefined; },
        detectMacFullScreenSpace: detect,
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => createFakeScreen().win,
        showMainWindow: vi.fn(),
        getBridge: () => null,
      });
      controller.setPreferences({ hideOnFullScreen: true });
      controller.enter();
      const moveTo = async (next: boolean | null) => {
        answer = next;
        changeSpace();
        await vi.advanceTimersByTimeAsync(0);
        return [overlays[0]!.win.isVisible(), controller.getState().overlayVisible];
      };
      expect(await moveTo(false)).toEqual([true, true]);
      expect(await moveTo(true)).toEqual([false, false]);
      // The shortcut still opens the chat there, without bringing the Admiral out.
      controller.talk({ event: { type: "console" }, connectionId: "home" });
      expect(controller.getState()).toMatchObject({ chatOpen: true, overlayVisible: false });
      controller.talk({ event: { type: "close" } });
      // An unreadable answer changes nothing.
      expect(await moveTo(null)).toEqual([false, false]);
      expect(await moveTo(false)).toEqual([true, true]);

      // The layout can still be moving when the Space changes, so it is read once more and then left alone.
      await vi.advanceTimersByTimeAsync(5_000);
      detect.mockClear();
      changeSpace();
      answer = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(detect).toHaveBeenCalledTimes(2);
      expect(controller.getState().overlayVisible).toBe(false);
      controller.setPreferences({ hideOnFullScreen: false });
      expect(overlays[0]!.win.isVisible()).toBe(true);
      expect(await moveTo(true)).toEqual([true, true]);

      expect(overlays[0]!.workspacesCalls.every(({ options }) => (options as { skipTransformProcessType?: boolean }).skipTransformProcessType === true)).toBe(true);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("raises the planning deck over the whole work area, lets go of every click beside it, folds without closing the plan, and follows the Admiral to another monitor", () => {
    vi.useFakeTimers();
    try {
      const near = { x: 1400, y: 500, actorSize: 40 };
      const areas = [
        { x: 0, y: 25, width: 1920, height: 1015, scaleFactor: 2 },
        { x: 1920, y: 0, width: 1280, height: 720, scaleFactor: 1 },
      ];
      const list = [
        { id: 1, label: "Built-in", primary: true, workArea: areas[0]!, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
        { id: 2, label: "External", primary: false, workArea: areas[1]!, bounds: { x: 1920, y: 0, width: 1280, height: 720 } },
      ];
      let cursor = { x: 960, y: 500 };
      let saved: CompanionPrefs = { enabled: true };
      const chats: ReturnType<typeof createFakeScreen>[] = [];
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const targets: { readonly talk: { readonly form: string }; readonly deck?: { readonly anchor: unknown; readonly placed?: true; readonly area: unknown }; readonly seat?: { readonly seq: number }; readonly card: CompanionBounds }[] = [];
      const restoreFrontmostApp = vi.fn();
      const controller = createCompanionController({
        platform: "darwin",
        store: { load: () => saved, save: (next) => { saved = next; } },
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: {
          getPrimaryWorkArea: () => areas[0]!,
          getAllDisplays: () => list,
          getDisplayMatching: (bounds) => list[bounds.x >= 1920 ? 1 : 0]!,
          getCursorScreenPoint: () => cursor,
          subscribe: () => () => undefined,
        },
        captureFrontmostApp: () => 777,
        restoreFrontmostApp,
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => {
          const fake = createFakeScreen();
          fake.focusCalls.mockImplementation(() => fake.emit("focus"));
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: vi.fn(),
        getBridge: () => ({
          attach: () => () => undefined,
          emit: (topic: string, payload: unknown) => { if (topic === "companion.chatTargetChanged") targets.push(payload as typeof targets[number]); },
        }) as unknown as ScreenBridge,
      });
      const screenOf = ({ x, y, width, height }: CompanionBounds) => ({ x, y, width, height });
      const state = () => {
        const { chatOpen, chatPlanning } = controller.getState();
        return [chatOpen, chatPlanning];
      };

      controller.enter();
      controller.talk({ event: { type: "planning", on: true }, connectionId: "home", anchor: near });
      const chat = chats[0]!;
      // The desktop Admiral stays until the one on the deck is drawn. The first drawing can take seconds.
      const drawn = () => controller.setDeck({ rects: [], moving: true, drawn: true });
      expect(state()).toEqual([true, false]);
      drawn();
      expect(state()).toEqual([true, true]);
      expect(chat.getBounds()).toEqual(screenOf(areas[0]!));
      expect(targets.at(-1)).toMatchObject({ talk: { form: "deck" }, deck: { anchor: near, area: { width: 1920, height: 1015 } } });

      // Only what the deck reports takes clicks. The rest of this screen-sized window belongs to the app behind it.
      controller.setDeck({ rects: [{ x: 800, y: 400, width: 500, height: 200 }], moving: false });
      cursor = { x: 100, y: 100 };
      vi.advanceTimersByTime(200);
      expect(chat.ignoreCalls.at(-1)).toBe(true);
      cursor = { x: 900, y: 500 };
      vi.advanceTimersByTime(200);
      expect(chat.ignoreCalls.at(-1)).toBe(false);

      // A press outside folds it. The Admiral stays down until the deck has come down, and the window goes with it.
      restoreFrontmostApp.mockClear();
      chat.emit("blur");
      expect(state()).toEqual([false, true]);
      expect(chat.ignoreCalls.at(-1)).toBe(true);
      expect(chat.live.isVisible()).toBe(true);
      expect(restoreFrontmostApp).not.toHaveBeenCalled();
      controller.setDeck({ rects: [], moving: false, gone: true });
      expect(state()).toEqual([false, false]);
      vi.advanceTimersByTime(200);
      expect(chat.live.isVisible()).toBe(false);

      // A screen that never answers still gives the Admiral back.
      controller.talk({ event: { type: "planning", on: true }, connectionId: "home", anchor: near });
      drawn();
      controller.talk({ event: { type: "close" } });
      expect(state()).toEqual([false, true]);
      vi.advanceTimersByTime(1_000);
      expect(state()).toEqual([false, false]);

      // Carried past the edge, the window follows to the other monitor while the hand still holds it.
      controller.talk({ event: { type: "planning", on: true }, connectionId: "home", anchor: near });
      drawn();
      cursor = { x: 1915, y: 400 };
      const sent = targets.length;
      controller.setDeck({ rects: [], moving: true, dragging: true, anchor: { ...near, x: 1915, y: 375 } });
      expect(targets.length).toBe(sent);
      cursor = { x: 2020, y: 300 };
      controller.setDeck({ rects: [], moving: true, dragging: true, anchor: { ...near, x: 2020, y: 275 } });
      expect(chat.getBounds()).toEqual(screenOf(areas[1]!));
      expect(overlays[0]!.getBounds()).toEqual(screenOf(areas[1]!));
      expect(targets.at(-1)!.deck).toEqual({ area: { x: 1920, y: 0, width: 1280, height: 720 }, anchor: { ...near, x: 100, y: 300 } });

      // The drop also moves the Admiral, and where it settled is where the deck folds back to.
      controller.setDeck({ rects: [], moving: true, anchor: { ...near, x: 600, y: 320 } });
      expect(targets.at(-1)!.deck).toMatchObject({ placed: true, anchor: { x: 600, y: 320 } });
      controller.savePosition({ xRatio: 0.45, yRatio: 0.5, anchor: { x: 598, y: 318, actorSize: 32 } });
      expect(targets.at(-1)!.deck).toEqual({ area: { x: 1920, y: 0, width: 1280, height: 720 }, anchor: { x: 598, y: 318, actorSize: 32 } });
      expect(saved).toMatchObject({ displayId: 2, position: { xRatio: 0.45, yRatio: 0.5 } });
      expect(state()).toEqual([true, true]);

      // Moving from the planning deck to Console lowers the deck and keeps the Admiral standing on the desktop.
      controller.setDeck({ rects: [], moving: false, drawn: true, star: { x: 580, y: 330, size: 60 } });
      controller.talk({ event: { type: "console" } });
      expect(targets.at(-1)).toMatchObject({ talk: { form: "chat" } });
      expect([chat.console.win.isVisible(), chat.panel.win.isVisible()]).toEqual([true, false]);
      expect(controller.getState()).toMatchObject({ chatPlanning: false, overlayVisible: true, admiralAway: true });
      controller.talk({ event: { type: "planning", on: true } });
      drawn();
      expect(state()).toEqual([true, true]);

      // Launching ends the same way, with the Admiral's word left beside it.
      controller.talk({ event: { type: "launched" } });
      controller.setDeck({ rects: [], moving: false, gone: true });
      expect(targets.at(-1)).toMatchObject({ talk: { form: "away", words: { phase: "reply" } } });
      expect(state()).toEqual([false, false]);

      // A crash while planning leaves nothing behind.
      controller.talk({ event: { type: "planning", on: true }, connectionId: "home", anchor: near });
      chat.webContents.emit("render-process-gone");
      expect(state()).toEqual([false, false]);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["darwin", "win32"] as const)("asks a closed console window nothing, so quitting finishes (%s)", (platform) => {
    const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    const chat = createFakeScreen();
    const controller = createCompanionController({
      platform,
      store: createInMemoryCompanionStore({ enabled: true, position: { xRatio: 0.8, yRatio: 0.8 } }),
      initialLocale: "en",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: createFakeDisplays(area).source,
      createOverlayWindow: (workArea) => createFakeOverlayWindow(workArea).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => ({ attach: () => () => undefined, emit: () => undefined }) as unknown as ScreenBridge,
    });
    controller.prepareScreen();
    controller.setMainWindowMinimized(true);
    // Electron throws on every question to a closed window except isDestroyed.
    const gone = (): never => { throw new TypeError("Object has been destroyed"); };
    Object.assign(chat.win.console, {
      isDestroyed: () => true, isVisible: gone, isFocused: gone, isMinimized: gone, isMaximized: gone, isFullScreen: gone,
      getBounds: gone, getContentBounds: gone, getNormalBounds: gone, setBounds: gone, show: gone, hide: gone, focus: gone,
    });

    controller.prepareForQuit();
    controller.dispose();
    expect(() => controller.notifyMainWindowFocused()).not.toThrow();
    controller.setMainWindowMinimized(true);
    expect(() => controller.setMainWindowVisible(false)).not.toThrow();
  });

  it("keeps the Admiral seated behind other apps, and stands it on the desktop while the chat is minimized or closed", () => {
    vi.useFakeTimers();
    try {
      const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
      const showMainWindow = vi.fn();
      let focused = false;
      let chat!: ReturnType<typeof createFakeScreen>;
      const state = () => controller.getState();
      const target = () => controller.getChatTarget();
      const controller = createCompanionController({
        platform: "win32",
        store: createInMemoryCompanionStore({ enabled: true, position: { xRatio: 0.8, yRatio: 0.8 } }),
        initialLocale: "en",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: createFakeDisplays(area).source,
        createOverlayWindow: (workArea) => createFakeOverlayWindow(workArea).win,
        getScreen: () => {
          chat = createFakeScreen();
          vi.spyOn(chat.win.console, "isFocused").mockImplementation(() => focused);
          chat.focusCalls.mockImplementation(() => {
            if (focused) return;
            focused = true;
            controller.notifyMainWindowFocused();
          });
          return chat.win;
        },
        showMainWindow,
        getBridge: () => ({ attach: () => () => undefined, emit: () => undefined }) as unknown as ScreenBridge,
      });
      const minimize = (): void => {
        focused = false;
        vi.spyOn(chat.win.console, "isVisible").mockReturnValue(false);
        chat.win.console.isMinimized = () => true;
        // Right after "minimized", macOS says "hidden" and Windows says "focused".
        controller.setMainWindowMinimized(true);
        controller.setMainWindowVisible(false);
        controller.notifyMainWindowFocused();
        chat.emit("blur");
      };
      const restore = (): void => {
        vi.mocked(chat.win.console.isVisible).mockRestore();
        chat.win.console.isMinimized = () => false;
        controller.setMainWindowVisible(true);
        controller.setMainWindowMinimized(false);
      };
      const spot = { x: 300, y: 120, size: 80 };
      const outOnDesktop = { chatOpen: true, chatInFront: false, chatAvatarHeld: false, overlayVisible: true, admiralAway: true };

      // Opening, minimizing, restoring, and closing Console keeps the Admiral out on the desktop without vacating the seat.
      controller.openChat();
      controller.chatReady({ drawn: target().veil! });
      vi.advanceTimersByTime(3_000);
      controller.enter();
      expect(target().seat).toBeUndefined();
      expect(state()).toMatchObject(outOnDesktop);
      minimize();
      expect(target().seat).toBeUndefined();
      expect(state()).toMatchObject(outOnDesktop);
      restore();
      vi.advanceTimersByTime(3_000);
      expect(state()).toMatchObject(outOnDesktop);
      controller.closeScreen();
      vi.advanceTimersByTime(3_000);
      expect(state()).toMatchObject({ chatOpen: false, chatAvatarHeld: false, overlayVisible: true, admiralAway: true });

      // Opening Console from the desktop leaves the Admiral standing on the desktop and dimmed in Console.
      const near: CompanionAnchor = { x: 1200, y: 760, actorSize: 45 };
      controller.talk({ event: { type: "console" }, anchor: near });
      controller.chatReady({ drawn: target().veil! });
      expect(state()).toMatchObject(outOnDesktop);

      // Pressing the desktop Admiral while Console is open opens Quick Input without closing or switching Console.
      controller.talk({ event: { type: "press" }, anchor: near });
      expect(showMainWindow).not.toHaveBeenCalled();
      expect(target()).toMatchObject({ talk: { form: "chat" }, quickTalk: { form: "quick" } });
      // Double-clicking the desktop Admiral still switches Console to the Admiral conversation.
      controller.talk({ event: { type: "toggle-chat" }, anchor: near });
      expect(showMainWindow).toHaveBeenLastCalledWith(undefined, undefined, "home", { surface: "admiral" });

      // Putting the Admiral back in from Console flies it into the header seat, then clears admiralAway and retires the overlay.
      controller.setSnoozed(true, { seat: spot });
      expect(state()).toMatchObject({ snoozed: true, admiralAway: true, overlayVisible: true });
      expect(state().avatarFlight).toMatchObject({ way: "in" });
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "landed" });
      expect(state()).toMatchObject({ snoozed: true, admiralAway: false, overlayVisible: false });
      expect(state().avatarFlight).toBeUndefined();

      // Taking the Admiral back out from Console flies it out and dims the header avatar once drawn.
      controller.setSnoozed(false, { seat: spot });
      expect(state()).toMatchObject({ snoozed: false, admiralAway: false, overlayVisible: true });
      expect(state().avatarFlight).toMatchObject({ way: "out" });
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "drawn" });
      expect(state().admiralAway).toBe(true);
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "landed" });
      expect(state()).toMatchObject(outOnDesktop);
      expect(state().avatarFlight).toBeUndefined();

      // Minimizing keeps words arriving beside the desktop Admiral; pressing the Admiral focuses Admiral chat in Console.
      minimize();
      controller.talk({ event: { type: "relayed" } });
      expect(target().talk).toMatchObject({ form: "chat", words: { phase: "reply" } });
      restore();

      // Putting the Admiral back without a seat retires the overlay immediately; bringing it back out restores it.
      controller.setSnoozed(true);
      expect(state()).toMatchObject({ snoozed: true, admiralAway: false, overlayVisible: false });
      controller.setSnoozed(false);
      expect(state()).toMatchObject(outOnDesktop);

      // Closing Console preserves its user-positioned bounds without waiting for an avatar leap.
      chat.win.console.setBounds({ x: 40, y: 60, width: 700, height: 500 });
      controller.closeScreen();
      expect(chat.live.isVisible()).toBe(false);
      expect(state()).toMatchObject({ chatOpen: false, overlayVisible: true, admiralAway: true });
      controller.talk({ event: { type: "console" }, anchor: near });
      expect(chat.console.getBounds()).toEqual({ x: 40, y: 60, width: 700, height: 500 });
      controller.closeScreen();
      controller.savePosition({ xRatio: 0.5, yRatio: 0.5 });
      controller.talk({ event: { type: "console" }, anchor: { ...near, x: near.x + 200 } });
      expect(chat.console.getBounds()).toEqual({ x: 40, y: 60, width: 700, height: 500 });
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unlocks clicks only over the Admiral on inactive macOS overlays without OS pointermove events, restores click-through elsewhere, and stops polling on close", async () => {
    vi.useFakeTimers();
    try {
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeScreen>[] = [];
      const ipc = createFakeIpcMain();
      let bridge: ScreenBridge | null = null;
      const overlayEventListeners: Array<(_event: unknown, envelope: unknown) => void> = [];

      let cursorPoint = { x: workArea.x + 80, y: workArea.y + 80 };
      const getCursorScreenPoint = vi.fn(() => ({ ...cursorPoint }));
      const fakeScreen = {
        getPrimaryDisplay: () => ({ workArea: { ...workArea }, scaleFactor: workArea.scaleFactor }),
        getCursorScreenPoint,
        on: vi.fn(),
        removeListener: vi.fn(),
      };
      const displays = createElectronCompanionDisplaySource(fakeScreen as never);

      const controller = createCompanionController({
        platform: "darwin",
        store: createInMemoryCompanionStore({ enabled: true }),
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays,
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area, (_channel, envelope) => {
            for (const listener of [...overlayEventListeners]) {
              listener(undefined, envelope);
            }
          });
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => {
          const fake = createFakeScreen();
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: vi.fn(),
        getBridge: () => bridge,
      });

      const stubChrome: OwnScreenChromePorts = {
        byActionName: Object.fromEntries(
          Object.values(CHROME_BRIDGE_ACTIONS).map((spec) => [spec.name, () => ({ ok: true })]),
        ) as unknown as OwnScreenChromePorts["byActionName"],
      };
      const ownScreen = createOwnScreenController({
        platform: "darwin",
        appVersion: "1.0.0",
        initialLocale: "ko",
        deviceStorage: createDeviceStorage("/nonexistent/device-storage.json"),
        desktopState: { locale: { load: () => "ko", save: () => undefined } },
        openExternal: async () => undefined,
        getWindow: () => null,
        companion: controller,
        chrome: stubChrome,
      });
      bridge = createScreenBridge({
        ipcMain: ipc.ipcMain,
        getBootstrap: (role, caller) => {
          if (role === "detached") return ownScreen.getDetachedBootstrapData(caller);
          if (role === "companion-overlay") return ownScreen.getCompanionOverlayBootstrapData();
          return ownScreen.getBootstrapData();
        },
        handlers: ownScreen.handlers,
      });

      controller.enter();
      const overlay = overlays[0]!;
      const overlayApi = createScreenPreloadApi({
        sendSync: () => ipc.sendSyncBootstrap(overlay.webContents),
        invoke: (_channel, action, args) => ipc.invokeCall(overlay.webContents, action, args),
        on: (_channel, listener) => { overlayEventListeners.push(listener); },
      }) as unknown as {
        readonly companion: {
          setPointerPassthrough(args: { readonly passthrough: boolean }): Promise<{ readonly ok: true }>;
          talk(args: { readonly event: { readonly type: "press" }; readonly anchor: { readonly x: number; readonly y: number } }): Promise<{ readonly ok: true }>;
        };
        readonly on: Record<string, ((listener: (payload: unknown) => void) => () => void) | undefined>;
      };

      // Simulate overlay hit-testing against the rendered Admiral without any OS pointermove event.
      const actor = { hitX: 400, hitY: 300, hitRadius: 26 };
      let rendererPassthrough = true;
      const syncOverlayHit = (localX: number | null, localY: number | null): void => {
        const hit = localX !== null && localY !== null
          && Math.hypot(localX - actor.hitX, localY - actor.hitY) <= actor.hitRadius;
        const nextPassthrough = !hit;
        if (rendererPassthrough === nextPassthrough) return;
        rendererPassthrough = nextPassthrough;
        void overlayApi.companion.setPointerPassthrough({ passthrough: nextPassthrough });
      };
      overlayApi.on.companionPointerChanged?.((raw) => {
        const payload = raw as { readonly inside?: boolean; readonly x?: number; readonly y?: number };
        if (payload?.inside === true && typeof payload.x === "number" && typeof payload.y === "number") {
          syncOverlayHit(payload.x, payload.y);
        } else {
          syncOverlayHit(null, null);
        }
      });

      const isOverlayIgnoringMouse = (): boolean => overlay.ignoreCalls.at(-1)?.ignore ?? true;
      const tryOsClickAt = async (localX: number, localY: number): Promise<boolean> => {
        // Real macOS WindowServer passes clicks through whenever ignoresMouseEvents === true.
        if (isOverlayIgnoringMouse()) return false;
        if (Math.hypot(localX - actor.hitX, localY - actor.hitY) > actor.hitRadius) return false;
        await overlayApi.companion.talk({ event: { type: "press" }, anchor: { x: localX, y: localY } });
        return true;
      };

      overlay.webContents.emit("did-finish-load");
      await vi.advanceTimersByTimeAsync(120);

      // 1) Cursor over empty space stays click-through and emits no duplicate pointer updates while stationary.
      expect(isOverlayIgnoringMouse()).toBe(true);
      expect(await tryOsClickAt(80, 80)).toBe(false);
      expect(controller.getState().chatOpen).toBe(false);
      const pointerMsgsBeforeIdle = overlay.webContents.sent.filter((m) => m.envelope.topic === "companion.pointerChanged").length;
      await vi.advanceTimersByTimeAsync(300);
      expect(overlay.webContents.sent.filter((m) => m.envelope.topic === "companion.pointerChanged").length).toBe(pointerMsgsBeforeIdle);

      // 2) Moving the OS cursor onto the Admiral (with ZERO DOM pointermove events) turns passthrough off so a native click opens chat.
      cursorPoint = { x: workArea.x + actor.hitX, y: workArea.y + actor.hitY };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(false);
      expect(await tryOsClickAt(actor.hitX, actor.hitY)).toBe(true);
      expect(controller.getState().chatOpen).toBe(true);
      expect(controller.getState().chatConnectionId).toBe("home");
      expect(chats).toHaveLength(1);

      // 3) Moving cursor inside the open chat window restores overlay click-through; closing chat and moving to empty space stays click-through.
      const chat = chats[0]!;
      const quickCard = cardOnScreen(chat, controller);
      cursorPoint = { x: quickCard.x + 20, y: quickCard.y + 20 };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(true);

      // The quick panel is wider than its card. Only the card takes clicks; the transparent rest leaves them to the app behind,
      // and a card that grows under a still cursor takes them again.
      const chatTakesClicksAt = async (point: { readonly x: number; readonly y: number }): Promise<boolean> => {
        cursorPoint = point;
        await vi.advanceTimersByTimeAsync(20);
        return chat.ignoreCalls.at(-1) === false;
      };
      const room = chat.getBounds();
      expect(await chatTakesClicksAt({ x: room.x + 2, y: room.y + 2 })).toBe(false);
      expect(await chatTakesClicksAt({ x: quickCard.x + 20, y: quickCard.y + 20 })).toBe(true);
      // Individual quick bubbles receive clicks while the 6px gap between them and empty space beside them pass through.
      const bubble1 = { x: quickCard.x - room.x + 10, y: quickCard.y - room.y - 104, width: 180, height: 42 };
      const bubble2 = { x: quickCard.x - room.x + 10, y: quickCard.y - room.y - 56, width: 220, height: 44 };
      controller.setQuickSize({ height: quickCard.height, top: 0, right: 0, bottom: 0, left: 0, drawn: true, bubbles: [bubble1, bubble2] });
      expect(await chatTakesClicksAt({ x: room.x + bubble1.x + 20, y: room.y + bubble1.y + 20 })).toBe(true);
      expect(await chatTakesClicksAt({ x: room.x + bubble1.x + 20, y: room.y + bubble1.y + bubble1.height + 3 })).toBe(false);
      expect(await chatTakesClicksAt({ x: room.x + bubble1.x + bubble1.width + 30, y: room.y + bubble1.y + 20 })).toBe(false);
      expect(await chatTakesClicksAt({ x: room.x + bubble2.x + 20, y: room.y + bubble2.y + 20 })).toBe(true);
      const widened = computeCompanionChatBounds(workArea, { width: COMPANION_CHAT_DEFAULT_WIDTH, height: COMPANION_CHAT_DEFAULT_HEIGHT });
      controller.talk({ event: { type: "console" } });
      expect(cardOnScreen(chat, controller)).toEqual(widened);

      controller.talk({ event: { type: "close" } });
      cursorPoint = { x: workArea.x + 60, y: workArea.y + 60 };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(true);
      expect(await tryOsClickAt(60, 60)).toBe(false);

      // 4) Hiding/quitting tears down or pauses the overlay and stops all cursor polling.
      controller.setSnoozed(true);
      const pollsAfterClose = getCursorScreenPoint.mock.calls.length;
      cursorPoint = { x: workArea.x + actor.hitX, y: workArea.y + actor.hitY };
      await vi.advanceTimersByTimeAsync(500);
      expect(getCursorScreenPoint.mock.calls.length).toBe(pollsAfterClose);

      bridge.dispose();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("companion least-privilege preload, cross-role bridge rejection, and session permission isolation", () => {
  it("exposes strictly narrowed preload surfaces per companion role and rejects cross-role IPC calls", async () => {
    const overlayBootstrap: CompanionOverlayBootstrapData = {
      schemaVersion: 1,
      document: "companion-overlay",
      platform: "darwin",
      locale: "ko",
      theme: "dark",
      enabled: true,
      overlayVisible: true,
      mainWindowVisible: false,
      homeConnectionId: "home",
      workArea: { x: 0, y: 25, width: 1440, height: 875, scaleFactor: 2 },
      chatOpen: false, chatPlanning: false, chatInFront: false,
      talk: ADMIRAL_TALK_AWAY,
    };
    const screenBootstrap = { schemaVersion: 1 } as DesktopBootstrapData;

    const makeIpc = (bootstrap: unknown): PreloadIpcClient => ({
      sendSync: () => bootstrap,
      invoke: vi.fn(async () => ({ ok: true })),
      on: vi.fn(),
    });

    const overlayApi = createScreenPreloadApi(makeIpc(overlayBootstrap)) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(overlayApi).sort()).toEqual(["bootstrap", "companion", "connections", "on"]);
    expect(Object.keys(overlayApi.connections!).sort()).toEqual(["socketAck", "socketClose", "socketOpen"]);
    expect("socketSend" in overlayApi.connections!).toBe(false);
    expect("add" in overlayApi.connections!).toBe(false);
    expect(Object.keys(overlayApi.companion!).sort()).toEqual([
      "avatarFlight",
      "displayDrawn",
      "dragToDisplay",
      "getState",
      "openLink",
      "openMainWindow",
      "pointerPressed",
      "reportAnchor",
      "resetPosition",
      "savePosition",
      "selectDisplay",
      "setCommodoreOut",
      "setMotion",
      "setPointerPassthrough",
      "setPreferences",
      "setSnoozed",
      "talk",
      "toggleDesk",
      "wordsShown",
    ]);
    expect("setEnabled" in overlayApi.companion!).toBe(false);
    expect("openExternal" in overlayApi.companion!).toBe(false);
    expect(Object.keys(overlayApi.on!).sort()).toEqual([
      "companionAppearanceInvalidated",
      "companionChatTargetChanged",
      "companionDisplayChanged",
      "companionLocaleChanged",
      "companionMotionChanged",
      "companionPointerChanged",
      "companionPositionReset",
      "companionPowerPaused",
      "companionPreferencesChanged",
      "companionStateChanged",
      "companionSummonRequested",
      "companionThemeChanged",
      "connectionsSocketClosed",
      "connectionsSocketMessage",
    ]);

    const api = createScreenPreloadApi(makeIpc(screenBootstrap));
    expect(api.companion.talk).toBeTypeOf("function");
    expect(api.on.companionChatTargetChanged).toBeTypeOf("function");
    expect("setPointerPassthrough" in api.companion).toBe(false);

    // Server-side screen-bridge enforces cross-role rejection even if renderer fabricates an IPC call.
    const ipc = createFakeIpcMain();
    const handlers: Record<string, () => unknown> = {};
    for (const actionName of DESKTOP_BRIDGE_ACTIONS_BY_NAME.keys()) {
      handlers[actionName] = () => ({ ok: true });
    }
    const bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role) => (role === "companion-overlay" ? overlayBootstrap : screenBootstrap),
      handlers: handlers as never,
    });

    const mainDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    const overlayDoc = createFakeWebContents(DESKTOP_COMPANION_OVERLAY_URL);
    const detachedDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const wrongUrlOverlayDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);

    bridge.attach(mainDoc, { role: "main", windowId: "main" });
    bridge.attach(overlayDoc, { role: "companion-overlay", windowId: "companion-overlay" });
    bridge.attach(detachedDoc, { role: "detached", windowId: "detached-1", surface: { connectionId: "home", surfaceId: "s1" } });
    bridge.attach(wrongUrlOverlayDoc, { role: "companion-overlay", windowId: "wrong-overlay" });

    // Cross-role rejections:
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: true }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.setEnabled.name, { enabled: false }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, "shell.storageSet", { entries: [{ key: "k", value: "v" }] }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, "shell.openExternal", { url: "https://example.com" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: false }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.savePosition.name, { xRatio: 0.5, yRatio: 0.5 }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(mainDoc, "shell.openExternal", { url: "file:///etc/passwd" }))
      .rejects.toThrow("bridge_rejected:invalid_args");
    await expect(ipc.invokeCall(overlayDoc, "connections.socketSend", { socketId: "sock-1", data: "hi" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(detachedDoc, "connections.socketOpen", { id: "home", kind: "events", fields: {} }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(detachedDoc, COMPANION_BRIDGE_ACTIONS.getState.name, {}))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(wrongUrlOverlayDoc, COMPANION_BRIDGE_ACTIONS.getState.name, {}))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");

    // Allowed role-scoped calls succeed:
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: false }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.savePosition.name, { xRatio: 0.8, yRatio: 0.4 }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.talk.name, { event: { type: "close" } }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.talk.name, { event: { type: "console" }, connectionId: "lab" }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(mainDoc, "shell.openExternal", { url: "https://github.com/sbluemin/fleet-harness" }))
      .resolves.toEqual({ ok: true });

    // Event audience isolation: displayChanged, appearanceInvalidated & pointerChanged reach ONLY companion-overlay; main topics never reach companion docs.
    bridge.emit("companion.displayChanged", { workArea: overlayBootstrap.workArea });
    bridge.emit("companion.appearanceInvalidated", { kind: "avatarFuzz" });
    bridge.emit("companion.pointerChanged", { inside: true, x: 400, y: 300 });
    expect(overlayDoc.sent.map((m) => m.envelope.topic)).toEqual([
      "companion.displayChanged",
      "companion.appearanceInvalidated",
      "companion.pointerChanged",
    ]);
    expect(mainDoc.sent).toHaveLength(0);

    bridge.emit("connections.changed", { all: [], homeId: "home" });
    expect(mainDoc.sent.map((m) => m.envelope.topic)).toEqual(["connections.changed"]);
    expect(overlayDoc.sent.map((m) => m.envelope.topic)).toEqual([
      "companion.displayChanged",
      "companion.appearanceInvalidated",
      "companion.pointerChanged",
    ]);

    expect(DESKTOP_BRIDGE_EVENTS["companion.stateChanged"].audience).toEqual(["main", "companion-overlay"]);
    expect(DESKTOP_BRIDGE_EVENTS["companion.appearanceInvalidated"].audience).toEqual(["companion-overlay"]);
    expect(DESKTOP_BRIDGE_EVENTS["companion.pointerChanged"].audience).toEqual(["companion-overlay"]);
    bridge.dispose();
  });

  it("delivers narrow appearance invalidation only to open companion-overlay and does not expose local commodoreGifts IPC", async () => {
    const ipc = createFakeIpcMain();
    const workArea: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
    const displays = createFakeDisplays(workArea);
    const overlays: Array<ReturnType<typeof createFakeOverlayWindow>> = [];
    const memFiles = new Map<string, string>();
    const memFs: DeviceStorageFileSystem = {
      readFileSync: (filePath: string) => {
        const content = memFiles.get(filePath);
        if (content === undefined) throw new Error("ENOENT");
        return content;
      },
      mkdirSync: () => undefined,
      writeFileSync: (filePath: string, content: string) => {
        memFiles.set(filePath, content);
      },
      renameSync: (oldPath: string, newPath: string) => {
        const content = memFiles.get(oldPath);
        if (content !== undefined) {
          memFiles.set(newPath, content);
          memFiles.delete(oldPath);
        }
      },
    };
    const deviceStorage = createDeviceStorage("/mem/device-storage.json", {
      fileSystem: memFs,
      flushDelayMs: 0,
    });

    let bridge: ScreenBridge | null = null;
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home-1",
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => createFakeScreen().win,
      showMainWindow: vi.fn(),
      getBridge: () => bridge,
    });

    const stubChrome: OwnScreenChromePorts = {
      byActionName: Object.fromEntries(
        Object.values(CHROME_BRIDGE_ACTIONS).map((spec) => [spec.name, () => ({ ok: true })]),
      ) as unknown as OwnScreenChromePorts["byActionName"],
    };

    const ownScreen = createOwnScreenController({
      platform: "darwin",
      appVersion: "1.0.0",
      initialLocale: "ko",
      deviceStorage,
      desktopState: { locale: { load: () => "ko", save: () => undefined } },
      openExternal: async () => undefined,
      getWindow: () => null,
      companion: controller,
      chrome: stubChrome,
    });

    bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role, caller) => {
        if (role === "detached") return ownScreen.getDetachedBootstrapData(caller);
        if (role === "companion-overlay") return ownScreen.getCompanionOverlayBootstrapData();
        return ownScreen.getBootstrapData();
      },
      handlers: ownScreen.handlers,
    });

    const mainDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    bridge.attach(mainDoc, { role: "main", windowId: "main" });

    controller.enter();
    const overlay = overlays[0]!;
    const overlayBootstrap = ipc.sendSyncBootstrap(overlay.webContents) as CompanionOverlayBootstrapData;
    expect("commodoreGifts" in overlayBootstrap).toBe(false);

    // Narrow appearance invalidation reaches ONLY the open overlay and is suppressed once disabled/closed.
    const beforeInvalidate = overlay.webContents.sent.length;
    controller.invalidateAppearance("avatarFuzz");
    expect(overlay.webContents.sent.slice(beforeInvalidate).map((m) => m.envelope)).toEqual([
      { topic: "companion.appearanceInvalidated", payload: { kind: "avatarFuzz" } },
    ]);

    controller.setSnoozed(true);
    const afterDisable = overlay.webContents.sent.length;
    controller.invalidateAppearance("avatarFuzz");
    expect(overlay.webContents.sent.length).toBe(afterDisable);

    controller.dispose();
    bridge.dispose();
    deviceStorage.flush();
  });

  it("applies companion navigation/window.open fence without clobbering the shared ownScreenSession permission handlers", () => {
    const setPermissionCheckHandler = vi.fn();
    const setPermissionRequestHandler = vi.fn();
    const listeners = new Map<string, (...args: unknown[]) => void>();
    const captured: {
      windowOpenHandler: ((details: { readonly url: string }) => { readonly action: string }) | null;
    } = { windowOpenHandler: null };
    const contents = {
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => listeners.set(event, listener)),
      setWindowOpenHandler: vi.fn((handler: (details: { readonly url: string }) => { readonly action: string }) => {
        captured.windowOpenHandler = handler;
      }),
      session: { setPermissionCheckHandler, setPermissionRequestHandler },
    };

    applyOwnScreenWindowPolicy(contents as unknown as WebContents, {
      role: "companion-overlay",
      installSessionPermissionHandlers: false,
    });

    expect(setPermissionCheckHandler).not.toHaveBeenCalled();
    expect(setPermissionRequestHandler).not.toHaveBeenCalled();
    expect(captured.windowOpenHandler).not.toBeNull();
    expect(captured.windowOpenHandler?.({ url: "https://example.com" })).toEqual({ action: "deny" });

    const navToChat = { preventDefault: vi.fn() };
    listeners.get("will-navigate")?.(navToChat, DESKTOP_SCREEN_ENTRY_URL);
    expect(navToChat.preventDefault).toHaveBeenCalledOnce();

    const navToOverlay = { preventDefault: vi.fn() };
    listeners.get("will-navigate")?.(navToOverlay, DESKTOP_COMPANION_OVERLAY_URL);
    expect(navToOverlay.preventDefault).not.toHaveBeenCalled();
  });

  it("auto-enters companion on main window close-to-hide when enabled and supports tray toggle and multi-monitor/position persistence", () => {
    let saved: CompanionPrefs = { enabled: true };
    const store: CompanionStateStore = {
      load: () => saved,
      save: (next) => { saved = next; },
    };
    const primaryWorkArea: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
    const secondaryWorkArea: CompanionWorkArea = { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
    const displaysList = [
      { id: 1, label: "Built-in", primary: true, workArea: primaryWorkArea },
      { id: 2, label: "External", primary: false, workArea: secondaryWorkArea },
    ];
    let displayListener: (() => void) | null = null;
    const displays: CompanionDisplaySource = {
      getPrimaryWorkArea: () => primaryWorkArea,
      getAllDisplays: () => displaysList,
      getDisplayMatching: (bounds) => (bounds.x >= 1440 ? displaysList[1]! : displaysList[0]!),
      subscribe: (listener) => {
        displayListener = listener;
        return () => { displayListener = null; };
      },
    };
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const hideMain = vi.fn();
    const showMain = vi.fn();
    const stateChangeSpy = vi.fn();
    const controller = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "light",
      initialHomeConnectionId: "home-1",
      displays,
      getMainWindowBounds: () => ({ x: 1600, y: 100, width: 1200, height: 800 }),
      createOverlayWindow: (wa) => {
        const fake = createFakeOverlayWindow(wa);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => createFakeScreen().win,
      showMainWindow: showMain,
      getBridge: () => null,
      onStateChanged: stateChangeSpy,
    });

    // The overlay remains available on the chosen display when the window closes.
    controller.start();
    let closeHandler: ((event: { preventDefault(): void }) => void) | undefined;
    const mainWin = {
      base: { on: vi.fn((ev: string, fn: typeof closeHandler) => { if (ev === "close") closeHandler = fn; }) },
      isDestroyed: () => false,
      show: vi.fn(),
      focus: vi.fn(),
      hide: vi.fn(),
    };
    const lifecycle = createDesktopLifecycle(
      { on: vi.fn(), quit: vi.fn() } as never,
      async () => mainWin as never,
      async () => undefined,
      { onReveal: () => controller.revealScreen() },
    );
    lifecycle.attachWindow(mainWin as never);
    closeHandler?.({ preventDefault: vi.fn() });
    expect(mainWin.hide).toHaveBeenCalledOnce();
    expect(controller.getState().overlayVisible).toBe(true);
    expect(overlays[0]?.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1080 });

    // P3: save the Admiral position and confirm it round-trips in bootstrap & store.
    controller.savePosition({ xRatio: 0.92, yRatio: 0.45 });
    expect(controller.getOverlayBootstrapData().position).toEqual({ xRatio: 0.92, yRatio: 0.45 });

    // V1 + fix 3: the page paints the card, so it is told the light theme before its first frame and follows the dark switch.
    controller.talk({ event: { type: "console" }, anchor: { x: 400, y: 300 } });
    expect(controller.getOverlayBootstrapData().theme).toBe("light");
    controller.setTheme("dark");
    expect(controller.getOverlayBootstrapData().theme).toBe("dark");

    // P3: explicit monitor switch updates overlay bounds and persists displayId.
    controller.selectDisplay(1);
    expect(overlays[0]?.getBounds()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(saved.displayId).toBe(1);
    expect(displayListener).not.toBeNull();

    // Carrying the Admiral across moves the window but only the drop decides: it outranks the menu's choice and is remembered.
    controller.dragToDisplay(2);
    expect(overlays[0]?.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1080 });
    expect(saved.displayId).toBe(1);
    controller.savePosition({ xRatio: 0.5, yRatio: 0.5, anchor: { x: 960, y: 540, actorSize: 40 } });
    expect(saved).toMatchObject({ displayId: 2, position: { xRatio: 0.5, yRatio: 0.5 } });
    expect(saved.position).not.toHaveProperty("anchor");

    // D1: tray builds always-on Admiral menu items without legacy enable/switch-mode items.
    const trayTemplates: unknown[] = [];
    const fakeMenu = { buildFromTemplate: vi.fn((tpl: unknown) => { trayTemplates.push(tpl); return tpl; }) };
    const fakeTray = { setContextMenu: vi.fn() };
    configureTray(fakeTray as never, fakeMenu as never, {
      show: vi.fn(),
      quit: vi.fn(),
      diagnostics: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      actualSize: vi.fn(),
      reloadConsole: vi.fn(),
      consoleReady: () => true,
      updates: { enabled: () => false, stage: () => "idle", version: () => null, check: vi.fn(), download: vi.fn(), restart: vi.fn() },
      companion: {
        isSnoozed: () => controller.getState().snoozed === true,
        toggleSnoozed: () => { controller.toggleSnoozed(); },
        listDisplays: () => controller.listDisplays(),
        selectDisplay: (id) => { controller.selectDisplay(id); },
      },
    });
    const labels = (trayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
    expect(labels).not.toContain("Desktop Companion");
    expect(labels).not.toContain("Return to Fleet Console");
    expect(labels).toContain("Return Admiral to console");
    expect(labels).toContain("Switch Display");

    controller.setSnoozed(true);
    expect(controller.getState().snoozed).toBe(true);
    expect(controller.getState().overlayVisible).toBe(false);

    controller.dispose();
  });

  it("clears hover on open/switch/close, activates macOS OS focus, permits screen clipboard write, localizes ko menus, and manages F1 global shortcut", async () => {
    const desktop: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };

    // D3 clipboard permission: ownScreenSession allows clipboard-sanitized-write for the screen while denying companion-overlay.
    type PermissionCheckFn = (
      wc: WebContents | null,
      permission: string,
      origin: string,
      details: { readonly requestingUrl?: string; readonly isMainFrame?: boolean },
    ) => boolean;
    const capturedCheck: { fn: PermissionCheckFn | null } = { fn: null };
    const mainWc = {
      on: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      session: {
        setPermissionCheckHandler: vi.fn((fn: PermissionCheckFn) => { capturedCheck.fn = fn; }),
        setPermissionRequestHandler: vi.fn(),
      },
    } as unknown as WebContents;
    const overlayWc = {} as WebContents;
    applyOwnScreenWindowPolicy(mainWc, {
      role: "main",
    });
    expect(capturedCheck.fn?.(mainWc, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: DESKTOP_SCREEN_ENTRY_URL, isMainFrame: true })).toBe(true);
    expect(capturedCheck.fn?.(overlayWc, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: DESKTOP_COMPANION_OVERLAY_URL, isMainFrame: true })).toBe(false);

    // D3 macOS focus + F1 globalShortcut + P2 hover cleanup + P3 ko menu localization.
    const registered = new Map<string, () => void>();
    const showMain = vi.fn();
    const emitted: Array<{ topic: string; payload: unknown }> = [];
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
      emitTopic: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ScreenBridge;
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeScreen>[] = [];
    let saved: CompanionPrefs = { enabled: true };
    const controller = createCompanionController({
      platform: "darwin",
      store: { load: () => saved, save: (next) => { saved = next; } },
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home-1",
      displays: { getPrimaryWorkArea: () => desktop, subscribe: () => () => undefined },
      globalShortcut: {
        register: (accel, cb) => {
          if (accel === "CommandOrControl+Shift+Space") return false;
          registered.set(accel, cb);
          return true;
        },
        unregister: (accel) => { registered.delete(accel); },
      },
      createOverlayWindow: (wa) => {
        const fake = createFakeOverlayWindow(wa);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => {
        const fake = createFakeScreen();
        chats.push(fake);
        return fake.win;
      },
      showMainWindow: showMain,
      getBridge: () => fakeBridge,
    });

    expect(controller.getShortcut()).toEqual({ enabled: true, accelerator: "Alt+Shift+M", status: "registered" });
    controller.enter();
    overlays[0]!.webContents.emit("did-finish-load");

    // Global shortcut triggers summonRequested on overlay.
    registered.get("Alt+Shift+M")?.();
    expect(emitted.some((e) => e.topic === "companion.summonRequested")).toBe(true);

    // Opening the chat activates macOS app focus and clears hover nameplate.
    controller.talk({ event: { type: "console" }, anchor: { x: 60, y: 540 } });
    expect(emitted.some((e) => e.topic === "companion.pointerChanged" && (e.payload as { inside: boolean }).inside === false)).toBe(true);

    // Pressing global shortcut again toggles chat closed while keeping overlay visible (no macOS app.hide()).
    registered.get("Alt+Shift+M")?.();
    expect(controller.getState().chatOpen).toBe(false);
    expect(chats[0]!.live.isVisible()).toBe(false);
    expect(overlays[0]!.win.isVisible()).toBe(true);

    // Planning from the tray opens the chat beside the Admiral in planning mode, and never toggles it closed.
    emitted.length = 0;
    controller.openPlanning();
    expect(emitted).toContainEqual({ topic: "companion.summonRequested", payload: { openMode: "plan" } });
    controller.talk({ event: { type: "chat", mode: "plan" }, anchor: { x: 60, y: 540 } });
    controller.openPlanning();
    expect(controller.getState().chatOpen).toBe(true);
    controller.talk({ event: { type: "close" } });

    // Conflict reporting + D1 objectiveId forwarding.
    const conflictSnap = controller.setShortcut({ accelerator: "CommandOrControl+Shift+Space" });
    expect(conflictSnap.shortcut?.status).toBe("conflict");
    controller.openMainWindow({ commodoreId: "comm-1", objectiveId: "obj-42" });
    expect(showMain).toHaveBeenCalledWith("comm-1", "obj-42");
    // 컴패니언 「모델에서 담기」 — 메인 창에 세울 화면(모델 페이지·탭)이 그대로 실린다.
    controller.openMainWindow({ surface: "models", section: "pool" });
    expect(showMain).toHaveBeenLastCalledWith(undefined, undefined, undefined, { surface: "models", section: "pool" });
    controller.openMainWindow({ surface: "models" });
    expect(showMain).toHaveBeenLastCalledWith(undefined, undefined, undefined, { surface: "models" });

    // Opening the main window keeps the companion chat window and its draft intact.
    const target = { commodoreId: "comm-1", connectionId: "home-1" };
    controller.talk({ event: { type: "console" }, connectionId: "home-1" });
    await controller.openMainWindow({ ...target, askId: "a_pending" });
    expect(showMain).toHaveBeenLastCalledWith("comm-1", undefined, "home-1", undefined, "a_pending");
    controller.setMainWindowVisible(true);
    expect(chats[0]!.live.isDestroyed()).toBe(false);
    expect(chats[0]!.live.isVisible()).toBe(true);
    controller.talk({ event: { type: "console" }, connectionId: "home-1" });
    expect(chats).toHaveLength(1);

    // 질문 없이 돌아가거나(태스크포스·Dock) 채팅을 먼저 닫아도 쓰던 글이 든 창은 남고, 종료할 때만 없어진다.
    const taskforceId = "f2878677-5f2f-4c08-859f-06731367fe32";
    await controller.openMainWindow({ connectionId: "home-1", surface: "taskforce", taskforceId });
    expect(showMain).toHaveBeenLastCalledWith(undefined, undefined, "home-1", { surface: "taskforce", taskforceId });
    controller.setMainWindowVisible(true);
    controller.talk({ event: { type: "console" }, connectionId: "home-1" });
    controller.talk({ event: { type: "close" } });
    controller.setMainWindowVisible(true);
    expect(chats).toHaveLength(1);
    expect(chats[0]!.live.isDestroyed()).toBe(false);

    // 렌더러가 죽으면 같은 창의 새 문서에 채팅을 복원한다.
    controller.talk({ event: { type: "console" }, connectionId: "home-1" });
    chats[0]!.webContents.emit("render-process-gone");
    expect(controller.getState().chatOpen).toBe(false);
    controller.talk({ event: { type: "console" }, connectionId: "home-1" });
    expect(chats).toHaveLength(1);

    // P3 Korean tray menu labels (always-on, Hide Admiral always available).
    const koTrayTemplates: unknown[] = [];
    configureTray(
      { setContextMenu: vi.fn() } as never,
      { buildFromTemplate: vi.fn((tpl: unknown) => { koTrayTemplates.push(tpl); return {}; }) } as never,
      {
        show: vi.fn(),
        quit: vi.fn(),
        diagnostics: vi.fn(),
        zoomIn: vi.fn(),
        zoomOut: vi.fn(),
        actualSize: vi.fn(),
        reloadConsole: vi.fn(),
        consoleReady: () => true,
        getLocale: () => "ko",
        updates: { enabled: () => false, stage: () => "idle", version: () => null, check: vi.fn(), download: vi.fn(), restart: vi.fn() },
        companion: {
          isSnoozed: () => false,
          toggleSnoozed: vi.fn(),
          summonChat: vi.fn(),
        },
      },
    );
    const koLabels = (koTrayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
    expect(koLabels).not.toContain("데스크톱 컴패니언");
    expect(koLabels).not.toContain("Fleet Console로 돌아가기");
    expect(koLabels).toContain("제독 바탕화면에서 넣기");
    expect(koLabels).toContain("제독 채팅 열기/닫기");

    controller.dispose();
    expect(registered.size).toBe(0);
  });

  it("enforces multi-connection allowlist routing, macOS frontmost focus restore without app.hide, summon fallback, and snooze/reset controls", async () => {
    vi.useFakeTimers();
    try {
      const desktop: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
      const emitted: Array<{ topic: string; payload: unknown }> = [];
      const fakeBridge = {
        attach: vi.fn(() => () => undefined),
        emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
        emitTopic: vi.fn(),
        dispose: vi.fn(),
      } as unknown as ScreenBridge;
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeScreen>[] = [];
      const captureFrontmostApp = vi.fn<() => number | null>(() => 777);
      const restoreFrontmostApp = vi.fn();
      const showMain = vi.fn();
      let saved: CompanionPrefs = { enabled: true };
      const controller = createCompanionController({
        platform: "darwin",
        store: { load: () => saved, save: (next) => { saved = next; } },
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        initialConnections: [
          { id: "home", kind: "home", label: "macOS 로컬" },
          { id: "remote-1", kind: "remote", label: "Build Server" },
          { id: "wsl-ubuntu", kind: "wsl", label: "Ubuntu WSL" },
        ],
        displays: { getPrimaryWorkArea: () => desktop, subscribe: () => () => undefined },
        captureFrontmostApp,
        restoreFrontmostApp,
        createOverlayWindow: (wa) => {
          const fake = createFakeOverlayWindow(wa);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => {
          const fake = createFakeScreen();
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: showMain,
        getBridge: () => fakeBridge,
      });

      // H1: bootstrap exposes allowed connections without secrets; disallowed connectionId is rejected.
      expect(controller.getOverlayBootstrapData().connections).toEqual([
        { id: "home", kind: "home", label: "macOS 로컬" },
        { id: "remote-1", kind: "remote", label: "Build Server" },
        { id: "wsl-ubuntu", kind: "wsl", label: "Ubuntu WSL" },
      ]);

      controller.enter();
      overlays[0]!.webContents.emit("did-finish-load");

      // Disallowed connectionId must be ignored.
      controller.talk({ event: { type: "console" }, connectionId: "rogue-conn" });
      expect(controller.getState().chatOpen).toBe(false);
      controller.talk({ event: { type: "console" }, connectionId: machineConnectionId("rogue-conn", "m1") });
      expect(controller.getState().chatOpen).toBe(false);
      // A machine goes with the paired server it is reached through.
      controller.talk({ event: { type: "console" }, connectionId: machineConnectionId("remote-1", "m1") });
      expect(controller.getState()).toMatchObject({ chatOpen: true, chatConnectionId: machineConnectionId("remote-1", "m1") });
      controller.talk({ event: { type: "close" } });
      captureFrontmostApp.mockClear();
      restoreFrontmostApp.mockClear();

      // The shortcut opens the home Admiral even when the overlay never answers.
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(700);
      expect(controller.getState()).toMatchObject({ chatOpen: true, chatConnectionId: "home" });

      // P1 macOS focus restore on chat close keeps overlay visible and restores captured external PID.
      expect(captureFrontmostApp).toHaveBeenCalledTimes(1);
      controller.talk({ event: { type: "close" } });
      expect(restoreFrontmostApp).toHaveBeenCalledWith(777);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      // A native prompt borrows focus; switching to another app dismisses quick input without reactivating PID 777.
      controller.talk({ event: { type: "press" } });
      await controller.withNativeDialogFocusGuard(async () => {
        chats[0]!.emit("blur");
        expect(controller.getState().chatOpen).toBe(true);
      });
      chats[0]!.emit("blur");
      expect(chats[0]!.live.isVisible()).toBe(false);
      expect(controller.getState()).toMatchObject({ chatOpen: false, chatConnectionId: null, overlayVisible: true });
      expect(restoreFrontmostApp).toHaveBeenCalledTimes(1);

      // P1 macOS mouse-click sequence: hover (passthrough -> false) pre-captures external PID 888
      // before mouseDown activates Fleet (so talk sees null), and closing still restores 888.
      captureFrontmostApp.mockReturnValueOnce(888).mockReturnValueOnce(null);
      controller.setPointerPassthrough(false);
      controller.talk({
        event: { type: "console" },
        connectionId: "home",
        anchor: { x: 200, y: 500 },
      });
      controller.talk({ event: { type: "close" } });
      expect(restoreFrontmostApp).toHaveBeenLastCalledWith(888);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      // H1 remote select + openAsk + openMainWindow forwards connectionId, and openMainWindow clears focus restore.
      controller.talk({
        event: { type: "console" },
        connectionId: "wsl-ubuntu",
        anchor: { x: 60, y: 540 },
      });
      expect(controller.getChatTarget().connectionId).toBe("wsl-ubuntu");
      controller.openMainWindow({ connectionId: "wsl-ubuntu", commodoreId: "comm-wsl-1", objectiveId: "obj-9" });
      expect(showMain).toHaveBeenCalledWith("comm-wsl-1", "obj-9", "wsl-ubuntu");
      // Empty openMainWindow({}) brings back the main window's last server/screen without forcing chatConnectionId.
      showMain.mockClear();
      controller.openMainWindow({});
      expect(showMain).toHaveBeenCalledWith();

      controller.savePosition({ xRatio: 0.2, yRatio: 0.3 });
      expect(saved.position).toEqual({ xRatio: 0.2, yRatio: 0.3 });

      // F1 snooze hides overlay while preserving enabled state, and a reset clears the saved position.
      const snoozedSnap = controller.setSnoozed(true);
      expect(snoozedSnap.enabled).toBe(true);
      expect(snoozedSnap.snoozed).toBe(true);
      expect(snoozedSnap.overlayVisible).toBe(false);
      expect(snoozedSnap.chatOpen).toBe(true);
      controller.talk({ event: { type: "close" } });
      expect(overlays[0]!.win.isVisible()).toBe(false);
      controller.setSnoozed(false);
      controller.resetPosition();
      expect(saved.position).toBeUndefined();
      expect(emitted.some((e) => e.topic === "companion.positionReset")).toBe(true);

      // A lifecycle reveal returns to the last screen server even after a quick input on the home Admiral.
      controller.talk({ event: { type: "console" }, connectionId: "remote-1" });
      controller.closeScreen();
      controller.talk({ event: { type: "press" } });
      expect(controller.getChatTarget().connectionId).toBe("home");
      controller.closeScreen();
      controller.revealScreen();
      expect(controller.getChatTarget().connectionId).toBe("remote-1");
      controller.closeScreen();
      controller.setConnections([{ id: "home", kind: "home", label: "macOS 로컬" }]);
      controller.revealScreen();
      expect(controller.getChatTarget().connectionId).toBe("home");
      controller.closeScreen();

      // Phase 4: setPreferences persists & emits preferencesChanged.
      const prefSnap = controller.setPreferences({ motionMode: "lively" });
      expect(prefSnap.preferences).toEqual({ actorSize: "auto", motionMode: "lively", hideOnFullScreen: true, stillOnBattery: false });
      expect(saved.preferences).toEqual(prefSnap.preferences);
      expect(emitted.some((e) => e.topic === "companion.preferencesChanged")).toBe(true);

      // Phase 4 P1(fix 6): async captureFrontmostApp records external PID without blocking and restores on close.
      controller.setPointerPassthrough(true);
      captureFrontmostApp.mockReturnValueOnce(Promise.resolve(999) as unknown as number).mockReturnValueOnce(null);
      controller.setPointerPassthrough(false);
      await Promise.resolve();
      await Promise.resolve();
      controller.talk({
        event: { type: "console" },
        connectionId: "home",
        anchor: { x: 240, y: 500 },
      });
      controller.talk({ event: { type: "close" } });
      expect(restoreFrontmostApp).toHaveBeenLastCalledWith(999);

      // Phase 4 P3(fix 8): macOS Korean menu uses localized Edit & Quit labels (no English Edit/Quit mix) and exposes preferences.
      const macTemplates: unknown[] = [];
      const FakeMenu = {
        buildFromTemplate: vi.fn((template: unknown) => {
          macTemplates.push(template);
          return { template };
        }),
        setApplicationMenu: vi.fn(),
      } as unknown as Parameters<typeof installApplicationMenu>[0];
      installApplicationMenu(
        FakeMenu,
        {
          show: vi.fn(),
          quit: vi.fn(),
          diagnostics: vi.fn(),
          zoomIn: vi.fn(),
          zoomOut: vi.fn(),
          actualSize: vi.fn(),
          reloadConsole: vi.fn(),
          consoleReady: () => true,
          getLocale: () => "ko",
          updates: { enabled: () => false, stage: () => "idle", version: () => null, check: vi.fn(), download: vi.fn(), restart: vi.fn() },
          companion: {
            isSnoozed: () => false,
            toggleSnoozed: vi.fn(),
            getPreferences: () => prefSnap.preferences!,
            setPreferences: vi.fn(),
            getMotion: () => "default",
            setMotion: vi.fn(),
            getLocale: () => "ko",
          },
        },
        "darwin",
      );
      const topMenus = macTemplates[0] as Array<{ label?: string; role?: string; submenu?: Array<{ label?: string; role?: string }> }>;
      expect(topMenus.some((m) => m.label === "편집")).toBe(true);
      expect(topMenus.some((m) => m.role === "editMenu")).toBe(false);
      const appSub = topMenus[0]?.submenu ?? [];
      expect(appSub.some((item) => item.label === "Fleet Console 종료")).toBe(true);
      expect(appSub.some((item) => item.label === "돌아다니기")).toBe(true);
      expect(appSub.some((item) => item.label === "움직임")).toBe(true);
      expect(appSub.some((item) => item.label === "제독 바탕화면에서 넣기")).toBe(true);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports phase 5 power/battery/fullscreen controls, native dialog focus guard, display lists, and locale home label sync", async () => {
    vi.useFakeTimers();
    try {
      const display1: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
      const display2: CompanionWorkArea = { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
      let cursorReads = 0;
      let pointerPressed = false;
      const emitted: Array<{ topic: string; payload: unknown }> = [];
      const fakeBridge = {
        attach: vi.fn(() => () => undefined),
        emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
        emitTopic: vi.fn(),
        dispose: vi.fn(),
      } as unknown as ScreenBridge;
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeScreen>[] = [];
      let saved: CompanionPrefs = { enabled: true };
      const controller = createCompanionController({
        platform: "darwin",
        isPointerPressed: () => pointerPressed,
        store: { load: () => saved, save: (next) => { saved = next; } },
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: {
          getPrimaryWorkArea: () => display1,
          getAllDisplays: () => [
            { id: 1, label: "Built-in", primary: true, workArea: display1 },
            { id: 2, label: "Studio", primary: false, workArea: display2 },
          ],
          getCursorScreenPoint: () => {
            cursorReads += 1;
            return { x: 200, y: 300 };
          },
          subscribe: () => () => undefined,
        },
        createOverlayWindow: (wa) => {
          const fake = createFakeOverlayWindow(wa);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => {
          const fake = createFakeScreen();
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: vi.fn(),
        getBridge: () => fakeBridge,
      });

      controller.enter();
      controller.talk({
        event: { type: "console" },
        anchor: { x: 200, y: 200 },
      });
      expect(chats.length).toBe(1);
      expect(chats[0]!.live.isVisible()).toBe(true);
      expect(controller.getState().chatOpen).toBe(true);

      // P1: setBackgroundThrottling symmetric restore on close/reopen.
      controller.talk({ event: { type: "close" } });
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
      controller.talk({
        event: { type: "console" },
        anchor: { x: 200, y: 200 },
      });
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);

      controller.setPreferences({ hideOnFullScreen: false });
      // Chat is an ordinary window that can go behind other apps. Quick input stays above them.
      const { panel, console: consoleWindow } = chats[0]!.win;
      expect(consoleWindow.setAlwaysOnTop).not.toHaveBeenCalled();
      expect(panel.setAlwaysOnTop).toHaveBeenLastCalledWith(true, "floating");
      expect(panel.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

      // Coming back from another app asks the screen to put the cursor in the message box.
      const returned = () => controller.getChatTarget().returned ?? 0;
      chats[0]!.emit("blur");
      expect(controller.getState().chatOpen).toBe(true);
      controller.notifyMainWindowFocused();
      expect(returned()).toBe(1);
      controller.notifyMainWindowFocused();
      expect(returned()).toBe(1);
      // A press inside the window decides the focus itself.
      chats[0]!.emit("blur");
      pointerPressed = true;
      controller.notifyMainWindowFocused();
      expect(returned()).toBe(1);

      // The shortcut brings a chat that another app covers to the front. Only a focused chat closes.
      const isFocused = vi.spyOn(chats[0]!.win.console, "isFocused").mockReturnValue(false);
      controller.summonChat();
      expect(controller.getState().chatOpen).toBe(true);
      expect(chats[0]!.focusCalls).toHaveBeenCalled();
      isFocused.mockRestore();
      controller.summonChat();
      expect(controller.getState().chatOpen).toBe(false);
      controller.talk({ event: { type: "press" } });
      expect([consoleWindow.isVisible(), panel.isVisible()]).toEqual([false, true]);
      controller.talk({ event: { type: "console" } });
      expect([consoleWindow.isVisible(), panel.isVisible()]).toEqual([true, false]);

      // P1: setPowerPaused stops macOS pointer polling & emits companion.powerPaused; resume restarts polling.
      overlays[0]!.webContents.emit("did-finish-load");
      const readsBeforePause = cursorReads;
      controller.setPowerPaused(true);
      expect(controller.getState().paused).toBe(true);
      expect(controller.getOverlayBootstrapData().paused).toBe(true);
      expect(emitted.some((e) => e.topic === "companion.powerPaused" && (e.payload as { paused: boolean }).paused === true)).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(cursorReads).toBe(readsBeforePause);
      controller.setPowerPaused(false);
      await vi.advanceTimersByTimeAsync(100);
      expect(cursorReads).toBeGreaterThan(readsBeforePause);

      // P1: stillOnBattery switches effective motionMode to "still" on battery and restores on AC without corrupting saved prefs.
      controller.setPreferences({ motionMode: "lively", stillOnBattery: true });
      expect(saved.preferences?.motionMode).toBe("lively");
      controller.setOnBattery(true);
      expect(controller.getPreferences().motionMode).toBe("still");
      expect(controller.getOverlayBootstrapData().preferences?.motionMode).toBe("still");
      expect(saved.preferences?.motionMode).toBe("lively");
      controller.setOnBattery(false);
      expect(controller.getPreferences().motionMode).toBe("lively");

      // P1/P2: displays list is included in state, bootstrap, and displayChanged.
      expect(controller.getState().displays).toHaveLength(2);
      expect(controller.getOverlayBootstrapData().displays).toHaveLength(2);
      controller.selectDisplay(2);
      expect(
        emitted.some(
          (e) =>
            e.topic === "companion.displayChanged"
            && Array.isArray((e.payload as { displays?: unknown[] }).displays)
            && (e.payload as { displays?: Array<{ id: number; active: boolean }> }).displays?.some((d) => d.id === 2 && d.active),
        ),
      ).toBe(true);

      // P2: withNativeDialogFocusGuard lowers alwaysOnTop during OS dialog and restores afterwards.
      const setAlwaysOnTopSpy = chats[0]!.win.panel.setAlwaysOnTop as ReturnType<typeof vi.fn>;
      setAlwaysOnTopSpy.mockClear();
      await controller.withNativeDialogFocusGuard(async () => {
        expect(setAlwaysOnTopSpy).toHaveBeenCalledWith(false);
      });
      expect(setAlwaysOnTopSpy).toHaveBeenLastCalledWith(true, "floating");

      // P2: connection-registry home label updates on en -> ko -> en locale switch without touching custom labels.
      const registry = createConnectionRegistry({ initialLocale: "en" });
      registry.registerHome({ origin: "http://127.0.0.1:4100" });
      expect(registry.get("home")?.label).toBe("This computer");
      registry.setLocale("ko");
      expect(registry.get("home")?.label).toBe("이 컴퓨터");
      registry.setLocale("en");
      expect(registry.get("home")?.label).toBe("This computer");

      // P1: tray/app menu exposes the preference checkboxes in Korean.
      const koTrayTemplates: unknown[] = [];
      configureTray(
        { setContextMenu: vi.fn() } as never,
        { buildFromTemplate: vi.fn((tpl: unknown) => { koTrayTemplates.push(tpl); return {}; }) } as never,
        {
          show: vi.fn(),
          quit: vi.fn(),
          diagnostics: vi.fn(),
          zoomIn: vi.fn(),
          zoomOut: vi.fn(),
          actualSize: vi.fn(),
          reloadConsole: vi.fn(),
          consoleReady: () => true,
          getLocale: () => "ko",
          updates: { enabled: () => false, stage: () => "idle", version: () => null, check: vi.fn(), download: vi.fn(), restart: vi.fn() },
          companion: {
            isSnoozed: () => false,
            toggleSnoozed: vi.fn(),
            getPreferences: () => controller.getPreferences(),
            setPreferences: vi.fn(),
          },
        },
      );
      const trayLabels = (koTrayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
      expect(trayLabels).toContain("전체 화면에서 숨기기");
      expect(trayLabels).toContain("배터리 사용 시 멈춤");

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("syncs managed WSL connections into companion state across stopped -> running -> stopped transitions", async () => {
    const registry = createConnectionRegistry({ initialLocale: "ko" });
    registry.registerHome({ origin: "http://127.0.0.1:4100" });
    const remoteEntry = registry.upsertRemote({
      origin: "https://remote.example:4443",
      hostname: "remote.example",
      port: 4443,
      label: "Mac Mini",
      fingerprint: "A".repeat(64),
      approved: true,
    }).connection;

    // Real WslConsoleManager.list() exposes bare UUID WslConsoleRecord.id (no "wsl:" prefix).
    const wslRecordId = "39556e8e-26a6-4aaf-8971-544b9a345e36";
    let wslViews: ManagedWslTargetSnapshot[] = [
      {
        key: wslRecordId,
        label: "Ubuntu-26.04",
        origin: null,
        state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
      },
    ];

    const emitted: Array<{ topic: string; payload: unknown }> = [];
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
      emitTopic: vi.fn(),
      dispose: vi.fn(),
    } as unknown as ScreenBridge;

    let controllerRef: ReturnType<typeof createCompanionController> | null = null;
    const managedLifecycle = createManagedLifecycleBridge({
      registry,
      managedWsl: {
        list: async () => wslViews,
        run: async () => null,
        takeOver: async () => { throw new Error("wsl_unavailable"); },
        maintenance: async () => { throw new Error("wsl_unavailable"); },
        remove: async () => false,
      },
      emitWake: () => undefined,
      emitManagedTargetsChanged: () => {
        controllerRef?.setConnections(toCompanionConnections(registry, managedLifecycle.cachedDetails));
      },
      emitManagedDetailsChanged: () => {
        controllerRef?.setConnections(toCompanionConnections(registry, managedLifecycle.cachedDetails));
      },
    });

    const controller = createCompanionController({
      platform: "win32",
      store: { load: () => ({ enabled: true }), save: () => undefined },
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      initialConnections: toCompanionConnections(registry, managedLifecycle.cachedDetails),
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => createFakeScreen().win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    controllerRef = controller;

    const observedDuringRegistrySubscribe: Array<string | null | undefined> = [];
    const unsub = registry.subscribe(() => {
      const wslEntry = registry.findByManagedKey(wslRecordId);
      if (wslEntry) {
        observedDuringRegistrySubscribe.push(managedLifecycle.cachedDetails(wslEntry.id)?.lifecycle);
      }
      controller.setConnections(toCompanionConnections(registry, managedLifecycle.cachedDetails));
    });

    // 1. Initial stopped WSL target is registered in registry but excluded from companion connections.
    await managedLifecycle.syncManagedWsl();
    const wslId = registry.findByManagedKey(wslRecordId)?.id;
    expect(wslId).toBe(`wsl-${wslRecordId}`);
    expect(controller.getState().connections).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
    ]);

    // 2. stopped -> running transition: bare-UUID managedKey classifies as kind "wsl" (with and without cachedDetails).
    wslViews = [
      {
        key: wslRecordId,
        label: "Ubuntu-26.04",
        origin: "http://127.0.0.1:4299",
        state: { management: "this-desktop", lifecycle: "running", identityProven: true },
      },
    ];
    observedDuringRegistrySubscribe.length = 0;
    await managedLifecycle.syncManagedWsl();
    expect(observedDuringRegistrySubscribe.every((lc) => lc !== "stopped")).toBe(true);
    expect(controller.getState().connections).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04", fleetId: "home" },
    ]);
    expect(controller.getOverlayBootstrapData().connections).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04", fleetId: "home" },
    ]);
    expect(toCompanionConnections(registry)).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04", fleetId: "home" },
    ]);

    // 3. running -> stopped transition: WSL connection is removed from companion connections.
    wslViews = [
      {
        key: wslRecordId,
        label: "Ubuntu-26.04",
        origin: null,
        state: { management: "this-desktop", lifecycle: "stopped", identityProven: false },
      },
    ];
    await managedLifecycle.syncManagedWsl();
    expect(controller.getState().connections).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
    ]);

    unsub();
    managedLifecycle.dispose();
    controller.dispose();
  });

  it("Phase 6 P1/P2/D1/D2/V1: captures macOS frontmost PID before focusing the chat, monitors Win11 full-screen hide/restore, and handles batteryStillActive override", async () => {
    // 1. P1: macOS async captureFrontmostApp completes before the chat takes focus and restores on close
    const order: string[] = [];
    let resolveCapture: ((pid: number | null) => void) | null = null;
    const restoredPids: number[] = [];
    const emitted: Array<{ topic: string; payload: unknown }> = [];
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn((topic: string, payload: unknown) => {
        emitted.push({ topic, payload });
      }),
    } as unknown as ScreenBridge;

    let savedPrefs: CompanionPrefs = { enabled: true };
    const store: CompanionStateStore = {
      load: () => savedPrefs,
      save: (next) => { savedPrefs = next; },
    };

    const macChat = createFakeScreen();
    for (const { focusCalls } of [macChat.console, macChat.panel]) focusCalls.mockImplementation(() => { order.push("focus"); });
    const macController = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => macChat.win,
      showMainWindow: vi.fn(),
      captureFrontmostApp: () => new Promise<number | null>((resolve) => {
        order.push("captureStart");
        resolveCapture = resolve;
      }),
      restoreFrontmostApp: (pid) => { restoredPids.push(pid); },
      frontmostCaptureTimeoutMs: 200,
      getBridge: () => fakeBridge,
    });

    macController.enter();
    macController.talk({
      event: { type: "console" },
      anchor: { x: 200, y: 200 },
    });
    expect(order).toEqual(["captureStart"]);
    expect(macController.getChatTarget().seat).toBeUndefined();
    resolveCapture!(4242);
    await vi.waitFor(() => expect(order).toEqual(["captureStart", "focus"]));
    expect(macController.getState()).toMatchObject({ chatOpen: true, overlayVisible: true, admiralAway: true });
    macController.talk({ event: { type: "close" } });
    expect(restoredPids).toEqual([4242]);

    // A quick panel can load and draw while the previous app still owns the keyboard.
    order.length = 0;
    macController.talk({ event: { type: "press" } });
    macChat.webContents.emit("did-finish-load");
    macController.setQuickSize({ height: 80, top: 0, right: 0, bottom: 0, left: 0, drawn: true });
    await new Promise((r) => setTimeout(r, 40));
    expect(order).toEqual(["captureStart"]);
    expect(macChat.live.setOpacity).toHaveBeenLastCalledWith(0);
    resolveCapture!(4242);
    await vi.waitFor(() => expect(macChat.live.setOpacity).toHaveBeenLastCalledWith(1));
    expect(order).toEqual(["captureStart", "focus"]);

    // 2. P2: batteryStillActive forced state + direct calm/lively click override + AC reset
    macController.setPreferences({ motionMode: "calm", stillOnBattery: true });
    macController.setOnBattery(true);
    expect(macController.getState().batteryStillActive).toBe(true);
    expect(macController.getOverlayBootstrapData().batteryStillActive).toBe(true);
    expect(macController.getPreferences().motionMode).toBe("still");

    // Clicking "calm" directly while forced still overrides batteryStillActive even though stored motionMode was already "calm"
    macController.setPreferences({ motionMode: "calm" });
    expect(macController.getState().batteryStillActive).toBe(false);
    expect(macController.getPreferences().motionMode).toBe("calm");

    // Returning to AC and back to battery re-enables batteryStillActive
    macController.setOnBattery(false);
    macController.setOnBattery(true);
    expect(macController.getState().batteryStillActive).toBe(true);
    expect(macController.getPreferences().motionMode).toBe("still");
    macController.dispose();

    // 3. P2: Win11 hideOnFullScreen polls, hides on full-screen, restores on exit, and stops detector on disable/dispose
    let winFullScreen = true;
    let winChat: ReturnType<typeof createFakeScreen> | null = null;
    let winPrefs: CompanionPrefs = { enabled: true };
    const winStore: CompanionStateStore = {
      load: () => winPrefs,
      save: (next) => { winPrefs = next; },
    };
    const winController = createCompanionController({
      platform: "win32",
      store: winStore,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => {
        winChat = createFakeScreen();
        return winChat.win;
      },
      showMainWindow: vi.fn(),
      detectWindowsFullScreenApp: async () => winFullScreen,
      fullScreenPollIntervalMs: 200,
      getBridge: () => fakeBridge,
    });
    winController.enter();
    expect(winController.getState().overlayVisible).toBe(true);
    winController.setPreferences({ hideOnFullScreen: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(winController.getState().overlayVisible).toBe(false);

    winFullScreen = false;
    await new Promise((r) => setTimeout(r, 240));
    expect(winController.getState().overlayVisible).toBe(true);

    // The Admiral stays with a chat in front of a full-screen app. On the deck it stands with the Commodores until the deck is down.
    winController.talk({ event: { type: "console" }, connectionId: "home" });
    winFullScreen = true;
    await new Promise((r) => setTimeout(r, 240));
    expect(winController.getState().overlayVisible).toBe(true);
    winController.talk({ event: { type: "planning", on: true } });
    winController.chatReady({ drawn: winController.getChatTarget().veil! });
    winController.setDeck({ rects: [], moving: true, drawn: true });
    expect(isAdmiralOnDeck(winController.getState())).toBe(true);
    winChat!.emit("blur");
    expect(isAdmiralOnDeck(winController.getState())).toBe(true);
    winController.setDeck({ rects: [], moving: false, gone: true });
    expect(isAdmiralOnDeck(winController.getState())).toBe(false);
    await new Promise((r) => setTimeout(r, 240));
    expect(winController.getState().overlayVisible).toBe(false);

    winController.setPreferences({ hideOnFullScreen: false });
    expect(winController.getState().overlayVisible).toBe(true);
    winController.dispose();
  });

  it("keeps the screen reachable without an avatar, server or shortcut, and restores console and Admiral monitors across disconnects and restarts", () => {
    const chat = createFakeScreen();
    let saved: CompanionPrefs = { enabled: true, snoozed: true, admiralDefaultRestored: true, chatSize: { width: 520, height: 700 } };
    let displays = [
      { id: 1, label: "Built-in", primary: true, workArea: { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 } },
      { id: 2, label: "External", primary: false, workArea: { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 1 } },
    ];
    const displayListeners = new Set<() => void>();
    const fireDisplays = (): void => { for (const listener of displayListeners) listener(); };
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const create = () => createCompanionController({
      platform: "darwin",
      store: { load: () => saved, save: (next) => { saved = next; } },
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: null,
      displays: {
        getPrimaryWorkArea: () => displays[0]!.workArea,
        getAllDisplays: () => displays,
        getDisplayMatching: ({ x }) => displays.find((d) => x >= d.workArea.x && x < d.workArea.x + d.workArea.width) ?? displays[0]!,
        subscribe: (listener) => {
          displayListeners.add(listener);
          return () => { displayListeners.delete(listener); };
        },
      },
      createOverlayWindow: (area) => {
        const created = createFakeOverlayWindow(area);
        overlays.push(created);
        return created.win;
      },
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    const controller = create();
    // The app has already shown this window over its start screen, centered in the work area.
    chat.win.console.setBounds(controller.getInitialBounds());
    chat.win.console.show();
    controller.start();
    controller.prepareScreen();
    expect(cardOnScreen(chat, controller)).toEqual({ x: 460, y: 100, width: 520, height: 700 });
    controller.setShortcut({ enabled: false });
    chat.win.console.setBounds({ x: 30, y: 40, width: 600, height: 500 });
    expect(controller.closeScreen()).toBe(true);
    controller.openChat();
    expect(chat.console.getBounds()).toEqual({ x: 30, y: 40, width: 600, height: 500 });
    expect(controller.getState()).toMatchObject({ chatOpen: true, overlayVisible: false });
    expect(chat.live.isVisible()).toBe(true);

    // Dragging the Console to the secondary monitor remembers its bounds and last console monitor while Admiral stays on primary.
    chat.win.console.setBounds({ x: 1500, y: 50, width: 700, height: 600 });
    controller.closeScreen();
    // Reopening via Dock/tray (revealScreen) restores the Console on its last monitor (External).
    controller.revealScreen();
    expect(chat.console.getBounds()).toEqual({ x: 1500, y: 50, width: 700, height: 600 });
    controller.closeScreen();
    // Reopening via the Admiral (talk console) opens on the Admiral's monitor (Built-in) with Built-in's remembered bounds.
    controller.talk({ event: { type: "console" } });
    expect(chat.console.getBounds()).toEqual({ x: 30, y: 40, width: 600, height: 500 });
    controller.closeScreen();

    // Put Console back on External, close it, then unplug External: Dock reveal falls back to the visible primary monitor.
    controller.selectDisplay(2);
    controller.openChat();
    expect(chat.console.getBounds()).toEqual({ x: 1500, y: 50, width: 700, height: 600 });
    controller.closeScreen();
    controller.selectDisplay(1);
    controller.setSnoozed(false);
    expect(overlays.at(-1)!.getBounds()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    // Move Admiral to External (display 2), then disconnect External and reconnect it with a new macOS display ID while "Office" takes ID 2.
    controller.selectDisplay(2);
    expect(overlays.at(-1)!.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1080 });
    const detachedExternal = displays[1]!;
    displays = [displays[0]!];
    fireDisplays();
    // Both Admiral and Dock reveal fall back cleanly to the visible primary display while External is unplugged.
    expect(overlays.at(-1)!.getBounds()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    controller.revealScreen();
    expect(chat.console.getBounds()).toEqual({ x: 30, y: 40, width: 600, height: 500 });
    controller.closeScreen();

    // Reconnect External with a new displayId (3) and moved x (2000), while another monitor ("Office") takes old ID 2.
    displays = [
      displays[0]!,
      { ...detachedExternal, id: 3, workArea: { ...detachedExternal.workArea, x: 2000 } },
      { id: 2, label: "Office", primary: false, workArea: { x: 5000, y: 0, width: 1280, height: 800, scaleFactor: 1 } },
    ];
    fireDisplays();
    // Admiral returns to External automatically by label despite the new display ID.
    expect(overlays.at(-1)!.getBounds()).toEqual({ x: 2000, y: 0, width: 1920, height: 1080 });
    // Dock reveal also restores Console on External (its last monitor) at the renumbered monitor's remembered bounds.
    controller.revealScreen();
    expect(chat.console.getBounds()).toEqual({ x: 2060, y: 50, width: 700, height: 600 });
    controller.closeScreen();
    controller.dispose();

    // Across restarts, both Admiral and Console remember their renumbered monitors and per-monitor bounds.
    const restarted = create();
    expect(restarted.getInitialBounds()).toEqual({ x: 2060, y: 50, width: 700, height: 600 });
    restarted.selectDisplay(1);
    restarted.openChat();
    expect(chat.console.getBounds()).toEqual({ x: 30, y: 40, width: 600, height: 500 });
    restarted.dispose();
  });
});

describe("companion.openMainWindow argument validation", () => {
  const validate = COMPANION_BRIDGE_ACTIONS.openMainWindow.validate;

  it("accepts the Models screen with an optional tab alongside the existing focus fields", () => {
    expect(validate({ connectionId: "home", surface: "models", section: "pool" })).toEqual({ connectionId: "home", surface: "models", section: "pool" });
    expect(validate({ surface: "models", section: "providers" })).toEqual({ surface: "models", section: "providers" });
    expect(validate({ surface: "models" })).toEqual({ surface: "models" });
    expect(validate({ connectionId: "home", surface: "admiral" })).toEqual({ connectionId: "home", surface: "admiral" });
    expect(validate({ surface: "admiral", section: "pool" })).toBeNull();
    expect(validate({ commodoreId: "comm-1", objectiveId: "obj-42" })).toEqual({ commodoreId: "comm-1", objectiveId: "obj-42" });
  });

  it("opens a TaskForce only with its own well-formed id", () => {
    const taskforceId = "f2878677-5f2f-4c08-859f-06731367fe32";
    expect(validate({ connectionId: "home", surface: "taskforce", taskforceId })).toEqual({ connectionId: "home", surface: "taskforce", taskforceId });
    expect(validate({ surface: "taskforce" })).toBeNull();
    expect(validate({ surface: "taskforce", taskforceId: "../x" })).toBeNull();
    expect(validate({ surface: "admiral", taskforceId })).toBeNull();
    expect(validate({ surface: "taskforce", taskforceId, commodoreId: "comm-1" })).toBeNull();
  });

  it("rejects unknown screens, unknown tabs, and a tab without a screen", () => {
    expect(validate({ surface: "settings" })).toBeNull();
    expect(validate({ surface: "models", section: "billing" })).toBeNull();
    expect(validate({ surface: 1 })).toBeNull();
    expect(validate({ section: "pool" })).toBeNull();
  });

  it("hides the overlay synchronously on restore or focus when The World stayed active while minimized or occluded", () => {
    const store = createInMemoryCompanionStore({ enabled: true });
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn(),
    } as unknown as ScreenBridge;
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const controller = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => {
        const fake = createFakeOverlayWindow(wa);
        overlays.push(fake);
        return fake.win;
      },
      getScreen: () => createFakeScreen().win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      expect(controller.getState().overlayVisible).toBe(true);

      // Entering The World leaves the desktop Admiral out, matching Commodores.
      controller.setWorldVisible(true, true);
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);

      controller.setMainWindowMinimized(true);
      controller.setWorldVisible(false, true);
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);

      controller.setMainWindowMinimized(false);
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);

      controller.notifyMainWindowFocused();
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it("keeps Commodores taken out on the desktop through The World, a hidden Admiral and a restart, and lends the one quick input to whoever was pressed", () => {
    const store = createInMemoryCompanionStore({ enabled: true });
    const boot = () => {
      const chat = createFakeScreen();
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const showMainWindow = vi.fn();
      const controller = createCompanionController({
        platform: "darwin",
        store,
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area);
          overlays.push(fake);
          return fake.win;
        },
        getScreen: () => chat.win,
        showMainWindow,
        getBridge: () => ({ attach: vi.fn(() => () => undefined), emit: vi.fn() }) as unknown as ScreenBridge,
      });
      controller.start();
      return { controller, overlays, showMainWindow };
    };
    const a = { connectionId: "home", commodoreId: "a" };
    const b = { connectionId: "home", commodoreId: "b" };
    const taskforceId = "0a1b2c3d-0000-4000-8000-000000000001";
    const room = { connectionId: "home", commodoreId: `taskforce:${taskforceId}` };
    const out = (controller: CompanionController) => (controller.getState().commodores ?? []).map(({ commodoreId }) => commodoreId);
    vi.useFakeTimers();
    try {
      const first = boot();
      expect(out(first.controller)).toEqual([]);
      // A server this Desktop does not know cannot put anything on the desktop.
      first.controller.setCommodoreOut({ connectionId: "elsewhere", commodoreId: "x", out: true });
      expect(out(first.controller)).toEqual([]);
      first.controller.setCommodoreOut({ ...a, out: true });
      first.controller.setCommodoreOut({ ...b, out: true });
      first.controller.setCommodoreOut({ ...room, out: true });

      first.controller.setWorldVisible(true, true);
      expect(first.controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });
      expect(first.overlays[0]!.win.isVisible()).toBe(true);
      first.controller.setWorldVisible(false, false);
      first.controller.setSnoozed(true);
      expect(first.controller.getState().overlayVisible).toBe(false);
      expect(first.overlays[0]!.win.isVisible()).toBe(true);
      first.controller.dispose();

      const { controller, overlays, showMainWindow } = boot();
      expect(out(controller)).toEqual(["a", "b", room.commodoreId]);
      expect(controller.getState().snoozed).toBe(true);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      const anchor = { x: 900, y: 700, actorSize: 45 };
      controller.talk({ event: { type: "press" }, ...a, anchor });
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "quick" }, commodore: a });
      controller.talk({ event: { type: "sent" } }, true);
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "away", words: { phase: "sent" } }, commodore: a });
      controller.talk({ event: { type: "press" }, ...b, anchor });
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "quick", words: null }, commodore: b, commodoreWords: [{ ...a, words: { phase: "sent" } }] });
      controller.talk({ event: { type: "replied" }, ...a });
      expect(controller.getChatTarget()).toMatchObject({ commodore: b, commodoreWords: [{ ...a, words: { phase: "reply" } }] });
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor });
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "quick" } });
      expect(controller.getChatTarget().commodore).toBeUndefined();

      // A TaskForce has no quick input: a press opens it beside the desktop.
      const waiting = () => controller.getState().commodores?.filter(({ unread }) => unread).map(({ commodoreId }) => commodoreId);
      controller.reportUnread({ ...room, unread: true });
      expect(waiting()).toEqual([room.commodoreId]);
      controller.talk({ event: { type: "press" }, ...room, anchor });
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "away" }, desk: { center: true, ask: { to: "talk", person: room } } });
      controller.reportUnread({ ...room, unread: false });
      expect(waiting()).toEqual([]);
      controller.talk({ event: { type: "console" }, ...room, anchor });
      expect(showMainWindow).toHaveBeenLastCalledWith(undefined, undefined, "home", { surface: "taskforce", taskforceId });

      // With the Console open, pressing a taken-out Commodore or Admiral opens Quick Input in the transparent panel without closing or switching Console.
      controller.revealScreen();
      showMainWindow.mockClear();
      controller.talk({ event: { type: "press" }, ...a, anchor });
      expect(showMainWindow).not.toHaveBeenCalled();
      expect(controller.getChatTarget()).toMatchObject({
        talk: { form: "chat" },
        quickTalk: { form: "quick" },
        commodore: a,
      });
      // Switching directly to another Commodore or the Admiral moves Quick Input while keeping Console untouched.
      controller.talk({ event: { type: "press" }, ...b, anchor });
      expect(controller.getChatTarget()).toMatchObject({
        talk: { form: "chat" },
        quickTalk: { form: "quick" },
        commodore: b,
      });
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor });
      expect(controller.getChatTarget()).toMatchObject({
        talk: { form: "chat" },
        quickTalk: { form: "quick" },
      });
      expect(controller.getChatTarget().commodore).toBeUndefined();
      // Sending from concurrent Quick Input closes Quick Input with sent-word handoff while keeping Console open.
      controller.talk({ event: { type: "sent" }, surface: "quick" }, true);
      expect(controller.getChatTarget().talk.form).toBe("chat");
      expect(controller.getChatTarget().quickTalk).toBeUndefined();
      // Explicit Console navigation (toggle-chat) still switches Console to that Commodore.
      controller.talk({ event: { type: "toggle-chat" }, ...a, anchor });
      expect(showMainWindow).toHaveBeenLastCalledWith("a", undefined, "home");
      expect(controller.getChatTarget().talk.form).toBe("chat");

      controller.setCommodoreOut({ ...a, out: false });
      controller.setCommodoreOut({ ...b, out: false });
      controller.setCommodoreOut({ ...room, out: false });
      expect(out(controller)).toEqual([]);
      expect(store.load().commodores).toBeUndefined();
      expect(overlays[0]!.win.isVisible()).toBe(false);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the list up while the person works elsewhere, folds the center on any press outside, and brings them back after the Console", async () => {
    const chat = createFakeScreen();
    const showMainWindow = vi.fn();
    const emit = vi.fn();
    const restoreFrontmostApp = vi.fn();
    const liftCharacters = vi.fn();
    let lastApp = 11;
    let focused = false;
    chat.panel.win.isFocused = () => focused;
    const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    const displays = createFakeDisplays(area);
    const connections = [{ id: "home", kind: "home", label: "Home" }, { id: "away", kind: "remote", label: "Away" }] as const;
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      initialConnections: connections,
      displays: displays.source,
      createOverlayWindow: (area) => ({ ...createFakeOverlayWindow(area).win, moveTop: liftCharacters }),
      getScreen: () => chat.win,
      showMainWindow,
      getBridge: () => ({ attach: vi.fn(() => () => undefined), emit }) as unknown as ScreenBridge,
      captureFrontmostApp: () => lastApp,
      restoreFrontmostApp,
    });
    const near = { connectionId: "home", commodoreId: "near" };
    const far = { connectionId: "away", commodoreId: "far" };
    const at = { x: 900, y: 700, actorSize: 45 };
    const center = { x: 300, y: 60, width: 700, height: 780 };
    const open = () => {
      const desk = controller.getChatTarget().desk;
      return desk ? [desk.left && "left", desk.center && "center"].filter(Boolean).join(" ") : null;
    };
    const ask = () => controller.getChatTarget().desk?.ask;
    // 화면이 칸을 다 편 뒤에 알리는 모습.
    const draw = (view: CompanionDeskView, talking: CompanionDeskPerson | null, working = false) => {
      const { left, center: middle } = controller.getChatTarget().desk!;
      controller.setDesk({
        rects: [], left: left ? 290 : 0, center: middle ? center : null,
        view: middle ? view : null, talking: middle ? talking : null, heard: ask()?.seq ?? 0, ...(middle && working ? { working: true as const } : {}), settled: true,
      });
    };
    vi.useFakeTimers();
    try {
      controller.start();
      controller.setCommodoreOut({ ...near, out: true });
      controller.setCommodoreOut({ ...far, out: true });

      // 발밑의 칩은 그 사람의 대화를 가운데에 세우고 옆에 일을 펴 달라고 한다. 펴 둔 것을 다시 누르면 가운데가 접힌다.
      controller.toggleDesk({ part: "left" });
      controller.toggleDesk({ part: "work", commodore: near });
      expect(open()).toBe("left center");
      expect(ask()).toMatchObject({ to: "talk", person: near });
      expect(controller.getChatTarget().openSidePanel).toEqual({ seq: 1, commodoreId: "near" });
      draw("talk", { commodore: near }, true);
      expect(controller.getState().desk).toEqual({ left: 290, center, view: "talk", work: { commodore: near } });
      // 옆을 접은 채 대화만 보고 있으면 접지 않고 편다.
      draw("talk", { commodore: near });
      controller.toggleDesk({ part: "work", commodore: near });
      expect(open()).toBe("left center");
      expect(controller.getChatTarget().openSidePanel).toEqual({ seq: 2, commodoreId: "near" });
      draw("talk", { commodore: near }, true);
      controller.toggleDesk({ part: "work", commodore: near });
      expect(open()).toBe("left");
      draw("talk", null);

      // 목록은 뒤 앱을 써도, 퀵 입력을 열고 닫아도 남는다.
      chat.panel.emit("blur");
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor: at });
      const { card } = controller.getChatTarget();
      expect(card.x).toBeGreaterThanOrEqual(290);
      controller.talk({ event: { type: "outside" } });
      vi.advanceTimersByTime(2000);
      expect(open()).toBe("left");
      expect(chat.panel.win.isVisible()).toBe(true);

      // 펴 둔 목록에서 꺼내면 그 줄에서 뛰어나오고, 바탕화면에서 돌려보내면 화면에 자리를 물어 그리로 뛰어든다. 목록이 없으면 바로 들어간다.
      const listed = { connectionId: "home", commodoreId: "listed" };
      const seat = { x: 40, y: 300, size: 32 };
      const flight = () => controller.getState().commodores?.find(({ commodoreId }) => commodoreId === "listed")?.flight;
      const recalled = () => emit.mock.calls.filter(([topic]) => topic === "companion.commodoreRecalled").map(([, who]) => who as unknown);
      controller.setCommodoreOut({ ...listed, out: true, seat });
      expect(flight()).toMatchObject({ way: "out", seat });
      controller.setCommodoreOut({ ...listed, out: false }, true);
      expect(recalled()).toEqual([listed]);
      controller.setCommodoreOut({ ...listed, out: false, seat });
      expect(flight()).toMatchObject({ way: "in", seat });
      vi.advanceTimersByTime(4000);
      controller.openDesk({ left: false });
      controller.setCommodoreOut({ ...listed, out: true });
      controller.setCommodoreOut({ ...listed, out: false }, true);
      expect(recalled()).toHaveLength(1);
      expect(controller.getState().commodores?.map(({ commodoreId }) => commodoreId)).toEqual(["near", "far"]);
      controller.openDesk({ left: true });

      // 「채팅」은 콘솔 대신 가운데 칸이 받는다. 거기서 읽는 답은 캐릭터 곁에 다시 띄우지 않는다.
      const words = () => controller.getChatTarget().talk.words;
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor: at });
      controller.talk({ event: { type: "sent" } }, true);
      controller.talk({ event: { type: "toggle-chat" }, connectionId: "home", anchor: at });
      vi.advanceTimersByTime(2000);
      expect(open()).toBe("left center");
      expect(ask()).toMatchObject({ to: "talk", person: { connectionId: "home" } });
      expect(controller.getState().chatOpen).toBe(false);
      expect(chat.console.win.isVisible()).toBe(false);
      draw("talk", {});
      controller.talk({ event: { type: "relayed" }, connectionId: "home" });
      expect(words()).toBeNull();

      // 이미 앞에 있는 창을 눌러도 macOS와 Windows는 그 창을 맨 위로 올린다. 캐릭터의 창을 다시 올리지 않으면 칩이 눌리지 않는다.
      liftCharacters.mockClear();
      chat.webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
      expect(liftCharacters).toHaveBeenCalled();

      // 다른 앱이나 다른 모니터를 누르면 가운데만 접힌다. 그 뒤의 답은 다시 곁에 뜬다.
      chat.panel.emit("blur");
      expect(open()).toBe("left");
      draw("talk", null);
      controller.talk({ event: { type: "relayed" }, connectionId: "home" });
      expect(words()).toMatchObject({ phase: "reply" });

      // 다른 함대의 사령관도 가운데에 선다. 화면은 그 함대로 간다.
      controller.talk({ event: { type: "toggle-chat" }, ...far, anchor: at });
      expect(controller.getChatTarget()).toMatchObject({ connectionId: "away", desk: { ask: { to: "talk", person: far } } });

      // 플로우 칩은 다시 누르면 접힌다. 사령관·태스크포스 플로우 칩은 각자 소유자를 가리키고, 다른 소유자로 바로 바뀐다.
      const room = { connectionId: "home", commodoreId: "taskforce:tf-1" };
      controller.setCommodoreOut({ ...room, out: true });
      controller.talk({ event: { type: "flow" }, connectionId: "home" });
      draw("flow", null);
      expect(ask()).toMatchObject({ to: "flow", person: { connectionId: "home" } });
      controller.talk({ event: { type: "flow" }, ...near, anchor: at });
      draw("flow", null);
      expect(ask()).toMatchObject({ to: "flow", person: near });
      expect(controller.getState().desk?.flow).toEqual({ commodore: near });
      controller.talk({ event: { type: "flow" }, ...room, anchor: at });
      draw("flow", null);
      expect(ask()).toMatchObject({ to: "flow", person: room });
      expect(controller.getState().desk?.flow).toEqual({ commodore: room });
      controller.talk({ event: { type: "flow" }, ...room, anchor: at });
      expect(open()).toBe("left");
      // 태스크포스 발밑 칩은 방 대화와 활동 패널을 연다.
      controller.toggleDesk({ part: "work", commodore: room });
      expect(open()).toBe("left center");
      expect(ask()).toMatchObject({ to: "talk", person: room });
      expect(controller.getChatTarget().openSidePanel).toEqual({ seq: 3, commodoreId: "taskforce:tf-1" });
      draw("talk", { commodore: room }, true);
      controller.toggleDesk({ part: "work", commodore: room });
      expect(open()).toBe("left");
      draw("talk", null);
      controller.setCommodoreOut({ ...room, out: false });

      // 월드가 가운데에 보여도 바탕화면의 제독은 사령관처럼 남는다.
      controller.setWorldVisible(true);
      controller.openDesk({ center: true });
      draw("world", null);
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);
      controller.openDesk({ center: false });
      expect(controller.getState().worldHidden).toBe(false);
      controller.setWorldVisible(false);

      // 콘솔을 열면 세 칸이 콘솔로 옮겨 가고, 닫으면 열기 전 모습이 한 번에 돌아온다.
      controller.openDesk({ center: true });
      draw("flow", null);
      controller.revealScreen();
      expect(controller.getState().desk).toBeUndefined();
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "chat" }, carried: true });
      controller.toggleDesk({ part: "work", commodore: near });
      expect(showMainWindow).toHaveBeenLastCalledWith("near", undefined, "home");
      expect(controller.getChatTarget().openSidePanel).toEqual({ seq: 4, commodoreId: "near" });
      emit.mockClear();
      controller.closeScreen();
      vi.advanceTimersByTime(4000);
      expect(open()).toBe("left center");
      // 세 칸 없이 물러난 모습을 사이에 알리면 화면이 가운데에 이어 둔 것을 내려놓는다.
      const told = emit.mock.calls.filter(([topic]) => topic === "companion.chatTargetChanged").map(([, target]) => target as CompanionChatTarget);
      expect(told.filter((target) => target.talk.form === "away" && !target.desk && !target.chatClosing)).toEqual([]);

      // 가운데만 접어도 마지막에 쓰던 앱이 초점을 돌려받는다. macOS의 blur는 창을 내렸다 올려 남은 칸이 깜빡인다.
      await vi.advanceTimersByTimeAsync(0);
      restoreFrontmostApp.mockClear();
      chat.panel.blurCalls.mockClear();
      lastApp = 22;
      focused = true;
      controller.openDesk({ center: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(open()).toBe("left");
      expect(restoreFrontmostApp.mock.calls).toEqual([[22]]);
      expect(chat.panel.blurCalls).not.toHaveBeenCalled();

      // 마지막 칸까지 접으면 창도 숨는다.
      restoreFrontmostApp.mockClear();
      controller.openDesk({ left: false, center: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(restoreFrontmostApp.mock.calls).toEqual([[22]]);
      draw("talk", null);
      expect(controller.getChatTarget().desk).toBeUndefined();
      expect(chat.panel.win.isVisible()).toBe(false);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves from quick input to the shared conversation in the same window when nobody stands on the desktop", () => {
    const chat = createFakeScreen();
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true, snoozed: true, admiralDefaultRestored: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: createFakeDisplays({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }).source,
      createOverlayWindow: (at) => createFakeOverlayWindow(at).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    vi.useFakeTimers();
    try {
      controller.start();
      controller.summonChat();
      expect(controller.getChatTarget().talk.form).toBe("quick");
      expect(chat.panel.win.isVisible()).toBe(true);
      // Hiding the window and showing it again makes macOS send a late blur, which folds the center that just opened.
      const hidden = chat.panel.hideCalls.mock.calls.length;
      controller.openDesk({ feed: true });
      vi.advanceTimersByTime(4_000);
      expect(chat.panel.hideCalls.mock.calls.length).toBe(hidden);
      expect(chat.panel.win.isVisible()).toBe(true);
      expect(controller.getChatTarget()).toMatchObject({
        talk: { form: "away" },
        desk: { center: true, ask: { to: "talk", person: { connectionId: "home", commodoreId: FLEET_FEED_ROW_ID } } },
      });
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes only the cards the person has not pinned on a press outside, and hands clicks outside a pinned center to the app behind", async () => {
    const chat = createFakeScreen();
    const store = createInMemoryCompanionStore({ enabled: true });
    const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    let cursor = { x: 1200, y: 800 };
    let pressed = false;
    const restoreFrontmostApp = vi.fn();
    const controller = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { ...createFakeDisplays(area).source, getCursorScreenPoint: () => cursor },
      createOverlayWindow: (at) => createFakeOverlayWindow(at).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
      captureFrontmostApp: () => 11,
      restoreFrontmostApp,
      isPointerPressed: () => pressed,
    });
    const open = () => {
      const desk = controller.getChatTarget().desk;
      return desk ? [desk.left && "left", desk.center && "center"].filter(Boolean).join(" ") : null;
    };
    const draw = () => {
      const { left, center } = controller.getChatTarget().desk!;
      controller.setDesk({
        rects: left ? [{ x: 10, y: 10, width: 280, height: 880 }] : [], left: left ? 290 : 0,
        center: center ? { x: 300, y: 60, width: 700, height: 780 } : null, view: center ? "talk" : null, talking: center ? {} : null, heard: 0, settled: true,
      });
    };
    vi.useFakeTimers();
    try {
      controller.start();
      controller.openDesk({ left: true, center: true });
      draw();
      // A center that is not pinned takes the press itself, so the app behind never sees it.
      expect(chat.panel.ignoreCalls.at(-1)).not.toBe(true);
      controller.openDesk({ outside: true });
      expect(open()).toBe("left");

      // Pinned, it stays through a press outside and through losing focus, and the press reaches the app behind.
      controller.openDesk({ center: true, pins: { center: true } });
      draw();
      vi.advanceTimersByTime(200);
      expect(chat.panel.ignoreCalls.at(-1)).toBe(true);
      controller.openDesk({ outside: true });
      chat.panel.emit("blur");
      expect(open()).toBe("left center");

      // The list let go of closes alone, whether the window loses focus or macOS says nothing about the press.
      controller.openDesk({ pins: { left: false } });
      chat.panel.emit("blur");
      expect(open()).toBe("center");
      controller.openDesk({ left: true });
      draw();
      vi.advanceTimersByTime(200);
      cursor = { x: 100, y: 400 };
      vi.advanceTimersByTime(200);
      pressed = true;
      vi.advanceTimersByTime(200);
      expect(open()).toBe("left center");
      pressed = false;
      cursor = { x: 1200, y: 800 };
      vi.advanceTimersByTime(200);
      pressed = true;
      vi.advanceTimersByTime(200);
      expect(open()).toBe("center");

      // Closing the last card let go of leaves the focus with someone who may be writing in the pinned center.
      controller.openDesk({ left: true });
      await vi.advanceTimersByTimeAsync(0);
      restoreFrontmostApp.mockClear();
      controller.openDesk({ left: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(open()).toBe("center");
      expect(restoreFrontmostApp).not.toHaveBeenCalled();

      // Pressing the Admiral while a pinned center is open opens Quick Input beside it without closing the center, and closing Quick Input keeps the center open.
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor: { x: 1200, y: 700, actorSize: 45 } });
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "quick" }, desk: { center: true } });
      controller.talk({ event: { type: "close" } }, true);
      expect(controller.getChatTarget()).toMatchObject({ talk: { form: "away" }, desk: { center: true } });
      controller.openDesk({ center: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(open()).toBe("");
      expect(restoreFrontmostApp).toHaveBeenCalledWith(11);
      controller.dispose();
      expect(store.load().deskPins).toEqual({ left: false, center: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the cards leave for good when the Admiral goes to rest, and always puts the clear window away", () => {
    const chat = createFakeScreen();
    const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: createFakeDisplays(area).source,
      createOverlayWindow: (at) => createFakeOverlayWindow(at).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    const desk = () => controller.getChatTarget().desk;
    vi.useFakeTimers();
    try {
      controller.start();
      controller.openDesk({ left: true, center: true });
      controller.setSnoozed(true);
      // The screen may say once more that the center folded. The cards are told to bring nothing back.
      controller.openDesk({ center: false });
      expect(desk()).toMatchObject({ left: false, center: false, dismissed: true });
      vi.advanceTimersByTime(4000);
      expect(desk()).toBeUndefined();
      expect(chat.panel.win.isVisible()).toBe(false);

      // Rest also forgets the cards that the open Console would have put back.
      controller.setSnoozed(false);
      controller.openDesk({ left: true });
      controller.revealScreen();
      controller.setSnoozed(true);
      controller.closeScreen();
      vi.advanceTimersByTime(4000);
      expect(desk()).toBeUndefined();

      // When a Commodore or TaskForce remains out, putting the Admiral back keeps the left and center cards open,
      // and only putting the last remaining companion back folds them together.
      const comm = { connectionId: "home", commodoreId: "comm-1" };
      const room = { connectionId: "home", commodoreId: "taskforce:tf-2" };
      controller.setSnoozed(false);
      controller.setCommodoreOut({ ...comm, out: true });
      controller.setCommodoreOut({ ...room, out: true });
      controller.openDesk({ left: true, center: true });
      controller.setSnoozed(true);
      expect(desk()).toMatchObject({ left: true, center: true });
      controller.setCommodoreOut({ ...comm, out: false });
      expect(desk()).toMatchObject({ left: true, center: true });
      controller.setCommodoreOut({ ...room, out: false });
      expect(desk()).toMatchObject({ left: false, center: false, dismissed: true });
      vi.advanceTimersByTime(4000);
      expect(desk()).toBeUndefined();
      expect(chat.panel.win.isVisible()).toBe(false);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("folds the center when the person presses the bare desktop of another display, but not when a drag from it ends there", () => {
    const here = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    const there = { x: -1280, y: 0, width: 1280, height: 800, scaleFactor: 1 };
    const chat = createFakeScreen();
    let cursor = { x: 600, y: 400 };
    let pressed = false;
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: {
        getPrimaryWorkArea: () => here,
        getAllDisplays: () => [{ id: 1, label: "Built-in", primary: true, workArea: here }, { id: 2, label: "Studio", primary: false, workArea: there }],
        getCursorScreenPoint: () => cursor,
        subscribe: () => () => undefined,
      },
      createOverlayWindow: (area) => createFakeOverlayWindow(area).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
      isPointerPressed: () => pressed,
    });
    const press = (at: typeof cursor, to = at) => {
      cursor = at;
      vi.advanceTimersByTime(200);
      pressed = true;
      vi.advanceTimersByTime(200);
      cursor = to;
      vi.advanceTimersByTime(200);
      pressed = false;
      vi.advanceTimersByTime(200);
    };
    const open = () => controller.getChatTarget().desk?.center === true;
    vi.useFakeTimers();
    try {
      controller.start();
      controller.openDesk({ left: true, center: true });
      press({ x: 600, y: 400 }, { x: -600, y: 400 });
      expect(open()).toBe(true);
      press({ x: -600, y: 400 });
      expect(open()).toBe(false);
      expect(controller.getChatTarget().desk?.left).toBe(true);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("hops from the live overlay anchor on openChat/openFlow/summon fallback and clears anchor when hidden or moving displays", async () => {
    vi.useFakeTimers();
    const areas = [
      { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 },
      { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 1 },
    ];
    const displays: CompanionDisplaySource = {
      getPrimaryWorkArea: () => areas[0]!,
      getAllDisplays: () => [
        { id: 1, primary: true, workArea: areas[0]!, bounds: areas[0]! },
        { id: 2, primary: false, workArea: areas[1]!, bounds: areas[1]! },
      ],
      getDisplayMatching: (bounds) => (bounds.x >= 1440
        ? { id: 2, primary: false, workArea: areas[1]!, bounds: areas[1]! }
        : { id: 1, primary: true, workArea: areas[0]!, bounds: areas[0]! }),
      subscribe: () => () => undefined,
    };
    const targets: Array<{ talk: AdmiralTalk; seat?: CompanionChatTarget["seat"] }> = [];
    const fakeBridge = {
      attach: () => () => undefined,
      emit: (topic: string, payload: unknown) => {
        if (topic === "companion.chatTargetChanged") targets.push(payload as typeof targets[number]);
      },
    } as unknown as ScreenBridge;
    const controller = createCompanionController({
      platform: "win32",
      store: createInMemoryCompanionStore(),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => createFakeScreen().win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      const liveAnchor: CompanionAnchor = { x: 1180, y: 720, actorSize: 45 };
      controller.reportAnchor(liveAnchor);

      // Opening Console keeps the Admiral standing on the desktop without vacating the header seat.
      expect(controller.openChat({ openMode: "chat" })).toEqual({ ok: true });
      expect(targets.at(-1)!.seat).toBeUndefined();
      expect(controller.getState()).toMatchObject({ chatOpen: true, overlayVisible: true, admiralAway: true });
      controller.talk({ event: { type: "close" } });

      const movedAnchor: CompanionAnchor = { x: 640, y: 500, actorSize: 45 };
      controller.reportAnchor(movedAnchor);
      controller.talk({ event: { type: "console" }, anchor: movedAnchor });
      expect(targets.at(-1)!.seat).toBeUndefined();
      controller.talk({ event: { type: "close" } });

      // Switching displays keeps the Admiral out and clears the stale anchor.
      controller.selectDisplay(2);
      expect(controller.openChat({ openMode: "chat" })).toEqual({ ok: true });
      expect(targets.at(-1)!.seat).toBeUndefined();
      controller.talk({ event: { type: "close" } });

      // Entering The World keeps the Admiral out; opening Flow still works cleanly.
      controller.reportAnchor(liveAnchor);
      controller.setWorldVisible(true, true);
      expect(controller.openFlow({ direct: true })).toEqual({ ok: true });
      expect(targets.at(-1)!.seat).toBeUndefined();
      controller.talk({ event: { type: "close" } });

      // Summon fallback timeout opens quick input using the live anchor.
      controller.reportAnchor(liveAnchor);
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(700);
      expect(targets.at(-1)!.talk.form).toBe("quick");
      controller.talk({ event: { type: "console" } });
      expect(targets.at(-1)!.seat).toBeUndefined();
      controller.talk({ event: { type: "close" } });
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("reports the console as an obstacle for out commodores, picks non-overlapping initial slots, and stays safe after close", () => {
    vi.useFakeTimers();
    const area = { x: 0, y: 0, width: 1600, height: 1200, scaleFactor: 1 };
    const displays: CompanionDisplaySource = {
      getPrimaryWorkArea: () => area,
      getAllDisplays: () => [{ id: 1, primary: true, workArea: area, bounds: area }],
      getDisplayMatching: () => ({ id: 1, primary: true, workArea: area, bounds: area }),
      subscribe: () => () => undefined,
    };
    const chat = createFakeScreen();
    const states: CompanionStateSnapshot[] = [];
    const fakeBridge = {
      attach: () => () => undefined,
      emit: (topic: string, payload: unknown) => {
        if (topic === "companion.stateChanged") states.push(payload as CompanionStateSnapshot);
      },
    } as unknown as ScreenBridge;
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore(),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      controller.prepareScreen();
      // 콘솔이 오른쪽을 덮고 있을 때 처음 꺼낸 사령관은 겹치지 않는 빈자리를 우선 고른다.
      chat.console.win.setBounds({ x: 800, y: 120, width: 760, height: 960 });
      chat.console.win.show();
      controller.setMainWindowVisible(true);
      controller.setCommodoreOut({ connectionId: "home", commodoreId: "c-1", out: true });
      const firstPos = controller.getState().commodores?.[0]?.position;
      expect(firstPos).toBeDefined();
      expect(firstPos!.xRatio * area.width).toBeLessThan(800);
      expect(controller.getState().consoleObstacle).toEqual({ x: 800, y: 120, width: 760, height: 960 });

      // 콘솔을 최대화·이동하면 consoleObstacle이 갱신되고, 최소화·닫기 시 비워진다.
      chat.console.win.setBounds({ x: 0, y: 0, width: 1600, height: 1200 });
      chat.console.emit("maximize");
      expect(states.at(-1)?.consoleObstacle).toEqual({ x: 0, y: 0, width: 1600, height: 1200 });
      controller.setMainWindowMinimized(true);
      expect(controller.getState().consoleObstacle).toBeUndefined();
      controller.setMainWindowMinimized(false);
      expect(controller.getState().consoleObstacle).toEqual({ x: 0, y: 0, width: 1600, height: 1200 });

      controller.closeScreen();
      expect(controller.getState().consoleObstacle).toBeUndefined();

      // 창이 닫혀 파기된 뒤 늦은 창 이벤트가 와도 예외 없이 무시한다(#4410).
      chat.console.emit("closed");
      chat.console.emit("move");
      chat.console.emit("resize");
      vi.advanceTimersByTime(100);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("intercepts quick-panel close into normal dismissal, allows quit/teardown, and revives a destroyed panel", () => {
    const createFakePanel = () => {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      let destroyed = false;
      const hide = vi.fn();
      const emit = (event: string, ...args: unknown[]) => {
        for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
      };
      const destroy = vi.fn(() => {
        if (destroyed) return;
        destroyed = true;
        emit("closed");
      });
      const panel = {
        isDestroyed: () => destroyed,
        hide,
        destroy,
        on: (event: string, listener: (...args: unknown[]) => void) => {
          listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
        },
        once: (event: string, listener: (...args: unknown[]) => void) => {
          const wrapped = (...args: unknown[]) => {
            listeners.get(event)?.delete(wrapped);
            listener(...args);
          };
          listeners.set(event, (listeners.get(event) ?? new Set()).add(wrapped));
        },
      };
      return { panel: panel as unknown as BaseWindow, hide, destroy, emit };
    };

    const created: Array<ReturnType<typeof createFakePanel>> = [];
    let quitting = false;
    let windowDestroyed = false;
    let onCloseResult = true;
    const onClose = vi.fn(() => onCloseResult);
    const onPanelChanged = vi.fn();
    const moveTo = vi.fn();
    const layoutConsole = vi.fn();
    const baseWindow = { isDestroyed: () => windowDestroyed } as unknown as BaseWindow;
    const host = createQuickPanelHost({
      window: {
        base: baseWindow,
        stack: { moveTo, layoutConsole } as unknown as Parameters<typeof createQuickPanelHost>[0]["window"]["stack"],
        isDestroyed: () => windowDestroyed,
      },
      createPanel: () => {
        const next = createFakePanel();
        created.push(next);
        return next.panel;
      },
      isQuitting: () => quitting,
      onClose,
      onPanelChanged,
    });

    const first = host.ensure();
    expect(first).toBe(created[0]!.panel);
    expect(onPanelChanged).toHaveBeenLastCalledWith(first);

    // 평상시 닫기(⌘W·Ctrl+W·Alt+F4)는 가로채 평소의 닫기 길로 보내고 패널을 살려 둔다.
    const preventNormal = vi.fn();
    created[0]!.emit("close", { preventDefault: preventNormal });
    expect(preventNormal).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(created[0]!.hide).not.toHaveBeenCalled();

    // 처리할 열린 창이 없으면 안전하게 숨긴다.
    onCloseResult = false;
    const preventFallback = vi.fn();
    created[0]!.emit("close", { preventDefault: preventFallback });
    expect(preventFallback).toHaveBeenCalledTimes(1);
    expect(created[0]!.hide).toHaveBeenCalledTimes(1);

    // 그래도 패널이 사라지면 스택을 콘솔로 되돌리고 다음 ensure()에서 새 패널을 되살린다.
    created[0]!.destroy();
    expect(host.current()).toBeNull();
    expect(moveTo).toHaveBeenCalledWith(baseWindow);
    const revived = host.ensure();
    expect(revived).toBe(created[1]!.panel);
    expect(revived).not.toBe(first);

    // 앱 종료 중에는 닫기를 막지 않는다.
    quitting = true;
    const preventQuit = vi.fn();
    created[1]!.emit("close", { preventDefault: preventQuit });
    expect(preventQuit).not.toHaveBeenCalled();
    expect(host.ensure()).toBe(created[1]!.panel);

    // 콘솔 창이 닫힐 때 되살아난 패널까지 정리한다.
    windowDestroyed = true;
    host.destroy();
    expect(created[1]!.destroy).toHaveBeenCalledTimes(1);
    expect(host.current()).toBeNull();
    expect(host.ensure()).toBeNull();
  });

  it("closes desktop panes and quick input via closePanel and recovers without throwing if the panel is destroyed", () => {
    vi.useFakeTimers();
    const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
    const displays: CompanionDisplaySource = {
      getPrimaryWorkArea: () => area,
      getAllDisplays: () => [{ id: 1, primary: true, workArea: area, bounds: area }],
      getDisplayMatching: () => ({ id: 1, primary: true, workArea: area, bounds: area }),
      subscribe: () => () => undefined,
    };
    const webContents = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    const consoleWindow = createFakeHostWindow();
    const panels: Array<ReturnType<typeof createFakeHostWindow>> = [];
    const makePanel = () => {
      const next = createFakeHostWindow();
      panels.push(next);
      return next;
    };
    let currentPanel = makePanel();
    const killPanel = (target: ReturnType<typeof createFakeHostWindow>) => {
      const gone = (): never => { throw new TypeError("Object has been destroyed"); };
      Object.assign(target.win, {
        isDestroyed: () => true, isVisible: gone, isFocused: gone, getBounds: gone, setBounds: gone,
        show: gone, showInactive: gone, hide: gone, focus: gone, blur: gone, setShape: gone, setIgnoreMouseEvents: gone,
      });
      target.emit("closed");
    };
    const getScreen = vi.fn((): CompanionScreenLike => {
      if (currentPanel.win.isDestroyed()) currentPanel = makePanel();
      const boundPanel = currentPanel;
      return {
        webContents,
        console: consoleWindow.win,
        panel: boundPanel.win,
        host: (where) => {
          if (where === "panel" && boundPanel.win.isDestroyed()) {
            throw new TypeError("Object has been destroyed");
          }
        },
      };
    });
    const controller = createCompanionController({
      platform: "win32",
      store: createInMemoryCompanionStore({ enabled: true, position: { xRatio: 0.8, yRatio: 0.8 } }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen,
      showMainWindow: vi.fn(),
      getBridge: () => ({ attach: () => () => undefined, emit: () => undefined }) as unknown as ScreenBridge,
    });
    try {
      controller.start();
      controller.prepareScreen();
      // 콘솔을 연 채 퀵 입력을 띄운 뒤 closePanel()은 콘솔은 두고 퀵 입력만 닫는다.
      controller.talk({ event: { type: "press" }, connectionId: "home", anchor: { x: 1100, y: 760 } });
      expect(controller.getChatTarget().talk.form).toBe("chat");
      expect(controller.getChatTarget().quickTalk?.form).toBe("quick");
      expect(controller.closePanel()).toBe(true);
      expect(controller.getChatTarget().quickTalk).toBeUndefined();
      expect(controller.getChatTarget().talk.form).toBe("chat");

      // 콘솔을 닫고 가운데 칸을 연 뒤 closePanel()로 닫고 다시 열 수 있다.
      controller.closeScreen();
      controller.openDesk({ center: true });
      expect(controller.getChatTarget().desk?.center).toBe(true);
      expect(controller.closePanel()).toBe(true);
      expect(controller.getChatTarget().desk?.center).toBe(false);
      controller.openDesk({ center: true });
      expect(controller.getChatTarget().desk?.center).toBe(true);

      // 퀵 입력도 closePanel()로 닫고 다시 열 수 있다.
      controller.closePanel();
      controller.talk({ event: { type: "press" }, connectionId: "home" });
      expect(controller.getChatTarget().talk.form).toBe("quick");
      expect(controller.closePanel()).toBe(true);
      expect(controller.getChatTarget().talk.form).toBe("away");

      // 그래도 패널이 파기되면 퀵 입력과 가운데 칸 모두 새 패널로 되살아난다.
      killPanel(panels[0]!);
      expect(() => controller.talk({ event: { type: "press" }, connectionId: "home" })).not.toThrow();
      expect(panels.length).toBe(2);
      expect(controller.getChatTarget().talk.form).toBe("quick");
      controller.closePanel();

      // 가운데 칸을 띄운 채 콘솔을 열었다가 패널이 죽은 뒤 콘솔을 X로 닫아도(finishChatClose -> restoreDesk) 예외 없이 되살아난다.
      controller.openDesk({ center: true });
      controller.revealScreen();
      expect(controller.getChatTarget().talk.form).toBe("chat");
      killPanel(panels[1]!);
      expect(() => controller.closeScreen()).not.toThrow();
      expect(panels.length).toBe(3);
      expect(controller.getChatTarget().desk?.center).toBe(true);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("preserves legacy and user-dragged commodore positions across size changes while respacing auto-placed entries", () => {
    const area: CompanionWorkArea = { x: 0, y: 0, width: 1600, height: 1080, scaleFactor: 1 };
    const { source: displays } = createFakeDisplays(area);
    const chat = createFakeScreen();
    const legacyPos = { xRatio: 0.42, yRatio: 0.55 };
    const draggedPos = { xRatio: 0.25, yRatio: 0.62 };
    const store = createInMemoryCompanionStore({
      enabled: true,
      // Legacy record written before placedByUser existed must be treated as user-placed.
      commodores: [{ connectionId: "home", commodoreId: "c-legacy", position: legacyPos }],
    });
    const controller = createCompanionController({
      platform: "win32",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    try {
      controller.start();
      controller.prepareScreen();
      controller.setCommodoreOut({ connectionId: "home", commodoreId: "c-auto", out: true });
      controller.setCommodoreOut({ connectionId: "home", commodoreId: "taskforce:11111111-1111-4111-8111-111111111111", out: true });
      controller.setCommodoreOut({ connectionId: "home", commodoreId: "c-dragged", out: true });
      controller.savePosition({ ...draggedPos, commodore: { connectionId: "home", commodoreId: "c-dragged" } });

      // Auto-placed entries explicitly persist placedByUser: false; legacy and dragged persist true.
      const savedBefore = store.load().commodores ?? [];
      expect(savedBefore.find((c) => c.commodoreId === "c-legacy")?.placedByUser).toBe(true);
      expect(savedBefore.find((c) => c.commodoreId === "c-dragged")?.placedByUser).toBe(true);
      expect(savedBefore.find((c) => c.commodoreId === "c-auto")?.placedByUser).toBe(false);
      expect(savedBefore.find((c) => c.commodoreId === "taskforce:11111111-1111-4111-8111-111111111111")?.placedByUser).toBe(false);

      // Enlarging to Large (112px) respaces auto-placed entries without moving legacy or dragged ones.
      controller.setPreferences({ actorSize: 112 });
      const byId = (id: string) => controller.getState().commodores?.find((c) => c.commodoreId === id)?.position;
      expect(byId("c-legacy")).toEqual(legacyPos);
      expect(byId("c-dragged")).toEqual(draggedPos);

      const autoPos = byId("c-auto")!;
      const roomPos = byId("taskforce:11111111-1111-4111-8111-111111111111")!;
      const sameColumn = Math.abs(autoPos.xRatio - roomPos.xRatio) < 0.1;
      if (sameColumn) {
        expect(Math.abs(autoPos.yRatio - roomPos.yRatio) * area.height).toBeGreaterThanOrEqual(112 * 2.25);
      } else {
        expect(Math.abs(autoPos.xRatio - roomPos.xRatio) * area.width).toBeGreaterThanOrEqual(112 * 1.9);
      }

      // Returning to default "auto" restores COMMODORE_SLOTS for auto-placed entries only.
      controller.setPreferences({ actorSize: "auto" });
      expect(byId("c-legacy")).toEqual(legacyPos);
      expect(byId("c-dragged")).toEqual(draggedPos);
      expect(byId("c-auto")).toEqual({ xRatio: 0.915, yRatio: 0.74 });
    } finally {
      controller.dispose();
    }
  });

  it("forces quick input visible when chatReady never arrives within timeout (W7 recovery)", () => {
    vi.useFakeTimers();
    const area: CompanionWorkArea = { x: 0, y: 0, width: 3200, height: 1285, scaleFactor: 1 };
    const { source: displays } = createFakeDisplays(area);
    const chat = createFakeScreen();
    const controller = createCompanionController({
      platform: "win32",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    try {
      controller.start();
      controller.prepareScreen();
      controller.talk({ event: { type: "close" } });
      chat.panel.win.setOpacity.mockClear();
      // Open quick input at 100% scale bottom-right without ever receiving drawn/chatReady.
      controller.talk({ event: { type: "press" }, anchor: { x: 2925, y: 1068, actorSize: 45 } });
      chat.webContents.emit("did-finish-load");
      expect(chat.panel.win.setOpacity).toHaveBeenCalledWith(0);
      vi.advanceTimersByTime(1600);
      expect(chat.panel.win.setOpacity).toHaveBeenLastCalledWith(1);
      expect(controller.getChatTarget().talk.form).toBe("quick");
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps macOS overlay above desk panels, dismisses Quick Input on desktop press without blurring pinned panels, and preserves focus on desk clicks", async () => {
    vi.useFakeTimers();
    const area: CompanionWorkArea = { x: 0, y: 0, width: 1600, height: 1000, scaleFactor: 1 };
    let cursor = { x: 600, y: 400 };
    let pressed = false;
    const { source: baseDisplays } = createFakeDisplays(area);
    const displays: CompanionDisplaySource = {
      ...baseDisplays,
      getCursorScreenPoint: () => cursor,
    };
    const chat = createFakeScreen();
    const bridgeEvents: Array<{ readonly topic: string; readonly payload: unknown }> = [];
    const fakeBridge = {
      attach: vi.fn(() => () => undefined),
      emit: vi.fn((topic: string, payload: unknown) => { bridgeEvents.push({ topic, payload }); }),
    } as unknown as ScreenBridge;
    let overlayRef: ReturnType<typeof createFakeOverlayWindow> | null = null;
    const restoreFrontmostApp = vi.fn();
    let thirdPartyFullScreen = false;
    const spaceListeners: Array<() => void> = [];
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays,
      captureFrontmostApp: () => 4321,
      restoreFrontmostApp,
      isThirdPartyFullScreenSpace: () => thirdPartyFullScreen,
      detectMacFullScreenSpace: async () => thirdPartyFullScreen,
      subscribeActiveSpace: (listener) => {
        spaceListeners.push(listener);
        return () => {
          const i = spaceListeners.indexOf(listener);
          if (i >= 0) spaceListeners.splice(i, 1);
        };
      },
      isPointerPressed: () => pressed,
      createOverlayWindow: (wa) => {
        overlayRef = createFakeOverlayWindow(wa);
        return overlayRef.win;
      },
      getScreen: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      controller.prepareScreen();
      controller.talk({ event: { type: "close" } });
      expect(overlayRef!.alwaysOnTopCalls).toContainEqual({ flag: true, level: "floating", relativeLevel: 1 });

      // Open pinned Left panel and report its rect.
      controller.openDesk({ left: true });
      controller.setDesk({
        rects: [
          { x: 0, y: 0, width: 280, height: 1000 },
        ],
        left: 280,
        center: null,
        view: null,
        talking: null,
        heard: 0,
        settled: true,
      });

      // Hovering an avatar overlapping the Left panel still forwards pointer coordinates to overlay.
      cursor = { x: 240, y: 300 };
      bridgeEvents.length = 0;
      overlayRef!.webContents.emit("did-finish-load");
      expect(bridgeEvents).toContainEqual({
        topic: "companion.pointerChanged",
        payload: { inside: true, x: 240, y: 300 },
      });

      // Opening Quick Input lifts the overlay above the panel.
      overlayRef!.moveTopCalls.mockClear();
      controller.talk({ event: { type: "press" }, anchor: { x: 1000, y: 500, actorSize: 56 } });
      vi.advanceTimersByTime(300);
      expect(controller.getChatTarget().talk.form).toBe("quick");
      expect(overlayRef!.moveTopCalls).toHaveBeenCalled();

      // Clicking inside a desk panel while Quick Input is open closes Quick Input without restoring an external app or blurring the panel.
      chat.panel.blurCalls.mockClear();
      restoreFrontmostApp.mockClear();
      controller.talk({ event: { type: "outside" } }, true);
      expect(controller.getChatTarget().talk.form).toBe("away");
      expect(restoreFrontmostApp).not.toHaveBeenCalled();
      expect(chat.panel.blurCalls).not.toHaveBeenCalled();
      expect(controller.getChatTarget().desk?.left).toBe(true);

      // Reopen Quick Input, then click empty desktop (outside panel & overlay): notePress dismisses Quick Input while keeping pinned panels open.
      controller.talk({ event: { type: "press" }, anchor: { x: 1000, y: 500, actorSize: 56 } });
      vi.advanceTimersByTime(300);
      expect(controller.getChatTarget().talk.form).toBe("quick");
      cursor = { x: 500, y: 500 };
      vi.advanceTimersByTime(20);
      pressed = true;
      vi.advanceTimersByTime(20);
      pressed = false;
      expect(controller.getChatTarget().talk.form).toBe("away");
      expect(controller.getChatTarget().desk?.left).toBe(true);
      expect(chat.panel.blurCalls).not.toHaveBeenCalled();
      expect(restoreFrontmostApp).not.toHaveBeenCalled();
      expect(chat.live).toBe(chat.panel.win);
      expect(chat.fullScreenPanel.win.isVisible()).toBe(false);

      // Entering a third-party Fullscreen Space hides the Desktop panel and routes shortcut Quick Input
      // to the dedicated NonactivatingPanel fullScreenPanel so it floats over the fullscreen app without switching Spaces,
      // and closing Quick Input hides fullScreenPanel and restores focus to the fullscreen app even when Left is pinned.
      thirdPartyFullScreen = true;
      for (const listener of spaceListeners) listener();
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.panel.win.isVisible()).toBe(false);
      expect(chat.fullScreenPanel.win.isVisible()).toBe(false);

      restoreFrontmostApp.mockClear();
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(300);
      expect(controller.getChatTarget().talk.form).toBe("quick");
      expect(controller.getChatTarget().desk).toBeUndefined();
      expect(chat.live).toBe(chat.fullScreenPanel.win);
      expect(chat.fullScreenPanel.win.isVisible()).toBe(true);
      expect(chat.panel.win.isVisible()).toBe(false);

      controller.talk({ event: { type: "close" } }, true);
      await vi.advanceTimersByTimeAsync(350);
      expect(controller.getChatTarget().talk.form).toBe("away");
      expect(chat.fullScreenPanel.win.isVisible()).toBe(false);
      expect(restoreFrontmostApp).toHaveBeenCalledWith(4321);

      // Returning to a normal Desktop Space restores the Desktop panel and pinned Left panel.
      thirdPartyFullScreen = false;
      for (const listener of spaceListeners) listener();
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.live).toBe(chat.panel.win);
      expect(chat.panel.win.isVisible()).toBe(true);
      expect(controller.getChatTarget().desk?.left).toBe(true);

      // Returning to a Desktop Space while fullscreen Quick Input is still open moves back to the Desktop panel
      // and republishes chatTargetChanged so pinned desktop cards reappear without waiting for another action.
      thirdPartyFullScreen = true;
      for (const listener of spaceListeners) listener();
      await vi.advanceTimersByTimeAsync(10);
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(300);
      expect(chat.live).toBe(chat.fullScreenPanel.win);
      expect(controller.getChatTarget().desk).toBeUndefined();
      bridgeEvents.length = 0;
      thirdPartyFullScreen = false;
      for (const listener of spaceListeners) listener();
      await vi.advanceTimersByTimeAsync(10);
      expect(chat.live).toBe(chat.panel.win);
      expect(chat.panel.win.isVisible()).toBe(true);
      expect(bridgeEvents.findLast((e) => e.topic === "companion.chatTargetChanged")?.payload).toMatchObject({
        talk: { form: "quick" },
        desk: { left: true },
      });
      controller.talk({ event: { type: "close" } }, true);
      await vi.advanceTimersByTimeAsync(350);

      // Even with hideOnFullScreen disabled and a pinned Center card, Space changes route Quick Input to fullScreenPanel
      // over fullscreen apps instead of taking the desktop askDesk shortcut, and back to the Desktop panel on Desktop Spaces.
      controller.setPreferences({ hideOnFullScreen: false });
      controller.openDesk({ left: true, center: true, pins: { left: true, center: true } });
      thirdPartyFullScreen = true;
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(700);
      expect(chat.live).toBe(chat.fullScreenPanel.win);
      expect(chat.fullScreenPanel.win.isVisible()).toBe(true);
      expect(chat.panel.win.isVisible()).toBe(false);
      thirdPartyFullScreen = false;
      for (const listener of spaceListeners) listener();
      await vi.advanceTimersByTimeAsync(750);
      expect(chat.live).toBe(chat.panel.win);
      expect(chat.panel.win.isVisible()).toBe(true);
      expect(chat.fullScreenPanel.win.isVisible()).toBe(false);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
});
