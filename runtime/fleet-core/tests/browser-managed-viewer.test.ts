import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";

import { DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_BROWSER_PATH, DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS } from "@fleet-console/protocol/desktop";
import { browserSurfaceMode } from "../core/host/shell/desktop-contract.js";
import { DesktopEngine } from "../features/browser/host/desktop-engine.js";
import { createBrowserDesktopRouter } from "../features/browser/host/desktop-routes.js";
import { BrowserPolicyError, BrowserService } from "../features/browser/host/service.js";
import { createBrowserRouter } from "../features/browser/host/routes.js";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";

describe("managed desktop browser engine", () => {
  it("keeps tabs when another host is proposed, and keeps a view watched while any viewer holds a ticket", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    engine.relay("manager", { hello: { product: "Chrome/1", userAgent: "Mozilla/5.0", hostLabel: "studio", platform: "darwin", accessPath: "loopback" } });
    expect(engine.executionHello()).toMatchObject({ hostLabel: "studio", platform: "darwin", accessPath: "loopback" });
    const context = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const creating = engine.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId });
    const viewId = engine.snapshot().views[0]!.id;
    engine.relay("manager", { attached: [viewId] });
    expect((await creating).targetId).toBe(viewId);

    expect(engine.setHost("remote-session")).toBe(false);
    expect(engine.currentHost).toBe("manager");
    expect(engine.snapshot().views).toHaveLength(1);

    const release = engine.acquireWatch(viewId);
    expect(engine.snapshot().watchedViewIds).toEqual([viewId]);
    // 시청 화질은 watch 요청이 정하고 스냅샷으로 실행 측에 실린다(로컬 표시와 무관).
    expect(engine.snapshot().viewerCapture).toBe("balanced");
    const highQuality = engine.acquireWatch(viewId, { quality: "high" });
    expect(engine.snapshot().viewerCapture).toBe("high");
    highQuality();
    release();
    expect(engine.snapshot().watchedViewIds).toEqual([]);

    // 한 시청이 끝나도 다른 시청의 티켓은 남는다.
    const releaseA = engine.acquireWatch(viewId);
    const releaseB = engine.acquireWatch(viewId);
    releaseA();
    expect(engine.snapshot().watchedViewIds).toEqual([viewId]);
    releaseB();
    expect(engine.snapshot().watchedViewIds).toEqual([]);

    engine.acquireWatch(viewId);
    const closed = vi.fn();
    engine.onViewClosed(viewId, closed);
    engine.send("Target.closeTarget", { targetId: viewId });
    expect(closed).toHaveBeenCalledTimes(1);
    expect(engine.snapshot().watchedViewIds).toEqual([]);
  });
});

describe("managed desktop browser routes", () => {
  it("admits only the managing desktop on loopback and rejects viewer writes", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    let connected = false;
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: connected,
        reason: connected ? null : "desktop_required",
        host: connected ? "manager" : null,
        executionHost: connected
          ? { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" }
          : { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });
    let gate: "ok" | "missing" | "forbidden" = "missing";
    let loopback = true;
    const seen: { status?: number; body?: unknown } = {};
    const desktop = createBrowserDesktopRouter({
      desktopEngine: engine,
      browserService: service,
      desktopBrowserSseSubscribers: new Map(),
      isLoopbackListener: () => loopback,
      managerGate: () => gate,
      readJsonBody: async () => null,
      writeJson: (_res, status, body) => { seen.status = status; seen.body = body; },
      writeNoContent: (res) => { seen.status = 204; res.end(); },
      withSecurityHeaders: (headers) => headers,
      encodeSseData: () => "",
    });
    const call = (pathname: string, headers: Record<string, string | undefined> = {}, method = "GET") => desktop({
      req: request(method, headers),
      res: { end() {}, writeHead() { return this; }, write() { return true; }, on() { return this; }, writableEnded: false, destroyed: false } as unknown as ServerResponse,
      pathname,
    });

    loopback = false;
    await call(DESKTOP_BROWSER_PATH);
    expect(seen).toMatchObject({ status: 404 });
    loopback = true;
    gate = "missing";
    await call(DESKTOP_BROWSER_PATH);
    expect(seen).toMatchObject({ status: 401 });
    gate = "forbidden";
    await call(DESKTOP_BROWSER_PATH, { [DESKTOP_BROWSER_OWNER_HEADER]: "other", "sec-fetch-site": "cross-site" });
    expect(seen).toMatchObject({ status: 403 });
    gate = "ok";
    await call(DESKTOP_BROWSER_PATH);
    expect(seen.status).toBe(200);
    expect(engine.currentHost).toBe("manager");
    engine.subscriberOpened("manager");

    const context = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const creating = engine.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId });
    const viewId = engine.snapshot().views[0]!.id;
    engine.relay("manager", { attached: [viewId] });
    await creating;

    let native = false;
    const browser = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => true,
      surfaceMode: () => native ? "native" : "viewer",
      isNativeBrowserWrite: () => native,
      isManagingDesktopProcess: () => false,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => true,
      isSameOriginConsoleRead: () => true,
      writeJson: (_res, status, body) => { seen.status = status; seen.body = body; },
      readJsonBody: async <T,>() => ({ action: "create" }) as T,
      readUrl: () => new URL("http://127.0.0.1/api/v1/browser"),
      withSecurityHeaders: (headers) => headers,
    });
    await browser({ req: request("POST"), res: { setHeader() {} } as unknown as ServerResponse, pathname: "/api/v1/browser/objectives/global/tabs" });
    expect(seen).toMatchObject({ status: 403, body: { error: "browser_viewer_read_only" } });
    expect(engine.snapshot().views).toHaveLength(1);
    native = true;
    connected = true;
    service.reconcile();
    expect(engine.snapshot().views).toHaveLength(1);
    expect(engine.currentHost).toBe("manager");
  });
});

describe("remote desktop browser control", () => {
  it("classifies only a non-loopback desktop with the remote-control flag as remote", () => {
    expect(browserSurfaceMode({ loopback: true, desktopShell: true, managingShellProven: true, remoteControl: true })).toBe("native");
    expect(browserSurfaceMode({ loopback: false, desktopShell: true, managingShellProven: false, remoteControl: true })).toBe("remote");
    expect(browserSurfaceMode({ loopback: false, desktopShell: true, managingShellProven: false })).toBe("viewer");
    expect(browserSurfaceMode({ loopback: false, desktopShell: false, managingShellProven: false, remoteControl: true })).toBe("viewer");
  });

  it("opens objective control writes for a remote desktop and keeps vault and import routes closed", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: false, reason: "desktop_required", host: null, executionHost: { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null } }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });
    let remote = false;
    const seen: { status?: number; body?: unknown } = {};
    const browser = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => true,
      surfaceMode: () => remote ? "remote" : "viewer",
      isNativeBrowserWrite: () => false,
      isRemoteBrowserControl: () => remote,
      isManagingDesktopProcess: () => false,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => false,
      isSameOriginConsoleRead: () => true,
      writeJson: (_res, status, body) => { seen.status = status; seen.body = body; },
      readJsonBody: async <T,>() => ({ url: "https://example.com", action: "take", spaceId: "default" }) as T,
      readUrl: () => new URL("http://127.0.0.1/api/v1/browser/passwords"),
      withSecurityHeaders: (headers) => headers,
    });
    const call = (pathname: string, method = "POST") => browser({
      req: request(method),
      res: { setHeader() {}, writeHead() { return this; }, end() {} } as unknown as ServerResponse,
      pathname,
    });

    await call("/api/v1/browser/objectives/global/navigate");
    expect(seen).toMatchObject({ status: 403, body: { error: "browser_viewer_read_only" } });
    remote = true;
    await call("/api/v1/browser/objectives/global/navigate");
    expect(seen.status).toBe(409);
    expect(seen.body).toMatchObject({ error: "browser_unavailable" });
    await call("/api/v1/browser/import-sources", "GET");
    expect(seen).toMatchObject({ status: 403, body: { error: "browser_viewer_read_only" } });
    await call("/api/v1/browser/suggestion-settings", "POST");
    expect(seen).toMatchObject({ status: 403, body: { error: "browser_viewer_read_only" } });
    await call("/api/v1/browser/passwords", "POST");
    expect(seen).toMatchObject({ status: 403, body: { error: "browser_viewer_read_only" } });

    const popup = { id: "popup-1", tabId: "tab-1", multiple: false, rect: { x: 1, y: 2, width: 3, height: 4 }, options: [{ index: 0, label: "A", value: "a", disabled: false, selected: true }] };
    service.noteRemotePrompts({ selectPopup: popup });
    const snapshot = service.viewerSnapshot(BROWSER_GLOBAL_ID, { remoteControl: true });
    expect(snapshot.remoteControl).toBe(true);
    expect(snapshot.selectPopup).toEqual(popup);
    expect(snapshot.chrome?.spaces.some((space) => space.control === "agent")).toBe(true);
    expect(service.viewerSnapshot(BROWSER_GLOBAL_ID).remoteControl).toBeUndefined();
  });

  it("blocks human input while an agent drives the tab and allows it after take", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: true,
        reason: null,
        host: "manager",
        executionHost: { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });
    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const candidate of snap.views) engine.relay("manager", { attached: [candidate.id], sizes: [{ viewId: candidate.id, width: 800, height: 600, scale: 1 }] });
      for (const cmd of snap.commands) engine.relay("manager", { results: [{ id: cmd.id, result: cmd.method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [{ url: "about:blank" }] } : {} }] });
    }, 5);
    let tabId = "";
    const caller = { participantId: "agent-1", spaceId: "default", ownerId: "agent-1" };
    try {
      tabId = (await service.agentCall(BROWSER_GLOBAL_ID, undefined, () => service.createTab(BROWSER_GLOBAL_ID, "about:blank", "agent", { caller }), caller)).id;
    } finally { clearInterval(autoRelay); }
    const batch = { tabId, events: [{ kind: "focus" as const, focused: true }] };
    await expect(service.dispatchRemoteInput(BROWSER_GLOBAL_ID, batch)).rejects.toBeInstanceOf(BrowserPolicyError);
    await expect(service.dispatchRemoteInput(BROWSER_GLOBAL_ID, batch)).rejects.toMatchObject({ code: "browser_agent_in_control" });
    const delivered: string[] = [];
    service.setRemoteInputRelay(async (input) => { delivered.push(input.tabId); });
    expect(service.setControl(BROWSER_GLOBAL_ID, "default", "take")).toBe("user");
    await service.dispatchRemoteInput(BROWSER_GLOBAL_ID, batch);
    expect(delivered).toEqual([tabId]);
    expect(service.setControl(BROWSER_GLOBAL_ID, "default", "return")).toBe("agent");
    await expect(service.dispatchRemoteInput(BROWSER_GLOBAL_ID, batch)).rejects.toMatchObject({ code: "browser_agent_in_control" });
    expect(delivered).toEqual([tabId]);

    // When another participant owns an idle tab while agent-1 is active on tabId, remote human input is allowed on the idle tab.
    const callerB = { participantId: "agent-2", spaceId: "default", ownerId: "agent-2" };
    const autoRelay2 = setInterval(() => {
      const snap = engine.snapshot();
      for (const candidate of snap.views) engine.relay("manager", { attached: [candidate.id], sizes: [{ viewId: candidate.id, width: 800, height: 600, scale: 1 }] });
      for (const cmd of snap.commands) engine.relay("manager", { results: [{ id: cmd.id, result: cmd.method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [{ url: "about:blank" }] } : {} }] });
    }, 5);
    let idleTabId = "";
    try {
      idleTabId = (await service.agentCall(BROWSER_GLOBAL_ID, undefined, () => service.createTab(BROWSER_GLOBAL_ID, "about:blank", "agent", { caller: callerB }), callerB)).id;
    } finally { clearInterval(autoRelay2); }
    const tokA = service.beginActiveAction(BROWSER_GLOBAL_ID, caller, "wait_for", tabId, "wait");
    try {
      await expect(service.dispatchRemoteInput(BROWSER_GLOBAL_ID, batch)).rejects.toMatchObject({ code: "browser_agent_in_control" });
      await service.dispatchRemoteInput(BROWSER_GLOBAL_ID, { tabId: idleTabId, events: [{ kind: "focus" as const, focused: true }] });
      expect(delivered).toEqual([tabId, idleTabId]);
    } finally {
      service.endActiveAction(BROWSER_GLOBAL_ID, caller, tokA);
    }
  });

  it("keeps remote uploaded files staged until navigation, re-pick, control return, or tab close", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: true,
        reason: null,
        host: "manager",
        executionHost: { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });
    const cleanups: string[] = [];
    let stageSeq = 0;
    let currentViewId = "";
    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const candidate of snap.views) {
        currentViewId = candidate.id;
        engine.relay("manager", { attached: [candidate.id], sizes: [{ viewId: candidate.id, width: 800, height: 600, scale: 1 }] });
      }
      for (const cmd of snap.commands) {
        if (cmd.method === "Fleet.stageRemoteFiles") {
          const stagingId = `stage-${++stageSeq}`;
          engine.relay("manager", { results: [{ id: cmd.id, result: { stagingId, paths: [`/tmp/${stagingId}/a.txt`] } }] });
        } else if (cmd.method === "Fleet.cleanupRemoteFiles") {
          cleanups.push(String(cmd.params.stagingId));
          engine.relay("manager", { results: [{ id: cmd.id, result: { cleaned: true } }] });
        } else {
          engine.relay("manager", { results: [{ id: cmd.id, result: cmd.method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [{ url: "https://example.com" }] } : {} }] });
        }
      }
    }, 5);
    try {
      const tab = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com", "user");
      const openChooser = (backendNodeId: number): string => {
        engine.relay("manager", { events: [{ viewId: currentViewId, method: "Page.fileChooserOpened", params: { backendNodeId, mode: "selectSingle" } }] });
        const fc = service.viewerSnapshot(BROWSER_GLOBAL_ID, { remoteControl: true }).fileChooser;
        if (!fc) throw new Error("missing fileChooser");
        return fc.id;
      };
      const file = { name: "a.txt", contentBase64: Buffer.from("hello").toString("base64") };

      // 1) 선택 직후에는 지워지지 않고, 문서 이동 커밋(Page.frameNavigated) 뒤에 정리된다.
      await service.answerFileChooser(BROWSER_GLOBAL_ID, { chooserId: openChooser(10), tabId: tab.id, action: "choose", files: [file] });
      expect(cleanups).toEqual([]);
      engine.relay("manager", { events: [{ viewId: currentViewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/done", loaderId: "l2" } } }] });
      await vi.waitFor(() => { expect(cleanups).toEqual(["stage-1"]); });

      // 2) 같은 입력에 다시 고르면 이전 스테이징(stage-2)만 정리된다.
      await service.answerFileChooser(BROWSER_GLOBAL_ID, { chooserId: openChooser(11), tabId: tab.id, action: "choose", files: [file] });
      await service.answerFileChooser(BROWSER_GLOBAL_ID, { chooserId: openChooser(11), tabId: tab.id, action: "choose", files: [file] });
      await vi.waitFor(() => { expect(cleanups).toEqual(["stage-1", "stage-2"]); });

      // 3) 탭을 닫으면 남은 스테이징(stage-3)이 정리된다.
      await service.closeTab(BROWSER_GLOBAL_ID, tab.id);
      await vi.waitFor(() => { expect(cleanups).toEqual(["stage-1", "stage-2", "stage-3"]); });

      // 4) 에이전트 탭 제어권 반환(return) 시 정리된다.
      const caller = { participantId: "agent-1", spaceId: "default", ownerId: "agent-1" };
      const agentTab = await service.agentCall(BROWSER_GLOBAL_ID, undefined, () => service.createTab(BROWSER_GLOBAL_ID, "https://example.com", "agent", { caller }), caller);
      service.setControl(BROWSER_GLOBAL_ID, "default", "take");
      await service.answerFileChooser(BROWSER_GLOBAL_ID, { chooserId: openChooser(12), tabId: agentTab.id, action: "choose", files: [file] });
      expect(cleanups).toEqual(["stage-1", "stage-2", "stage-3"]);
      service.setControl(BROWSER_GLOBAL_ID, "default", "return");
      await vi.waitFor(() => { expect(cleanups).toEqual(["stage-1", "stage-2", "stage-3", "stage-4"]); });

      // 5) 핸드오프 요청 참가자를 개별 중지(stop + participantId)해 제어권이 해제될 때도 정리된다.
      const handoffAbort = new AbortController();
      const handoffPending = service.handoff(BROWSER_GLOBAL_ID, caller, { action: "request", reason: "Upload document", timeoutMs: 30_000 }, handoffAbort.signal);
      await service.answerFileChooser(BROWSER_GLOBAL_ID, { chooserId: openChooser(13), tabId: agentTab.id, action: "choose", files: [file] });
      expect(cleanups).toEqual(["stage-1", "stage-2", "stage-3", "stage-4"]);
      service.setControl(BROWSER_GLOBAL_ID, "default", "stop", undefined, undefined, caller.participantId);
      await handoffPending;
      await vi.waitFor(() => { expect(cleanups).toEqual(["stage-1", "stage-2", "stage-3", "stage-4", "stage-5"]); });
    } finally {
      clearInterval(autoRelay);
    }
  });

  it("serializes per-tab remote input across async select probes and coalesces stalled stream frames", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: true,
        reason: null,
        host: "manager",
        executionHost: { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });
    const dispatchedEvents: string[] = [];
    let holdProbe = false;
    const heldIds = new Set<number>();
    let releaseProbe!: () => void;
    const probePending = new Promise<void>((resolve) => { releaseProbe = resolve; });
    let currentViewId = "";
    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const candidate of snap.views) {
        currentViewId = candidate.id;
        engine.relay("manager", { attached: [candidate.id], sizes: [{ viewId: candidate.id, width: 800, height: 600, scale: 1 }] });
      }
      for (const cmd of snap.commands) {
        if (holdProbe && cmd.method === "Runtime.evaluate") {
          if (!heldIds.has(cmd.id)) {
            heldIds.add(cmd.id);
            void probePending.then(() => engine.relay("manager", { results: [{ id: cmd.id, result: { result: {} } }] }));
          }
        } else if (cmd.method === "Input.dispatchMouseEvent") {
          dispatchedEvents.push(String(cmd.params.type));
          engine.relay("manager", { results: [{ id: cmd.id, result: {} }] });
        } else {
          engine.relay("manager", { results: [{ id: cmd.id, result: cmd.method === "Page.getNavigationHistory" ? { currentIndex: 0, entries: [{ url: "https://example.com" }] } : {} }] });
        }
      }
    }, 5);
    try {
      const tab = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com", "user");
      holdProbe = true;
      const downCall = service.dispatchRemoteInput(BROWSER_GLOBAL_ID, {
        tabId: tab.id,
        seq: 1,
        events: [{ kind: "mouse", type: "down", x: 10, y: 10, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
      });
      await vi.waitFor(() => { if (!engine.snapshot().commands.some((c) => c.method === "Runtime.evaluate")) throw new Error("waiting"); });
      const upCall = service.dispatchRemoteInput(BROWSER_GLOBAL_ID, {
        tabId: tab.id,
        seq: 2,
        events: [{ kind: "mouse", type: "up", x: 10, y: 10, button: "left", modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      // down 의 select 프로브가 끝나기 전에는 up 이 먼저 닿지 않는다.
      expect(dispatchedEvents).toEqual([]);
      releaseProbe();
      await Promise.all([downCall, upCall]);
      expect(dispatchedEvents).toEqual(["mousePressed", "mouseReleased"]);
    } finally {
      clearInterval(autoRelay);
    }
  });
});

describe("browser tab presence epoch and fail-closed mask", () => {
  it("gates canViewPresenceTab by live tab/epoch/availability and invalidates targets on navigation, close, and dispose", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    let connected = true;
    const invalidated: string[] = [];
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: connected,
        reason: connected ? null : "desktop_required",
        host: connected ? "manager" : null,
        executionHost: connected
          ? { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" }
          : { managed: false, connected: false, status: "unmanaged", hostLabel: null, platform: null, accessPath: null },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
      onPresenceTargetInvalidated: (target) => { invalidated.push(target); },
    });

    const viewUrls = new Map<string, string>();
    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const view of snap.views) {
        engine.relay("manager", { attached: [view.id], sizes: [{ viewId: view.id, width: 1000, height: 800, scale: 1 }] });
      }
      for (const cmd of snap.commands) {
        if (cmd.method === "Page.getNavigationHistory") {
          const url = (cmd.viewId && viewUrls.get(cmd.viewId)) || "about:blank";
          engine.relay("manager", { results: [{ id: cmd.id, result: { currentIndex: 0, entries: [{ url, title: "Test" }] } }] });
        } else if (cmd.method === "Page.createIsolatedWorld") {
          engine.relay("manager", { results: [{ id: cmd.id, result: { executionContextId: 7 } }] });
        } else if (cmd.method === "Runtime.evaluate") {
          engine.relay("manager", { results: [{ id: cmd.id, result: { result: { value: { ok: true, regions: [] } } } }] });
        } else if (cmd.method === "Page.navigate") {
          engine.relay("manager", {
            results: [{ id: cmd.id, result: {} }],
            ...(cmd.viewId ? { events: [{ viewId: cmd.viewId, method: "Page.loadEventFired", params: {} }] } : {}),
          });
        } else {
          engine.relay("manager", { results: [{ id: cmd.id, result: {} }] });
        }
      }
    }, 5);

    try {
      const tab1 = await service.createTab(BROWSER_GLOBAL_ID, "about:blank", "user");
      const view1 = engine.snapshot().views[0]!.id;
      const epoch0 = tab1.pageEpoch ?? 0;

      expect(service.canViewPresenceTab(tab1.id, epoch0)).toBe(true);
      expect(service.canViewPresenceTab(tab1.id, epoch0 + 1)).toBe(false);
      expect(service.canViewPresenceTab("missing-tab", 0)).toBe(false);
      connected = false;
      expect(service.canViewPresenceTab(tab1.id, epoch0)).toBe(false);
      connected = true;

      // Main-frame navigation advances pageEpoch and invalidates previous epoch
      viewUrls.set(view1, "https://example.com/a");
      engine.relay("manager", {
        events: [{ viewId: view1, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/a", loaderId: "l1" } } }],
      });
      const epoch1 = service.state(BROWSER_GLOBAL_ID).tabs.find((t) => t.id === tab1.id)!.pageEpoch!;
      expect(epoch1).toBe(epoch0 + 1);
      expect(invalidated).toContain(`tab:${tab1.id}:${epoch0}`);
      expect(service.canViewPresenceTab(tab1.id, epoch0)).toBe(false);
      expect(service.canViewPresenceTab(tab1.id, epoch1)).toBe(true);

      // Same-document navigation advances pageEpoch and invalidates previous epoch
      viewUrls.set(view1, "https://example.com/a#section");
      engine.relay("manager", {
        events: [{ viewId: view1, method: "Page.navigatedWithinDocument", params: { frameId: "main", url: "https://example.com/a#section" } }],
      });
      const epoch2 = service.state(BROWSER_GLOBAL_ID).tabs.find((t) => t.id === tab1.id)!.pageEpoch!;
      expect(epoch2).toBe(epoch1 + 1);
      expect(invalidated).toContain(`tab:${tab1.id}:${epoch1}`);

      // Tab close invalidates current epoch
      await service.closeTab(BROWSER_GLOBAL_ID, tab1.id);
      expect(invalidated).toContain(`tab:${tab1.id}:${epoch2}`);
      expect(service.canViewPresenceTab(tab1.id, epoch2)).toBe(false);

      // Engine dispose invalidates all live tabs
      const tab2 = await service.createTab(BROWSER_GLOBAL_ID, "about:blank", "user");
      const tab2Epoch = tab2.pageEpoch ?? 0;
      await service.dispose();
      expect(invalidated).toContain(`tab:${tab2.id}:${tab2Epoch}`);
    } finally {
      clearInterval(autoRelay);
    }
  });

  it("enforces fail-closed presenceMask across unknown, blocked, ready, wheel, overflow, error, and stale epochs", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: true,
        reason: null,
        host: "manager",
        executionHost: { managed: true, connected: true, status: "connected", hostLabel: "studio", platform: "darwin", accessPath: "loopback" },
      }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });

    const sampleRegions = [
      { x: 0.1, y: 0.2, width: 0.3, height: 0.05 }, // sensitive input
      { x: 0.5, y: 0.5, width: 0.4, height: 0.3 },  // cross-origin iframe
    ];
    let probeMode: "ready" | "overflow" | "error" | "hold" = "ready";
    let releaseHeldProbe: (() => void) | null = null;
    const heldCmdIds = new Set<number>();
    const viewUrls = new Map<string, string>();
    const autoRelay = setInterval(() => {
      const snap = engine.snapshot();
      for (const view of snap.views) {
        engine.relay("manager", { attached: [view.id], sizes: [{ viewId: view.id, width: 1000, height: 800, scale: 1 }] });
      }
      for (const cmd of snap.commands) {
        if (cmd.method === "Page.getNavigationHistory") {
          const url = (cmd.viewId && viewUrls.get(cmd.viewId)) || "about:blank";
          engine.relay("manager", { results: [{ id: cmd.id, result: { currentIndex: 0, entries: [{ url, title: "App" }] } }] });
        } else if (cmd.method === "Page.createIsolatedWorld") {
          engine.relay("manager", { results: [{ id: cmd.id, result: { executionContextId: 11 } }] });
        } else if (cmd.method === "Runtime.evaluate") {
          const expr = String(cmd.params?.expression ?? "");
          if (!expr.includes("MAX_REGIONS")) {
            engine.relay("manager", { results: [{ id: cmd.id, result: { result: { value: null } } }] });
            continue;
          }
          if (probeMode === "hold") {
            if (!heldCmdIds.has(cmd.id)) {
              heldCmdIds.add(cmd.id);
              const cmdId = cmd.id;
              releaseHeldProbe = () => {
                engine.relay("manager", { results: [{ id: cmdId, result: { result: { value: { ok: true, regions: sampleRegions } } } }] });
              };
            }
          } else if (probeMode === "overflow") {
            const tooMany = Array.from({ length: DESKTOP_BROWSER_PRESENCE_MASK_MAX_REGIONS + 1 }, (_, i) => ({
              x: (i % 8) * 0.1,
              y: Math.floor(i / 8) * 0.1,
              width: 0.05,
              height: 0.05,
            }));
            engine.relay("manager", { results: [{ id: cmd.id, result: { result: { value: { ok: true, regions: tooMany } } } }] });
          } else if (probeMode === "error") {
            engine.relay("manager", { results: [{ id: cmd.id, result: { exceptionDetails: { text: "probe failed" } } }] });
          } else {
            engine.relay("manager", { results: [{ id: cmd.id, result: { result: { value: { ok: true, regions: sampleRegions } } } }] });
          }
        } else if (cmd.method === "Page.navigate") {
          engine.relay("manager", {
            results: [{ id: cmd.id, result: {} }],
            ...(cmd.viewId ? { events: [{ viewId: cmd.viewId, method: "Page.loadEventFired", params: {} }] } : {}),
          });
        } else {
          engine.relay("manager", { results: [{ id: cmd.id, result: {} }] });
        }
      }
    }, 5);

    const getTab = (tabId: string) => service.state(BROWSER_GLOBAL_ID).tabs.find((t) => t.id === tabId)!;

    try {
      const created = await service.createTab(BROWSER_GLOBAL_ID, "about:blank", "user");
      const viewId = engine.snapshot().views[0]!.id;
      expect(created.presenceMask).toEqual({ pageEpoch: 0, state: "unknown", regions: [] });

      // Loading and sensitive/non-inspectable URLs are immediately blocked
      engine.relay("manager", { events: [{ viewId, method: "Page.frameStartedLoading", params: { frameId: "main" } }] });
      expect(getTab(created.id).presenceMask?.state).toBe("blocked");

      viewUrls.set(viewId, "https://example.com/login");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/login", loaderId: "l1" } } },
          { viewId, method: "Page.loadEventFired", params: {} },
        ],
      });
      expect(getTab(created.id).presenceMask?.state).toBe("blocked");

      viewUrls.set(viewId, "chrome://settings");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "chrome://settings", loaderId: "l2" } } },
          { viewId, method: "Page.loadEventFired", params: {} },
        ],
      });
      expect(getTab(created.id).presenceMask?.state).toBe("blocked");

      // Normal page transitions unknown -> ready with normalized regions
      viewUrls.set(viewId, "https://example.com/app");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/app", loaderId: "l3" } } },
          { viewId, method: "Page.loadEventFired", params: {} },
        ],
      });
      await vi.waitFor(() => {
        expect(getTab(created.id).presenceMask).toEqual({
          pageEpoch: getTab(created.id).pageEpoch,
          state: "ready",
          regions: sampleRegions,
        });
      });

      // Dialog blocks immediately and restores on close
      engine.relay("manager", {
        events: [{ viewId, method: "Page.javascriptDialogOpening", params: { type: "alert", message: "confirm" } }],
      });
      expect(getTab(created.id).presenceMask?.state).toBe("blocked");
      engine.relay("manager", {
        events: [{ viewId, method: "Page.javascriptDialogClosed", params: { result: true } }],
      });
      expect(getTab(created.id).presenceMask?.state).toBe("ready");

      // Remote password prompt blocks immediately and restores when cleared
      service.noteRemotePrompts({
        passwordPrompt: { id: "pw-1", tabId: viewId, kind: "save-prompt", origin: "https://example.com", username: "a@b.c", mode: "save" },
      });
      expect(getTab(created.id).presenceMask?.state).toBe("blocked");
      service.noteRemotePrompts({ passwordPrompt: null });
      expect(getTab(created.id).presenceMask?.state).toBe("ready");

      // Login handoff blocks immediately and restores when control returns
      const ac = new AbortController();
      const handoffPromise = service.handoff(
        BROWSER_GLOBAL_ID,
        { participantId: "agent-1", spaceId: created.spaceId, ownerId: "agent-1" },
        { action: "request", kind: "login", reason: "Sign in to continue", timeoutMs: 5_000 },
        ac.signal,
      );
      await vi.waitFor(() => {
        expect(getTab(created.id).presenceMask?.state).toBe("blocked");
      });
      service.setControl(BROWSER_GLOBAL_ID, created.spaceId, "return", undefined, "completed");
      await handoffPromise;
      expect(getTab(created.id).presenceMask?.state).toBe("ready");

      // Wheel input immediately drops mask to unknown, then re-probes to ready
      service.setRemoteInputRelay(async () => {});
      await service.dispatchRemoteInput(BROWSER_GLOBAL_ID, {
        tabId: created.id,
        seq: 1,
        events: [{ kind: "mouse", type: "wheel", x: 100, y: 100, deltaX: 0, deltaY: 120, modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
      });
      expect(getTab(created.id).presenceMask?.state).toBe("unknown");
      await vi.waitFor(() => {
        expect(getTab(created.id).presenceMask?.state).toBe("ready");
      });

      // Region overflow (> 64) fails closed to unknown
      probeMode = "overflow";
      await service.dispatchRemoteInput(BROWSER_GLOBAL_ID, {
        tabId: created.id,
        seq: 2,
        events: [{ kind: "mouse", type: "wheel", x: 100, y: 100, deltaX: 0, deltaY: 60, modifiers: { alt: false, ctrl: false, meta: false, shift: false } }],
      });
      await vi.waitFor(() => {
        expect(getTab(created.id).presenceMask).toEqual({
          pageEpoch: getTab(created.id).pageEpoch,
          state: "unknown",
          regions: [],
        });
      });

      // Probe error fails closed to unknown
      probeMode = "error";
      viewUrls.set(viewId, "https://example.com/err");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/err", loaderId: "l4" } } },
          { viewId, method: "Page.loadEventFired", params: {} },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(getTab(created.id).presenceMask).toEqual({
        pageEpoch: getTab(created.id).pageEpoch,
        state: "unknown",
        regions: [],
      });

      // Stale epoch result is discarded when navigation happens during in-flight probe
      probeMode = "hold";
      releaseHeldProbe = null;
      viewUrls.set(viewId, "https://example.com/slow");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/slow", loaderId: "l5" } } },
          { viewId, method: "Page.loadEventFired", params: {} },
        ],
      });
      await vi.waitFor(() => {
        if (!releaseHeldProbe) throw new Error("waiting for in-flight probe");
      });
      // Navigate to a newer epoch before the held probe finishes
      viewUrls.set(viewId, "https://example.com/newer");
      engine.relay("manager", {
        events: [
          { viewId, method: "Page.frameNavigated", params: { frame: { id: "main", url: "https://example.com/newer", loaderId: "l6" } } },
        ],
      });
      const newerEpoch = getTab(created.id).pageEpoch!;
      releaseHeldProbe!();
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(getTab(created.id).presenceMask).toEqual({
        pageEpoch: newerEpoch,
        state: "unknown",
        regions: [],
      });

      await service.dispose();
    } finally {
      clearInterval(autoRelay);
    }
  });
});

function request(method: string, headers: Record<string, string | undefined> = {}, body?: Buffer): IncomingMessage {
  const stream = Readable.from(body ? [body] : []);
  return Object.assign(stream, { method, headers }) as IncomingMessage;
}
