import { describe, expect, it, vi } from "vitest";

import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  CHROME_BRIDGE_ACTIONS,
  COMPANION_BRIDGE_ACTIONS,
  DESKTOP_BRIDGE_ACTIONS_BY_NAME,
  DESKTOP_BRIDGE_EVENTS,
  WORLD_COMMODORE_GIFTS_STORAGE_KEY,
  type CompanionChatBootstrapData,
  type CompanionOverlayBootstrapData,
  type CompanionWorkArea,
} from "../bridge/index.js";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import {
  DESKTOP_APP_ORIGIN,
  DESKTOP_COMPANION_CHAT_URL,
  DESKTOP_COMPANION_OVERLAY_URL,
  DESKTOP_SCREEN_ENTRY_URL,
} from "../src/app-scheme.js";
import {
  COMPANION_CHAT_ANCHOR_CLEARANCE_X,
  computeCompanionChatBounds,
  createCompanionController,
  createElectronCompanionDisplaySource,
  type CompanionBounds,
  type CompanionChatWindowLike,
  type CompanionDisplaySource,
  type CompanionOverlayWindowLike,
  type CompanionWebContentsLike,
} from "../src/companion-controller.js";
import type { CompanionPrefs, CompanionStateStore } from "../src/desktop-state.js";
import { installApplicationMenu } from "../src/menu.js";
import {
  createOwnScreenController,
  readHomeCommodoreGiftsFromStorage,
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
import { applyOwnScreenWindowPolicy, createSecureCompanionChatWindow, resolveCompanionChatBackgroundColor } from "../src/window-policy.js";
import { createDesktopState } from "../src/desktop-state.js";
import { createConnectionRegistry } from "../src/connection-registry.js";
import { configureTray } from "../src/tray.js";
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

function createFakeChatWindow(initialBounds: CompanionBounds) {
  const webContents = createFakeWebContents(DESKTOP_COMPANION_CHAT_URL);
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let destroyed = false;
  let visible = false;
  let bounds: CompanionBounds = { ...initialBounds };
  const loadedUrls: string[] = [];
  const showCalls = vi.fn(() => { visible = true; });
  const focusCalls = vi.fn();
  const blurCalls = vi.fn();
  const hideCalls = vi.fn(() => { visible = false; });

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
    getBounds: () => ({ ...bounds }),
    setMinimumSize: vi.fn(),
    setBounds: (next) => { bounds = { ...next }; },
    setAlwaysOnTop: vi.fn(),
    setVisibleOnAllWorkspaces: vi.fn(),
    show: showCalls,
    focus: focusCalls,
    blur: blurCalls,
    hide: hideCalls,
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
    loadedUrls,
    showCalls,
    focusCalls,
    blurCalls,
    hideCalls,
    getBounds: () => bounds,
    emit,
  };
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

describe("companion controller: default off, overlay visibility, click-through, chat focus, and quit/update", () => {
  const workArea: CompanionWorkArea = { x: 0, y: 25, width: 1440, height: 875, scaleFactor: 2 };

  it("stays completely inert while default off and creates zero windows", () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
    const displays = createFakeDisplays(workArea);
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore(),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      createChatWindow: (bounds) => {
        const fake = createFakeChatWindow(bounds);
        chats.push(fake);
        return fake.win;
      },
      hideMainWindow: vi.fn(),
      showMainWindow: vi.fn(),
      getBridge: () => null,
    });

    controller.enter();
    expect(controller.isEnabled()).toBe(false);
    expect(controller.getState().overlayVisible).toBe(false);
    expect(overlays).toHaveLength(0);
    expect(chats).toHaveLength(0);
    expect(displays.listenerCount()).toBe(0);

    // Selecting while disabled is a no-op and spawns no chat window.
    controller.selectCommodore({
      commodoreId: "f2878677-5f2f-4c08-859f-06731367fe32",
      anchor: { x: 400, y: 300 },
    });
    expect(chats).toHaveLength(0);
    controller.dispose();
  });

  it("arms without creating windows, enters the tray on demand, and exits when the main window returns", () => {
    const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
    const chats: ReturnType<typeof createFakeChatWindow>[] = [];
    const displays = createFakeDisplays(workArea);
    const hideMainWindow = vi.fn();
    const showMainWindow = vi.fn();
    let bridge: ScreenBridge | null = null;

    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore(),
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
      createChatWindow: (bounds) => {
        const fake = createFakeChatWindow(bounds);
        chats.push(fake);
        return fake.win;
      },
      hideMainWindow,
      showMainWindow,
      getBridge: () => bridge,
    });

    // Enabling arms the entry point without launching the overlay.
    const enabledState = controller.setEnabled(true);
    expect(enabledState.enabled).toBe(true);
    expect(enabledState.overlayVisible).toBe(false);
    expect(enabledState.mainWindowVisible).toBe(true);
    expect(overlays).toHaveLength(0);
    controller.enter();
    expect(hideMainWindow).toHaveBeenCalledOnce();
    expect(controller.getState().mainWindowVisible).toBe(false);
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

    // Hovering a 3D character turns passthrough off; duplicate calls are deduped; leaving restores forward click-through.
    controller.setPointerPassthrough(false);
    controller.setPointerPassthrough(false);
    controller.setPointerPassthrough(true);
    expect(overlay.ignoreCalls).toEqual([
      { ignore: true, forward: true },
      { ignore: false },
      { ignore: true, forward: true },
    ]);

    // Closing/hiding the main window keeps overlay visible and openMainWindow restores main window.
    controller.setMainWindowVisible(false);
    expect(controller.getState().overlayVisible).toBe(true);
    expect(controller.getState().mainWindowVisible).toBe(false);
    controller.openMainWindow({ commodoreId: "f2878677-5f2f-4c08-859f-06731367fe32" });
    expect(showMainWindow).toHaveBeenCalledWith("f2878677-5f2f-4c08-859f-06731367fe32");

    // Display workArea change resizes overlay immediately.
    displays.setWorkArea({ x: 0, y: 0, width: 1920, height: 1040, scaleFactor: 1 });
    expect(overlay.getBounds()).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });

    controller.setMainWindowVisible(true);
    expect(controller.getState()).toMatchObject({ enabled: true, overlayVisible: false, chatOpen: false });
    expect(overlay.win.isDestroyed()).toBe(true);
    expect(displays.listenerCount()).toBe(0);
  });

  it("eliminates first-select and in-flight re-select bootstrap/event races and releases focus on closeChat", async () => {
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
        overlays.push(fake);
        return fake.win;
      },
      createChatWindow: (bounds) => {
        const fake = createFakeChatWindow(bounds);
        chats.push(fake);
        return fake.win;
      },
      hideMainWindow: vi.fn(),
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
        if (role === "companion-chat") return ownScreen.getCompanionChatBootstrapData();
        return ownScreen.getBootstrapData();
      },
      handlers: ownScreen.handlers,
    });

    controller.enter();
    const overlay = overlays[0]!;

    // First selection: authoritative state is set BEFORE chat document finishes loading.
    controller.selectCommodore({
      commodoreId: "comm-alpha-1",
      anchor: { x: 1380, y: 780 },
      displayLabel: "Alpha",
    });
    expect(chats).toHaveLength(1);
    const chat = chats[0]!;
    expect(chat.showCalls).toHaveBeenCalledTimes(1);
    expect(chat.focusCalls).toHaveBeenCalledTimes(1);

    // Bounds must stay clamped inside workArea (anchor near right-bottom flips left with clearance and clamps y).
    const chatBounds = chat.getBounds();
    expect(chatBounds.x + chatBounds.width).toBe(workArea.x + 1380 - COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    expect(chatBounds).toMatchObject({ width: 460, height: 620 });
    expect(chatBounds.x).toBeGreaterThanOrEqual(workArea.x);
    expect(chatBounds.x + chatBounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
    expect(chatBounds.y).toBeGreaterThanOrEqual(workArea.y);
    expect(chatBounds.y + chatBounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);

    // Preload synchronous bootstrap sees the first-selected commodore immediately.
    const initialBootstrap = ipc.sendSyncBootstrap(chat.webContents) as CompanionChatBootstrapData;
    expect(initialBootstrap.document).toBe("companion-chat");
    expect(initialBootstrap.open).toBe(true);
    expect(initialBootstrap.commodoreId).toBe("comm-alpha-1");
    expect(initialBootstrap.displayLabel).toBe("Alpha");
    expect(initialBootstrap.homeConnectionId).toBe("home");

    // A room shares the native window, never an actor target. Switching back
    // before load must drop the room from the pushed target as well.
    const taskforceId = "47d36167-23af-4011-bee3-c77c0e99a79f";
    controller.selectCommodore({ commodoreId: null, taskforceId, connectionId: "home", anchor: { x: 700, y: 780 } });
    expect(ipc.sendSyncBootstrap(chat.webContents)).toMatchObject({ open: true, commodoreId: null, taskforceId, connectionId: "home" });
    expect(controller.getState().selectedCommodoreId).toBeNull();

    chat.emit("will-resize");
    chat.win.setBounds({ ...chatBounds, width: 530, height: 485 });
    chat.emit("resized");
    // In-flight re-selection BEFORE did-finish-load updates authoritative state and re-emits on did-finish-load.
    controller.selectCommodore({
      commodoreId: "comm-beta-2",
      anchor: { x: 200, y: 200 },
      displayLabel: "Beta",
    });
    expect(chats).toHaveLength(1);
    expect(chat.getBounds()).toMatchObject({ width: 530, height: 485 });
    chat.webContents.sent.length = 0;
    chat.webContents.emit("did-finish-load");

    const targetPush = chat.webContents.sent.find((m) => m.envelope.topic === "companion.chatTargetChanged");
    expect(targetPush?.envelope.payload).toEqual({
      open: true,
      commodoreId: "comm-beta-2",
      connectionId: "home",
      anchor: { x: 200, y: 200 },
      displayLabel: "Beta",
    });

    // Closing chat blurs + hides chat window (returning input to underlying app) and resets overlay passthrough.
    controller.setPointerPassthrough(false);
    controller.closeChat();
    expect(chat.blurCalls).toHaveBeenCalledTimes(1);
    expect(chat.hideCalls).toHaveBeenCalledTimes(1);
    expect(overlay.ignoreCalls.at(-1)).toEqual({ ignore: true, forward: true });
    expect(controller.getState().chatOpen).toBe(false);
    expect(controller.getState().selectedCommodoreId).toBeNull();

    // Switching to another app closes the chat without yielding focus again.
    controller.selectCommodore({ commodoreId: "comm-alpha-1", anchor: { x: 300, y: 300 } });
    expect(chat.win.isVisible()).toBe(true);
    chat.emit("blur");
    expect(chat.win.isVisible()).toBe(false);
    expect(chat.blurCalls).toHaveBeenCalledTimes(1);

    controller.selectCommodore({ commodoreId: "comm-beta-2", anchor: { x: 200, y: 200 } });
    const closeEvent = { preventDefault: vi.fn() };
    chat.emit("close", closeEvent);
    expect(closeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(chat.win.isDestroyed()).toBe(false);
    expect(controller.getState().chatOpen).toBe(false);

    // A direct entry must select the original server before the new chat document loads.
    controller.setMainWindowVisible(true);
    const main = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    bridge.attach(main, { role: "main", windowId: "main" });
    const position = { entryId: "159", textOffset: 42 };
    const target = { kind: "commodore", commodoreId: "eb26545b-5052-4a18-87b9-091e693eaf22", position };
    const enter = (connectionId: string, input = target) =>
      ipc.invokeCall(main, "companion.enter", { resume: { connectionId, target: input } });
    await expect(enter("home", { ...target, position: { ...position, textOffset: -1 } }))
      .rejects.toThrow("bridge_rejected:invalid_args");
    await enter("unknown");
    expect(controller.getState().mainWindowVisible).toBe(true);
    await enter("home");
    const resumed = chats.at(-1)!;
    const expected = { open: true, connectionId: "home", commodoreId: target.commodoreId, readingPosition: position };
    expect(ipc.sendSyncBootstrap(resumed.webContents)).toMatchObject(expected);
    resumed.webContents.emit("did-finish-load");
    expect(resumed.webContents.sent.filter((event) => event.envelope.topic === "companion.chatTargetChanged").at(-1)?.envelope.payload)
      .toMatchObject(expected);
    controller.selectCommodore({ commodoreId: "comm-beta-2" });
    expect(controller.getChatBootstrapData().readingPosition).toBeUndefined();

    const admiral = { kind: "admiral" as const, position };
    await expect(enter("home", { ...target, kind: "admiral" })).rejects.toThrow("bridge_rejected:invalid_args");
    controller.enter({ connectionId: "home", target: admiral });
    expect(controller.getChatBootstrapData()).toMatchObject({
      admiral: true, open: true, commodoreId: null, connectionId: "home", readingPosition: position,
    });
    expect(controller.getState().selectedAdmiral).toBe(true);
    const select = COMPANION_BRIDGE_ACTIONS.selectCommodore.validate;
    const ask = { admiral: true, commodoreId: null, connectionId: "home", openMode: "ask" };
    expect(select(ask)).toEqual(ask);
    expect(select({ ...ask, commodoreId: target.commodoreId })).toBeNull();
    expect(select({ ...ask, taskforceId })).toBeNull();

    // Room entry waits for placement, without forwarding the reading position to the overlay.
    controller.setMainWindowVisible(true);
    const room = { connectionId: "home", target: { kind: "taskforce" as const, taskforceId, position } };
    await ipc.invokeCall(main, "companion.enter", { resume: room });
    const roomOverlay = overlays.at(-1)!.webContents;
    const lastRequest = () => roomOverlay.sent.findLast((m) => m.envelope.topic === "companion.roomAnchorRequested")?.envelope.payload;
    expect(lastRequest()).toBeUndefined();
    roomOverlay.emit("did-finish-load");
    const request = lastRequest() as { requestId: number; connectionId: string; taskforceId: string };
    expect(request).toEqual({ requestId: expect.any(Number), connectionId: "home", taskforceId });
    const reply = { ...request, anchor: { x: 700, y: 780 } };
    await ipc.invokeCall(roomOverlay, "companion.resolveRoomAnchor", { ...reply, connectionId: "other" });
    expect(controller.getState().chatOpen).toBe(false);
    await ipc.invokeCall(roomOverlay, "companion.resolveRoomAnchor", reply);
    const roomChat = chats.at(-1)!;
    expect(ipc.sendSyncBootstrap(roomChat.webContents)).toMatchObject({
      taskforceId, connectionId: "home", anchor: reply.anchor, readingPosition: position,
    });
    expect(roomChat.showCalls).toHaveBeenCalledTimes(1);

    controller.closeChat();
    controller.enter(room);
    const next = lastRequest() as typeof request;
    expect(next.requestId).not.toBe(request.requestId);
    controller.resolveRoomAnchor(reply);
    expect(controller.getState().chatOpen).toBe(false);
    controller.selectCommodore({ commodoreId: "comm-beta-2" });
    controller.resolveRoomAnchor({ ...next, anchor: reply.anchor });
    expect(controller.getState().selectedCommodoreId).toBe("comm-beta-2");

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
      createChatWindow: (bounds) => {
        const fake = createFakeChatWindow(bounds);
        chats.push(fake);
        return fake.win;
      },
      hideMainWindow: vi.fn(),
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
    controller.selectCommodore({ commodoreId: "comm-1", anchor: { x: 100, y: 100 } });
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

    // Shell updater restart path (`prepareToQuit` -> `quitAndInstall`) destroys both companion windows BEFORE entering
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
      chatDestroyed: true,
      isQuitting: true,
      mainClosePrevented: false,
    });
    expect(mainWindow.hide).toHaveBeenCalledTimes(1);
    expect(overlays[0]!.win.isDestroyed()).toBe(true);
    expect(chats[0]!.win.isDestroyed()).toBe(true);
  });

  it("clamps chat bounds strictly inside small work areas", () => {
    const small: CompanionWorkArea = { x: 100, y: 50, width: 420, height: 420, scaleFactor: 1 };
    const bounds = computeCompanionChatBounds(small, { x: 410, y: 410 });
    expect(bounds.x).toBeGreaterThanOrEqual(small.x);
    expect(bounds.y).toBeGreaterThanOrEqual(small.y);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(small.x + small.width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(small.y + small.height);
  });

  it("unlocks clicks only over a commodore body on inactive macOS overlays without OS pointermove events, restores click-through elsewhere, and stops polling on close", async () => {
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
        createChatWindow: (bounds) => {
          const fake = createFakeChatWindow(bounds);
          chats.push(fake);
          return fake.win;
        },
        hideMainWindow: vi.fn(),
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
          if (role === "companion-chat") return ownScreen.getCompanionChatBootstrapData();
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
          selectCommodore(args: {
            readonly commodoreId: string;
            readonly anchor: { readonly x: number; readonly y: number };
            readonly displayLabel?: string;
          }): Promise<{ readonly ok: true }>;
        };
        readonly on: Record<string, ((listener: (payload: unknown) => void) => () => void) | undefined>;
      };

      // Simulate overlay hit-testing against a single rendered commodore body without any OS pointermove event.
      const actor = { commodoreId: "comm-alpha-1", hitX: 400, hitY: 300, hitRadius: 26, displayLabel: "Bori" };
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
        await overlayApi.companion.selectCommodore({
          commodoreId: actor.commodoreId,
          anchor: { x: localX, y: localY },
          displayLabel: actor.displayLabel,
        });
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

      // 2) Moving the OS cursor onto the commodore body (with ZERO DOM pointermove events) turns passthrough off so a native click opens chat.
      cursorPoint = { x: workArea.x + actor.hitX, y: workArea.y + actor.hitY };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(false);
      expect(await tryOsClickAt(actor.hitX, actor.hitY)).toBe(true);
      expect(controller.getState().chatOpen).toBe(true);
      expect(controller.getState().selectedCommodoreId).toBe(actor.commodoreId);
      expect(chats).toHaveLength(1);

      // 3) Moving cursor inside the open chat window restores overlay click-through; closing chat and moving to empty space stays click-through.
      const chatBounds = chats[0]!.getBounds();
      cursorPoint = { x: chatBounds.x + 20, y: chatBounds.y + 20 };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(true);

      controller.closeChat();
      cursorPoint = { x: workArea.x + 60, y: workArea.y + 60 };
      await vi.advanceTimersByTimeAsync(120);
      expect(isOverlayIgnoringMouse()).toBe(true);
      expect(await tryOsClickAt(60, 60)).toBe(false);

      // 4) Returning to the main window tears down the overlay and stops all cursor polling.
      controller.setMainWindowVisible(true);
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
      chatOpen: false,
      selectedCommodoreId: null,
      commodoreGifts: {},
    };
    const chatBootstrap: CompanionChatBootstrapData = {
      schemaVersion: 1,
      document: "companion-chat",
      platform: "darwin",
      locale: "ko",
      theme: "dark",
      enabled: true,
      mainWindowVisible: false,
      homeConnectionId: "home",
      open: true,
      commodoreId: "comm-1",
      anchor: { x: 200, y: 300 },
      displayLabel: "Bori",
    };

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
      "closeChat",
      "cycleAttention",
      "gatherToEdge",
      "getState",
      "openMainWindow",
      "resetPositions",
      "resolveRoomAnchor",
      "saveActorPosition",
      "selectCommodore",
      "selectDisplay",
      "setPointerPassthrough",
      "setPreferences",
      "setSnoozed",
    ]);
    expect("setEnabled" in overlayApi.companion!).toBe(false);
    expect("openExternal" in overlayApi.companion!).toBe(false);
    expect(Object.keys(overlayApi.on!).sort()).toEqual([
      "companionAppearanceInvalidated",
      "companionChatTargetChanged",
      "companionCommodoreGiftsChanged",
      "companionDisplayChanged",
      "companionLayoutCommand",
      "companionLocaleChanged",
      "companionPointerChanged",
      "companionPowerPaused",
      "companionPreferencesChanged",
      "companionRoomAnchorRequested",
      "companionStateChanged",
      "companionSummonRequested",
      "companionThemeChanged",
      "connectionsSocketClosed",
      "connectionsSocketMessage",
    ]);

    const chatApi = createScreenPreloadApi(makeIpc(chatBootstrap)) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(chatApi).sort()).toEqual(["bootstrap", "companion", "connections", "on"]);
    expect(Object.keys(chatApi.connections!).sort()).toEqual(["socketAck", "socketClose", "socketOpen", "socketSendPresence"]);
    expect("socketSend" in chatApi.connections!).toBe(false);
    expect("add" in chatApi.connections!).toBe(false);
    expect(Object.keys(chatApi.companion!).sort()).toEqual([
      "closeChat",
      "cycleAttention",
      "getState",
      "openExternal",
      "openMainWindow",
      "selectCommodore",
    ]);
    expect("setPointerPassthrough" in chatApi.companion!).toBe(false);
    expect("saveActorPosition" in chatApi.companion!).toBe(false);
    expect("setEnabled" in chatApi.companion!).toBe(false);
    expect(Object.keys(chatApi.on!).sort()).toEqual([
      "companionChatTargetChanged",
      "companionLocaleChanged",
      "companionStateChanged",
      "companionThemeChanged",
      "connectionsSocketClosed",
      "connectionsSocketMessage",
    ]);

    // Server-side screen-bridge enforces cross-role rejection even if renderer fabricates an IPC call.
    const ipc = createFakeIpcMain();
    const handlers: Record<string, () => unknown> = {};
    for (const actionName of DESKTOP_BRIDGE_ACTIONS_BY_NAME.keys()) {
      handlers[actionName] = () => ({ ok: true });
    }
    const bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role) => (role === "companion-overlay" ? overlayBootstrap : chatBootstrap),
      handlers: handlers as never,
    });

    const mainDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    const overlayDoc = createFakeWebContents(DESKTOP_COMPANION_OVERLAY_URL);
    const chatDoc = createFakeWebContents(DESKTOP_COMPANION_CHAT_URL);
    const detachedDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const wrongUrlOverlayDoc = createFakeWebContents(DESKTOP_COMPANION_CHAT_URL);

    bridge.attach(mainDoc, { role: "main", windowId: "main" });
    bridge.attach(overlayDoc, { role: "companion-overlay", windowId: "companion-overlay" });
    bridge.attach(chatDoc, { role: "companion-chat", windowId: "companion-chat" });
    bridge.attach(detachedDoc, { role: "detached", windowId: "detached-1", surface: { connectionId: "home", surfaceId: "s1" } });
    bridge.attach(wrongUrlOverlayDoc, { role: "companion-overlay", windowId: "wrong-overlay" });

    // Cross-role rejections:
    await expect(ipc.invokeCall(mainDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: true }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.setEnabled.name, { enabled: false }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, "shell.storageSet", { entries: [{ key: "k", value: "v" }] }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.openExternal.name, { url: "https://example.com" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: false }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.saveActorPosition.name, { commodoreId: "c1", xRatio: 0.5, yRatio: 0.5, snappedEdge: null }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.openExternal.name, { url: "file:///etc/passwd" }))
      .rejects.toThrow("bridge_rejected:invalid_args");
    await expect(ipc.invokeCall(chatDoc, "connections.add", { accessLink: "fleet://join?code=abc" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(overlayDoc, "connections.socketSend", { socketId: "sock-1", data: "hi" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(chatDoc, "connections.socketSend", { socketId: "sock-1", data: "hi" }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(detachedDoc, "connections.socketOpen", { id: "home", kind: "events", fields: {} }))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(detachedDoc, COMPANION_BRIDGE_ACTIONS.getState.name, {}))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(wrongUrlOverlayDoc, COMPANION_BRIDGE_ACTIONS.getState.name, {}))
      .rejects.toThrow("bridge_rejected:unauthorized_frame");

    const send = "connections.socketSendPresence";
    const view = { v: 1, seq: 1, surface: "companion", target: "conv:commander:c1" };
    const point = { ...view, anchor: "entry:c4", point: { u: 0.3, v: 0.5 } };
    const frame = (event: string, data: unknown) => ({ socketId: "sock-1", data: JSON.stringify({ event, data }) });
    const activity = frame("presence:activity", { ...view, mode: "editing" });
    for (const doc of [overlayDoc, mainDoc, detachedDoc]) {
      await expect(ipc.invokeCall(doc, send, activity)).rejects.toThrow("bridge_rejected:unauthorized_frame");
    }
    for (const invalid of [
      { socketId: "sock-1", data: new Uint8Array(2) },
      { socketId: "sock-1", data: "invalid" },
      frame("presence:devices", view),
      frame("message", { text: "private" }),
      frame("presence:activity", { ...view, mode: "editing", text: "private" }),
      frame("presence:cursor", { ...point, visible: true, key: "private" }),
      frame("presence:click", { ...point, anchor: "section:brief" }),
    ]) await expect(ipc.invokeCall(chatDoc, send, invalid)).rejects.toThrow("bridge_rejected:invalid_args");
    for (const allowed of [activity, frame("presence:cursor", { ...point, visible: true }), frame("presence:click", point)]) {
      await expect(ipc.invokeCall(chatDoc, send, allowed)).resolves.toEqual({ ok: true });
    }

    // Allowed role-scoped calls succeed:
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.setPointerPassthrough.name, { passthrough: false }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(overlayDoc, COMPANION_BRIDGE_ACTIONS.saveActorPosition.name, { commodoreId: "c1", xRatio: 0.8, yRatio: 0.4, snappedEdge: "right" }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.closeChat.name, {}))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.selectCommodore.name, { commodoreId: "c1" }))
      .resolves.toEqual({ ok: true });
    await expect(ipc.invokeCall(chatDoc, COMPANION_BRIDGE_ACTIONS.openExternal.name, { url: "https://github.com/sbluemin/fleet-harness" }))
      .resolves.toEqual({ ok: true });

    // Event audience isolation: displayChanged, commodoreGiftsChanged & appearanceInvalidated reach ONLY companion-overlay; main topics never reach companion docs.
    bridge.emit("companion.displayChanged", { workArea: overlayBootstrap.workArea });
    bridge.emit("companion.commodoreGiftsChanged", { commodoreGifts: { "comm-1": "crown" } });
    bridge.emit("companion.appearanceInvalidated", { kind: "avatarFuzz" });
    bridge.emit("companion.pointerChanged", { inside: true, x: 400, y: 300 });
    expect(overlayDoc.sent.map((m) => m.envelope.topic)).toEqual([
      "companion.displayChanged",
      "companion.commodoreGiftsChanged",
      "companion.appearanceInvalidated",
      "companion.pointerChanged",
    ]);
    expect(chatDoc.sent).toHaveLength(0);
    expect(mainDoc.sent).toHaveLength(0);

    bridge.emit("connections.changed", { all: [], homeId: "home" });
    expect(mainDoc.sent.map((m) => m.envelope.topic)).toEqual(["connections.changed"]);
    expect(overlayDoc.sent.map((m) => m.envelope.topic)).toEqual([
      "companion.displayChanged",
      "companion.commodoreGiftsChanged",
      "companion.appearanceInvalidated",
      "companion.pointerChanged",
    ]);
    expect(chatDoc.sent).toHaveLength(0);

    expect(DESKTOP_BRIDGE_EVENTS["companion.stateChanged"].audience).toEqual(["main", "companion-overlay", "companion-chat"]);
    expect(DESKTOP_BRIDGE_EVENTS["companion.commodoreGiftsChanged"].audience).toEqual(["companion-overlay"]);
    expect(DESKTOP_BRIDGE_EVENTS["companion.appearanceInvalidated"].audience).toEqual(["companion-overlay"]);
    expect(DESKTOP_BRIDGE_EVENTS["companion.pointerChanged"].audience).toEqual(["companion-overlay"]);
    bridge.dispose();
  });

  it("syncs only the sanitized home commodoreGifts preference to companion-overlay on bootstrap and live shell.storageSet", async () => {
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
    deviceStorage.applyEntries([
      {
        key: `c:home-1:${WORLD_COMMODORE_GIFTS_STORAGE_KEY}`,
        value: JSON.stringify({ "comm-a": "crown", "comm-invalid": "not-a-hat" }),
      },
      { key: "c:home-1:unrelated.secret", value: "must-not-appear" },
    ]);

    let bridge: ScreenBridge | null = null;
    const controller = createCompanionController({
      platform: "darwin",
      store: createInMemoryCompanionStore({ enabled: true }),
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home-1",
      readHomeCommodoreGifts: (homeId) => readHomeCommodoreGiftsFromStorage(deviceStorage, homeId),
      displays: displays.source,
      createOverlayWindow: (area) => {
        const fake = createFakeOverlayWindow(area);
        overlays.push(fake);
        return fake.win;
      },
      createChatWindow: (bounds) => createFakeChatWindow(bounds).win,
      hideMainWindow: vi.fn(),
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
        if (role === "companion-chat") return ownScreen.getCompanionChatBootstrapData();
        return ownScreen.getBootstrapData();
      },
      handlers: ownScreen.handlers,
    });

    const mainDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    bridge.attach(mainDoc, { role: "main", windowId: "main" });

    controller.enter();
    const overlay = overlays[0]!;
    const overlayBootstrap = ipc.sendSyncBootstrap(overlay.webContents) as CompanionOverlayBootstrapData;
    expect(overlayBootstrap.commodoreGifts).toEqual({ "comm-a": "crown" });

    const beforeCount = overlay.webContents.sent.length;
    // Unrelated key and non-home server key do NOT emit commodoreGiftsChanged.
    await ipc.invokeCall(mainDoc, "shell.storageSet", {
      entries: [
        { key: "c:home-1:fleet.theWorld.villageBiomes.v1", value: JSON.stringify({ "comm-a": "sakura" }) },
        { key: `c:remote-2:${WORLD_COMMODORE_GIFTS_STORAGE_KEY}`, value: JSON.stringify({ "comm-a": "explorer" }) },
        { key: WORLD_COMMODORE_GIFTS_STORAGE_KEY, value: JSON.stringify({ "comm-a": "admiral" }) },
      ],
    });
    expect(overlay.webContents.sent.slice(beforeCount)).toEqual([]);

    // Live World gift update for home connection pushes sanitized map to overlay only.
    await ipc.invokeCall(mainDoc, "shell.storageSet", {
      entries: [
        {
          key: `c:home-1:${WORLD_COMMODORE_GIFTS_STORAGE_KEY}`,
          value: JSON.stringify({ "comm-a": "explorer", "comm-b": "none", "comm-bad": "bogus" }),
        },
      ],
    });
    const pushed = overlay.webContents.sent.slice(beforeCount);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]?.envelope).toEqual({
      topic: "companion.commodoreGiftsChanged",
      payload: { commodoreGifts: { "comm-a": "explorer", "comm-b": "none" } },
    });

    // Identical write does NOT emit a duplicate event.
    await ipc.invokeCall(mainDoc, "shell.storageSet", {
      entries: [
        {
          key: `c:home-1:${WORLD_COMMODORE_GIFTS_STORAGE_KEY}`,
          value: JSON.stringify({ "comm-a": "explorer", "comm-b": "none" }),
        },
      ],
    });
    expect(overlay.webContents.sent.slice(beforeCount)).toHaveLength(1);

    // Narrow appearance invalidation reaches ONLY the open overlay and is suppressed once disabled/closed.
    const beforeInvalidate = overlay.webContents.sent.length;
    controller.invalidateAppearance("avatarFuzz");
    controller.invalidateAppearance("avatars");
    expect(overlay.webContents.sent.slice(beforeInvalidate).map((m) => m.envelope)).toEqual([
      { topic: "companion.appearanceInvalidated", payload: { kind: "avatarFuzz" } },
      { topic: "companion.appearanceInvalidated", payload: { kind: "avatars" } },
    ]);

    controller.setEnabled(false);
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
    listeners.get("will-navigate")?.(navToChat, DESKTOP_COMPANION_CHAT_URL);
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
    const chats: Array<ReturnType<typeof createFakeChatWindow> & { readonly bgCalls: string[]; readonly createdTheme: "dark" | "light" }> = [];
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
      createChatWindow: (bounds, theme) => {
        const fake = createFakeChatWindow(bounds);
        const bgCalls: string[] = [];
        fake.win.setBackgroundColor = (color: string) => { bgCalls.push(color); };
        const wrapped = { ...fake, bgCalls, createdTheme: theme };
        chats.push(wrapped);
        return fake.win;
      },
      hideMainWindow: hideMain,
      showMainWindow: showMain,
      getBridge: () => null,
      onStateChanged: stateChangeSpy,
    });

    // D1: close-to-hide auto-enters companion on the monitor where main window lived (P3).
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
      { onMainWindowHiddenByClose: () => { if (controller.isEnabled()) controller.enter(); } },
    );
    lifecycle.attachWindow(mainWin as never);
    closeHandler?.({ preventDefault: vi.fn() });
    expect(mainWin.hide).toHaveBeenCalledOnce();
    expect(controller.getState().overlayVisible).toBe(true);
    expect(overlays[0]?.getBounds()).toEqual({ x: 1440, y: 0, width: 1920, height: 1080 });

    // P3: save actor position and confirm it round-trips in bootstrap & store.
    controller.saveActorPosition({ commodoreId: "comm-1", xRatio: 0.92, yRatio: 0.45, snappedEdge: "right" });
    expect(controller.getOverlayBootstrapData().actorPositions?.["comm-1"]).toEqual({
      xRatio: 0.92,
      yRatio: 0.45,
      snappedEdge: "right",
    });

    // V1 + fix 3: chat opens in light theme and updates backgroundColor live on dark switch.
    controller.selectCommodore({ commodoreId: "comm-1", anchor: { x: 400, y: 300 }, displayLabel: "Tori" });
    expect(chats[0]?.createdTheme).toBe("light");
    const beforeSwitchBounds = chats[0]?.win.getBounds();

    // F1: switching commodore from chat without anchor keeps chat window position stable.
    controller.selectCommodore({ commodoreId: "comm-2", displayLabel: "Bori" });
    expect(controller.getChatBootstrapData().commodoreId).toBe("comm-2");
    expect(chats[0]?.win.getBounds()).toEqual(beforeSwitchBounds);

    controller.setTheme("dark");
    expect(chats[0]?.bgCalls).toContain(resolveCompanionChatBackgroundColor("dark"));

    // P3: explicit monitor switch updates overlay bounds and persists displayId.
    controller.selectDisplay(1);
    expect(overlays[0]?.getBounds()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    expect(saved.displayId).toBe(1);
    expect(displayListener).not.toBeNull();

    // D1: tray toggle builds companion menu items and disables cleanly.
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
        isEnabled: () => controller.isEnabled(),
        isOverlayVisible: () => controller.getState().overlayVisible,
        toggleEnabled: () => { controller.toggleEnabled(); },
        toggleSession: () => { controller.enter(); },
        listDisplays: () => controller.listDisplays(),
        selectDisplay: (id) => { controller.selectDisplay(id); },
      },
    });
    const labels = (trayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
    expect(labels).toContain("Desktop Companion");
    expect(labels).toContain("Return to Fleet Console");
    expect(labels).toContain("Companion Display");

    controller.toggleEnabled();
    expect(controller.isEnabled()).toBe(false);
    expect(controller.getState().overlayVisible).toBe(false);

    // V1 window-policy: createSecureCompanionChatWindow applies light backgroundColor from first frame.
    const capturedOpts: Array<Record<string, unknown>> = [];
    const bwCtor = vi.fn(function BrowserWindow(this: Record<string, unknown>, opts: Record<string, unknown>) {
      capturedOpts.push(opts);
      this.webContents = { on: vi.fn(), setWindowOpenHandler: vi.fn(), session: {} };
    });
    createSecureCompanionChatWindow(bwCtor as never, {
      bounds: { x: 0, y: 0, width: 460, height: 620 },
      minWidth: 320,
      minHeight: 360,
      theme: "light",
      iconPath: "/icon.png",
      screenPreloadPath: "/preload.cjs",
      screenSession: {} as never,
    });
    expect(capturedOpts[0]?.backgroundColor).toBe(resolveCompanionChatBackgroundColor("light"));
    expect(capturedOpts[0]?.acceptFirstMouse).toBe(true);

    // P3 desktop-state persistence round-trip for displayId + actorPositions.
    let persistedJson = "";
    const memFs = {
      readFileSync: () => persistedJson,
      mkdirSync: () => undefined,
      writeFileSync: (_p: string, data: string) => { persistedJson = data; },
      renameSync: () => undefined,
    };
    const state = createDesktopState("/tmp/desktop-state.json", memFs);
    state.companion.save({
      enabled: true,
      displayId: 2,
      actorPositions: { "comm-1": { xRatio: 0.85, yRatio: 0.4, snappedEdge: "right" } },
    });
    expect(state.companion.load()).toEqual({
      enabled: true,
      displayId: 2,
      actorPositions: { "comm-1": { xRatio: 0.85, yRatio: 0.4, snappedEdge: "right" } },
    });

    controller.dispose();
  });

  it("positions companion chat clear of the clicked avatar on all sides and clears hover on open/switch/close, activates macOS OS focus, permits companion-chat clipboard write, localizes ko menus, and manages F1 global shortcut", async () => {
    // P2: left/right/compact-center clearance (no 1px overlap with avatar body+hat+shadow).
    const desktop: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
    const leftActor = computeCompanionChatBounds(desktop, { x: 60, y: 540 });
    expect(leftActor.x).toBeGreaterThanOrEqual(60 + COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    const rightActor = computeCompanionChatBounds(desktop, { x: 1360, y: 650 });
    expect(rightActor.x + rightActor.width).toBeLessThanOrEqual(1360 - COMPANION_CHAT_ANCHOR_CLEARANCE_X);
    const compact: CompanionWorkArea = { x: 0, y: 0, width: 960, height: 540, scaleFactor: 1 };
    const centerCompact = computeCompanionChatBounds(compact, { x: 480, y: 300 });
    expect(centerCompact.x >= 480 + COMPANION_CHAT_ANCHOR_CLEARANCE_X || centerCompact.x + centerCompact.width <= 480 - COMPANION_CHAT_ANCHOR_CLEARANCE_X).toBe(true);

    // D3 clipboard permission: ownScreenSession allows clipboard-sanitized-write for companion-chat while denying companion-overlay.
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
    const chatWc = {} as WebContents;
    const overlayWc = {} as WebContents;
    applyOwnScreenWindowPolicy(mainWc, {
      role: "main",
      isCompanionChatContents: (wc) => wc === chatWc,
    });
    expect(capturedCheck.fn?.(chatWc, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: DESKTOP_COMPANION_CHAT_URL, isMainFrame: true })).toBe(true);
    expect(capturedCheck.fn?.(overlayWc, "clipboard-sanitized-write", DESKTOP_APP_ORIGIN, { requestingUrl: DESKTOP_COMPANION_OVERLAY_URL, isMainFrame: true })).toBe(false);

    // D3 macOS focus + F1 globalShortcut + P2 hover cleanup + P3 ko menu localization.
    const registered = new Map<string, () => void>();
    const activateApp = vi.fn();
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
      activateApp,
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
      createChatWindow: (bounds) => {
        const fake = createFakeChatWindow(bounds);
        chats.push(fake);
        return fake.win;
      },
      hideMainWindow: vi.fn(),
      showMainWindow: showMain,
      getBridge: () => fakeBridge,
    });

    expect(controller.getShortcut()).toEqual({ enabled: true, accelerator: "Alt+Shift+M", status: "registered" });
    controller.enter();
    overlays[0]!.webContents.emit("did-finish-load");

    // Global shortcut triggers summonRequested on overlay.
    registered.get("Alt+Shift+M")?.();
    expect(emitted.some((e) => e.topic === "companion.summonRequested")).toBe(true);

    // Selecting commodore activates macOS app focus and clears hover nameplate.
    controller.selectCommodore({ commodoreId: "comm-1", anchor: { x: 60, y: 540 }, displayLabel: "도리" });
    expect(activateApp).toHaveBeenCalled();
    expect(emitted.some((e) => e.topic === "companion.pointerChanged" && (e.payload as { inside: boolean }).inside === false)).toBe(true);

    // Pressing global shortcut again toggles chat closed while keeping overlay visible (no macOS app.hide()).
    registered.get("Alt+Shift+M")?.();
    expect(controller.getState().chatOpen).toBe(false);
    expect(chats[0]!.win.isVisible()).toBe(false);
    expect(overlays[0]!.win.isVisible()).toBe(true);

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

    // Returning to Console must not destroy the source before a matching acknowledgement.
    const target = { commodoreId: "comm-1", connectionId: "home-1" };
    controller.selectCommodore({ ...target, openMode: "ask", targetId: "a_pending" });
    await controller.openMainWindow({ ...target, askId: "a_pending" });
    expect(showMain).toHaveBeenLastCalledWith("comm-1", undefined, "home-1", undefined, undefined, "a_pending");
    controller.setMainWindowVisible(true);
    expect(chats[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.win.isVisible()).toBe(false);
    controller.enter();
    controller.selectCommodore(target);
    const transfer = controller.openMainWindow({ ...target, draftText: "unsent" });
    const offer = showMain.mock.lastCall?.[4];
    expect(offer.text).toBe("unsent");
    controller.setMainWindowVisible(true);
    expect(chats[0]!.win.isDestroyed()).toBe(false);
    expect(chats[0]!.win.isVisible()).toBe(false);
    controller.finishDraft("stale", true);
    controller.finishDraft(offer.id, false);
    expect(await transfer).toEqual({ ok: true, draftAccepted: false });
    controller.enter();
    controller.selectCommodore(target);
    expect(chats).toHaveLength(1);

    // P3 Korean tray menu labels.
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
          isEnabled: () => true,
          isOverlayVisible: () => true,
          toggleEnabled: vi.fn(),
          toggleSession: vi.fn(),
          summonChat: vi.fn(),
        },
      },
    );
    const koLabels = (koTrayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
    expect(koLabels).toContain("데스크톱 컴패니언");
    expect(koLabels).toContain("Fleet Console로 돌아가기");
    expect(koLabels).toContain("확인 대기 사령관 채팅 열기/닫기");

    controller.dispose();
    expect(registered.size).toBe(0);
  });

  it("enforces multi-connection allowlist routing, macOS frontmost focus restore without app.hide, nearby-actor avoidance, cold summon fallback, and F1 snooze/gather/reset controls", async () => {
    vi.useFakeTimers();
    try {
      const desktop: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
      // P1 nearby actor avoidance: clicking (60, 540) with a nearby actor at (220, 500) avoids covering the nearby actor.
      const avoided = computeCompanionChatBounds(
        desktop,
        { x: 60, y: 540 },
        { width: 460, height: 620 },
        [{ x: 220, y: 500 }],
      );
      expect(avoided.x).toBeGreaterThanOrEqual(60 + COMPANION_CHAT_ANCHOR_CLEARANCE_X);
      const overlapsNearby =
        avoided.x < 220 + 54
        && avoided.x + avoided.width > 220 - 54
        && avoided.y < 500 + 36
        && avoided.y + avoided.height > 500 - 64;
      expect(overlapsNearby).toBe(false);

      const emitted: Array<{ topic: string; payload: unknown }> = [];
      const fakeBridge = {
        attach: vi.fn(() => () => undefined),
        emit: vi.fn((topic: string, payload: unknown) => { emitted.push({ topic, payload }); }),
        emitTopic: vi.fn(),
        dispose: vi.fn(),
      } as unknown as ScreenBridge;
      const overlays: ReturnType<typeof createFakeOverlayWindow>[] = [];
      const chats: ReturnType<typeof createFakeChatWindow>[] = [];
      const activateApp = vi.fn();
      const captureFrontmostApp = vi.fn<() => number | null>(() => 777);
      const restoreFrontmostApp = vi.fn();
      const showMain = vi.fn();
      const resolveColdSummonFallback = vi.fn(async () => ({
        commodoreId: "comm-remote-1",
        connectionId: "remote-1",
        displayLabel: "원격 사령관",
      }));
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
        activateApp,
        captureFrontmostApp,
        restoreFrontmostApp,
        resolveColdSummonFallback,
        createOverlayWindow: (wa) => {
          const fake = createFakeOverlayWindow(wa);
          overlays.push(fake);
          return fake.win;
        },
        createChatWindow: (bounds) => {
          const fake = createFakeChatWindow(bounds);
          chats.push(fake);
          return fake.win;
        },
        hideMainWindow: vi.fn(),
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
      controller.selectCommodore({ commodoreId: "comm-x", connectionId: "rogue-conn" });
      expect(controller.getState().chatOpen).toBe(false);

      // D3 cold summon fallback when lastSelectedCommodoreId === null.
      controller.summonChat();
      await vi.advanceTimersByTimeAsync(700);
      expect(resolveColdSummonFallback).toHaveBeenCalledTimes(1);
      expect(controller.getState().chatOpen).toBe(true);
      expect(controller.getState().selectedCommodoreId).toBe("comm-remote-1");
      expect(controller.getState().selectedConnectionId).toBe("remote-1");

      // P1 macOS focus restore on chat close keeps overlay visible and restores captured external PID.
      expect(captureFrontmostApp).toHaveBeenCalledTimes(1);
      controller.closeChat();
      expect(restoreFrontmostApp).toHaveBeenCalledWith(777);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      // A native prompt borrows focus; switching to another app dismisses chat without reactivating PID 777.
      controller.selectCommodore({ commodoreId: "comm-home-1" });
      await controller.withNativeDialogFocusGuard(async () => {
        chats[0]!.emit("blur");
        expect(controller.getState().chatOpen).toBe(true);
      });
      chats[0]!.emit("blur");
      expect(chats[0]!.win.isVisible()).toBe(false);
      expect(controller.getState()).toMatchObject({ chatOpen: false, selectedCommodoreId: null, overlayVisible: true });
      expect(restoreFrontmostApp).toHaveBeenCalledTimes(1);

      // P1 macOS mouse-click sequence: hover (passthrough -> false) pre-captures external PID 888
      // before mouseDown activates Fleet (so selectCommodore sees null), and closeChat still restores 888.
      captureFrontmostApp.mockReturnValueOnce(888).mockReturnValueOnce(null);
      controller.setPointerPassthrough(false);
      controller.selectCommodore({
        commodoreId: "comm-home-1",
        connectionId: "home",
        anchor: { x: 200, y: 500 },
      });
      controller.closeChat();
      expect(restoreFrontmostApp).toHaveBeenLastCalledWith(888);
      expect(overlays[0]!.win.isVisible()).toBe(true);

      // H1 remote select + openAsk + openMainWindow forwards connectionId, and openMainWindow clears focus restore.
      controller.selectCommodore({
        commodoreId: "comm-wsl-1",
        connectionId: "wsl-ubuntu",
        anchor: { x: 60, y: 540 },
        openAsk: true,
      });
      expect(controller.getChatBootstrapData().connectionId).toBe("wsl-ubuntu");
      expect(controller.getChatBootstrapData().openAsk).toBe(true);
      controller.openMainWindow({ connectionId: "wsl-ubuntu", commodoreId: "comm-wsl-1", objectiveId: "obj-9" });
      expect(showMain).toHaveBeenCalledWith("comm-wsl-1", "obj-9", "wsl-ubuntu");

      // H1 actorPositions: home keeps bare key, remote uses composite key; F1 resetPositions clears all.
      controller.saveActorPosition({ commodoreId: "comm-home", connectionId: "home", xRatio: 0.2, yRatio: 0.3, snappedEdge: "left" });
      controller.saveActorPosition({ commodoreId: "comm-remote-1", connectionId: "remote-1", xRatio: 0.8, yRatio: 0.4, snappedEdge: "right" });
      expect(saved.actorPositions).toEqual({
        "comm-home": { xRatio: 0.2, yRatio: 0.3, snappedEdge: "left" },
        "remote-1::comm-remote-1": { xRatio: 0.8, yRatio: 0.4, snappedEdge: "right" },
      });

      // F1 snooze hides overlay while preserving enabled state, gatherToEdge/resetPositions emit layout commands.
      const snoozedSnap = controller.setSnoozed(true);
      expect(snoozedSnap.enabled).toBe(true);
      expect(snoozedSnap.snoozed).toBe(true);
      expect(snoozedSnap.overlayVisible).toBe(false);
      expect(overlays[0]!.win.isVisible()).toBe(false);
      controller.gatherToEdge();
      expect(controller.getState().snoozed).toBe(false);
      expect(emitted.some((e) => e.topic === "companion.layoutCommand" && (e.payload as { command: string }).command === "gather-to-edge")).toBe(true);
      controller.resetPositions();
      expect(saved.actorPositions).toBeUndefined();
      expect(emitted.some((e) => e.topic === "companion.layoutCommand" && (e.payload as { command: string }).command === "reset-positions")).toBe(true);

      // D3 cycleAttention emits cycle=true with current exclusion.
      controller.cycleAttention();
      expect(emitted.some((e) => e.topic === "companion.summonRequested" && (e.payload as { cycle?: boolean }).cycle === true)).toBe(true);

      // Phase 4: setPreferences persists & emits preferencesChanged.
      const prefSnap = controller.setPreferences({
        motionMode: "lively",
        roamRange: "free",
        interactionsEnabled: false,
        bottomSafeMarginEnabled: true,
        remoteIndicatorEnabled: false,
        alwaysShowNametag: true,
      });
      expect(prefSnap.preferences).toEqual({
        motionMode: "lively",
        roamRange: "free",
        interactionsEnabled: false,
        bottomSafeMarginEnabled: true,
        remoteIndicatorEnabled: false,
        alwaysShowNametag: true,
        hideAdmiral: false,
        hideOnFullScreen: false,
        stillOnBattery: false,
        commandReactionsEnabled: true,
      });
      expect(saved.preferences).toEqual(prefSnap.preferences);
      expect(emitted.some((e) => e.topic === "companion.preferencesChanged")).toBe(true);

      // Phase 4 P1(fix 6): async captureFrontmostApp records external PID without blocking and restores on closeChat.
      controller.setPointerPassthrough(true);
      captureFrontmostApp.mockReturnValueOnce(Promise.resolve(999) as unknown as number).mockReturnValueOnce(null);
      controller.setPointerPassthrough(false);
      await Promise.resolve();
      await Promise.resolve();
      controller.selectCommodore({
        commodoreId: "comm-home-1",
        connectionId: "home",
        anchor: { x: 240, y: 500 },
        openMode: "objectives",
      });
      expect(controller.getChatBootstrapData().openMode).toBe("objectives");
      controller.closeChat();
      expect(restoreFrontmostApp).toHaveBeenLastCalledWith(999);

      // Phase 4 P3(fix 10): disabling companion while main window is hidden restores the main window instead of 0 visible windows.
      showMain.mockClear();
      controller.setEnabled(false);
      expect(showMain).toHaveBeenCalledTimes(1);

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
            isEnabled: () => true,
            isOverlayVisible: () => true,
            toggleEnabled: vi.fn(),
            toggleSession: vi.fn(),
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
      expect(appSub.some((item) => item.label === "이동 범위")).toBe(true);

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("supports phase 5 power/battery/fullscreen controls, native dialog focus guard, pinned preservation, display lists, and locale home label sync", async () => {
    vi.useFakeTimers();
    try {
      const display1: CompanionWorkArea = { x: 0, y: 0, width: 1440, height: 900, scaleFactor: 2 };
      const display2: CompanionWorkArea = { x: 1440, y: 0, width: 1920, height: 1080, scaleFactor: 1 };
      let cursorReads = 0;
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
        createChatWindow: (bounds) => {
          const fake = createFakeChatWindow(bounds);
          chats.push(fake);
          return fake.win;
        },
        hideMainWindow: vi.fn(),
        showMainWindow: vi.fn(),
        getBridge: () => fakeBridge,
      });

      controller.enter();
      controller.selectCommodore({
        commodoreId: "11111111-1111-4111-8111-111111111111",
        anchor: { x: 200, y: 200 },
        openMode: "objectives",
      });
      expect(chats.length).toBe(1);
      expect(chats[0]!.win.isVisible()).toBe(true);
      expect(controller.getState().chatOpen).toBe(true);
      expect(controller.getChatBootstrapData().openMode).toBe("objectives");

      // P1: setBackgroundThrottling symmetric restore on close/reopen.
      controller.closeChat();
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
      controller.selectCommodore({
        commodoreId: "11111111-1111-4111-8111-111111111111",
        anchor: { x: 200, y: 200 },
      });
      expect(chats[0]!.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);

      // P1: hideOnFullScreen dynamically updates setVisibleOnAllWorkspaces on open windows.
      controller.setPreferences({ hideOnFullScreen: true });
      expect(overlays[0]!.workspacesCalls.at(-1)?.options).toEqual({
        visibleOnFullScreen: false,
        skipTransformProcessType: true,
      });
      expect(chats[0]!.win.setVisibleOnAllWorkspaces).toHaveBeenLastCalledWith(true, { visibleOnFullScreen: false });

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
      expect(setAlwaysOnTopSpy).toHaveBeenLastCalledWith(true, "floating");

      // P3: saveActorPosition preserves existing pinned: true when omitted, and clears/persists pinned: false across bridge + desktop-state reload (commodore & admiral).
      for (const actorId of ["comm-1", "__admiral__"] as const) {
        const pinArgs = COMPANION_BRIDGE_ACTIONS.saveActorPosition.validate({
          commodoreId: actorId, xRatio: 0.2, yRatio: 0.3, snappedEdge: null, pinned: true,
        });
        expect(pinArgs?.pinned).toBe(true);
        controller.saveActorPosition(pinArgs!);
        controller.saveActorPosition({ commodoreId: actorId, xRatio: 0.5, yRatio: 0.6, snappedEdge: null });
        expect(saved.actorPositions?.[actorId]?.pinned).toBe(true);
        const unpinArgs = COMPANION_BRIDGE_ACTIONS.saveActorPosition.validate({
          commodoreId: actorId, xRatio: 0.5, yRatio: 0.6, snappedEdge: null, pinned: false,
        });
        expect(unpinArgs?.pinned).toBe(false);
        controller.saveActorPosition(unpinArgs!);
        expect(saved.actorPositions?.[actorId]?.pinned).toBe(false);
        // Drag save after unpin must not resurrect pinned: true.
        controller.saveActorPosition({ commodoreId: actorId, xRatio: 0.6, yRatio: 0.6, snappedEdge: null });
        expect(saved.actorPositions?.[actorId]?.pinned).toBe(false);
      }
      let persistedStateJson = "";
      const reloadFs = {
        readFileSync: () => persistedStateJson,
        mkdirSync: () => undefined,
        writeFileSync: (_p: string, data: string) => { persistedStateJson = data; },
        renameSync: () => undefined,
      };
      const reloadState = createDesktopState("/tmp/companion-unpin-reload.json", reloadFs);
      reloadState.companion.save(saved);
      const reloadedPrefs = createDesktopState("/tmp/companion-unpin-reload.json", reloadFs).companion.load();
      expect(reloadedPrefs.actorPositions?.["comm-1"]?.pinned).toBe(false);
      expect(reloadedPrefs.actorPositions?.["__admiral__"]?.pinned).toBe(false);

      // P2: connection-registry home label updates on en -> ko -> en locale switch without touching custom labels.
      const registry = createConnectionRegistry({ initialLocale: "en" });
      registry.registerHome({ origin: "http://127.0.0.1:4100" });
      expect(registry.get("home")?.label).toBe("This computer");
      registry.setLocale("ko");
      expect(registry.get("home")?.label).toBe("이 컴퓨터");
      registry.setLocale("en");
      expect(registry.get("home")?.label).toBe("This computer");

      // P1: tray/app menu exposes the 3 new preference checkboxes in Korean and English.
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
            isEnabled: () => true,
            isOverlayVisible: () => true,
            toggleEnabled: vi.fn(),
            toggleSession: vi.fn(),
            getPreferences: () => controller.getPreferences(),
            setPreferences: vi.fn(),
          },
        },
      );
      const trayLabels = (koTrayTemplates[0] as Array<{ label?: string }>).map((item) => item.label).filter(Boolean);
      expect(trayLabels).toContain("전체화면 앱 위에서 자동 숨기기");
      expect(trayLabels).toContain("배터리 사용 시 가만히 전환");
      expect(trayLabels).not.toContain("단체방 오버레이 알림");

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
        distros: async () => [],
        inspect: async () => { throw new Error("wsl_unavailable"); },
        add: () => { throw new Error("wsl_unavailable"); },
        checkTools: async () => [],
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
      createChatWindow: (bounds) => createFakeChatWindow(bounds).win,
      hideMainWindow: vi.fn(),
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

  it("Phase 6 P1/P2/D1/D2/V1: captures macOS frontmost PID before activateApp, monitors Win11 full-screen hide/restore, and handles batteryStillActive override", async () => {
    // 1. P1: macOS async captureFrontmostApp completes before activateApp and restores on closeChat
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

    const macController = createCompanionController({
      platform: "darwin",
      store,
      initialLocale: "ko",
      initialTheme: "dark",
      initialHomeConnectionId: "home",
      displays: { getPrimaryWorkArea: () => ({ x: 0, y: 0, width: 1440, height: 900, scaleFactor: 1 }), subscribe: () => () => undefined },
      createOverlayWindow: (wa) => createFakeOverlayWindow(wa).win,
      createChatWindow: (bounds) => createFakeChatWindow(bounds).win,
      hideMainWindow: vi.fn(),
      showMainWindow: vi.fn(),
      activateApp: () => { order.push("activateApp"); },
      captureFrontmostApp: () => new Promise<number | null>((resolve) => {
        order.push("captureStart");
        resolveCapture = resolve;
      }),
      restoreFrontmostApp: (pid) => { restoredPids.push(pid); },
      frontmostCaptureTimeoutMs: 200,
      getBridge: () => fakeBridge,
    });

    macController.enter();
    macController.selectCommodore({
      commodoreId: "11111111-1111-4111-8111-111111111111",
      anchor: { x: 200, y: 200 },
    });
    expect(order).toEqual(["captureStart"]);
    resolveCapture!(4242);
    await new Promise((r) => setTimeout(r, 15));
    expect(order).toEqual(["captureStart", "activateApp"]);

    macController.closeChat();
    expect(restoredPids).toEqual([4242]);

    // 2. P2: batteryStillActive forced state + direct calm/lively click override + AC reset
    macController.setPreferences({ motionMode: "calm", stillOnBattery: true, commandReactionsEnabled: false });
    expect(savedPrefs.preferences?.commandReactionsEnabled).toBe(false);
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
    const stopDetector = vi.fn();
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
      createChatWindow: (bounds) => createFakeChatWindow(bounds).win,
      hideMainWindow: vi.fn(),
      showMainWindow: vi.fn(),
      detectWindowsFullScreenApp: async () => winFullScreen,
      stopWindowsFullScreenDetector: stopDetector,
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

    winController.setPreferences({ hideOnFullScreen: false });
    expect(stopDetector).toHaveBeenCalled();
    winController.dispose();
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

  it("rejects unknown screens, unknown tabs, and a tab without a screen", () => {
    const draft = { commodoreId: "comm-1", connectionId: "home", draftText: "continue" };
    expect(validate(draft)).toEqual(draft);
    expect(validate({ ...draft, objectiveId: "obj-42" })).toBeNull();
    const group = {
      ...draft, objectiveId: "obj-42", draftObjectiveId: "obj-42", draftText: "hello \uFFFC",
      draftReferences: [{ kind: "broadcast", id: "all", label: "Everyone" }],
    };
    expect(validate(group)).toEqual(group);
    const peer = { kind: "peerObjective", id: "obj-42", label: "Goal", commodoreId: "comm-2" };
    const linked = { ...draft, draftText: "see \uFFFC", draftReferences: [peer] };
    expect(validate(linked)).toEqual(linked);
    expect(validate({ ...linked, draftReferences: [{ ...peer, commodoreId: undefined }] })).toBeNull();
    expect(validate({ ...group, draftReferences: [peer] })).toBeNull();
    expect(validate({ ...group, objectiveId: "obj-43" })).toBeNull();
    expect(validate({ ...group, draftText: "missing mark" })).toBeNull();
    expect(validate({ ...group, objectiveId: undefined, draftObjectiveId: undefined })).toBeNull();
    expect(validate({ ...draft, connectionId: undefined })).toBeNull();
    expect(validate({ surface: "settings" })).toBeNull();
    expect(validate({ surface: "models", section: "billing" })).toBeNull();
    expect(validate({ surface: 1 })).toBeNull();
    expect(validate({ section: "pool" })).toBeNull();
  });
});
