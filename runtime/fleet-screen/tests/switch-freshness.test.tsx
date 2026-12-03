// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EMPTY_SIDEBAR_LAYOUT } from "@fleet-console/protocol/features/commodore/shared/contracts/sidebar-layout";
import { COMMODORE_ROUTES, type ConsoleCommodoreSummary } from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import { EMPTY_RUN_TOTALS } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { MountScreen } from "../slots/index.js";
import { mountScreen } from "../index.js";
import { getObjectiveArchiveState } from "../core/client/src/integration/objective-archive.js";
import { subscribeConsoleReconnect } from "../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState, getState, setActiveObjective, setState } from "../core/client/src/integration/store.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { getServerScrollMemory } from "../core/client/src/runtime/scroll-memory.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { getActiveServer } from "../core/client/src/runtime/server-bucket.js";
import { readCommodoreList } from "../features/commodore/client/commodore-list.js";
import { getComposerDraft } from "../features/execution/client/objective-view-state.js";
import { ensureCommanderExpanded, readCommanderExpanded } from "../features/workspace/client/sidebar/commander-expansion.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeCommodore(id: string, alias: string, theaterId: string): ConsoleCommodoreSummary {
  return {
    commodoreId: id,
    alias,
    label: alias,
    theaters: [{ theaterId, label: `${alias} Theater`, status: "available" }],
    active: true,
    run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
  };
}

function makeObjectiveRecord(id: string, commodoreId: string, theaterId: string, title: string) {
  return {
    id,
    commodoreId,
    theaterId,
    type: "agent" as const,
    pluginId: null,
    title,
    geometry: null,
    ts: { createdAt: 1, updatedAt: 1 },
  };
}

describe("multi-server switch freshness single core path (real App)", () => {
  let root: HTMLDivElement;
  let activeHandle: ReturnType<MountScreen> | null = null;
  let prevGetAnimations: unknown;
  let prevRangeRect: typeof Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    activeHandle = null;
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);

    prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
    prevRangeRect = Range.prototype.getBoundingClientRect;
    Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
    Range.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}) });

    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("EventSource", class {
      readyState = 1;
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      addEventListener() {}
      removeEventListener() {}
      close() {}
    });
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ requests: [], entries: [], total: 0, revision: 0, plugins: [], marketplaces: [] })));
  });

  afterEach(() => {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      act(() => { handle.unmount(); });
    }
    root.remove();
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    Range.prototype.getBoundingClientRect = prevRangeRect;
    setState({
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      groups: [],
      activeObjectiveId: null,
      connection: "connecting",
      connectionLostAt: null,
    });
  });

  function switchServerViaUi(serverId: string): void {
    const button = root.querySelector<HTMLButtonElement>(`[data-server-switch="${serverId}"]`)
      ?? root.querySelector<HTMLButtonElement>(`.screen-status-switch-btn[data-server-id="${serverId}"]`);
    expect(button, `server switch button for ${serverId}`).not.toBeNull();
    act(() => { button!.click(); });
  }

  function createStatefulServer(options: {
    readonly id: string;
    readonly kind: "home" | "remote";
    readonly label: string;
    readonly status: "open" | "closed";
    commodores: ConsoleCommodoreSummary[];
    objectiveRecords?: ReturnType<typeof makeObjectiveRecord>[];
    groups?: Array<{ id: string; commodoreId: string; theaterId: string; name: string; color: string; order: number; createdAt: number }>;
    archiveTotal?: number;
    interceptCommodores?: () => Promise<Response> | null;
  }): {
    readonly conn: FakeServerConnection;
    readonly data: {
      commodores: ConsoleCommodoreSummary[];
      objectiveRecords: ReturnType<typeof makeObjectiveRecord>[];
      groups: Array<{ id: string; commodoreId: string; theaterId: string; name: string; color: string; order: number; createdAt: number }>;
      archiveTotal: number;
      interceptCommodores?: () => Promise<Response> | null;
    };
  } {
    const data = {
      commodores: options.commodores,
      objectiveRecords: options.objectiveRecords ?? [],
      groups: options.groups ?? [],
      archiveTotal: options.archiveTotal ?? 0,
      interceptCommodores: options.interceptCommodores,
    };

    const conn = createFakeServerConnection({
      id: options.id,
      kind: options.kind,
      label: options.label,
      status: options.status,
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/global") {
          return jsonResponse({
            consolePortMode: "dynamic",
            consoleStaticPort: null,
            seenFeatureTours: ["commissioning"],
            theme: "dark",
            language: "en",
            experiments: { commodore: true, taskforce: true },
          });
        }
        if (reqPath === COMMODORE_ROUTES.list) {
          const deferred = data.interceptCommodores?.();
          if (deferred) return deferred;
          return jsonResponse({
            commodores: data.commodores,
            order: data.commodores.map((row) => row.commodoreId),
            sidebarLayout: EMPTY_SIDEBAR_LAYOUT,
          });
        }
        if (reqPath.startsWith("/api/v1/objectives/records/archive")) {
          return jsonResponse({
            total: data.archiveTotal,
            revision: data.archiveTotal,
            entries: [],
          });
        }
        if (reqPath.startsWith("/api/v1/objectives/records/groups")) {
          return jsonResponse({ groups: data.groups });
        }
        if (reqPath.startsWith("/api/v1/objectives/records")) {
          return jsonResponse({ objectiveRecords: data.objectiveRecords });
        }
        if (reqPath === "/api/v1/commodore/state") {
          return jsonResponse({
            enabled: true,
            boardReady: true,
            active: true,
            state: { alias: null, asks: [], routines: [], plugins: [] },
            run: { phase: "idle", totals: EMPTY_RUN_TOTALS },
          });
        }
        if (reqPath === "/api/v1/commodore/plugins/global/list") {
          return jsonResponse({ plugins: [] });
        }
        if (reqPath === "/api/v1/commodore/marketplaces/list") {
          return jsonResponse({ marketplaces: [], plugins: [] });
        }
        if (reqPath.startsWith("/api/v1/objectives/state")) {
          return jsonResponse({ objectives: [], groups: [], launch: { available: true } });
        }
        if (reqPath === "/api/v1/console-roster") {
          return jsonResponse({ commodores: [] });
        }
        return jsonResponse({
          commodores: [],
          taskforces: [],
          sessions: [],
          agentClis: [],
          requests: [],
          notes: [],
          entries: [],
          total: 0,
          revision: 0,
          state: "idle",
          version: "1.324.0",
          name: options.label,
          workspaces: 0,
          channel: "local",
          updateAvailable: false,
          port: 3000,
          portMode: "dynamic",
          requestedPort: null,
          effectivePort: 3000,
          portHonored: true,
        });
      },
    });
    return { conn, data };
  }

  it("refreshes a commodore created on inactive server B on switch without flicker, preserves Criterion 4 state, and keeps live SSE objective/group edits from reverting to t=0", async () => {
    vi.useFakeTimers();

    const serverA = createStatefulServer({
      id: "srv-fresh-a",
      kind: "home",
      label: "Alpha",
      status: "open",
      commodores: [makeCommodore("cmd-a1", "Alpha One", "th-a1")],
      objectiveRecords: [makeObjectiveRecord("obj-a1", "cmd-a1", "th-a1", "Alpha Task")],
    });
    const serverB = createStatefulServer({
      id: "srv-fresh-b",
      kind: "remote",
      label: "Beta",
      status: "open",
      commodores: [makeCommodore("cmd-b1", "Beta One", "th-b1")],
      objectiveRecords: [
        makeObjectiveRecord("obj-b-keep", "cmd-b1", "th-b1", "Beta Keep"),
        makeObjectiveRecord("obj-b-delete", "cmd-b1", "th-b1", "Beta Removed While Inactive"),
      ],
      groups: [{ id: "grp-b-old", commodoreId: "cmd-b1", theaterId: "th-b1", name: "Old Group", color: "teal", order: 0, createdAt: 1 }],
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.conn, serverB.conn],
      home: serverA.conn,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const onGlobalReconnect = vi.fn();
    const stopReconnectSpy = subscribeConsoleReconnect(onGlobalReconnect);

    try {
      // 1) Initial mount on A: global reconnect listener must NOT fire (0)
      act(() => { activeHandle = mountScreen(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(getActiveServer()?.id).toBe("srv-fresh-a");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-a1"]);

      // 2) Cold first switch A -> B (sw1): existing <App>-lifetime subscribers refresh once after paint,
      //    while cold per-server stores mounting during this switch (updates/progress, browser global state)
      //    fetch once on boot/mount and are not double-fired after paint.
      const beforeColdBReqCount = serverB.conn.requests.length;
      switchServerViaUi("srv-fresh-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      const storeB = getActiveServer()!;
      expect(storeB.id).toBe("srv-fresh-b");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      const coldBPaths = serverB.conn.requests.slice(beforeColdBReqCount).map((entry) => entry.path);
      expect(coldBPaths.filter((p) => p === "/api/v1/updates/progress")).toHaveLength(1);
      expect(coldBPaths.filter((p) => p === "/api/v1/browser/objectives/global/state")).toHaveLength(1);
      expect(coldBPaths.filter((p) => p === "/api/v1/commodore/plugins/global/list")).toHaveLength(1);
      expect(coldBPaths.filter((p) => p === "/api/v1/commodore/marketplaces/list")).toHaveLength(1);
      expect(coldBPaths.filter((p) => p === "/api/v1/settings/quota")).toHaveLength(1);
      expect(coldBPaths.filter((p) => p === COMMODORE_ROUTES.list)).toHaveLength(1);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b1"]);
      expect(getServerConsoleState(storeB).objectiveRecords.map((r) => r.id)).toEqual(["obj-b-keep", "obj-b-delete"]);
      expect(getServerConsoleState(storeB).groups.map((g) => g.id)).toEqual(["grp-b-old"]);

      // Seed Criterion 4 state on B: open conversation, unsent draft, scroll memory, and sidebar expansion
      act(() => {
        setActiveObjective("obj-b-keep");
        getComposerDraft("obj-b-keep", storeB).setText("keep this unsent beta draft");
        getServerScrollMemory(storeB).save("chat:obj-b-keep", { scrollTop: 312, following: false, bottomDistance: 88 });
        ensureCommanderExpanded("cmd-b1", storeB);
      });

      // 3) Switch B -> A (normal switch: +1 -> total 2)
      switchServerViaUi("srv-fresh-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(getActiveServer()?.id).toBe("srv-fresh-a");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(2);

      // 4) While B is inactive: create new commodore on B, delete obj-b-delete & add grp-b-live via B's live SSE
      serverB.data.commodores = [
        makeCommodore("cmd-b1", "Beta One", "th-b1"),
        makeCommodore("cmd-b2", "Beta Two", "th-b2"),
      ];
      serverB.conn.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
        op: "state",
        commodoreId: "cmd-b2",
        theaterIds: ["th-b2"],
      }));
      serverB.conn.emitEvent("/api/v1/objectives/events", "objective:removed", JSON.stringify({
        objectiveId: "obj-b-delete",
      }));
      serverB.conn.emitEvent("/api/v1/objectives/events", "group:changed", JSON.stringify({
        group: { id: "grp-b-live", commodoreId: "cmd-b1", theaterId: "th-b1", name: "Live Group", color: "amber", order: 1, createdAt: 2 },
      }));

      // Hold B's refresh response in flight across switch so we can verify no-flicker (previous value kept until replaced)
      let resolveBetaCommodores!: (response: Response) => void;
      serverB.data.interceptCommodores = () => new Promise<Response>((resolve) => { resolveBetaCommodores = resolve; });

      // 5) Switch A -> B: deferred until after first paint (0 in switch click tick), keeps previous commodore visible (no flicker)
      const beforeRevisitReqCount = serverB.conn.requests.length;
      switchServerViaUi("srv-fresh-b");
      expect(getActiveServer()?.id).toBe("srv-fresh-b");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(2);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b1"]);
      expect(resolveBetaCommodores).toBeUndefined();
      const prePaintPaths = serverB.conn.requests.slice(beforeRevisitReqCount).map((entry) => entry.path);
      // Reconnect-driven refreshes must not pile into the switch-commit tick before first paint.
      expect(prePaintPaths).not.toContain(COMMODORE_ROUTES.list);
      expect(prePaintPaths).not.toContain("/api/v1/commodore/state");
      expect(prePaintPaths).not.toContain("/api/v1/objectives/state");
      expect(prePaintPaths).not.toContain("/api/v1/approvals/list");
      expect(prePaintPaths).not.toContain("/api/v1/conversation-workbench");
      expect(prePaintPaths).not.toContain("/api/v1/updates/progress");
      expect(prePaintPaths).not.toContain("/api/v1/settings/quota");
      expect(prePaintPaths).not.toContain("/api/v1/browser/objectives/global/state");

      // Advance past post-paint tick (16ms fake rAF + 0ms timer): fires global reconnect once (+1 -> total 3), previous commodore still held while in flight
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(3);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b1"]);
      expect(resolveBetaCommodores).toBeTypeOf("function");
      const postPaintPaths = serverB.conn.requests.slice(beforeRevisitReqCount + prePaintPaths.length).map((entry) => entry.path);
      expect(postPaintPaths).toContain(COMMODORE_ROUTES.list);
      // commodore/state·objectives/state는 목록 응답 뒤 살아 있는 id만 조회해 삭제된 사령관에 대한 조회를 방지한다.
      expect(postPaintPaths).not.toContain("/api/v1/commodore/state");
      expect(postPaintPaths).not.toContain("/api/v1/objectives/state");
      expect(postPaintPaths).toContain("/api/v1/approvals/list");
      expect(postPaintPaths).toContain("/api/v1/conversation-workbench");
      expect(postPaintPaths).toContain("/api/v1/updates/progress");
      expect(postPaintPaths).toContain("/api/v1/settings/quota");
      expect(postPaintPaths).toContain("/api/v1/browser/objectives/global/state");
      expect(postPaintPaths.length).toBeGreaterThanOrEqual(8);

      // Resolve B's fresh commodore list and flush effects
      serverB.data.interceptCommodores = undefined;
      resolveBetaCommodores(jsonResponse({
        commodores: serverB.data.commodores,
        order: ["cmd-b1", "cmd-b2"],
        sidebarLayout: EMPTY_SIDEBAR_LAYOUT,
      }));
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      const postListPaths = serverB.conn.requests.slice(beforeRevisitReqCount + prePaintPaths.length).map((entry) => entry.path);
      expect(postListPaths).toContain("/api/v1/commodore/state");
      expect(postListPaths).toContain("/api/v1/objectives/state");

      // New commodore created while B was inactive is now present in B's list and rendered DOM
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b1", "cmd-b2"]);
      expect(root.textContent).toContain("Beta Two");
      // Global reconnect did NOT fire a second time during post-switch effects
      expect(onGlobalReconnect).toHaveBeenCalledTimes(3);

      // Live SSE edits on B were NOT overwritten by t=0 boot snapshots
      expect(getState().objectiveRecords.map((r) => r.id)).toEqual(["obj-b-keep"]);
      expect(getState().groups.map((g) => g.id)).toEqual(["grp-b-old", "grp-b-live"]);

      // Criterion 4 preserved: open conversation, unsent draft, scroll memory, expansion
      expect(getState().activeObjectiveId).toBe("obj-b-keep");
      expect(getComposerDraft("obj-b-keep", storeB).read().text).toBe("keep this unsent beta draft");
      expect(getServerScrollMemory(storeB).read("chat:obj-b-keep")).toEqual({ scrollTop: 312, following: false, bottomDistance: 88 });
      expect(readCommanderExpanded(storeB).has("cmd-b1")).toBe(true);
    } finally {
      stopReconnectSpy();
    }
  });

  it("enforces exact reconnect counts (active 1, bg-reconnect return 1 with archive refresh, halted->open 1) and ignores late cross-server responses on A->B->A", async () => {
    vi.useFakeTimers();

    const serverA = createStatefulServer({
      id: "srv-edge-a",
      kind: "home",
      label: "Alpha",
      status: "open",
      commodores: [makeCommodore("cmd-a1", "Alpha Initial", "th-a1")],
    });
    const serverB = createStatefulServer({
      id: "srv-edge-b",
      kind: "remote",
      label: "Beta",
      status: "open",
      commodores: [makeCommodore("cmd-b1", "Beta Initial", "th-b1")],
      archiveTotal: 1,
    });
    const serverC = createStatefulServer({
      id: "srv-edge-c",
      kind: "remote",
      label: "Gamma Closed",
      status: "closed",
      commodores: [makeCommodore("cmd-c1", "Gamma Ready", "th-c1")],
    });

    const bundle = createFakeScreenSlots({
      connections: [serverA.conn, serverB.conn, serverC.conn],
      home: serverA.conn,
      layout: "wide",
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });

    const onGlobalReconnect = vi.fn();
    const stopReconnectSpy = subscribeConsoleReconnect(onGlobalReconnect);

    try {
      // Mount on A: 0 reconnect calls
      act(() => { activeHandle = mountScreen(root, bundle.slots); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      const storeA = getActiveServer()!;
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      // 1) Active reconnect on A: exactly 1
      const streamA = serverA.conn.openStreams.get("/api/v1/objectives/events")!;
      act(() => {
        streamA.state.set("connecting");
        streamA.state.set("open");
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      // 2) Visit B (archive total = 1), return to A, then drop+reopen B in background with archive total = 4
      switchServerViaUi("srv-edge-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      const storeB = getActiveServer()!;
      expect(getObjectiveArchiveState(storeB).total).toBe(1);

      switchServerViaUi("srv-edge-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      onGlobalReconnect.mockClear();

      serverB.data.archiveTotal = 4;
      const streamB = serverB.conn.openStreams.get("/api/v1/objectives/events")!;
      act(() => {
        streamB.state.set("connecting");
        streamB.state.set("open");
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      // Background reconnect on inactive B must NOT fire global reconnect
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      // Returning to B fires global reconnect exactly once and refreshes B's archive count to 4
      switchServerViaUi("srv-edge-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      expect(getObjectiveArchiveState(storeB).total).toBe(4);

      // 3) Rapid A -> B -> A before paint drops B's deferred notification (0 requests to B), then late cross-server isolation
      switchServerViaUi("srv-edge-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      onGlobalReconnect.mockClear();

      let bRapidHits = 0;
      serverB.data.interceptCommodores = () => {
        bRapidHits += 1;
        return null;
      };
      switchServerViaUi("srv-edge-b");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      // Immediately switch back to A before post-paint tick: B's deferred refresh must be cancelled
      switchServerViaUi("srv-edge-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(bRapidHits).toBe(0);
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);

      let resolveLateB!: (response: Response) => void;
      serverB.data.interceptCommodores = () => new Promise<Response>((resolve) => { resolveLateB = resolve; });
      serverA.data.commodores = [makeCommodore("cmd-a2", "Alpha Fresh", "th-a2")];

      switchServerViaUi("srv-edge-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(20); });
      expect(resolveLateB).toBeTypeOf("function");

      serverB.data.interceptCommodores = undefined;
      switchServerViaUi("srv-edge-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-a2"]);

      // Resolve stale B response after returning to A -> A stays strictly isolated
      resolveLateB(jsonResponse({
        commodores: [makeCommodore("cmd-b-late", "Beta Late Contaminant", "th-b-late")],
        order: ["cmd-b-late"],
        sidebarLayout: EMPTY_SIDEBAR_LAYOUT,
      }));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(getActiveServer()).toBe(storeA);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-a2"]);
      expect(root.textContent).not.toContain("Beta Late Contaminant");

      // And in reverse: a late A response arriving after A -> B never enters B's bucket
      let resolveLateA!: (response: Response) => void;
      serverA.data.interceptCommodores = () => new Promise<Response>((resolve) => { resolveLateA = resolve; });
      serverB.data.commodores = [makeCommodore("cmd-b2", "Beta Fresh", "th-b2")];

      // Trigger A's refresh via active reconnect, then immediately switch A -> B before A resolves
      act(() => {
        streamA.state.set("connecting");
        streamA.state.set("open");
      });
      expect(resolveLateA).toBeTypeOf("function");
      serverA.data.interceptCommodores = undefined;

      switchServerViaUi("srv-edge-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(getActiveServer()).toBe(storeB);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b2"]);

      resolveLateA(jsonResponse({
        commodores: [makeCommodore("cmd-a-late", "Alpha Late Contaminant", "th-a-late")],
        order: ["cmd-a-late"],
        sidebarLayout: EMPTY_SIDEBAR_LAYOUT,
      }));
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(getActiveServer()).toBe(storeB);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-b2"]);
      expect(root.textContent).not.toContain("Alpha Late Contaminant");

      // 4) Switch to halted server C: 0 reconnect calls and 0 requests while closed, then exactly 1 on first open
      onGlobalReconnect.mockClear();
      switchServerViaUi("srv-edge-c");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      expect(serverC.conn.requests).toEqual([]);
      expect(serverC.conn.openStreams.size).toBe(0);

      act(() => { serverC.conn.status.set("open"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      expect(readCommodoreList().map((row) => row.commodoreId)).toEqual(["cmd-c1"]);

      // 5) Background reconnect -> status "connecting" (stream stays open) -> switch -> status "open" flushes archive + snapshots + reconnect once
      switchServerViaUi("srv-edge-a");
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      onGlobalReconnect.mockClear();

      serverB.data.archiveTotal = 7;
      serverB.data.objectiveRecords = [makeObjectiveRecord("obj-b-after-connecting", "cmd-b2", "th-b2", "Recovered After Connecting")];
      act(() => {
        streamB.state.set("connecting");
        streamB.state.set("open");
        serverB.conn.status.set("connecting");
      });
      switchServerViaUi("srv-edge-b");
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);

      act(() => { serverB.conn.status.set("open"); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(1);
      expect(getObjectiveArchiveState(storeB).total).toBe(7);
      expect(getServerConsoleState(storeB).objectiveRecords.map((r) => r.id)).toEqual(["obj-b-after-connecting"]);

      // 6) Unmount while a switch notification is still pending cancels it cleanly (0 calls after unmount)
      onGlobalReconnect.mockClear();
      switchServerViaUi("srv-edge-a");
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
      const handleToUnmount = activeHandle!;
      activeHandle = null;
      act(() => { handleToUnmount.unmount(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(onGlobalReconnect).toHaveBeenCalledTimes(0);
    } finally {
      stopReconnectSpy();
    }
  });
});
