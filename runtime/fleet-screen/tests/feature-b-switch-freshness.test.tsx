// @vitest-environment jsdom
import { selectConsole } from "./console-menu.js";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { preloadObjectiveRecordsDesktop } from "../features/workspace/client/objective-records.js";
import { setState } from "../core/client/src/integration/store.js";
import {
  createFakeScreenSlots,
  createFakeServerConnection,
  type FakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";
import { setMobileDestination } from "../core/client/src/chrome/mobile/mobile-store.js";
import { openCommodoreConversation } from "../features/commodore/client/commodore-conversation.js";
import { loadCommodore, openCommodoreMobile, readCommodore } from "../features/commodore/client/commodore-state.js";
import { openTaskforce } from "../features/commodore/client/taskforce/taskforce.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALPHA_COMMODORE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ALPHA_THEATER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BETA_COMMODORE_1_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const BETA_THEATER_1_ID = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BETA_COMMODORE_2_ID = "12121212-1212-4121-8121-121212121212";
const BETA_THEATER_2_ID = "34343434-3434-4343-8343-343434343434";
const BETA_COMMODORE_DELETE_ID = "56565656-5656-4565-8565-565656565656";
const BETA_THEATER_DELETE_ID = "78787878-7878-4787-8787-787878787878";

interface MutableCommodoreSeed {
  readonly commodoreId: string;
  alias: string;
  readonly theaterId: string;
  readonly theaterName: string;
  description: string;
  asks: Array<{
    readonly id: string;
    readonly commodoreId: string;
    readonly objectiveId: string;
    readonly reason: string;
    readonly createdAt: number;
    readonly settled: boolean;
    readonly questions: readonly {
      readonly header: string;
      readonly text: string;
      readonly options: readonly { readonly label: string; readonly description: string }[];
    }[];
  }>;
  transcript: Array<{
    readonly seq: number;
    readonly at: number;
    readonly kind: "text" | "message";
    readonly text: string;
  }>;
}

interface MutableTaskforceSeed {
  readonly id: string;
  name: string;
  topic: string;
  readonly members: readonly string[];
  entries: Array<{
    readonly seq: number;
    readonly at: number;
    readonly speaker: { readonly kind: "person" } | { readonly kind: "commodore"; readonly commodoreId: string };
    readonly text: string;
    readonly mentions: readonly string[];
  }>;
  /** 참이면 목록 응답이 실제 서버처럼 마지막 원장 줄을 `preview`로 싣는다. */
  readonly listPreview?: boolean;
}

interface MutableServerState {
  readonly id: string;
  readonly kind: "home" | "remote";
  readonly label: string;
  commodores: MutableCommodoreSeed[];
  globalPlugins: string[];
  catalogPlugins: Array<{
    readonly id: string;
    readonly name: string;
    readonly displayName: string;
    readonly marketplace: string;
    readonly description: string;
  }>;
  pluginDetails: Record<string, {
    readonly id: string;
    readonly name: string;
    readonly displayName: string;
    readonly marketplace: string;
    readonly description: string;
    readonly readme?: string;
  }>;
  browserState: {
    driving: boolean;
    tabs: Array<{ readonly id: string }>;
  };
  taskforceEnabled: boolean;
  taskforceUnavailable?: boolean;
  taskforces: MutableTaskforceSeed[];
  marketplaceStatus?: "ready" | "syncing";
  echoLanguageOnFirstState?: boolean;
  onCommodoreStateRequest?: (commodoreId: string, buildResponse: () => Response) => Response | Promise<Response>;
  updateProgress: Record<string, unknown>;
  quotaToolbarProviders: string[];
  quotaClaudeUtilization: number;
}

function makeMutableServer(initial: MutableServerState): {
  readonly state: MutableServerState;
  readonly connection: FakeServerConnection;
  readonly requests: string[];
} {
  const state = initial;
  const requests: string[] = [];
  const persistedLanguageIds = new Set<string>();

  const toCommodoreSummary = (c: MutableCommodoreSeed) => ({
    commodoreId: c.commodoreId,
    alias: c.alias,
    theaters: [{
      theaterId: c.theaterId,
      name: c.theaterName,
      label: c.theaterName,
      status: "available",
      path: `/tmp/${state.id}/${c.theaterId}`,
    }],
    run: { phase: "idle", totals: { actions: 0 } },
    openAskCount: c.asks.length,
  });

  const connection = createFakeServerConnection({
    id: state.id,
    kind: state.kind,
    label: state.label,
    status: "open",
    onRequest: (reqPath, init) => {
      requests.push(reqPath);
      const body = typeof init?.body === "string" ? init.body : "";

      if (reqPath === "/api/v1/settings/global") {
        return new Response(JSON.stringify({
          consolePortMode: "dynamic",
          consoleStaticPort: null,
          seenFeatureTours: ["commissioning", "taskforce"],
          theme: "dark",
          language: "en",
          experiments: {
            commodore: true,
            taskforce: state.taskforceEnabled,
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/list") {
        const ids = state.commodores.map((c) => c.commodoreId);
        return new Response(JSON.stringify({
          commodores: state.commodores.map(toCommodoreSummary),
          order: ids,
          layout: { sections: [], unsectioned: ids },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/console-roster") {
        return new Response(JSON.stringify({
          v: 1,
          commodores: state.commodores.map((c) => ({
            id: c.commodoreId,
            name: c.alias,
            look: null,
            run: "idle",
            preview: "",
            commanders: [],
          })),
          more: 0,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/state") {
        let requestedId = "";
        let requestedLanguage: string | undefined;
        try {
          const parsed = JSON.parse(body) as { commodoreId?: string; language?: string };
          requestedId = parsed.commodoreId ?? "";
          requestedLanguage = parsed.language;
        } catch { /* ignore */ }
        const buildResponse = () => {
          const found = state.commodores.find((c) => c.commodoreId === requestedId);
          if (!found) return new Response(JSON.stringify({ error: "unknown_commodore" }), { status: 404 });
          const summary = toCommodoreSummary(found);
          const commodoreState = {
            commodoreId: found.commodoreId,
            alias: found.alias,
            description: found.description,
            asks: found.asks,
            theaters: summary.theaters,
            routines: [],
            ...(requestedLanguage ? { language: requestedLanguage } : {}),
          };
          if (state.echoLanguageOnFirstState && requestedLanguage && !persistedLanguageIds.has(found.commodoreId)) {
            persistedLanguageIds.add(found.commodoreId);
            // 실제 호스트(`routes.ts:150`)처럼 200 응답 직전에 `commodore` SSE로 `change: "language"` 메아리를 쏜다.
            connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
              op: "state",
              commodoreId: found.commodoreId,
              theaterIds: [found.theaterId],
              state: commodoreState,
              change: "language",
            }));
          }
          return new Response(JSON.stringify({
            commodoreId: found.commodoreId,
            theaterIds: [found.theaterId],
            enabled: true,
            active: true,
            boardReady: true,
            defaults: { backend: "claude", model: null, effort: null },
            run: { phase: "idle", totals: { actions: 0 } },
            asks: {
              open: found.asks.length,
              objectives: Object.fromEntries(found.asks.map((ask) => [ask.objectiveId, { title: ask.reason }])),
            },
            state: commodoreState,
          }), { status: 200 });
        };
        if (state.onCommodoreStateRequest) {
          return state.onCommodoreStateRequest(requestedId, buildResponse);
        }
        return buildResponse();
      }
      if (reqPath === "/api/v1/commodore/transcript") {
        let requestedId = "";
        try { requestedId = (JSON.parse(body) as { commodoreId?: string }).commodoreId ?? ""; } catch { /* ignore */ }
        const found = state.commodores.find((c) => c.commodoreId === requestedId);
        return new Response(JSON.stringify({
          entries: found?.transcript ?? [],
          hasMore: false,
          clearedThrough: 0,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/cli-status") {
        return new Response(JSON.stringify({ status: "ready" }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/plugins/global/list") {
        return new Response(JSON.stringify({
          plugins: [...state.globalPlugins],
          objectiveExcluded: [],
          installedBy: {},
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/plugins/auth/status") {
        return new Response(JSON.stringify({ plugins: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/marketplaces/list") {
        return new Response(JSON.stringify({
          marketplaces: [{
            name: "official",
            kind: "github",
            locator: "fleet/official",
            preset: true,
            enabled: true,
            status: state.marketplaceStatus ?? "ready",
            pluginCount: state.catalogPlugins.length,
          }],
          plugins: [...state.catalogPlugins],
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/commodore/plugins/detail") {
        let pluginId = "";
        try { pluginId = (JSON.parse(body) as { pluginId?: string }).pluginId ?? ""; } catch { /* ignore */ }
        const detail = state.pluginDetails[pluginId] ?? state.catalogPlugins.find((p) => p.id === pluginId);
        if (!detail) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        return new Response(JSON.stringify({ plugin: detail }), { status: 200 });
      }
      if (reqPath === "/api/v1/browser/objectives/global/state") {
        return new Response(JSON.stringify({
          browserId: "global",
          driving: state.browserState.driving,
          tabs: state.browserState.tabs,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/taskforce/list") {
        if (state.taskforceUnavailable) {
          return new Response(JSON.stringify({ error: "taskforce_unavailable" }), { status: 404 });
        }
        return new Response(JSON.stringify({
          taskforces: state.taskforces.map((tf) => ({
            id: tf.id,
            name: tf.name,
            topic: tf.topic,
            createdAt: 1,
            members: tf.members,
            judging: [],
            lastSeq: tf.entries.at(-1)?.seq ?? 0,
            ...(tf.listPreview && tf.entries.length > 0
              ? { preview: { seq: tf.entries.at(-1)!.seq, at: tf.entries.at(-1)!.at, text: tf.entries.at(-1)!.text, speaker: tf.entries.at(-1)!.speaker } }
              : {}),
          })),
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/taskforce/read") {
        let tfId = "";
        try {
          const parsed = JSON.parse(body) as { taskforceId?: string; id?: string };
          tfId = parsed.taskforceId ?? parsed.id ?? "";
        } catch { /* ignore */ }
        const found = state.taskforces.find((tf) => tf.id === tfId);
        if (!found) return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
        return new Response(JSON.stringify({
          taskforce: {
            id: found.id,
            name: found.name,
            topic: found.topic,
            members: found.members,
            chain: { limit: 4, count: 0, paused: false },
            lastSeq: found.entries.at(-1)?.seq ?? 0,
          },
          entries: found.entries,
          hasMore: false,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/settings/quota") {
        return new Response(JSON.stringify({
          value: {
            toolbarProviders: [...state.quotaToolbarProviders],
            providerOrder: [...state.quotaToolbarProviders],
          },
        }), { status: 200 });
      }
      if (reqPath.startsWith("/api/v1/quota/summary")) {
        const idleProvider = { status: "disconnected" };
        return new Response(JSON.stringify({
          providers: {
            anthropic: idleProvider,
            claude: {
              status: "ok",
              plan: "Max",
              fetchedAt: Date.now(),
              windows: [{
                id: "five_hour",
                label: "5h",
                usedPercent: state.quotaClaudeUtilization,
                resetsAt: Date.now() + 3_600_000,
              }],
            },
            codex: idleProvider,
            gemini: idleProvider,
            "muse-code": idleProvider,
            opencode: idleProvider,
            xai: idleProvider,
          },
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/updates/progress") {
        return new Response(JSON.stringify(state.updateProgress), { status: 200 });
      }
      if (reqPath === "/api/v1/updates/release-notes") {
        return new Response(JSON.stringify({ notes: [], sourceRef: "main", fetchedAt: 1, stale: false }), { status: 200 });
      }
      if (reqPath === "/api/v1/status") {
        return new Response(JSON.stringify({
          name: state.label,
          workspaces: 1,
          version: "1.324.0",
          channel: "local",
          updateAvailable: false,
          port: 3000,
          portMode: "dynamic",
          requestedPort: null,
          effectivePort: 3000,
          portHonored: true,
        }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/state") {
        return new Response(JSON.stringify({ objectives: [], launch: { available: true } }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records") {
        return new Response(JSON.stringify({ objectiveRecords: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/objectives/records/archive") {
        return new Response(JSON.stringify({ entries: [], count: 0, total: 0 }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/state") {
        return new Response(JSON.stringify({ agentClis: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/agent/sessions") {
        return new Response(JSON.stringify({ sessions: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/approvals/list") {
        return new Response(JSON.stringify({ requests: [] }), { status: 200 });
      }
      if (reqPath === "/api/v1/avatars") {
        return new Response(JSON.stringify({ entries: {} }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    },
  });

  return { state, connection, requests };
}

function stubJsdomEnv() {
  const prevGetAnimations = (document as unknown as { getAnimations?: unknown }).getAnimations;
  const prevRangeRect = Range.prototype.getBoundingClientRect;
  const prevScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const prevGetContext = HTMLCanvasElement.prototype.getContext;
  Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: () => [] });
  Range.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, width: 80, height: 16, top: 0, right: 80, bottom: 16, left: 0, toJSON: () => ({}),
  });
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLCanvasElement.prototype.getContext = (() => null) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  if (typeof globalThis.CSS === "undefined") {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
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
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("EventSource", class {
    readyState = 1;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    addEventListener() {}
    removeEventListener() {}
    close() {}
  });
  return () => {
    if (prevGetAnimations === undefined) delete (document as unknown as { getAnimations?: unknown }).getAnimations;
    else Object.defineProperty(document, "getAnimations", { configurable: true, writable: true, value: prevGetAnimations });
    Range.prototype.getBoundingClientRect = prevRangeRect;
    HTMLElement.prototype.scrollIntoView = prevScrollIntoView;
    HTMLCanvasElement.prototype.getContext = prevGetContext;
  };
}

function makeDefaultPair(options: { readonly taskforceEnabled?: boolean } = {}) {
  const serverA = makeMutableServer({
    id: "srv-a",
    kind: "home",
    label: "Alpha Server",
    commodores: [{
      commodoreId: ALPHA_COMMODORE_ID,
      alias: "Alpha Commodore",
      theaterId: ALPHA_THEATER_ID,
      theaterName: "Alpha Harbor",
      description: "Alpha description",
      asks: [],
      transcript: [{ seq: 1, at: 1, kind: "text", text: "Alpha initial note" }],
    }],
    globalPlugins: ["alpha-only@official"],
    catalogPlugins: [
      {
        id: "alpha-only@official",
        name: "alpha-only",
        displayName: "Alpha Only Catalog Plugin",
        marketplace: "official",
        description: "Catalog item belonging to Server A",
      },
      {
        id: "shared-plugin@official",
        name: "shared-plugin",
        displayName: "Shared Plugin",
        marketplace: "official",
        description: "Shared plugin on Server A",
      },
    ],
    pluginDetails: {
      "shared-plugin@official": {
        id: "shared-plugin@official",
        name: "shared-plugin",
        displayName: "Shared Plugin",
        marketplace: "official",
        description: "Alpha Server Plugin Detail",
      },
    },
    browserState: { driving: false, tabs: [] },
    taskforceEnabled: options.taskforceEnabled === true,
    taskforces: options.taskforceEnabled
      ? [{
        id: "tf-alpha-1",
        name: "Alpha Taskforce",
        topic: "Alpha TF Topic",
        members: [ALPHA_COMMODORE_ID],
        entries: [{ seq: 1, at: 1, speaker: { kind: "person" }, text: "Alpha TF initial", mentions: [] }],
      }]
      : [],
    updateProgress: { state: "idle" },
    quotaToolbarProviders: ["claude"],
    quotaClaudeUtilization: 18,
  });

  const serverB = makeMutableServer({
    id: "srv-b",
    kind: "remote",
    label: "Beta Server",
    commodores: [{
      commodoreId: BETA_COMMODORE_1_ID,
      alias: "Beta Commodore One",
      theaterId: BETA_THEATER_1_ID,
      theaterName: "Beta Dock",
      description: "Initial Beta description",
      asks: [],
      transcript: [{ seq: 1, at: 1, kind: "text", text: "Initial Beta transcript line" }],
    }],
    globalPlugins: ["beta-base@official"],
    catalogPlugins: [
      {
        id: "beta-fresh-catalog@official",
        name: "beta-fresh-catalog",
        displayName: "Beta Fresh Catalog Plugin",
        marketplace: "official",
        description: "Catalog item belonging to Server B",
      },
      {
        id: "shared-plugin@official",
        name: "shared-plugin",
        displayName: "Shared Plugin",
        marketplace: "official",
        description: "Shared plugin on Server B",
      },
    ],
    pluginDetails: {
      "shared-plugin@official": {
        id: "shared-plugin@official",
        name: "shared-plugin",
        displayName: "Shared Plugin",
        marketplace: "official",
        description: "Beta Server Plugin Detail",
      },
    },
    browserState: { driving: false, tabs: [] },
    taskforceEnabled: options.taskforceEnabled === true,
    taskforces: options.taskforceEnabled
      ? [{
        id: "tf-beta-1",
        name: "Beta Existing TF",
        topic: "Old Beta TF Topic",
        members: [BETA_COMMODORE_1_ID],
        entries: [{ seq: 1, at: 1, speaker: { kind: "person" }, text: "Initial Beta TF note", mentions: [] }],
      }]
      : [],
    updateProgress: { state: "idle" },
    quotaToolbarProviders: ["claude"],
    quotaClaudeUtilization: 42,
  });

  return { serverA, serverB };
}

describe("Feature B switch freshness across real App (wide + mobile)", () => {
  let root: HTMLDivElement;
  let activeHandle: ScreenTestMount | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    activeHandle = null;
    window.history.replaceState(null, "", "/");
    root = document.createElement("div");
    document.body.appendChild(root);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    restoreDom = stubJsdomEnv();
  });

  afterEach(() => {
    if (activeHandle) {
      const handle = activeHandle;
      activeHandle = null;
      act(() => { handle.unmount(); });
    }
    root.remove();
    restoreDom?.();
    restoreDom = null;
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setState({
      bootstrapped: false,
      objectiveRecords: [],
      objectiveRecordsHydrated: false,
      connection: "connecting",
      connectionLostAt: null,
    });
  });

  async function flushUi(ms = 400): Promise<void> {
    await act(async () => {
      await preloadObjectiveRecordsDesktop();
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  async function mountPair(
    layout: "wide" | "compact",
    options: { readonly taskforceEnabled?: boolean; readonly preferred?: "srv-a" | "srv-b" } = {},
  ) {
    const { serverA, serverB } = makeDefaultPair(options);
    const bundle = createFakeScreenSlots({
      connections: [serverA.connection, serverB.connection],
      home: serverA.connection,
      preferred: options.preferred ?? "srv-a",
      layout,
      routeBase: "",
      storageInitial: { "fleet-console.locale": "en" },
    });
    act(() => {
      activeHandle = mountScreenForTest(root, bundle.slots);
    });
    await flushUi(500);

    const selectServer = async (id: string) => {
      if (layout === "wide") {
        selectConsole(activeHandle, { id });
        await flushUi(500);
        return;
      }
      // Mobile: return to home first if on a sub-screen, then tap the inactive server's roster row (or switch button).
      act(() => { setMobileDestination({ kind: "home" }); });
      await flushUi(300);
      const group = root.querySelector<HTMLElement>(`.mobile-console-group[data-console-id="${id}"]`);
      expect(group, `Mobile server group for "${id}" should be present`).not.toBeNull();
      const switchBtn = group!.querySelector<HTMLButtonElement>(`[data-server-switch="${id}"]`)
        ?? group!.querySelector<HTMLButtonElement>("[data-roster-commodore]");
      expect(switchBtn, `Mobile switch target for "${id}" should be present`).not.toBeNull();
      act(() => { switchBtn!.click(); });
      await flushUi(500);
      // After jumping via a roster commodore row, return to mobile home to inspect the active server's home list.
      act(() => { setMobileDestination({ kind: "home" }); });
      await flushUi(300);
    };

    return { serverA, serverB, bundle, selectServer };
  }

  it("commodore-list switch freshness (wide): shows commodore created on inactive server B after switching A -> B", async () => {
    const { serverB, selectServer } = await mountPair("wide");

    // Visit B once so B's commodore-list bucket is hydrated with its initial commodore.
    await selectServer("srv-b");
    expect(root.textContent).toContain("Beta Commodore One");

    // Return to A, then create a new commodore on B while B is inactive.
    await selectServer("srv-a");
    serverB.state.commodores.push({
      commodoreId: BETA_COMMODORE_2_ID,
      alias: "Beta Fresh Commodore",
      theaterId: BETA_THEATER_2_ID,
      theaterName: "Beta Pier Two",
      description: "Created while B was inactive",
      asks: [],
      transcript: [],
    });

    // Switch back to B: the newly created commodore MUST appear in the wide sidebar.
    await selectServer("srv-b");
    const sidebar = root.querySelector<HTMLElement>(".objective-records-side-bar");
    expect(sidebar).not.toBeNull();
    expect(sidebar!.textContent).toContain("Beta Commodore One");
    expect(sidebar!.textContent).toContain("Beta Fresh Commodore");
  });

  it("commodore-list switch freshness (mobile): shows commodore created on inactive server B after switching A -> B", async () => {
    const { serverB, selectServer } = await mountPair("compact");

    await selectServer("srv-b");
    const activeGroupBefore = root.querySelector<HTMLElement>('.mobile-console-group.is-active[data-console-id="srv-b"]');
    expect(activeGroupBefore).not.toBeNull();
    expect(activeGroupBefore!.textContent).toContain("Beta Commodore One");

    await selectServer("srv-a");
    serverB.state.commodores.push({
      commodoreId: BETA_COMMODORE_2_ID,
      alias: "Beta Fresh Mobile Commodore",
      theaterId: BETA_THEATER_2_ID,
      theaterName: "Beta Pier Two",
      description: "Created while B was inactive",
      asks: [],
      transcript: [],
    });

    await selectServer("srv-b");
    const activeGroupAfter = root.querySelector<HTMLElement>('.mobile-console-group.is-active[data-console-id="srv-b"]');
    expect(activeGroupAfter).not.toBeNull();
    expect(activeGroupAfter!.textContent).toContain("Beta Commodore One");
    expect(activeGroupAfter!.textContent).toContain("Beta Fresh Mobile Commodore");
  });

  it("commodore-state switch freshness (wide): refreshes cached commodore asks and transcript mutated on inactive server B", async () => {
    const wide = await mountPair("wide");
    await wide.selectServer("srv-b");
    act(() => {
      expect(openCommodoreConversation(BETA_COMMODORE_1_ID)).toBe(true);
    });
    await flushUi(400);
    expect(root.textContent).toContain("Initial Beta transcript line");

    await wide.selectServer("srv-a");
    wide.serverB.state.commodores[0]!.asks = [{
      id: "ask-fresh-beta",
      commodoreId: BETA_COMMODORE_1_ID,
      objectiveId: "obj-fresh-beta",
      reason: "Fresh Beta Approval Ask",
      createdAt: 2,
      settled: false,
      questions: [{
        header: "Deploy",
        text: "Proceed with fresh beta deploy?",
        options: [{ label: "Yes", description: "Deploy now" }],
      }],
    }];
    wide.serverB.state.commodores[0]!.transcript.push({
      seq: 2,
      at: 2,
      kind: "text",
      text: "Fresh Beta Transcript Reply",
    });

    await wide.selectServer("srv-b");
    act(() => {
      openCommodoreConversation(BETA_COMMODORE_1_ID);
    });
    await flushUi(400);
    expect(root.textContent).toContain("Fresh Beta Transcript Reply");
    expect(root.textContent).toContain("Proceed with fresh beta deploy?");
  });

  it("commodore-state switch freshness (mobile): refreshes cached commodore transcript mutated on inactive server B", async () => {
    const mobile = await mountPair("compact");
    await mobile.selectServer("srv-b");
    act(() => {
      openCommodoreMobile("log", BETA_COMMODORE_1_ID, true);
    });
    await flushUi(400);
    expect(root.textContent).toContain("Initial Beta transcript line");

    await mobile.selectServer("srv-a");
    mobile.serverB.state.commodores[0]!.transcript.push({
      seq: 2,
      at: 2,
      kind: "text",
      text: "Fresh Mobile Beta Transcript Reply",
    });

    await mobile.selectServer("srv-b");
    act(() => {
      openCommodoreMobile("log", BETA_COMMODORE_1_ID, true);
    });
    await flushUi(400);
    expect(root.textContent).toContain("Fresh Mobile Beta Transcript Reply");
  });

  it("global-plugins switch freshness (wide): reloads global plugin count after switching A -> B", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-b" });

    // B's initial global plugins pill loads cleanly with 1 installed plugin.
    const pillBefore = root.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
    expect(pillBefore).not.toBeNull();
    expect(pillBefore!.querySelector(".commodore-plugins-nav-count")?.textContent?.trim()).toBe("1");

    // Switch to A, then install a 2nd global plugin on B while B is inactive.
    await selectServer("srv-a");
    serverB.state.globalPlugins = ["beta-base@official", "fresh-beta-plugin@official"];

    // Switch back to B: global plugins pill MUST reload to 2.
    await selectServer("srv-b");
    const pillAfter = root.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
    expect(pillAfter).not.toBeNull();
    expect(pillAfter!.querySelector(".commodore-plugins-nav-count")?.textContent?.trim()).toBe("2");
  });

  it("commodore-plugins catalog and detail cache switch freshness (wide): refreshes catalog and plugin detail after switching A -> B", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-a" });

    // Open plugin palette on A so module-level catalog & detailCache hydrate with Server A's plugins.
    const pillOnA = root.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
    expect(pillOnA).not.toBeNull();
    act(() => { pillOnA!.click(); });
    await flushUi(300);
    expect(document.body.textContent).toContain("Alpha Only Catalog Plugin");

    const sharedBtnA = document.body.querySelector<HTMLButtonElement>('[data-plugin-id="shared-plugin@official"]');
    expect(sharedBtnA).not.toBeNull();
    act(() => { sharedBtnA!.click(); });
    await flushUi(300);
    expect(document.body.textContent).toContain("Alpha Server Plugin Detail");

    // Mutate B's catalog & detail while B is inactive, then switch A -> B.
    serverB.state.catalogPlugins.push({
      id: "beta-mutated@official",
      name: "beta-mutated",
      displayName: "Beta Mutated While Inactive Plugin",
      marketplace: "official",
      description: "Added on B while viewing A",
    });
    serverB.state.pluginDetails["shared-plugin@official"] = {
      id: "shared-plugin@official",
      name: "shared-plugin",
      displayName: "Shared Plugin",
      marketplace: "official",
      description: "Beta Fresh Plugin Detail After Switch",
    };

    await selectServer("srv-b");
    const pillOnB = root.querySelector<HTMLButtonElement>(".commodore-plugins-nav");
    expect(pillOnB).not.toBeNull();
    act(() => { pillOnB!.click(); });
    await flushUi(300);

    // Palette MUST show B's fresh catalog (not A's stale cached catalog) and B's fresh plugin detail.
    expect(document.body.textContent).toContain("Beta Mutated While Inactive Plugin");
    const sharedBtnB = document.body.querySelector<HTMLButtonElement>('[data-plugin-id="shared-plugin@official"]');
    expect(sharedBtnB).not.toBeNull();
    act(() => { sharedBtnB!.click(); });
    await flushUi(300);
    expect(document.body.textContent).toContain("Beta Fresh Plugin Detail After Switch");
  });

  it("browser-surface switch freshness (wide): refreshes browser driving state mutated on inactive server B", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-b" });

    // Visit B while browser is idle: initial GET .../global/state completes and button is not driving.
    expect(serverB.requests).toContain("/api/v1/browser/objectives/global/state");
    // The browser chip stands at the bottom of the chat's right rail, so open a Commodore chat first.
    act(() => { expect(openCommodoreConversation(BETA_COMMODORE_1_ID)).toBe(true); });
    await flushUi(400);
    const browserBtnBefore = root.querySelector<HTMLButtonElement>(".context-rail-chip.is-browser");
    expect(browserBtnBefore).not.toBeNull();
    expect(browserBtnBefore!.classList.contains("is-driving")).toBe(false);

    // Switch to A, then start agent browser driving on inactive server B.
    await selectServer("srv-a");
    serverB.state.browserState = { driving: true, tabs: [{ id: "tab-1" }, { id: "tab-2" }] };

    // Switch back to B: the rail browser chip MUST reflect B's fresh driving state.
    await selectServer("srv-b");
    act(() => { openCommodoreConversation(BETA_COMMODORE_1_ID); });
    await flushUi(400);
    const browserBtnAfter = root.querySelector<HTMLButtonElement>(".context-rail-chip.is-browser");
    expect(browserBtnAfter).not.toBeNull();
    expect(browserBtnAfter!.classList.contains("is-driving")).toBe(true);
    expect(browserBtnAfter!.querySelector(".context-rail-browser-live")).not.toBeNull();
  });

  it("taskforce/state switch freshness (wide): shows taskforce created and ledger updated on inactive server B", async () => {
    const wide = await mountPair("wide", { taskforceEnabled: true, preferred: "srv-b" });
    expect(root.textContent).toContain("Beta Existing TF");
    act(() => { openTaskforce("tf-beta-1"); });
    await flushUi(400);
    expect(root.textContent).toContain("Initial Beta TF note");

    await wide.selectServer("srv-a");
    wide.serverB.state.taskforces.push({
      id: "tf-beta-2",
      name: "Beta Fresh TF",
      topic: "Fresh TF Topic",
      members: [BETA_COMMODORE_1_ID],
      entries: [],
    });
    wide.serverB.state.taskforces[0]!.entries.push({
      seq: 2,
      at: 2,
      speaker: { kind: "person" },
      text: "Fresh Beta TF Ledger Line",
      mentions: [],
    });

    await wide.selectServer("srv-b");
    expect(root.querySelector(".objective-records-side-bar")?.textContent).toContain("Beta Fresh TF");
    act(() => { openTaskforce("tf-beta-1"); });
    await flushUi(400);
    expect(root.textContent).toContain("Fresh Beta TF Ledger Line");
  });

  it("sidebar TaskForce preview shows the last line as plain text without raw markdown backticks", async () => {
    const wide = await mountPair("wide", { taskforceEnabled: true, preferred: "srv-a" });
    wide.serverB.state.taskforces.push({
      id: "tf-beta-md",
      name: "Beta Markdown TF",
      topic: "Markdown TF Topic",
      members: [BETA_COMMODORE_1_ID],
      entries: [{
        seq: 1,
        at: 3,
        speaker: { kind: "commodore", commodoreId: BETA_COMMODORE_1_ID },
        text: "좋습니다. 그러면 `nebula-design-kit` 토큰 표 → **orbit-gateway** 순서로 정리하겠습니다.",
        mentions: [],
      }],
      listPreview: true,
    });

    await wide.selectServer("srv-b");
    const sidebar = root.querySelector(".objective-records-side-bar")?.textContent ?? "";
    expect(sidebar).toContain("Beta Markdown TF");
    expect(sidebar).toContain("좋습니다. 그러면 nebula-design-kit 토큰 표 → orbit-gateway 순서로 정리하겠습니다.");
    expect(sidebar).not.toContain("`nebula-design-kit`");
    expect(sidebar).not.toContain("**orbit-gateway**");
  });

  it("taskforce/state switch freshness (mobile): shows taskforce created on inactive server B", async () => {
    const mobile = await mountPair("compact", { taskforceEnabled: true, preferred: "srv-b" });
    const mobileGroupBefore = root.querySelector<HTMLElement>('.mobile-console-group.is-active[data-console-id="srv-b"]');
    expect(mobileGroupBefore?.textContent).toContain("Beta Existing TF");

    await mobile.selectServer("srv-a");
    mobile.serverB.state.taskforces.push({
      id: "tf-beta-2",
      name: "Beta Fresh Mobile TF",
      topic: "Fresh Mobile TF Topic",
      members: [BETA_COMMODORE_1_ID],
      entries: [],
    });

    await mobile.selectServer("srv-b");
    const mobileGroupAfter = root.querySelector<HTMLElement>('.mobile-console-group.is-active[data-console-id="srv-b"]');
    expect(mobileGroupAfter?.textContent).toContain("Beta Fresh Mobile TF");
  });

  it("updates/update-progress-store switch freshness (wide): shows update curtain started on inactive server B", async () => {
    const wide = await mountPair("wide");
    await wide.selectServer("srv-b");
    expect(root.querySelector(".update-curtain")).toBeNull();
    expect(wide.serverB.requests).toContain("/api/v1/updates/progress");

    await wide.selectServer("srv-a");
    wide.serverB.state.updateProgress = {
      state: "running",
      fromVersion: "1.324.0",
      targetVersion: "1.999.0",
      startedAt: "2026-12-03T14:40:00Z",
      phase: "installing",
    };

    await wide.selectServer("srv-b");
    const wideCurtain = root.querySelector<HTMLElement>(".update-curtain");
    expect(wideCurtain).not.toBeNull();
    expect(wideCurtain!.textContent).toContain("1.999.0");
  });

  it("updates/update-progress-store switch freshness (mobile): shows mobile update curtain started on inactive server B", async () => {
    const mobile = await mountPair("compact");
    await mobile.selectServer("srv-b");
    expect(root.querySelector(".mobile-update-screen")).toBeNull();
    expect(mobile.serverB.requests).toContain("/api/v1/updates/progress");

    await mobile.selectServer("srv-a");
    mobile.serverB.state.updateProgress = {
      state: "running",
      fromVersion: "1.324.0",
      targetVersion: "1.999.0",
      startedAt: "2026-12-03T14:40:00Z",
      phase: "installing",
    };

    await mobile.selectServer("srv-b");
    const mobileCurtain = root.querySelector<HTMLElement>(".mobile-update-screen");
    expect(mobileCurtain).not.toBeNull();
    expect(mobileCurtain!.textContent).toContain("1.999.0");
  });

  it("quota toolbar-setting and summary-store switch freshness (wide): reloads toolbar setting and quota reading after switching A -> B", async () => {
    const { serverB, selectServer } = await mountPair("wide");

    // First verify toolbar quota summary renders on home server A before any server switch.
    act(() => {
      expect(openCommodoreConversation(ALPHA_COMMODORE_ID)).toBe(true);
    });
    await flushUi(400);
    expect(root.querySelector(".quota-toolbar-summary")).not.toBeNull();

    // Update B's quota to elevated utilization (87%) while viewing A, then switch to B.
    serverB.state.quotaClaudeUtilization = 87;
    await selectServer("srv-b");
    act(() => {
      expect(openCommodoreConversation(BETA_COMMODORE_1_ID)).toBe(true);
    });
    await flushUi(400);

    const quotaSummary = root.querySelector<HTMLElement>(".quota-toolbar-summary");
    expect(quotaSummary).not.toBeNull();
    expect(quotaSummary!.textContent).toContain("87%");
  });

  it("switch single-read budget (wide): marketplaces/list fires once per switch even when syncing or mounted before deferred reconnect, taskforce/list <= 1, and genuine reconnect still refreshes", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-a" });
    serverB.state.marketplaceStatus = "syncing";
    serverB.state.taskforceUnavailable = true;

    // First visit A -> B with immediate palette open (before deferred rAF reconnect): must coalesce to 1 marketplaces/list.
    const beforeFirstVisit = serverB.connection.requests.length;
    act(() => {
      activeHandle!.servers.select("srv-b");
      root.querySelector<HTMLButtonElement>(".commodore-plugins-nav")?.click();
    });
    await flushUi(400);
    const firstVisitReqs = serverB.connection.requests.slice(beforeFirstVisit);
    expect(firstVisitReqs.filter((r) => r.path === "/api/v1/commodore/marketplaces/list")).toHaveLength(1);
    expect(firstVisitReqs.filter((r) => r.path === "/api/v1/taskforce/list").length).toBeLessThanOrEqual(1);

    // Close palette by switching B -> A, then revisit A -> B with palette closed and marketplace still syncing.
    await selectServer("srv-a");
    const beforeRevisit = serverB.connection.requests.length;
    await selectServer("srv-b");
    // Wait past SYNC_POLL_MS (2000ms): closed GlobalPluginsEntry must NOT start background 2s polling.
    await flushUi(2_150);
    const revisitReqs = serverB.connection.requests.slice(beforeRevisit);
    expect(revisitReqs.filter((r) => r.path === "/api/v1/commodore/marketplaces/list")).toHaveLength(0);
    expect(revisitReqs.filter((r) => r.path === "/api/v1/taskforce/list").length).toBeLessThanOrEqual(1);

    // An open palette still refreshes once on a genuine reconnect. Closed navigation needs only the count.
    act(() => root.querySelector<HTMLButtonElement>(".commodore-plugins-nav")!.click());
    await flushUi(300);
    const beforeReconnect = serverB.connection.requests.length;
    const streamB = serverB.connection.openStreams.get("/api/v1/objectives/events");
    expect(streamB).toBeDefined();
    act(() => {
      streamB!.state.set("connecting");
      streamB!.state.set("open");
    });
    await flushUi(300);
    const reconnectReqs = serverB.connection.requests.slice(beforeReconnect);
    expect(reconnectReqs.filter((r) => r.path === "/api/v1/commodore/marketplaces/list")).toHaveLength(1);
  });

  it("mutated switch echo & deleted commodore (wide): 1 commodore/list, 1 commodore/state for new commodore despite language SSE echo, 0 state calls for deleted commodore, and real SSE events still apply", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-b" });

    // Seed a second commodore on B, refresh via switch cycle so BOTH Beta 1 and Beta Delete Me are cached in B's commodore:state bucket.
    serverB.state.commodores.push({
      commodoreId: BETA_COMMODORE_DELETE_ID,
      alias: "Beta Delete Me",
      theaterId: BETA_THEATER_DELETE_ID,
      theaterName: "Beta Delete Pier",
      description: "Will be deleted while viewing A",
      asks: [],
      transcript: [],
    });
    await selectServer("srv-a");
    await selectServer("srv-b");
    expect(readCommodore(BETA_COMMODORE_DELETE_ID).view).not.toBeNull();
    expect(readCommodore(BETA_COMMODORE_1_ID).view).not.toBeNull();

    // Switch to A, then delete Beta Delete Me and create Beta OOB Comm while B is inactive (with real host language echo).
    await selectServer("srv-a");
    serverB.state.commodores = serverB.state.commodores.filter((c) => c.commodoreId !== BETA_COMMODORE_DELETE_ID);
    serverB.state.commodores.push({
      commodoreId: BETA_COMMODORE_2_ID,
      alias: "Beta OOB Comm",
      theaterId: BETA_THEATER_2_ID,
      theaterName: "Beta OOB Pier",
      description: "Created while B was inactive",
      asks: [],
      transcript: [],
    });
    serverB.state.echoLanguageOnFirstState = true;

    const beforeSwitch = serverB.connection.requests.length;
    await selectServer("srv-b");
    const switchReqs = serverB.connection.requests.slice(beforeSwitch);
    const listCount = switchReqs.filter((r) => r.path === "/api/v1/commodore/list").length;
    const stateRequestsFor = (id: string) => switchReqs.filter((r) => {
      if (r.path !== "/api/v1/commodore/state" || typeof r.init?.body !== "string") return false;
      try { return (JSON.parse(r.init.body) as { commodoreId?: string }).commodoreId === id; } catch { return false; }
    });

    expect(listCount).toBe(1);
    expect(stateRequestsFor(BETA_COMMODORE_2_ID)).toHaveLength(1);
    expect(stateRequestsFor(BETA_COMMODORE_1_ID)).toHaveLength(1);
    expect(stateRequestsFor(BETA_COMMODORE_DELETE_ID)).toHaveLength(0);
    expect(readCommodore(BETA_COMMODORE_DELETE_ID).view).toBeNull();
    expect(readCommodore(BETA_COMMODORE_2_ID).view?.state.alias).toBe("Beta OOB Comm");

    const sidebarList = root.querySelector<HTMLElement>(".objective-records-side-bar-chips");
    expect(sidebarList?.textContent).toContain("Beta OOB Comm");
    expect(sidebarList?.textContent).not.toContain("Beta Delete Me");

    // Non-list state change ("description") must NOT trigger commodore/list; list-affecting change ("alias") MUST refresh list.
    const beforeNonListEvent = serverB.connection.requests.length;
    act(() => {
      serverB.connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
        op: "state",
        commodoreId: BETA_COMMODORE_2_ID,
        theaterIds: [BETA_THEATER_2_ID],
        state: {
          commodoreId: BETA_COMMODORE_2_ID,
          alias: "Beta OOB Comm",
          description: "Live updated description",
          asks: [],
          theaters: [{ theaterId: BETA_THEATER_2_ID, name: "Beta OOB Pier", label: "Beta OOB Pier", status: "available", path: `/tmp/srv-b/${BETA_THEATER_2_ID}` }],
          routines: [],
        },
        change: "description",
      }));
    });
    await flushUi(200);
    expect(serverB.connection.requests.slice(beforeNonListEvent).filter((r) => r.path === "/api/v1/commodore/list")).toHaveLength(0);
    expect(readCommodore(BETA_COMMODORE_2_ID).view?.state.description).toBe("Live updated description");

    const beforeAliasEvent = serverB.connection.requests.length;
    serverB.state.commodores.find((c) => c.commodoreId === BETA_COMMODORE_2_ID)!.alias = "Beta Renamed Live";
    act(() => {
      serverB.connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
        op: "state",
        commodoreId: BETA_COMMODORE_2_ID,
        theaterIds: [BETA_THEATER_2_ID],
        state: {
          commodoreId: BETA_COMMODORE_2_ID,
          alias: "Beta Renamed Live",
          description: "Live updated description",
          asks: [],
          theaters: [{ theaterId: BETA_THEATER_2_ID, name: "Beta OOB Pier", label: "Beta OOB Pier", status: "available", path: `/tmp/srv-b/${BETA_THEATER_2_ID}` }],
          routines: [],
        },
        change: "alias",
      }));
    });
    await flushUi(200);
    expect(serverB.connection.requests.slice(beforeAliasEvent).filter((r) => r.path === "/api/v1/commodore/list")).toHaveLength(1);
    expect(sidebarList?.textContent).toContain("Beta Renamed Live");
  });

  it("commodore-state coalesces multiple in-flight force reloads into one follow-up and prunes 404 unknown_commodore silently", async () => {
    const { serverB, selectServer } = await mountPair("wide", { preferred: "srv-b" });

    // Hold the first /commodore/state flight for a newly added commodore while 3 non-language SSE events arrive.
    serverB.state.commodores.push({
      commodoreId: BETA_COMMODORE_2_ID,
      alias: "Beta Coalesce Comm",
      theaterId: BETA_THEATER_2_ID,
      theaterName: "Beta Coalesce Pier",
      description: "Initial flight",
      asks: [],
      transcript: [],
    });
    let releaseFirstFlight: (() => void) | null = null;
    let stateCallsForNew = 0;
    serverB.state.onCommodoreStateRequest = (commodoreId, buildResponse) => {
      if (commodoreId !== BETA_COMMODORE_2_ID) return buildResponse();
      stateCallsForNew += 1;
      if (stateCallsForNew === 1) {
        return new Promise<Response>((resolve) => {
          releaseFirstFlight = () => resolve(buildResponse());
        });
      }
      return buildResponse();
    };

    const firstLoadPromise = loadCommodore(BETA_COMMODORE_2_ID);
    await flushUi(50);
    expect(stateCallsForNew).toBe(1);

    // Emit 3 distinct non-language state events while flight #1 is still pending.
    serverB.state.commodores.find((c) => c.commodoreId === BETA_COMMODORE_2_ID)!.description = "After 3 in-flight events";
    for (const change of ["asks", "description", "alias"] as const) {
      act(() => {
        serverB.connection.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({
          op: "state",
          commodoreId: BETA_COMMODORE_2_ID,
          theaterIds: [BETA_THEATER_2_ID],
          state: {
            commodoreId: BETA_COMMODORE_2_ID,
            alias: "Beta Coalesce Comm",
            description: "After 3 in-flight events",
            asks: [],
            theaters: [],
            routines: [],
          },
          change,
        }));
      });
    }
    await flushUi(100);
    // Must NOT fire overlapping concurrent requests while flight #1 is still in flight.
    expect(stateCallsForNew).toBe(1);

    // Release flight #1: exactly 1 coalesced follow-up fetch runs (total 2, never 3 or 4) and reflects latest state.
    act(() => { releaseFirstFlight?.(); });
    await act(async () => { await firstLoadPromise; });
    await flushUi(150);
    expect(stateCallsForNew).toBe(2);
    expect(readCommodore(BETA_COMMODORE_2_ID).view?.state.description).toBe("After 3 in-flight events");

    // Defense-in-depth: direct 404 unknown_commodore silently prunes the stale bucket entry on B without affecting A.
    serverB.state.onCommodoreStateRequest = undefined;
    serverB.state.commodores = serverB.state.commodores.filter((c) => c.commodoreId !== BETA_COMMODORE_2_ID);
    await act(async () => { await loadCommodore(BETA_COMMODORE_2_ID, true); });
    expect(readCommodore(BETA_COMMODORE_2_ID).view).toBeNull();
    await selectServer("srv-a");
    expect(readCommodore(ALPHA_COMMODORE_ID).view?.state.alias).toBe("Alpha Commodore");
  });
});
