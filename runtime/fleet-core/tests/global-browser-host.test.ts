import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { sanitizeConsoleSettingsData } from "../features/settings/host/settings-domain.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ClaudeSdk, ClaudeTurn } from "@fleet-console/agent-runtime/claude";
import { createBrowserMcpHost } from "../features/browser/host/mcp.js";
import { createPluginAgentHost } from "../features/execution/host/agent/plugin-agent.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DesktopBrowserRelay, DesktopBrowserSnapshot } from "@fleet-console/protocol/desktop";

import { BrowserHistory } from "../features/browser/host/history.js";
import { DesktopEngine } from "../features/browser/host/desktop-engine.js";
import { BrowserService, GLOBAL_BROWSER_OWNER_ID } from "../features/browser/host/service.js";
import { createBrowserToolSpecs } from "../features/browser/host/tools.js";
import { createBrowserRouter } from "../features/browser/host/routes.js";
import { BROWSER_GLOBAL_ID } from "@fleet-console/protocol/features/browser/shared/browser-id";
import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { DESKTOP_BROWSER_DEFAULT_SPACE_ID, DESKTOP_BROWSER_SHELL_VIEW, DESKTOP_BROWSER_TAB_LIMITS, commodoreBrowserSpaceId } from "@fleet-console/protocol/desktop";
import { DESKTOP_BROWSER_PASSWORDS } from "@fleet-console/protocol/desktop/browser-passwords";

describe("session browser host contract", () => {
  it("sends suggestions only after consent, never sends addresses, and degrades without leaking input", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    engine.subscriberOpened("local");
    engine.setHost("local");
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "local" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    let stored = sanitizeConsoleSettingsData({ version: 1, browser: { defaultProfile: "default" } });
    let body: Record<string, unknown> = { query: "private search terms" };
    let exactOrigin = true;
    const logs: unknown[] = [];
    let result: unknown;
    let status = 0;
    const router = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      suggestionSettings: {
        read: () => ({ enabled: stored.browser?.suggestionsEnabled === true, prompted: stored.browser?.suggestionsPrompted === true }),
        write: (settings) => { stored = sanitizeConsoleSettingsData({ ...stored, browser: { ...stored.browser, suggestionsEnabled: settings.enabled, suggestionsPrompted: settings.prompted } }); },
      },
      logSuggestion: (event) => logs.push(event),
      desktopEngine: engine, surfaceMode: () => "native", isNativeBrowserWrite: () => true, isManagingDesktopProcess: () => false, viewerFrameRead: () => "ok", isLoopbackListener: () => true, isSameOriginConsoleRead: () => true,
      isWriteAdmitted: () => true, isExactConsoleOrigin: () => exactOrigin,
      readJsonBody: async <T>() => body as T,
      writeJson: (_res, code, data) => { status = code; result = data; },
      readUrl: () => new URL("http://localhost"), withSecurityHeaders: (headers) => headers,
    });
    const request = (pathname = "/api/v1/browser/suggest") => router({ req: { method: "POST" } as IncomingMessage, res: { setHeader: () => {} } as unknown as ServerResponse, pathname });
    const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(["private search terms", ["first", "second", "third", "fourth", "fifth", "sixth"]])));
    try {
      await request();
      expect(upstream).not.toHaveBeenCalled();
      expect(result).toEqual({ suggestions: [] });
      expect(logs.at(-1)).toMatchObject({ transmitted: false, reason: "disabled" });
      body = { enabled: true };
      exactOrigin = false;
      await request("/api/v1/browser/suggestion-settings");
      expect(status).toBe(403);
      expect(stored.browser?.suggestionsEnabled).toBeUndefined();
      exactOrigin = true;
      await request("/api/v1/browser/suggestion-settings");
      expect(stored.browser).toEqual({ defaultProfile: "default", suggestionsEnabled: true, suggestionsPrompted: true });
      for (const query of ["https://private", "localhost", "127.0.0.1", "2130706433", "[::1]", "intranet:8080", "internal.example", "/private/file", "see private.example", "private。example"]) {
        body = { query };
        await request();
        expect(result).toEqual({ suggestions: [] });
        expect(logs.at(-1)).toMatchObject({ transmitted: false, reason: "address_like" });
      }
      expect(upstream).not.toHaveBeenCalled();
      body = { query: "private search terms" };
      await request();
      expect(upstream).toHaveBeenCalledTimes(1);
      const [url, options] = upstream.mock.calls[0]!;
      expect(new URL(String(url)).origin).toBe("https://suggestqueries.google.com");
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      expect(result).toEqual({ suggestions: ["first", "second", "third", "fourth", "fifth"] });
      upstream.mockResolvedValueOnce(new Response(JSON.stringify(["query", { malformed: true }])));
      await request();
      expect(result).toEqual({ suggestions: [] });
      expect(logs.at(-1)).toMatchObject({ transmitted: true, reason: "invalid_response" });
      upstream.mockRejectedValueOnce(new Error("private search terms"));
      await request();
      expect(result).toEqual({ suggestions: [] });
      expect(logs.at(-1)).toMatchObject({ transmitted: true, reason: "request_failed" });
      body = { enabled: false };
      await request("/api/v1/browser/suggestion-settings");
      upstream.mockClear();
      body = { query: "private search terms" };
      await request();
      expect(upstream).not.toHaveBeenCalled();
      expect(JSON.stringify(logs)).not.toContain("private");
    } finally { upstream.mockRestore(); }
  });
  it("generalizes viewOwner without fake objectives", async () => {
    const published: DesktopBrowserSnapshot[] = [];
    const engine = new DesktopEngine({ publish: (s) => published.push(s), log: () => {} });
    engine.subscriberOpened("local");
    engine.setHost("local");

    // 뷰 생성 후 viewOwner 는 전역 소유자("global")도 정상 식별하여 자기 Console 탭을 shared 로 닫지 않게 한다.
    const context = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const creating = engine.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId: context.browserContextId });
    const pendingView = published.at(-1)?.views[0];
    expect(pendingView).toBeDefined();
    engine.relay("local", { attached: [pendingView!.id] });
    const { targetId } = await creating;

    engine.bindView(targetId, GLOBAL_BROWSER_OWNER_ID);
    expect(engine.viewOwner(targetId)).toBe("global");
    expect(engine.viewObjective(targetId)).toBe("global");
  });

  it("resolves every caller alias to the same global frame and keeps shortcut origin gates", async () => {
    const published: DesktopBrowserSnapshot[] = [];
    const engine = new DesktopEngine({ publish: (s) => published.push(s), log: () => {} });
    let defaultProfileValue: string | null = null;
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      desktop: engine,
      log: () => {},
      defaultProfile: {
        read: () => defaultProfileValue,
        write: (p) => { defaultProfileValue = p; },
      },
    });

    const objectiveRecords = new Map<string, { id: string; commodoreId: string; payload: Record<string, unknown> }>();
    let exactOrigin = true;
    let writeAdmitted = true;

    const router = createBrowserRouter({
      browserService: service,
      browserMcp: { isSessionOwner: (id) => id === "commodore:c" || id === "plugin-browser:s" },
      objectiveRecords: { get: (id: string) => objectiveRecords.get(id) ?? null },
      browserOwnerOf: (id) => id === "child" ? "root" : id,
      desktopEngine: engine, surfaceMode: () => "native", isNativeBrowserWrite: () => true, isManagingDesktopProcess: () => false, viewerFrameRead: () => "ok", isLoopbackListener: () => true, isSameOriginConsoleRead: () => true,
      isWriteAdmitted: () => writeAdmitted,
      isExactConsoleOrigin: () => exactOrigin,
      writeJson: (res: ServerResponse, status: number, body: unknown) => {
        (res as unknown as { status: number; body: unknown }).status = status;
        (res as unknown as { status: number; body: unknown }).body = body;
      },
      readJsonBody: async <T>() => ({ shortcuts: ["Mod+Shift+KeyB"] }) as T,
      readUrl: (req: IncomingMessage) => new URL((req as unknown as { url: string }).url, "http://localhost:50212"),
      withSecurityHeaders: (h) => h,
    });

    // 삭제된 전역 경로는 Objective 으로 열리지 않는다.
    const stateRes = {} as ServerResponse;
    const handledState = await router({
      req: { method: "GET" } as IncomingMessage,
      res: stateRes,
      pathname: "/api/v1/browser/global/state",
    });
    expect(handledState).toBe(true);
    expect((stateRes as unknown as { status: number }).status).toBe(404);

    // 전역 경로와 문맥별 별칭은 모두 같은 상태를 준다. 어느 스페이스를 띄울지는 셸의 일이라 응답에 실리지 않는다.
    objectiveRecords.set("root", { id: "root", commodoreId: "c", payload: {} });
    objectiveRecords.set("child", { id: "child", commodoreId: "c", payload: {} });
    for (const id of [BROWSER_GLOBAL_ID, "root", "child", "commodore:c", "plugin-browser:s"]) {
      const state = {} as ServerResponse & { status: number; body: Record<string, unknown> };
      await router({ req: { method: "GET" } as IncomingMessage, res: state, pathname: `/api/v1/browser/objectives/${encodeURIComponent(id)}/state` });
      expect(state.status).toBe(200);
      expect(state.body).toEqual({ ...service.state(BROWSER_GLOBAL_ID), surfaceMode: "native" });
      expect(state.body.spaces).toMatchObject([{ id: DESKTOP_BROWSER_DEFAULT_SPACE_ID, kind: "default" }]);
    }
    // 상태 API의 별칭이 프레임 구독 권한으로 이어지지 않는다.
    const capture = vi.spyOn(service, "chatFrame");
    for (const id of [BROWSER_GLOBAL_ID, "root", "child", "plugin-browser:s"]) {
      const res = {} as ServerResponse & { status: number };
      await router({ req: { method: "GET" } as IncomingMessage, res, pathname: `/api/v1/browser/objectives/${encodeURIComponent(id)}/preview-frame` });
      expect(res.status).toBe(404);
    }
    expect(capture).not.toHaveBeenCalled();
    capture.mockRestore();
    writeAdmitted = false;
    const denied = {} as ServerResponse & { status: number };
    await router({ req: { method: "GET" } as IncomingMessage, res: denied, pathname: "/api/v1/browser/objectives/global/state" });
    expect(denied.status).toBe(404);
    writeAdmitted = true;

    // 2. 퇴역한 /api/v1/browser/shortcuts · /api/v1/browser/attach 는 더 이상 열리지 않는다.
    for (const retiredPath of ["/api/v1/browser/shortcuts", "/api/v1/browser/attach"]) {
      const retiredRes = {} as ServerResponse & { status: number };
      const handled = await router({
        req: { method: "POST" } as IncomingMessage,
        res: retiredRes,
        pathname: retiredPath,
      });
      expect(handled).toBe(true);
      expect(retiredRes.status).toBe(404);
    }

    // 3. Origin 게이트 검증: 비인가 Origin 요청 시 403 거부
    exactOrigin = false;
    const forbiddenRes = {} as ServerResponse;
    await router({
      req: { method: "POST" } as IncomingMessage,
      res: forbiddenRes,
      pathname: "/api/v1/browser/objectives/global/surface",
    });
    expect((forbiddenRes as unknown as { status: number }).status).toBe(403);
  });

  it("shares one profile across spaces while preserving agent isolation and scoped teardown", async () => {
    const attached = new Set<string>();
    const answered = new Set<number>();
    const urls = new Map<string, string>();
    // 실제 서비스·DesktopEngine 경로를 통과시키고, 셸의 부착·CDP 응답만 대신한다.
    let historySnapshot: string | null = null;
    const historyWrites: string[] = [];
    let conflictNextHistoryWrite = false;
    let duringCapture: (() => void) | undefined;
    let duringInsertText: (() => void) | undefined;
    const engine = new DesktopEngine({
      publish: (snapshot) => queueMicrotask(() => {
        const attaching = snapshot.views.filter((view) => !attached.has(view.id));
        for (const view of attaching) { attached.add(view.id); urls.set(view.id, view.url); }
        const commands = snapshot.commands.filter((command) => !answered.has(command.id));
        const events: NonNullable<DesktopBrowserRelay["events"]>[number][] = [];
        const results = commands.map((command) => {
          answered.add(command.id);
          let result: Record<string, unknown> = {};
          if (command.method === "Page.navigate") {
            urls.set(command.viewId, String(command.params.url));
            events.push({ viewId: command.viewId, method: "Page.loadEventFired", params: {} });
          } else if (command.method === "Page.getNavigationHistory") {
            result = { currentIndex: 0, entries: [{ url: urls.get(command.viewId) ?? "about:blank", title: "" }] };
          } else if (command.method === "Runtime.evaluate") {
            result = { result: { value: urls.get(command.viewId)?.includes("unrecorded") ? "https://example.com/large-icon.avif" : undefined } };
          } else if (command.method === "Page.captureScreenshot") {
            duringCapture?.();
            result = { data: Buffer.from(command.viewId).toString("base64") };
          } else if (command.method === "Input.insertText") {
            duringInsertText?.();
          } else if (command.method === "Fleet.browserHistory") {
            if (command.params.action === "write" && conflictNextHistoryWrite) {
              conflictNextHistoryWrite = false;
              const newer = JSON.parse(historySnapshot!);
              newer.entries.push({ url: "https://newer.example/retained", title: "Newer revision", visits: 1, lastVisited: Date.now(), iconUrl: null });
              historySnapshot = JSON.stringify(newer);
              return { id: command.id, error: "browser_history_changed" };
            }
            if (command.params.action === "write") { historySnapshot = String(command.params.data); historyWrites.push(String(command.params.browserProfile)); }
            result = { data: historySnapshot, revision: "fixture" };
          } else if (command.method === "Fleet.chromeHistory") {
            result = { entries: [{ url: "https://imported.example/docs", title: "가져온 문서", visits: 5, lastVisited: Date.now() }] };
          } else if (command.method === "Fleet.importChromeCookies") {
            return { id: command.id, error: "chrome_cookies_locked" };
          } else if (command.method === "Fleet.clearBrowserProfile") {
            historySnapshot = null;
          }
          return { id: command.id, result };
        });
        if (attaching.length || results.length) engine.relay("local", { attached: attaching.map((view) => view.id), results, events });
      }),
      log: () => {},
    });
    engine.subscriberOpened("local");
    engine.setHost("local");
    let shared = false;
    const service = new BrowserService({
      enabled: () => true,
      availability: () => shared ? ({ available: false, reason: "shared", host: null }) : ({ available: true, reason: null, host: "local" }),
      objectiveCommodore: (id) => ["objective-a", "objective-b"].includes(id) ? "team" : null,
      actorLabel: (id) => id === "member-a" ? "Neon" : "",
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => "default", write: () => {} },
    });

    const released: string[] = [];
    const browser = createBrowserMcpHost({ service, objectiveRecords: () => [], commodoreExists: () => true, screenshots: { release: (id: string) => released.push(id), cleanup: () => {} } as never });
    try {
      await expect(service.createTab("commodore:old", null, "user")).rejects.toMatchObject({ code: "browser_id_invalid" });
      let foreign = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/foreign", "user");
      expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "example.com/foreign")).toMatchObject([{ url: "https://example.com/foreign" }]);
      // 쿠키 키체인이 막혀도 이력은 독립적으로 저장되고, 로컬 제안 조회는 외부 Suggest에 보내지 않는다.
      expect(await service.importFromChrome(BROWSER_GLOBAL_ID, "Default")).toMatchObject({ history: 1, cookies: 0, cookiesFailed: true, historyFailed: false });
      const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("fixture-icon", { headers: { "Content-Type": "image/png" } }));
      try {
        const entries = await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온");
        expect(entries).toMatchObject([{ url: "https://imported.example/docs", title: "가져온 문서" }]);
        expect(fetcher).not.toHaveBeenCalled();
        expect(await service.historyFavicon(BROWSER_GLOBAL_ID, entries[0]!.id)).toMatchObject({ type: "image/png" });
        expect(historySnapshot).toContain(Buffer.from("fixture-icon").toString("base64"));
        // 같은 영속 프로필은 새 서비스에서도 디스크 adapter를 통해 살아난다.
        const restarted = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "local" }), desktop: engine, log: () => {}, defaultProfile: { read: () => "default", write: () => {} } });
        expect(await restarted.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toEqual(entries);
        expect(await restarted.historyFavicon(BROWSER_GLOBAL_ID, entries[0]!.id)).toMatchObject({ type: "image/png" });
        expect(fetcher).toHaveBeenCalledTimes(1);
        conflictNextHistoryWrite = true;
        await service.createTab(BROWSER_GLOBAL_ID, "https://new-write.example/", "user");
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "newer.example")).toMatchObject([{ title: "Newer revision" }]);
        // 저장 대상이 아닌 URL의 큰 탭 아이콘도 표시한다. snapshot에는 넣지 않는다.
        const largeIcon = new Uint8Array(64 * 1024).fill(42);
        fetcher.mockResolvedValueOnce(new Response(largeIcon, { headers: { "Content-Type": "image/avif" } }));
        const unrecorded = await service.createTab(BROWSER_GLOBAL_ID, "https://user:password@example.com/unrecorded", "user");
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "unrecorded")).toEqual([]);
        expect(await service.favicon(BROWSER_GLOBAL_ID, unrecorded.id)).toEqual({ body: Buffer.from(largeIcon), type: "image/avif" });
        expect(historySnapshot).not.toContain(Buffer.from(largeIcon).toString("base64"));
        await service.setProfile(BROWSER_GLOBAL_ID, null);
        const writesBefore = historyWrites.length;
        await service.importFromChrome(BROWSER_GLOBAL_ID, "Default");
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toHaveLength(1);
        // 임시 프로필도 전역이다. 다른 스페이스가 열려 있어도 같은 이력을 읽는다.
        const temporary = await service.createTab(BROWSER_GLOBAL_ID, null, "user", { spaceId: commodoreBrowserSpaceId("temporary") });
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toHaveLength(1);
        expect(historyWrites).toHaveLength(writesBefore);
        await service.closeTab(BROWSER_GLOBAL_ID, temporary.id);
        const privateTab = await service.createTab(BROWSER_GLOBAL_ID, null, "user");
        await service.closeTab(BROWSER_GLOBAL_ID, privateTab.id);
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toEqual([]);
        await service.importFromChrome(BROWSER_GLOBAL_ID, "Default");
        await service.setProfile(BROWSER_GLOBAL_ID, "default");
        await service.setProfile(BROWSER_GLOBAL_ID, null);
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toEqual([]);
        await service.clearProfile("default");
        expect(historySnapshot).toBeNull();
        expect(await service.historySuggestions(BROWSER_GLOBAL_ID, "가져온")).toEqual([]);
        expect(await service.historyFavicon(BROWSER_GLOBAL_ID, entries[0]!.id)).toBeNull();
      } finally { fetcher.mockRestore(); }

      // 전체 리셋과 첫 생성이 겹쳐도 옛 네이티브 타깃이 되살아나지 않는다.
      const viewsBeforeReset = engine.snapshot().views.map((view) => view.id);
      const interrupted = service.createTab(BROWSER_GLOBAL_ID, null, "agent").catch((error: unknown) => error);
      await service.closeObjective(BROWSER_GLOBAL_ID);
      expect(await interrupted).toMatchObject({ code: "browser_call_interrupted" });
      expect(engine.snapshot().views.map((view) => view.id)).toEqual(viewsBeforeReset);

      // 서로 다른 스페이스의 첫 탭도 같은 임시 파티션에 선다. 한 사령관 스페이스를 함께 쓰는 두 Objective 중 하나를 거둬도 다른 탭은 남는다.
      await service.setProfile(BROWSER_GLOBAL_ID, null);
      const team = commodoreBrowserSpaceId("team");
      const callers = [
        { participantId: "objective-a", spaceId: team, ownerId: "objective-a" },
        { participantId: "objective-b", spaceId: team, ownerId: "objective-b" },
        { participantId: "other", spaceId: commodoreBrowserSpaceId("other"), ownerId: commodoreBrowserSpaceId("other") },
      ];
      const sharedTabs = await Promise.all(callers.map((caller) => service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller })));
      expect(sharedTabs.map((tab) => tab.spaceId)).toEqual([team, team, commodoreBrowserSpaceId("other")]);
      expect(new Set(engine.snapshot().views.map((view) => view.partition)).size).toBe(1);
      expect(engine.snapshot().views.every((view) => view.profile === null && view.objectiveId === BROWSER_GLOBAL_ID)).toBe(true);
      // 사령관·두 목표·같은 목표의 구성원이 각자 대상을 유지한다. 다른 사령관과 단독 목표는 섞이지 않는다.
      const readTab = (caller: typeof callers[number], tabId: string) => service.agentCall(BROWSER_GLOBAL_ID, undefined, async () => {
        service.beginActiveAction(BROWSER_GLOBAL_ID, caller, "read_page", tabId, "read_page");
      }, caller);
      for (const [i, caller] of callers.entries()) await readTab(caller, sharedTabs[i]!.id);
      const member = { ...callers[0]!, participantId: "member-a" };
      const commodore = { ownerId: team, participantId: "commodore-session:commodore:team", spaceId: team };
      await readTab(member, sharedTabs[1]!.id);
      await readTab(commodore, sharedTabs[0]!.id);
      const solo = { ownerId: "solo", participantId: "solo", spaceId: DESKTOP_BROWSER_DEFAULT_SPACE_ID };
      const soloTab = await service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: solo });
      await readTab(solo, soloTab.id);
      expect(service.chatPreviews().map((p) => [p.spaceId, p.ownerId, p.participantId, p.tabId])).toEqual([
        [team, "objective-a", "objective-a", sharedTabs[0]!.id], [team, "objective-b", "objective-b", sharedTabs[1]!.id],
        [team, member.ownerId, member.participantId, sharedTabs[1]!.id], [team, team, commodore.participantId, sharedTabs[0]!.id],
        [callers[2]!.spaceId, callers[2]!.ownerId, "other", sharedTabs[2]!.id],
      ]);
      expect(service.chatPreviews().find((p) => p.participantId === member.participantId)?.actorLabel).toBe("Neon");
      const signal = new AbortController().signal;
      expect(await service.chatFrame(team, "other", sharedTabs[2]!.id, signal)).toBeNull();
      expect(await service.chatFrame(solo.spaceId, solo.participantId, soloTab.id, signal)).toBeNull();
      await service.closeOwner(solo.ownerId);
      const { participantId } = callers[0]!;
      const frame = (tabId: string) => service.chatFrame(team, participantId, tabId, signal);
      const beforeCapture = service.state(BROWSER_GLOBAL_ID).activeTabId;
      expect(await frame(sharedTabs[1]!.id)).toBeNull();
      expect((await frame(sharedTabs[0]!.id))?.toString()).toBe(service.viewIdOfTab(BROWSER_GLOBAL_ID, sharedTabs[0]!.id));
      expect(service.state(BROWSER_GLOBAL_ID).activeTabId).toBe(beforeCapture);
      duringCapture = () => service.endAgentSession(BROWSER_GLOBAL_ID, "turn", participantId);
      expect(await frame(sharedTabs[0]!.id)).toBeNull();
      duringCapture = undefined;
      expect(service.chatPreviews().map((p) => p.participantId)).toEqual(["objective-b", member.participantId, commodore.participantId, "other"]);
      expect((await service.chatFrame(team, member.participantId, sharedTabs[1]!.id, signal))?.toString()).toBe(service.viewIdOfTab(BROWSER_GLOBAL_ID, sharedTabs[1]!.id));
      for (const id of [member.participantId, commodore.participantId, "other"]) service.endAgentSession(BROWSER_GLOBAL_ID, "turn", id);
      await service.closeOwner("objective-a");
      expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual(sharedTabs.slice(1).map((tab) => tab.id));
      foreign = sharedTabs[2]!;
      // 페이지 팝업(window.open 의 새 창)은 opener 와 같은 스페이스의 새 탭이 되어 준비 뒤 그 주소로 간다 — opener 관계는 셸의
      // Chromium 에 산다. opener 를 모르는 팝업은 받지 않고, 팝업이 스스로 닫히면(셸의 detached) 그 탭도 접힌다.
      expect(engine.snapshot().popups).toBe(true);
      engine.relay("local", { popups: [{ viewId: "popup-orphan", openerViewId: "view-missing", url: "https://accounts.example/orphan" }] });
      engine.relay("local", { popups: [{ viewId: "popup-login", openerViewId: service.viewIdOfTab(BROWSER_GLOBAL_ID, foreign.id)!, url: "https://accounts.example/oauth" }] });
      await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.url === "https://accounts.example/oauth")).toMatchObject({ spaceId: foreign.spaceId }));
      expect(engine.snapshot().views.some((view) => view.id === "popup-orphan")).toBe(false);
      engine.relay("local", { detached: ["popup-login"] });
      expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual(sharedTabs.slice(1).map((tab) => tab.id));
      // 탭형 열기(_blank·기능 없는 window.open·수정키 클릭)도 새 탭이다. 앞에 띄우는 열기는 opener 를 현재 탭으로 쥔 에이전트의 현재 탭을 새
      // 탭으로 옮기고, 백그라운드 열기는 현재 탭도 화면도 그대로 둔다. 주소가 받을 만하지 않은 붙잡지 않은 열기(data:)는 받지 않는다.
      expect(engine.snapshot().tabOpens).toEqual({ full: [] });
      const otherCaller = { participantId: "other", spaceId: commodoreBrowserSpaceId("other"), ownerId: commodoreBrowserSpaceId("other") };
      const openerView = service.viewIdOfTab(BROWSER_GLOBAL_ID, foreign.id)!;
      service.setCurrentTab(BROWSER_GLOBAL_ID, otherCaller, foreign.id);
      expect(service.agentTabs(BROWSER_GLOBAL_ID, otherCaller, false).currentTabId).toBe(foreign.id);
      engine.relay("local", { popups: [{ viewId: "tab-background", openerViewId: openerView, url: "https://links.example/bg", background: true }] });
      await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.url === "https://links.example/bg")).toMatchObject({ spaceId: foreign.spaceId }));
      expect(service.agentTabs(BROWSER_GLOBAL_ID, otherCaller, false).currentTabId).toBe(foreign.id);
      engine.relay("local", { popups: [{ viewId: "tab-data", openerViewId: openerView, url: "data:text/html,x", loaded: true }] });
      engine.relay("local", { popups: [{ viewId: "tab-front", openerViewId: openerView, url: "https://links.example/front" }] });
      await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.url === "https://links.example/front")).toMatchObject({ spaceId: foreign.spaceId }));
      const front = service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.url === "https://links.example/front")!;
      expect(service.agentTabs(BROWSER_GLOBAL_ID, otherCaller, false).currentTabId).toBe(front.id);
      expect(service.state(BROWSER_GLOBAL_ID).tabs.some((tab) => tab.url.startsWith("data:"))).toBe(false);
      engine.relay("local", { detached: ["tab-background", "tab-front"] });
      expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual(sharedTabs.slice(1).map((tab) => tab.id));

      // 탭 순서는 명시적 상태다 — Console state(`tabs`)·`spaceTabs`·`tabs_context` 가 같은 순서를 보인다.
      // 탭형 열기는 그 순서에서 opener 를 기준으로 들어간다(앞 열기: opener 오른쪽, 백그라운드: 이어진 자손 뒤).
      const orderSpace = commodoreBrowserSpaceId("order");
      const orderState = () => service.state(BROWSER_GLOBAL_ID).tabs;
      const order = () => orderState().filter((tab) => tab.spaceId === orderSpace).map((tab) => tab.id);
      const orderCaller = { participantId: "order", spaceId: orderSpace, ownerId: "order" };
      const tabIdAt = (url: string) => orderState().find((tab) => tab.url === url)!.id;
      const openPopup = async (openerId: string, url: string, background = false, windowPopup = false): Promise<string> => {
        engine.relay("local", { popups: [{ viewId: `popup-${url.replace(/\W+/gu, "-")}`, openerViewId: service.viewIdOfTab(BROWSER_GLOBAL_ID, openerId)!, url, background, ...(windowPopup ? { windowPopup: true } : {}) }] });
        await vi.waitFor(() => expect(orderState().some((tab) => tab.url === url)).toBe(true));
        return tabIdAt(url);
      };
      const A = (await service.createTab(BROWSER_GLOBAL_ID, "https://order.example/a", "user", { spaceId: orderSpace })).id;
      const B = (await service.createTab(BROWSER_GLOBAL_ID, "https://order.example/b", "user", { spaceId: orderSpace })).id;
      await service.selectTab(BROWSER_GLOBAL_ID, A);
      // 백그라운드 연속 열기(Cmd·중간 클릭)는 앞서 연 자식 뒤로 이어진다.
      const L1 = await openPopup(A, "https://order.example/l1", true);
      const L2 = await openPopup(A, "https://order.example/l2", true);
      expect(order()).toEqual([A, L1, L2, B]);
      expect(service.agentTabs(BROWSER_GLOBAL_ID, orderCaller, false).tabs.map((tab) => tab.tabId)).toEqual([A, L1, L2, B]);
      // 앞 열기(_blank·window.open)는 opener 바로 오른쪽이고, 같은 스페이스의 삽입 관계를 모두 지운다.
      const F = await openPopup(A, "https://order.example/f");
      expect(order()).toEqual([A, F, L1, L2, B]);
      const L3 = await openPopup(A, "https://order.example/l3", true);
      expect(order()).toEqual([A, F, L3, L1, L2, B]);
      // 사람이 자식에서 부모로 표시 탭을 옮기는 것은 관계를 유지한다(크롬 잊힘 조건).
      await service.selectTab(BROWSER_GLOBAL_ID, A, true);
      const L4 = await openPopup(A, "https://order.example/l4", true);
      // L3 도 A 의 자식이므로 A 다음으로 이어진 F·L3 뒤에 들어간다.
      expect(order()).toEqual([A, F, L3, L4, L1, L2, B]);
      // 무관한 탭 사이의 표시 탭 이동은 관계를 모두 지운다 — 다음 백그라운드는 opener 바로 오른쪽이다.
      await service.selectTab(BROWSER_GLOBAL_ID, F, true);
      await service.selectTab(BROWSER_GLOBAL_ID, L1, true);
      const M = await openPopup(A, "https://order.example/m", true);
      expect(order()).toEqual([A, M, F, L3, L4, L1, L2, B]);
      // 닫힌 탭을 opener 로 둔 탭은 그 탭의 관계를 이어받는다 — A→M→N 에서 M 을 닫으면 N 은 A 의 자식이다.
      const N = await openPopup(M, "https://order.example/n", true);
      await service.closeTab(BROWSER_GLOBAL_ID, M);
      const P = await openPopup(A, "https://order.example/p", true);
      expect(order()).toEqual([A, N, P, F, L3, L4, L1, L2, B]);
      // 에이전트 navigate 는 사람의 제스처가 아니라 관계를 지우지 않고, 사람의 주소창 이동은 지운다.
      await service.navigate(BROWSER_GLOBAL_ID, "https://order.example/b-agent", "agent", B);
      const Q = await openPopup(A, "https://order.example/q", true);
      expect(order()).toEqual([A, N, P, Q, F, L3, L4, L1, L2, B]);
      await service.navigate(BROWSER_GLOBAL_ID, "https://order.example/b-user", "user", B);
      const R = await openPopup(A, "https://order.example/r", true);
      expect(order()).toEqual([A, R, N, P, Q, F, L3, L4, L1, L2, B]);
      // 표시 탭을 닫은 뒤 띄울 탭은 크롬 DetermineNewSelectedIndex 순서다 — 닫기 전의 삽입 관계와 스페이스 순서로
      // 계산한다(removeTab 이 관계를 이어받기 전). ⓪ 창 기능 팝업 opener, ① 자식, ② 형제, ③ opener, ④ 오른쪽→왼쪽.
      const closeSpace = commodoreBrowserSpaceId("close-sel");
      const displayed = () => service.state(BROWSER_GLOBAL_ID).activeTabId;
      const closeOrder = () => orderState().filter((tab) => tab.spaceId === closeSpace).map((tab) => tab.url);
      const CA = (await service.createTab(BROWSER_GLOBAL_ID, "https://close.example/a", "user", { spaceId: closeSpace })).id;
      const CB = (await service.createTab(BROWSER_GLOBAL_ID, "https://close.example/b", "user", { spaceId: closeSpace })).id;
      await service.selectTab(BROWSER_GLOBAL_ID, CA);
      const CL1 = await openPopup(CA, "https://close.example/l1", true);
      const CL2 = await openPopup(CA, "https://close.example/l2", true);
      expect(closeOrder()).toEqual(["https://close.example/a", "https://close.example/l1", "https://close.example/l2", "https://close.example/b"]);
      // ② 형제: 같은 opener 의 자식 중에는 오른쪽이 먼저다.
      await service.selectTab(BROWSER_GLOBAL_ID, CL1, true);
      await service.closeTab(BROWSER_GLOBAL_ID, CL1);
      expect(displayed()).toBe(CL2);
      // ③ opener: 자식도 형제도 없으면 닫힌 탭의 삽입 opener 로 돌아간다.
      await service.selectTab(BROWSER_GLOBAL_ID, CL2, true);
      await service.closeTab(BROWSER_GLOBAL_ID, CL2);
      expect(displayed()).toBe(CA);
      const CL3 = await openPopup(CA, "https://close.example/l3", true);
      const CL4 = await openPopup(CA, "https://close.example/l4", true);
      // ① 자식: opener 를 닫으면 그 직계 자식이 뜬다(전이 사슬은 보지 않는다).
      await service.closeTab(BROWSER_GLOBAL_ID, CA);
      expect(displayed()).toBe(CL3);
      expect(closeOrder()).toEqual(["https://close.example/l3", "https://close.example/l4", "https://close.example/b"]);
      // ④ 관계가 잊힌 탭형은 오른쪽 이웃이다 — 사람의 주소창 이동이 삽입 관계를 지운다.
      const CM1 = await openPopup(CL3, "https://close.example/m1", true);
      await service.selectTab(BROWSER_GLOBAL_ID, CM1, true);
      await service.navigate(BROWSER_GLOBAL_ID, "https://close.example/m2", "user", CM1);
      await service.closeTab(BROWSER_GLOBAL_ID, CM1);
      expect(displayed()).toBe(CL4);
      const CN = (await service.createTab(BROWSER_GLOBAL_ID, "https://close.example/n", "user", { spaceId: closeSpace })).id;
      // ④ 탭형 열기(_blank·기능 없는 window.open·수정키 클릭)와 옛 셸의 창 기능 팝업은 모두 플래그가 없다 —
      // 관계가 잊히면 Console 은 둘을 탭형으로 보고 오른쪽 이웃을 띄운다.
      await service.selectTab(BROWSER_GLOBAL_ID, CB);
      const CW = await openPopup(CB, "https://close.example/w");
      await service.selectTab(BROWSER_GLOBAL_ID, CL3, true);
      await service.selectTab(BROWSER_GLOBAL_ID, CW, true);
      await service.closeTab(BROWSER_GLOBAL_ID, CW);
      expect(displayed()).toBe(CN);
      // ⓪ 창 기능 팝업은 삽입 관계가 잊혀도 닫히면 결과를 기다리는 opener 로 돌아간다.
      await service.selectTab(BROWSER_GLOBAL_ID, CB);
      const CP = await openPopup(CB, "https://close.example/p", false, true);
      await service.selectTab(BROWSER_GLOBAL_ID, CN, true);
      await service.selectTab(BROWSER_GLOBAL_ID, CP, true);
      await service.closeTab(BROWSER_GLOBAL_ID, CP);
      expect(displayed()).toBe(CB);
      await service.closeSpace(closeSpace);
      await service.closeSpace(orderSpace);
      // 없는 스페이스에는 열 수 없다 — 스페이스는 디폴트와 사령관의 것뿐이다.
      await expect(service.createTab(BROWSER_GLOBAL_ID, null, "user", { spaceId: "objective-a" })).rejects.toMatchObject({ code: "browser_space_not_found" });

      // 생성 예약까지 세어 디폴트 8개·사령관 스페이스 16개·Console 전체 32개를 함께 지킨다.
      for (let index = 0; index < DESKTOP_BROWSER_TAB_LIMITS.default - 1; index += 1) await service.createTab(BROWSER_GLOBAL_ID, null, "user");
      const concurrent = await Promise.allSettled(Array.from({ length: 4 }, () => service.createTab(BROWSER_GLOBAL_ID, null, "user")));
      expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(concurrent.filter((result) => result.status === "rejected").map((result) => result.reason.code)).toEqual([
        "browser_tab_limit", "browser_tab_limit", "browser_tab_limit",
      ]);
      // 더 받지 못하는 스페이스의 뷰는 스냅샷으로 셸에 알린다 — 셸이 탭형 열기를 받을지 같은 뷰에서 열지 동기로 정하는 근거다.
      const defaultViews = service.state(BROWSER_GLOBAL_ID).tabs.filter((tab) => tab.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID).map((tab) => service.viewIdOfTab(BROWSER_GLOBAL_ID, tab.id)!).sort();
      expect(defaultViews).toHaveLength(DESKTOP_BROWSER_TAB_LIMITS.default);
      expect([...engine.snapshot().tabOpens!.full]).toEqual(defaultViews);
      const limited = { participantId: "limited", spaceId: commodoreBrowserSpaceId("limited"), ownerId: commodoreBrowserSpaceId("limited") };
      for (let index = 0; index < DESKTOP_BROWSER_TAB_LIMITS.commodore; index += 1) await service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: limited });
      await expect(service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: limited })).rejects.toMatchObject({ code: "browser_tab_limit", detail: { limit: DESKTOP_BROWSER_TAB_LIMITS.commodore } });
      // 탭 없는 목표의 첫 진입 한 자리만 허용한다. 동시 요청과 같은 목표의 다른 참가자는 그 자리를 늘리지 못한다.
      const newcomer = { ...limited, participantId: "new", ownerId: "new" };
      const enter = () => service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: newcomer });
      const arrivals = await Promise.allSettled([enter(), enter()]);
      expect(arrivals.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      await expect(enter()).rejects.toMatchObject({ code: "browser_tab_limit" });
      await service.closeOwner(newcomer.ownerId);
      await expect(service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: { ...limited, participantId: "member" } })).rejects.toMatchObject({ code: "browser_tab_limit" });
      const fill = await Promise.allSettled(Array.from({ length: DESKTOP_BROWSER_TAB_LIMITS.total }, (_, index) => service.createTab(BROWSER_GLOBAL_ID, null, "user", { spaceId: commodoreBrowserSpaceId(`fill-${index}`) })));
      expect(service.state(BROWSER_GLOBAL_ID).tabs).toHaveLength(DESKTOP_BROWSER_TAB_LIMITS.total);
      await expect(enter()).rejects.toMatchObject({ code: "browser_tab_limit", detail: { limit: DESKTOP_BROWSER_TAB_LIMITS.total } });
      expect(fill.filter((result) => result.status === "rejected").every((result) => result.reason.code === "browser_tab_limit")).toBe(true);
      for (const spaceId of service.state(BROWSER_GLOBAL_ID).spaces.map((space) => space.id)) if (spaceId !== commodoreBrowserSpaceId("other")) await service.closeSpace(spaceId);

      // 묶음 회수와 생성이 겹쳐도 그 묶음의 탭은 되살아나지 않고 공유 브라우저와 다른 스페이스는 남는다.
      const closing = service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: { participantId: "p", spaceId: team, ownerId: "obj-closed" } }).catch((error: unknown) => error);
      await service.closeOwner("obj-closed");
      expect(await closing).toMatchObject({ code: "browser_call_interrupted" });
      expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual([foreign.id]);

      // 사령관은 실제 AgentHost가 실은 MCP로 자기 스페이스만 조작한다. 다른 사령관과 디폴트 스페이스는 읽기만 한다.
      let client: Client | null = null;
      let ownId = "";
      let browserTurn: (turn: ClaudeTurn) => Promise<void>;
      const scopeId = commodoreBrowserSpaceId("00000000-0000-0000-0000-000000000001");
      // 가짜 SDK라 홈을 읽지 않는다. 사람 홈 대신 비어 있는 격리 홈을 고른다.
      const claudeHome = await mkdtemp(path.join(tmpdir(), "fleet-browser-host-claude-"));
      const agent = createPluginAgentHost({
        runtimes: { homes: { resolve: async () => ({ home: claudeHome }), revision: () => 0 } },
        browserMcp: { connectPlugin: (options) => browser.connectPlugin({ ...options, pluginId: "commodore" }) },
        createSdk: async () => ({
          startTurn: async (turn: ClaudeTurn) => {
            await browserTurn(turn);
            return { close() {}, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { yield { type: "result", is_error: false }; } };
          },
          dispose: async () => {},
        }) as unknown as ClaudeSdk,
      });
      try {
        const session = await agent.createSession({ model: "sonnet", systemPrompt: "test", settlement: "result", tools: { browser: { scopeId } } });
        expect(browser.isSessionOwner(scopeId)).toBe(true);
        expect(browser.isSessionOwner(BROWSER_GLOBAL_ID)).toBe(false);
        browserTurn = async (turn) => {
          expect(turn.allowedTools).toContain("mcp__fleet-browser__tabs_create");
          const server = turn.mcpServers!["fleet-browser"] as unknown as { instance: McpServer };
          const [caller, receiver] = InMemoryTransport.createLinkedPair();
          client = new Client({ name: "browser-contract", version: "1" });
          await server.instance.connect(receiver);
          await client.connect(caller);
          expect((await client.listTools()).tools.some((tool) => tool.name === "capture")).toBe(true);
          expect((await client.callTool({ name: "tabs_create", arguments: {} })).isError).not.toBe(true);
          const own = service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.spaceId === scopeId)!;
          ownId = own.id;
          const objectiveTab = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/objective", "user");
          expect(service.state(BROWSER_GLOBAL_ID).activeTabId).toBe(objectiveTab.id);
          // 이 사령관의 Objective 가 같은 스페이스에 연 탭은 팀의 것이다 — 사령관이 작업 탭으로 삼을 수 있다.
          const teammate = await service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: { participantId: "member", spaceId: scopeId, ownerId: "objective-x" } });
          expect((await client.callTool({ name: "tabs_select", arguments: { tabId: teammate.id } })).isError).not.toBe(true);
          expect((await client.callTool({ name: "tabs_select", arguments: { tabId: own.id } })).isError).not.toBe(true);
          service.setTabAlias(BROWSER_GLOBAL_ID, own.id, "내 주문");
          service.setTabAlias(BROWSER_GLOBAL_ID, foreign.id, "다른 공간의 별칭");
          const context = JSON.parse(String(((await client.callTool({ name: "tabs_context", arguments: { all: true } })).content as { text: string }[])[0]!.text)) as { currentTabId: string; tabs: { tabId: string }[]; spaces: { id: string }[] };
          expect(context.currentTabId).toBe(own.id);
          expect(context.tabs[0]).toMatchObject({ displayNumber: own.displayNumber, alias: "내 주문" });
          expect(JSON.stringify(context)).not.toContain("다른 공간의 별칭");
          expect(context.tabs.map((tab) => tab.tabId)).toEqual([own.id, teammate.id]);
          expect(context.spaces.map((space) => space.id).sort()).toEqual([scopeId, commodoreBrowserSpaceId("other"), DESKTOP_BROWSER_DEFAULT_SPACE_ID].sort());
          expect((await client.callTool({ name: "read_console_messages", arguments: { tabId: foreign.id } })).isError).not.toBe(true);
          expect((await client.callTool({ name: "read_console_messages", arguments: { tabId: objectiveTab.id } })).isError).not.toBe(true);
          for (const tabId of [foreign.id, objectiveTab.id]) {
            for (const [name, args] of [
              ["navigate", { url: "https://example.com/hijack", tabId }],
              ["javascript_tool", { code: "document.title", tabId }],
            ] as const) {
              const write = await client.callTool({ name, arguments: args });
              expect(write.isError).toBe(true);
              expect(JSON.stringify(write.content)).toContain("browser_space_read_only");
            }
            const close = await client.callTool({ name: "tabs_close", arguments: { tabId } });
            expect(JSON.stringify(close.content)).toContain("browser_space_foreign");
            expect((await client.callTool({ name: "tabs_select", arguments: { tabId } })).isError).toBe(true);
          }
          const otherCaller = { participantId: "other", spaceId: foreign.spaceId, ownerId: foreign.spaceId };
          const foreignViewport = service.agentTabs(BROWSER_GLOBAL_ID, otherCaller, false).viewport;
          const blockedResize = await client.callTool({ name: "resize_window", arguments: { width: 640, height: 480 } });
          expect(blockedResize.isError).toBe(true);
          expect(JSON.stringify(blockedResize.content)).toContain("tab_owned_by_other");
          expect((await client.callTool({ name: "resize_window", arguments: { width: 640, height: 480, force: true } })).isError).not.toBe(true);
          expect(service.agentTabs(BROWSER_GLOBAL_ID, otherCaller, false).viewport).toEqual(foreignViewport);
          expect(service.agentTabs(BROWSER_GLOBAL_ID, { participantId: "own", spaceId: scopeId, ownerId: scopeId }, false).viewport).toMatchObject({ width: 640, height: 480 });
          // 사람이 제어를 가져가면 조작 호출은 셸로 아무것도 보내지 않고 거절되고, 읽기는 된다.
          const ownSecond = await service.createTab(BROWSER_GLOBAL_ID, null, "agent", { caller: { participantId: "own-second", spaceId: scopeId, ownerId: scopeId } });
          const parseRefused = (res: Awaited<ReturnType<Client["callTool"]>>) => JSON.parse(((res.content as { text: string }[])[0]!).text) as Record<string, unknown>;
          const controlOf = () => service.state(BROWSER_GLOBAL_ID).spaces.find((space) => space.id === scopeId);
          expect(service.setControl(BROWSER_GLOBAL_ID, scopeId, "take")).toBe("user");
          const dispatched = answered.size;
          for (const [name, args] of [
            ["navigate", { url: "https://example.com/taken" }],
            ["javascript_tool", { code: "document.title" }],
            ["computer", { action: "type", text: "taken" }],
            ["tabs_create", {}],
            ["handoff", { action: "request", reason: "Sign in" }],
          ] as const) {
            const refused = await client.callTool({ name, arguments: args });
            expect(refused.isError).toBe(true);
            const payload = parseRefused(refused);
            expect(payload).toEqual({
              error: "browser_user_in_control",
              message: expect.stringContaining('action "wait"'),
              spaceId: scopeId,
              scope: "space",
              controlledBy: "user",
              reason: "The person took manual control of this space.",
              targetTabId: null,
              tabRelation: "unknown",
            });
          }
          expect(answered.size).toBe(dispatched);
          // 표시 탭은 바꾸지 않고 같은 과제의 작업 탭과만 비교한다.
          await service.selectTab(BROWSER_GLOBAL_ID, own.id);
          const dispatchedAtOwn = answered.size;
          const blockedType = async (tabId?: string) => parseRefused(await client!.callTool({ name: "computer", arguments: { action: "type", text: "taken", tabId } }));
          expect(await blockedType()).toMatchObject({ error: "browser_user_in_control", tabRelation: "same" });
          expect(await blockedType(ownSecond.id)).toMatchObject({ error: "browser_user_in_control", tabRelation: "different" });
          expect(await blockedType(teammate.id)).toMatchObject({ error: "browser_user_in_control", tabRelation: "unknown" });
          expect(answered.size).toBe(dispatchedAtOwn);
          expect(service.state(BROWSER_GLOBAL_ID).activeTabId).toBe(own.id);
          expect(controlOf()).toMatchObject({ control: "user", attention: null });
          expect((await client.callTool({ name: "read_console_messages", arguments: {} })).isError).not.toBe(true);
          // 호출 도중 사람이 개입해 차단돼도(guardInput) 기존 오류·wait 안내와 함께 tabRelation 이 실린다.
          service.setControl(BROWSER_GLOBAL_ID, scopeId, "return");
          await service.selectTab(BROWSER_GLOBAL_ID, ownSecond.id);
          duringInsertText = () => { service.setControl(BROWSER_GLOBAL_ID, scopeId, "take"); };
          try {
            const midBlocked = await client.callTool({ name: "computer", arguments: { action: "type", text: "first\nsecond" } });
            expect(midBlocked.isError).toBe(true);
            expect(parseRefused(midBlocked)).toEqual({
              error: "browser_user_in_control",
              message: expect.stringContaining('action "wait"'),
              spaceId: scopeId,
              scope: "space",
              controlledBy: "user",
              reason: "The person took manual control of this space.",
              targetTabId: null,
              tabRelation: "different",
            });
          } finally { duringInsertText = undefined; }
          await service.closeTab(BROWSER_GLOBAL_ID, ownSecond.id);
          service.forgetParticipant("own-second");
          // 돌려받은 뒤 에이전트가 사람을 부르면 제어가 넘어가고, 사람이 돌려주면 기다리던 호출이 풀려 다시 조작한다.
          service.setControl(BROWSER_GLOBAL_ID, scopeId, "return");
          const asked = client.callTool({ name: "handoff", arguments: { action: "request", reason: "Sign in" } });
          await vi.waitFor(() => expect(controlOf()).toMatchObject({ control: "user", attention: { reason: "Sign in" } }));
          service.setControl(BROWSER_GLOBAL_ID, scopeId, "return", undefined, "incomplete");
          expect(JSON.parse(((await asked).content as { text: string }[])[0]!.text)).toMatchObject({ control: "agent", returned: true, outcome: "incomplete" });
          const unrelatedWait = await service.handoff(BROWSER_GLOBAL_ID, { participantId: "member", spaceId: scopeId, ownerId: "objective-x" }, { action: "wait" }, new AbortController().signal);
          expect(unrelatedWait.outcome).toBe("unknown");
          expect(controlOf()).toMatchObject({ control: "agent", attention: null });
          expect((await client.callTool({ name: "tabs_select", arguments: { tabId: own.id } })).isError).not.toBe(true);
          // Objective 를 거두면 그 Objective 가 연 탭만 닫힌다 — 같은 스페이스의 사령관 탭은 남는다.
          await service.closeOwner("objective-x");
          await service.closeTab(BROWSER_GLOBAL_ID, objectiveTab.id);
          expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual([foreign.id, own.id]);
        };
        await session.send("open shared browser tab");
        expect(service.state(BROWSER_GLOBAL_ID).driving).toBe(false);
        expect((await client!.callTool({ name: "tabs_create", arguments: {} })).isError).toBe(true);
        shared = true;
        browserTurn = async () => {
          const denied = await client!.callTool({ name: "tabs_create", arguments: {} });
          expect(denied.isError).toBe(true);
          expect(JSON.stringify(denied.content)).toContain("not managed by Fleet Desktop");
        };
        await session.send("browser paused");
        shared = false;
        await session.dispose();
        expect((await client!.callTool({ name: "tabs_context", arguments: {} })).isError).toBe(true);
        expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual([foreign.id, ownId]);
        expect(released).not.toContain(BROWSER_GLOBAL_ID);
        const reconnected = browser.connectPlugin({ pluginId: "commodore", scopeId, enabled: () => true });
        // 사령관에 묶이지 않은 세션은 디폴트 스페이스에 자기 묶음으로 선다. 사람이 거기서 연 탭은 그 세션에게 읽기 전용이고, 세션이 끝나면 자기가 연 탭만 닫힌다.
        const another = browser.connectPlugin({ pluginId: "another", scopeId, enabled: () => true });
        const [plainCaller, plainReceiver] = InMemoryTransport.createLinkedPair();
        const plain = new Client({ name: "plain-session", version: "1" });
        await (another.embeddedServer as unknown as { instance: McpServer }).instance.connect(plainReceiver);
        await plain.connect(plainCaller);
        try {
          expect((await plain.callTool({ name: "tabs_create", arguments: {} })).isError).not.toBe(true);
          const sessionTab = service.state(BROWSER_GLOBAL_ID).tabs.find((tab) => tab.spaceId === DESKTOP_BROWSER_DEFAULT_SPACE_ID)!;
          const humanTab = await service.createTab(BROWSER_GLOBAL_ID, null, "user");
          expect(humanTab.spaceId).toBe(DESKTOP_BROWSER_DEFAULT_SPACE_ID);
          expect(JSON.stringify((await plain.callTool({ name: "tabs_close", arguments: { tabId: humanTab.id } })).content)).toContain("browser_space_foreign");
          expect(JSON.stringify((await plain.callTool({ name: "javascript_tool", arguments: { code: "document.title", tabId: humanTab.id } })).content)).toContain("browser_space_read_only");
          await reconnected.dispose(); await another.dispose();
          expect(service.state(BROWSER_GLOBAL_ID).tabs.some((tab) => tab.id === sessionTab.id)).toBe(false);
          expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual([foreign.id, ownId, humanTab.id]);
          // 표시 탭을 내려도 탭은 남는다 — 셸이 탭 없는 스페이스를 띄울 때의 길이다.
          service.deselectTab(BROWSER_GLOBAL_ID);
          expect(service.state(BROWSER_GLOBAL_ID)).toMatchObject({ activeTabId: null });
          await service.closeTab(BROWSER_GLOBAL_ID, humanTab.id);
        } finally { await plain.close(); }
        expect(service.state(BROWSER_GLOBAL_ID).tabs.map((tab) => tab.id)).toEqual([foreign.id, ownId]);
      } finally { await agent.dispose(); await (client as Client | null)?.close(); await rm(claudeHome, { recursive: true, force: true }); }

      const router = createBrowserRouter({
        browserService: service, browserMcp: browser, objectiveRecords: { get: () => null },
        desktopEngine: engine, surfaceMode: () => "native", isNativeBrowserWrite: () => true, isManagingDesktopProcess: () => false, viewerFrameRead: () => "ok", isLoopbackListener: () => true, isSameOriginConsoleRead: () => true,
        isWriteAdmitted: () => true, isExactConsoleOrigin: () => true,
        writeJson: (res, status, body) => { Object.assign(res, { status, body }); },
        readJsonBody: async <T>() => ({} as T),
        readUrl: () => new URL("http://localhost:50212/"),
        withSecurityHeaders: (headers) => headers,
      });
      const sessionState = {} as ServerResponse & { status: number; body: { objectiveId: string } };
      await router({ req: { method: "GET" } as IncomingMessage, res: sessionState, pathname: `/api/v1/browser/objectives/${encodeURIComponent(scopeId)}/state` });
      expect(sessionState.status).toBe(200);
      expect(sessionState.body).toMatchObject({ objectiveId: BROWSER_GLOBAL_ID });
      expect(service.status().objectiveRecords).toEqual([BROWSER_GLOBAL_ID]);

      const notices: { available: boolean }[] = [];
      service.onAvailability((notice) => notices.push(notice));
      service.reconcile();
      expect(notices.some((notice) => notice.available === true)).toBe(true);
    } finally {
      await browser.dispose();
    }
  });

  it("reads and writes suggestion settings on loopback before the managing shell is proven, and blocks a remote listener", async () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "local" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    let stored = sanitizeConsoleSettingsData({ version: 1 });
    const gate = { native: false, loopback: true, exact: false, sameOrigin: true, managing: false };
    let status = 0;
    let body: unknown = null;
    const headers: string[] = [];
    const router = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      suggestionSettings: {
        read: () => ({ enabled: stored.browser?.suggestionsEnabled === true, prompted: stored.browser?.suggestionsPrompted === true }),
        write: (settings) => { stored = sanitizeConsoleSettingsData({ ...stored, browser: { ...stored.browser, suggestionsEnabled: settings.enabled, suggestionsPrompted: settings.prompted } }); },
      },
      desktopEngine: engine,
      surfaceMode: () => "native",
      isNativeBrowserWrite: () => gate.native,
      isManagingDesktopProcess: () => gate.managing,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => gate.loopback,
      isSameOriginConsoleRead: () => gate.sameOrigin,
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => gate.exact,
      readJsonBody: async <T>() => ({ enabled: true }) as T,
      writeJson: (_res, code, data) => { status = code; body = data; },
      readUrl: () => new URL("http://127.0.0.1"),
      withSecurityHeaders: (headers) => headers,
    });
    const request = (method: string) => router({
      req: { method } as IncomingMessage,
      res: { setHeader: (name: string, value: string) => { headers.push(`${name}:${value}`); } } as unknown as ServerResponse,
      pathname: "/api/v1/browser/suggestion-settings",
    });
    await request("GET");
    expect(status).toBe(200);
    expect(body).toEqual({ enabled: false, prompted: false });
    expect(headers).toContain("Cache-Control:no-store");
    gate.native = true;
    headers.length = 0;
    await request("GET");
    expect(status).toBe(200);
    gate.native = false;
    gate.exact = true;
    await request("POST");
    expect(status).toBe(200);
    expect(stored.browser).toEqual({ suggestionsEnabled: true, suggestionsPrompted: true });
    gate.loopback = false;
    gate.exact = true;
    gate.sameOrigin = true;
    await request("GET");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "browser_viewer_read_only" });
    await request("POST");
    expect(status).toBe(403);
    expect(stored.browser?.suggestionsEnabled).toBe(true);
    gate.loopback = true;
    gate.native = true;
    gate.exact = false;
    gate.sameOrigin = false;
    gate.managing = false;
    await request("POST");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "unauthorized" });
    gate.managing = true;
    await request("POST");
    expect(status).toBe(200);
    gate.native = false;
    gate.managing = false;
    gate.exact = false;
    gate.sameOrigin = false;
    await request("GET");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "unauthorized" });
  });

  it("refuses password routes unless the request is a loopback managing desktop with a trusted origin", async () => {
    const commands: string[] = [];
    const answered = new Set<number>();
    const engine = new DesktopEngine({
      publish: (snapshot) => queueMicrotask(() => {
        const fresh = snapshot.commands.filter((command) => !answered.has(command.id));
        const results = fresh.map((command) => {
          answered.add(command.id);
          commands.push(command.method);
          return { id: command.id, result: { available: true, reason: null, offerToSave: false, osAuthSupported: false, entries: [], neverSaveOrigins: [] } };
        });
        if (results.length) engine.relay("manager", { results });
      }),
      log: () => {},
    });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "manager" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    const gate = { native: false, loopback: true, exact: true, sameOrigin: true, managing: false };
    let status = 0;
    let body: unknown = null;
    let cache = "";
    const router = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      desktopEngine: engine,
      surfaceMode: () => gate.native ? "native" : "viewer",
      isNativeBrowserWrite: () => gate.native,
      isManagingDesktopProcess: () => gate.managing,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => gate.loopback,
      isSameOriginConsoleRead: () => gate.sameOrigin,
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => gate.exact,
      readJsonBody: async <T>() => ({ id: "entry-1" }) as T,
      writeJson: (_res, code, data) => { status = code; body = data; },
      readUrl: () => new URL("http://127.0.0.1"),
      withSecurityHeaders: (headers) => headers,
    });
    const request = (pathname: string, method = "GET") => router({
      req: { method } as IncomingMessage,
      res: { setHeader: (name: string, value: string) => { if (name === "Cache-Control") cache = value; } } as unknown as ServerResponse,
      pathname,
    });
    await request("/api/v1/browser/passwords");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "browser_viewer_read_only" });
    expect(cache).toBe("no-store");
    gate.native = true;
    gate.loopback = false;
    await request("/api/v1/browser/passwords/reveal");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "browser_viewer_read_only" });
    gate.loopback = true;
    gate.exact = false;
    gate.sameOrigin = true;
    await request("/api/v1/browser/passwords");
    expect(status).toBe(200);
    expect(commands).toEqual([DESKTOP_BROWSER_PASSWORDS]);
    await request("/api/v1/browser/passwords/delete", "POST");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "unauthorized" });
    gate.sameOrigin = false;
    await request("/api/v1/browser/passwords");
    expect(status).toBe(403);
    expect(body).toEqual({ error: "unauthorized" });
    gate.managing = true;
    await request("/api/v1/browser/passwords");
    expect(status).toBe(200);
    expect(commands.at(-1)).toBe(DESKTOP_BROWSER_PASSWORDS);
    expect(engine.snapshot().views).toEqual([]);
    await request("/api/v1/browser/passwords/unknown");
    expect(status).toBe(404);
  });

  it("delegates password vault commands to the managing desktop without an open tab and never echoes the secret", async () => {
    const secret = "s3cret-value";
    const summary = { id: "entry-1", origin: "https://example.com", username: "ada", createdAt: 1, updatedAt: 2, password: secret };
    const commands: { method: string; viewId: string; params: Record<string, unknown> }[] = [];
    const answered = new Set<number>();
    let failure: string | null = null;
    const engine = new DesktopEngine({
      publish: (snapshot) => queueMicrotask(() => {
        const fresh = snapshot.commands.filter((command) => !answered.has(command.id));
        const results = fresh.map((command) => {
          answered.add(command.id);
          commands.push({ method: command.method, viewId: command.viewId, params: { ...command.params } });
          if (failure) return { id: command.id, error: failure };
          const action = command.params.action;
          if (action === "state") return { id: command.id, result: { available: true, reason: null, offerToSave: true, osAuthSupported: true, entries: [summary], neverSaveOrigins: ["https://never.example/path"], password: secret } };
          if (action === "reveal") return { id: command.id, result: { password: secret, id: summary.id } };
          if (action === "copy") return { id: command.id, result: { copied: true, password: secret } };
          if (action === "save") return { id: command.id, result: { entry: summary, created: true, password: secret } };
          if (action === "update") return { id: command.id, result: { entry: { ...summary, username: "grace" }, password: secret } };
          if (action === "delete") return { id: command.id, result: { deleted: true, password: secret } };
          if (action === "set-offer-to-save") return { id: command.id, result: { offerToSave: command.params.enabled === true, password: secret } };
          if (action === "add-never-save" || action === "remove-never-save") return { id: command.id, result: { neverSaveOrigins: ["https://never.example/path"], password: secret } };
          return { id: command.id, error: "invalid_password_entry" };
        });
        if (results.length) engine.relay("manager", { results });
      }),
      log: () => {},
    });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "manager" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    let status = 0;
    let body: unknown = null;
    let payload: Record<string, unknown> = {};
    const router = createBrowserRouter({
      browserService: service,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      desktopEngine: engine,
      surfaceMode: () => "native",
      isNativeBrowserWrite: () => true,
      isManagingDesktopProcess: () => false,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => true,
      isSameOriginConsoleRead: () => true,
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => true,
      readJsonBody: async <T>() => payload as T,
      writeJson: (_res, code, data) => { status = code; body = data; },
      readUrl: () => new URL("http://127.0.0.1"),
      withSecurityHeaders: (headers) => headers,
    });
    const request = (method: string, pathname: string) => router({
      req: { method } as IncomingMessage,
      res: { setHeader: () => {} } as unknown as ServerResponse,
      pathname,
    });
    const quiet = () => { expect(JSON.stringify(body)).not.toContain(secret); expect(engine.snapshot().views).toEqual([]); };

    await request("GET", "/api/v1/browser/passwords");
    expect(status).toBe(200);
    expect(body).toEqual({ available: true, reason: null, offerToSave: true, osAuthSupported: true, entries: [{ id: "entry-1", origin: "https://example.com", username: "ada", createdAt: 1, updatedAt: 2 }], neverSaveOrigins: ["https://never.example"] });
    expect(commands.at(-1)).toMatchObject({ method: DESKTOP_BROWSER_PASSWORDS, viewId: DESKTOP_BROWSER_SHELL_VIEW, params: { action: "state" } });
    quiet();

    payload = { id: "entry-1" };
    await request("POST", "/api/v1/browser/passwords/reveal");
    expect(status).toBe(200);
    expect(body).toEqual({ password: secret });
    expect(commands.at(-1)?.params).toEqual({ action: "reveal", id: "entry-1" });

    await request("POST", "/api/v1/browser/passwords/copy");
    expect(status).toBe(200);
    expect(body).toEqual({ copied: true });
    quiet();

    payload = { origin: "https://example.com/login", username: "ada", password: secret };
    await request("POST", "/api/v1/browser/passwords/save");
    expect(status).toBe(200);
    expect(body).toEqual({ entry: { id: "entry-1", origin: "https://example.com", username: "ada", createdAt: 1, updatedAt: 2 }, created: true });
    expect(commands.at(-1)?.params).toEqual({ action: "save", origin: "https://example.com", username: "ada", password: secret });
    quiet();

    payload = { id: "entry-1", username: "grace", password: "next-secret" };
    await request("POST", "/api/v1/browser/passwords/update");
    expect(status).toBe(200);
    expect(body).toEqual({ entry: { id: "entry-1", origin: "https://example.com", username: "grace", createdAt: 1, updatedAt: 2 } });
    expect(commands.at(-1)?.params).toMatchObject({ action: "update", id: "entry-1", username: "grace", password: "next-secret" });
    quiet();

    payload = { id: "entry-1" };
    await request("POST", "/api/v1/browser/passwords/delete");
    expect(status).toBe(200);
    expect(body).toEqual({ deleted: true });
    quiet();

    await request("GET", "/api/v1/browser/passwords/settings");
    expect(status).toBe(200);
    expect(body).toEqual({ available: true, reason: null, offerToSave: true, osAuthSupported: true });
    quiet();
    payload = { enabled: false };
    await request("POST", "/api/v1/browser/passwords/settings");
    expect(status).toBe(200);
    expect(body).toEqual({ offerToSave: false });
    expect(commands.at(-1)?.params).toEqual({ action: "set-offer-to-save", enabled: false });
    quiet();

    await request("GET", "/api/v1/browser/passwords/never-save");
    expect(body).toEqual({ neverSaveOrigins: ["https://never.example"] });
    quiet();
    payload = { origin: "https://never.example/path" };
    await request("POST", "/api/v1/browser/passwords/never-save");
    expect(status).toBe(200);
    expect(commands.at(-1)?.params).toEqual({ action: "add-never-save", origin: "https://never.example" });
    quiet();
    await request("DELETE", "/api/v1/browser/passwords/never-save");
    expect(commands.at(-1)?.params).toEqual({ action: "remove-never-save", origin: "https://never.example" });
    quiet();

    payload = { origin: "javascript:alert(1)", username: "ada", password: secret };
    const sent = commands.length;
    await request("POST", "/api/v1/browser/passwords/save");
    expect(status).toBe(400);
    expect(body).toEqual({ error: "invalid_request" });
    expect(commands).toHaveLength(sent);

    payload = { id: "entry-1" };
    failure = "os_auth_cancelled";
    await request("POST", "/api/v1/browser/passwords/reveal");
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: "os_auth_cancelled" });
    failure = "os_auth_unavailable";
    await request("POST", "/api/v1/browser/passwords/copy");
    expect(status).toBe(503);
    expect(body).toMatchObject({ error: "os_auth_unavailable" });
    failure = "os_auth_failed";
    await request("POST", "/api/v1/browser/passwords/reveal");
    expect(status).toBe(403);
    expect(body).toMatchObject({ error: "os_auth_failed" });
    failure = "encryption_unavailable";
    await request("GET", "/api/v1/browser/passwords");
    expect(status).toBe(503);
    expect(body).toMatchObject({ error: "encryption_unavailable", message: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain(secret);

    const offline = new DesktopEngine({ publish: () => {}, log: () => {} });
    const offlineService = new BrowserService({ enabled: () => true, availability: () => ({ available: false, reason: "desktop_required", host: null }), desktop: offline, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    const offlineRouter = createBrowserRouter({
      browserService: offlineService,
      browserMcp: { },
      objectiveRecords: { get: () => null },
      desktopEngine: offline,
      surfaceMode: () => "native",
      isNativeBrowserWrite: () => true,
      isManagingDesktopProcess: () => true,
      viewerFrameRead: () => "ok",
      isLoopbackListener: () => true,
      isSameOriginConsoleRead: () => true,
      isWriteAdmitted: () => true,
      isExactConsoleOrigin: () => true,
      readJsonBody: async <T>() => ({} as T),
      writeJson: (_res, code, data) => { status = code; body = data; },
      readUrl: () => new URL("http://127.0.0.1"),
      withSecurityHeaders: (headers) => headers,
    });
    await offlineRouter({ req: { method: "GET" } as IncomingMessage, res: { setHeader: () => {} } as unknown as ServerResponse, pathname: "/api/v1/browser/passwords" });
    expect(status).toBe(409);
    expect(body).toMatchObject({ error: "desktop_required" });

    failure = null;
    let queryOrigin = "javascript:alert(1)";
    let writtenHead: { status: number; headers: Record<string, string> } | null = null;
    let writtenBody: Buffer | null = null;
    const iconBytes = new Uint8Array([137, 80, 78, 71]);
    const iconFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input) === "https://example.com/favicon.ico") {
        return new Response(iconBytes, { headers: { "Content-Type": "image/png" } });
      }
      return new Response(null, { status: 404 });
    });
    try {
      const iconRouter = createBrowserRouter({
        browserService: service,
        browserMcp: { },
        objectiveRecords: { get: () => null },
        desktopEngine: engine,
        surfaceMode: () => "native",
        isNativeBrowserWrite: () => true,
        isManagingDesktopProcess: () => false,
        viewerFrameRead: () => "ok",
        isLoopbackListener: () => true,
        isSameOriginConsoleRead: () => true,
        isWriteAdmitted: () => true,
        isExactConsoleOrigin: () => true,
        readJsonBody: async <T>() => ({} as T),
        writeJson: (_res, code, data) => { status = code; body = data; },
        readUrl: () => new URL(`http://127.0.0.1/api/v1/browser/passwords/favicon?origin=${encodeURIComponent(queryOrigin)}`),
        withSecurityHeaders: (headers) => headers,
      });
      const iconRes = {
        setHeader: () => {},
        writeHead: (code: number, headers: Record<string, string>) => { writtenHead = { status: code, headers }; },
        end: (chunk: Buffer) => { writtenBody = chunk; },
      } as unknown as ServerResponse;
      await iconRouter({ req: { method: "GET" } as IncomingMessage, res: iconRes, pathname: "/api/v1/browser/passwords/favicon" });
      expect(status).toBe(400);
      queryOrigin = "https://unknown.example";
      await iconRouter({ req: { method: "GET" } as IncomingMessage, res: iconRes, pathname: "/api/v1/browser/passwords/favicon" });
      expect(status).toBe(404);
      expect(iconFetch).not.toHaveBeenCalled();
      queryOrigin = "https://example.com";
      await iconRouter({ req: { method: "GET" } as IncomingMessage, res: iconRes, pathname: "/api/v1/browser/passwords/favicon" });
      expect(writtenHead).toMatchObject({
        status: 200,
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'none'; sandbox" },
      });
      expect(writtenBody).toEqual(Buffer.from(iconBytes));
    } finally { iconFetch.mockRestore(); }
  });

  it("reuses a cached favicon from the same registrable domain and does not fetch a different origin", async () => {
    const history = new BrowserHistory(async () => { throw new Error("desktop_unused"); });
    const scope = { owner: "global", profile: null, current: () => true };
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const sibling = "https://www.example.com/favicon.ico";
    const unrelated = "https://www.other.test/favicon.ico";
    const fetched: string[] = [];
    const iconFetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url === sibling || url === unrelated) return new Response(bytes, { headers: { "Content-Type": "image/png" } });
      return new Response(null, { status: 404 });
    });
    try {
      await history.record(scope, [{ url: "https://www.example.com/home", title: "Home", visits: 2, lastVisited: 20 }], { iconUrl: sibling });
      await history.record(scope, [{ url: "https://www.other.test/home", title: "Other", visits: 1, lastVisited: 10 }], { iconUrl: unrelated });
      await history.record(scope, [{ url: "https://login.example.co.uk/start", title: "Shop", visits: 1, lastVisited: 30 }], { iconUrl: "https://login.example.co.uk/icon.png" });
      expect(await history.faviconForUrl(scope, "https://www.example.com/home", sibling)).toMatchObject({ type: "image/png" });
      expect(await history.faviconForUrl(scope, "https://www.other.test/home", unrelated)).toMatchObject({ type: "image/png" });
      fetched.length = 0;
      const shared = await history.faviconForOrigin(scope, "https://login.example.com", true);
      expect(shared?.body).toEqual(Buffer.from(bytes));
      expect(fetched).toEqual([]);
      const foreign = await history.faviconForOrigin(scope, "https://login.example.co.uk", true);
      expect(foreign).toBeNull();
      expect(fetched).toEqual(["https://login.example.co.uk/icon.png", "https://login.example.co.uk/favicon.ico"]);
      expect(fetched).not.toContain("https://www.example.co.uk/favicon.ico");
    } finally { iconFetch.mockRestore(); }
  });

  it("propagates sanitized commodore space avatars into browser state and viewerSnapshot and refreshes on spacesChanged", () => {
    const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
    const avatars = new Map<string, { base: number; tone: "amber" | "teal" | null }>([
      [commodoreBrowserSpaceId("c-bori"), { base: 17, tone: "amber" }],
      [commodoreBrowserSpaceId("c-world"), { base: 5, tone: "amber" }],
    ]);
    let avatarReadCount = 0;
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
      commodores: () => ["c-bori", "c-world", "c-unassigned"],
      spaceLabel: (_b, spaceId) => spaceId,
      spaceAvatars: (_b, spaceIds) => {
        avatarReadCount += 1;
        const out: Record<string, { base: number; tone: "amber" | "teal" | null }> = {};
        for (const id of spaceIds) {
          const look = avatars.get(id);
          if (look) out[id] = look;
        }
        return out;
      },
    });
    const emitted: ReturnType<BrowserService["state"]>[] = [];
    service.onState((state) => emitted.push(state));

    const initial = service.state(GLOBAL_BROWSER_OWNER_ID);
    // 4 spaces (default + 3 commodores) must trigger only a single batched avatar read.
    expect(avatarReadCount).toBe(1);
    expect(initial.spaces.find((s) => s.id === DESKTOP_BROWSER_DEFAULT_SPACE_ID)?.avatar).toBeUndefined();
    expect(initial.spaces.find((s) => s.id === commodoreBrowserSpaceId("c-bori"))?.avatar).toEqual({ base: 17, tone: null });
    expect(initial.spaces.find((s) => s.id === commodoreBrowserSpaceId("c-world"))?.avatar).toEqual({ base: 5, tone: "amber" });
    expect(initial.spaces.find((s) => s.id === commodoreBrowserSpaceId("c-unassigned"))?.avatar).toBeUndefined();

    // Updating a commodore avatar and calling spacesChanged() emits updated state and updates viewerSnapshot.
    avatars.set(commodoreBrowserSpaceId("c-world"), { base: 9, tone: "teal" });
    service.spacesChanged();
    expect(emitted.at(-1)?.spaces.find((s) => s.id === commodoreBrowserSpaceId("c-world"))?.avatar).toEqual({ base: 9, tone: "teal" });
    expect(
      service.viewerSnapshot(GLOBAL_BROWSER_OWNER_ID).chrome?.spaces.find((s) => s.id === commodoreBrowserSpaceId("c-world"))?.avatar,
    ).toEqual({ base: 9, tone: "teal" });
  });

  it("scopes non-login handoff to the requested tab, keeps manual/login space locks, interrupts wait_for on take, and classifies cross-objective tabRelation", async () => {
    const attached = new Set<string>();
    const answered = new Set<number>();
    const urls = new Map<string, string>();
    const engine = new DesktopEngine({
      publish: (snapshot: DesktopBrowserSnapshot) => queueMicrotask(() => {
        const attaching = snapshot.views.filter((view) => !attached.has(view.id));
        for (const view of attaching) { attached.add(view.id); urls.set(view.id, view.url); }
        const commands = snapshot.commands.filter((command) => !answered.has(command.id));
        const events: NonNullable<DesktopBrowserRelay["events"]>[number][] = [];
        const results = commands.map((command) => {
          answered.add(command.id);
          let result: Record<string, unknown> = {};
          if (command.method === "Runtime.evaluate") {
            result = { result: { value: urls.get(command.viewId) ?? "https://example.com/" } };
          } else if (command.method === "Page.navigate") {
            const url = String(command.params?.url ?? "https://example.com/");
            urls.set(command.viewId, url);
            result = { frameId: "frame-1" };
            events.push({ viewId: command.viewId, method: "Page.loadEventFired", params: {} });
          } else if (command.method === "Page.getNavigationHistory") {
            result = { currentIndex: 0, entries: [{ url: urls.get(command.viewId) ?? "about:blank", title: "" }] };
          }
          return { id: command.id, result };
        });
        if (attaching.length || results.length || events.length) {
          engine.relay("local", {
            attached: attaching.map((view) => view.id),
            results,
            events,
          });
        }
      }),
      log: () => {},
    });
    engine.subscriberOpened("local");
    engine.setHost("local");
    const spaceId = commodoreBrowserSpaceId("c-c1b2b5");
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
      commodores: () => ["c-c1b2b5"],
      spaceLabel: () => "Seed 1",
      actorLabel: (id) => (id === "agent-a" ? "Agent A" : id === "agent-b" ? "Agent B" : ""),
    });
    const tools = new Map(createBrowserToolSpecs({
      service,
      screenshots: { save: () => "/tmp/unused.jpg" } as never,
    }).map((spec) => [spec.id, spec]));
    const parse = (res: { content: { text?: string }[] }) => JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
    const callerA = { participantId: "agent-a", spaceId, ownerId: "obj-a" };
    const callerB = { participantId: "agent-b", spaceId, ownerId: "obj-b" };
    const exec = async (name: string, args: Record<string, unknown>, caller: typeof callerA) => (
      await tools.get(name)!.execute(args, {
        cwd: "/tmp",
        sessionLabel: BROWSER_GLOBAL_ID,
        signal: new AbortController().signal,
        ...caller,
      } as Parameters<ReturnType<typeof createBrowserToolSpecs>[number]["execute"]>[1])
    ) as { content: { text?: string }[]; isError: boolean };
    const tabA = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/a", "agent", { caller: callerA });
    const tabB = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/b", "agent", { caller: callerB });
    await service.selectTab(BROWSER_GLOBAL_ID, tabA.id);

    // C1: non-login handoff locks only Tab A; unrelated Tab B keeps working.
    const generalHandoff = exec("handoff", { action: "request", kind: "general", reason: "Pick deploy environment" }, callerA);
    await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).spaces.find((s) => s.id === spaceId)).toMatchObject({
      control: "user",
      controlScope: "tab",
      controlTabId: tabA.id,
    }));

    const blockedOnTabA = await exec("computer", { action: "type", text: "nope", tabId: tabA.id }, callerA);
    expect(blockedOnTabA.isError).toBe(true);
    expect(parse(blockedOnTabA)).toMatchObject({
      error: "browser_user_in_control",
      spaceId,
      scope: "tab",
      controlledBy: "Agent A",
      reason: "Pick deploy environment",
      targetTabId: tabA.id,
      tabRelation: "same",
    });

    // Unrelated Agent B on Tab B succeeds (write + single-tab resize), while space-wide resize and show:true stay blocked.
    const allowedOnTabB = await exec("computer", { action: "type", text: "ok", tabId: tabB.id }, callerB);
    expect(allowedOnTabB.isError).toBe(false);
    const allowedResizeB = await exec("resize_window", { preset: "mobile", tabId: tabB.id }, callerB);
    expect(allowedResizeB.isError).toBe(false);
    const blockedSpaceResize = await exec("resize_window", { preset: "mobile" }, callerB);
    expect(blockedSpaceResize.isError).toBe(true);
    expect(parse(blockedSpaceResize)).toMatchObject({ error: "browser_user_in_control", scope: "tab", targetTabId: tabA.id });
    const blockedShowSelect = await exec("tabs_select", { tabId: tabB.id, show: true }, callerB);
    expect(blockedShowSelect.isError).toBe(true);
    expect(parse(blockedShowSelect)).toMatchObject({ error: "browser_user_in_control", scope: "tab", targetTabId: tabA.id });

    // B2 negative: Agent B's wait_for on Tab B is NOT interrupted by Agent A's tab-scoped handoff on Tab A.
    const waitB = await exec("wait_for", { condition: { url_contains: "/b" }, timeout_ms: 500, tabId: tabB.id }, callerB);
    expect(waitB.isError).toBe(false);
    expect(parse(waitB)).toMatchObject({ matched: true });

    service.setControl(BROWSER_GLOBAL_ID, spaceId, "return", undefined, "completed");
    await generalHandoff;

    // C1 login/shared-session safety: login handoff locks the entire space (Agent B on Tab B is blocked) + B5 tabRelation="different".
    const loginHandoff = exec("handoff", { action: "request", kind: "login", reason: "Sign in to staging account" }, callerA);
    await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).spaces.find((s) => s.id === spaceId)).toMatchObject({
      control: "user",
      controlScope: "space",
      controlTabId: null,
    }));
    const blockedDuringLogin = await exec("computer", { action: "type", text: "blocked", tabId: tabB.id }, callerB);
    expect(blockedDuringLogin.isError).toBe(true);
    expect(parse(blockedDuringLogin)).toMatchObject({
      error: "browser_user_in_control",
      spaceId,
      scope: "space",
      controlledBy: "Agent A",
      reason: "Sign in to staging account",
      targetTabId: tabA.id,
      tabRelation: "different",
    });
    service.setControl(BROWSER_GLOBAL_ID, spaceId, "return", undefined, "completed");
    await loginHandoff;

    // B2 + B5: explicit manual Take control immediately terminates in-flight wait_for (well under 12s timeout)
    // and reports tabRelation="different" when another Objective's tab in the same commodore space is displayed.
    const waitStarted = Date.now();
    const longWait = exec("wait_for", { condition: { url_contains: "/never-matches" }, timeout_ms: 12_000, tabId: tabB.id }, callerB);
    setTimeout(() => { service.setControl(BROWSER_GLOBAL_ID, spaceId, "take"); }, 40);
    const waitRes = await longWait;
    const waitElapsed = Date.now() - waitStarted;
    expect(waitRes.isError).toBe(true);
    expect(waitElapsed).toBeLessThan(1500);
    expect(parse(waitRes)).toMatchObject({
      error: "browser_user_in_control",
      spaceId,
      scope: "space",
      controlledBy: "user",
      targetTabId: null,
      tabRelation: "different",
    });

    // B5: switching displayed tab to Tab B flips Agent B's tabRelation to "same"; default-space foreign tab stays "unknown".
    await service.selectTab(BROWSER_GLOBAL_ID, tabB.id);
    const blockedOnSameTab = await exec("computer", { action: "type", text: "blocked", tabId: tabB.id }, callerB);
    expect(parse(blockedOnSameTab)).toMatchObject({ error: "browser_user_in_control", tabRelation: "same" });

    const defaultSpaceTab = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/user", "user");
    const defaultAgent = { participantId: "solo-a", spaceId: DESKTOP_BROWSER_DEFAULT_SPACE_ID, ownerId: "solo-a" };
    const defaultAgentTab = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/solo", "agent", { caller: defaultAgent });
    await service.selectTab(BROWSER_GLOBAL_ID, defaultSpaceTab.id);
    expect(service.tabRelation(BROWSER_GLOBAL_ID, defaultAgent, defaultAgentTab.id)).toBe("unknown");
  });

  it("propagates default-space human-tab collaboration only from trusted Admiral connections while preserving containment, spoofing defense, explicit locks, and human ownership", async () => {
    const attached = new Set<string>();
    const answered = new Set<number>();
    const urls = new Map<string, string>();
    const engine = new DesktopEngine({
      publish: (snapshot: DesktopBrowserSnapshot) => queueMicrotask(() => {
        const attaching = snapshot.views.filter((view) => !attached.has(view.id));
        for (const view of attaching) { attached.add(view.id); urls.set(view.id, view.url); }
        const commands = snapshot.commands.filter((command) => !answered.has(command.id));
        const events: NonNullable<DesktopBrowserRelay["events"]>[number][] = [];
        const results = commands.map((command) => {
          answered.add(command.id);
          let result: Record<string, unknown> = {};
          if (command.method === "Runtime.evaluate") {
            result = { result: { value: urls.get(command.viewId) ?? "https://example.com/" } };
          } else if (command.method === "Page.navigate") {
            const url = String(command.params?.url ?? "https://example.com/");
            urls.set(command.viewId, url);
            result = { frameId: "frame-1" };
            events.push({ viewId: command.viewId, method: "Page.loadEventFired", params: {} });
          } else if (command.method === "Page.getNavigationHistory") {
            result = { currentIndex: 0, entries: [{ url: urls.get(command.viewId) ?? "about:blank", title: "" }] };
          }
          return { id: command.id, result };
        });
        if (attaching.length || results.length || events.length) {
          engine.relay("local", {
            attached: attaching.map((view) => view.id),
            results,
            events,
          });
        }
      }),
      log: () => {},
    });
    engine.subscriberOpened("local");
    engine.setHost("local");
    const cmdId = "00000000-0000-0000-0000-000000000099";
    const cmdSpace = commodoreBrowserSpaceId(cmdId);
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      desktop: engine,
      log: () => {},
      defaultProfile: { read: () => null, write: () => {} },
      commodores: () => [cmdId],
      spaceLabel: (_obj, spaceId) => (spaceId === cmdSpace ? "Commodore 99" : "Default"),
      actorLabel: (id) => (id === `admiral-session:${ADMIRAL_BROWSER_SCOPE_ID}` ? "Admiral" : id),
    });
    const spoofObjectiveRecord = { id: ADMIRAL_BROWSER_SCOPE_ID, title: "Spoofed Objective" } as never;
    const browser = createBrowserMcpHost({
      service,
      objectiveRecords: () => [spoofObjectiveRecord],
      resolveObjective: (id) => (id === ADMIRAL_BROWSER_SCOPE_ID ? spoofObjectiveRecord : null),
      commodoreExists: (id) => id === cmdId,
      screenshots: { release: () => {}, cleanup: () => {} } as never,
    });

    const connectClient = async (embeddedServer: unknown, name: string) => {
      const [c, s] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name, version: "1" });
      await (embeddedServer as { instance: McpServer }).instance.connect(s);
      await client.connect(c);
      return client;
    };
    const parse = (res: Awaited<ReturnType<Client["callTool"]>>) =>
      JSON.parse(String(((res.content as { text?: string }[])[0]?.text) ?? "{}")) as Record<string, unknown>;

    // Spoofing rejections on MCP host boundary
    expect(() => browser.connectPlugin({ pluginId: "admiral", scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled: () => true })).toThrow("browser_scope_invalid");
    expect(() => browser.connectAdmiralPlugin({ scopeId: cmdSpace, enabled: () => true })).toThrow("browser_scope_invalid");

    const admiralConn = browser.connectAdmiralPlugin({ scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled: () => true });
    const spoofPluginConn = browser.connectPlugin({ pluginId: "another", scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled: () => true });
    const commodoreConn = browser.connectPlugin({ pluginId: "commodore", scopeId: cmdSpace, enabled: () => true });
    const admiralClient = await connectClient(admiralConn.embeddedServer, "admiral");
    const spoofPluginClient = await connectClient(spoofPluginConn.embeddedServer, "spoof-plugin");
    const commodoreClient = await connectClient(commodoreConn.embeddedServer, "commodore");

    try {
      // Tool descriptions & instructions reflect each caller's actual policy
      const admiralTools = (await admiralClient.listTools()).tools;
      const spoofTools = (await spoofPluginClient.listTools()).tools;
      expect(admiralConn.instructions).toContain("user-opened tabs");
      expect(admiralConn.instructions).toContain("without force");
      expect(admiralTools.find((t) => t.name === "tabs_context")?.description).toContain("default-space tabs");
      expect(admiralTools.find((t) => t.name === "tabs_close")?.description).toContain("without force");
      expect(spoofPluginConn.instructions).toContain("others' default-space tabs require explicit tabId and are read-only");
      expect(spoofTools.find((t) => t.name === "tabs_close")?.description).not.toContain("user-opened tab in the default space");

      // Create tabs: two human default-space tabs, one non-admiral default-space tab, one commodore-space tab
      const humanTabA = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/human-a", "user");
      const humanTabB = await service.createTab(BROWSER_GLOBAL_ID, "https://example.com/human-b", "user");
      const otherSessionTab = parse(await spoofPluginClient.callTool({ name: "tabs_create", arguments: {} })).tabId as string;
      const commodoreTab = parse(await commodoreClient.callTool({ name: "tabs_create", arguments: {} })).tabId as string;

      // 1) Admiral sees human default-space tabs in normal tabs_context (without all:true), with owner:"user" and no readOnly;
      //    other session's default-space tab and commodore tab stay excluded (readOnly / yours:false under all:true).
      const admiralNormalCtx = parse(await admiralClient.callTool({ name: "tabs_context", arguments: {} })) as {
        tabs: { tabId: string; owner?: string; ownedByYou?: boolean; writesBlocked?: boolean }[];
      };
      expect(admiralNormalCtx.tabs.map((t) => t.tabId)).toEqual([humanTabA.id, humanTabB.id]);
      expect(admiralNormalCtx.tabs.find((t) => t.tabId === humanTabA.id)).toMatchObject({ owner: "user" });
      expect(admiralNormalCtx.tabs.find((t) => t.tabId === humanTabA.id)?.ownedByYou).toBeUndefined();

      const admiralAllCtx = parse(await admiralClient.callTool({ name: "tabs_context", arguments: { all: true } })) as {
        spaces: { id: string; yours: boolean; tabs: { tabId: string; readOnly?: boolean }[] }[];
      };
      const admiralDefaultSpace = admiralAllCtx.spaces.find((s) => s.id === DESKTOP_BROWSER_DEFAULT_SPACE_ID)!;
      expect(admiralDefaultSpace.yours).toBe(true);
      expect(admiralDefaultSpace.tabs.find((t) => t.tabId === humanTabA.id)?.readOnly).toBeUndefined();
      expect(admiralDefaultSpace.tabs.find((t) => t.tabId === otherSessionTab)?.readOnly).toBe(true);
      expect(admiralAllCtx.spaces.find((s) => s.id === cmdSpace)?.yours).toBe(false);

      // 2) Ordinary human tab selection does NOT block Admiral collaboration
      await service.selectTab(BROWSER_GLOBAL_ID, humanTabA.id, true);
      expect((await admiralClient.callTool({ name: "tabs_select", arguments: { tabId: humanTabA.id, show: true } })).isError).not.toBe(true);
      expect((await admiralClient.callTool({ name: "navigate", arguments: { url: "https://example.com/collab", tabId: humanTabA.id } })).isError).not.toBe(true);
      expect((await admiralClient.callTool({ name: "javascript_tool", arguments: { code: "location.href", tabId: humanTabA.id } })).isError).not.toBe(true);
      expect((await admiralClient.callTool({ name: "resize_window", arguments: { width: 800, height: 600, tabId: humanTabA.id } })).isError).not.toBe(true);
      expect((await admiralClient.callTool({ name: "read_network_requests", arguments: { tabId: humanTabA.id } })).isError).not.toBe(true);

      // 3) Negative containment: Admiral cannot write/select/close other session's default tab or commodore space tab
      for (const foreignTabId of [otherSessionTab, commodoreTab]) {
        const write = await admiralClient.callTool({ name: "javascript_tool", arguments: { code: "1", tabId: foreignTabId } });
        expect(write.isError).toBe(true);
        expect(parse(write)).toMatchObject({ error: "browser_space_read_only" });
        const close = await admiralClient.callTool({ name: "tabs_close", arguments: { tabId: foreignTabId, force: true } });
        expect(close.isError).toBe(true);
        expect(parse(close)).toMatchObject({ error: "browser_space_foreign" });
      }

      // 4) Negative containment: non-Admiral default-space plugin (even with scopeId="admiral:primary") & Commodore stay blocked on human default tab
      const spoofNormalCtx = parse(await spoofPluginClient.callTool({ name: "tabs_context", arguments: {} })) as { tabs: { tabId: string }[] };
      expect(spoofNormalCtx.tabs.map((t) => t.tabId)).toEqual([otherSessionTab]);
      const spoofAllCtx = parse(await spoofPluginClient.callTool({ name: "tabs_context", arguments: { all: true } })) as {
        spaces: { id: string; tabs: { tabId: string; readOnly?: boolean }[] }[];
      };
      expect(spoofAllCtx.spaces.find((s) => s.id === DESKTOP_BROWSER_DEFAULT_SPACE_ID)?.tabs.find((t) => t.tabId === humanTabA.id)?.readOnly).toBe(true);
      for (const client of [spoofPluginClient, commodoreClient]) {
        const write = await client.callTool({ name: "navigate", arguments: { url: "https://example.com/nope", tabId: humanTabA.id } });
        expect(write.isError).toBe(true);
        expect(parse(write)).toMatchObject({ error: "browser_space_read_only" });
        const close = await client.callTool({ name: "tabs_close", arguments: { tabId: humanTabA.id, force: true } });
        expect(close.isError).toBe(true);
        expect(parse(close)).toMatchObject({ error: "browser_space_foreign" });
      }

      // Spoofed Objective record with id="admiral:primary" in default space also gets no human-tab collaboration
      const objConn = browser.connect();
      try {
        const objCaller = objConn.recordCaller(`chat:${ADMIRAL_BROWSER_SCOPE_ID}`);
        expect(objCaller).toBeTruthy();
        expect(objCaller?.spaceId).toBe(DESKTOP_BROWSER_DEFAULT_SPACE_ID);
        expect(objCaller?.defaultSpaceUserTabCollaboration).toBeUndefined();
        expect(service.agentTabs(BROWSER_GLOBAL_ID, objCaller!, false).tabs.map((t) => t.tabId)).toEqual([]);
        expect(() => service.assertOwnTab(BROWSER_GLOBAL_ID, objCaller!, humanTabA.id, { checkOwnership: true, force: true, action: "close" })).toThrow("Only tabs you can write to");
      } finally {
        await objConn.dispose();
      }

      // 5) Explicit manual control lock blocks Admiral writes AND close (even with force:true), while preserving reads and tabRelation
      await service.selectTab(BROWSER_GLOBAL_ID, humanTabA.id);
      service.setControl(BROWSER_GLOBAL_ID, DESKTOP_BROWSER_DEFAULT_SPACE_ID, "take");
      const lockedCtx = parse(await admiralClient.callTool({ name: "tabs_context", arguments: {} })) as {
        userControl?: { scope: string; writesBlocked: boolean };
        tabs: { tabId: string; writesBlocked?: boolean }[];
      };
      expect(lockedCtx.userControl).toMatchObject({ scope: "space", writesBlocked: true });
      expect(lockedCtx.tabs.find((t) => t.tabId === humanTabA.id)?.writesBlocked).toBe(true);
      expect((await admiralClient.callTool({ name: "read_console_messages", arguments: { tabId: humanTabA.id } })).isError).not.toBe(true);
      const lockedWrite = await admiralClient.callTool({ name: "javascript_tool", arguments: { code: "1", tabId: humanTabA.id } });
      expect(lockedWrite.isError).toBe(true);
      expect(parse(lockedWrite)).toMatchObject({ error: "browser_user_in_control", tabRelation: "same" });
      const lockedClose = await admiralClient.callTool({ name: "tabs_close", arguments: { tabId: humanTabA.id, force: true } });
      expect(lockedClose.isError).toBe(true);
      expect(parse(lockedClose)).toMatchObject({ error: "browser_user_in_control" });
      service.setControl(BROWSER_GLOBAL_ID, DESKTOP_BROWSER_DEFAULT_SPACE_ID, "return");

      // Login handoff lock also blocks Admiral writes and close
      const loginHandoff = admiralClient.callTool({ name: "handoff", arguments: { action: "request", kind: "login", reason: "Sign in" } });
      await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).spaces.find((s) => s.id === DESKTOP_BROWSER_DEFAULT_SPACE_ID)).toMatchObject({
        control: "user",
        controlScope: "space",
      }));
      const loginLockedClose = await admiralClient.callTool({ name: "tabs_close", arguments: { tabId: humanTabA.id, force: true } });
      expect(loginLockedClose.isError).toBe(true);
      expect(parse(loginLockedClose)).toMatchObject({ error: "browser_user_in_control", scope: "space" });
      service.setControl(BROWSER_GLOBAL_ID, DESKTOP_BROWSER_DEFAULT_SPACE_ID, "return", undefined, "completed");
      await loginHandoff;

      // 6) Close humanTabA WITHOUT force:true succeeds
      const closedRes = await admiralClient.callTool({ name: "tabs_close", arguments: { tabId: humanTabA.id } });
      expect(closedRes.isError).not.toBe(true);
      expect(service.state(BROWSER_GLOBAL_ID).tabs.some((t) => t.id === humanTabA.id)).toBe(false);

      // 7) Session cleanup closes Admiral-created tab while preserving humanTabB and its human ownership
      const admiralOwnTab = parse(await admiralClient.callTool({ name: "tabs_create", arguments: {} })).tabId as string;
      expect((await admiralClient.callTool({ name: "tabs_select", arguments: { tabId: humanTabB.id } })).isError).not.toBe(true);
      expect((await admiralClient.callTool({ name: "navigate", arguments: { url: "https://example.com/human-b-edited", tabId: humanTabB.id } })).isError).not.toBe(true);
      await admiralConn.dispose();
      const remainingIds = service.state(BROWSER_GLOBAL_ID).tabs.map((t) => t.id);
      expect(remainingIds).not.toContain(admiralOwnTab);
      expect(remainingIds).toContain(humanTabB.id);

      // Reconnecting Admiral confirms humanTabB still has owner:"user" (not Admiral)
      const admiralReconn = browser.connectAdmiralPlugin({ scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled: () => true });
      const admiralReconnClient = await connectClient(admiralReconn.embeddedServer, "admiral-reconn");
      try {
        const afterCtx = parse(await admiralReconnClient.callTool({ name: "tabs_context", arguments: {} })) as {
          tabs: { tabId: string; owner?: string; ownedByYou?: boolean }[];
        };
        expect(afterCtx.tabs.find((t) => t.tabId === humanTabB.id)).toMatchObject({ owner: "user" });
        expect(afterCtx.tabs.find((t) => t.tabId === humanTabB.id)?.ownedByYou).toBeUndefined();
      } finally {
        await admiralReconnClient.close();
        await admiralReconn.dispose();
      }
    } finally {
      await admiralClient.close();
      await spoofPluginClient.close();
      await commodoreClient.close();
      await admiralConn.dispose();
      await spoofPluginConn.dispose();
      await commodoreConn.dispose();
      await browser.dispose();
    }
  });
});
