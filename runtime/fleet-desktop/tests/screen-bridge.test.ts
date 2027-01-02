import { ADMIRAL_TALK_AWAY } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CHROME_BRIDGE_ACTIONS, CHROME_BRIDGE_TOPICS, validateSurfaceRef } from "../bridge/chrome.js";
import {
  BRIDGE_BOOTSTRAP_CHANNEL,
  BRIDGE_CALL_CHANNEL,
  BRIDGE_EVENT_CHANNEL,
  CONNECTIONS_BRIDGE_ACTIONS,
  DESKTOP_BRIDGE_ACTIONS_BY_NAME,
  DESKTOP_BRIDGE_EVENTS,
  PAGES_BRIDGE_ACTIONS,
  POPUPS_BRIDGE_ACTIONS,
  SHELL_BRIDGE_ACTIONS,
  UPDATES_BRIDGE_ACTIONS,
  createBridgeActionRegistry,
  isValidConnectionId,
  utf8ByteLength,
  type DesktopBootstrapData,
  type DesktopBridgeHandlers,
} from "../bridge/index.js";
import { createScreenPreloadApi, type PreloadIpcClient } from "../preload/api.js";
import { DESKTOP_APP_ORIGIN, DESKTOP_SCREEN_ENTRY_URL } from "../src/app-scheme.js";
import { createChromeBridgeHandlers } from "../src/browser-chrome-bridge/handlers.js";
import { createDesktopState } from "../src/desktop-state.js";
import { createDeviceStorage } from "../src/device-storage.js";
import { createLaunchController } from "../src/launch-controller.js";
import { createOwnScreenChromeController } from "../src/own-screen-chrome-controller.js";
import { createOwnScreenController, type OwnScreenWindowLike } from "../src/own-screen-controller.js";
import { createPageSlotController } from "../src/page-slot-controller.js";
import { createPopupLayerPoolRegistry } from "../src/popup-layer-pool.js";
import {
  bindChromeBridgeHandlersToDispatcher,
  createScreenBridge,
  createScreenBridgeDispatcher,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
  type ScreenBridgeCaller,
} from "../src/screen-bridge.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-desktop-bridge-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createFakeIpcMain() {
  let bootstrapListener: ((event: BridgeIpcMainEvent) => void) | null = null;
  let callListener: ((event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>) | null = null;

  const ipcMain: BridgeIpcMainLike = {
    on(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL) bootstrapListener = listener;
    },
    removeListener(channel, listener) {
      if (channel === BRIDGE_BOOTSTRAP_CHANNEL && bootstrapListener === listener) bootstrapListener = null;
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
    sendSyncBootstrap(sender: BridgeWebContents, senderFrame: BridgeSenderFrame | null): unknown {
      const event: BridgeIpcMainEvent = { sender, senderFrame, returnValue: undefined };
      bootstrapListener?.(event);
      return event.returnValue;
    },
    invokeCall(sender: BridgeWebContents, senderFrame: BridgeSenderFrame | null, action: unknown, args: unknown): Promise<unknown> {
      if (!callListener) throw new Error("no_call_handler");
      return callListener({ sender, senderFrame }, action, args);
    },
  };
}

function createFakeWebContents(url: string, origin = DESKTOP_APP_ORIGIN) {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  let destroyed = false;
  const mainFrame: BridgeSenderFrame = {
    url,
    origin,
    send(channel, ...args) {
      sent.push({ channel, payload: args[0] });
    },
  };
  const contents: BridgeWebContents = {
    get mainFrame() {
      return destroyed ? null : mainFrame;
    },
    isDestroyed: () => destroyed,
  };
  return {
    contents,
    mainFrame,
    sent,
    destroy: () => {
      destroyed = true;
    },
  };
}

function makeStubBootstrap(): DesktopBootstrapData {
  return {
    schemaVersion: 1,
    platform: "darwin",
    appVersion: "0.49.2",
    locale: "en",
    storage: { entries: { "fleet-console.theme-hint": "dark" }, maxBytes: 1024 },
    connections: { all: [], homeId: null, preferredId: null },
    window: {
      state: { fullscreen: false, maximized: false, focused: true },
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
      titleBar: { supported: true, supportsBackdropTransparent: false, cutouts: { bandHeight: 52, leading: { width: 88, height: 52 }, trailing: null } },
    },
    managed: { targets: [], canRequestPermission: true, canCaptureWindow: true },
    pages: { viewport: null, presentations: [] },
    fonts: { scale: 1 },
    updates: { enabled: false, state: { phase: "idle" } },
    companionChat: { talk: ADMIRAL_TALK_AWAY, connectionId: null, card: { x: 0, y: 0, width: 0, height: 0 } },
    companion: { enabled: false },
    popupLayer: { mode: "same-document" },
  };
}

function makeStubHandlers(): DesktopBridgeHandlers {
  const chromeStubs: Record<string, () => unknown> = {};
  for (const spec of Object.values(CHROME_BRIDGE_ACTIONS)) {
    chromeStubs[spec.name] = () => (spec.name === "chrome.openRemoteFrames"
      ? { ok: true, streamUrl: "fleet-desktop://app/chrome-frames/stub" }
      : { ok: true });
  }
  return {
    ...(chromeStubs as unknown as Pick<DesktopBridgeHandlers, keyof typeof CHROME_BRIDGE_ACTIONS extends never ? never : Extract<keyof DesktopBridgeHandlers, `chrome.${string}`>>),
    "shell.signalReady": () => ({ ok: true }),
    "shell.setLocale": () => ({ ok: true }),
    "shell.setMotion": () => ({ ok: true }),
    "shell.setAppearance": () => ({ ok: true }),
    "shell.storageSet": () => ({ ok: true }),
    "shell.openLocalPath": () => ({ ok: false, reason: "unsupported" }),
    "shell.openExternal": () => ({ ok: true }),
    "shell.windowMinimize": () => ({ ok: true }),
    "shell.windowReveal": () => ({ ok: true }),
    "shell.windowToggleMaximize": () => ({ ok: true }),
    "shell.windowClose": () => ({ ok: true }),
    "shell.titleBarSetBand": () => ({ ok: true }),
    "shell.titleBarSetBackdropTransparent": () => ({ ok: true }),
    "shell.managedRun": () => ({ ok: true }),
    "shell.managedServerList": () => ({ candidates: [], jobs: [] }),
    "shell.managedServerConnect": () => ({ job: null }),
    "shell.managedServerTrust": () => ({ ok: true }),
    "shell.managedServerChoose": () => ({ ok: true }),
    "shell.managedServerDismiss": () => ({ ok: true }),
    "shell.managedReconnect": () => ({ ok: true }),
    "shell.managedSetAutostart": () => ({ ok: true }),
    "shell.managedSetHomeUse": () => ({ ok: true }),
    "shell.managedUninstall": () => ({ ok: true }),
    "shell.managedRequestPermission": () => ({ ok: true }),
    "shell.managedPrepareCapture": () => ({ ok: false, reason: "unavailable" }),
    "shell.managedClearCapture": () => ({ ok: true }),
    "shell.managedGetDetails": () => ({ details: null }),
    "shell.managedTakeOver": () => ({ ok: false, reason: "not_managed" }),
    "shell.managedMaintenance": () => ({ ok: false, reason: "not_managed" }),
    "shell.managedRemove": () => ({ ok: false, reason: "not_managed" }),
    "shell.managedOpenLogsFolder": () => ({ ok: true }),
    "connections.add": () => ({ ok: false, reason: "unreachable" }),
    "connections.forget": () => ({ ok: true }),
    "connections.rename": () => ({ ok: true }),
    "connections.join": () => ({ kind: "unreachable", retryAfterMs: null }),
    "connections.setClosed": () => ({ ok: true }),
    "connections.cancelRelay": () => ({ ok: true }),
    "connections.socketOpen": () => ({ ok: false, kind: "unreachable", code: "unavailable" }),
    "connections.socketSend": () => ({ ok: false }),
    "connections.socketAck": () => ({ ok: true }),
    "connections.socketClose": () => ({ ok: true }),
    "pages.setBounds": () => ({ ok: true }),
    "pages.selectSpace": () => ({ ok: true }),
    "pages.openWindow": () => ({ ok: true }),
    "pages.closeWindow": () => ({ ok: true }),
    "pages.setForwardedShortcuts": () => ({ ok: true }),
    "streamSender.reportCapabilities": () => ({ ok: true }),
    "streamSender.syncComputerTargets": () => ({ ok: true }),
    "streamSender.sendPacket": () => ({ ok: true }),
    "streamSender.reportTargetEvent": () => ({ ok: true }),
    "streamSender.ackFrame": () => ({ ok: true }),
    "pages.attachmentResult": () => ({ ok: true }),
    "popups.setState": () => ({ ok: true }),
    "popups.setSlots": () => ({ ok: true }),
    "popups.completeToastMouse": () => ({ ok: true }),
    "updates.check": () => ({ ok: true }),
    "updates.download": () => ({ ok: true }),
    "updates.install": () => ({ ok: true }),
    "companion.enter": () => ({ ok: true }),
    "companion.getState": () => ({
      enabled: false,
      overlayVisible: false,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.setEnabled": ({ enabled }) => ({
      enabled,
      overlayVisible: enabled,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.setPointerPassthrough": () => ({ ok: true }),
    "companion.talk": () => ({ ok: true }),
    "companion.setQuickSize": () => ({ ok: true }),
    "companion.setDeck": () => ({ ok: true }),
    "companion.toggleDesk": () => ({ ok: true }),
    "companion.openDesk": () => ({ ok: true }),
    "companion.setDesk": () => ({ ok: true }),
    "companion.chatSeat": () => ({ ok: true }),
    "companion.avatarFlight": () => ({ ok: true }),
    "companion.pickImages": () => ({ files: [] }),
    "companion.pointerPressed": () => ({ pressed: false }),
    "companion.wordsShown": () => ({ ok: true }),
    "companion.openLink": () => ({ ok: true }),
    "companion.chatReady": () => ({ ok: true }),
    "companion.openMainWindow": () => ({ ok: true }),
    "companion.savePosition": () => ({ ok: true }),
    "companion.setShortcut": () => ({
      enabled: false,
      overlayVisible: false,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.summonChat": () => ({ ok: true }),
    "companion.openChat": () => ({ ok: true }),
    "companion.openFlow": () => ({ ok: true }),
    "companion.closeFlow": () => ({ ok: true }),
    "companion.setWorldVisible": () => ({ ok: true }),
    "companion.setCommodoreOut": () => ({ ok: true }),
    "companion.reportViewedCommodore": () => ({ ok: true }),
    "companion.reportUnread": () => ({ ok: true }),
    "companion.reportFlowOpen": () => ({ ok: true }),
    "companion.setSnoozed": () => ({
      enabled: false,
      overlayVisible: false,
      snoozed: false,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.resetPosition": () => ({ ok: true }),
    "companion.setPreferences": () => ({
      enabled: false,
      overlayVisible: false,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.setMotion": () => ({
      enabled: false,
      overlayVisible: false,
      mainWindowVisible: true,
      homeConnectionId: null,
      chatOpen: false,
      chatConnectionId: null, chatPlanning: false, chatInFront: false,
    }),
    "companion.selectDisplay": () => ({ ok: true }),
    "companion.dragToDisplay": () => ({ ok: true }),
    "companion.displayDrawn": () => ({ ok: true }),
    "companion.reportAnchor": () => ({ ok: true }),
  };
}

describe("connection id rule shared across bridge and chrome", () => {
  it("forbids colons and dot segments consistently in bridge/index.ts and bridge/chrome.ts", () => {
    expect(isValidConnectionId("conn-1")).toBe(true);
    expect(isValidConnectionId("conn:1")).toBe(false);
    expect(isValidConnectionId(".")).toBe(false);
    expect(isValidConnectionId("..")).toBe(false);
    expect(validateSurfaceRef({ connectionId: "conn:1", surfaceId: "s-1" })).toBeNull();
    expect(validateSurfaceRef({ connectionId: "..", surfaceId: "s-1" })).toBeNull();
    expect(validateSurfaceRef({ connectionId: "conn-1", surfaceId: "s-1" })).toEqual({
      connectionId: "conn-1",
      surfaceId: "s-1",
    });
  });
});

describe("screen bridge 5-step validator and chrome catalog compatibility", () => {
  it("enforces 1:1 parity between declared actions and main handlers", () => {
    const ipc = createFakeIpcMain();
    const incomplete = { ...(makeStubHandlers() as unknown as Record<string, (args: unknown) => unknown>) };
    delete incomplete["shell.signalReady"];
    expect(() =>
      createScreenBridgeDispatcher({
        ipcMain: ipc.ipcMain,
        actions: DESKTOP_BRIDGE_ACTIONS_BY_NAME,
        handlers: incomplete,
        allowedTopics: new Set(Object.keys(DESKTOP_BRIDGE_EVENTS)),
        getBootstrap: makeStubBootstrap,
      }),
    ).toThrow(/screen_bridge_missing_handler:shell\.signalReady/u);

    expect(() =>
      createScreenBridgeDispatcher({
        ipcMain: ipc.ipcMain,
        actions: DESKTOP_BRIDGE_ACTIONS_BY_NAME,
        handlers: {
          ...(makeStubHandlers() as unknown as Record<string, (args: unknown) => unknown>),
          "shell.unlisted": () => ({ ok: true }),
        },
        allowedTopics: new Set(Object.keys(DESKTOP_BRIDGE_EVENTS)),
        getBootstrap: makeStubBootstrap,
      }),
    ).toThrow(/screen_bridge_unlisted_handler:shell\.unlisted/u);
  });

  it("rejects unauthorized frames, wrong origins, unknown actions, invalid args (without logging values), and rate-limit bursts", async () => {
    const ipc = createFakeIpcMain();
    const logs: string[] = [];
    let clockMs = 10_000;
    const bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: makeStubBootstrap,
      handlers: makeStubHandlers(),
      now: () => clockMs,
      log: (msg) => logs.push(msg),
    });

    // SPA routes on registered mainFrame are authorized; non-document app paths (/s/, /chrome-frames/, /popup.html) are rejected.
    const appDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/objectives`);
    const relayPathDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/s/conn-1/api/v1/evil.html`);
    const chromeFramesDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/chrome-frames/conn-1/s1?tabId=t1&ticket=a`);
    const popupSlotDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/popup.html?slot=primary`);
    const detachedWrongPathDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const otherDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const wrongOriginDoc = createFakeWebContents("https://evil.example/index.html", "https://evil.example");
    const subframe: BridgeSenderFrame = { url: `${DESKTOP_APP_ORIGIN}/index.html`, origin: DESKTOP_APP_ORIGIN, send: vi.fn() };

    bridge.attach(appDoc.contents, { role: "main" });
    bridge.attach(relayPathDoc.contents, { role: "main" });
    bridge.attach(chromeFramesDoc.contents, { role: "main" });
    bridge.attach(popupSlotDoc.contents, { role: "main" });
    bridge.attach(detachedWrongPathDoc.contents, { role: "detached", surface: { connectionId: "conn-1", surfaceId: "s1" } });
    bridge.attach(wrongOriginDoc.contents, { role: "main" });

    // Valid SPA route succeeds
    expect(ipc.sendSyncBootstrap(appDoc.contents, appDoc.mainFrame)).toEqual(makeStubBootstrap());
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.signalReady", {})).resolves.toEqual({ ok: true });

    // 1. Unregistered contents, subframe, and non-app-document paths (/s/, /chrome-frames/, /popup.html, role mismatch) rejected
    expect(ipc.sendSyncBootstrap(otherDoc.contents, otherDoc.mainFrame)).toBeNull();
    expect(ipc.sendSyncBootstrap(relayPathDoc.contents, relayPathDoc.mainFrame)).toBeNull();
    expect(ipc.sendSyncBootstrap(chromeFramesDoc.contents, chromeFramesDoc.mainFrame)).toBeNull();
    expect(ipc.sendSyncBootstrap(popupSlotDoc.contents, popupSlotDoc.mainFrame)).toBeNull();
    expect(ipc.sendSyncBootstrap(detachedWrongPathDoc.contents, detachedWrongPathDoc.mainFrame)).toBeNull();
    await expect(ipc.invokeCall(otherDoc.contents, otherDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(relayPathDoc.contents, relayPathDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(chromeFramesDoc.contents, chromeFramesDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(popupSlotDoc.contents, popupSlotDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(detachedWrongPathDoc.contents, detachedWrongPathDoc.mainFrame, "shell.windowClose", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(ipc.invokeCall(appDoc.contents, subframe, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // 2. Non-app origin rejected
    await expect(ipc.invokeCall(wrongOriginDoc.contents, wrongOriginDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // 3. Unknown & unlisted actions rejected
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "connections.readCredentials", {})).rejects.toThrow("bridge_rejected:unknown_action");
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "chrome.unlistedAction", {})).rejects.toThrow("bridge_rejected:unknown_action");

    // 4. Invalid args rejected and raw argument values never logged; invalid calls still consume action budget
    const secretMarker = "SUPER_SECRET_ARG_VALUE_98765";
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.openExternal", { url: `file:///${secretMarker}` })).rejects.toThrow("bridge_rejected:invalid_args");
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.setLocale", { locale: secretMarker })).rejects.toThrow("bridge_rejected:invalid_args");
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.titleBarSetBand", { height: 999 })).rejects.toThrow("bridge_rejected:invalid_args");
    expect(logs.join("\n")).not.toContain(secretMarker);

    // 5. Rate-limit bucket enforces capacity across BOTH invalid and valid calls, and refills over time
    const cap = SHELL_BRIDGE_ACTIONS.openExternal.budget.capacity;
    // 1 token was already consumed by the invalid-arg call above, so only (cap - 1) remain before rate_limited.
    for (let i = 0; i < cap - 1; i += 1) {
      await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.openExternal", { url: "https://example.com" })).resolves.toEqual({ ok: true });
    }
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.openExternal", { url: "https://example.com" })).rejects.toThrow("bridge_rejected:rate_limited");
    // Flooding invalid args also hits rate_limited immediately once budget is spent.
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.openExternal", { url: "file:///flood" })).rejects.toThrow("bridge_rejected:rate_limited");
    clockMs += 1000;
    await expect(ipc.invokeCall(appDoc.contents, appDoc.mainFrame, "shell.openExternal", { url: "https://example.com" })).resolves.toEqual({ ok: true });

    // Push events only reach live mainFrame on an authorized app document path (never /s/ or wrong origin)
    bridge.emit("shell.windowStateChanged", { fullscreen: true, maximized: false, focused: true });
    expect(appDoc.sent).toEqual([
      { channel: BRIDGE_EVENT_CHANNEL, payload: { topic: "shell.windowStateChanged", payload: { fullscreen: true, maximized: false, focused: true } } },
    ]);
    expect(relayPathDoc.sent).toEqual([]);
    expect(chromeFramesDoc.sent).toEqual([]);
    expect(popupSlotDoc.sent).toEqual([]);
    expect(wrongOriginDoc.sent).toEqual([]);

    bridge.dispose();
  });

  it("enforces per-document total budget against unknown-action floods, passes main-derived caller context, and scopes emit by role/window/surface", async () => {
    const ipc = createFakeIpcMain();
    let clockMs = 10_000;
    const observedCallers: Array<{ readonly action: string; readonly caller: ScreenBridgeCaller }> = [];
    const combinedRegistry = createBridgeActionRegistry([SHELL_BRIDGE_ACTIONS, PAGES_BRIDGE_ACTIONS, CHROME_BRIDGE_ACTIONS]);
    const handlers: Record<string, (args: unknown, caller: ScreenBridgeCaller) => unknown> = {};
    for (const actionName of combinedRegistry.keys()) {
      handlers[actionName] = (_args, caller) => {
        observedCallers.push({ action: actionName, caller });
        return { ok: true, action: actionName };
      };
    }

    const topicPolicies = new Map([
      ["shell.storagePrefixRemoved", { audience: "main" as const }],
      ["shell.windowStateChanged", { audience: "both" as const, windowScoped: true }],
      [CHROME_BRIDGE_TOPICS.snapshot, { audience: "both" as const, surfaceScoped: true }],
    ]);

    const dispatcher = createScreenBridgeDispatcher({
      ipcMain: ipc.ipcMain,
      actions: combinedRegistry,
      handlers,
      allowedTopics: new Set([...Object.keys(DESKTOP_BRIDGE_EVENTS), CHROME_BRIDGE_TOPICS.snapshot]),
      topicPolicies,
      senderBudget: { capacity: 10, refillPerSecond: 1 },
      getBootstrap: makeStubBootstrap,
      now: () => clockMs,
    });

    const mainDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedA = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const detachedB = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    const surfaceA = { connectionId: "conn-1", surfaceId: "surface-a" };
    const surfaceB = { connectionId: "conn-1", surfaceId: "surface-b" };

    dispatcher.attach(mainDoc.contents, { role: "main", windowId: "win-main" });
    dispatcher.attach(detachedA.contents, { role: "detached", windowId: "win-det-a", surface: surfaceA });
    dispatcher.attach(detachedB.contents, { role: "detached", windowId: "win-det-b", surface: surfaceB });

    // Caller context comes exclusively from main's attach(), never from args.
    await expect(
      ipc.invokeCall(detachedA.contents, detachedA.mainFrame, "chrome.navigate", { surface: surfaceB, url: "https://example.test" }),
    ).resolves.toEqual({ ok: true, action: "chrome.navigate" });
    expect(observedCallers.at(-1)).toEqual({
      action: "chrome.navigate",
      caller: { sender: detachedA.contents, role: "detached", windowId: "win-det-a", surface: surfaceA },
    });

    // detachedAllowed: false rejected from detached window, allowed from main window
    await expect(
      ipc.invokeCall(detachedA.contents, detachedA.mainFrame, "pages.openWindow", surfaceA),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(
      ipc.invokeCall(detachedA.contents, detachedA.mainFrame, "shell.storageSet", { entries: [{ key: "a", value: "1" }] }),
    ).rejects.toThrow("bridge_rejected:unauthorized_frame");
    await expect(
      ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "pages.openWindow", surfaceA),
    ).resolves.toEqual({ ok: true, action: "pages.openWindow" });

    // Topic emit audience & surface/window isolation:
    // 1. Main-only topic NEVER reaches detached windows.
    dispatcher.emit("shell.storagePrefixRemoved", { prefix: "c:conn-1:" });
    expect(mainDoc.sent.map((m) => (m.payload as { topic: string }).topic)).toEqual(["shell.storagePrefixRemoved"]);
    expect(detachedA.sent).toEqual([]);
    expect(detachedB.sent).toEqual([]);

    // 2. Window-scoped topic with no target windowId reaches main only; with win-det-a reaches detachedA only.
    dispatcher.emit("shell.windowStateChanged", { fullscreen: false, maximized: false, focused: true });
    expect(mainDoc.sent).toHaveLength(2);
    expect(detachedA.sent).toHaveLength(0);
    expect(detachedB.sent).toHaveLength(0);

    dispatcher.emit(
      "shell.windowStateChanged",
      { fullscreen: false, maximized: true, focused: true },
      { windowId: "win-det-a" },
    );
    expect(mainDoc.sent).toHaveLength(2);
    expect(detachedA.sent).toHaveLength(1);
    expect(detachedB.sent).toHaveLength(0);

    // 3. Surface-scoped topic (`chrome.snapshot`) reaches main AND ONLY the matching detached surface.
    dispatcher.emit(CHROME_BRIDGE_TOPICS.snapshot, { surface: surfaceA, tabs: [] });
    expect(mainDoc.sent).toHaveLength(3);
    expect(detachedA.sent).toHaveLength(2);
    expect(detachedB.sent).toHaveLength(0);

    dispatcher.emit(CHROME_BRIDGE_TOPICS.snapshot, { surface: surfaceB, tabs: [] });
    expect(mainDoc.sent).toHaveLength(4);
    expect(detachedA.sent).toHaveLength(2);
    expect(detachedB.sent).toHaveLength(1);

    // Per-document total budget blocks unknown-action floods from detachedB.
    for (let i = 0; i < 10; i += 1) {
      await expect(ipc.invokeCall(detachedB.contents, detachedB.mainFrame, `unknown.${i}`, {})).rejects.toThrow("bridge_rejected:unknown_action");
    }
    await expect(ipc.invokeCall(detachedB.contents, detachedB.mainFrame, "unknown.11", {})).rejects.toThrow("bridge_rejected:rate_limited");

    // Helper binds chrome handlers onto a single shared dispatcher using main-derived caller.
    const seenChromeCallers: unknown[] = [];
    const bound = bindChromeBridgeHandlersToDispatcher({
      "chrome.navigate": (_args, chromeCaller) => {
        seenChromeCallers.push(chromeCaller);
        return { ok: true };
      },
    });
    expect(bound["chrome.navigate"]?.({}, { sender: mainDoc.contents, role: "main", windowId: "win-main", surface: null })).toEqual({ ok: true });
    expect(bound["chrome.navigate"]?.({}, { sender: detachedA.contents, role: "detached", windowId: "win-det-a", surface: surfaceA })).toEqual({ ok: true });
    expect(() =>
      bound["chrome.navigate"]?.({}, { sender: detachedA.contents, role: "detached", windowId: "win-det-a", surface: null }),
    ).toThrow("bridge_rejected:unauthorized_frame");
    expect(seenChromeCallers).toEqual([
      { kind: "screen", windowId: "win-main" },
      { kind: "detached-window", windowId: "win-det-a", surface: surfaceA },
    ]);

    dispatcher.dispose();
  });
});

describe("sandboxed preload API surface", () => {
  it("exposes only frozen bootstrap, fixed domain methods, and fixed event subscribers with zero raw IPC leaks", async () => {
    const registeredListeners: Array<(_event: unknown, envelope: unknown) => void> = [];
    const invokeSpy = vi.fn(async (_channel: string, action: string, args: unknown) => ({ action, args }));
    const ipc: PreloadIpcClient = {
      sendSync: vi.fn(() => makeStubBootstrap()),
      invoke: invokeSpy,
      on(channel, listener) {
        if (channel === BRIDGE_EVENT_CHANNEL) registeredListeners.push(listener);
      },
    };

    const api = createScreenPreloadApi(ipc);

    // Top-level and nested objects are frozen and leak no ipcRenderer / generic invoke / send / on
    expect(Object.isFrozen(api)).toBe(true);
    expect(Object.isFrozen(api.bootstrap)).toBe(true);
    expect(Object.isFrozen(api.bootstrap.storage.entries)).toBe(true);
    expect(Object.keys(api).sort()).toEqual(["bootstrap", "chrome", "companion", "connections", "on", "pages", "popups", "shell", "streamSender", "updates"]);
    expect("ipcRenderer" in api).toBe(false);
    expect("invoke" in api).toBe(false);
    expect("send" in api).toBe(false);
    expect("invoke" in api.shell).toBe(false);
    expect("invoke" in api.connections).toBe(false);
    expect("invoke" in api.pages).toBe(false);
    expect("invoke" in api.popups).toBe(false);
    expect("invoke" in api.chrome).toBe(false);
    expect("invoke" in api.updates).toBe(false);
    expect("invoke" in api.companion).toBe(false);

    // Fixed methods match declared domain catalogs 1:1 (main excludes overlay-only setPointerPassthrough)
    expect(Object.keys(api.shell).sort()).toEqual(Object.keys(SHELL_BRIDGE_ACTIONS).sort());
    expect(Object.keys(api.connections).sort()).toEqual(
      Object.entries(CONNECTIONS_BRIDGE_ACTIONS)
        .filter(([, spec]) => !spec.allowedRoles || spec.allowedRoles.includes("main"))
        .map(([name]) => name).sort(),
    );
    expect(Object.keys(api.pages).sort()).toEqual(Object.keys(PAGES_BRIDGE_ACTIONS).sort());
    expect(Object.keys(api.popups).sort()).toEqual(Object.keys(POPUPS_BRIDGE_ACTIONS).sort());
    expect(Object.keys(api.chrome).sort()).toEqual(Object.keys(CHROME_BRIDGE_ACTIONS).sort());
    expect(Object.keys(api.updates).sort()).toEqual(Object.keys(UPDATES_BRIDGE_ACTIONS).sort());
    expect(Object.keys(api.companion).sort()).toEqual([
      "chatReady",
      "chatSeat",
      "closeFlow",
      "enter",
      "getState",
      "openChat",
      "openDesk",
      "openFlow",
      "openMainWindow",
      "pickImages",
      "reportFlowOpen",
      "reportUnread",
      "reportViewedCommodore",
      "setCommodoreOut",
      "setDeck",
      "setDesk",
      "setEnabled",
      "setPreferences",
      "setQuickSize",
      "setShortcut",
      "setSnoozed",
      "setWorldVisible",
      "summonChat",
      "talk",
    ]);
    await api.shell.setLocale({ locale: "ko" });
    expect(invokeSpy).toHaveBeenLastCalledWith(BRIDGE_CALL_CHANNEL, "shell.setLocale", { locale: "ko" });

    // Event subscribers route only their fixed topic and isolate listener errors
    const received: unknown[] = [];
    const unsub1 = api.on.shellWindowStateChanged(() => {
      throw new Error("bad_listener");
    });
    const unsub2 = api.on.shellWindowStateChanged((payload) => received.push(payload));

    const emitToPreload = (envelope: unknown) => {
      for (const listener of registeredListeners) listener({}, envelope);
    };
    emitToPreload({ topic: "shell.windowStateChanged", payload: { fullscreen: false, maximized: true, focused: true } });
    emitToPreload({ topic: "unknown.topic", payload: { nope: true } });
    expect(received).toEqual([{ fullscreen: false, maximized: true, focused: true }]);

    unsub1();
    unsub2();
    emitToPreload({ topic: "shell.windowStateChanged", payload: { fullscreen: false, maximized: false, focused: false } });
    expect(received).toHaveLength(1);
  });
});

describe("device storage persistence and UTF-8 quota", () => {
  it("matches Buffer.byteLength, persists atomically, enforces quota without partial mutation, and removes prefixes", () => {
    for (const sample of ["ascii", "한글 테스트", "emoji 🚀✨", "mix-a-한-🎉"]) {
      expect(utf8ByteLength(sample)).toBe(Buffer.byteLength(sample, "utf8"));
    }

    const dir = makeTempDir();
    const storagePath = path.join(dir, "desktop-device-storage.json");
    const storage = createDeviceStorage(storagePath, { maxBytes: 48, flushDelayMs: 5 });

    expect(storage.applyEntries([{ key: "c:conn-1:a", value: "한글" }])).toEqual({ ok: true });
    // Exceeding quota must reject and leave existing entries untouched
    expect(storage.applyEntries([{ key: "k", value: "x".repeat(60) }])).toEqual({ ok: false, reason: "quota_exceeded" });
    expect(storage.get("c:conn-1:a")).toBe("한글");
    expect(storage.get("k")).toBeNull();

    storage.flush();
    expect(fs.existsSync(storagePath)).toBe(true);
    expect(fs.existsSync(`${storagePath}.tmp`)).toBe(false);

    // Reload from disk preserves saved entries
    const reloaded = createDeviceStorage(storagePath, { maxBytes: 48 });
    expect(reloaded.get("c:conn-1:a")).toBe("한글");

    // Prefix removal clears matching connection keys and frees byte budget
    expect(reloaded.removePrefix("c:conn-1:")).toBe(1);
    expect(reloaded.get("c:conn-1:a")).toBeNull();
    expect(reloaded.applyEntries([{ key: "k", value: "x".repeat(40) }])).toEqual({ ok: true });
    reloaded.flush();
  });
});

describe("--own-screen boot sequence and home-server seam", () => {
  it("keeps home server origin out of bootstrap, loads fleet-desktop://app/index.html, waits for signalReady, and dismisses entry veil", async () => {
    const dir = makeTempDir();
    const desktopState = createDesktopState(path.join(dir, "desktop-state.json"));
    const deviceStorage = createDeviceStorage(path.join(dir, "device-storage.json"));
    const openedUrls: string[] = [];
    const order: string[] = [];

    const fakeWin: OwnScreenWindowLike = {
      base: {
        isDestroyed: () => false,
        isFullScreen: () => false,
        isMaximized: () => false,
        isFocused: () => true,
        minimize: vi.fn(),
        maximize: vi.fn(),
        unmaximize: vi.fn(),
        close: vi.fn(),
        setBackgroundColor: vi.fn(),
        on: vi.fn(),
        removeListener: vi.fn(),
      },
      consoleView: { setBackgroundColor: vi.fn() },
      consoleContents: { isDestroyed: () => false, getZoomFactor: () => 1 },
    };

    const publishedShellHomes: string[] = [];
    const publishShellHome = vi.fn(async (origin: string) => {
      publishedShellHomes.push(origin);
      order.push(`publishShellHome:${origin}`);
    });
    const chromeBundle = createChromeBridgeHandlers({
      resolver: { find: () => null },
      pageEvents: { emitAttachment: () => {} },
      lang: () => "en",
    });
    const openLocalPath = vi.fn(async () => "");
    const controller = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "en",
      openLocalPath,
      deviceStorage,
      desktopState,
      openExternal: async (url) => {
        openedUrls.push(url);
      },
      getWindow: () => fakeWin,
      chrome: chromeBundle,
      publishShellHome,
    });

    const entryContents = {
      executeJavaScript: vi.fn(async () => true),
      navigationHistory: { clear: vi.fn() },
    };
    const screenContents = {
      executeJavaScript: vi.fn(async () => true),
      navigationHistory: { clear: vi.fn() },
    };

    const mainCaller = { sender: null, role: "main" as const, windowId: "win-main", surface: null };
    const loadedUrls: string[] = [];
    const launch = createLaunchController({
      createWindow: async () => ({
        loadURL: async (url: string) => {
          loadedUrls.push(url);
          order.push(`load:${url}`);
          // Simulate screen document calling shell.signalReady() shortly after load
          queueMicrotask(() => {
            order.push("signalReady");
            void controller.handlers["shell.signalReady"]({}, mainCaller);
          });
        },
        show: () => order.push("show"),
        webContents: screenContents,
      }),
      entryContents: () => entryContents,
      screenUrl: DESKTOP_SCREEN_ENTRY_URL,
      waitForScreenReady: async () => {
        const ok = await controller.waitForSignalReady(1000);
        order.push(`waitReady:${ok}`);
      },
      handoffOrigin: (origin) => {
        order.push("handoffOrigin");
        controller.registerHomeServerConnection({ origin });
      },
      dismissEntry: () => order.push("dismissEntry"),
      pushEntry: async () => undefined,
      settleHandoff: async () => undefined,
      startOrAdopt: async () => "http://127.0.0.1:4173/console/",
    });

    await launch.start();

    expect(loadedUrls).toEqual([DESKTOP_SCREEN_ENTRY_URL]);
    expect(controller.homeServerConnection()).toEqual({ origin: "http://127.0.0.1:4173" });
    expect(publishShellHome).toHaveBeenCalledTimes(1);
    expect(publishedShellHomes).toEqual(["http://127.0.0.1:4173"]);
    expect(order.indexOf("publishShellHome:http://127.0.0.1:4173")).toBeGreaterThan(order.indexOf("handoffOrigin"));
    // Home origin MUST NOT leak into renderer bootstrap data
    expect(JSON.stringify(controller.getBootstrapData())).not.toContain("127.0.0.1");
    expect(JSON.stringify(controller.getBootstrapData())).not.toContain("4173");
    expect(order.indexOf("signalReady")).toBeGreaterThan(-1);
    expect(order.indexOf("waitReady:true")).toBeGreaterThan(order.indexOf("signalReady"));
    expect(order.indexOf("dismissEntry")).toBeGreaterThan(order.indexOf("waitReady:true"));

    // Locale persists and openExternal forwards https
    await controller.handlers["shell.setLocale"]({ locale: "ko" }, mainCaller);
    expect(desktopState.locale.load()).toBe("ko");
    await controller.handlers["shell.openExternal"]({ url: "https://example.com" }, mainCaller);
    expect(openedUrls).toEqual(["https://example.com"]);

    const folder = fs.realpathSync.native(makeTempDir());
    const open = (name: string) => controller.handlers["shell.openLocalPath"]({ path: path.join(folder, name) }, mainCaller);
    fs.mkdirSync(path.join(folder, "Demo.app"));
    fs.mkdirSync(path.join(folder, "folder.pdf"));
    for (const name of ["script.js", "setup.exe", "shortcut.lnk", "Demo.app/inside.pdf", "doc.pdf"]) fs.writeFileSync(path.join(folder, name), "test");
    for (const name of ["script.js", "setup.exe", "shortcut.lnk", "Demo.app/inside.pdf", "folder.pdf"]) {
      expect(await open(name)).toMatchObject({ ok: false });
    }
    expect(openLocalPath).not.toHaveBeenCalled();
    expect(await open("doc.pdf")).toEqual({ ok: true });
    expect(openLocalPath).toHaveBeenCalledWith(path.join(folder, "doc.pdf"));

    // setAppearance enforces sRGB #rrggbb / #rrggbbaa hex colors and keeps last valid value + logs on invalid input
    const appearanceLogs: string[] = [];
    const appliedAppearances: Array<{ background: string; foreground: string }> = [];
    const appearanceController = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "en",
      deviceStorage,
      desktopState,
      openExternal: async () => undefined,
      getWindow: () => fakeWin,
      chrome: chromeBundle,
      onAppearanceChanged: (a) => appliedAppearances.push({ background: a.background, foreground: a.foreground }),
      log: (msg) => appearanceLogs.push(msg),
    });
    expect(SHELL_BRIDGE_ACTIONS.setAppearance.validate({ scheme: "dark", background: "#121212", foreground: "#e5e7eb" })).not.toBeNull();
    expect(SHELL_BRIDGE_ACTIONS.setAppearance.validate({ scheme: "dark", background: "#121212cc", foreground: "#e5e7ebff" })).not.toBeNull();
    expect(SHELL_BRIDGE_ACTIONS.setAppearance.validate({ scheme: "dark", background: "#fff", foreground: "#e5e7eb" })).toBeNull();
    expect(SHELL_BRIDGE_ACTIONS.setAppearance.validate({ scheme: "dark", background: "rgb(1, 2, 3)", foreground: "#e5e7eb" })).toBeNull();
    expect(SHELL_BRIDGE_ACTIONS.setAppearance.validate({ scheme: "dark", background: "oklch(0.2 0 0)", foreground: "#e5e7eb" })).toBeNull();

    await appearanceController.handlers["shell.setAppearance"]({ scheme: "dark", background: "#1a1b1c", foreground: "#f0f1f2" }, mainCaller);
    await appearanceController.handlers["shell.setAppearance"]({ scheme: "dark", background: "rgb(0,0,0)", foreground: "#f0f1f2" }, mainCaller);
    expect(appliedAppearances).toEqual([{ background: "#1a1b1c", foreground: "#f0f1f2" }]);
    expect(appearanceLogs.some((line) => line.includes("setAppearance"))).toBe(true);
    appearanceController.dispose();

    controller.dispose();
  });

  it("enforces strict 1:1 parity between preload/api.ts (main & detached) and registered OwnScreenController + ScreenBridge main handlers with zero optional domains", async () => {
    const dir = makeTempDir();
    const deviceStorage = createDeviceStorage(path.join(dir, "device-storage.json"));
    const desktopState = createDesktopState(path.join(dir, "desktop-state.json"));
    const popupPools = createPopupLayerPoolRegistry<never>();
    const pageSlots = createPageSlotController<never>({
      popupPools,
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: () => {},
        emitAttachment: () => {},
      },
    });
    const chromeController = createOwnScreenChromeController({
      platform: "darwin",
      lang: () => "en",
      pageSlots,
      getConnectionInfo: () => null,
      fetchManagedConsole: async () => new Response(null, { status: 404 }),
      createRemoteFetch: () => (async () => new Response(null, { status: 404 })) as typeof fetch,
      getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
      emitAttachment: () => {},
      openExternal: () => {},
    });

    // 1. Omitting ANY single chrome action from chrome.byActionName fails loudly at startup.
    const incompleteChrome = { ...chromeController.byActionName } as Record<string, unknown>;
    delete incompleteChrome["chrome.navigate"];
    expect(() =>
      createOwnScreenController({
        platform: "darwin",
        appVersion: "0.49.2",
        initialLocale: "en",
        deviceStorage,
        desktopState,
        openExternal: async () => undefined,
        getWindow: () => null,
        pages: pageSlots,
        chrome: { byActionName: incompleteChrome as typeof chromeController.byActionName },
      }),
    ).toThrow(/screen_bridge_missing_handler:chrome\.navigate/u);

    // 2. Full wiring succeeds and registers EVERY action exposed by preload/api.ts (both main and detached).
    const controller = createOwnScreenController({
      platform: "darwin",
      appVersion: "0.49.2",
      initialLocale: "en",
      deviceStorage,
      desktopState,
      openExternal: async () => undefined,
      getWindow: () => null,
      pages: pageSlots,
      chrome: chromeController,
    });
    const ipc = createFakeIpcMain();
    const bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: (role, caller) =>
        role === "detached" ? controller.getDetachedBootstrapData(caller) : controller.getBootstrapData(),
      handlers: controller.handlers,
    });

    const mainDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedDoc = createFakeWebContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    bridge.attach(mainDoc.contents, { role: "main", windowId: "win-main" });
    bridge.attach(detachedDoc.contents, {
      role: "detached",
      windowId: "detached-1",
      surface: { connectionId: "home", surfaceId: "global" },
    });

    const collectPreloadActionNames = async (
      doc: ReturnType<typeof createFakeWebContents>,
    ): Promise<string[]> => {
      const seenActions: string[] = [];
      const preloadIpc: PreloadIpcClient = {
        sendSync: (channel) => {
          expect(channel).toBe(BRIDGE_BOOTSTRAP_CHANNEL);
          return ipc.sendSyncBootstrap(doc.contents, doc.mainFrame);
        },
        invoke: async (channel, action) => {
          expect(channel).toBe(BRIDGE_CALL_CHANNEL);
          seenActions.push(action);
          return { ok: true };
        },
        on: () => undefined,
      };
      const api = createScreenPreloadApi(preloadIpc) as unknown as Record<string, unknown>;
      for (const [domain, value] of Object.entries(api)) {
        if (domain === "bootstrap" || domain === "on" || typeof value !== "object" || value === null) continue;
        for (const fn of Object.values(value as Record<string, unknown>)) {
          if (typeof fn === "function") {
            await (fn as (args?: unknown) => Promise<unknown>)({});
          }
        }
      }
      return seenActions.sort();
    };

    const mainPreloadActions = await collectPreloadActionNames(mainDoc);
    const detachedPreloadActions = await collectPreloadActionNames(detachedDoc);

    // Every main preload action (including ALL 34 chrome.* actions, excluding non-main-only companion actions) exists in DESKTOP_BRIDGE_ACTIONS_BY_NAME AND controller.handlers.
    const expectedMainActions = [...DESKTOP_BRIDGE_ACTIONS_BY_NAME.values()]
      .filter((spec) => !("allowedRoles" in spec) || !spec.allowedRoles || spec.allowedRoles.includes("main"))
      .map((spec) => spec.name)
      .sort();
    expect(mainPreloadActions).toEqual(expectedMainActions);
    for (const actionName of mainPreloadActions) {
      expect(typeof (controller.handlers as unknown as Record<string, unknown>)[actionName]).toBe("function");
    }
    expect(mainPreloadActions.filter((name) => name.startsWith("chrome.")).length).toBe(
      Object.keys(CHROME_BRIDGE_ACTIONS).length,
    );

    // Every detached preload action exists in DESKTOP_BRIDGE_ACTIONS_BY_NAME with detachedAllowed === true AND controller.handlers.
    expect(detachedPreloadActions.length).toBeGreaterThan(0);
    for (const actionName of detachedPreloadActions) {
      const spec = DESKTOP_BRIDGE_ACTIONS_BY_NAME.get(actionName as keyof DesktopBridgeHandlers);
      expect(spec, `detached preload action ${actionName} missing from main registry`).toBeDefined();
      expect(spec?.detachedAllowed, `detached preload action ${actionName} not detachedAllowed`).toBe(true);
      expect(typeof (controller.handlers as unknown as Record<string, unknown>)[actionName]).toBe("function");
    }

    bridge.dispose();
    controller.dispose();
    chromeController.dispose();
    pageSlots.dispose();
  });

  it("quiesces calls from attached windows during beginShutdown without removing the IPC handler prematurely", async () => {
    const ipc = createFakeIpcMain();
    const signalReady = vi.fn(() => ({ ok: true as const }));
    const handlers = { ...makeStubHandlers(), "shell.signalReady": signalReady };
    const bridge = createScreenBridge({
      ipcMain: ipc.ipcMain,
      getBootstrap: () => ({ schemaVersion: 1, platform: "win32" } as never),
      handlers,
    });
    const mainDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    const foreignDoc = createFakeWebContents(DESKTOP_SCREEN_ENTRY_URL);
    bridge.attach(mainDoc.contents, { role: "main", windowId: "main" });

    bridge.beginShutdown?.();
    // Known attached window's teardown invoke resolves quietly instead of throwing No handler registered.
    await expect(ipc.invokeCall(mainDoc.contents, mainDoc.mainFrame, "shell.signalReady", {})).resolves.toEqual({ ok: false, shuttingDown: true });
    expect(signalReady).not.toHaveBeenCalled();
    // Unregistered foreign sender is still rejected.
    await expect(ipc.invokeCall(foreignDoc.contents, foreignDoc.mainFrame, "shell.signalReady", {})).rejects.toThrow("bridge_rejected:unauthorized_frame");

    bridge.dispose();
  });
});
