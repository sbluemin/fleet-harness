// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { CONSOLE_ROSTER_PATH } from "@fleet-console/protocol/desktop/console-section";

import {
  getExpandedSurfaceState,
  notifyExpandedSurfacesActiveServerChanged,
  openExpandedSurface,
  resetExpandedSurfacesForTest,
} from "../core/client/src/chrome/expanded-surface/store.js";
import {
  getMobileDestination,
  getMobileListTheater,
  getMobileSheetStack,
  notifyMobileStoreActiveServerChanged,
  pushMobileSheet,
  resetMobileStoreSession,
  setMobileDestination,
  setMobileListTheater,
} from "../core/client/src/chrome/mobile/mobile-store.js";
import {
  __resetPaneStoreForTests,
  getPaneStoreSnapshot,
  notifyPaneStoreActiveServerChanged,
  openPane,
} from "../core/client/src/chrome/pane/pane-store.js";
import {
  getRailStoreSnapshot,
  notifyRailStoreActiveServerChanged,
  openRailPanel,
  resetRailStoreHydration,
} from "../core/client/src/chrome/rail/rail-store.js";
import {
  getApiCatalogStoreState,
  loadApiCatalog,
  notifyApiCatalogActiveServerChanged,
} from "../core/client/src/integration/backend-api-catalog.js";
import {
  ensureServerObjectiveArchiveInstalled,
  getObjectiveArchiveState,
  notifyObjectiveArchiveActiveServerChanged,
} from "../core/client/src/integration/objective-archive.js";
import {
  ensureServerSseConnected,
  resetConsoleChannelsForTest,
} from "../core/client/src/integration/objective-records-sse.js";
import { noteObjectiveFocused, recentObjectiveRank } from "../core/client/src/integration/palette-recent.js";
import {
  applyObjectiveUpdate,
  getState,
  notifyConsoleStoreActiveServerChanged,
  setActiveObjective,
} from "../core/client/src/integration/store.js";
import { observeConsoleVersion } from "../core/client/src/integration/console-version.js";
import { ensureTheaterMetrics, readTheaterMetrics } from "../core/client/src/integration/world-bridge.js";
import {
  bindActiveServerForTest,
  bindScreenStorageForTest,
  createFakeDeviceStorage,
  createFakeServerConnection,
} from "../core/client/src/runtime/fake-slots.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { getServerScrollMemory } from "../core/client/src/runtime/scroll-memory.js";
import {
  getServerAttentionSnapshot,
  markServerAttentionRead,
  startServerAttention,
} from "../core/client/src/runtime/server-attention.js";
import { createServerStore } from "../core/client/src/runtime/server-store.js";
import {
  CLIENT_STORE_CLASSIFICATION,
  NON_STORE_UTILITY_MODULES,
  clearRegisteredConnectionSwitchResetsForTest,
  registerConnectionSwitchReset,
  resetUnmigratedStoresForConnectionSwitch,
} from "../core/client/src/runtime/store-classification.js";

const SCREEN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walkTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, acc);
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) acc.push(full);
  }
  return acc;
}

describe("client store classification table and per-server core isolation (M1-나)", () => {
  afterEach(() => {
    clearRegisteredConnectionSwitchResetsForTest();
    resetConsoleChannelsForTest();
    resetExpandedSurfacesForTest();
    __resetPaneStoreForTests();
    resetRailStoreHydration();
    resetMobileStoreSession();
    bindActiveServerForTest(null);
    bindScreenStorageForTest(null);
    vi.useRealTimers();
  });

  it("classifies every client module-level store/state file under core/client/src and features/*/client with zero unclassified or stale entries", () => {
    const scanRoots = [
      path.join(SCREEN_ROOT, "core/client/src"),
      path.join(SCREEN_ROOT, "features"),
    ];
    const candidates = scanRoots
      .flatMap((dir) => walkTsFiles(dir))
      .map((full) => path.relative(SCREEN_ROOT, full).replace(/\\/g, "/"))
      .filter((rel) => rel.startsWith("core/client/src/") || /^features\/[^/]+\/client\//.test(rel))
      .filter((rel) => {
        const base = path.basename(rel);
        const isNameMatch = /(^|[-.])(store|state)\.ts$/i.test(base) || /-stores?\.ts$/i.test(base);
        const src = readFileSync(path.join(SCREEN_ROOT, rel), "utf8");
        const hasListenerSet = /\bcreateListenerSet\s*\(/.test(src) || /\bnew Set<\(\) => void>/.test(src);
        return isNameMatch || hasListenerSet;
      });

    const tableByPath = new Map<string, (typeof CLIENT_STORE_CLASSIFICATION)[number]>();
    for (const entry of CLIENT_STORE_CLASSIFICATION) {
      expect(tableByPath.has(entry.path), `Duplicate classification entry: ${entry.path}`).toBe(false);
      tableByPath.set(entry.path, entry);
      expect(existsSync(path.join(SCREEN_ROOT, entry.path)), `Stale classification path: ${entry.path}`).toBe(true);
      if (entry.category === "per-server") {
        expect(typeof entry.retainKey === "string" && entry.retainKey.length > 0, `Missing retainKey for ${entry.path}`).toBe(true);
      }
      if (entry.path.startsWith("core/client/src/")) {
        expect(entry.category, `Core store must not stay reset-on-switch: ${entry.path}`).not.toBe("reset-on-switch");
      }
    }

    for (const utilPath of Object.keys(NON_STORE_UTILITY_MODULES)) {
      expect(existsSync(path.join(SCREEN_ROOT, utilPath)), `Stale NON_STORE_UTILITY_MODULES path: ${utilPath}`).toBe(true);
      expect(tableByPath.has(utilPath), `Overlap between classification table and utility list: ${utilPath}`).toBe(false);
    }

    const unclassified = candidates.filter((rel) => !tableByPath.has(rel) && !(rel in NON_STORE_UTILITY_MODULES));
    expect(unclassified, `Unclassified store/state files found: ${unclassified.join(", ")}`).toEqual([]);
  });

  it("registers every createServerBucket and ServerStore.retain key in CLIENT_STORE_CLASSIFICATION with zero unregistered or stale keys", () => {
    const walkProdTsFiles = (dir: string, acc: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "tests" || entry.name === "__tests__" || entry.name === "dist") continue;
          walkProdTsFiles(full, acc);
          continue;
        }
        if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !/(?:\.(?:test|spec)\.(?:ts|tsx)|\.d\.ts)$/.test(entry.name)) {
          acc.push(full);
        }
      }
      return acc;
    };

    const scanFiles = [
      ...walkProdTsFiles(path.join(SCREEN_ROOT, "core/client/src")),
      ...walkProdTsFiles(path.join(SCREEN_ROOT, "features")),
    ]
      .map((full) => path.relative(SCREEN_ROOT, full).replace(/\\/g, "/"))
      .filter((rel) => rel.startsWith("core/client/src/") || /^features\/[^/]+\/client\//.test(rel))
      .filter((rel) => rel !== "core/client/src/runtime/server-bucket.ts")
      .sort();

    const discovered: Array<{ readonly rel: string; readonly kind: "createServerBucket" | "retain"; readonly key: string | null; readonly raw: string }> = [];
    for (const rel of scanFiles) {
      const src = readFileSync(path.join(SCREEN_ROOT, rel), "utf8");
      if (!src.includes("createServerBucket") && !src.includes(".retain")) continue;
      const sf = ts.createSourceFile(
        rel,
        src,
        ts.ScriptTarget.Latest,
        true,
        rel.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
      );
      const stringConsts = new Map<string, string>();
      const collectConsts = (node: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node)
          && ts.isIdentifier(node.name)
          && node.initializer
          && (ts.isStringLiteral(node.initializer) || ts.isNoSubstitutionTemplateLiteral(node.initializer))
        ) {
          stringConsts.set(node.name.text, node.initializer.text);
        }
        ts.forEachChild(node, collectConsts);
      };
      collectConsts(sf);

      const resolveKey = (expr: ts.Expression | undefined): { readonly key: string | null; readonly raw: string } => {
        if (!expr) return { key: null, raw: "<missing>" };
        if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
          return { key: expr.text, raw: expr.text };
        }
        if (ts.isIdentifier(expr) && stringConsts.has(expr.text)) {
          return { key: stringConsts.get(expr.text)!, raw: expr.text };
        }
        return { key: null, raw: expr.getText(sf) };
      };

      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)) {
          if (
            ts.isIdentifier(node.expression)
            && node.expression.text === "createServerBucket"
            && node.arguments[0]
            && ts.isObjectLiteralExpression(node.arguments[0])
          ) {
            const keyProp = node.arguments[0].properties.find(
              (prop): prop is ts.PropertyAssignment => ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === "key",
            );
            const resolved = resolveKey(keyProp?.initializer);
            discovered.push({ rel, kind: "createServerBucket", ...resolved });
          } else if (
            ts.isPropertyAccessExpression(node.expression)
            && node.expression.name.text === "retain"
            && node.arguments.length >= 2
          ) {
            const resolved = resolveKey(node.arguments[0]);
            discovered.push({ rel, kind: "retain", ...resolved });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
    }

    expect(discovered.length).toBeGreaterThan(20);

    const unresolved = discovered
      .filter((item) => item.key === null)
      .map((item) => `${item.rel} (${item.kind}: ${item.raw})`);
    expect(unresolved, `Unresolvable createServerBucket/retain key expressions:\n${unresolved.join("\n")}`).toEqual([]);

    const perServerByPath = new Map<string, string>();
    const perServerKeys = new Set<string>();
    for (const entry of CLIENT_STORE_CLASSIFICATION) {
      if (entry.category === "per-server" && entry.retainKey) {
        perServerByPath.set(entry.path, entry.retainKey);
        perServerKeys.add(entry.retainKey);
      }
    }

    const unregistered: string[] = [];
    const seenKeys = new Set<string>();
    for (const item of discovered) {
      if (item.key === null) continue;
      seenKeys.add(item.key);
      const registeredKey = perServerByPath.get(item.rel);
      if (registeredKey !== item.key) {
        unregistered.push(`${item.rel} uses "${item.key}" (${item.kind}), table has ${registeredKey ? `"${registeredKey}"` : "<missing>"}`);
      }
    }
    expect(unregistered, `Unregistered or mismatched createServerBucket/retain keys:\n${unregistered.join("\n")}`).toEqual([]);

    const staleKeys = [...perServerKeys].filter((key) => !seenKeys.has(key));
    expect(staleKeys, `Stale per-server retainKey(s) in CLIENT_STORE_CLASSIFICATION with no createServerBucket/retain caller: ${staleKeys.join(", ")}`).toEqual([]);
  });

  it("isolates all core (가) per-server stores across A <-> B switch and synchronously resets (다) registered stores", async () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const unbindStorage = bindScreenStorageForTest(storage);

    const connA = createFakeServerConnection({
      id: "srv-a",
      kind: "home",
      label: "Alpha",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/api-catalog") {
          return new Response(JSON.stringify({
            version: 1,
            routes: [{ method: "GET", path: "/api/v1/alpha", summary: "Alpha", category: "core", gate: "loopback", transport: "http" }],
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/objectives/records/archive") {
          return new Response(JSON.stringify({ total: 3, revision: 1, entries: [] }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/the-world/metrics")) {
          return new Response(JSON.stringify({ metrics: { "t-a": { status: "ready", fileCount: 11, dirCount: 2, totalEntries: 13, truncated: false } } }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      label: "Beta",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/settings/api-catalog") {
          return new Response(JSON.stringify({
            version: 1,
            routes: [{ method: "GET", path: "/api/v1/beta", summary: "Beta", category: "core", gate: "loopback", transport: "http" }],
          }), { status: 200 });
        }
        if (reqPath === "/api/v1/objectives/records/archive") {
          return new Response(JSON.stringify({ total: 7, revision: 2, entries: [] }), { status: 200 });
        }
        if (reqPath.startsWith("/api/v1/the-world/metrics")) {
          return new Response(JSON.stringify({ metrics: { "t-b": { status: "ready", fileCount: 42, dirCount: 5, totalEntries: 47, truncated: false } } }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });

    const storeA = createServerStore({ connection: connA, screenStorage: storage });
    const storeB = createServerStore({ connection: connB, screenStorage: storage });

    const unmigratedResetCalls: string[] = [];
    const unregisterReset = registerConnectionSwitchReset("test:feature-c", () => {
      unmigratedResetCalls.push("cleared");
    });

    const switchTo = (next: typeof storeA): void => {
      bindActiveServerForTest(next);
      resetUnmigratedStoresForConnectionSwitch();
      notifyConsoleStoreActiveServerChanged();
      notifyObjectiveArchiveActiveServerChanged();
      notifyApiCatalogActiveServerChanged();
      notifyRailStoreActiveServerChanged();
      notifyPaneStoreActiveServerChanged();
      notifyExpandedSurfacesActiveServerChanged();
      notifyMobileStoreActiveServerChanged();
    };

    // Populate Server A across every core (가) store
    bindActiveServerForTest(storeA);
    applyObjectiveUpdate({
      id: "obj-a1",
      commodoreId: "c-a",
      theaterId: "t-a",
      title: "Alpha Objective",
      ts: { createdAt: 1, updatedAt: 1 },
    } as never);
    setActiveObjective("obj-a1");
    noteObjectiveFocused("obj-a1");
    openRailPanel("git");
    openPane({ paneId: "pane-alpha", params: { file: "a.ts" } });
    openExpandedSurface({ surfaceId: "shell-alpha", params: { cwd: "/alpha" } });
    setMobileDestination({ kind: "archive" });
    setMobileListTheater({ commodoreId: "c-a", theaterId: "t-a" });
    pushMobileSheet({ kind: "console" });
    getServerScrollMemory(storeA).save("chat:obj-a1", { scrollTop: 340, following: false, bottomDistance: 120 });
    ensureServerSseConnected(storeA);
    ensureServerObjectiveArchiveInstalled(storeA);
    await loadApiCatalog();
    await ensureTheaterMetrics();
    const reloadSpy = vi.fn();
    expect(observeConsoleVersion("1.0.0", reloadSpy, storeA)).toBe(false);
    await vi.waitFor(() => expect(getObjectiveArchiveState().total).toBe(3));
    expect(readTheaterMetrics()["t-a"]?.fileCount).toBe(11);

    // Switch to Server B: transient sheet & (다) reset run; all core (가) stores show B's clean state
    switchTo(storeB);
    expect(unmigratedResetCalls).toEqual(["cleared"]);
    expect(getMobileSheetStack()).toEqual([]);
    expect(getState().objectiveRecords).toEqual([]);
    expect(getState().activeObjectiveId).toBeNull();
    expect(recentObjectiveRank("obj-a1")).toBe(Number.MAX_SAFE_INTEGER);
    expect(getRailStoreSnapshot().activePanelId).toBeNull();
    expect(getPaneStoreSnapshot().rail).toEqual([]);
    expect(getExpandedSurfaceState().instances).toEqual([]);
    expect(getMobileDestination()).toEqual({ kind: "home" });
    expect(getMobileListTheater()).toBeNull();
    expect(getServerScrollMemory(storeB).read("chat:obj-a1")).toBeNull();
    expect(getApiCatalogStoreState().state).toBeNull();
    expect(getObjectiveArchiveState().total).toBe(0);
    expect(readTheaterMetrics()).toEqual({});
    // Different compatible version on Server B does NOT trigger a bogus reload
    expect(observeConsoleVersion("1.0.1", reloadSpy, storeB)).toBe(false);
    expect(reloadSpy).not.toHaveBeenCalled();

    // Populate Server B with distinct values
    applyObjectiveUpdate({
      id: "obj-b1",
      commodoreId: "c-b",
      theaterId: "t-b",
      title: "Beta Objective",
      ts: { createdAt: 2, updatedAt: 2 },
    } as never);
    setActiveObjective("obj-b1");
    openRailPanel("objectives");
    openPane({ paneId: "pane-beta", params: { file: "b.ts" } });
    openExpandedSurface({ surfaceId: "shell-beta", params: { cwd: "/beta" } });
    setMobileDestination({ kind: "attention" });
    getServerScrollMemory(storeB).save("chat:obj-b1", { scrollTop: 90, following: true, bottomDistance: 0 });
    ensureServerSseConnected(storeB);
    ensureServerObjectiveArchiveInstalled(storeB);
    await loadApiCatalog();
    await ensureTheaterMetrics();
    await vi.waitFor(() => expect(getObjectiveArchiveState().total).toBe(7));
    expect(getApiCatalogStoreState().state?.[0]?.path).toBe("/api/v1/beta");
    expect(readTheaterMetrics()["t-b"]?.fileCount).toBe(42);

    // Switch back to Server A: EVERY core (가) store preserved A's exact state!
    switchTo(storeA);
    expect(getState().activeObjectiveId).toBe("obj-a1");
    expect(getState().objectiveRecords.map((r) => r.id)).toEqual(["obj-a1"]);
    expect(recentObjectiveRank("obj-a1")).toBe(0);
    expect(getRailStoreSnapshot().activePanelId).toBe("git");
    expect(getPaneStoreSnapshot().rail.map((p) => p.paneId)).toEqual(["pane-alpha"]);
    expect(getExpandedSurfaceState().instances.map((i) => i.surfaceId)).toEqual(["shell-alpha"]);
    expect(getMobileDestination()).toEqual({ kind: "archive" });
    expect(getMobileListTheater()).toEqual({ commodoreId: "c-a", theaterId: "t-a" });
    expect(getServerScrollMemory(storeA).read("chat:obj-a1")?.scrollTop).toBe(340);
    expect(getApiCatalogStoreState().state?.[0]?.path).toBe("/api/v1/alpha");
    expect(getObjectiveArchiveState().total).toBe(3);
    expect(readTheaterMetrics()["t-a"]?.fileCount).toBe(11);

    unregisterReset();
    storeA.dispose();
    storeB.dispose();
    unbindStorage();
    storage.dispose();
  });

  it("tracks core:attention approvals, use requests, roster runs, unread counts on open servers while sending 0 requests/SSE on closed servers", async () => {
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const connClosed = createFakeServerConnection({ id: "srv-closed", kind: "remote", status: "closed" });
    const connOpen = createFakeServerConnection({
      id: "srv-open",
      kind: "remote",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === CONSOLE_ROSTER_PATH) {
          return new Response(JSON.stringify({
            v: 1,
            more: 0,
            commodores: [
              {
                id: "comm-1",
                name: "Admiral",
                look: null,
                run: "waiting",
                commanders: [{ id: "cmd-1", title: "Build", done: 1, total: 2, run: "working" }],
              },
            ],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const connLegacy = createFakeServerConnection({
      id: "srv-legacy",
      kind: "remote",
      status: "open",
      onRequest: () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    });

    const storeClosed = createServerStore({ connection: connClosed, screenStorage: storage });
    const storeOpen = createServerStore({ connection: connOpen, screenStorage: storage });
    const storeLegacy = createServerStore({ connection: connLegacy, screenStorage: storage });

    // Closed server: startServerAttention triggers 0 HTTP requests & 0 SSE opens
    const stopClosed = startServerAttention(storeClosed, { isActive: () => false });
    expect(connClosed.requests).toHaveLength(0);
    expect(connClosed.openStreams.size).toBe(0);
    expect(getServerAttentionSnapshot(storeClosed).rosterStatus).toBe("idle");

    // Open inactive server: opens 1 SSE + 1 console-roster GET
    const stopOpen = startServerAttention(storeOpen, { isActive: () => false });
    await vi.waitFor(() => expect(getServerAttentionSnapshot(storeOpen).rosterStatus).toBe("ok"));
    expect(connOpen.openStreams.size).toBe(1);
    expect(connOpen.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH)).toHaveLength(1);
    expect(getServerAttentionSnapshot(storeOpen).awaitingInput).toBe(1);
    expect(getServerAttentionSnapshot(storeOpen).working).toBe(1);

    // SSE frames update approvals, use requests, and unread counts without extra HTTP calls
    connOpen.emitEvent("/api/v1/objectives/events", APPROVAL_CHANNEL, JSON.stringify({ requests: [{ id: "a1" }, { id: "a2" }] }));
    connOpen.emitEvent("/api/v1/objectives/events", "objective-use:state", JSON.stringify({ requests: [{ objectiveId: "o1" }] }));
    connOpen.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({ op: "transcript", commodoreId: "comm-1", entry: { from: "commodore" } }));
    expect(getServerAttentionSnapshot(storeOpen)).toMatchObject({
      pendingApprovals: 2,
      pendingUseRequests: 1,
      unread: 1,
    });
    markServerAttentionRead(storeOpen, "commodore:comm-1");
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(0);
    // Removed commodore evicts its unread key without waiting for server activation
    connOpen.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({ op: "transcript", commodoreId: "comm-gone", entry: { from: "commodore" } }));
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(1);
    connOpen.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({ op: "removed", commodoreId: "comm-gone" }));
    expect(getServerAttentionSnapshot(storeOpen).unread).toBe(0);

    // Legacy 404 server pins rosterStatus = "unsupported" and does not retry
    const stopLegacy = startServerAttention(storeLegacy, { isActive: () => false });
    await vi.waitFor(() => expect(getServerAttentionSnapshot(storeLegacy).rosterStatus).toBe("unsupported"));
    expect(connLegacy.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH)).toHaveLength(1);

    stopClosed();
    stopOpen();
    stopLegacy();
    storeClosed.dispose();
    storeOpen.dispose();
    storeLegacy.dispose();
    storage.dispose();
  });

  it("core:attention dispatches leading-edge console-roster refresh immediately on SSE run events while coalescing bursts within 500ms", async () => {
    vi.useFakeTimers();
    const storage = createScreenStorage({ backend: null });
    let currentRun: "quiet" | "working" = "quiet";
    const conn = createFakeServerConnection({
      id: "srv-throttle",
      kind: "remote",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === CONSOLE_ROSTER_PATH) {
          return new Response(JSON.stringify({
            v: 1,
            more: 0,
            sections: [],
            commodores: [{ id: "comm-1", name: "Remote Alpha", look: null, run: currentRun }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });
    const store = createServerStore({ connection: conn, screenStorage: storage });
    const rosterCount = () => conn.requests.filter((r) => r.path === CONSOLE_ROSTER_PATH).length;

    try {
      const stop = startServerAttention(store, { isActive: () => false });
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(1);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("quiet");

      // After 500ms quiet period, a commodore run SSE event triggers an immediate (0ms) leading-edge refresh.
      await vi.advanceTimersByTimeAsync(500);
      currentRun = "working";
      conn.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({ op: "run", commodoreId: "comm-1", run: { phase: "running" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(2);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("working");
      expect(getServerAttentionSnapshot(store).working).toBe(1);

      // Burst of 5 SSE events within the 500ms cooldown must NOT issue extra immediate GETs.
      currentRun = "quiet";
      for (const offsetMs of [50, 50, 50, 50, 50]) {
        await vi.advanceTimersByTimeAsync(offsetMs);
        conn.emitEvent("/api/v1/objectives/events", "objective:changed", JSON.stringify({ objectiveRecord: { id: "obj-1" } }));
      }
      expect(rosterCount()).toBe(2);

      // At 500ms from the leading trigger, strictly 1 trailing GET coalesces the burst and lands the final state.
      await vi.advanceTimersByTimeAsync(250);
      expect(rosterCount()).toBe(3);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("quiet");
      expect(getServerAttentionSnapshot(store).working).toBe(0);

      // Another quiet 500ms later, turn start fires immediately (0ms) again.
      await vi.advanceTimersByTimeAsync(500);
      currentRun = "working";
      conn.emitEvent("/api/v1/objectives/events", "commodore", JSON.stringify({ op: "run", commodoreId: "comm-1", run: { phase: "running" } }));
      await vi.advanceTimersByTimeAsync(0);
      expect(rosterCount()).toBe(4);
      expect(getServerAttentionSnapshot(store).roster?.commodores[0]?.run).toBe("working");

      stop();
    } finally {
      store.dispose();
      storage.dispose();
      vi.useRealTimers();
    }
  });
});
