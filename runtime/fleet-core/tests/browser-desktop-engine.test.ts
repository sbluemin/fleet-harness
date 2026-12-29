import http from "node:http";
import { describe, expect, it, vi } from "vitest";
import {
  DESKTOP_BROWSER_CAPABILITIES_HEADER,
  DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY,
  DESKTOP_BROWSER_COMMANDS_EVENT,
  DESKTOP_BROWSER_EVENT,
  DESKTOP_BROWSER_EVENTS_PATH,
  DESKTOP_BROWSER_OPEN_EVENT,
  DESKTOP_BROWSER_OPEN_PATH,
  DESKTOP_BROWSER_PATH,
  DESKTOP_BROWSER_RECORD,
  DESKTOP_BROWSER_RECORD_CAPABILITY,
  DESKTOP_BROWSER_RELAY_PATH,
  DESKTOP_BROWSER_SHELL_VIEW,
  commodoreBrowserSpaceId,
  type DesktopBrowserCommandsDelta,
  type DesktopBrowserRecordParams,
  type DesktopBrowserSnapshot,
  type DesktopRecordReply,
} from "@fleet-console/protocol/desktop";

import { encodeSseData, withSecurityHeaders } from "../core/host/transport/http-infra.js";
import { DesktopEngine } from "../features/browser/host/desktop-engine.js";
import { createBrowserDesktopRouter, createDesktopBrowserSsePublisher, publishDesktopBrowserOpenHandoff, type DesktopBrowserSseSubscriber } from "../features/browser/host/desktop-routes.js";
import { createBrowserRouter } from "../features/browser/host/routes.js";
import { BrowserService, GLOBAL_BROWSER_OWNER_ID } from "../features/browser/host/service.js";

/**
 * 네이티브 뷰 엔진의 수명 계약 — 호스트 셸이 붙어 있는 동안 탭 생성이 뷰 생성·부착으로 풀리고, 세션 명령이 스냅샷으로
 * 나가 relay 로 답을 받으며, 호스트가 아닌 셸의 relay 는 무시되고, 호스트가 바뀌거나 떨어지면 기다리던 모든 것이 실패하고
 * 엔진이 닫힌다. BrowserService 가 꽂히는 유일한 엔진이라 여기서 한 번만 검증한다.
 */
describe("desktop native browser engine", () => {
  it("turns a tab into an attached view, relays session commands, and closes when the shell leaves", async () => {
    const published: DesktopBrowserSnapshot[] = [];
    const engine = new DesktopEngine({ publish: (snapshot) => published.push(snapshot), log: () => {} });
    engine.subscriberOpened("local");
    engine.setHost("local");
    engine.relay("local", { hello: { product: "Chrome/150.0", userAgent: "Mozilla/5.0 Chrome/150.0" } });
    const context = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});

    // 뷰 생성은 셸이 부착을 알릴 때까지 기다린다.
    const creating = engine.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId });
    const pendingView = published.at(-1)?.views[0];
    expect(pendingView?.partition).toBe(context.browserContextId);
    expect(pendingView?.visible).toBe(false);
    // 호스트가 아닌 셸(원격 관전 창)의 relay 는 무시된다 — 그 창에는 이 뷰가 없다.
    engine.subscriberOpened("remote-guest");
    engine.relay("remote-guest", { attached: [pendingView!.id] });
    expect(published.at(-1)?.views[0]?.id).toBe(pendingView!.id);
    engine.relay("local", { attached: [pendingView!.id], sizes: [{ viewId: pendingView!.id, width: 1440, height: 900, scale: 2 }] });
    const { targetId } = await creating;
    expect(targetId).toBe(pendingView!.id);
    // 생성 직후 sizes 가 그 뷰의 실행 크기이고, 0×0 창으로 말하지 않는다.
    expect(engine.viewSize(targetId)).toEqual({ width: 1440, height: 900, scale: 2 });
    await expect(engine.send("Browser.getWindowForTarget", { targetId })).resolves.toMatchObject({ bounds: { width: 1440, height: 900 } });
    engine.bindView(targetId, "op-1");
    const { sessionId } = await engine.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    expect(sessionId).toBe(targetId);

    // 표면이 없으면 표시 탭도 보이지 않는다. 자리와 크기는 셸이 정하므로 Console 은 bounds 를 싣지 않는다.
    await engine.send("Target.activateTarget", { targetId });
    expect(published.at(-1)?.views[0]).toMatchObject({ visible: false });
    expect(published.at(-1)?.views[0]).not.toHaveProperty("bounds");
    // 표면은 한 번에 하나의 브라우저만 갖는다. 열기는 멱등이고 다른 브라우저는 막힌다.
    const lease = engine.openSurface("op-1", "pane");
    expect(engine.openSurface("op-1", "window")).toBe(lease);
    expect(() => engine.openSurface("op-2", "pane")).toThrow("browser_surface_busy");
    expect(published.at(-1)?.views[0]).toMatchObject({ id: targetId, partition: context.browserContextId, visible: true });
    expect(published.at(-1)?.surface).toMatchObject({ id: lease.id, browserId: "op-1", mode: "pane" });
    engine.setChrome({ browserId: "op-1", spaces: [], tabs: [], activeTabId: null, viewport: { preset: "responsive", width: 1, height: 1, setBy: null }, driving: false, profile: null, defaultProfile: null, available: true, reason: null });
    expect(published.at(-1)?.chrome?.browserId).toBe("op-1");
    // 모드·포커스는 현재 표면에만 닿는다. 낡은 id 는 무시된다.
    engine.setSurfaceMode("stale", "window");
    expect(engine.surfaceState()?.mode).toBe("pane");
    engine.setSurfaceMode(lease.id, "window");
    engine.focusSurface("stale");
    engine.focusSurface(lease.id);
    engine.focusSurface(lease.id);
    expect(engine.surfaceState()).toMatchObject({ id: lease.id, mode: "window", focusRequest: 2 });
    // 셸이 표면을 닫았다고 알리면 호스트의 relay 만 받는다. 표면이 닫히면 뷰도 내려가고 크롬은 스냅샷에서 빠진다.
    engine.relay("remote-guest", { surface: { id: lease.id, status: "closed" } });
    expect(engine.surfaceState()?.id).toBe(lease.id);
    engine.relay("local", { surface: { id: lease.id, status: "closed" } });
    expect(engine.surfaceState()).toBeNull();
    expect(published.at(-1)?.views[0]).toMatchObject({ visible: false });
    expect(published.at(-1)?.chrome).toBeNull();
    const evaluating = engine.send<{ result: { value: number } }>("Runtime.evaluate", { expression: "1+1", browserContextId: "stripped" }, sessionId);
    const command = published.at(-1)?.commands[0];
    expect(command).toMatchObject({ viewId: targetId, method: "Runtime.evaluate", params: { expression: "1+1" } });
    engine.relay("local", { results: [{ id: command!.id, result: { result: { value: 2 } } }] });
    await expect(evaluating).resolves.toEqual({ result: { value: 2 } });
    expect(published.at(-1)?.commands).toHaveLength(0);

    // 페이지 이벤트는 뷰 id 를 세션으로 달고 올라온다.
    const events: string[] = [];
    engine.on((event) => events.push(`${event.sessionId}:${event.method}`));
    engine.relay("local", { events: [{ viewId: targetId, method: "Page.frameNavigated", params: { frame: { id: "f" } } }] });
    expect(events).toEqual([`${targetId}:Page.frameNavigated`]);

    // 페이지의 confirm 이 뜨면 렌더러가 멈춘다 — 기다리던 명령은 60초 대신 곧바로 거절되고, 답하기 전의 명령도 거절되며
    // 그 대화상자의 id 를 단 답만 한 번 나간다. 먼저 간 답으로 닫힌 뒤 뜬 다음 대화상자에 같은 id 의 늦은 답이 닿지 않는다.
    const answers = () => published.at(-1)!.commands.filter((entry) => entry.method === "Page.handleJavaScriptDialog");
    const clicking = engine.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 1, y: 1 }, sessionId);
    engine.relay("local", { events: [{ viewId: targetId, method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "Run build?" } }] });
    await expect(clicking).rejects.toThrow();
    const first = engine.viewDialog(targetId)!;
    expect(first).toMatchObject({ type: "confirm", message: "Run build?" });
    await expect(engine.send("Runtime.evaluate", { expression: "1" }, sessionId)).rejects.toThrow();
    expect(published.at(-1)?.commands).toHaveLength(0);
    void engine.send("Page.handleJavaScriptDialog", { accept: true, dialogId: first.id }, sessionId).catch(() => undefined);
    expect(answers()).toHaveLength(1);
    expect(answers()[0]!.params).toEqual({ accept: true });
    await expect(engine.send("Page.handleJavaScriptDialog", { accept: true, dialogId: first.id }, sessionId)).rejects.toThrow();
    engine.relay("local", { results: [{ id: answers()[0]!.id, result: {} }], events: [
      { viewId: targetId, method: "Page.javascriptDialogClosed", params: { result: true } },
      { viewId: targetId, method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "Deploy?" } },
    ] });
    const second = engine.viewDialog(targetId)!;
    expect(second.id).not.toBe(first.id);
    await expect(engine.send("Page.handleJavaScriptDialog", { accept: true, dialogId: first.id }, sessionId)).rejects.toThrow();
    expect(answers()).toHaveLength(0);
    engine.relay("local", { events: [{ viewId: targetId, method: "Page.javascriptDialogClosed", params: { result: false } }] });
    expect(engine.viewDialog(targetId)).toBeNull();

    // 스트림이 잠깐 끊겼다 돌아오면 뷰와 명령은 그대로다 — 절전·순단은 창이 닫힌 것이 아니다.
    vi.useFakeTimers();
    try {
      // 60초 명령 시간 초과(엔진 자체 및 Desktop 릴레이)는 60초 제한과 나눠 기다리라는 안내를 함께 돌려준다.
      const engineTimedOut = engine.send("Runtime.evaluate", { expression: "await new Promise(() => {})" }, sessionId);
      const engineTimeoutExpect = expect(engineTimedOut).rejects.toThrow(/desktop_command_timeout.*60s.*Split long waits/i);
      vi.advanceTimersByTime(60_000);
      await engineTimeoutExpect;
      const relayTimedOut = engine.send("Page.captureScreenshot", {}, sessionId);
      const relayCmd = published.at(-1)?.commands.at(-1);
      engine.relay("local", { results: [{ id: relayCmd!.id, error: "desktop_command_timeout" }] });
      await expect(relayTimedOut).rejects.toThrow(/desktop_command_timeout.*60s.*Split long waits/i);

      const orphaned = engine.send("Runtime.evaluate", { expression: "2" }, sessionId);
      engine.subscriberClosed("local");
      expect(engine.connected).toBe(true);
      vi.advanceTimersByTime(1_000);
      engine.subscriberOpened("local");
      expect(published.at(-1)?.views).toHaveLength(1);
      // 셸이 정말 떠나면(유예 경과) 기다리던 명령은 실패하고 엔진은 닫힌다 — 서비스가 탭을 접는 신호다.
      let closed = false;
      void engine.closed.then(() => { closed = true; });
      engine.subscriberClosed("local");
      vi.advanceTimersByTime(6_000);
      await expect(orphaned).rejects.toThrow(/desktop_browser_disconnected|desktop_view_closed/);
      await Promise.resolve();
      expect(closed).toBe(true);
      expect(engine.connected).toBe(false);
      await expect(engine.send("Runtime.evaluate", {}, sessionId)).rejects.toThrow(/desktop_browser_disconnected/);
    } finally { vi.useRealTimers(); }

    // 제어가 다른 셸로 넘어가도 호스트와 열린 뷰는 그대로다.
    engine.subscriberOpened("local");
    const nextContext = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const recreating = engine.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: nextContext.browserContextId });
    engine.relay("local", { attached: [published.at(-1)!.views[0]!.id] });
    await recreating;
    engine.openSurface("op-1", "pane");
    const kept = published.at(-1)?.views.length ?? 0;
    expect(engine.setHost("remote-guest")).toBe(false);
    expect(engine.currentHost).toBe("local");
    expect(engine.connected).toBe(true);
    expect(published.at(-1)?.views).toHaveLength(kept);
    expect(engine.surfaceState()).not.toBeNull();
  });

  it("negotiates command-delta SSE per subscriber, keeps legacy and multi-client compat, and resyncs pending commands on reconnect", async () => {
    const subscribers = new Map<http.ServerResponse, DesktopBrowserSseSubscriber>();
    const engine: DesktopEngine = new DesktopEngine({
      ...createDesktopBrowserSsePublisher({
        subscribers,
        encodeSseData,
        snapshot: () => engine.snapshot(),
      }),
      log: () => {},
    });

    const router = createBrowserDesktopRouter({
      desktopEngine: engine,
      browserService: { reconcile: () => {} } as never,
      desktopBrowserSseSubscribers: subscribers,
      isLoopbackListener: () => true,
      managerGate: () => "ok",
      readJsonBody: async (req) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        return JSON.parse(Buffer.concat(chunks).toString("utf8"));
      },
      writeJson: (res, status, body) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)); },
      writeNoContent: (res) => { res.writeHead(204); res.end(); },
      withSecurityHeaders,
      encodeSseData,
    });

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (!(await router({ req, res, pathname: url.pathname }))) { res.writeHead(404); res.end(); }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    type ParsedFrame = { readonly event: string; readonly data: unknown };
    const openSse = async (headers: Record<string, string>) => {
      const abort = new AbortController();
      const frames: ParsedFrame[] = [];
      const res = await fetch(`${origin}${DESKTOP_BROWSER_EVENTS_PATH}`, { headers: { Accept: "text/event-stream", ...headers }, signal: abort.signal });
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const pump = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            for (let idx; (idx = buf.indexOf("\n\n")) !== -1;) {
              const raw = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              let ev = "";
              const dataLines: string[] = [];
              for (const line of raw.split("\n")) {
                if (line.startsWith("event:")) ev = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
              }
              if (ev && dataLines.length > 0) frames.push({ event: ev, data: JSON.parse(dataLines.join("\n")) });
            }
          }
        } catch { /* aborted */ }
      })();
      return { frames, close: async () => { abort.abort(); await pump; } };
    };

    const deltaClient = await openSse({ [DESKTOP_BROWSER_CAPABILITIES_HEADER]: DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY });
    const legacyClient = await openSse({});
    try {
      await vi.waitFor(() => {
        expect(deltaClient.frames).toHaveLength(1);
        expect(legacyClient.frames).toHaveLength(1);
      });
      expect(deltaClient.frames[0]!.event).toBe(DESKTOP_BROWSER_EVENT);
      expect(legacyClient.frames[0]!.event).toBe(DESKTOP_BROWSER_EVENT);

      // Prepare one attached view + surface + chrome with base64 favicon.
      const ctx = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
      const creating = engine.send<{ targetId: string }>("Target.createTarget", { browserContextId: ctx.browserContextId, url: "https://a.example" });
      await vi.waitFor(() => expect((deltaClient.frames.at(-1)!.data as DesktopBrowserSnapshot).views).toHaveLength(1));
      const viewId = (deltaClient.frames.at(-1)!.data as DesktopBrowserSnapshot).views[0]!.id;
      await fetch(`${origin}${DESKTOP_BROWSER_RELAY_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attached: [viewId], sizes: [{ viewId, width: 1200, height: 800, scale: 2 }] }),
      });
      await creating;
      engine.bindView(viewId, "global");
      engine.openSurface("global", "pane");
      await engine.send("Target.activateTarget", { targetId: viewId });
      const favicon = `data:image/png;base64,${Buffer.alloc(1024, 7).toString("base64")}`;
      engine.setChrome({
        browserId: "global",
        spaces: [],
        tabs: [{ id: viewId, spaceId: "default", url: "https://a.example", title: "Tab A", favicon, loading: false, canGoBack: false, canGoForward: false }],
        activeTabId: viewId,
        viewport: { preset: "responsive", width: 1200, height: 800, setBy: null },
        driving: false,
        profile: null,
        defaultProfile: null,
        available: true,
        reason: null,
      });
      await vi.waitFor(() => expect((deltaClient.frames.at(-1)!.data as DesktopBrowserSnapshot).chrome?.tabs[0]?.favicon).toBe(favicon));
      await vi.waitFor(() => expect((legacyClient.frames.at(-1)!.data as DesktopBrowserSnapshot).chrome?.tabs[0]?.favicon).toBe(favicon));

      const deltaBase = deltaClient.frames.length;
      const legacyBase = legacyClient.frames.length;

      // Single dispatch + batch dispatchMany: delta client receives only lightweight command deltas in exact order; legacy client receives full snapshots.
      const p1 = engine.send("Runtime.evaluate", { expression: "step-1" }, viewId);
      const p23 = engine.dispatchMany([
        { sessionId: viewId, method: "Runtime.evaluate", params: { expression: "step-2" } },
        { sessionId: viewId, method: "Runtime.evaluate", params: { expression: "step-3" } },
      ]);

      await vi.waitFor(() => expect(deltaClient.frames.length).toBe(deltaBase + 2));
      await vi.waitFor(() => expect(legacyClient.frames.length).toBe(legacyBase + 2));

      const d1 = deltaClient.frames[deltaBase]!;
      const d2 = deltaClient.frames[deltaBase + 1]!;
      expect(d1.event).toBe(DESKTOP_BROWSER_COMMANDS_EVENT);
      expect(d2.event).toBe(DESKTOP_BROWSER_COMMANDS_EVENT);
      expect("views" in (d1.data as Record<string, unknown>)).toBe(false);
      expect("chrome" in (d1.data as Record<string, unknown>)).toBe(false);
      const cmd1 = (d1.data as DesktopBrowserCommandsDelta).commands[0]!;
      const [cmd2, cmd3] = (d2.data as DesktopBrowserCommandsDelta).commands;
      expect([cmd1.params.expression, cmd2!.params.expression, cmd3!.params.expression]).toEqual(["step-1", "step-2", "step-3"]);
      expect(cmd1.id < cmd2!.id && cmd2!.id < cmd3!.id).toBe(true);

      // Legacy client still received full desktop:browser snapshots with views + chrome + pending commands.
      const l2 = legacyClient.frames[legacyBase + 1]!;
      expect(l2.event).toBe(DESKTOP_BROWSER_EVENT);
      expect((l2.data as DesktopBrowserSnapshot).chrome?.tabs[0]?.favicon).toBe(favicon);
      expect((l2.data as DesktopBrowserSnapshot).commands.map((c) => c.id)).toEqual([cmd1.id, cmd2!.id, cmd3!.id]);

      // Completing cmd1 via relay emits 0 frames to delta client, and full snapshot to legacy client.
      await fetch(`${origin}${DESKTOP_BROWSER_RELAY_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ results: [{ id: cmd1.id, result: { ok: 1 } }] }),
      });
      await expect(p1).resolves.toEqual({ ok: 1 });
      await vi.waitFor(() => expect(legacyClient.frames.length).toBe(legacyBase + 3));
      expect((legacyClient.frames[legacyBase + 2]!.data as DesktopBrowserSnapshot).commands.map((c) => c.id)).toEqual([cmd2!.id, cmd3!.id]);
      expect(deltaClient.frames.length).toBe(deltaBase + 2);

      // Reconnect while cmd2 & cmd3 are pending and cmd4 is queued during disconnect: initial snapshot resyncs full state + all pending commands.
      await deltaClient.close();
      const p4 = engine.send("Runtime.evaluate", { expression: "step-4" }, viewId);
      const reconnected = await openSse({ [DESKTOP_BROWSER_CAPABILITIES_HEADER]: DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY });
      try {
        await vi.waitFor(() => expect(reconnected.frames.length).toBeGreaterThanOrEqual(1));
        expect(reconnected.frames[0]!.event).toBe(DESKTOP_BROWSER_EVENT);
        const snap = reconnected.frames[0]!.data as DesktopBrowserSnapshot;
        expect(snap.views.map((v) => v.id)).toEqual([viewId]);
        expect(snap.chrome?.tabs[0]?.favicon).toBe(favicon);
        expect(snap.commands.map((c) => c.params.expression)).toEqual(["step-2", "step-3", "step-4"]);

        const httpSnap = await (await fetch(`${origin}${DESKTOP_BROWSER_PATH}`)).json() as DesktopBrowserSnapshot;
        expect(httpSnap.commands.map((c) => c.params.expression)).toEqual(["step-2", "step-3", "step-4"]);

        await fetch(`${origin}${DESKTOP_BROWSER_RELAY_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            results: [
              { id: cmd2!.id, result: { ok: 2 } },
              { id: cmd3!.id, result: { ok: 3 } },
              { id: snap.commands[2]!.id, result: { ok: 4 } },
            ],
          }),
        });
        await expect(p23).resolves.toEqual([{ ok: 2 }, { ok: 3 }]);
        await expect(p4).resolves.toEqual({ ok: 4 });
      } finally {
        await reconnected.close();
      }
    } finally {
      await deltaClient.close();
      await legacyClient.close();
      for (const [res] of subscribers) res.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("enforces browser recording capability, tab ownership, user control takeover, tab close, and turn end", async () => {
    const recordCommands: Array<{ readonly id: number; readonly params: DesktopBrowserRecordParams }> = [];
    let engine!: DesktopEngine;
    const validReply: DesktopRecordReply = {
      status: "stopped",
      webpBase64: Buffer.from("RIFF0000WEBPVP8Xanimated-webp").toString("base64"),
      width: 320,
      height: 200,
      frames: 4,
      durationMs: 400,
    };
    const handlePublished = (snapshot: DesktopBrowserSnapshot) => {
      for (const view of snapshot.views) {
        if (!engine.viewSize(view.id)) {
          queueMicrotask(() => engine.relay("manager", {
            attached: [view.id],
            sizes: [{ viewId: view.id, width: 1280, height: 800, scale: 2 }],
          }));
        }
      }
      for (const command of snapshot.commands) {
        if (command.viewId === DESKTOP_BROWSER_SHELL_VIEW && command.method === DESKTOP_BROWSER_RECORD) {
          if (recordCommands.some((entry) => entry.id === command.id)) continue;
          const params = command.params as unknown as DesktopBrowserRecordParams;
          recordCommands.push({ id: command.id, params });
          if (params.command.action === "start" && params.command.id === "rec-busy-active") {
            queueMicrotask(() => engine.relay("manager", { results: [{ id: command.id, error: "record_busy_active" }] }));
            continue;
          }
          const reply: DesktopRecordReply = params.command.action === "start"
            ? { status: "started" }
            : params.command.action === "stop"
              ? validReply
              : { status: "cancelled" };
          queueMicrotask(() => engine.relay("manager", { results: [{ id: command.id, result: reply }] }));
          continue;
        }
        queueMicrotask(() => engine.relay("manager", { results: [{ id: command.id, result: {} }] }));
      }
    };
    engine = new DesktopEngine({ publish: handlePublished, log: () => {} });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: engine.connected, reason: engine.connected ? null : "desktop_required", host: "manager" }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
    });

    // Without browser-record capability, canRecord is false and start fails closed.
    engine.setHost("manager");
    engine.subscriberOpened("manager");
    expect(service.canRecord()).toBe(false);

    const spaceA = commodoreBrowserSpaceId("cmd-a");
    const spaceB = commodoreBrowserSpaceId("cmd-b");
    const callerA = { participantId: "member-a", spaceId: spaceA, ownerId: "obj-a" };
    const siblingA = { participantId: "member-a2", spaceId: spaceA, ownerId: "obj-a" };
    const callerB = { participantId: "member-b", spaceId: spaceB, ownerId: "obj-b" };

    const tabA = await service.createTab(GLOBAL_BROWSER_OWNER_ID, null, "agent", { caller: callerA });
    const tabB = await service.createTab(GLOBAL_BROWSER_OWNER_ID, null, "agent", { caller: callerB });
    await expect(service.record(callerA, { command: { action: "start", id: "rec-nocap" }, tabId: tabA.id })).rejects.toMatchObject({ code: "record_unavailable" });

    // Upgrade subscriber with browser-record capability.
    engine.subscriberOpened("manager", { record: true });
    engine.subscriberClosed("manager");
    expect(service.canRecord()).toBe(true);
    expect(DESKTOP_BROWSER_RECORD_CAPABILITY).toBe("browser-record");

    // Foreign space tab is rejected.
    await expect(service.record(callerA, { command: { action: "start", id: "rec-foreign" }, tabId: tabB.id })).rejects.toMatchObject({ code: "browser_space_read_only" });

    // Desktop CDP record errors unwrap the method prefix into BrowserPolicyError codes.
    await expect(service.record(callerA, { command: { action: "start", id: "rec-busy-active" }, tabId: tabA.id })).rejects.toMatchObject({ code: "record_busy_active" });

    // Start + stop happy path on caller-writable tab; sibling cannot stop/cancel caller's recording.
    const started = await service.record(callerA, {
      command: { action: "start", id: "rec-1", region: { x: 10, y: 20, width: 320, height: 200 } },
      tabId: tabA.id,
    });
    expect(started).toEqual({ status: "started", tabId: tabA.id });
    expect(recordCommands.at(-1)?.params).toEqual({
      viewId: service.viewIdOfTab(GLOBAL_BROWSER_OWNER_ID, tabA.id),
      command: { action: "start", id: "rec-1", region: { x: 10, y: 20, width: 320, height: 200 } },
    });
    await expect(service.record(siblingA, { command: { action: "stop", id: "rec-1" } })).rejects.toMatchObject({ code: "browser_space_foreign" });
    await expect(service.record(siblingA, { command: { action: "cancel", id: "rec-1" } })).rejects.toMatchObject({ code: "browser_space_foreign" });
    const stopped = await service.record(callerA, { command: { action: "stop", id: "rec-1" } });
    expect(stopped).toEqual({ ...validReply, tabId: tabA.id });

    // User control takeover cancels active recording immediately and rejects subsequent start/stop.
    await service.record(callerA, { command: { action: "start", id: "rec-take" }, tabId: tabA.id });
    service.setControl(GLOBAL_BROWSER_OWNER_ID, spaceA, "take");
    await vi.waitFor(() => expect(recordCommands.some((c) => c.params.command.action === "cancel" && c.params.command.id === "rec-take")).toBe(true));
    await expect(service.record(callerA, { command: { action: "stop", id: "rec-take" } })).rejects.toMatchObject({ code: "browser_user_in_control" });
    await expect(service.record(callerA, { command: { action: "start", id: "rec-while-user" }, tabId: tabA.id })).rejects.toMatchObject({ code: "browser_user_in_control" });
    service.setControl(GLOBAL_BROWSER_OWNER_ID, spaceA, "return");

    // Turn end cancels active recording immediately.
    await service.record(callerA, { command: { action: "start", id: "rec-turn" }, tabId: tabA.id });
    service.endParticipant(callerA.participantId, "turn");
    await vi.waitFor(() => expect(recordCommands.some((c) => c.params.command.action === "cancel" && c.params.command.id === "rec-turn")).toBe(true));
    await expect(service.record(callerA, { command: { action: "stop", id: "rec-turn" } })).rejects.toMatchObject({ code: "record_not_found" });

    // Closing the recorded tab cancels active recording immediately.
    await service.record(callerA, { command: { action: "start", id: "rec-close" }, tabId: tabA.id });
    await service.closeTab(GLOBAL_BROWSER_OWNER_ID, tabA.id);
    await vi.waitFor(() => expect(recordCommands.some((c) => c.params.command.action === "cancel" && c.params.command.id === "rec-close")).toBe(true));
    await expect(service.record(callerA, { command: { action: "stop", id: "rec-close" } })).rejects.toMatchObject({ code: "record_not_found" });

    await service.dispose();
  });

  it("gates POST /api/v1/browser/open-desktop to loopback + exact origin and relays to the connected managing Desktop SSE stream", async () => {
    const subscribers = new Map<http.ServerResponse, DesktopBrowserSseSubscriber>();
    let engineRef: DesktopEngine | null = null;
    const publisher = createDesktopBrowserSsePublisher({
      subscribers,
      encodeSseData,
      snapshot: () => engineRef!.snapshot(),
    });
    const engine = new DesktopEngine({ ...publisher, log: () => {} });
    engineRef = engine;

    const readJsonBody = async <T>(req: http.IncomingMessage): Promise<T | null> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T; } catch { return null; }
    };
    const writeJson = (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    const desktopRouter = createBrowserDesktopRouter({
      desktopEngine: engine,
      browserService: { reconcile: () => {} } as never,
      desktopBrowserSseSubscribers: subscribers,
      isLoopbackListener: () => true,
      managerGate: () => "ok",
      readJsonBody,
      writeJson,
      writeNoContent: (res) => { res.writeHead(204); res.end(); },
      withSecurityHeaders,
      encodeSseData,
    });

    const browserRouter = createBrowserRouter({
      browserService: {} as never,
      desktopEngine: engine,
      browserMcp: {},
      objectiveRecords: { get: () => null },
      isWriteAdmitted: () => true,
      isLoopbackListener: (req) => req.headers["x-test-remote"] !== "1",
      isExactConsoleOrigin: (req) => req.headers.origin === "http://127.0.0.1:4123",
      isSameOriginConsoleRead: () => true,
      surfaceMode: () => "viewer",
      isNativeBrowserWrite: () => false,
      isManagingDesktopProcess: () => false,
      viewerFrameRead: () => "forbidden",
      openDesktopBrowser: (target) => publishDesktopBrowserOpenHandoff({
        desktopEngine: engine,
        subscribers,
        encodeSseData,
        target,
      }),
      writeJson,
      readJsonBody,
      readUrl: (req) => new URL(req.url ?? "/", "http://127.0.0.1"),
      withSecurityHeaders,
    });

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (await desktopRouter({ req, res, pathname: url.pathname })) return;
      if (await browserRouter({ req, res, pathname: url.pathname })) return;
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const commodoreId = "11111111-2222-3333-4444-555555555555";
    const objectiveId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

    try {
      // Remote listener is rejected with 404.
      const remoteRes = await fetch(`${origin}${DESKTOP_BROWSER_OPEN_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:4123", "x-test-remote": "1" },
        body: JSON.stringify({ commodoreId }),
      });
      expect(remoteRes.status).toBe(404);

      // Missing/foreign origin is rejected with 401.
      const unauthRes = await fetch(`${origin}${DESKTOP_BROWSER_OPEN_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ commodoreId }),
      });
      expect(unauthRes.status).toBe(401);

      // Invalid payload is rejected with 400.
      const badBodyRes = await fetch(`${origin}${DESKTOP_BROWSER_OPEN_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:4123" },
        body: JSON.stringify({ commodoreId: "not-a-uuid", token: "secret" }),
      });
      expect(badBodyRes.status).toBe(400);

      // Disconnected managing Desktop returns 409 desktop_not_connected.
      const disconnectedRes = await fetch(`${origin}${DESKTOP_BROWSER_OPEN_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:4123" },
        body: JSON.stringify({ commodoreId, objectiveId }),
      });
      expect(disconnectedRes.status).toBe(409);
      expect(await disconnectedRes.json()).toEqual({ error: "desktop_not_connected" });

      // Connected managing Desktop receives DESKTOP_BROWSER_OPEN_EVENT over its SSE stream.
      const abort = new AbortController();
      const frames: Array<{ readonly event: string; readonly data: unknown }> = [];
      const sseRes = await fetch(`${origin}${DESKTOP_BROWSER_EVENTS_PATH}`, {
        headers: { Accept: "text/event-stream" },
        signal: abort.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      const pump = (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            for (let idx; (idx = buf.indexOf("\n\n")) !== -1;) {
              const raw = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              let ev = "";
              const dataLines: string[] = [];
              for (const line of raw.split("\n")) {
                if (line.startsWith("event:")) ev = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
              }
              if (ev && dataLines.length > 0) frames.push({ event: ev, data: JSON.parse(dataLines.join("\n")) });
            }
          }
        } catch { /* aborted */ }
      })();

      try {
        await vi.waitFor(() => expect(frames.length).toBeGreaterThanOrEqual(1));
        const okRes = await fetch(`${origin}${DESKTOP_BROWSER_OPEN_PATH}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:4123" },
          body: JSON.stringify({ commodoreId, objectiveId }),
        });
        expect(okRes.status).toBe(204);
        await vi.waitFor(() => {
          expect(frames.some((frame) => frame.event === DESKTOP_BROWSER_OPEN_EVENT)).toBe(true);
        });
        const handoffFrame = frames.find((frame) => frame.event === DESKTOP_BROWSER_OPEN_EVENT)!;
        expect(handoffFrame.data).toEqual({ commodoreId, objectiveId });
      } finally {
        abort.abort();
        await pump;
      }
    } finally {
      server.close();
    }
  });
});
