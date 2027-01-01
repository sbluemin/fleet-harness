import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createBrowserHistoryStorage, readChromeHistory } from "../src/browser-history.js";
import { DESKTOP_BROWSER_CAPABILITIES_HEADER, DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY, DESKTOP_BROWSER_COMMANDS_EVENT, DESKTOP_BROWSER_EVENT, DESKTOP_BROWSER_EVENTS_PATH, DESKTOP_BROWSER_OWNER_HEADER, DESKTOP_BROWSER_PATH, DESKTOP_BROWSER_RECORD, DESKTOP_BROWSER_RECORD_CAPABILITY, DESKTOP_BROWSER_RELAY_PATH, DESKTOP_BROWSER_SHELL_VIEW, DESKTOP_BROWSER_VIEW_HEADER, type DesktopBrowserCommandsDelta, type DesktopBrowserRelay, type DesktopBrowserSnapshot, type DesktopRecordCommand, type DesktopRecordReply } from "@fleet-console/protocol/desktop";
import { EVENTS_TICKET_PATH } from "@fleet-console/protocol/foundation/events/contract";
import type { BaseWindow, WebContentsView } from "electron";
import { createHiddenBrowserParkingHost, parkedNativeBounds } from "../src/shell-window.js";

import { describe, expect, it, vi } from "vitest";

import { createDesktopBrowserViews, type PageHost } from "../src/browser-views.js";
import { matchBrowserShortcut, nextBrowserZoomFactor, resolveCloseTabShortcut, type BrowserShortcutCommand } from "../src/browser-shortcuts.js";
import { webRequestUrlMatches } from "./web-request-match.js";

describe("browser profile history storage boundary", () => {
  it("reads only a Chrome snapshot, contains durable writes, and clears history with its icons", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-history-contract-"));
    let source: DatabaseSync | null = null;
    try {
      const chrome = path.join(root, "chrome");
      const profile = path.join(chrome, "Profile 1");
      fs.mkdirSync(profile, { recursive: true });
      source = new DatabaseSync(path.join(profile, "History"));
      source.exec("PRAGMA journal_mode=WAL; CREATE TABLE urls (url TEXT, title TEXT, visit_count INTEGER, last_visit_time INTEGER, hidden INTEGER); INSERT INTO urls VALUES ('https://fixture.invalid/docs', 'Fixture title', 3, 13400000000000000, 0), ('https://hidden.invalid', 'Hidden', 1, 13400000000000000, 1)");
      const before = fs.readdirSync(profile).map((name) => [name, fs.readFileSync(path.join(profile, name))] as const);
      const entries = readChromeHistory({ profileId: "Profile 1", userDataDir: chrome, tempRoot: root });
      expect(entries).toEqual([{ url: "https://fixture.invalid/docs", title: "Fixture title", visits: 3, lastVisited: 1755526400000 }]);
      for (const [name, bytes] of before) expect(fs.readFileSync(path.join(profile, name))).toEqual(bytes);
      expect(fs.readdirSync(root).sort()).toEqual(["chrome"]);
      const browserRoot = path.join(root, "browser-profiles");
      const storage = createBrowserHistoryStorage(browserRoot);
      const initial = storage.command({ action: "read" }, "default");
      const data = JSON.stringify({ version: 1, entries, icons: { fixture: { type: "image/png", body: "aWNvbg==" } } });
      storage.command({ action: "write", data, revision: initial.revision }, "default");
      expect(createBrowserHistoryStorage(browserRoot).command({ action: "read" }, "default").data).toBe(data);
      expect(() => storage.command({ action: "write", data: "stale", revision: initial.revision }, "default")).toThrow("browser_history_changed");
      expect(() => storage.command({ action: "read" }, "../chrome")).toThrow("browser_profile_invalid");
      fs.symlinkSync(chrome, path.join(browserRoot, "linked"), "dir");
      expect(() => storage.command({ action: "read" }, "linked")).toThrow("browser_profile_invalid");
      storage.clear("default");
      expect(fs.existsSync(path.join(browserRoot, "default", "fleet-history.json"))).toBe(false);
      expect(storage.command({ action: "read" }, "default").data).toBeNull();
    } finally { source?.close(); fs.rmSync(root, { recursive: true, force: true }); }
  });
});

const REMOTE = "https://100.84.12.7:6768";

function view(id: string): DesktopBrowserSnapshot["views"][number] {
  return { id, objectiveId: "op-1", partition: "fleet-browser-1", profile: null, visible: false, url: "about:blank" };
}

type ViewRequestListener = (details: { url: string; requestHeaders: Record<string, string>; webContentsId?: number }, callback: (response: { requestHeaders?: Record<string, string>; cancel?: boolean }) => void) => void;

function deliverViewRequest(
  filter: { urls: readonly string[] } | null,
  listener: ViewRequestListener | null,
  details: { url: string; requestHeaders: Record<string, string>; webContentsId?: number },
): { called: boolean; requestHeaders?: Record<string, string>; cancel?: boolean } {
  if (!filter || !listener || !filter.urls.some((pattern) => webRequestUrlMatches(details.url, pattern))) return { called: false };
  let response: { requestHeaders?: Record<string, string>; cancel?: boolean } = {};
  listener(details, (next) => { response = next; });
  return { called: true, ...response };
}

/** 셸이 만든 네이티브 뷰 — 이 계약이 보는 것은 만들어졌는지, 닫혔는지, 어떤 CDP 명령을 받았는지뿐이다. */
type OpenHandler = (details: { url: string; disposition: string; features: string; frameName: string; postBody?: unknown }) => { action: string; createWindow?: unknown };
function fakeView(partition: string, created: Array<{ partition: string; closed: boolean; commands: string[]; sent?: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter; openHandler?: OpenHandler; loaded?: string[] }>): WebContentsView {
  const record = {
    partition,
    closed: false,
    commands: [] as string[],
    sent: [] as Array<{ method: string; params: Record<string, unknown> }>,
    contents: new EventEmitter(),
    filter: null as { urls: readonly string[] } | null,
    listener: null as ((details: { url: string; requestHeaders: Record<string, string>; webContentsId?: number }, callback: (response: { requestHeaders?: Record<string, string> }) => void) => void) | null,
    frameSubs: { begin: 0, end: 0 },
    bounds: vi.fn(),
    openHandler: undefined as OpenHandler | undefined,
    loaded: [] as string[],
  };
  created.push(record);
  // 페이지 이동은 뷰가 닫힐 때까지 끝나지 않다가 닫히면 거부된다 — 재기동 순간에 걸려 있던 명령.
  let rejectPending: (error: Error) => void = () => {};
  const contents = Object.assign(record.contents, {
    id: 41,
    session: { webRequest: {
      onBeforeSendHeaders: (filter: { urls: readonly string[] }, listener: typeof record.listener) => { record.filter = filter; record.listener = listener; },
      onHeadersReceived: () => {},
    } },
    debugger: Object.assign(new EventEmitter(), {
      attach: () => {},
      detach: () => {},
      isAttached: () => true,
      sendCommand: (method: string, params?: Record<string, unknown>) => {
        record.commands.push(method);
        record.sent.push({ method, params: params ?? {} });
        return method === "Page.navigate" ? new Promise((_resolve, reject) => { rejectPending = reject; }) : Promise.resolve({});
      },
    }),
    setWindowOpenHandler: (handler: OpenHandler) => { record.openHandler = handler; },
    getURL: () => "https://opener.example/page",
    invalidate: vi.fn(),
    executeJavaScriptInIsolatedWorld: async () => true,
    beginFrameSubscription: () => { record.frameSubs.begin += 1; },
    endFrameSubscription: () => { record.frameSubs.end += 1; },
    loadURL: async (url: string) => { record.loaded.push(url); },
    insertCSS: async () => "",
    isFocused: () => false,
    isDestroyed: () => record.closed,
    close: () => { record.closed = true; rejectPending(new Error("target closed")); },
  });
  return { webContents: contents, setBorderRadius: () => {}, setBounds: record.bounds, setVisible: () => {} } as unknown as WebContentsView;
}

/**
 * 원격 Console 이 셀프 업데이트로 재기동하면 셸에는 같은 origin 의 스트림이 끊겼다 다시 붙는 것으로만 보인다. 새 프로세스는
 * generation 과 명령 id 를 처음부터 다시 세므로, 셸이 옛 수명의 표를 들고 있으면 새 탭의 뷰를 만들지 못하고 Console 은
 * 부착을 기다리다 시간 초과로 실패한다(Desktop 을 다시 켜야만 풀리던 증상).
 */
describe("desktop native browser views across a Console restart", () => {
  // 셸 게이트: 페이지가 연 창을 새 탭으로 받을지 같은 뷰에서 열지(또는 열지 않을지)를 핸들러에서 동기로 정한다.
  it("opens page-opened windows as tabs only when the Console takes them, and keeps the same-view fallback and the address gate", async () => {
    let lifetime: DesktopBrowserSnapshot = { generation: 1, epoch: "gate", views: [view("view-a")], commands: [], popups: true };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const relays: DesktopBrowserRelay[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) { relays.push(JSON.parse(String(init?.body))); return new Response(null, { status: 204 }); }
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`)); } }));
      return new Response(null, { status: 404 });
    });
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter; openHandler?: OpenHandler; loaded?: string[] }> = [];
    const mainHost = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => mainHost, consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => fakeView(partition, created), product: () => "Chrome/150.0", userAgent: () => "Mozilla/5.0 Chrome/150.0", fetch: fetch as typeof globalThis.fetch,
    });
    await views.start(REMOTE);
    await vi.waitFor(() => expect(created[0]?.openHandler).toBeDefined());
    const open = created[0]!.openHandler!;
    const loaded = created[0]!.loaded!;
    await vi.waitFor(() => expect(loaded).toEqual(["about:blank"]));
    loaded.length = 0;
    const tab = { url: "https://links.example/next", disposition: "foreground-tab", features: "", frameName: "" };
    const shiftClick = { ...tab, disposition: "new-window" };
    const popup = { ...tab, disposition: "new-window", features: "width=400,height=300" };
    const update = async (next: Partial<DesktopBrowserSnapshot>, expectOpens: () => void) => {
      lifetime = { ...lifetime, ...next, generation: lifetime.generation + 1 };
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
      await vi.waitFor(expectOpens);
    };

    // 옛 Console(탭형 열기 표시 없음): 팝업만 새 창으로 받고, 탭형 열기와 Shift 클릭(new-window 이지만 기능이 비어 있다)은 같은 뷰에서 연다.
    expect(open(popup).action).toBe("allow");
    expect(open(tab).action).toBe("deny");
    expect(open(shiftClick).action).toBe("deny");
    expect(loaded).toEqual([tab.url, tab.url]);
    // 받을 만하지 않은 주소(data:)는 받는 Console 이든 아니든 새 탭으로도 같은 뷰로도 열지 않는다. 같은 출처 blob: 은 같은 뷰로 열린다.
    expect(open({ ...tab, url: "data:text/html,<b>x</b>" }).action).toBe("deny");
    expect(open({ ...tab, url: "blob:https://opener.example/1234" }).action).toBe("deny");
    expect(open({ ...tab, url: "blob:https://elsewhere.example/1234" }).action).toBe("deny");
    expect(loaded).toEqual([tab.url, tab.url, "blob:https://opener.example/1234"]);

    // 새 Console: 탭형 열기와 Shift 클릭도 새 탭으로 받는다. 그 뷰의 스페이스가 가득 찼다고 알리면 같은 뷰에서 연다(상한 초과).
    await update({ tabOpens: { full: [] } }, () => expect(open(tab).action).toBe("allow"));
    expect(open(shiftClick).action).toBe("allow");
    expect(open({ ...tab, url: "data:text/html,x" }).action).toBe("deny");
    // 수정키 클릭은 Chromium 이 webContents 를 만들지 않는다 — 셸이 직접 뷰를 만들어 알린다(백그라운드는 표시). 그 뷰는 about:blank 에 서고
    // Console 이 준비한 뒤 주소로 보낸다. POST 열기는 붙잡지 않고 셸이 본문째 적재하며 Console 은 이동 없이 등록만 한다.
    const popups = () => relays.flatMap((relay) => relay.popups ?? []);
    (open({ ...tab, disposition: "background-tab" }).createWindow as (options: object) => unknown)({});
    await vi.waitFor(() => expect(popups()).toEqual([{ viewId: expect.stringMatching(/^popup-/u), openerViewId: "view-a", url: tab.url, background: true }]));
    expect(created).toHaveLength(2);
    expect(created[1]!.loaded).toEqual(["about:blank"]);
    const post = { data: [{ type: "rawData", bytes: Buffer.from("k=v") }], contentType: "application/x-www-form-urlencoded" };
    (open({ ...tab, postBody: post }).createWindow as (options: object) => unknown)({});
    await vi.waitFor(() => expect(popups()).toHaveLength(2));
    expect(popups()[1]).toEqual({ viewId: expect.stringMatching(/^popup-/u), openerViewId: "view-a", url: tab.url, loaded: true });
    expect(created[2]!.loaded).toEqual(["about:blank", tab.url]);
    // 창 기능 팝업은 그 플래그를 함께 싣는다 — Console 이 닫은 뒤 선택에서 탭형 열기와 구별한다. 탭형(백그라운드·POST)에는 없다.
    (open(popup).createWindow as (options: object) => unknown)({});
    await vi.waitFor(() => expect(popups()).toHaveLength(3));
    expect(popups()[2]).toEqual({ viewId: expect.stringMatching(/^popup-/u), openerViewId: "view-a", url: tab.url, windowPopup: true });
    await update({ tabOpens: { full: ["view-a"] } }, () => expect(open(tab).action).toBe("deny"));
    expect(open(popup).action).toBe("allow");
    expect(loaded.at(-1)).toBe(tab.url);
    views.stop();
  });

  it("rebuilds views and runs commands from a restarted Console on the same origin", async () => {
    let lifetime: DesktopBrowserSnapshot = {
      generation: 58, epoch: "before", views: [view("view-old")],
      commands: [{ id: 1, viewId: "view-old", method: "Page.navigate", params: {} }],
    };
    const relays: DesktopBrowserRelay[] = [];
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) { relays.push(JSON.parse(String(init?.body))); return new Response(null, { status: 204 }); }
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter }> = [];
    const mainHost = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const childHost = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1000, height: 760 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    let target: { host: PageHost; page: { x: number; y: number; width: number; height: number } } | null = null;
    const surface = { apply: vi.fn(), target: () => target, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() };
    const views = createDesktopBrowserViews({
      shell: () => mainHost,
      consoleContents: () => null,
      surface,
      createView: (partition) => fakeView(partition, created),
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(REMOTE);
    await vi.waitFor(() => expect(created[0]?.commands).toContain("Page.navigate"));

    // 재기동: 옛 스트림이 끝나고, 같은 origin 의 새 프로세스가 generation 1·명령 id 1 로 다시 센다.
    lifetime = { generation: 1, epoch: "after", views: [view("view-new")], commands: [{ id: 1, viewId: "view-new", method: "Runtime.evaluate", params: {} }] };
    const hellosBefore = relays.filter((relay) => relay.hello).length;
    streams[0]!.close();

    await vi.waitFor(() => {
      expect(created).toHaveLength(2);
      expect(created[1]?.commands).toContain("Runtime.evaluate");
    }, { timeout: 5_000 });
    expect(created[0]?.closed).toBe(true);
    // 새 프로세스는 이 셸을 모른다 — 부착과 자기소개가 그쪽으로 다시 간다.
    await vi.waitFor(() => expect(relays.some((relay) => relay.attached?.includes("view-new"))).toBe(true));
    expect(relays.filter((relay) => relay.hello).length).toBe(hellosBefore + 1);
    // 옛 프로세스의 명령 1 이 뷰와 함께 거부돼도 그 답은 같은 id 를 쓰는 새 프로세스의 명령 1 을 풀지 않는다.
    await vi.waitFor(() => expect(relays.flatMap((relay) => relay.results ?? []).some((result) => result.id === 1 && result.error === undefined)).toBe(true));
    expect(relays.flatMap((relay) => relay.results ?? []).filter((result) => result.error !== undefined)).toEqual([]);
    // 표면이 열리면(독립 창) 표시 탭의 페이지가 그 창의 페이지 자리에 서고, 자리가 바뀌면 같은 틱에 따라온다.
    lifetime = { ...lifetime, generation: 2, surface: { id: "surface-one", browserId: "op-1", mode: "window" }, views: [{ ...view("view-new"), visible: true }] };
    target = { host: childHost, page: { x: 54, y: 52, width: 946, height: 708 } };
    const update = () => streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    update();
    await vi.waitFor(() => expect(childHost.present).toHaveBeenCalled());
    const native = childHost.present.mock.calls[0]![0];
    expect(native.setBounds).toHaveBeenLastCalledWith({ x: 54, y: 52, width: 946, height: 708 });
    target = { host: childHost, page: { x: 54, y: 52, width: 1146, height: 848 } };
    views.places();
    expect(native.setBounds).toHaveBeenLastCalledWith({ x: 54, y: 52, width: 1146, height: 848 });
    expect(created).toHaveLength(2);
    expect(created[1]?.closed).toBe(false);
    // 표면이 사라지면(창을 접거나 닫음) 뷰는 닫히지 않고 메인 창 뒤에 주차된다.
    target = null;
    views.places();
    expect(childHost.remove).toHaveBeenLastCalledWith(native);
    expect(mainHost.park).toHaveBeenLastCalledWith(native);
    expect(created[1]?.closed).toBe(false);
    views.stop();
    expect(created[1]?.closed).toBe(true);
    expect(surface.dispose).toHaveBeenCalled();
  });

  it("parks views behind Console below the caption buttons without shrinking their viewport", () => {
    const content = { x: 0, y: 0, width: 1200, height: 800 };
    expect(parkedNativeBounds({ width: 900, height: 700 }, content)).toEqual({ x: 0, y: 52, width: 900, height: 700 });
    expect(parkedNativeBounds({ width: 5000, height: 5000 }, content)).toEqual({ ...content, y: 52 });
    expect(parkedNativeBounds(content, { ...content, height: 32 }).y).toBe(31);
  });
});

describe("managed browser auth and on-demand frames", () => {
  const ORIGIN = "http://127.0.0.1:4310";

  it("sends the lock token and access path, tracks watch lifecycle for unified GPU streaming without legacy HTTP frame posts or beginFrameSubscription", async () => {
    let lifetime: DesktopBrowserSnapshot = { generation: 1, epoch: "life", views: [view("view-1")], commands: [{ id: 1, viewId: "view-1", method: "Runtime.evaluate", params: {} }] };
    const relays: DesktopBrowserRelay[] = [];
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const headerOf = (init?: RequestInit): Headers => new Headers(init?.headers);
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) { relays.push(JSON.parse(String(init?.body))); return new Response(null, { status: 204 }); }
      if (url.pathname === DESKTOP_BROWSER_PATH || url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        expect(headerOf(init).get("authorization")).toBe("Bearer lock-token");
        expect(headerOf(init).get(DESKTOP_BROWSER_OWNER_HEADER)).toBe("owner-1");
        if (url.pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter; frameSubs: { begin: number; end: number } }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const nativeViews: WebContentsView[] = [];
    const watchEvents: Array<{ viewId: string; watching: boolean }> = [];
    const closedViews: string[] = [];
    const captureCalls: number[] = [];
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => { const native = fakeView(partition, created); nativeViews.push(native); return native; },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      auth: () => ({ token: "lock-token", ownerId: "owner-1" }),
      hostLabel: () => "desk",
      platform: "darwin",
      accessPath: "wsl",
      captureViewerFrame: async (_view, options) => {
        captureCalls.push(options.profile.quality);
        return { jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xd9]), width: 320, height: 180, cssWidth: 500, cssHeight: 850 };
      },
      onWatch: (viewId, watching) => { watchEvents.push({ viewId, watching }); },
      onViewClosed: (viewId) => { closedViews.push(viewId); },
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(ORIGIN);
    await vi.waitFor(() => expect(relays.flatMap((relay) => relay.results ?? []).some((result) => result.id === 1)).toBe(true));
    // 집 콘솔은 http다. 가드 필터가 https만 보면 SSE에 뷰 출처가 붙지 않는다.
    const marked = created[0] as typeof created[0] & { filter: { urls: readonly string[] } | null; listener: ((details: { url: string; requestHeaders: Record<string, string>; webContentsId?: number }, callback: (response: { requestHeaders?: Record<string, string> }) => void) => void) | null };
    const headers: Record<string, string> = { [DESKTOP_BROWSER_VIEW_HEADER]: "spoofed" };
    const delivered = deliverViewRequest(marked.filter, marked.listener, { url: `${ORIGIN}${EVENTS_TICKET_PATH}`, requestHeaders: headers, webContentsId: 41 });
    expect(delivered.called).toBe(true);
    expect(delivered.requestHeaders?.[DESKTOP_BROWSER_VIEW_HEADER]).toBe("view-1");
    expect(relays.some((relay) => relay.hello?.accessPath === "wsl" && relay.hello.hostLabel === "desk" && relay.hello.platform === "darwin")).toBe(true);
    expect(headerOf(fetch.mock.calls.find((call) => String(call[0]).includes(DESKTOP_BROWSER_RELAY_PATH))?.[1]).get("authorization")).toBe("Bearer lock-token");
    expect(views.getViewForStream?.("view-1")?.watching).toBe(false);

    // 원격 감시 시작 시 권한·파일 선택기 가로채기·onWatch 만 활성화하고, 구 HTTP POST/beginFrameSubscription/자동 screencast 는 돌리지 않는다.
    publish({ ...lifetime, generation: 2, watchedViewIds: ["view-1"], commands: [{ id: 2, viewId: "view-1", method: "Runtime.evaluate", params: {} }] });
    await vi.waitFor(() => expect(watchEvents).toEqual([{ viewId: "view-1", watching: true }]));
    await vi.waitFor(() => expect(relays.flatMap((relay) => relay.results ?? []).some((result) => result.id === 2)).toBe(true));
    expect(views.getViewForStream?.("view-1")?.watching).toBe(true);
    expect(created[0]!.sent).toContainEqual({ method: "Page.setInterceptFileChooserDialog", params: { enabled: true } });
    expect(created[0]!.frameSubs).toEqual({ begin: 0, end: 0 });
    expect(created[0]!.commands).not.toContain("Page.startScreencast");
    expect(captureCalls).toHaveLength(0);

    // 감시 종료 시 onWatch(false) 및 파일 선택기 해제를 알린다.
    publish({ ...lifetime, generation: 3, watchedViewIds: [] });
    await vi.waitFor(() => expect(watchEvents).toEqual([{ viewId: "view-1", watching: true }, { viewId: "view-1", watching: false }]));
    expect(views.getViewForStream?.("view-1")?.watching).toBe(false);
    expect(created[0]!.sent).toContainEqual({ method: "Page.setInterceptFileChooserDialog", params: { enabled: false } });
    expect(created[0]!.closed).toBe(false);

    // 보던 페이지가 스스로 닫히면(window.close) 뷰가 webContents 를 먼저 잃은 채 디버거 detach 가 온다.
    // 메인 프로세스 예외 없이 정리를 끝내고 onViewClosed 와 Console detached 를 알려야 한다.
    publish({ ...lifetime, generation: 4, watchedViewIds: ["view-1"] });
    await vi.waitFor(() => expect(views.getViewForStream?.("view-1")?.watching).toBe(true));
    const pageDebugger = (created[0]!.contents as EventEmitter & { debugger: EventEmitter }).debugger;
    (nativeViews[0] as unknown as { webContents?: unknown }).webContents = undefined;
    expect(() => pageDebugger.emit("detach", {}, "target closed")).not.toThrow();
    expect(shell.remove).toHaveBeenCalledWith(nativeViews[0]);
    expect(closedViews).toEqual(["view-1"]);
    await vi.waitFor(() => expect(relays.flatMap((relay) => relay.detached ?? [])).toContain("view-1"));
    views.stop();
  });

  it("drives shared JPEG fallback via setStreamJpegFallback with initial static frame and CDP screencast without HTTP frame posts", async () => {
    let lifetime: DesktopBrowserSnapshot = { generation: 1, epoch: "life", views: [view("view-1")], commands: [] };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      if (url.pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter; frameSubs: { begin: number; end: number } }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    let releaseCapture: (() => void) | null = null;
    const initialJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x10]);
    let clock = 5_000;
    const timers = new Set<() => void>();
    const visible = vi.fn();
    const throttle = vi.fn();
    const focus = "Emulation.setFocusEmulationEnabled";
    const focusStates = () => created[0]!.sent.filter(({ method }) => method === focus).map(({ params }) => params.enabled);
    let confirmFocus!: () => void;
    const firstFocus = new Promise<void>((done) => { confirmFocus = done; });
    let painted!: () => void;
    const repaint = vi.fn(() => new Promise<void>((done) => { painted = done; }));
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => {
        const page = fakeView(partition, created);
        page.setVisible = visible;
        const send = page.webContents.debugger.sendCommand;
        page.webContents.debugger.sendCommand = async (method, params) => {
          const reply = send(method, params);
          if (method === focus && params?.enabled) await firstFocus;
          return reply;
        };
        Object.assign(page.webContents, { setBackgroundThrottling: throttle, invalidate: vi.fn(), executeJavaScriptInIsolatedWorld: repaint });
        return page;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      auth: () => ({ token: "lock-token", ownerId: "owner-1" }),
      hostLabel: () => "desk",
      platform: "darwin",
      accessPath: "wsl",
      captureViewerFrame: () => new Promise((resolve) => {
        releaseCapture = () => resolve({ jpeg: initialJpeg, width: 320, height: 180, cssWidth: 506, cssHeight: 848 });
      }),
      now: () => clock,
      schedule: (cb, ms) => {
        const fire = () => { if (timers.delete(fire)) cb(); };
        timers.add(fire);
        if (ms === 0) queueMicrotask(fire);
        return fire;
      },
      cancel: (handle) => { timers.delete(handle as () => void); },
      fetch: fetch as typeof globalThis.fetch,
    });
    const screencastParams = (): Record<string, unknown>[] => created[0]!.sent.filter((command) => command.method === "Page.startScreencast").map((command) => command.params);
    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(1));
      created[0]!.contents.emit("did-start-loading");
      for (const fire of [...timers]) fire();
      expect(visible).not.toHaveBeenCalledWith(false);
      created[0]!.contents.emit("did-stop-loading");
      expect(visible).not.toHaveBeenCalledWith(false);
      for (const fire of [...timers]) fire();
      expect(visible).toHaveBeenLastCalledWith(false);
      expect(throttle).toHaveBeenLastCalledWith(true);
      expect(focusStates()).toEqual([]);
      // 한 번의 깨우기를 공유하되 첫 paint 전의 낡은 표면은 채팅 캡처와 원격 구독 모두에 내주지 않는다.
      publish({ ...lifetime, generation: 2, watchedViewIds: ["view-1"], commands: [
        { id: 1, viewId: "view-1", method: "Page.captureScreenshot", params: { format: "jpeg" } },
      ] });
      await vi.waitFor(() => expect(focusStates()).toEqual([true]));
      expect(repaint).not.toHaveBeenCalled();
      confirmFocus();
      await vi.waitFor(() => expect(repaint).toHaveBeenCalledOnce());
      expect(visible).toHaveBeenLastCalledWith(true);
      expect(throttle).toHaveBeenLastCalledWith(false);
      expect(created[0]!.commands).not.toContain("Page.captureScreenshot");
      expect(views.getViewForStream?.("view-1")?.watching).toBe(false);
      painted();
      await vi.waitFor(() => expect(created[0]!.commands).toContain("Page.captureScreenshot"));
      await vi.waitFor(() => expect(views.getViewForStream?.("view-1")?.watching).toBe(true));

      // 폴백을 켜기 전에는 Page.startScreencast 가 시작되지 않는다(GPU 캡처와 동시 실행 금지).
      expect(screencastParams()).toHaveLength(0);

      // 통합 송신기가 JPEG 폴백을 요청하면 Page.startScreencast + 정적 페이지 첫 프레임 단발 캡처가 동작한다.
      const delivered: Array<{ jpeg: Buffer; width: number; height: number; cssWidth?: number; cssHeight?: number }> = [];
      views.setStreamJpegFallback?.("view-1", {
        quality: "balanced",
        onFrame: (frame) => delivered.push(frame),
      });
      expect(screencastParams()).toHaveLength(1);
      expect(screencastParams()[0]).toMatchObject({ format: "jpeg", quality: 72, maxWidth: 1280, everyNthFrame: 1 });
      await vi.waitFor(() => expect(releaseCapture).not.toBeNull());
      releaseCapture!();
      await vi.waitFor(() => expect(delivered).toHaveLength(1));
      expect(delivered[0]!.jpeg.equals(initialJpeg)).toBe(true);
      expect(delivered[0]!.cssWidth).toBe(506);
      expect(delivered[0]!.cssHeight).toBe(848);

      // Page.screencastFrame 은 즉시 ack 하고 onFrame 으로 전달한다.
      const page = created[0]!.contents as EventEmitter & { debugger: EventEmitter };
      const streamed = Buffer.from([0xff, 0xd8, 0xff, 0xd9, 0x01]);
      clock += 100;
      page.debugger.emit("message", {}, "Page.screencastFrame", { data: streamed.toString("base64"), metadata: { deviceWidth: 506, deviceHeight: 848 }, sessionId: 3 });
      await vi.waitFor(() => expect(delivered).toHaveLength(2));
      expect(delivered[1]!.jpeg.equals(streamed)).toBe(true);
      expect(delivered[1]!.cssWidth).toBe(506);
      expect(delivered[1]!.cssHeight).toBe(848);
      expect(created[0]!.commands).toContain("Page.screencastFrameAck");

      // 화질 변경 시 기존 스크린캐스트를 중지하고 새 프로필로 재시작한다.
      views.setStreamJpegFallback?.("view-1", {
        quality: "high",
        onFrame: (frame) => delivered.push(frame),
      });
      expect(screencastParams()).toHaveLength(2);
      expect(screencastParams()[1]).toMatchObject({ quality: 85, maxWidth: 1920 });
      expect(created[0]!.commands).toContain("Page.stopScreencast");

      // 감시가 끝나면 폴백 스크린캐스트도 즉시 멈추고 구 HTTP POST 는 0회다.
      publish({ ...lifetime, generation: 3, watchedViewIds: [] });
      await vi.waitFor(() => expect(created[0]!.commands.filter((method) => method === "Page.stopScreencast")).toHaveLength(2));
      for (const fire of [...timers]) fire();
      expect(visible).toHaveBeenLastCalledWith(false);
      expect(focusStates()).toEqual([true, false]);
      publish({ ...lifetime, generation: 4, views: [{ ...view("view-1"), agent: true }] });
      await vi.waitFor(() => expect(repaint).toHaveBeenCalledTimes(2));
      expect(focusStates()).toEqual([true, false, true]);
      await vi.waitFor(() => expect(visible).toHaveBeenLastCalledWith(true));
      painted();
      await vi.waitFor(() => expect(timers.size).toBe(0));
      publish({ ...lifetime, generation: 5, views: [view("view-1")] });
      await vi.waitFor(() => expect(timers.size).toBeGreaterThan(0));
      for (const fire of [...timers]) fire();
      // 구형 Console 이 직접 켠 포커스도 유휴 진입 시 해제한다.
      publish({ ...lifetime, generation: 6, commands: [{ id: 2, viewId: "view-1", method: focus, params: { enabled: true } }] });
      await vi.waitFor(() => expect(timers.size).toBeGreaterThan(0));
      for (const fire of [...timers]) fire();
      expect(focusStates()).toEqual([true, false, true, false, true, false]);
      publish({ ...lifetime, generation: 7, commands: [{ id: 3, viewId: "view-1", method: "Input.insertText", params: { text: "x" } }] });
      await vi.waitFor(() => expect(repaint).toHaveBeenCalledTimes(3));
      expect(created[0]!.commands).not.toContain("Input.insertText");
      painted();
      await vi.waitFor(() => expect(created[0]!.commands).toContain("Input.insertText"));
    } finally {
      views.stop();
    }
    expect(timers.size).toBe(0);
  });

  it("keeps view bounds on the surface page and leaves the logical viewport to the console emulation", async () => {
    const ORIGIN = "http://127.0.0.1:4310";
    let lifetime: DesktopBrowserSnapshot = { generation: 1, epoch: "life", views: [{ ...view("shown"), visible: true }, view("parked")], commands: [] };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      if (url.pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: Array<{ bounds: ReturnType<typeof vi.fn> }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 900, height: 700 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const page = { x: 10, y: 20, width: 900, height: 700 };
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    const chrome = (setBy: "user" | "agent") => ({
      browserId: "global", spaces: [], tabs: [], activeTabId: null,
      viewport: { preset: "responsive" as const, width: 500, height: 850, setBy },
      driving: false, profile: null, defaultProfile: null, available: true, reason: null as "desktop_required" | "shared" | null,
    });
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => ({ host: shell, page }), lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => fakeView(partition, created as never),
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });
    await views.start(ORIGIN);
    await vi.waitFor(() => { if (created.length < 2) throw new Error("waiting"); });
    publish({ ...lifetime, generation: 2, chrome: chrome("user") });
    // 시청 측 크기는 Console 이 뷰포트 에뮬레이션으로 세운다 — 셸은 뷰 bounds 를 바꾸지 않는다.
    await vi.waitFor(() => expect(created[0]!.bounds.mock.calls.at(-1)?.[0]).toEqual(page));
    expect(created[1]!.bounds.mock.calls.at(-1)?.[0]).toEqual(parkedNativeBounds({ width: 900, height: 700 }, shell.contentBounds()));
    publish({ ...lifetime, generation: 3, chrome: chrome("agent") });
    await vi.waitFor(() => expect(created[0]!.bounds.mock.calls.at(-1)?.[0]).toEqual(page));
    expect(created[1]!.bounds.mock.calls.at(-1)?.[0]).toEqual(parkedNativeBounds({ width: 900, height: 700 }, shell.contentBounds()));
    views.stop();
  });

  it("separates local preview stream watch from remote viewer watch without altering browser view placement", async () => {
    const ORIGIN = "http://127.0.0.1:4310";
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "life",
      views: [{ ...view("agent-1"), visible: true, agent: true }],
      commands: [],
      watchedViewIds: ["agent-1"],
      remoteWatchedViewIds: [],
    };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const url = new URL(String(input));
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) {
        return new Response(null, { status: 204 });
      }
      if (url.pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const frame = new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`);
        return new Response(new ReadableStream<Uint8Array>({ start: (controller) => { streams.push(controller); controller.enqueue(frame); } }));
      }
      return new Response(null, { status: 404 });
    });
    const created: Array<{ bounds: ReturnType<typeof vi.fn>; commands: string[] }> = [];
    const paneBounds = { x: 20, y: 50, width: 420, height: 300 };
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const watchEvents: Array<{ id: string; watching: boolean }> = [];
    const remoteWatchEvents: Array<{ id: string; watching: boolean }> = [];
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => ({ host: shell, page: paneBounds }), lastPage: () => paneBounds, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => fakeView(partition, created as never),
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
      onWatch: (id, watching) => watchEvents.push({ id, watching }),
      onRemoteWatch: (id, watching) => remoteWatchEvents.push({ id, watching }),
    });
    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(1));
      // Native pane placement follows pane bounds as usual; local watch streams without remote file-chooser/permission interception
      expect(created[0]!.bounds.mock.calls.at(-1)?.[0]).toEqual(paneBounds);
      expect(shell.present).toHaveBeenCalled();
      await vi.waitFor(() => expect(watchEvents).toEqual([{ id: "agent-1", watching: true }]));
      expect(remoteWatchEvents).toEqual([]);
      expect(created[0]!.commands).not.toContain("Page.setInterceptFileChooserDialog");

      // Adding a real remote viewer enables remoteWatch + file chooser interception
      publish({ ...lifetime, generation: 2, remoteWatchedViewIds: ["agent-1"] });
      await vi.waitFor(() => expect(remoteWatchEvents).toEqual([{ id: "agent-1", watching: true }]));
      expect(created[0]!.commands).toContain("Page.setInterceptFileChooserDialog");
    } finally {
      views.stop();
    }
  });
});

describe("http loopback view session guard", () => {
  const ORIGIN = "http://127.0.0.1:4310";
  const kept = "fleet_console_pairing_4310=own-pairing; fleet_console_session_4310=own-session; theme=light";

  it("strips sibling cookies before the origin marker and still marks http loopback SSE", async () => {
    const cookie = [
      "fleet_console_pairing_4311=sibling-pairing",
      "fleet_console_session_4311=sibling-session",
      "fleet_console_pairing_4310=own-pairing",
      "fleet_console_session_4310=own-session",
      "theme=light",
    ].join("; ");
    const sse = `${ORIGIN}${EVENTS_TICKET_PATH}`;
    const record: { filter: { urls: readonly string[] } | null; listener: ViewRequestListener | null } = { filter: null, listener: null };
    let atRegister: { cookie?: string; view?: string } | null = null;
    const fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json({ generation: 1, epoch: "life", views: [view("view-1")], commands: [] });
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) return new Response(new ReadableStream<Uint8Array>({ start() {} }));
      return new Response(null, { status: 404 });
    });
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: () => {
        const contents = Object.assign(new EventEmitter(), {
          id: 41,
          session: {
            webRequest: {
              onBeforeSendHeaders(filter: { urls: readonly string[] }, listener: ViewRequestListener) {
                record.filter = filter;
                record.listener = listener;
                // 등록 즉시 요청을 흘려 설치 순서를 본다. 표식이 먼저면 view가 여기서 view-1이 된다.
                const delivered = deliverViewRequest(filter, listener, {
                  url: sse,
                  requestHeaders: { Cookie: cookie, [DESKTOP_BROWSER_VIEW_HEADER]: "spoofed" },
                  webContentsId: 41,
                });
                atRegister = { cookie: delivered.requestHeaders?.Cookie, view: delivered.requestHeaders?.[DESKTOP_BROWSER_VIEW_HEADER] };
              },
              onHeadersReceived() {},
            },
          },
          debugger: Object.assign(new EventEmitter(), { attach() {}, detach() {}, isAttached: () => true, sendCommand: () => Promise.resolve({}) }),
          setWindowOpenHandler() {},
          loadURL: async () => {},
          isFocused: () => false,
          isDestroyed: () => false,
          close() {},
        });
        return { webContents: contents, setBorderRadius() {}, setBounds: vi.fn(), setVisible() {} } as unknown as WebContentsView;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(ORIGIN);
    expect(atRegister).toEqual({ cookie: kept, view: "spoofed" });
    const marked = deliverViewRequest(record.filter, record.listener, {
      url: sse,
      requestHeaders: { Cookie: cookie, [DESKTOP_BROWSER_VIEW_HEADER]: "spoofed" },
      webContentsId: 41,
    });
    expect(marked.called).toBe(true);
    expect(marked.requestHeaders?.[DESKTOP_BROWSER_VIEW_HEADER]).toBe("view-1");
    expect(marked.requestHeaders?.Cookie).toBe(kept);
    views.stop();
  });

  it("clears the extra request guard and unmarks an ephemeral session as soon as its last view is dropped", async () => {
    const sse = `${ORIGIN}${EVENTS_TICKET_PATH}`;
    const record: { filter: { urls: readonly string[] } | null; listener: ViewRequestListener | null } = { filter: null, listener: null };
    const encoder = new TextEncoder();
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json({ generation: 1, epoch: "life", views: [view("view-ephemeral")], commands: [] });
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { sseController = controller; },
        }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response(null, { status: 404 });
    });
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const ephemeralSession = {
      webRequest: {
        onBeforeSendHeaders(filter: { urls: readonly string[] }, listener: ViewRequestListener) {
          record.filter = filter;
          record.listener = listener;
        },
        onHeadersReceived() {},
      },
    };
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => null, inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: () => {
        const contents = Object.assign(new EventEmitter(), {
          id: 52,
          session: ephemeralSession,
          debugger: Object.assign(new EventEmitter(), { attach() {}, detach() {}, isAttached: () => true, sendCommand: () => Promise.resolve({}) }),
          setWindowOpenHandler() {},
          loadURL: async () => {},
          isFocused: () => false,
          isDestroyed: () => false,
          close() {},
        });
        return { webContents: contents, setBorderRadius() {}, setBounds: vi.fn(), setVisible() {} } as unknown as WebContentsView;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(ORIGIN);
    const beforeDrop = deliverViewRequest(record.filter, record.listener, {
      url: sse,
      requestHeaders: { [DESKTOP_BROWSER_VIEW_HEADER]: "spoofed" },
      webContentsId: 52,
    });
    expect(beforeDrop.requestHeaders?.[DESKTOP_BROWSER_VIEW_HEADER]).toBe("view-ephemeral");

    // Closing the tab via SSE snapshot drop clears the session's extra header hook without waiting for views.stop().
    await vi.waitFor(() => { expect(sseController).not.toBeNull(); });
    sseController!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify({ generation: 2, epoch: "life", views: [], commands: [] })}\n\n`));
    await vi.waitFor(() => {
      const afterDrop = deliverViewRequest(record.filter, record.listener, {
        url: sse,
        requestHeaders: { [DESKTOP_BROWSER_VIEW_HEADER]: "spoofed" },
        webContentsId: 52,
      });
      expect(afterDrop.requestHeaders?.[DESKTOP_BROWSER_VIEW_HEADER]).toBe("spoofed");
    });
    views.stop();
  });
});

describe("V1 emulated viewport fit and Fix #3 prompt dialog holding", () => {
  const ORIGIN = "https://127.0.0.1:4310";

  it("proportionally scales emulated viewports that exceed the pane and restores zoomFactor 1.0 on responsive", async () => {
    const { computeEmulatedViewportFit } = await import("../src/browser-views.js");
    const narrowFit = computeEmulatedViewportFit(
      { x: 0, y: 0, width: 302, height: 650 },
      { preset: "mobile", width: 375, height: 812 },
    );
    expect(narrowFit.emulated).toBe(true);
    expect(narrowFit.scale).toBeCloseTo(650 / 812, 3);
    expect(narrowFit.rect.width).toBeLessThanOrEqual(302);
    expect(narrowFit.rect.height).toBeLessThanOrEqual(650);

    const wideFit = computeEmulatedViewportFit(
      { x: 0, y: 0, width: 900, height: 900 },
      { preset: "mobile", width: 375, height: 812 },
    );
    expect(wideFit.scale).toBe(1);
    expect(wideFit.rect).toEqual({ x: 262, y: 44, width: 375, height: 812 });

    const respFit = computeEmulatedViewportFit(
      { x: 0, y: 0, width: 302, height: 650 },
      { preset: "responsive", width: 302, height: 650 },
    );
    expect(respFit.emulated).toBe(false);
    expect(respFit.scale).toBe(1);
    expect(respFit.viewportOffset).toBeNull();

    // 1:1 ("actual") keeps native view bounds strictly inside the container and returns clamped viewportOffset.
    const actualClipped = computeEmulatedViewportFit(
      { x: 40, y: 52, width: 466, height: 650 },
      { preset: "mobile", width: 375, height: 812, displayScale: "actual" },
      { x: 50, y: 999 },
    );
    expect(actualClipped.emulated).toBe(true);
    expect(actualClipped.scale).toBe(1);
    expect(actualClipped.rect).toEqual({ x: 85, y: 52, width: 375, height: 650 });
    expect(actualClipped.viewportOffset).toEqual({ x: 0, y: 162, width: 375, height: 650 });

    // Narrower-than-375 container in 1:1 allows both X and Y viewportOffset within clamped bounds.
    const actualNarrow = computeEmulatedViewportFit(
      { x: 10, y: 52, width: 320, height: 600 },
      { preset: "mobile", width: 375, height: 812, displayScale: "actual" },
      { x: 40, y: 120 },
    );
    expect(actualNarrow.rect).toEqual({ x: 10, y: 52, width: 320, height: 600 });
    expect(actualNarrow.viewportOffset).toEqual({ x: 40, y: 120, width: 320, height: 600 });
  });

  it("bridges window.prompt IPC dialogs into Page.javascriptDialogOpening and resolves via Page.handleJavaScriptDialog", async () => {
    let contentsRef: (EventEmitter & { ipc: EventEmitter }) | null = null;
    const relayed: DesktopBrowserRelay[] = [];
    let nextSnapshot: Record<string, unknown> = {
      generation: 1,
      epoch: "life-prompt",
      views: [{ ...view("view-prompt"), visible: true, pageDialogs: true }],
      commands: [],
    };
    let sseController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) {
        relayed.push(JSON.parse(String(init?.body ?? "{}")) as DesktopBrowserRelay);
        return new Response(null, { status: 204 });
      }
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(nextSnapshot);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { sseController = controller; } }));
      }
      return new Response(null, { status: 404 });
    });
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 302, height: 650 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: {
        apply: vi.fn(),
        target: () => ({ host: shell, page: { x: 0, y: 0, width: 302, height: 650 } }),
        lastPage: () => null,
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: () => {
        const ipc = new EventEmitter();
        const contents = Object.assign(new EventEmitter(), {
          id: 99,
          ipc,
          session: { webRequest: { onBeforeSendHeaders() {}, onHeadersReceived() {} } },
          debugger: Object.assign(new EventEmitter(), { attach() {}, detach() {}, isAttached: () => true, sendCommand: () => Promise.resolve({}) }),
          setWindowOpenHandler() {},
          getURL: () => "http://127.0.0.1:4123/v4-interactions",
          loadURL: async () => {},
          isFocused: () => false,
          isDestroyed: () => false,
          close() {},
        });
        contentsRef = contents;
        return { webContents: contents, setBorderRadius() {}, setBounds: vi.fn(), setVisible() {} } as unknown as WebContentsView;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(ORIGIN);
    expect(contentsRef).not.toBeNull();
    const syncEvent: { returnValue?: unknown; senderFrame?: { url?: string } } = { senderFrame: { url: "http://127.0.0.1:4123/v4-interactions" } };
    contentsRef!.ipc.emit("fleet-browser:prompt", syncEvent, { message: "확인 코드를 입력하세요", defaultPrompt: "DEFAULT-CODE" });
    // Held until Page.handleJavaScriptDialog answers.
    expect(syncEvent.returnValue).toBeUndefined();
    await new Promise((r) => setTimeout(r, 40));
    const opened = relayed.flatMap((b) => b.events ?? []).find((e) => e.method === "Page.javascriptDialogOpening");
    expect(opened?.params).toMatchObject({ type: "prompt", message: "확인 코드를 입력하세요", defaultPrompt: "DEFAULT-CODE" });

    // Answer via SSE snapshot command Page.handleJavaScriptDialog.
    nextSnapshot = {
      generation: 2,
      epoch: "life-prompt",
      views: [{ ...view("view-prompt"), visible: true, pageDialogs: true }],
      commands: [{ id: 1, viewId: "view-prompt", method: "Page.handleJavaScriptDialog", params: { accept: true, promptText: "CONFIRM-42" } }],
    };
    sseController!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(nextSnapshot)}\n\n`));
    await new Promise((r) => setTimeout(r, 60));
    expect(syncEvent.returnValue).toBe("CONFIRM-42");
    expect(relayed.flatMap((b) => b.events ?? []).some((e) => e.method === "Page.javascriptDialogClosed")).toBe(true);

    // Cancel path on navigation away returns null so renderer never deadlocks.
    const cancelEvent: { returnValue?: unknown } = {};
    contentsRef!.ipc.emit("fleet-browser:prompt", cancelEvent, { message: "cancel?", defaultPrompt: "" });
    contentsRef!.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    expect(cancelEvent.returnValue).toBeNull();
    views.stop();
  });

  it("advertises command-delta capability, executes deltas in order without reapplying surface, deduplicates across full snapshots, and guards epoch/generation", async () => {
    const encoder = new TextEncoder();
    const initialChrome = {
      browserId: "global",
      spaces: [],
      tabs: [{ id: "view-1", spaceId: "default", url: "https://a.example", title: "A", favicon: "data:image/png;base64,AQID", loading: false, canGoBack: false, canGoForward: false }],
      activeTabId: "view-1",
      viewport: { preset: "responsive" as const, width: 1200, height: 800, setBy: null },
      driving: false,
      profile: null,
      defaultProfile: null,
      available: true,
      reason: null,
    };
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "epoch-1",
      views: [{ ...view("view-1"), visible: true }],
      commands: [],
      surface: { id: "surf-1", browserId: "global", mode: "pane" },
      chrome: initialChrome,
    };
    const sseHeaders: Record<string, string>[] = [];
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const relays: DesktopBrowserRelay[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) {
        relays.push(JSON.parse(String(init?.body ?? "{}")) as DesktopBrowserRelay);
        return new Response(null, { status: 204 });
      }
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => { hdrs[k] = v; });
        sseHeaders.push(hdrs);
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
            controller.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
          },
        }));
      }
      return new Response(null, { status: 404 });
    });

    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent?: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter }> = [];
    const surfaceApply = vi.fn();
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: {
        apply: surfaceApply,
        target: () => ({ host: shell, page: { x: 0, y: 0, width: 1200, height: 800 } }),
        lastPage: () => ({ width: 1200, height: 800 }),
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => fakeView(partition, created),
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });

    await views.start(REMOTE);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(sseHeaders[0]?.[DESKTOP_BROWSER_CAPABILITIES_HEADER]).toContain(DESKTOP_BROWSER_COMMAND_DELTA_CAPABILITY);
    // Wait for initial attach + snapshot apply to settle.
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const applyBeforeDelta = surfaceApply.mock.calls.length;

    const pushDelta = (delta: DesktopBrowserCommandsDelta) => {
      streams.at(-1)!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify(delta)}\n\n`));
    };
    const pushFull = (snap: DesktopBrowserSnapshot) => {
      streams.at(-1)!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(snap)}\n\n`));
    };

    // Ordered command deltas execute without re-invoking surface.apply.
    pushDelta({ generation: 2, epoch: "epoch-1", commands: [{ id: 1, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c1" } }] });
    pushDelta({
      generation: 3,
      epoch: "epoch-1",
      commands: [
        { id: 2, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c2" } },
        { id: 3, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c3" } },
      ],
    });
    // Stale generation & mismatched epoch deltas must be ignored.
    pushDelta({ generation: 2, epoch: "epoch-1", commands: [{ id: 99, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "stale-gen" } }] });
    pushDelta({ generation: 4, epoch: "epoch-other", commands: [{ id: 100, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "wrong-epoch" } }] });

    await vi.waitFor(() => expect(created[0]!.sent?.map((s) => s.params.expression)).toEqual(["c1", "c2", "c3"]));
    expect(surfaceApply.mock.calls.length).toBe(applyBeforeDelta);

    // Full snapshot repeating id=2,3 plus new id=4 (e.g. old Console or state update / reconnect) must deduplicate id=2,3 and run id=4 once.
    lifetime = {
      ...lifetime,
      generation: 5,
      commands: [
        { id: 2, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c2" } },
        { id: 3, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c3" } },
        { id: 4, viewId: "view-1", method: "Runtime.evaluate", params: { expression: "c4" } },
      ],
    };
    pushFull(lifetime);
    await vi.waitFor(() => expect(created[0]!.sent?.map((s) => s.params.expression)).toEqual(["c1", "c2", "c3", "c4"]));
    expect(surfaceApply.mock.calls.length).toBe(applyBeforeDelta + 1);

    // After Console restart (new epoch), full snapshot resets lifetime and accepts new-epoch command id=1 again.
    lifetime = {
      ...lifetime,
      generation: 1,
      epoch: "epoch-2",
      views: [{ ...view("view-2"), visible: true }],
      commands: [],
    };
    pushFull(lifetime);
    await vi.waitFor(() => expect(created).toHaveLength(2));
    pushDelta({ generation: 2, epoch: "epoch-2", commands: [{ id: 1, viewId: "view-2", method: "Runtime.evaluate", params: { expression: "e2-c1" } }] });
    await vi.waitFor(() => expect(created[1]!.sent?.map((s) => s.params.expression)).toEqual(["e2-c1"]));

    views.stop();
  });

  it("advertises browser-record capability, scales CSS regions, cancels on tab drop, and disposes recorder on reset", async () => {
    const encoder = new TextEncoder();
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "rec-epoch-1",
      views: [{ ...view("view-rec"), visible: true }],
      commands: [],
    };
    const sseHeaders: Array<Record<string, string>> = [];
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const relays: DesktopBrowserRelay[] = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) {
        relays.push(JSON.parse(String(init?.body ?? "{}")) as DesktopBrowserRelay);
        return new Response(null, { status: 204 });
      }
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(lifetime);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => { hdrs[k] = v; });
        sseHeaders.push(hdrs);
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
            controller.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
          },
        }));
      }
      return new Response(null, { status: 404 });
    });

    const recordedCalls: Array<{ readonly command: DesktopRecordCommand; readonly capture?: () => Promise<Buffer> }> = [];
    let disposedCount = 0;
    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const stoppedReply: DesktopRecordReply = {
      status: "stopped",
      webpBase64: Buffer.from("RIFF0000WEBPVP8Xanimated-webp").toString("base64"),
      width: 200,
      height: 100,
      frames: 3,
      durationMs: 300,
    };
    const createRecorder = () => ({
      async run(command: DesktopRecordCommand, capture?: () => Promise<Buffer>): Promise<DesktopRecordReply> {
        recordedCalls.push({ command, capture });
        if (command.action === "start") {
          const frame = await capture!();
          expect(frame).toEqual(sampleJpeg);
          return { status: "started" };
        }
        if (command.action === "stop") return stoppedReply;
        return { status: "cancelled" };
      },
      dispose() { disposedCount += 1; },
    });

    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent?: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: {
        apply: vi.fn(),
        target: () => ({ host: shell, page: { x: 0, y: 0, width: 1200, height: 800 } }),
        lastPage: () => ({ width: 1200, height: 800 }),
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => {
        const fake = fakeView(partition, created);
        const origSend = fake.webContents.debugger.sendCommand.bind(fake.webContents.debugger);
        fake.webContents.debugger.sendCommand = (method: string, params?: Record<string, unknown>) => {
          if (method === "Page.getLayoutMetrics") {
            return Promise.resolve({
              visualViewport: { clientWidth: 2400, clientHeight: 1600, scale: 1 },
              cssVisualViewport: { clientWidth: 1200, clientHeight: 800 },
            });
          }
          if (method === "Page.captureScreenshot") {
            return Promise.resolve({ data: sampleJpeg.toString("base64") });
          }
          return origSend(method, params);
        };
        return fake;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
      createRecorder,
    });

    await views.start(REMOTE);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(sseHeaders[0]?.[DESKTOP_BROWSER_CAPABILITIES_HEADER]).toContain(DESKTOP_BROWSER_RECORD_CAPABILITY);
    await vi.waitFor(() => expect(created).toHaveLength(1));

    const pushDelta = (delta: DesktopBrowserCommandsDelta) => {
      streams.at(-1)!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify(delta)}\n\n`));
    };
    const allResults = () => relays.flatMap((batch) => batch.results ?? []);

    // Start scales CSS region by 2x DPR and captures JPEG without clip; stop returns WebP payload.
    pushDelta({
      generation: 2,
      epoch: "rec-epoch-1",
      commands: [{
        id: 10,
        viewId: DESKTOP_BROWSER_SHELL_VIEW,
        method: DESKTOP_BROWSER_RECORD,
        params: { viewId: "view-rec", command: { action: "start", id: "rec-1", region: { x: 10, y: 20, width: 100, height: 50 } } },
      }],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 10)).toEqual({ id: 10, result: { status: "started" } }));
    expect(recordedCalls[0]?.command).toEqual({ action: "start", id: "rec-1", region: { x: 20, y: 40, width: 200, height: 100 } });

    pushDelta({
      generation: 3,
      epoch: "rec-epoch-1",
      commands: [{
        id: 11,
        viewId: DESKTOP_BROWSER_SHELL_VIEW,
        method: DESKTOP_BROWSER_RECORD,
        params: { command: { action: "stop", id: "rec-1" } },
      }],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 11)).toEqual({ id: 11, result: stoppedReply }));

    // Dropping the recorded view immediately cancels its active recording and fails subsequent capture calls.
    pushDelta({
      generation: 4,
      epoch: "rec-epoch-1",
      commands: [{
        id: 12,
        viewId: DESKTOP_BROWSER_SHELL_VIEW,
        method: DESKTOP_BROWSER_RECORD,
        params: { viewId: "view-rec", command: { action: "start", id: "rec-2" } },
      }],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 12)).toEqual({ id: 12, result: { status: "started" } }));
    const rec2Capture = recordedCalls.at(-1)?.capture;
    created[0]!.contents.emit("render-process-gone");
    await vi.waitFor(() => expect(recordedCalls.some((c) => c.command.action === "cancel" && c.command.id === "rec-2")).toBe(true));
    await expect(rec2Capture!()).rejects.toThrow("record_target_closed");

    // Stopping channel disposes the channel-scoped recorder.
    views.stop();
    expect(disposedCount).toBe(1);
  });

  it("B1: blurs active element on departing tab and focuses newly presented tab or reclaims focus when locked/hidden", async () => {
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "b1-epoch",
      surface: { id: "surface-1", browserId: "op-1", mode: "pane" },
      views: [{ ...view("tab-a"), visible: true }, { ...view("tab-b"), visible: false }],
      commands: [],
    };
    const fetch = vi.fn(async (url: string | URL) => {
      const address = String(url);
      if (address.endsWith(DESKTOP_BROWSER_PATH)) return Response.json(lifetime);
      if (address.endsWith(DESKTOP_BROWSER_EVENTS_PATH)) {
        const stream = new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (address.endsWith(DESKTOP_BROWSER_RELAY_PATH)) return new Response(null, { status: 204 });
      return new Response(null, { status: 404 });
    });
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    let target: { host: PageHost; page: { x: number; y: number; width: number; height: number } } | null = {
      host: shell,
      page: { x: 0, y: 40, width: 800, height: 600 },
    };
    let locked = false;
    const focusSpies: ReturnType<typeof vi.fn>[] = [];
    const blurResults: boolean[] = [true, true, false, true];
    const blurSpies: ReturnType<typeof vi.fn>[] = [];
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => target, lastPage: () => null, inputLocked: () => locked, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => {
        const page = fakeView(partition, created);
        const focusSpy = vi.fn();
        const blurSpy = vi.fn(async (_worldId: number, scripts: Array<{ code: string }>) => {
          if (!scripts[0]?.code.includes("active.blur")) return true;
          return blurResults.shift() ?? false;
        });
        focusSpies.push(focusSpy);
        blurSpies.push(blurSpy);
        Object.assign(page.webContents, { focus: focusSpy, executeJavaScriptInIsolatedWorld: blurSpy });
        return page;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });
    const blurCallsOf = (spy: ReturnType<typeof vi.fn>) =>
      spy.mock.calls.filter((call) => String(call[1]?.[0]?.code ?? "").includes("active.blur"));
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(2));

      // 1. Tab A -> Tab B with active element blurred: focuses Tab B without reclaiming focus to Console.
      publish({ ...lifetime, generation: 2, views: [{ ...view("tab-a"), visible: false }, { ...view("tab-b"), visible: true }] });
      await vi.waitFor(() => expect(blurCallsOf(blurSpies[0]!)).toHaveLength(1));
      await vi.waitFor(() => expect(focusSpies[1]).toHaveBeenCalledOnce());
      expect(shell.reclaimFocus).not.toHaveBeenCalled();

      // 2. Tab B -> Tab A while agent-locked: reclaims focus instead of focusing locked Tab A.
      locked = true;
      publish({ ...lifetime, generation: 3, views: [{ ...view("tab-a"), visible: true }, { ...view("tab-b"), visible: false }] });
      await vi.waitFor(() => expect(blurCallsOf(blurSpies[1]!)).toHaveLength(1));
      await vi.waitFor(() => expect(shell.reclaimFocus).toHaveBeenCalledTimes(1));
      expect(focusSpies[0]).not.toHaveBeenCalled();

      // 3. Tab A -> Tab B with nothing focused (blur returns false): no focus steal.
      locked = false;
      publish({ ...lifetime, generation: 4, views: [{ ...view("tab-a"), visible: false }, { ...view("tab-b"), visible: true }] });
      await vi.waitFor(() => expect(blurCallsOf(blurSpies[0]!)).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(focusSpies[1]).toHaveBeenCalledTimes(1);
      expect(shell.reclaimFocus).toHaveBeenCalledTimes(1);

      // 4. Surface closes while Tab B has an active element: reclaims focus to close popup.
      target = null;
      views.places();
      await vi.waitFor(() => expect(blurCallsOf(blurSpies[1]!)).toHaveLength(2));
      await vi.waitFor(() => expect(shell.reclaimFocus).toHaveBeenCalledTimes(2));
    } finally {
      views.stop();
    }
  });

  it("tracks CDP Emulation.setDeviceMetricsOverride for stream CSS metrics during responsive remoteFit and restores native bounds on clear", async () => {
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter }> = [];
    const viewportUpdates: Array<{ viewId: string; cssWidth: number; cssHeight: number; emulated: boolean }> = [];
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "run-remotefit",
      views: [{ ...view("view-fit"), visible: false }],
      commands: [],
    };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === DESKTOP_BROWSER_PATH) return new Response(JSON.stringify(lifetime), { status: 200 });
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } }), { status: 200 });
      }
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      throw new Error(`unexpected ${url.pathname}`);
    });
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: { apply: vi.fn(), target: () => null, lastPage: () => ({ width: 1280, height: 800 }), inputLocked: () => false, refresh: vi.fn(), dispose: vi.fn() },
      createView: (partition) => fakeView(partition, created),
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      onViewViewportChanged: (viewId, info) => viewportUpdates.push({ viewId, ...info }),
      fetch: fetch as typeof globalThis.fetch,
    });
    const publish = (next: DesktopBrowserSnapshot): void => {
      lifetime = next;
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(lifetime)}\n\n`));
    };
    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(1));
      expect(views.getViewForStream?.("view-fit")).toMatchObject({ emulated: false, cssWidth: 1280, cssHeight: 800 });

      publish({
        ...lifetime,
        generation: 2,
        commands: [
          {
            id: 1,
            viewId: "view-fit",
            method: "Emulation.setDeviceMetricsOverride",
            params: { width: 506, height: 748, deviceScaleFactor: 0, mobile: false, screenWidth: 506, screenHeight: 748 },
          },
        ],
      });
      await vi.waitFor(() =>
        expect(views.getViewForStream?.("view-fit")).toMatchObject({ emulated: false, cssWidth: 506, cssHeight: 748 }),
      );
      expect(viewportUpdates.at(-1)).toEqual({ viewId: "view-fit", emulated: false, cssWidth: 506, cssHeight: 748 });

      publish({
        ...lifetime,
        generation: 3,
        commands: [{ id: 2, viewId: "view-fit", method: "Emulation.clearDeviceMetricsOverride", params: {} }],
      });
      await vi.waitFor(() =>
        expect(views.getViewForStream?.("view-fit")).toMatchObject({ emulated: false, cssWidth: 1280, cssHeight: 800 }),
      );
      expect(viewportUpdates.at(-1)).toEqual({ viewId: "view-fit", emulated: false, cssWidth: 1280, cssHeight: 800 });
    } finally {
      views.stop();
    }
  });

  it("migrates views to the live parking host when main window hides, isolates cross-view captures, and restores on show", async () => {
    const relays: DesktopBrowserRelay[] = [];
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    let lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "companion-cap",
      surface: { id: "surface-1", browserId: "op-1", mode: "pane" },
      views: [{ ...view("space-a"), visible: true }, { ...view("space-b"), visible: false }],
      commands: [],
    };
    const fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const address = String(url);
      if (address.endsWith(DESKTOP_BROWSER_PATH)) return Response.json(lifetime);
      if (address.endsWith(DESKTOP_BROWSER_EVENTS_PATH)) {
        const stream = new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } });
        return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (address.endsWith(DESKTOP_BROWSER_RELAY_PATH)) {
        if (typeof init?.body === "string") relays.push(JSON.parse(init.body) as DesktopBrowserRelay);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    });
    let mainVisible = true;
    const mainHost = {
      isDestroyed: () => false,
      isVisible: () => mainVisible,
      contentBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      park: vi.fn(),
      present: vi.fn(),
      remove: vi.fn(),
      scale: () => 2,
      reclaimFocus: vi.fn(),
    } satisfies PageHost;
    const hiddenHost = {
      isDestroyed: () => false,
      isVisible: () => true,
      contentBounds: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
      park: vi.fn(),
      present: vi.fn(),
      remove: vi.fn(),
      scale: () => 2,
      reclaimFocus: vi.fn(),
    } satisfies PageHost;
    // 2560x1600 minimal PNG header (magic + IHDR width/height) for captureWithoutEmulation header check.
    const fakePng = Buffer.alloc(24);
    fakePng.writeUInt32BE(0x89504e47, 0);
    fakePng.writeUInt32BE(2560, 16);
    fakePng.writeUInt32BE(1600, 20);
    let resolveSlowShot!: (value: { data: string }) => void;
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter }> = [];
    const views = createDesktopBrowserViews({
      shell: () => (mainVisible ? mainHost : hiddenHost),
      consoleContents: () => null,
      surface: {
        apply: vi.fn(),
        target: () => ({ host: mainHost, page: { x: 0, y: 52, width: 1280, height: 800 } }),
        lastPage: () => ({ width: 1280, height: 800 }),
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => {
        const index = created.length;
        const page = fakeView(partition, created);
        const origSend = page.webContents.debugger.sendCommand.bind(page.webContents.debugger);
        page.webContents.debugger.sendCommand = (method: string, params?: Record<string, unknown>) => {
          if (method === "Page.getLayoutMetrics") {
            return Promise.resolve({
              visualViewport: { clientWidth: 2560, clientHeight: 1600, scale: 1 },
              cssVisualViewport: { clientWidth: 1280, clientHeight: 800 },
            });
          }
          if (method === "Page.captureScreenshot") {
            if (index === 0) {
              return new Promise<{ data: string }>((resolve) => { resolveSlowShot = resolve; });
            }
            return Promise.resolve({ data: fakePng.toString("base64") });
          }
          return origSend(method, params);
        };
        return page;
      },
      composeCapture: () => "composed-base64",
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      fetch: fetch as typeof globalThis.fetch,
    });
    const pushDelta = (delta: DesktopBrowserCommandsDelta): void => {
      streams.at(-1)!.enqueue(new TextEncoder().encode(`event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify(delta)}\n\n`));
    };
    const allResults = () => relays.flatMap((batch) => batch.results ?? []);
    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(2));
      expect(mainHost.present).toHaveBeenCalledTimes(1);
      expect(mainHost.park).toHaveBeenCalled();

      // Main window hides (Companion enter): views migrate to hiddenHost without touching mainHost focus.
      mainVisible = false;
      views.places();
      expect(hiddenHost.park).toHaveBeenCalledTimes(2);
      expect(mainHost.reclaimFocus).not.toHaveBeenCalled();

      // Space A capture hangs while Space B capture arrives immediately after: Space B must not wait on Space A.
      pushDelta({
        generation: 2,
        epoch: "companion-cap",
        commands: [
          { id: 101, viewId: "space-a", method: "Page.captureScreenshot", params: { format: "png", clip: { x: 0, y: 0, width: 1280, height: 800, scale: 0.5 } } },
          { id: 102, viewId: "space-b", method: "Page.captureScreenshot", params: { format: "png", clip: { x: 0, y: 0, width: 1280, height: 800, scale: 0.5 } } },
        ],
      });
      await vi.waitFor(() => expect(allResults().find((r) => r.id === 102)).toEqual({ id: 102, result: { data: "composed-base64" } }));
      expect(allResults().find((r) => r.id === 101)).toBeUndefined();

      resolveSlowShot({ data: fakePng.toString("base64") });
      await vi.waitFor(() => expect(allResults().find((r) => r.id === 101)).toEqual({ id: 101, result: { data: "composed-base64" } }));

      // Main window returns (Companion exit): views move back to mainHost and hiddenHost releases them.
      mainVisible = true;
      views.places();
      expect(hiddenHost.remove).toHaveBeenCalledTimes(2);
      expect(mainHost.present).toHaveBeenCalledTimes(2);
    } finally {
      views.stop();
    }
  });

  it("creates the hidden browser parking BaseWindow lazily as non-focusable invisible click-through and hides when empty", () => {
    const instances: Array<{
      options: Record<string, unknown>;
      visible: boolean;
      destroyed: boolean;
      bounds: { x: number; y: number; width: number; height: number };
      excludedFromShownWindowsMenu?: boolean;
      setAlwaysOnTop: ReturnType<typeof vi.fn>;
      setVisibleOnAllWorkspaces: ReturnType<typeof vi.fn>;
      setIgnoreMouseEvents: ReturnType<typeof vi.fn>;
      setOpacity: ReturnType<typeof vi.fn>;
      showInactive: ReturnType<typeof vi.fn>;
      hide: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
      children: WebContentsView[];
    }> = [];
    class FakeBaseWindow extends EventEmitter {
      readonly options: Record<string, unknown>;
      visible = false;
      destroyed = false;
      bounds: { x: number; y: number; width: number; height: number };
      excludedFromShownWindowsMenu?: boolean;
      readonly children: WebContentsView[] = [];
      readonly setAlwaysOnTop = vi.fn();
      readonly setVisibleOnAllWorkspaces = vi.fn();
      readonly setIgnoreMouseEvents = vi.fn();
      readonly setOpacity = vi.fn();
      readonly showInactive = vi.fn(() => { this.visible = true; });
      readonly hide = vi.fn(() => { this.visible = false; });
      readonly destroy = vi.fn(() => { this.destroyed = true; this.visible = false; });
      readonly contentView = {
        addChildView: (view: WebContentsView) => { if (!this.children.includes(view)) this.children.push(view); },
        removeChildView: (view: WebContentsView) => {
          const idx = this.children.indexOf(view);
          if (idx >= 0) this.children.splice(idx, 1);
        },
      };
      constructor(options: Record<string, unknown>) {
        super();
        this.options = options;
        this.bounds = {
          x: Number(options.x ?? 0),
          y: Number(options.y ?? 0),
          width: Number(options.width ?? 1280),
          height: Number(options.height ?? 800),
        };
        instances.push(this);
      }
      isDestroyed() { return this.destroyed; }
      isVisible() { return this.visible; }
      getBounds() { return { ...this.bounds }; }
      setBounds(next: { x: number; y: number; width: number; height: number }) { this.bounds = { ...next }; }
      getContentBounds() { return { x: 0, y: 0, width: this.bounds.width, height: this.bounds.height }; }
    }
    const host = createHiddenBrowserParkingHost({
      BaseWindowCtor: FakeBaseWindow as unknown as typeof BaseWindow,
      primaryDisplay: () => ({
        bounds: { x: 0, y: 0, width: 2560, height: 1440 },
        workArea: { x: 0, y: 25, width: 2560, height: 1415 },
        scaleFactor: 2,
      }),
      platform: "darwin",
    });

    // Lazy: no OS window created before a view is parked.
    expect(instances).toHaveLength(0);
    expect(host.scale()).toBe(2);
    expect(host.contentBounds()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });

    const viewA = { id: "a" } as unknown as WebContentsView;
    host.park(viewA);
    expect(instances).toHaveLength(1);
    const backing = instances[0]!;
    expect(backing.options).toMatchObject({
      show: false,
      frame: false,
      hasShadow: false,
      skipTaskbar: true,
      focusable: false,
      opacity: 0,
      type: "panel",
      hiddenInMissionControl: true,
    });
    expect(backing.excludedFromShownWindowsMenu).toBe(true);
    expect(backing.setAlwaysOnTop).toHaveBeenCalledWith(true, "floating", -1);
    expect(backing.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    expect(backing.setIgnoreMouseEvents).toHaveBeenCalledWith(true);
    expect(backing.showInactive).toHaveBeenCalledTimes(1);
    expect(backing.visible).toBe(true);
    expect(backing.children).toEqual([viewA]);

    // Removing the last view automatically hides the backing window.
    host.remove(viewA);
    expect(backing.children).toEqual([]);
    expect(backing.hide).toHaveBeenCalledTimes(1);
    expect(backing.visible).toBe(false);

    host.dispose();
    expect(backing.destroy).toHaveBeenCalledTimes(1);
  });

  it("serializes Input.* commands against in-flight recording Page.captureScreenshot so scaled pointer coordinates are not corrupted", async () => {
    const encoder = new TextEncoder();
    const snapshot: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "rec-input-epoch",
      views: [{ ...view("view-emul"), visible: true }],
      commands: [],
    };
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const fetch = vi.fn(async (input: string | URL | Request): Promise<Response> => {
      const { pathname } = new URL(String(input));
      if (pathname === DESKTOP_BROWSER_RELAY_PATH) return new Response(null, { status: 204 });
      if (pathname === DESKTOP_BROWSER_PATH) return Response.json(snapshot);
      if (pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
            controller.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(snapshot)}\n\n`));
          },
        }));
      }
      return new Response(null, { status: 404 });
    });

    const sampleJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const events: string[] = [];
    let releaseFirstShot!: () => void;
    let releaseInput!: () => void;
    let shotCount = 0;
    let captureFn: (() => Promise<Buffer>) | undefined;

    const createRecorder = () => ({
      async run(command: DesktopRecordCommand, capture?: () => Promise<Buffer>): Promise<DesktopRecordReply> {
        if (command.action === "start") {
          captureFn = capture;
          return { status: "started" };
        }
        return { status: "cancelled" };
      },
      dispose() {},
    });

    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent?: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1280, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: {
        apply: vi.fn(),
        target: () => ({ host: shell, page: { x: 0, y: 0, width: 1280, height: 800 } }),
        lastPage: () => ({ width: 1280, height: 800 }),
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => {
        const fake = fakeView(partition, created);
        const origSend = fake.webContents.debugger.sendCommand.bind(fake.webContents.debugger);
        fake.webContents.debugger.sendCommand = (method: string, params?: Record<string, unknown>) => {
          if (method === "Page.captureScreenshot") {
            shotCount += 1;
            const n = shotCount;
            events.push(`shot${n}:start`);
            if (n === 1) {
              return new Promise((resolve) => {
                releaseFirstShot = () => {
                  events.push(`shot${n}:end`);
                  resolve({ data: sampleJpeg.toString("base64") });
                };
              });
            }
            events.push(`shot${n}:end`);
            return Promise.resolve({ data: sampleJpeg.toString("base64") });
          }
          if (method === "Input.dispatchMouseEvent") {
            events.push("input:start");
            return new Promise((resolve) => {
              releaseInput = () => {
                events.push("input:end");
                resolve({});
              };
            });
          }
          return origSend(method, params);
        };
        return fake;
      },
      product: () => "Chrome/150",
      userAgent: () => "Mozilla/5.0",
      createRecorder,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    await views.start("http://127.0.0.1:47470");
    // Start recording via command delta
    streams[0]!.enqueue(encoder.encode(
      `event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify({
        generation: 2,
        epoch: "rec-input-epoch",
        commands: [{ id: 1, viewId: DESKTOP_BROWSER_SHELL_VIEW, method: DESKTOP_BROWSER_RECORD, params: { viewId: "view-emul", command: { action: "start", id: "rec-1" } } }],
      })}\n\n`,
    ));
    await new Promise((r) => setTimeout(r, 20));
    expect(captureFn).toBeDefined();

    // 1. Begin recording frame capture 1 (in flight)
    const shot1Promise = captureFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["shot1:start"]);

    // 2. Dispatch Input.dispatchMouseEvent while shot1 is still in flight — must wait for shot1!
    streams[0]!.enqueue(encoder.encode(
      `event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify({
        generation: 3,
        epoch: "rec-input-epoch",
        commands: [{ id: 2, viewId: "view-emul", method: "Input.dispatchMouseEvent", params: { type: "mousePressed", x: 1035, y: 734 } }],
      })}\n\n`,
    ));
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["shot1:start"]);

    // 3. Finish shot1 -> input starts; immediately request shot2 -> shot2 must wait for input!
    releaseFirstShot();
    await shot1Promise;
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["shot1:start", "shot1:end", "input:start"]);

    const shot2Promise = captureFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(["shot1:start", "shot1:end", "input:start"]);

    // 4. Finish input -> shot2 runs!
    releaseInput();
    await shot2Promise;
    expect(events).toEqual(["shot1:start", "shot1:end", "input:start", "input:end", "shot2:start", "shot2:end"]);

    views.stop();
  });

  it("uses native capturePage only when layout matches view bounds and keeps activeRecordings live while stop finishes an in-flight frame", async () => {
    const encoder = new TextEncoder();
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const relays: DesktopBrowserRelay[] = [];
    const cdpJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const nativeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x4e, 0x41, 0x54, 0x56]);
    const resizedJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 0x52, 0x53, 0x5a, 0x44]);
    let cdpShots = 0;
    let capturePageCalls = 0;
    let resizeCalls = 0;
    let releaseCapturePage: (() => void) | null = null;
    let holdNextCapturePage = false;

    const snapshot: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "native-rec-epoch",
      views: [{ id: "view-native", objectiveId: "op-1", partition: "p1", visible: false, url: "https://example.test/", agent: true }],
      commands: [],
    };
    const fetch = async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes(DESKTOP_BROWSER_EVENTS_PATH)) {
        return new Response(new ReadableStream({
          start(controller) {
            streams.push(controller);
            controller.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_EVENT}\ndata: ${JSON.stringify(snapshot)}\n\n`));
          },
        }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      if (url.includes(DESKTOP_BROWSER_RELAY_PATH) && init?.body) {
        relays.push(JSON.parse(String(init.body)) as DesktopBrowserRelay);
      }
      return new Response("{}", { status: 200 });
    };

    const captures: Array<() => Promise<Buffer>> = [];
    let pendingStopCapture: Promise<Buffer> | null = null;
    const createRecorder = () => ({
      async run(command: DesktopRecordCommand, capture?: () => Promise<Buffer>): Promise<DesktopRecordReply> {
        if (command.action === "start") {
          captures.push(capture!);
          await capture!();
          return { status: "started" };
        }
        if (command.action === "stop") {
          if (pendingStopCapture) await pendingStopCapture;
          return {
            status: "stopped",
            webpBase64: Buffer.from("RIFF0000WEBPVP8Xanimated-webp").toString("base64"),
            width: 1020,
            height: 532,
            frames: 2,
            durationMs: 200,
          };
        }
        return { status: "cancelled" };
      },
      dispose() {},
    });

    const created: Array<{ partition: string; closed: boolean; commands: string[]; sent?: Array<{ method: string; params: Record<string, unknown> }>; contents: EventEmitter }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1020, height: 584 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 2, reclaimFocus: vi.fn() } satisfies PageHost;
    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => null,
      surface: {
        apply: vi.fn(),
        target: () => null,
        lastPage: () => null,
        inputLocked: () => false,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => {
        const fake = fakeView(partition, created);
        const origSend = fake.webContents.debugger.sendCommand.bind(fake.webContents.debugger);
        fake.webContents.debugger.sendCommand = (method: string, params?: Record<string, unknown>) => {
          if (method === "Page.captureScreenshot") {
            cdpShots += 1;
            return Promise.resolve({ data: cdpJpeg.toString("base64") });
          }
          return origSend(method, params);
        };
        (fake.webContents as unknown as { capturePage: () => Promise<unknown> }).capturePage = () => {
          capturePageCalls += 1;
          const makeImg = () => ({
            isEmpty: () => false,
            getSize: () => ({ width: 2040, height: 1064 }),
            resize: () => {
              resizeCalls += 1;
              return { toJPEG: () => resizedJpeg };
            },
            toJPEG: () => nativeJpeg,
          });
          if (holdNextCapturePage) {
            holdNextCapturePage = false;
            return new Promise((resolve) => {
              releaseCapturePage = () => resolve(makeImg());
            });
          }
          return Promise.resolve(makeImg());
        };
        return fake;
      },
      product: () => "Chrome/150",
      userAgent: () => "Mozilla/5.0",
      createRecorder,
      fetch: fetch as unknown as typeof globalThis.fetch,
    });

    await views.start("http://127.0.0.1:47470");
    await vi.waitFor(() => expect(created).toHaveLength(1));
    const pushDelta = (delta: DesktopBrowserCommandsDelta) => {
      streams[0]!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify(delta)}\n\n`));
    };
    const allResults = () => relays.flatMap((batch) => batch.results ?? []);

    // 1. Native bounds (no deviceMetrics): uses capturePage + pre-resize without CDP captureScreenshot.
    pushDelta({
      generation: 2,
      epoch: "native-rec-epoch",
      commands: [{ id: 1, viewId: DESKTOP_BROWSER_SHELL_VIEW, method: DESKTOP_BROWSER_RECORD, params: { viewId: "view-native", command: { action: "start", id: "rec-native" } } }],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 1)).toEqual({ id: 1, result: { status: "started" } }));
    expect(capturePageCalls).toBe(1);
    expect(resizeCalls).toBe(1);
    expect(cdpShots).toBe(0);

    // 2. Calling stop while an in-flight capture finishes must NOT fail with record_cancelled.
    holdNextCapturePage = true;
    pendingStopCapture = captures[0]!();
    await new Promise((r) => setTimeout(r, 10));
    pushDelta({
      generation: 3,
      epoch: "native-rec-epoch",
      commands: [{ id: 2, viewId: DESKTOP_BROWSER_SHELL_VIEW, method: DESKTOP_BROWSER_RECORD, params: { command: { action: "stop", id: "rec-native" } } }],
    });
    await new Promise((r) => setTimeout(r, 10));
    releaseCapturePage!();
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 2)).toMatchObject({ id: 2, result: { status: "stopped" } }));
    pendingStopCapture = null;

    // 3. Emulated viewport (1280x800) larger than parked bounds (1020x532): falls back to CDP captureScreenshot.
    pushDelta({
      generation: 4,
      epoch: "native-rec-epoch",
      commands: [
        { id: 3, viewId: "view-native", method: "Emulation.setDeviceMetricsOverride", params: { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false } },
      ],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 3)).toBeDefined());
    const cpBeforeEmul = capturePageCalls;
    pushDelta({
      generation: 5,
      epoch: "native-rec-epoch",
      commands: [{ id: 4, viewId: DESKTOP_BROWSER_SHELL_VIEW, method: DESKTOP_BROWSER_RECORD, params: { viewId: "view-native", command: { action: "start", id: "rec-emul" } } }],
    });
    await vi.waitFor(() => expect(allResults().find((r) => r.id === 4)).toEqual({ id: 4, result: { status: "started" } }));
    expect(capturePageCalls).toBe(cpBeforeEmul);
    expect(cdpShots).toBe(1);

    views.stop();
  });

  it("routes human browser shortcuts without hijacking agent CDP keys on unlocked or locked tabs, and blocks human mutations on agent-locked tabs", async () => {
    const ORIGIN = "http://127.0.0.1:43123";
    const created: Array<{ partition: string; closed: boolean; commands: string[]; contents: EventEmitter }> = [];
    const shell = { isDestroyed: () => false, contentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), park: vi.fn(), present: vi.fn(), remove: vi.fn(), scale: () => 1, reclaimFocus: vi.fn() } satisfies PageHost;
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const relays: DesktopBrowserRelay[] = [];
    const lifetime: DesktopBrowserSnapshot = {
      generation: 1,
      epoch: "shortcut-epoch",
      shortcuts: ["Mod+KeyK"],
      views: [{ ...view("tab-1"), visible: true }],
      commands: [],
    };
    const fetch = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === DESKTOP_BROWSER_PATH) return new Response(JSON.stringify(lifetime), { status: 200 });
      if (url.pathname === DESKTOP_BROWSER_EVENTS_PATH) {
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { streams.push(controller); } }), { status: 200 });
      }
      if (url.pathname === DESKTOP_BROWSER_RELAY_PATH) {
        if (typeof init?.body === "string") relays.push(JSON.parse(init.body) as DesktopBrowserRelay);
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${url.pathname}`);
    });

    let locked = false;
    let nowMs = 10_000;
    let zoomFactor = 1.0;
    const reloadSpy = vi.fn();
    const consoleSendInput = vi.fn();
    const consoleFocus = vi.fn();
    const fakeConsole = { isDestroyed: () => false, focus: consoleFocus, sendInputEvent: consoleSendInput } as never;
    const receivedCommands: BrowserShortcutCommand[] = [];

    const views = createDesktopBrowserViews({
      shell: () => shell,
      consoleContents: () => fakeConsole,
      surface: {
        apply: vi.fn(),
        target: () => ({ host: shell, page: { x: 0, y: 52, width: 1200, height: 748 } }),
        lastPage: () => null,
        inputLocked: () => locked,
        refresh: vi.fn(),
        dispose: vi.fn(),
      },
      createView: (partition) => {
        const page = fakeView(partition, created);
        Object.assign(page.webContents, {
          getZoomFactor: () => zoomFactor,
          setZoomFactor: (next: number) => { zoomFactor = next; },
          reload: reloadSpy,
          reloadIgnoringCache: reloadSpy,
        });
        return page;
      },
      product: () => "Chrome/150.0",
      userAgent: () => "Mozilla/5.0 Chrome/150.0",
      now: () => nowMs,
      fetch: fetch as typeof globalThis.fetch,
      onBrowserShortcut: (cmd) => {
        receivedCommands.push(cmd);
        return true;
      },
    });

    const isMac = process.platform === "darwin";
    const modKey = (code: string, key = "") => ({
      type: "keyDown",
      code,
      key,
      isAutoRepeat: false,
      meta: isMac,
      control: !isMac,
      alt: false,
      shift: false,
    });
    const emitBeforeInput = (input: ReturnType<typeof modKey>) => {
      const preventDefault = vi.fn();
      created[0]!.contents.emit("before-input-event", { preventDefault }, input);
      return preventDefault;
    };

    try {
      await views.start(ORIGIN);
      await vi.waitFor(() => expect(created).toHaveLength(1));

      // 1. Human browser shortcuts route to onBrowserShortcut and preventDefault; registered Console shortcuts still forward to Console.
      expect(emitBeforeInput(modKey("KeyR", "r"))).toHaveBeenCalledOnce();
      expect(emitBeforeInput(modKey("Equal", "="))).toHaveBeenCalledOnce();
      expect(emitBeforeInput(modKey("KeyW", "w"))).toHaveBeenCalledOnce();
      expect(emitBeforeInput(modKey("KeyF", "f"))).toHaveBeenCalledOnce();
      expect(receivedCommands.map((c) => c.kind)).toEqual(["reload", "zoom-in", "close-tab", "find-in-page"]);
      expect(consoleSendInput).not.toHaveBeenCalled();

      expect(emitBeforeInput(modKey("KeyK", "k"))).toHaveBeenCalledOnce();
      expect(consoleFocus).toHaveBeenCalledOnce();
      expect(consoleSendInput).toHaveBeenCalledTimes(2);

      // 2. Agent CDP keys (Ctrl/Cmd+F, Ctrl/Cmd+W) pass straight to the page WITHOUT hijacking — EVEN on an unlocked tab!
      const encoder = new TextEncoder();
      const pushDelta = (delta: DesktopBrowserCommandsDelta) => {
        streams[0]!.enqueue(encoder.encode(`event: ${DESKTOP_BROWSER_COMMANDS_EVENT}\ndata: ${JSON.stringify(delta)}\n\n`));
      };
      receivedCommands.length = 0;
      pushDelta({
        generation: 2,
        epoch: "shortcut-epoch",
        commands: [
          { id: 10, viewId: "tab-1", method: "Input.dispatchKeyEvent", params: { type: "rawKeyDown", code: "KeyF", key: "f" } },
          { id: 11, viewId: "tab-1", method: "Input.dispatchKeyEvent", params: { type: "rawKeyDown", code: "KeyW", key: "w" } },
        ],
      });
      await vi.waitFor(() => expect(relays.flatMap((r) => r.results ?? []).some((r) => r.id === 11)).toBe(true));
      expect(views.isVisiblePageAgentKeyActive?.()).toBe(true);
      expect(emitBeforeInput(modKey("KeyF", "f"))).not.toHaveBeenCalled();
      expect(emitBeforeInput(modKey("KeyW", "w"))).not.toHaveBeenCalled();
      expect(receivedCommands).toEqual([]);

      // 3. After guard window expires, page zoom works when unlocked and is blocked when agent-locked.
      nowMs += 1_000;
      expect(views.isVisiblePageAgentKeyActive?.()).toBe(false);
      expect(views.zoomVisiblePage?.("in")).toBe(true);
      expect(zoomFactor).toBe(nextBrowserZoomFactor(1.0, "in"));
      expect(views.zoomVisiblePage?.("reset")).toBe(true);
      expect(zoomFactor).toBe(1.0);

      locked = true;
      expect(views.zoomVisiblePage?.("in")).toBe(false);
      expect(zoomFactor).toBe(1.0);
      expect(views.reloadVisiblePage?.(false)).toBe(false);
      expect(reloadSpy).not.toHaveBeenCalled();
      // Plain human key on locked tab is blocked, while agent-dispatched key still passes through.
      expect(emitBeforeInput({ type: "keyDown", code: "KeyA", key: "a", isAutoRepeat: false, meta: false, control: false, alt: false, shift: false })).toHaveBeenCalledOnce();

      // 4. Platform shortcut matching (Mac & Windows) and close-tab protection for agent-operated tabs.
      expect(matchBrowserShortcut({ type: "keyDown", code: "F5", key: "F5", meta: false, control: false, alt: false, shift: false }, "win32")).toEqual({ kind: "reload" });
      expect(matchBrowserShortcut({ type: "keyDown", code: "KeyL", key: "ㅣ", meta: true, control: false, alt: false, shift: false }, "darwin")).toEqual({ kind: "focus-address" });
      const baseChrome = {
        browserId: "global",
        available: true,
        profile: null,
        defaultProfile: null,
        driving: false,
        reason: null,
        viewport: { preset: "responsive" as const, width: 0, height: 0, setBy: null },
      };
      expect(
        resolveCloseTabShortcut({
          spaceId: "default",
          viewOnly: null,
          control: { holder: "agent", spaceId: "default", reason: null, targetScope: "current-tab", pointer: null },
          chrome: {
            ...baseChrome,
            driving: true,
            activeTabId: "tab-agent",
            tabs: [{ id: "tab-agent", spaceId: "default", url: "https://example.com", title: "Example", favicon: null, loading: false, canGoBack: false, canGoForward: false }],
            spaces: [{ id: "default", kind: "default", label: "Default", driving: true, control: "agent", agentTabIds: ["tab-agent"], viewportPreset: "responsive" }],
          },
        }),
      ).toEqual({ kind: "blocked" });
      expect(
        resolveCloseTabShortcut({
          spaceId: "default",
          viewOnly: null,
          control: null,
          chrome: {
            ...baseChrome,
            activeTabId: "tab-user",
            tabs: [{ id: "tab-user", spaceId: "default", url: "https://example.com", title: "Example", favicon: null, loading: false, canGoBack: false, canGoForward: false }],
            spaces: [{ id: "default", kind: "default", label: "Default", driving: false, agentTabIds: [], viewportPreset: "responsive" }],
          },
        }),
      ).toEqual({ kind: "close-tab", tabId: "tab-user" });
      expect(
        resolveCloseTabShortcut({
          spaceId: "default",
          viewOnly: null,
          control: null,
          chrome: {
            ...baseChrome,
            activeTabId: null,
            tabs: [],
            spaces: [{ id: "default", kind: "default", label: "Default", driving: false, agentTabIds: [], viewportPreset: "responsive" }],
          },
        }),
      ).toEqual({ kind: "close-window" });
    } finally {
      views.stop();
    }
  });
});
