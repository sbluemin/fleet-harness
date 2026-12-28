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
  type CompanionOverlayBootstrapData,
  type CompanionWorkArea,
} from "../bridge/index.js";
import { ADMIRAL_TALK_AWAY, type AdmiralTalk } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_COMPANION_OVERLAY_URL,
  DESKTOP_SCREEN_ENTRY_URL,
} from "../src/app-scheme.js";
import {
  COMPANION_CHAT_ANCHOR_CLEARANCE_X,
  computeCompanionChatBounds,
  type CompanionBounds,
} from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import {
  createCompanionController,
  createElectronCompanionDisplaySource,
  type CompanionChatWindowLike,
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
import { isAdmiralOnDeck, type CompanionResizeChatInput } from "../bridge/companion.js";
import type { WebContents } from "electron";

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
  const alwaysOnTopCalls: Array<{ readonly flag: boolean; readonly level?: string }> = [];
  const workspacesCalls: Array<{ readonly visible: boolean; readonly options?: unknown }> = [];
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
    setAlwaysOnTop: (flag, level) => {
      alwaysOnTopCalls.push({ flag, ...(level ? { level } : {}) });
    },
    setVisibleOnAllWorkspaces: (flag, options) => {
      workspacesCalls.push({ visible: flag, options });
    },
    showInactive: () => { visible = true; },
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
    loadedUrls,
    getBounds: () => bounds,
    emit,
  };
}

function createFakeChatWindow(initialBounds: CompanionBounds = { x: 0, y: 0, width: 1, height: 1 }) {
  const webContents = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let destroyed = false;
  let visible = false;
  let bounds: CompanionBounds = { ...initialBounds };
  let viewport: CompanionBounds | null = null;
  const loadedUrls: string[] = [];
  const showCalls = vi.fn(() => { visible = true; });
  const focusCalls = vi.fn();
  const blurCalls = vi.fn();
  const hideCalls = vi.fn(() => { visible = false; });
  const ignoreCalls: boolean[] = [];

  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of [...(listeners.get(event) ?? [])]) {
      listener(...args);
    }
  };

  const win: CompanionChatWindowLike = {
    webContents,
    isDestroyed: () => destroyed,
    isVisible: () => visible && !destroyed,
    isFocused: () => visible && !destroyed,
    setOpacity: vi.fn(),
    getBounds: () => ({ ...bounds }),
    setIgnoreMouseEvents: (ignore) => { ignoreCalls.push(ignore); },
    setShape: vi.fn(),
    setBounds: (next) => { bounds = { ...next }; },
    setViewport: (next) => { viewport = next; },
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    show: showCalls,
    showInactive: showCalls,
    focus: focusCalls,
    blur: blurCalls,
    hide: hideCalls,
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
    showCalls,
    focusCalls,
    blurCalls,
    hideCalls,
    ignoreCalls,
    getBounds: () => bounds,
    getViewport: () => viewport,
    emit,
  };
}

/** The chat window is a transparent room. What a person sees is the card, so placement is about the card on the screen. */
function cardOnScreen(chat: ReturnType<typeof createFakeChatWindow>, controller: Pick<CompanionController, "getChatTarget">): CompanionBounds {
  const { x, y } = chat.getBounds();
  const { card } = controller.getChatTarget();
  const viewport = chat.getViewport();
  return { ...card, x: x + (viewport?.x ?? 0) + card.x, y: y + (viewport?.y ?? 0) + card.y };
}

function dragChatEdge(controller: Pick<CompanionController, "resizeChat">, edge: CompanionResizeChatInput["edge"], dx: number, dy: number): void {
  controller.resizeChat({ edge, dx: 0, dy: 0, phase: "start" });
  controller.resizeChat({ edge, dx, dy, phase: "move" });
  controller.resizeChat({ edge, dx, dy, phase: "end" });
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
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
      getChatWindow: () => {
        const fake = createFakeChatWindow();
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

    // Hiding Admiral persists snoozed: true and survives a restart (including quit/update).
    first.setSnoozed(true);
    expect(saved.snoozed).toBe(true);
    expect(first.getState()).toMatchObject({ snoozed: true, overlayVisible: false });
    first.prepareForQuit();
    expect(saved.snoozed).toBe(true);
    first.dispose();

    const restarted = makeController();
    restarted.start();
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false });
    expect(overlays).toHaveLength(1);

    // While hidden, openFlow / openChat / summonChat open only the window and keep the floating Admiral hidden.
    expect(restarted.openFlow({ connectionId: "home", direct: true })).toEqual({ ok: true });
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false, chatOpen: true, flowOpen: true });
    expect(overlays).toHaveLength(1);
    expect(chats).toHaveLength(1);
    restarted.talk({ event: { type: "close" } });
    expect(emitted.some((e) => e.topic === "companion.flowClosed")).toBe(true);

    restarted.summonChat();
    expect(restarted.getState()).toMatchObject({ snoozed: true, overlayVisible: false, chatOpen: true });
    restarted.talk({ event: { type: "close" } });

    // Unhiding from the menu restores the floating Admiral and clears persisted snoozed.
    restarted.setSnoozed(false);
    expect(saved.snoozed).toBeUndefined();
    expect(restarted.getState()).toMatchObject({ snoozed: false, overlayVisible: true });
    expect(overlays).toHaveLength(2);
    restarted.dispose();
  });

  it("runs always-on alongside the main window, steps back only while The World is visible, and stays visible over own full-screen Console", () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
      getChatWindow: () => {
        const fake = createFakeChatWindow();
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

    // The last used WSL Console becomes the default target, and stays one while WSL is stopped and off the list.
    const home = { id: "home", kind: "home", label: "Home" } as const;
    controller.setConnections([home, { id: "wsl-1", kind: "wsl", label: "Ubuntu" }]);
    controller.setServerConnectionId("wsl-1");
    controller.setConnections([home]);
    expect(controller.getState()).toMatchObject({ homeConnectionId: "home", serverConnectionId: "wsl-1", enabled: true, overlayVisible: true });
    expect(controller.getState().connections?.map(({ id, label }) => `${id} ${label}`)).toEqual(["home Home", "wsl-1 Ubuntu"]);
    expect(controller.getChatTarget().connectionId).toBe("wsl-1");
    controller.setServerConnectionId(null);
    controller.setConnections([home]);
    expect(controller.getState()).toMatchObject({ serverConnectionId: "home", connections: [home] });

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

    // Entering The World hides the desktop Admiral; minimizing or hiding Console or exiting World restores it.
    controller.openChat();
    controller.setWorldVisible(true);
    expect(controller.getState().chatOpen).toBe(true);
    expect(chats[0]!.win.isVisible()).toBe(true);
    expect(controller.getState()).toMatchObject({ overlayVisible: false, worldHidden: true });
    expect(controller.getOverlayBootstrapData().overlayVisible).toBe(false);
    controller.setMainWindowMinimized(true);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });
    controller.setMainWindowMinimized(false);
    expect(controller.getState()).toMatchObject({ overlayVisible: false, worldHidden: true });
    controller.setWorldVisible(false);
    expect(controller.getState()).toMatchObject({ overlayVisible: true, worldHidden: false });

    // Own full-screen Console stays exempted even with hideOnFullScreen enabled.
    ownFullScreen = true;
    controller.notifyMainWindowFullScreenChanged();
    expect(overlay.workspacesCalls.at(-1)).toEqual({ visible: true, options: { visibleOnFullScreen: true, skipTransformProcessType: true } });

    // A fullscreen close must keep the pre-Space bounds until macOS restores them.
    const original = cardOnScreen(chats[0]!, controller);
    const pending: Array<() => void> = [];
    chats[0]!.win.deferFullScreenClose = (close) => { pending.push(close); return true; };
    controller.notifyMainWindowFullScreenChanged(true);
    controller.closeScreen();
    expect(controller.getState().chatOpen).toBe(true);
    controller.notifyMainWindowFullScreenChanged(false);
    expect(cardOnScreen(chats[0]!, controller)).toEqual(original);
    pending[0]!();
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
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
      getChatWindow: () => {
        const fake = createFakeChatWindow();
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
      event: { type: "chat" },
      anchor: { x: 1380, y: 780 },
    });
    expect(chats).toHaveLength(1);
    const chat = chats[0]!;
    expect(chat.showCalls).toHaveBeenCalledTimes(1);
    expect(chat.focusCalls).toHaveBeenCalledTimes(1);
    // A new window stays invisible until its composer can take keys, so nobody types into a page that drops them.
    expect(chat.win.setOpacity).toHaveBeenLastCalledWith(0);
    controller.chatReady();
    await vi.waitFor(() => expect(chat.win.setOpacity).toHaveBeenLastCalledWith(1));

    // Bounds must stay clamped inside workArea (anchor near right-bottom flips left with clearance and clamps y).
    const chatBounds = cardOnScreen(chat, controller);
    expect(chatBounds.x + chatBounds.width).toBe(workArea.x + 1380 - COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    expect(chatBounds).toMatchObject({ width: 460, height: 620 });
    expect(chatBounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(chatBounds.x + chatBounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(chatBounds.y).toBeGreaterThanOrEqual(workArea.y);
    expect(chatBounds.y + chatBounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);

    // Preload synchronous bootstrap sees the first request immediately.
    bridge.attach(chat.webContents, { role: "main", windowId: "main" });
    const initialBootstrap = ipc.sendSyncBootstrap(chat.webContents) as DesktopBootstrapData;
    expect(initialBootstrap.companionChat.talk.form).toBe("chat");
    expect(initialBootstrap.companionChat.connectionId).toBe("home");

    dragChatEdge(controller, "se", 530 - chatBounds.width, 485 - chatBounds.height);
    expect(cardOnScreen(chat, controller)).toEqual({ ...chatBounds, width: 530, height: 485 });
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
      card: controller.getChatTarget().card,
      hop: { phase: "open", anchor: { x: 200, y: 200 } },
    });

    // Closing chat blurs + hides chat window (returning input to underlying app) and leaves the Admiral reachable.
    controller.setPointerPassthrough(false);
    controller.talk({ event: { type: "close" } });
    expect(chat.blurCalls).toHaveBeenCalledTimes(1);
    expect(chat.hideCalls).toHaveBeenCalledTimes(1);
    expect(overlay.ignoreCalls.at(-1)?.ignore).toBe(false);
    await ipc.invokeCall(overlay.webContents, input, { passthrough: true, shape: [] });
    expect(overlay.ignoreCalls.at(-1)?.ignore).toBe(true);
    expect(overlay.win.setShape).not.toHaveBeenCalledWith([]);
    expect(controller.getState().chatOpen).toBe(false);
    expect(controller.getState().chatConnectionId).toBeNull();

    // Switching to another app leaves the chat visible without taking focus back.
    controller.talk({ event: { type: "chat" }, anchor: { x: 300, y: 300 } });
    expect(chat.win.isVisible()).toBe(true);
    expect(chat.webContents.sent.findLast((m) => m.envelope.topic === "companion.chatTargetChanged")?.envelope.payload)
      .toMatchObject({
        talk: { ...ADMIRAL_TALK_AWAY, form: "chat", openComposer: true, selectionNonce: 3 },
        connectionId: "home",
        card: controller.getChatTarget().card,
        hop: { phase: "open", anchor: { x: 300, y: 300 } },
      });
    chat.emit("blur");
    expect(chat.win.isVisible()).toBe(true);
    expect(controller.getState().chatOpen).toBe(true);
    expect(chat.blurCalls).toHaveBeenCalledTimes(1);

    controller.talk({ event: { type: "chat" }, anchor: { x: 200, y: 200 } });
    expect(controller.closeScreen()).toBe(true);
    expect(chat.win.isDestroyed()).toBe(false);
    expect(controller.getState().chatOpen).toBe(false);

    // Quick input becomes the chat inside a window that stays put and keeps its focus, so an IME composition survives.
    controller.talk({ event: { type: "press" }, anchor: { x: 1380, y: 780 } });
    const room = chat.getBounds();
    const quickCard = cardOnScreen(chat, controller);
    const presented = [chat.showCalls.mock.calls.length, chat.focusCalls.mock.calls.length];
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
    const latestWinShape = (chat.win.setShape as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as CompanionBounds[];
    expect(latestWinShape.length).toBe(3);
    expect(controller.getChatTarget().quickOccupied?.y).toBeLessThan(quickCard.y);
    controller.talk({ event: { type: "chat" } });
    expect(controller.getChatTarget().talk.form).toBe("chat");
    expect(cardOnScreen(chat, controller)).toMatchObject({ width: 530, height: 485 });
    expect(chat.getBounds()).toEqual(room);
    expect([chat.showCalls.mock.calls.length, chat.focusCalls.mock.calls.length]).toEqual(presented);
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
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
      getChatWindow: () => {
        const fake = createFakeChatWindow();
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
    controller.talk({ event: { type: "chat" }, anchor: { x: 100, y: 100 } });
    expect(overlays[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.win.isDestroyed()).toBe(false);

    // While companion is enabled and not quitting, closing the main window hides it and keeps both companion windows alive.
    const beforeQuitCloseEvent = { preventDefault: vi.fn() };
    for (const listener of mainCloseListeners) listener(beforeQuitCloseEvent);
    expect(beforeQuitCloseEvent.preventDefault).toHaveBeenCalledOnce();
    expect(mainWindow.hide).toHaveBeenCalledTimes(1);
    expect(overlays[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.win.isDestroyed()).toBe(false);
    expect(overlays[0]!.win.isVisible()).toBe(true);
    expect(chats[0]!.win.isVisible()).toBe(true);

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
        observedAtQuitAndInstall.chatDestroyed = chats[0]!.win.isDestroyed();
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
    expect(chats[0]!.win.isDestroyed()).toBe(false);
  });

  it("clamps chat bounds strictly inside small work areas and keeps open companion windows in bounds across DPI changes", () => {
    const small: CompanionWorkArea = { x: 100, y: 50, width: 420, height: 420, scaleFactor: 1 };
    const bounds = computeCompanionChatBounds(small, { x: 410, y: 410 });
    expect(bounds.x).toBeGreaterThanOrEqual(small.x);
    expect(bounds.y).toBeGreaterThanOrEqual(small.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(small.x + small.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(small.y + small.height);

    // Stale anchor coordinates from a wider workArea must still clamp strictly inside the smaller area.
    const shrunk125: CompanionWorkArea = { x: 0, y: 0, width: 1580, height: 850, scaleFactor: 1.25 };
    const shrunk150: CompanionWorkArea = { x: 0, y: 0, width: 1316, height: 709, scaleFactor: 1.5 };
    for (const area of [shrunk125, shrunk150]) {
      const clamped = computeCompanionChatBounds(area, { x: 1804, y: 900 });
      expect(clamped.x).toBeGreaterThanOrEqual(area.x);
      expect(clamped.y).toBeGreaterThanOrEqual(area.y);
      expect(clamped.x + clamped.width).toBeLessThanOrEqual(area.x + area.width);
      expect(clamped.y + clamped.height).toBeLessThanOrEqual(area.y + area.height);
    }

    vi.useFakeTimers();
    try {
      const area100: CompanionWorkArea = { x: 0, y: 0, width: 1974, height: 1063, scaleFactor: 1 };
      const displays = createFakeDisplays(area100);
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
        getChatWindow: () => {
          const fake = createFakeChatWindow();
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
      controller.talk({ event: { type: "chat" }, anchor: { x: 1804, y: 900, actorSize: 45 } });
      const overlay = overlays[0]!;
      const chat = chats[0]!;
      expect(cardOnScreen(chat, controller)).toMatchObject({ x: 1268, width: 460, height: 620 });

      // 100% -> 125% -> 150%: anchor scales with workArea and card stays strictly inside bounds.
      displays.setWorkArea(shrunk125);
      const card125 = cardOnScreen(chat, controller);
      expect(card125.x).toBeGreaterThanOrEqual(0);
      expect(card125.x + card125.width).toBeLessThanOrEqual(shrunk125.width);
      expect(card125.y).toBeGreaterThanOrEqual(0);
      expect(card125.y + card125.height).toBeLessThanOrEqual(shrunk125.height);
      expect(targets.at(-1)?.hop?.anchor?.x).toBeLessThan(shrunk125.width);

      displays.setWorkArea(shrunk150);
      const card150 = cardOnScreen(chat, controller);
      expect(card150.x).toBeGreaterThanOrEqual(0);
      expect(card150.x + card150.width).toBeLessThanOrEqual(shrunk150.width);
      expect(card150.y).toBeGreaterThanOrEqual(0);
      expect(card150.y + card150.height).toBeLessThanOrEqual(shrunk150.height);

      // 150% -> 100%: simulate Windows WM_DPICHANGED reverting both windows back to the 150% size.
      displays.setWorkArea(area100);
      overlay.win.setBounds({ x: 0, y: 0, width: shrunk150.width, height: shrunk150.height });
      chat.win.setBounds({ x: 0, y: 0, width: shrunk150.width, height: shrunk150.height });
      const shapesBeforeSettle = vi.mocked(chat.win.setShape!).mock.calls.length;
      vi.advanceTimersByTime(200);
      expect(overlay.getBounds()).toEqual({ x: 0, y: 0, width: area100.width, height: area100.height });
      expect(chat.getBounds()).toEqual({ x: 0, y: 0, width: area100.width, height: area100.height - 1 });
      expect(vi.mocked(chat.win.setShape!).mock.calls.length).toBeGreaterThan(shapesBeforeSettle);

      // User-moved card stays put when it fits inside the new workArea, clamps only on overflow, and restores on grow-back.
      controller.moveChat({ x: 120, y: 60, phase: "start" });
      controller.moveChat({ x: 120, y: 60, phase: "move" });
      controller.moveChat({ x: 120, y: 60, phase: "end" });
      expect(cardOnScreen(chat, controller)).toMatchObject({ x: 120, y: 60, width: 460, height: 620 });

      displays.setWorkArea(shrunk125);
      expect(cardOnScreen(chat, controller)).toMatchObject({ x: 120, y: 60, width: 460, height: 620 });

      displays.setWorkArea(shrunk150);
      const clampedMoved = cardOnScreen(chat, controller);
      expect(clampedMoved.x).toBe(120);
      expect(clampedMoved.y + clampedMoved.height).toBeLessThanOrEqual(shrunk150.height);

      displays.setWorkArea(area100);
      expect(cardOnScreen(chat, controller)).toMatchObject({ x: 120, y: 60, width: 460, height: 620 });

      // Quick input and planning deck also stay inside the scaled workArea.
      controller.talk({ event: { type: "close" } });
      controller.talk({ event: { type: "press" }, anchor: { x: 1804, y: 900, actorSize: 45 } });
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
        getChatWindow: () => createFakeChatWindow().win,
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
      controller.talk({ event: { type: "chat" }, connectionId: "home" });
      expect(controller.getState()).toMatchObject({ chatOpen: true, chatInFront: true, overlayVisible: false });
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
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const targets: { readonly talk: { readonly form: string }; readonly deck?: { readonly anchor: unknown; readonly placed?: true; readonly area: unknown }; readonly hop?: { readonly seq: number }; readonly card: CompanionBounds }[] = [];
      const restoreFrontmostApp = vi.fn();
      let pressed = false;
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
        isPointerPressed: () => pressed,
        captureFrontmostApp: () => 777,
        restoreFrontmostApp,
        createOverlayWindow: (area) => {
          const fake = createFakeOverlayWindow(area);
          overlays.push(fake);
          return fake.win;
        },
        getChatWindow: () => {
          const fake = createFakeChatWindow();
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
      expect(chat.win.isVisible()).toBe(true);
      expect(restoreFrontmostApp).not.toHaveBeenCalled();
      controller.setDeck({ rects: [], moving: false, gone: true });
      expect(state()).toEqual([false, false]);
      vi.advanceTimersByTime(200);
      expect(chat.win.isVisible()).toBe(false);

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

      // Going from the deck to Flow never sends the Admiral back to the desktop on the way.
      controller.talk({ event: { type: "flow" } });
      expect(targets.at(-1)).toMatchObject({ talk: { form: "chat", openFlow: true }, hop: { phase: "open" } });
      expect(controller.getState().chatAvatarHeld).toBe(true);
      controller.chatHop({ phase: "landed", seq: targets.at(-1)!.hop!.seq });

      // On Mac a drag holds the window still over the work area and slides only the card. Moving both tears the card.
      const small = chat.getBounds();
      const card = targets.at(-1)!.card;
      const held = cardOnScreen(chat, controller);
      expect(small.width).toBeLessThan(1280);
      const setBounds = vi.spyOn(chat.win, "setBounds");
      pressed = true;
      controller.moveChat({ x: card.x, y: card.y, phase: "start" });
      for (const step of [10, 20, 30]) controller.moveChat({ x: card.x - step, y: card.y, phase: "move" });
      expect(setBounds.mock.calls).toEqual([[screenOf(areas[1]!)]]);
      expect(cardOnScreen(chat, controller)).toEqual({ ...held, x: held.x - 30 });
      controller.moveChat({ x: card.x - 30, y: card.y, phase: "end" });
      expect(chat.getBounds()).toMatchObject({ width: small.width, height: small.height });
      expect(cardOnScreen(chat, controller)).toEqual({ ...held, x: held.x - 30 });
      // A release the screen never reports must not leave a screen-sized window taking every click.
      controller.moveChat({ x: card.x - 30, y: card.y, phase: "start" });
      controller.moveChat({ x: card.x, y: card.y, phase: "move" });
      vi.advanceTimersByTime(1_000);
      expect(chat.getBounds()).toEqual(screenOf(areas[1]!));
      pressed = false;
      vi.advanceTimersByTime(1_000);
      expect(chat.getBounds()).toEqual(small);
      expect(cardOnScreen(chat, controller)).toEqual(held);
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

  it("coordinates chat avatar hop drawn/landed/gone, stale seq, rapid reversals, and display carry", async () => {
    vi.useFakeTimers();
    try {
      const areas = [
        { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 },
        { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 2 },
      ];
      let cursor = { x: 400, y: 300 };
      const displays: CompanionDisplaySource = {
        getPrimaryWorkArea: () => areas[0]!,
        getAllDisplays: () => [
          { id: 1, primary: true, workArea: areas[0]!, bounds: areas[0]! },
          { id: 2, primary: false, workArea: areas[1]!, bounds: areas[1]! },
        ],
        getDisplayMatching: (bounds) => {
          const hit = bounds.x >= 1440 ? 1 : 0;
          return { id: hit + 1, primary: hit === 0, workArea: areas[hit]!, bounds: areas[hit]! };
        },
        getCursorScreenPoint: () => cursor,
        subscribe: () => () => undefined,
      };
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const targets: Array<{ talk: AdmiralTalk; card: CompanionBounds; enlarge?: string; hop?: { phase: string; seq: number; anchor: CompanionAnchor | null } }> = [];
      let saved: CompanionPrefs = { enabled: true, position: { xRatio: 0.8, yRatio: 0.8 } };
      const showMainWindow = vi.fn();
      const controller = createCompanionController({
        platform: "win32",
        store: { load: () => saved, save: (next) => { saved = next; } },
        initialLocale: "ko",
        initialTheme: "dark",
        initialHomeConnectionId: "home",
        displays,
        createOverlayWindow: (workArea) => {
          const fake = createFakeOverlayWindow(workArea);
          overlays.push(fake);
          return fake.win;
        },
        getChatWindow: () => {
          const fake = createFakeChatWindow();
          fake.focusCalls.mockImplementation(() => fake.emit("focus"));
          chats.push(fake);
          return fake.win;
        },
        showMainWindow,
        getBridge: () => ({
          attach: () => () => undefined,
          emit: (topic: string, payload: unknown) => {
            if (topic === "companion.chatTargetChanged") targets.push(payload as typeof targets[number]);
          },
        }) as unknown as ScreenBridge,
      });
      const near: CompanionAnchor = { x: 1200, y: 760, actorSize: 45 };
      controller.enter();
      controller.prepareScreen();
      controller.setWorldVisible(true);
      controller.closeScreen();
      controller.setMainWindowVisible(false);
      controller.reportAnchor(near);
      controller.summonChat();
      vi.advanceTimersByTime(700);
      const chat = chats[0]!;
      controller.setMainWindowVisible(true);
      controller.notifyMainWindowFocused();
      // Reusing the window for quick input must not revive The World or reveal its last frame.
      const size = { height: 80, top: 0, right: 0, bottom: 0, left: 0 };
      controller.setQuickSize({ ...size, drawn: false });
      vi.advanceTimersByTime(2_000);
      expect(chat.win.setOpacity).toHaveBeenLastCalledWith(0);
      expect(controller.getState().overlayVisible).toBe(true);
      controller.setQuickSize({ ...size, drawn: true });
      vi.advanceTimersByTime(100);
      expect(chat.win.setOpacity).toHaveBeenLastCalledWith(1);
      controller.summonChat();
      controller.setWorldVisible(false);
      const openSeq = targets.at(-1)!.hop!.seq;
      expect(targets.at(-1)!.hop?.phase).toBe("open");
      expect(controller.getState().chatAvatarHeld).toBe(false);
      const lastShape = () => vi.mocked(chat.win.setShape!).mock.calls.at(-1)?.[0];
      // The Windows host stays short of maximization during flight. Outside clicks still pass through.
      expect(chat.getBounds()).toEqual({ x: 0, y: 0, width: 1440, height: 899 });
      expect(lastShape()).toEqual([chat.getBounds()]);
      cursor = { x: 10, y: 10 };
      vi.advanceTimersByTime(32);
      expect(chat.ignoreCalls.at(-1)).toBe(true);

      // The flight avatar waits for the desktop Admiral to stand, but not for one that never answers.
      const answered = vi.fn();
      void Promise.resolve(controller.chatHop({ phase: "leaving", seq: openSeq })).then(answered);
      controller.stood(targets.at(-1)!.talk.selectionNonce - 1);
      await Promise.resolve();
      expect(answered).not.toHaveBeenCalled();
      vi.advanceTimersByTime(300);
      await vi.waitFor(() => expect(answered).toHaveBeenCalled());
      expect(controller.chatHop({ phase: "leaving", seq: openSeq })).toEqual({ ok: true });

      // Stale seq is ignored; drawn hides the overlay Admiral; landed clips Windows shape back to card.
      controller.chatHop({ phase: "drawn", seq: openSeq + 99 });
      expect(controller.getState().chatAvatarHeld).toBe(false);
      controller.chatHop({ phase: "drawn", seq: openSeq });
      expect(controller.getState().chatAvatarHeld).toBe(true);
      controller.chatHop({ phase: "landed", seq: openSeq });
      expect(lastShape()?.[0]?.width).toBeLessThan(1440);
      expect(chat.ignoreCalls.at(-1)).toBe(false);

      // Dragging the chat card onto the second display moves both windows and keeps the anchor inside it.
      controller.moveChat({ x: 100, y: 100, phase: "start" });
      cursor = { x: 1600, y: 200 };
      controller.moveChat({ x: 1500, y: 120, phase: "move", dragging: true });
      controller.moveChat({ x: 200, y: 120, phase: "end" });
      expect(chat.getBounds().x).toBeGreaterThanOrEqual(1440);
      expect(chat.getBounds().width).toBeLessThan(1920);
      expect(overlays[0]!.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1080 });

      // Closing holds the overlay Admiral hidden until gone + DRAWN_MS * 2; rapid reopen cancels hide.
      const hidesBefore = chat.hideCalls.mock.calls.length;
      controller.talk({ event: { type: "close" } });
      expect(targets.at(-1)!.hop?.phase).toBe("close");
      expect(controller.getState().chatAvatarHeld).toBe(true);
      controller.talk({ event: { type: "chat" } });
      expect(targets.at(-1)!.hop?.phase).toBe("open");
      vi.advanceTimersByTime(1_000);
      expect(chat.hideCalls.mock.calls.length).toBe(hidesBefore);

      // Final close finishes cleanly after gone and DRAWN_MS * 2.
      controller.talk({ event: { type: "close" } });
      const finalCloseSeq = targets.at(-1)!.hop!.seq;
      controller.chatHop({ phase: "gone", seq: finalCloseSeq });
      expect(controller.getState().chatAvatarHeld).toBe(false);
      expect(chat.hideCalls.mock.calls.length).toBe(hidesBefore);
      vi.advanceTimersByTime(100);
      expect(chat.hideCalls.mock.calls.length).toBe(hidesBefore + 1);

      // Closing before drawn skips the close flight and hides immediately; timeout while hidden restores the overlay Admiral.
      controller.talk({ event: { type: "chat" }, connectionId: "home", anchor: { x: 400, y: 400, actorSize: 45 } });
      expect(controller.getState().chatAvatarHeld).toBe(false);
      controller.talk({ event: { type: "close" } });
      expect(chat.hideCalls.mock.calls.length).toBe(hidesBefore + 2);
      controller.talk({ event: { type: "chat" }, connectionId: "home", anchor: { x: 400, y: 400, actorSize: 45 } });
      chat.win.hide();
      vi.advanceTimersByTime(2_100);
      expect(controller.getState().chatAvatarHeld).toBe(false);
      controller.talk({ event: { type: "close" } });

      controller.talk({ event: { type: "chat" }, connectionId: "home", anchor: { x: 400, y: 400, actorSize: 45 } });
      const standing = controller.chatHop({ phase: "leaving", seq: targets.at(-1)!.hop!.seq });
      controller.stood(targets.at(-1)!.talk.selectionNonce);
      await expect(standing).resolves.toEqual({ ok: true });
      controller.talk({ event: { type: "close" } });

      // Drawn arriving at 1.8s re-arms the 2s flight limit instead of cutting off mid-flight at 2.0s.
      controller.talk({ event: { type: "chat" }, connectionId: "home", anchor: { x: 400, y: 400, actorSize: 45 } });
      const lateDrawnSeq = targets.at(-1)!.hop!.seq;
      // The last close hid a fully drawn chat. Neither the composer, the time limit, nor an earlier opening may reveal it.
      const veil = controller.getChatTarget().veil!;
      controller.chatReady();
      controller.chatReady({ drawn: veil - 1 });
      controller.chatHop({ phase: "drawn", seq: lateDrawnSeq });
      vi.advanceTimersByTime(1_800);
      expect(chat.win.setOpacity).toHaveBeenLastCalledWith(0);
      expect(controller.getState().chatAvatarHeld).toBe(false);
      controller.chatReady({ drawn: veil });
      expect(chat.win.setOpacity).toHaveBeenLastCalledWith(1);
      expect(controller.getState().chatAvatarHeld).toBe(true);
      vi.advanceTimersByTime(500);
      expect(targets.at(-1)!.hop?.phase).toBe("open");
      expect(lastShape()?.[0]?.width).toBe(1920);
      controller.chatHop({ phase: "landed", seq: lateDrawnSeq });
      expect(targets.at(-1)!.hop?.phase).toBe("idle");
      expect(lastShape()?.[0]?.width).toBeLessThan(1920);
      controller.talk({ event: { type: "close" } });
      vi.advanceTimersByTime(300);
      controller.chatHop({ phase: "gone", seq: targets.at(-1)!.hop!.seq });
      vi.advanceTimersByTime(100);

      // Drawn arriving past the initial 2s limit (3.0s) still arms a fresh 2s recovery timer if landed never arrives.
      controller.talk({ event: { type: "chat" }, connectionId: "home", anchor: { x: 400, y: 400, actorSize: 45 } });
      const slowSeq = targets.at(-1)!.hop!.seq;
      vi.advanceTimersByTime(3_000);
      expect(controller.getState().chatAvatarHeld).toBe(false);
      controller.chatHop({ phase: "drawn", seq: slowSeq });
      expect(controller.getState().chatAvatarHeld).toBe(true);
      vi.advanceTimersByTime(1_500);
      expect(targets.at(-1)!.hop?.phase).toBe("open");
      vi.advanceTimersByTime(600);
      expect(targets.at(-1)!.hop?.phase).toBe("idle");
      expect(lastShape()?.[0]?.width).toBeLessThan(1920);
      controller.talk({ event: { type: "close" } });
      controller.chatHop({ phase: "gone", seq: targets.at(-1)!.hop!.seq });
      vi.advanceTimersByTime(100);

      // Closing Flow must not undo a work-area expansion from the chat header.
      controller.talk({ event: { type: "chat" }, connectionId: "home" });
      const beforeExpand = targets.at(-1)!.card;
      controller.toggleWorkArea();
      expect(chat.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1079 });
      expect(cardOnScreen(chat, controller)).toEqual(chat.getBounds());
      expect(targets.at(-1)!.enlarge).toBeUndefined();
      controller.enlargeChat({ on: false });
      expect(targets.at(-1)!.card.width).toBe(1920);
      controller.toggleWorkArea();
      expect(targets.at(-1)!.card).toEqual(beforeExpand);
      controller.talk({ event: { type: "close" } });
      vi.advanceTimersByTime(2_000);

      // Flow opens inside the chat window without waking the Console, and enlarging it never replaces the size the person chose.
      controller.talk({ event: { type: "flow" }, connectionId: "home", anchor: { x: 1200, y: 760, actorSize: 45 } });
      const flow = targets.at(-1)!;
      expect(flow).toMatchObject({ talk: { form: "chat", openFlow: true }, enlarge: "can", hop: { phase: "open" } });
      controller.enlargeChat({ on: true });
      expect(targets.at(-1)!).toMatchObject({ enlarge: "on", card: { width: 1180, height: 820 } });
      controller.enlargeChat({ on: false });
      expect(targets.at(-1)!.card).toEqual(flow.card);
      expect(saved.chatSize).toBeUndefined();
      // The enlarged card moves too, and shrinks back as far from its first place as it was moved.
      controller.enlargeChat({ on: true });
      const wide = targets.at(-1)!.card;
      controller.moveChat({ x: wide.x, y: wide.y, phase: "start" });
      controller.moveChat({ x: wide.x - 9_999, y: wide.y, phase: "move" });
      controller.moveChat({ x: wide.x + 60, y: wide.y - 40, phase: "end" });
      expect(targets.at(-1)!).toMatchObject({ enlarge: "on", card: { ...wide, x: wide.x + 60, y: wide.y - 40 } });
      controller.enlargeChat({ on: false });
      expect(targets.at(-1)!.card).toEqual({ ...flow.card, x: flow.card.x + 60, y: flow.card.y - 40 });
      vi.advanceTimersByTime(1_000);
      // Windows clips what is drawn outside the window shape, so the shape waits for the card to finish shrinking on screen.
      controller.chatHop({ phase: "drawn", seq: flow.hop!.seq });
      controller.chatHop({ phase: "landed", seq: flow.hop!.seq });
      vi.advanceTimersByTime(1_000);
      const small = lastShape();
      controller.enlargeChat({ on: true });
      const large = lastShape();
      expect(large![0]!.width).toBeGreaterThan(small![0]!.width);
      controller.enlargeChat({ on: false });
      expect(lastShape()).toEqual(large);
      vi.advanceTimersByTime(340);
      expect(lastShape()).toEqual(large);
      vi.advanceTimersByTime(1_000);
      expect(lastShape()).toEqual(small);
      // On a smaller display the enlarged card still fits, and so does the size it shrinks back to.
      const [firstArea] = areas;
      areas[0] = { ...firstArea!, width: 1024, height: 700 };
      controller.enlargeChat({ on: true });
      const far = targets.at(-1)!.card;
      cursor = { x: 900, y: 200 };
      controller.moveChat({ x: far.x, y: far.y, phase: "start" });
      controller.moveChat({ x: -500, y: 120, phase: "move", dragging: true });
      controller.moveChat({ x: 300, y: 120, phase: "end" });
      const inside = ({ x, y, width, height }: CompanionBounds) => x >= 0 && y >= 0 && x + width <= 1024 && y + height <= 700;
      expect(targets.at(-1)!).toMatchObject({ enlarge: "on", card: expect.toSatisfy(inside) });
      controller.enlargeChat({ on: false });
      expect(targets.at(-1)!.card).toEqual(expect.toSatisfy(inside));
      areas[0] = firstArea!;
      controller.enlargeChat({ on: true });
      controller.talk({ event: { type: "planning", on: true } });
      controller.talk({ event: { type: "flow" } });
      expect(targets.at(-1)!).toMatchObject({ talk: { form: "chat", openFlow: true }, enlarge: "can" });
      expect(showMainWindow).not.toHaveBeenCalled();
      // A card the person sized by its edge fits the smaller display too, and gets its chosen size back on the larger one.
      areas[0] = { ...firstArea!, width: 1024, height: 700 };
      const carry = (from: CompanionAnchor, to: CompanionAnchor, x: number) => {
        cursor = from;
        controller.moveChat({ x: 0, y: 0, phase: "start" });
        cursor = to;
        controller.moveChat({ x, y: 40, phase: "move", dragging: true });
        controller.moveChat({ x, y: 40, phase: "end" });
        return targets.at(-1)!.card;
      };
      carry({ x: 900, y: 200 }, { x: 1600, y: 200 }, 40);
      controller.resizeChat({ edge: "se", dx: 0, dy: 0, phase: "start" });
      controller.resizeChat({ edge: "se", dx: 900, dy: 400, phase: "end" });
      const chosen = { width: targets.at(-1)!.card.width, height: targets.at(-1)!.card.height };
      expect(chosen.width).toBeGreaterThan(1024);
      expect(chosen.height).toBeGreaterThan(700);
      expect(carry({ x: 1600, y: 200 }, { x: 900, y: 200 }, -300)).toEqual(expect.toSatisfy(inside));
      expect(saved.chatSize).toEqual(chosen);
      expect(carry({ x: 900, y: 200 }, { x: 1600, y: 200 }, 40)).toMatchObject(chosen);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("stands the Admiral on the desktop while another app covers the open chat, and brings it back with the chat", () => {
    vi.useFakeTimers();
    try {
      const area = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 };
      let focused = false;
      let ownWindow = false;
      let chat!: ReturnType<typeof createFakeChatWindow>;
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
        getChatWindow: () => {
          chat = createFakeChatWindow();
          vi.spyOn(chat.win, "isFocused").mockImplementation(() => focused);
          chat.focusCalls.mockImplementation(() => {
            if (focused) return;
            focused = true;
            controller.notifyMainWindowFocused();
          });
          return chat.win;
        },
        isAppFocused: () => ownWindow,
        showMainWindow: vi.fn(),
        getBridge: () => ({ attach: () => () => undefined, emit: () => undefined }) as unknown as ScreenBridge,
      });
      const visit = (ms: number): void => {
        focused = false;
        chat.emit("blur");
        vi.advanceTimersByTime(ms);
      };
      const spot = { x: 500, y: 120, size: 80 };
      const leave = (): void => {
        visit(400);
        controller.chatSeat({ seq: target().seat!.seq, spot });
        controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "drawn" });
        controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "landed" });
      };
      const inChat = { chatOpen: true, chatInFront: true, chatAvatarHeld: true };
      const onDesktop = { chatOpen: true, chatInFront: false, chatAvatarHeld: false };

      controller.enter();
      const near: CompanionAnchor = { x: 1200, y: 760, actorSize: 45 };
      controller.talk({ event: { type: "chat" }, anchor: near });
      controller.chatReady({ drawn: target().veil! });
      controller.chatHop({ phase: "drawn", seq: target().hop!.seq });
      controller.chatHop({ phase: "landed", seq: target().hop!.seq });
      expect(state()).toMatchObject(inChat);

      // A short visit and another window of our own app leave the Admiral seated.
      visit(200);
      chat.win.focus();
      vi.advanceTimersByTime(1_000);
      expect(target().seat).toBeUndefined();
      ownWindow = true;
      visit(1_000);
      expect(target().seat).toBeUndefined();
      ownWindow = false;

      // The seat empties only after the desktop drew the Admiral over it. The chat stays open behind.
      vi.advanceTimersByTime(400);
      controller.chatSeat({ seq: target().seat!.seq, spot });
      expect(state().avatarFlight).toMatchObject({ way: "out" });
      expect(target().seat?.vacant).toBeUndefined();
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "drawn" });
      expect(target().seat?.vacant).toBe(true);
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "landed" });
      expect(state()).toMatchObject(onDesktop);

      // Words that arrive meanwhile stand beside the Admiral, as if the chat were closed.
      controller.talk({ event: { type: "relayed" } });
      expect(target().talk).toMatchObject({ form: "chat", words: { phase: "reply" } });

      // Pressing the Admiral raises the chat even if the press itself already focused it, and never closes it.
      focused = true;
      const moved = { ...near, x: 900 };
      controller.reportAnchor(moved);
      controller.talk({ event: { type: "press" }, anchor: moved });
      expect(target()).toMatchObject({ talk: { form: "chat", words: null }, seat: { ask: true } });
      controller.chatSeat({ seq: target().seat!.seq, spot });
      expect(state().avatarFlight).toMatchObject({ way: "in" });
      controller.avatarFlight({ seq: state().avatarFlight!.seq, phase: "landed" });
      controller.chatSeat({ seq: target().seat!.seq, shown: true });
      expect(state()).toMatchObject(inChat);
      expect(state().avatarFlight).toBeUndefined();
      expect(target().hop?.anchor).toEqual(moved);

      // Hiding the Admiral seats it again. A renderer that never answers cannot leave it missing.
      leave();
      controller.setSnoozed(true);
      expect(target().seat?.vacant).toBeUndefined();
      controller.setSnoozed(false);
      vi.advanceTimersByTime(3_000);
      expect(state()).toMatchObject(onDesktop);
      chat.win.focus();
      vi.advanceTimersByTime(3_000);
      expect(state()).toMatchObject(inChat);

      // Closing while it is out only fades the card.
      leave();
      controller.closeScreen();
      expect(state()).toMatchObject({ chatOpen: false, chatAvatarHeld: false });
      controller.chatHop({ phase: "gone", seq: target().hop!.seq });
      vi.advanceTimersByTime(100);
      expect(chat.win.isVisible()).toBe(false);
      expect(target().seat?.vacant).toBeUndefined();
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("unlocks clicks only over the Admiral on inactive macOS overlays without OS pointermove events, restores click-through elsewhere, and stops polling on close", async () => {
    vi.useFakeTimers();
    try {
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
        getChatWindow: () => {
          const fake = createFakeChatWindow();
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

      // The chat window is wider than its card. Only the card takes clicks; the transparent rest leaves them to the app behind,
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
      const widened = computeCompanionChatBounds(workArea, { x: actor.hitX, y: actor.hitY });
      const onlyInChat = { x: widened.x + 20, y: widened.y + widened.height - 20 };
      expect(await chatTakesClicksAt(onlyInChat)).toBe(false);
      controller.talk({ event: { type: "chat" } });
      expect(cardOnScreen(chat, controller)).toEqual(widened);
      expect(chat.getBounds()).toEqual(room);
      expect(await chatTakesClicksAt(onlyInChat)).toBe(true);
      expect(await chatTakesClicksAt({ x: room.x + 2, y: room.y + 2 })).toBe(false);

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
      "openMainWindow",
      "pointerPressed",
      "reportAnchor",
      "resetPosition",
      "savePosition",
      "selectDisplay",
      "setPointerPassthrough",
      "setPreferences",
      "setSnoozed",
      "stood",
      "talk",
      "wordsShown",
    ]);
    expect("setEnabled" in overlayApi.companion!).toBe(false);
    expect("openExternal" in overlayApi.companion!).toBe(false);
    expect(Object.keys(overlayApi.on!).sort()).toEqual([
      "companionAppearanceInvalidated",
      "companionChatTargetChanged",
      "companionDisplayChanged",
      "companionLocaleChanged",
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
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.talk.name, { event: { type: "chat" }, connectionId: "lab" }))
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
      getChatWindow: () => createFakeChatWindow().win,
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
      getChatWindow: () => createFakeChatWindow().win,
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
    controller.talk({ event: { type: "chat" }, anchor: { x: 400, y: 300 } });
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
    expect(labels).toContain("Hide Admiral");
    expect(labels).toContain("Switch Display");

    controller.setSnoozed(true);
    expect(controller.getState().snoozed).toBe(true);
    expect(controller.getState().overlayVisible).toBe(false);

    controller.dispose();
  });

  it("positions companion chat clear of the clicked avatar on all sides and clears hover on open/switch/close, activates macOS OS focus, permits screen clipboard write, localizes ko menus, and manages F1 global shortcut", async () => {
    // P2: left/right/compact-center clearance (no 1px overlap with avatar body+hat+shadow).
    const desktop: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
    const leftActor = computeCompanionChatBounds(desktop, { x: 60, y: 540 });
    expect(leftActor.x).toBeGreaterThanOrEqual(60 + COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    const rightActor = computeCompanionChatBounds(desktop, { x: 1360, y: 650 });
    // The largest Admiral still stands clear of the chat.
    expect(computeCompanionChatBounds(desktop, { x: 200, y: 540, actorSize: 112 }).x).toBeGreaterThan(200 + 56);
    expect(rightActor.x + rightActor.width).toBeLessThanOrEqual(1360 - COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    const compact: CompanionWorkArea = { x: 0, y: 0, width: 960, height: 540, scaleFactor: 1 };
    const centerCompact = computeCompanionChatBounds(compact, { x: 480, y: 300 });
    expect(centerCompact.x >= 480 + COMPANION_CHAT_ANCHOR_CLEARANCE_X || centerCompact.x + centerCompact.width <= 480 - COMPANION_CHAT_ANCHOR_CLEARANCE_X).toBe(true);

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
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
      getChatWindow: () => {
        const fake = createFakeChatWindow();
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
    controller.talk({ event: { type: "chat" }, anchor: { x: 60, y: 540 } });
    expect(emitted.some((e) => e.topic === "companion.pointerChanged" && (e.payload as { inside: boolean }).inside === false)).toBe(true);

    // Pressing global shortcut again toggles chat closed while keeping overlay visible (no macOS app.hide()).
    registered.get("Alt+Shift+M")?.();
    expect(controller.getState().chatOpen).toBe(false);
    expect(chats[0]!.win.isVisible()).toBe(false);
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
    controller.talk({ event: { type: "chat", mode: "ask" }, connectionId: "home-1" });
    await controller.openMainWindow({ ...target, askId: "a_pending" });
    expect(showMain).toHaveBeenLastCalledWith("comm-1", undefined, "home-1", undefined, "a_pending");
    controller.setMainWindowVisible(true);
    expect(chats[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.win.isVisible()).toBe(true);
    controller.talk({ event: { type: "chat" }, connectionId: "home-1" });
    expect(chats).toHaveLength(1);

    // 질문 없이 돌아가거나(태스크포스·Dock) 채팅을 먼저 닫아도 쓰던 글이 든 창은 남고, 종료할 때만 없어진다.
    const taskforceId = "f2878677-5f2f-4c08-859f-06731367fe32";
    await controller.openMainWindow({ connectionId: "home-1", surface: "taskforce", taskforceId });
    expect(showMain).toHaveBeenLastCalledWith(undefined, undefined, "home-1", { surface: "taskforce", taskforceId });
    controller.setMainWindowVisible(true);
    controller.talk({ event: { type: "chat" }, connectionId: "home-1" });
    controller.talk({ event: { type: "close" } });
    controller.setMainWindowVisible(true);
    expect(chats).toHaveLength(1);
    expect(chats[0]!.win.isDestroyed()).toBe(false);

    // 렌더러가 죽으면 같은 창의 새 문서에 채팅을 복원한다.
    controller.talk({ event: { type: "chat" }, connectionId: "home-1" });
    chats[0]!.webContents.emit("render-process-gone");
    expect(controller.getState().chatOpen).toBe(false);
    controller.talk({ event: { type: "chat" }, connectionId: "home-1" });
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
    expect(koLabels).toContain("제독 숨기기");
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
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
        getChatWindow: () => {
          const fake = createFakeChatWindow();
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
      controller.talk({ event: { type: "chat" }, connectionId: "rogue-conn" });
      expect(controller.getState().chatOpen).toBe(false);
      controller.talk({ event: { type: "chat" }, connectionId: machineConnectionId("rogue-conn", "m1") });
      expect(controller.getState().chatOpen).toBe(false);
      // A machine goes with the paired server it is reached through.
      controller.talk({ event: { type: "chat" }, connectionId: machineConnectionId("remote-1", "m1") });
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
      expect(chats[0]!.win.isVisible()).toBe(false);
      expect(controller.getState()).toMatchObject({ chatOpen: false, chatConnectionId: null, overlayVisible: true });
      expect(restoreFrontmostApp).toHaveBeenCalledTimes(1);

      // P1 macOS mouse-click sequence: hover (passthrough -> false) pre-captures external PID 888
      // before mouseDown activates Fleet (so talk sees null), and closing still restores 888.
      captureFrontmostApp.mockReturnValueOnce(888).mockReturnValueOnce(null);
      controller.setPointerPassthrough(false);
      controller.talk({
        event: { type: "chat" },
        connectionId: "home",
        anchor: { x: 200, y: 500 },
      });
      controller.talk({ event: { type: "close" } });
      expect(restoreFrontmostApp).toHaveBeenLastCalledWith(888);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      // H1 remote select + openAsk + openMainWindow forwards connectionId, and openMainWindow clears focus restore.
      controller.talk({
        event: { type: "chat", openAsk: true },
        connectionId: "wsl-ubuntu",
        anchor: { x: 60, y: 540 },
      });
      expect(controller.getChatTarget().connectionId).toBe("wsl-ubuntu");
      expect(controller.getChatTarget().talk.openAsk).toBe(true);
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
      controller.talk({ event: { type: "chat" }, connectionId: "remote-1" });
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
        event: { type: "chat" },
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
      expect(appSub.some((item) => item.label === "움직임")).toBe(true);
      expect(appSub.some((item) => item.label === "제독 숨기기")).toBe(true);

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
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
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
        getChatWindow: () => {
          const fake = createFakeChatWindow();
          chats.push(fake);
          return fake.win;
        },
        showMainWindow: vi.fn(),
        getBridge: () => fakeBridge,
      });

      controller.enter();
      controller.talk({
        event: { type: "chat" },
        anchor: { x: 200, y: 200 },
      });
      expect(chats.length).toBe(1);
      expect(chats[0]!.win.isVisible()).toBe(true);
      expect(controller.getState().chatOpen).toBe(true);

      // P1: setBackgroundThrottling symmetric restore on close/reopen.
      controller.talk({ event: { type: "close" } });
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
      controller.talk({
        event: { type: "chat" },
        anchor: { x: 200, y: 200 },
      });
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);

      controller.setPreferences({ hideOnFullScreen: false });
      // Chat is an ordinary window that can go behind other apps. Quick input stays above them.
      const { setAlwaysOnTop, setVisibleOnAllWorkspaces } = chats[0]!.win;
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith(false);
      expect(setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      controller.toggleWorkArea();
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith(false);
      expect(setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
      controller.toggleWorkArea();
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith(false);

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
      const isFocused = vi.spyOn(chats[0]!.win, "isFocused").mockReturnValue(false);
      controller.summonChat();
      expect(controller.getState().chatOpen).toBe(true);
      expect(chats[0]!.focusCalls).toHaveBeenCalled();
      isFocused.mockRestore();
      controller.summonChat();
      expect(controller.getState().chatOpen).toBe(false);
      controller.talk({ event: { type: "press" } });
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith(true, "floating");
      controller.talk({ event: { type: "chat" } });
      expect(setAlwaysOnTop).toHaveBeenLastCalledWith(false);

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
      const setAlwaysOnTopSpy = chats[0]!.win.setAlwaysOnTop as ReturnType<typeof vi.fn>;
      setAlwaysOnTopSpy.mockClear();
      await controller.withNativeDialogFocusGuard(async () => {
        expect(setAlwaysOnTopSpy).toHaveBeenCalledWith(false);
      });
      expect(setAlwaysOnTopSpy).toHaveBeenLastCalledWith(false);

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
      getChatWindow: () => createFakeChatWindow().win,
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
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04" },
    ]);
    expect(controller.getOverlayBootstrapData().connections).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04" },
    ]);
    expect(toCompanionConnections(registry)).toEqual([
      { id: "home", kind: "home", label: "이 컴퓨터" },
      { id: remoteEntry.id, kind: "remote", label: "Mac Mini" },
      { id: wslId!, kind: "wsl", label: "Ubuntu-26.04" },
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

    const macChat = createFakeChatWindow();
    macChat.focusCalls.mockImplementation(() => { order.push("focus"); });
    const macController = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      getChatWindow: () => macChat.win,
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
      event: { type: "chat" },
      anchor: { x: 200, y: 200 },
    });
    expect(order).toEqual(["captureStart"]);
    const lastHopSeq = () => (
      emitted.filter((e) => e.topic === "companion.chatTargetChanged").at(-1)?.payload as { hop?: { seq: number } } | undefined
    )?.hop?.seq;
    const pendingSeq = lastHopSeq()!;
    let drawnResolved = false;
    const drawnPromise = Promise.resolve(macController.chatHop({ phase: "drawn", seq: pendingSeq })).then(() => {
      drawnResolved = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(drawnResolved).toBe(false);
    expect(macController.getState().chatAvatarHeld).toBe(false);
    resolveCapture!(4242);
    await drawnPromise;
    expect(order).toEqual(["captureStart", "focus"]);
    expect(macController.getState().chatAvatarHeld).toBe(true);
    macController.chatHop({ phase: "landed", seq: pendingSeq });

    macController.talk({ event: { type: "close" } });
    macController.chatHop({ phase: "gone", seq: lastHopSeq()! });
    await new Promise((r) => setTimeout(r, 90));
    expect(restoredPids).toEqual([4242]);

    // A quick panel can load and draw while the previous app still owns the keyboard.
    order.length = 0;
    macController.talk({ event: { type: "press" } });
    macChat.webContents.emit("did-finish-load");
    macController.setQuickSize({ height: 80, top: 0, right: 0, bottom: 0, left: 0, drawn: true });
    await new Promise((r) => setTimeout(r, 40));
    expect(order).toEqual(["captureStart"]);
    expect(macChat.win.setOpacity).toHaveBeenLastCalledWith(0);
    resolveCapture!(4242);
    await vi.waitFor(() => expect(macChat.win.setOpacity).toHaveBeenLastCalledWith(1));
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
    let winChat: ReturnType<typeof createFakeChatWindow> | null = null;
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
      getChatWindow: () => {
        winChat = createFakeChatWindow();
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
    winController.talk({ event: { type: "chat" }, connectionId: "home" });
    winFullScreen = true;
    await new Promise((r) => setTimeout(r, 240));
    expect(winController.getState().overlayVisible).toBe(true);
    winController.chatReady();
    await new Promise((r) => setTimeout(r, 60));
    winController.talk({ event: { type: "planning", on: true } });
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

  it("keeps the screen reachable without an avatar, server or shortcut", () => {
    const chat = createFakeChatWindow();
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true, snoozed: true, chatSize: { width: 520, height: 700 } }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: null,
      displays: createFakeDisplays({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }).source,
      createOverlayWindow: vi.fn(),
      getChatWindow: () => chat.win,
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });
    controller.start();
    controller.prepareScreen();
    expect(cardOnScreen(chat, controller)).toEqual({ x: 1440 - 12 - 520, y: 900 - 12 - 700, width: 520, height: 700 });
    controller.setShortcut({ enabled: false });
    expect(controller.closeScreen()).toBe(true);
    controller.openChat();
    expect(controller.getState()).toMatchObject({ chatOpen: true, overlayVisible: false });
    expect(chat.win.isVisible()).toBe(true);
    controller.dispose();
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
      getChatWindow: () => createFakeChatWindow().win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      expect(controller.getState().overlayVisible).toBe(true);

      // Enter The World -> overlay hides immediately.
      controller.setWorldVisible(true, true);
      expect(controller.getState().worldHidden).toBe(true);
      expect(controller.getState().overlayVisible).toBe(false);

      // Minimize console + renderer reports document hidden while World remains active -> overlay returns.
      controller.setMainWindowMinimized(true);
      controller.setWorldVisible(false, true);
      expect(controller.getState().worldHidden).toBe(false);
      expect(controller.getState().overlayVisible).toBe(true);

      // Restoring console immediately hides the overlay BEFORE renderer visibilitychange IPC arrives.
      controller.setMainWindowMinimized(false);
      expect(controller.getState().worldHidden).toBe(true);
      expect(controller.getState().overlayVisible).toBe(false);

      // Occluded console reports hidden with active=true -> overlay returns; focusing console hides it immediately.
      controller.setWorldVisible(false, true);
      expect(controller.getState().overlayVisible).toBe(true);
      controller.notifyMainWindowFocused();
      expect(controller.getState().worldHidden).toBe(true);
      expect(controller.getState().overlayVisible).toBe(false);

      // Even if focus arrives before restore finishes while minimized, focus hides the overlay immediately.
      controller.setMainWindowMinimized(true);
      controller.setWorldVisible(false, true);
      expect(controller.getState().overlayVisible).toBe(true);
      controller.notifyMainWindowFocused();
      expect(controller.getState().worldHidden).toBe(true);
      expect(controller.getState().overlayVisible).toBe(false);
    } finally {
      controller.dispose();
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
    const targets: Array<{ talk: AdmiralTalk; card: CompanionBounds; hop?: { phase: string; seq: number; anchor: CompanionAnchor | null } }> = [];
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
      getChatWindow: () => createFakeChatWindow().win,
      showMainWindow: vi.fn(),
      getBridge: () => fakeBridge,
    });
    try {
      controller.start();
      const liveAnchor: CompanionAnchor = { x: 1180, y: 720, actorSize: 45 };
      controller.reportAnchor(liveAnchor);

      // Console openChat hops from the live reported anchor and hops back on close.
      expect(controller.openChat({ openMode: "chat" })).toEqual({ ok: true });
      const chatOpenTarget = targets.at(-1)!;
      expect(chatOpenTarget.hop).toMatchObject({ phase: "open", anchor: liveAnchor });
      controller.chatHop({ phase: "drawn", seq: chatOpenTarget.hop!.seq });
      controller.chatHop({ phase: "landed", seq: chatOpenTarget.hop!.seq });
      controller.talk({ event: { type: "close" } });
      expect(targets.at(-1)!.hop).toMatchObject({ phase: "close", anchor: liveAnchor });
      controller.chatHop({ phase: "gone", seq: targets.at(-1)!.hop!.seq });
      await vi.advanceTimersByTimeAsync(100);

      // Console openFlow also hops from the live anchor, and preserves user-moved bounds when already open.
      const movedAnchor: CompanionAnchor = { x: 640, y: 500, actorSize: 45 };
      controller.reportAnchor(movedAnchor);
      expect(controller.openFlow({ direct: true })).toEqual({ ok: true });
      expect(targets.at(-1)!.hop).toMatchObject({ phase: "open", anchor: movedAnchor });
      controller.chatHop({ phase: "drawn", seq: targets.at(-1)!.hop!.seq });
      controller.chatHop({ phase: "landed", seq: targets.at(-1)!.hop!.seq });
      controller.talk({ event: { type: "close" } });
      controller.chatHop({ phase: "gone", seq: targets.at(-1)!.hop!.seq });
      await vi.advanceTimersByTimeAsync(100);

      // Switching displays clears the stale anchor so openChat does not hop from the old display's spot.
      controller.selectDisplay(2);
      expect(controller.openChat({ openMode: "chat" })).toEqual({ ok: true });
      expect(targets.at(-1)!.hop).toMatchObject({ phase: "idle", anchor: null });
      controller.talk({ event: { type: "close" } });

      // Entering The World clears live anchor; opening Flow right as World exits opens without a stale hop.
      controller.reportAnchor(liveAnchor);
      controller.setWorldVisible(true, true);
      expect(controller.openFlow({ direct: true })).toEqual({ ok: true });
      expect(targets.at(-1)!.hop).toMatchObject({ phase: "idle", anchor: null });
      controller.talk({ event: { type: "close" } });

      // Summon fallback timeout uses the live anchor when visible and omits it when snoozed/cleared.
      controller.reportAnchor(liveAnchor);
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(700);
      expect(targets.at(-1)!.talk.form).toBe("quick");
      controller.talk({ event: { type: "chat" } });
      expect(targets.at(-1)!.hop).toMatchObject({ phase: "open", anchor: liveAnchor });
      controller.talk({ event: { type: "close" } });
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
});
