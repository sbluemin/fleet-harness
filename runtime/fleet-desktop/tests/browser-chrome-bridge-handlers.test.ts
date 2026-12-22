import { describe, expect, it, vi } from "vitest";
import type { DesktopBrowserChrome } from "@fleet-console/protocol/desktop/browser-chrome";
import type { RemoteBrowserUploadFile } from "@fleet-console/protocol/desktop/browser-remote";

import {
  BRIDGE_CALL_CHANNEL,
  SHELL_BRIDGE_ACTIONS,
  createBridgeActionRegistry,
} from "../bridge/index.js";
import {
  CHROME_BRIDGE_ACTIONS,
  CHROME_BRIDGE_ACTION_LIST,
  CHROME_BRIDGE_ACTIONS_BY_NAME,
  CHROME_BRIDGE_TOPICS,
  DETACHED_WINDOW_CHROME_ACTIONS,
  type ChromeControl,
  type ChromeCssRect,
  type ChromeInfoNotice,
  type ChromeSuggestSettings,
  type ChromeSurfaceMode,
  type ChromeSurfaceRef,
} from "../bridge/chrome.js";
import { DESKTOP_APP_ORIGIN } from "../src/app-scheme.js";
import {
  createScreenBridgeDispatcher,
  type BridgeIpcMainEvent,
  type BridgeIpcMainInvokeEvent,
  type BridgeIpcMainLike,
  type BridgeSenderFrame,
  type BridgeWebContents,
} from "../src/screen-bridge.js";
import { createBrowserSpaceView } from "../src/browser-spaces.js";
import {
  createOwnScreenChromeController,
  createOwnScreenManagedConsoleFetcher,
  createOwnScreenManagedOriginRouter,
  type OwnScreenManagedConsoleRecord,
} from "../src/own-screen-chrome-controller.js";
import { createPageSlotController } from "../src/page-slot-controller.js";
import { createPopupLayerPoolRegistry } from "../src/popup-layer-pool.js";
import {
  createChromeAttachmentBroker,
  createChromeBridgeHandlers,
  createSingleConsoleSurfaceResolver,
  notifyDetachedWindowClosed,
  type ChromeAttachmentEventPayload,
  type ChromeBridgeCaller,
  type ChromeBridgePageEvents,
  type ChromeConsoleRequestInit,
  type ChromeHostRequestPayload,
  type ChromePresentationChangedPayload,
  type ChromeSurfaceKind,
  type ChromeSurfaceUiPatch,
  type ResolvedChromeSurface,
} from "../src/browser-chrome-bridge/index.js";

function makeChrome(overrides: Partial<DesktopBrowserChrome> = {}): DesktopBrowserChrome {
  return {
    browserId: "global",
    available: true,
    reason: null,
    driving: false,
    profile: null,
    defaultProfile: null,
    viewport: { preset: "responsive", width: 1280, height: 800, setBy: null },
    activeTabId: "tab-1",
    tabs: [
      { id: "tab-1", spaceId: "default", title: "Docs", url: "https://docs.example.org/start", favicon: null, loading: false, canGoBack: true, canGoForward: false },
      { id: "tab-2", spaceId: "commodore:alpha", title: "Alpha", url: "https://alpha.example.org", favicon: null, loading: false, canGoBack: false, canGoForward: false },
    ],
    spaces: [
      { id: "default", kind: "default", label: "Default", viewportPreset: "responsive", driving: false, agentTabIds: [], control: "agent" },
      { id: "commodore:alpha", kind: "commodore", label: "Alpha", viewportPreset: "responsive", driving: false, agentTabIds: [], control: "agent" },
    ],
    ...overrides,
  };
}

interface RecordedConsoleCall {
  readonly path: string;
  readonly method: string;
  readonly body: unknown;
}

interface FakeSurfaceHarness {
  readonly surface: ResolvedChromeSurface;
  readonly consoleCalls: RecordedConsoleCall[];
  readonly uiPatches: ChromeSurfaceUiPatch[];
  readonly notices: Array<{ readonly text: string | null; readonly kind?: "info" | "error"; readonly action?: ChromeInfoNotice["action"] }>;
  readonly externalUrls: string[];
  readonly viewOnlyTabs: Array<string | null>;
  readonly viewerQualities: string[];
  readonly localPasswordCalls: Array<{ readonly action: string; readonly username?: string; readonly origin?: string }>;
  readonly revealCalls: Array<{ readonly promptId: string; readonly rect: ChromeCssRect | null }>;
  detachCount: number;
  reattachCount: number;
  setControl(next: ChromeControl | null): void;
  setMode(next: ChromeSurfaceMode): void;
  setFetchHandler(handler: (path: string, init?: ChromeConsoleRequestInit) => Promise<Response> | Response): void;
  setPickRemoteFiles(handler: ResolvedChromeSurface["pickRemoteFiles"]): void;
}

function createFakeSurface(options: {
  readonly ref?: ChromeSurfaceRef;
  readonly windowId?: string;
  readonly kind?: ChromeSurfaceKind;
  readonly mode?: ChromeSurfaceMode;
  readonly chrome?: DesktopBrowserChrome | null;
  readonly control?: ChromeControl | null;
  readonly activeTabUrl?: string | null;
  readonly suggestSettings?: ChromeSuggestSettings | null;
} = {}): FakeSurfaceHarness {
  const ref: ChromeSurfaceRef = options.ref ?? { connectionId: "home", surfaceId: "main-surface" };
  const spaces = createBrowserSpaceView();
  const chrome = options.chrome === undefined ? makeChrome() : options.chrome;
  if (chrome) spaces.observe(chrome);

  let mode: ChromeSurfaceMode = options.mode ?? "pane";
  let control: ChromeControl | null = options.control ?? null;
  let suggestSettings: ChromeSuggestSettings | null = options.suggestSettings ?? null;
  const consoleCalls: RecordedConsoleCall[] = [];
  const uiPatches: ChromeSurfaceUiPatch[] = [];
  const notices: FakeSurfaceHarness["notices"] = [];
  const externalUrls: string[] = [];
  const viewOnlyTabs: Array<string | null> = [];
  const viewerQualities: string[] = [];
  const localPasswordCalls: FakeSurfaceHarness["localPasswordCalls"] = [];
  const revealCalls: FakeSurfaceHarness["revealCalls"] = [];

  let fetchHandler: (path: string, init?: ChromeConsoleRequestInit) => Promise<Response> | Response = () =>
    new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  let pickRemoteFilesHandler: ResolvedChromeSurface["pickRemoteFiles"];

  const harness: FakeSurfaceHarness = {
    surface: {
      ref,
      windowId: options.windowId ?? "win-main",
      kind: options.kind ?? "managed",
      get mode() { return mode; },
      browserId: chrome?.browserId ?? "global",
      chrome,
      get spaceId() { return spaces.current(); },
      get control() { return control; },
      activeTabUrl: options.activeTabUrl ?? chrome?.tabs.find((t) => t.id === chrome.activeTabId)?.url ?? null,
      chooseSpace(spaceId) {
        return spaces.choose(spaceId, chrome);
      },
      selectViewOnlyTab(tabId) {
        viewOnlyTabs.push(tabId);
      },
      patchUi(change) {
        uiPatches.push(change);
        if (change.suggest !== undefined) suggestSettings = change.suggest;
      },
      notify(text, kind, action) {
        notices.push({ text, kind, action });
      },
      getSuggestSettings() {
        return suggestSettings;
      },
      setViewerQuality(quality) {
        viewerQualities.push(quality);
      },
      detachToWindow() {
        harness.detachCount += 1;
        mode = "window";
      },
      reattachToPane() {
        harness.reattachCount += 1;
        mode = "pane";
      },
      async runLocalPasswordAction(action, username, origin) {
        localPasswordCalls.push({ action, username, origin });
      },
      setPasswordReveal(promptId, rect) {
        revealCalls.push({ promptId, rect });
      },
      async fetchConsole(path, init) {
        consoleCalls.push({ path, method: init?.method ?? (init?.body === undefined ? "GET" : "POST"), body: init?.body });
        return await fetchHandler(path, init);
      },
      get pickRemoteFiles() {
        return pickRemoteFilesHandler;
      },
      openExternal(url) {
        externalUrls.push(url);
      },
    },
    consoleCalls,
    uiPatches,
    notices,
    externalUrls,
    viewOnlyTabs,
    viewerQualities,
    localPasswordCalls,
    revealCalls,
    detachCount: 0,
    reattachCount: 0,
    setControl(next) { control = next; },
    setMode(next) { mode = next; },
    setFetchHandler(handler) { fetchHandler = handler; },
    setPickRemoteFiles(handler) { pickRemoteFilesHandler = handler; },
  };

  return harness;
}

function createFakePageEvents() {
  const presentations: ChromePresentationChangedPayload[] = [];
  const hostRequests: ChromeHostRequestPayload[] = [];
  const attachments: ChromeAttachmentEventPayload[] = [];
  const events: ChromeBridgePageEvents = {
    emitPresentationChanged: (p) => presentations.push(p),
    emitHostRequest: (r) => hostRequests.push(r),
    emitAttachment: (a) => attachments.push(a),
  };
  return { events, presentations, hostRequests, attachments };
}

describe("browser chrome bridge handler table & surface authorization", () => {
  it("matches CHROME_BRIDGE_ACTIONS 1:1 by key and wire action name", () => {
    const fake = createFakeSurface();
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });

    expect(Object.keys(bundle.handlers).sort()).toEqual(Object.keys(CHROME_BRIDGE_ACTIONS).sort());
    expect(Object.keys(bundle.byActionName).sort()).toEqual([...CHROME_BRIDGE_ACTIONS_BY_NAME.keys()].sort());
    expect(Object.keys(bundle.byActionName)).toHaveLength(CHROME_BRIDGE_ACTION_LIST.length);

    const bound = bundle.bindCaller({ kind: "screen", windowId: "win-main" });
    expect(Object.keys(bound).sort()).toEqual(Object.keys(CHROME_BRIDGE_ACTIONS).sort());
  });

  it("enforces caller window ownership, detached-window narrowing, and argument validation", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({ ref, windowId: "win-main", mode: "pane" });
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });

    const screenCaller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };
    const otherScreenCaller: ChromeBridgeCaller = { kind: "screen", windowId: "win-other" };
    const detachedOwn: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-main", surface: ref };
    const detachedOtherSurface: ChromeBridgeCaller = {
      kind: "detached-window",
      windowId: "win-main",
      surface: { connectionId: "home", surfaceId: "s-2" },
    };

    // Unknown action & invalid args reject with unified bridge_rejected prefix.
    await expect(bundle.dispatch("chrome.doesNotExist", { surface: ref }, screenCaller)).rejects.toThrow("bridge_rejected:unknown_action");
    await expect(bundle.dispatch("chrome.navigate", { surface: ref, url: 123 }, screenCaller)).rejects.toThrow("bridge_rejected:invalid_args");

    // Unknown surface rejects.
    await expect(
      bundle.dispatch("chrome.newTab", { surface: { connectionId: "other-conn", surfaceId: "s-1" } }, screenCaller),
    ).rejects.toThrow("bridge_rejected:invalid_args");

    // Wrong screen window cannot touch another window's surface.
    await expect(bundle.dispatch("chrome.newTab", { surface: ref }, otherScreenCaller)).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // Detached window cannot call disallowed action (`chrome.detach`).
    expect(DETACHED_WINDOW_CHROME_ACTIONS.has("chrome.detach")).toBe(false);
    await expect(bundle.dispatch("chrome.detach", { surface: ref }, detachedOwn)).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // Detached window cannot act on a surface in pane mode or a different surface ref.
    await expect(bundle.dispatch("chrome.newTab", { surface: ref }, detachedOwn)).rejects.toThrow("bridge_rejected:unauthorized_frame");
    fake.setMode("window");
    await expect(bundle.dispatch("chrome.newTab", { surface: ref }, detachedOtherSurface)).rejects.toThrow("bridge_rejected:unauthorized_frame");

    // Once surface is in detached window mode, its bound detached caller succeeds.
    await bundle.dispatch("chrome.newTab", { surface: ref }, detachedOwn);
    expect(fake.consoleCalls).toHaveLength(1);
    expect(fake.consoleCalls[0]!.path).toBe("/api/v1/browser/objectives/global/tabs");
  });

  it("routes managed actions with agent lock, local password isolation, and http(s)-only openExternal", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({
      ref,
      kind: "managed",
      activeTabUrl: "https://docs.example.org/guide",
      control: { holder: "agent", spaceId: "default", reason: null, pointer: null },
    });
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    // Agent lock blocks navigate and `return`, permits `newTab`, `take`, and `stop`.
    await bundle.dispatch("chrome.navigate", { surface: ref, url: "https://evil.example" }, caller);
    await bundle.dispatch("chrome.setControl", { surface: ref, control: "return" }, caller);
    expect(fake.consoleCalls).toHaveLength(0);

    await bundle.dispatch("chrome.newTab", { surface: ref }, caller);
    expect(fake.consoleCalls).toHaveLength(1);
    expect(fake.consoleCalls[0]).toEqual({
      path: "/api/v1/browser/objectives/global/tabs",
      method: "POST",
      body: { action: "create", spaceId: "default" },
    });

    await bundle.dispatch("chrome.setControl", { surface: ref, control: "take" }, caller);
    expect(fake.consoleCalls).toHaveLength(2);
    expect(fake.consoleCalls[1]).toEqual({
      path: "/api/v1/browser/objectives/global/control",
      method: "POST",
      body: { spaceId: "default", action: "take" },
    });

    // User control forwards explicit C2 return outcomes (`completed` / `incomplete`) and rejects invalid outcomes.
    fake.setControl({ holder: "user", spaceId: "default", reason: "Sign in", pointer: null });
    await bundle.dispatch("chrome.setControl", { surface: ref, control: "return", outcome: "completed" }, caller);
    await bundle.dispatch("chrome.setControl", { surface: ref, control: "return", outcome: "incomplete" }, caller);
    expect(fake.consoleCalls[2]).toEqual({
      path: "/api/v1/browser/objectives/global/control",
      method: "POST",
      body: { spaceId: "default", action: "return", outcome: "completed" },
    });
    expect(fake.consoleCalls[3]).toEqual({
      path: "/api/v1/browser/objectives/global/control",
      method: "POST",
      body: { spaceId: "default", action: "return", outcome: "incomplete" },
    });
    await expect(
      bundle.dispatch("chrome.setControl", { surface: ref, control: "return", outcome: "bogus" }, caller),
    ).rejects.toThrow();

    // C3: Per-operator stop forwards participantId and spaceId even when current tab has no active control guard.
    fake.setControl(null);
    await bundle.dispatch(
      "chrome.setControl",
      { surface: ref, control: "stop", participantId: "part-2", spaceId: "commodore:alpha" },
      caller,
    );
    expect(fake.consoleCalls[fake.consoleCalls.length - 1]).toEqual({
      path: "/api/v1/browser/objectives/global/control",
      method: "POST",
      body: { spaceId: "commodore:alpha", action: "stop", participantId: "part-2" },
    });
    fake.setControl({ holder: "agent", spaceId: "default", reason: null, pointer: null });

    // Local password actions go ONLY to local vault/autofill and tear down reveal overlay (zero Console REST).
    const revealRect: ChromeCssRect = { x: 100, y: 200, width: 160, height: 22 };
    await bundle.dispatch("chrome.setPasswordRevealRect", { surface: ref, promptId: "password-tab-1", rect: revealRect }, caller);
    expect(fake.revealCalls).toEqual([{ promptId: "password-tab-1", rect: revealRect }]);

    await bundle.dispatch("chrome.answerPasswordPrompt", { surface: ref, decision: "save", promptId: "password-tab-1", tabId: "tab-1" }, caller);
    expect(fake.revealCalls).toEqual([
      { promptId: "password-tab-1", rect: revealRect },
      { promptId: "password-tab-1", rect: null },
    ]);
    expect(fake.localPasswordCalls).toEqual([{ action: "password-save", username: undefined, origin: undefined }]);

    await bundle.dispatch("chrome.pickPassword", { surface: ref, username: "alice", origin: "https://auth.example.com" }, caller);
    expect(fake.localPasswordCalls[1]).toEqual({ action: "password-pick", username: "alice", origin: "https://auth.example.com" });
    expect(fake.consoleCalls.some((c) => c.path.includes("password-action"))).toBe(false);

    // openExternal allows https: and blocks non-http(s) URLs.
    await bundle.dispatch("chrome.openExternal", { surface: ref }, caller);
    expect(fake.externalUrls).toEqual(["https://docs.example.org/guide"]);

    const jsUrlSurface = createFakeSurface({ ref, activeTabUrl: "javascript:alert(1)" });
    const bundle2 = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => jsUrlSurface.surface }),
      pageEvents: events,
      lang: () => "en",
    });
    await bundle2.dispatch("chrome.openExternal", { surface: ref }, caller);
    expect(jsUrlSurface.externalUrls).toEqual([]);
  });

  it("delivers screenshots and annotations locally via pages.attachment and never posts to /api/v1/browser/attach", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({ ref, kind: "managed" });
    const source = { tabId: "tab-a", spaceId: "commodore:one", documentId: "doc-a" };
    fake.setFetchHandler((path) => {
      if (path === "/api/v1/browser/objectives/global/screenshot") {
        return new Response(
          JSON.stringify({ source, data: "iVBORw0KGgo=", mimeType: "image/png", width: 800, height: 600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const { events, attachments, presentations, hostRequests } = createFakePageEvents();
    const broker = createChromeAttachmentBroker({
      emitAttachment: (payload) => events.emitAttachment(payload),
      timeoutMs: 2_000,
    });
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      attachmentBroker: broker,
      lang: () => "en",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    // captureScreenshot fetches screenshot JSON and returns it without calling /api/v1/browser/attach.
    const shot = await bundle.dispatch("chrome.captureScreenshot", { surface: ref }, caller);
    expect(shot).toEqual({ data: "iVBORw0KGgo=", mime: "image/png", width: 800, height: 600 });
    expect(fake.consoleCalls.some((c) => c.path.includes("/attach"))).toBe(false);

    // deliverAttachment emits pages.attachment with decoded Uint8Array and resolves on pages.attachmentResult.
    const deliverPromise = bundle.dispatch(
      "chrome.deliverAttachment",
      { surface: ref, kind: "annotation", pngBase64: "iVBORw0KGgo=" },
      caller,
    );
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!.connectionId).toBe("home");
    expect(attachments[0]!.surfaceId).toBe("s-1");
    expect(attachments[0]!.kind).toBe("annotation");
    expect(attachments[0]!.pngBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(attachments[0]!.pngBytes.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);

    expect(bundle.attachments.resolveResult({ requestId: attachments[0]!.requestId, accepted: true })).toBe(true);
    await expect(deliverPromise).resolves.toEqual({ delivered: true });

    // Rejected attachment preserves annotations (`delivered: false`).
    const rejectedPromise = bundle.dispatch(
      "chrome.deliverAttachment",
      { surface: ref, kind: "screenshot", pngBase64: "iVBORw0KGgo=" },
      caller,
    );
    bundle.attachments.resolveResult({ requestId: attachments[1]!.requestId, accepted: false });
    await expect(rejectedPromise).resolves.toEqual({ delivered: false });
    expect(fake.consoleCalls.some((c) => c.path.includes("/attach"))).toBe(false);

    const captured = bundle.dispatch("chrome.deliverAttachment", { surface: ref, kind: "screenshot", capture: true }, caller);
    await vi.waitFor(() => expect(attachments[2]?.source).toEqual(source));
    bundle.attachments.resolveResult({ requestId: attachments[2]!.requestId, accepted: true });
    await expect(captured).resolves.toEqual({ delivered: true });
    expect(attachments[0]!.source).toBeUndefined();

    // Host requests & presentation transitions follow Contract 6.4 (zero legacy POST :base/surface calls).
    await bundle.dispatch("chrome.requestHide", { surface: ref }, caller);
    expect(hostRequests).toEqual([{ connectionId: "home", surfaceId: "s-1", action: "hide" }]);

    await bundle.dispatch("chrome.detach", { surface: ref }, caller);
    expect(fake.detachCount).toBe(1);
    expect(presentations).toEqual([{ connectionId: "home", surfaceId: "s-1", presentation: "detached" }]);

    const detachedCaller: ChromeBridgeCaller = { kind: "detached-window", windowId: "win-main", surface: ref };
    await bundle.dispatch("chrome.reattach", { surface: ref }, detachedCaller);
    expect(fake.reattachCount).toBe(1);
    expect(presentations[1]).toEqual({ connectionId: "home", surfaceId: "s-1", presentation: "none" });
    expect(hostRequests[1]).toEqual({ connectionId: "home", surfaceId: "s-1", action: "show" });

    // OS close helper emits the exact same Contract 6.4 sequence.
    notifyDetachedWindowClosed(ref, events);
    expect(presentations[2]).toEqual({ connectionId: "home", surfaceId: "s-1", presentation: "none" });
    expect(hostRequests[2]).toEqual({ connectionId: "home", surfaceId: "s-1", action: "show" });
    expect(fake.consoleCalls.some((c) => c.path.includes("/surface"))).toBe(false);
  });

  it("blocks all Console REST writes in view-only mode while keeping local viewing controls", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };
    const fake = createFakeSurface({ ref, kind: "view-only" });
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    await bundle.dispatch("chrome.navigate", { surface: ref, url: "https://example.com" }, caller);
    await bundle.dispatch("chrome.newTab", { surface: ref }, caller);
    await bundle.dispatch("chrome.closeTab", { surface: ref, tabId: "tab-1" }, caller);
    await bundle.dispatch("chrome.setViewport", { surface: ref, preset: "mobile" }, caller);
    await bundle.dispatch("chrome.setProfile", { surface: ref, profile: "default" }, caller);
    await bundle.dispatch("chrome.setPasswordRevealRect", { surface: ref, promptId: "password-tab-1", rect: { x: 0, y: 0, width: 100, height: 20 } }, caller);
    expect(await bundle.dispatch("chrome.captureScreenshot", { surface: ref }, caller)).toBeNull();
    expect(await bundle.dispatch("chrome.deliverAttachment", { surface: ref, kind: "screenshot", pngBase64: "iVBORw0KGgo=" }, caller)).toEqual({ delivered: false });
    expect(await bundle.dispatch("chrome.listImportSources", { surface: ref }, caller)).toEqual({
      available: false,
      reason: "chrome_required",
      profiles: [],
    });

    // Local viewing actions work without Console writes.
    await bundle.dispatch("chrome.selectTab", { surface: ref, tabId: "tab-2" }, caller);
    await bundle.dispatch("chrome.selectSpace", { surface: ref, spaceId: "commodore:alpha" }, caller);
    await bundle.dispatch("chrome.setViewerQuality", { surface: ref, quality: "high" }, caller);
    await bundle.dispatch("chrome.setStripPrefs", { surface: ref, pinned: true, orientation: "horizontal" }, caller);

    expect(fake.consoleCalls).toHaveLength(0);
    expect(fake.revealCalls).toHaveLength(0);
    expect(fake.viewOnlyTabs).toEqual(["tab-2", "tab-2"]);
    expect(fake.viewerQualities).toEqual(["high"]);
    expect(fake.uiPatches).toContainEqual({ pinned: true, orientation: "horizontal" });
  });

  it("handles remote-control input ordering, remote cards, file chooser, and blocks local-only actions", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "viewer-1" };
    const fake = createFakeSurface({ ref, kind: "remote-control" });
    const { events } = createFakePageEvents();

    // Force out-of-order completion on the first POST /input to verify strict FIFO serialization.
    const inputOrder: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    fake.setFetchHandler(async (path, init) => {
      if (path.endsWith("/input")) {
        const body = init?.body as { seq: number };
        if (body.seq === 1) await firstGate;
        inputOrder.push(body.seq);
      }
      return new Response(JSON.stringify({ accepted: true }), { status: 200 });
    });

    const uploadFiles: RemoteBrowserUploadFile[] = [{ name: "report.txt", contentBase64: "aGVsbG8=" }];
    fake.setPickRemoteFiles(vi.fn(async () => ({ cancelled: false, files: uploadFiles })));

    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    // Blocked local-only actions in remote-control mode.
    expect(await bundle.dispatch("chrome.listImportSources", { surface: ref }, caller)).toEqual({
      available: false,
      reason: "chrome_required",
      profiles: [],
    });
    expect(await bundle.dispatch("chrome.importChromeProfile", { surface: ref, profileId: "Default" }, caller)).toBeNull();
    await bundle.dispatch("chrome.setPasswordRevealRect", { surface: ref, promptId: "password-tab-1", rect: { x: 1, y: 2, width: 80, height: 20 } }, caller);
    expect(fake.revealCalls).toHaveLength(0);

    // Serialized remote input batches preserve seq ordering.
    const batch1 = bundle.dispatch(
      "chrome.sendRemoteInput",
      { surface: ref, tabId: "tab-1", seq: 1, events: [{ kind: "focus", focused: true }] },
      caller,
    );
    const batch2 = bundle.dispatch(
      "chrome.sendRemoteInput",
      { surface: ref, tabId: "tab-1", seq: 2, events: [{ kind: "focus", focused: false }] },
      caller,
    );
    releaseFirst();
    await Promise.all([batch1, batch2]);
    expect(inputOrder).toEqual([1, 2]);

    // Remote cards & remote password action go to Console REST without plaintext.
    await bundle.dispatch(
      "chrome.answerSelectPopup",
      { surface: ref, popupId: "sel-1", tabId: "tab-1", choice: "choose", indices: [0, 2] },
      caller,
    );
    await bundle.dispatch(
      "chrome.answerPermission",
      { surface: ref, promptId: "perm-1", tabId: "tab-1", allow: true },
      caller,
    );
    await bundle.dispatch(
      "chrome.openFileChooser",
      { surface: ref, chooserId: "fc-1", tabId: "tab-1", multiple: false },
      caller,
    );
    await bundle.dispatch(
      "chrome.answerPasswordPrompt",
      { surface: ref, decision: "save", promptId: "password-tab-1", tabId: "tab-1" },
      caller,
    );

    expect(fake.consoleCalls.map((c) => [c.path, c.body])).toContainEqual([
      "/api/v1/browser/objectives/global/select-popup",
      { popupId: "sel-1", tabId: "tab-1", action: "choose", indices: [0, 2] },
    ]);
    expect(fake.consoleCalls.map((c) => [c.path, c.body])).toContainEqual([
      "/api/v1/browser/objectives/global/permission",
      { promptId: "perm-1", tabId: "tab-1", allow: true },
    ]);
    expect(fake.consoleCalls.map((c) => [c.path, c.body])).toContainEqual([
      "/api/v1/browser/objectives/global/file-chooser",
      { chooserId: "fc-1", tabId: "tab-1", action: "choose", files: uploadFiles },
    ]);
    expect(fake.consoleCalls.map((c) => [c.path, c.body])).toContainEqual([
      "/api/v1/browser/objectives/global/password-action",
      { promptId: "password-tab-1", tabId: "tab-1", action: "save" },
    ]);
  });

  it("returns suggestions directly while skipping external Google search for address-like queries", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({
      ref,
      kind: "managed",
      suggestSettings: { enabled: true, prompted: true, saving: false, failed: false },
    });
    const { events } = createFakePageEvents();
    const historyHash = "a".repeat(64);
    fake.setFetchHandler((path) => {
      if (path.endsWith("/history")) {
        return new Response(
          JSON.stringify({
            history: [
              { id: historyHash, url: "https://docs.example.org/react", title: "React Docs" },
              { id: "bad-id", url: "javascript:alert(1)", title: "Bad" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (path.includes("/favicon?historyId=")) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      if (path === "/api/v1/browser/suggest") {
        return new Response(JSON.stringify({ suggestions: ["react hooks", "react docs"] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    // Normal search query merges history (with safe data: favicon) + external search.
    const searchRes = await bundle.dispatch("chrome.suggest", { surface: ref, query: "react" }, caller);
    expect(searchRes).toEqual({
      suggestions: [
        { value: "https://docs.example.org/react", title: "React Docs", favicon: "data:image/png;base64,iVBORw==", history: true },
        { value: "react hooks", title: "react hooks", favicon: null, history: false },
        { value: "react docs", title: "react docs", favicon: null, history: false },
      ],
      settings: { enabled: true, prompted: true, saving: false, failed: false },
    });

    // Address-like query (e.g. localhost or domain) MUST NOT hit /api/v1/browser/suggest.
    fake.consoleCalls.length = 0;
    await bundle.dispatch("chrome.suggest", { surface: ref, query: "localhost:3000" }, caller);
    expect(fake.consoleCalls.some((c) => c.path === "/api/v1/browser/suggest")).toBe(false);
  });

  it("clears pending attachments cleanly on dispose", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({ ref, kind: "managed" });
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });

    const pending = bundle.dispatch(
      "chrome.deliverAttachment",
      { surface: ref, kind: "screenshot", pngBase64: "iVBORw0KGgo=" },
      { kind: "screen", windowId: "win-main" },
    );
    expect(bundle.attachments.pendingCount()).toBe(1);
    bundle.dispose();
    expect(bundle.attachments.pendingCount()).toBe(0);
    await expect(pending).resolves.toEqual({ delivered: false });
  });

  it("assembles error notices from known server error codes and never forwards arbitrary raw server error text", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "s-1" };
    const fake = createFakeSurface({ ref, kind: "managed" });
    const { events } = createFakePageEvents();
    const responses: Array<Record<string, unknown>> = [
      { error: "browser_url_invalid", url: "file:///etc/passwd", message: "file: URLs blocked on https://secret-console.internal:62593" },
      { error: "chrome_cookies_locked", message: "raw sqlite lock at /Users/secret/path" },
      { error: "browser_tab_limit", limit: 12, spaceId: "default", message: "raw English agent message" },
      { error: "browser_viewer_read_only", message: "raw read-only https://secret-console.internal:62593" },
      { error: "browser_tab_not_found", message: "Tab dead-1 not open" },
      { error: "browser_space_not_found", message: "Space gone" },
      { error: "browser_call_interrupted", message: "Reset" },
      { error: "browser_profile_unknown", message: "Bad profile" },
      { error: "browser_capture_not_ready", message: "Geometry unavailable" },
      { error: "browser_capture_changed", message: "Viewport changed" },
      { error: "browser_capture_invalid_image", message: "Invalid image" },
      { error: "browser_remote_input_unavailable", message: "Remote unavailable" },
      { error: "browser_surface_busy", message: "Busy" },
      { error: "browser_history_invalid", message: "Corrupt" },
      { error: "objectiveRecord_not_found", message: "Missing record" },
      { error: "unauthorized", message: "Forbidden origin" },
      { error: "browser_request_failed", message: "ECONNREFUSED https://secret-console.internal:62593 sha256:abcdef0123456789" },
      { error: "future_unknown_code", message: "raw internal stack /Users/secret/path" },
    ];
    let idx = 0;
    fake.setFetchHandler(() =>
      new Response(JSON.stringify(responses[idx++] ?? {}), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "ko",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    await bundle.dispatch("chrome.navigate", { surface: ref, url: "file:///etc/passwd" }, caller);
    await bundle.dispatch("chrome.importChromeProfile", { surface: ref, profileId: "Default" }, caller);
    for (let i = 2; i < responses.length; i += 1) {
      await bundle.dispatch("chrome.newTab", { surface: ref }, caller);
    }

    const errorNotices = fake.notices.filter((n) => n.kind === "error").map((n) => n.text);
    expect(errorNotices).toEqual([
      "플릿 브라우저는 file: 주소를 열 수 없어요. 폴더를 HTTP로 띄워 열어 주세요.",
      "Google Chrome이 쿠키 데이터베이스를 열고 있어요. Chrome을 닫고 다시 가져와 주세요.",
      "이 스페이스에는 탭을 12개까지 열 수 있어요. 하나를 닫고 다시 열어 주세요.",
      "이 브라우저 화면은 보기 전용이에요.",
      "그 탭은 이미 닫혔어요.",
      "그 브라우저 스페이스를 찾지 못했어요.",
      "세션이나 스페이스가 바뀌어 브라우저 동작이 중단됐어요.",
      "존재하지 않는 브라우저 프로필이에요.",
      "페이지를 아직 캡처할 준비가 되지 않았어요. 잠시 뒤 다시 시도해 주세요.",
      "캡처하는 동안 페이지 크기가 바뀌었어요. 다시 시도해 주세요.",
      "페이지 이미지를 캡처하지 못했어요. 다시 시도해 주세요.",
      "원격 브라우저 제어를 잠시 쓸 수 없어요.",
      "다른 브라우저 표면이 작업 중이에요. 잠시 뒤 다시 시도해 주세요.",
      "방문 기록 데이터를 읽지 못했어요.",
      "그 브라우저 세션을 더 이상 찾을 수 없어요.",
      "이 브라우저 동작의 권한이 없어요.",
      "브라우저가 요청을 처리하지 못했어요.",
      "브라우저가 요청을 처리하지 못했어요.",
    ]);
    for (const notice of errorNotices) {
      expect(notice).not.toContain("secret-console.internal");
      expect(notice).not.toContain("62593");
      expect(notice).not.toContain("/Users/secret");
    }

    // Remote file-chooser failures also route through failureText so browser_file_stage_failed is specific.
    const remoteFake = createFakeSurface({ ref, kind: "remote-control" });
    remoteFake.setPickRemoteFiles(vi.fn(async () => ({
      cancelled: false,
      files: [{ name: "a.txt", contentBase64: "YQ==" }],
    })));
    remoteFake.setFetchHandler(() =>
      new Response(JSON.stringify({ error: "browser_file_stage_failed", message: "raw path /tmp/secret" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const remoteBundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => remoteFake.surface }),
      pageEvents: events,
      lang: () => "ko",
    });
    await remoteBundle.dispatch("chrome.openFileChooser", { surface: ref, chooserId: "fc-1", tabId: "tab-1", multiple: false }, caller);
    expect(remoteFake.notices.filter((n) => n.kind === "error").map((n) => n.text)).toEqual([
      "고른 파일을 원격 브라우저로 올리지 못했어요.",
    ]);
  });

  it("mounts directly onto src/screen-bridge.ts createScreenBridgeDispatcher with name, validation, budget, detachedAllowed, and bridge_rejected errors", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "home", surfaceId: "s-1" };
    const fake = createFakeSurface({ ref, kind: "managed" });
    const { events } = createFakePageEvents();
    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "en",
    });

    const invokeHandlers = new Map<
      string,
      (event: BridgeIpcMainInvokeEvent, action: unknown, args: unknown) => Promise<unknown>
    >();
    const onHandlers = new Map<string, (event: BridgeIpcMainEvent) => void>();
    const fakeIpc: BridgeIpcMainLike = {
      on(channel, listener) { onHandlers.set(channel, listener); },
      removeListener(channel) { onHandlers.delete(channel); },
      handle(channel, listener) { invokeHandlers.set(channel, listener); },
      removeHandler(channel) { invokeHandlers.delete(channel); },
    };

    const actions = createBridgeActionRegistry([SHELL_BRIDGE_ACTIONS, CHROME_BRIDGE_ACTIONS]);
    const shellStubs = Object.fromEntries(
      Object.values(SHELL_BRIDGE_ACTIONS).map((spec) => [spec.name, () => ({ ok: true })]),
    );
    const chromeHandlers = bundle.bindCallerByActionName({ kind: "screen", windowId: "win-main" });

    let clockMs = 10_000;
    const dispatcher = createScreenBridgeDispatcher({
      ipcMain: fakeIpc,
      actions,
      handlers: { ...shellStubs, ...chromeHandlers },
      allowedTopics: new Set([CHROME_BRIDGE_TOPICS.snapshot]),
      getBootstrap: () => ({ schemaVersion: 1 }),
      now: () => clockMs,
    });

    const makeContents = (url: string): { readonly contents: BridgeWebContents; readonly frame: BridgeSenderFrame } => {
      const frame: BridgeSenderFrame = { url, origin: DESKTOP_APP_ORIGIN, send: vi.fn() };
      const contents: BridgeWebContents = { mainFrame: frame, isDestroyed: () => false };
      return { contents, frame };
    };

    const mainDoc = makeContents(`${DESKTOP_APP_ORIGIN}/index.html`);
    const detachedDoc = makeContents(`${DESKTOP_APP_ORIGIN}/browser-window.html`);
    dispatcher.attach(mainDoc.contents, { role: "main" });
    dispatcher.attach(detachedDoc.contents, { role: "detached" });

    const invoke = invokeHandlers.get(BRIDGE_CALL_CHANNEL)!;
    const mainEvent: BridgeIpcMainInvokeEvent = { sender: mainDoc.contents, senderFrame: mainDoc.frame };
    const detachedEvent: BridgeIpcMainInvokeEvent = { sender: detachedDoc.contents, senderFrame: detachedDoc.frame };

    // Valid call reaches the chrome handler directly through screen-bridge dispatcher.
    await invoke(mainEvent, "chrome.setStripPrefs", { surface: ref, pinned: true });
    expect(fake.uiPatches).toContainEqual({ pinned: true });

    // Validation failure produces bridge_rejected:invalid_args.
    await expect(invoke(mainEvent, "chrome.navigate", { surface: ref, url: 42 })).rejects.toThrow("bridge_rejected:invalid_args");
    // Unknown action produces bridge_rejected:unknown_action.
    await expect(invoke(mainEvent, "chrome.notRegistered", { surface: ref })).rejects.toThrow("bridge_rejected:unknown_action");
    // Detached window blocked from detachedAllowed=false action (`chrome.detach`) with bridge_rejected:unauthorized_frame.
    await expect(invoke(detachedEvent, "chrome.detach", { surface: ref })).rejects.toThrow("bridge_rejected:unauthorized_frame");
    // Detached window allowed for detachedAllowed=true action (`chrome.setStripPrefs`).
    await invoke(detachedEvent, "chrome.setStripPrefs", { surface: ref, autoExpand: false });
    expect(fake.uiPatches).toContainEqual({ autoExpand: false });

    // Token-bucket budget on chrome.clearProfile (capacity: 3) enforces bridge_rejected:rate_limited on 4th burst call.
    await invoke(mainEvent, "chrome.clearProfile", { surface: ref });
    await invoke(mainEvent, "chrome.clearProfile", { surface: ref });
    await invoke(mainEvent, "chrome.clearProfile", { surface: ref });
    await expect(invoke(mainEvent, "chrome.clearProfile", { surface: ref })).rejects.toThrow("bridge_rejected:rate_limited");
    clockMs += 3_000; // refillPerSecond: 0.5 -> +1.5 tokens
    await invoke(mainEvent, "chrome.clearProfile", { surface: ref });

    dispatcher.dispose();
  });

  it("rejects fetchManagedConsole with 0 shellNetwork.fetch calls when managedKey is null and refuses managed fallback", async () => {
    const shellNetworkFetch = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const getManagedConnection = vi.fn(async () => ({ token: "lock-token", ownerId: "owner-1" }));
    const records = new Map<string, OwnScreenManagedConsoleRecord>([
      ["home", { id: "home", managedKey: "home", origin: "http://127.0.0.1:41111" }],
      ["remote-1", { id: "remote-1", managedKey: null, origin: "https://remote-peer.example:44443" }],
    ]);

    const fetchManagedConsole = createOwnScreenManagedConsoleFetcher({
      getConnection: (id) => records.get(id) ?? null,
      getManagedConnection,
      buildHeaders: (origin) => ({ Origin: origin }),
      fetch: shellNetworkFetch,
    });

    await expect(
      fetchManagedConsole("remote-1", "/api/v1/browser/objectives/global/navigate", {
        method: "POST",
        body: { url: "https://example.com" },
      }),
    ).rejects.toThrow("managed_connection_required");
    await expect(fetchManagedConsole("unknown-id", "/api/v1/browser/objectives/global/navigate")).rejects.toThrow(
      "managed_connection_required",
    );
    expect(shellNetworkFetch).toHaveBeenCalledTimes(0);
    expect(getManagedConnection).toHaveBeenCalledTimes(0);

    // OwnScreenChromeController also never classifies a non-managed connection as "managed",
    // even if applyManagedSurface is mistakenly invoked for it.
    const logs: string[] = [];
    const popupPools = createPopupLayerPoolRegistry<object>();
    let controller!: ReturnType<typeof createOwnScreenChromeController>;
    const pageSlots = createPageSlotController<object>({
      popupPools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: {
          isDestroyed: () => false,
          contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
          scale: () => 1,
          present: () => {},
          park: () => {},
          remove: () => {},
          reclaimFocus: () => {},
        },
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
      onSurfaceChanged: (surface) => {
        controller.syncSurfacePresentation(surface);
      },
    });

    controller = createOwnScreenChromeController({
      platform: "darwin",
      lang: () => "en",
      pageSlots,
      getConnectionInfo: (id) => {
        const rec = records.get(id);
        return rec ? { connectionId: rec.id, managed: rec.managedKey !== null, origin: rec.origin } : null;
      },
      fetchManagedConsole,
      createRemoteFetch: () => (async () => new Response("{}", { status: 404 })) as typeof fetch,
      getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
      emitHostRequest: () => {},
      emitAttachment: () => {},
      openExternal: () => {},
      log: (msg) => logs.push(msg),
    });

    try {
      const remoteSurface: ChromeSurfaceRef = { connectionId: "remote-1", surfaceId: "global" };
      pageSlots.attach(
        { connectionId: "remote-1", surfaceId: "global", bounds: { x: 0, y: 0, width: 800, height: 600 } },
        { sender: {}, role: "main", windowId: "main", surface: null },
      );
      controller.applyManagedSurface(remoteSurface, null, makeChrome(), "https://remote-peer.example:44443");
      expect(logs.some((line) => line.includes("non-managed"))).toBe(true);
      await controller.byActionName["chrome.navigate"](
        { surface: remoteSurface, url: "https://example.com" },
        { kind: "screen", windowId: "main" },
      );
      expect(shellNetworkFetch).toHaveBeenCalledTimes(0);
    } finally {
      controller.dispose();
      pageSlots.dispose();
    }
  });

  it("routes WSL snapshots, actions, and password prompts strictly to WSL and ignores unknown origins without home fallback", async () => {
    const HOME_ORIGIN = "http://127.0.0.1:41111";
    const WSL_ORIGIN = "http://127.0.0.1:42222";
    const UNKNOWN_ORIGIN = "http://127.0.0.1:49999";
    const HOME_SURFACE: ChromeSurfaceRef = { connectionId: "home", surfaceId: "global" };
    const WSL_SURFACE: ChromeSurfaceRef = { connectionId: "wsl-ubuntu", surfaceId: "global" };

    const records = new Map<string, OwnScreenManagedConsoleRecord>([
      ["home", { id: "home", managedKey: "home", origin: HOME_ORIGIN }],
      ["wsl-ubuntu", { id: "wsl-ubuntu", managedKey: "wsl:Ubuntu", origin: WSL_ORIGIN }],
    ]);

    const fetchedUrls: string[] = [];
    const logs: string[] = [];
    const snapshots = new Map<string, Array<import("../bridge/chrome.js").ChromeSnapshot>>();

    const fetchManagedConsole = createOwnScreenManagedConsoleFetcher({
      getConnection: (id) => records.get(id) ?? null,
      getManagedConnection: async (origin) => ({ token: `tok-${origin}`, ownerId: "owner-1" }),
      buildHeaders: (origin, managed) => ({
        Origin: origin,
        ...(managed ? { Authorization: `Bearer ${managed.token}` } : {}),
      }),
      fetch: (async (input: string | URL | Request) => {
        const href = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchedUrls.push(href);
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    const popupPools = createPopupLayerPoolRegistry<object>();
    const pageSlots = createPageSlotController<object>({
      popupPools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: {
          isDestroyed: () => false,
          contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
          scale: () => 1,
          present: () => {},
          park: () => {},
          remove: () => {},
          reclaimFocus: () => {},
        },
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
    });

    let controller!: ReturnType<typeof createOwnScreenChromeController>;
    const router = createOwnScreenManagedOriginRouter({
      listConnections: () => [...records.values()],
      getDefaultSurfaceId: () => "global",
      onSurfacePrompt: (surface, prompt) => {
        controller.updateManagedPasswordPrompt(surface, prompt);
      },
      log: (msg) => logs.push(msg),
    });

    controller = createOwnScreenChromeController({
      platform: "win32",
      lang: () => "en",
      pageSlots,
      getConnectionInfo: (id) => {
        const rec = records.get(id);
        return rec ? { connectionId: rec.id, managed: rec.managedKey !== null, origin: rec.origin } : null;
      },
      fetchManagedConsole,
      createRemoteFetch: () => (async () => new Response("{}", { status: 404 })) as typeof fetch,
      getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
      emitHostRequest: () => {},
      emitAttachment: () => {},
      openExternal: () => {},
      log: (msg) => logs.push(msg),
    });

    const detachMain = controller.attachMainWindow("main", (_topic, snap) => {
      const list = snapshots.get(snap.surface.connectionId) ?? [];
      list.push(snap);
      snapshots.set(snap.surface.connectionId, list);
    });

    try {
      // Attach both home and WSL surfaces.
      pageSlots.attach(
        { connectionId: "home", surfaceId: "global", bounds: { x: 0, y: 0, width: 600, height: 500 } },
        { sender: {}, role: "main", windowId: "main", surface: null },
      );
      pageSlots.attach(
        { connectionId: "wsl-ubuntu", surfaceId: "global", bounds: { x: 0, y: 0, width: 600, height: 500 } },
        { sender: {}, role: "main", windowId: "main", surface: null },
      );

      // 1. Unknown origin resolves to null (logs once, never falls back to home, attaches to no surface).
      expect(router.resolveSurfaceForOrigin(UNKNOWN_ORIGIN)).toBeNull();
      expect(logs.some((line) => line.includes("unmatched origin"))).toBe(true);
      expect(snapshots.get("home") ?? []).toHaveLength(0);
      expect(snapshots.get("wsl-ubuntu") ?? []).toHaveLength(0);

      // 2. WSL origin snapshot routes strictly to WSL surface; home receives nothing.
      const wslTarget = router.resolveSurfaceForOrigin(WSL_ORIGIN);
      expect(wslTarget).toEqual(WSL_SURFACE);
      const wslChrome = makeChrome({
        tabs: [
          {
            id: "wsl-tab-1",
            spaceId: "default",
            url: "https://wsl.internal/app",
            title: "WSL App",
            favicon: null,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          },
        ],
        activeTabId: "wsl-tab-1",
      });
      controller.applyManagedSurface(wslTarget!, null, wslChrome, WSL_ORIGIN);
      expect(snapshots.get("wsl-ubuntu")?.at(-1)?.chrome?.activeTabId).toBe("wsl-tab-1");
      expect(snapshots.get("home") ?? []).toHaveLength(0);

      // 3. Chrome action on WSL surface hits ONLY WSL_ORIGIN (never HOME_ORIGIN).
      await controller.byActionName["chrome.navigate"](
        { surface: WSL_SURFACE, url: "https://wsl.internal/next" },
        { kind: "screen", windowId: "main" },
      );
      expect(fetchedUrls.some((u) => u.startsWith(`${WSL_ORIGIN}/api/v1/browser/objectives/global/navigate`))).toBe(true);
      expect(fetchedUrls.some((u) => u.startsWith(HOME_ORIGIN))).toBe(false);

      // 4. Password prompt from a WSL view attaches ONLY to WSL surface; unknown-origin view attaches to NO surface.
      router.bindViewOrigin("wsl-tab-1", WSL_ORIGIN);
      router.bindViewOrigin("rogue-tab-9", UNKNOWN_ORIGIN);
      const wslPrompt = {
        kind: "save-prompt" as const,
        viewId: "wsl-tab-1",
        origin: "https://wsl.internal",
        username: "wsl-user",
        password: "secret-wsl-value",
        mode: "save" as const,
      };
      expect(router.syncPasswordPrompt(wslPrompt)).toEqual(WSL_SURFACE);
      expect(snapshots.get("wsl-ubuntu")?.at(-1)?.passwordPrompt?.username).toBe("wsl-user");
      expect(snapshots.get("home") ?? []).toHaveLength(0);
      expect(router.promptForSurface(WSL_SURFACE, wslPrompt)).toBe(wslPrompt);
      expect(router.promptForSurface(HOME_SURFACE, wslPrompt)).toBeNull();

      const roguePrompt = {
        kind: "save-prompt" as const,
        viewId: "rogue-tab-9",
        origin: "https://rogue.internal",
        username: "rogue-user",
        password: "secret-rogue-value",
        mode: "save" as const,
      };
      expect(router.syncPasswordPrompt(roguePrompt)).toBeNull();
      expect(snapshots.get("wsl-ubuntu")?.at(-1)?.passwordPrompt).toBeNull();
      expect(snapshots.get("home") ?? []).toHaveLength(0);
    } finally {
      detachMain();
      router.clear();
      controller.dispose();
      pageSlots.dispose();
    }
  });

  it("aborts in-flight suggest requests on clearSurface/closeConnection and preserves remoteInput ordering (M16)", async () => {
    const refA = { connectionId: "conn-a", surfaceId: "s1" };
    const refB = { connectionId: "conn-b", surfaceId: "s1" };
    const fakeA = createFakeSurface({ ref: refA, kind: "remote-control", windowId: "win-main" });
    const fakeB = createFakeSurface({ ref: refB, kind: "remote-control", windowId: "win-main" });
    const signals: AbortSignal[] = [];
    const inputOrder: number[] = [];

    fakeA.setFetchHandler(async (path, init) => {
      if (path.endsWith("/history")) {
        if (init?.signal) signals.push(init.signal);
        return await new Promise<Response>((resolve) => {
          init?.signal?.addEventListener("abort", () => resolve(new Response(JSON.stringify({ history: [] }), { status: 200 })), { once: true });
        });
      }
      if (path.endsWith("/input")) {
        const seq = (init?.body as { seq?: number } | undefined)?.seq ?? 0;
        if (seq === 1) await new Promise((r) => setTimeout(r, 15));
        inputOrder.push(seq);
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ enabled: false, prompted: true }), { status: 200 });
    });
    fakeB.setFetchHandler(async (path, init) => {
      if (path.endsWith("/history")) {
        if (init?.signal) signals.push(init.signal);
        return await new Promise<Response>((resolve) => {
          init?.signal?.addEventListener("abort", () => resolve(new Response(JSON.stringify({ history: [] }), { status: 200 })), { once: true });
        });
      }
      return new Response(JSON.stringify({ enabled: false, prompted: true }), { status: 200 });
    });

    const bundle = createChromeBridgeHandlers({
      lang: () => "en",
      resolver: {
        find: (surface) => (surface.connectionId === "conn-a" ? fakeA.surface : surface.connectionId === "conn-b" ? fakeB.surface : null),
      },
      pageEvents: {
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    // clearSurface aborts in-flight suggest for refA
    const suggestA = bundle.handlers.suggest({ surface: refA, query: "fleet" }, caller);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0]!.aborted).toBe(false);
    bundle.clearSurface(refA);
    expect(signals[0]!.aborted).toBe(true);
    expect((await suggestA).suggestions).toEqual([]);

    // closeConnection aborts in-flight suggest for conn-b
    const suggestB = bundle.handlers.suggest({ surface: refB, query: "docs" }, caller);
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    bundle.closeConnection("conn-b");
    expect(signals[1]!.aborted).toBe(true);
    expect((await suggestB).suggestions).toEqual([]);

    // sendRemoteInput still serializes concurrent batches and drains cleanly
    await Promise.all([
      bundle.handlers.sendRemoteInput({ surface: refA, tabId: "tab-1", seq: 1, events: [] }, caller),
      bundle.handlers.sendRemoteInput({ surface: refA, tabId: "tab-1", seq: 2, events: [] }, caller),
    ]);
    expect(inputOrder).toEqual([1, 2]);
    bundle.dispose();
  });

  it("deduplicates concurrent back navigation and forwards displayScale + viewport pan", async () => {
    const ref: ChromeSurfaceRef = { connectionId: "conn-nav", surfaceId: "surface-main" };
    const fake = createFakeSurface({ ref, kind: "managed" });
    const panCalls: Array<{ x: number; y: number }> = [];
    fake.surface.setViewportPan = (x, y) => { panCalls.push({ x, y }); };
    const { events } = createFakePageEvents();

    let releaseBack!: () => void;
    let backPosts = 0;
    const viewportBodies: unknown[] = [];
    fake.setFetchHandler(async (path, init) => {
      if (path.endsWith("/navigate")) {
        backPosts += 1;
        await new Promise<void>((resolve) => { releaseBack = resolve; });
        return new Response("{}", { status: 200 });
      }
      if (path.endsWith("/viewport")) {
        viewportBodies.push(init?.body);
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    const bundle = createChromeBridgeHandlers({
      resolver: createSingleConsoleSurfaceResolver({ getActiveSurface: () => fake.surface }),
      pageEvents: events,
      lang: () => "ko",
    });
    const caller: ChromeBridgeCaller = { kind: "screen", windowId: "win-main" };

    const firstBack = bundle.dispatch("chrome.navigate", { surface: ref, url: "back" }, caller);
    const dupBack = bundle.dispatch("chrome.navigate", { surface: ref, url: "back" }, caller);
    await dupBack;
    expect(backPosts).toBe(1);
    releaseBack();
    await firstBack;

    // Superseding a slow URL navigation with a newer URL must not block newTab or let the stale error overwrite the newer result.
    let resolveSlow!: (res: Response) => void;
    const slowUrls: string[] = [];
    let newTabCount = 0;
    fake.setFetchHandler(async (path, init) => {
      if (path.endsWith("/navigate")) {
        const url = (init?.body as { url?: string } | undefined)?.url ?? "";
        slowUrls.push(url);
        if (url.endsWith("/hang")) {
          return await new Promise<Response>((resolve) => { resolveSlow = resolve; });
        }
        if (url.endsWith(":1/")) {
          return new Response(JSON.stringify({ ok: false, error: "net::ERR_UNSAFE_PORT" }), { status: 200 });
        }
        if (url.includes("refused")) {
          return new Response(JSON.stringify({ ok: false, error: "net::ERR_CONNECTION_REFUSED" }), { status: 200 });
        }
        if (url.includes("nonexistent")) {
          return new Response(JSON.stringify({ ok: false, error: "net::ERR_NAME_NOT_RESOLVED" }), { status: 200 });
        }
        if (url.includes("cancelled")) {
          return new Response(JSON.stringify({ ok: false, error: "net::ERR_ABORTED" }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, error: null }), { status: 200 });
      }
      if (path.endsWith("/tabs") && (init?.body as { action?: string } | undefined)?.action === "create") {
        newTabCount += 1;
        return new Response("{}", { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });

    const slowNav = bundle.dispatch("chrome.navigate", { surface: ref, url: "http://127.0.0.1:9999/hang" }, caller);
    await bundle.dispatch("chrome.newTab", { surface: ref }, caller);
    await bundle.dispatch("chrome.navigate", { surface: ref, url: "http://127.0.0.1:9999/tab2" }, caller);
    resolveSlow(new Response(JSON.stringify({ ok: false, error: "net::ERR_CONNECTION_REFUSED" }), { status: 200 }));
    await slowNav;
    expect(slowUrls).toEqual(["http://127.0.0.1:9999/hang", "http://127.0.0.1:9999/tab2"]);
    expect(newTabCount).toBe(1);
    expect(fake.notices.at(-1)?.text).toBeNull();

    // Navigation errors surface concise localized notices; user-cancelled (-3 / ERR_ABORTED) stays quiet.
    await bundle.dispatch("chrome.navigate", { surface: ref, url: "http://127.0.0.1:1/" }, caller);
    expect(fake.notices.at(-1)).toMatchObject({ kind: "error", text: "보안상 차단된 포트라서 열 수 없어요." });

    await bundle.dispatch("chrome.navigate", { surface: ref, url: "http://127.0.0.1:19999/refused" }, caller);
    expect(fake.notices.at(-1)).toMatchObject({ kind: "error", text: "서버가 연결을 거부했어요." });

    await bundle.dispatch("chrome.navigate", { surface: ref, url: "http://nonexistent.invalid/" }, caller);
    expect(fake.notices.at(-1)).toMatchObject({ kind: "error", text: "이 주소를 찾을 수 없어요." });

    await bundle.dispatch("chrome.navigate", { surface: ref, url: "http://127.0.0.1:9999/cancelled" }, caller);
    expect(fake.notices.at(-1)?.text).toBeNull();

    // Restore viewport fetch behavior for subsequent assertions.
    fake.setFetchHandler(async (path, init) => {
      if (path.endsWith("/viewport")) {
        viewportBodies.push(init?.body);
      }
      return new Response("{}", { status: 200 });
    });

    await bundle.dispatch("chrome.setViewport", { surface: ref, displayScale: "actual" }, caller);
    await bundle.dispatch("chrome.setViewportPan", { surface: ref, x: 10, y: 140 }, caller);
    await bundle.dispatch("chrome.setViewport", { surface: ref, preset: "responsive" }, caller);

    expect(viewportBodies).toEqual([
      { displayScale: "actual", spaceId: "default" },
      { preset: "responsive", spaceId: "default" },
    ]);
    expect(panCalls).toEqual([{ x: 10, y: 140 }, { x: 0, y: 0 }]);
    bundle.dispose();
  });

  it("applies a space selected while the browser column was closed once the surface attaches and receives spaces", () => {
    const HOME_ORIGIN = "http://127.0.0.1:41001";
    const HOME_SURFACE: ChromeSurfaceRef = { connectionId: "home", surfaceId: "global" };
    const TARGET_SPACE = "commodore:11111111-2222-3333-4444-555555555555";
    const snapshots: Array<{ readonly spaceId: string }> = [];

    const popupPools = createPopupLayerPoolRegistry<object>();
    const pageSlots = createPageSlotController<object>({
      popupPools,
      getMainWindow: () => ({
        windowId: "main",
        pageHost: {
          isDestroyed: () => false,
          contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
          scale: () => 1,
          present: () => {},
          park: () => {},
          remove: () => {},
          reclaimFocus: () => {},
        },
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        getZoomFactor: () => 1,
        isDestroyed: () => false,
      }),
      events: {
        emitViewportChanged: () => {},
        emitPresentationChanged: () => {},
        emitHostRequest: () => {},
        emitAttachment: () => {},
      },
    });

    const controller = createOwnScreenChromeController({
      platform: "darwin",
      lang: () => "ko",
      pageSlots,
      getConnectionInfo: (id) =>
        id === "home" ? { connectionId: "home", managed: true, origin: HOME_ORIGIN } : null,
      fetchManagedConsole: async () => new Response("{}", { status: 200 }),
      createRemoteFetch: () => (async () => new Response("{}", { status: 404 })) as typeof fetch,
      getWindowMetrics: () => ({ zoom: 1, cutouts: null }),
      emitHostRequest: () => {},
      emitAttachment: () => {},
      openExternal: () => {},
    });

    const detachMain = controller.attachMainWindow("main", (_topic, snap) => {
      snapshots.push({ spaceId: snap.spaceId });
    });

    try {
      // 1) Select Commodore space while browser surface is still closed (presentation === "none").
      controller.handleSelectSpace(HOME_SURFACE, TARGET_SPACE);
      expect(snapshots).toHaveLength(0);

      // 2) Open browser column and receive managed chrome snapshot containing that Commodore space.
      pageSlots.attach(
        { connectionId: "home", surfaceId: "global", bounds: { x: 0, y: 0, width: 600, height: 500 } },
        { sender: {}, role: "main", windowId: "main", surface: null },
      );
      controller.syncSurfacePresentation(HOME_SURFACE);
      controller.applyManagedSurface(
        HOME_SURFACE,
        { id: "surf-1", browserId: "global", mode: "pane" },
        makeChrome({
          spaces: [
            { id: "default", kind: "default", label: "기본", driving: false, agentTabIds: [], viewportPreset: "responsive" },
            { id: TARGET_SPACE, kind: "commodore", label: "Beta", driving: false, agentTabIds: [], viewportPreset: "responsive" },
          ],
          tabs: [],
          activeTabId: null,
        }),
        HOME_ORIGIN,
      );

      expect(snapshots.at(-1)?.spaceId).toBe(TARGET_SPACE);
    } finally {
      detachMain();
      controller.dispose();
    }
  });
});
