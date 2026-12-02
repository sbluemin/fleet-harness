// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeScreenSlots, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { createLayoutPolicyStore } from "../core/client/src/runtime/layout-policy.js";
import { createRequestGate } from "../core/client/src/runtime/request-gate.js";
import { ScreenRuntimeProvider, type ScreenRuntimeValue } from "../core/client/src/runtime/screen-context.js";
import { createScreenStorage } from "../core/client/src/runtime/screen-storage.js";
import { clearPendingServerJump, requestServerJump } from "../core/client/src/runtime/server-navigation.js";
import { createServerStoreRegistry } from "../core/client/src/runtime/server-store.js";
import { bindTransitionalStorage } from "../core/client/src/runtime/transitional/index.js";

/*
 * 모바일 심리스 멀티서버 홈(M2) — 1대 canary 동일 렌더, 2대 이상 `ServerStoreRegistry` + `core:attention` 명부·접기·중단 액션·도착 1회 소비.
 */

const commodoreList = vi.hoisted(() => ({
  rows: [] as { commodoreId: string; theaters: { theaterId: string; status: string }[] }[],
  loaded: true,
  selected: [] as (string | null)[],
}));
vi.mock("../features/commodore/client/commodore-list.js", () => ({
  useCommodoreList: () => commodoreList.rows,
  commodoreListLoaded: () => commodoreList.loaded,
  selectMobileCommodore: (id: string | null) => { commodoreList.selected.push(id); },
}));
const consoleState = vi.hoisted(() => ({
  bootstrapped: true,
  objectiveRecordsHydrated: true,
  objectiveRecords: [] as { id: string; commodoreId: string }[],
}));
vi.mock("../core/client/src/hooks/use-store.js", () => ({ useConsoleState: () => consoleState }));
const focused = vi.hoisted(() => [] as string[]);
vi.mock("../core/client/src/integration/store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../core/client/src/integration/store.js")>();
  return { ...actual, focusObjective: (id: string) => { focused.push(id); } };
});
const destinations = vi.hoisted(() => [] as unknown[]);
vi.mock("../core/client/src/chrome/mobile/mobile-store.js", () => ({
  setMobileDestination: (next: unknown) => { destinations.push(next); },
  setMobileListTheater: () => undefined,
  setMobileReturnDestination: () => undefined,
}));

const { MobileConsoleHomeList, useMobileConsoleArrival } = await import("../core/client/src/chrome/mobile/mobile-consoles.js");

const mounted: (() => void)[] = [];
const cleanups: (() => void)[] = [];

function createRuntime(connections: readonly FakeServerConnection[], initialSelectedId?: string): ScreenRuntimeValue {
  const bundle = createFakeScreenSlots({
    connections,
    home: connections[0] ?? null,
    preferred: initialSelectedId ?? connections[0]?.id ?? null,
    layout: "compact",
    routeBase: "",
    storageInitial: { "fleet-console.locale": "en" },
  });
  const storage = createScreenStorage({ backend: bundle.slots.shell.storage });
  const unbindStorage = bindTransitionalStorage(storage);
  const servers = createServerStoreRegistry({
    connections: bundle.slots.connections,
    screenStorage: storage,
    requestGate: createRequestGate({ firstPaintQuietMs: 0 }),
  });
  const layout = createLayoutPolicyStore(bundle.slots.shell.layout);
  cleanups.push(() => {
    layout.dispose();
    servers.disposeAll();
    unbindStorage();
    storage.dispose();
  });
  return { slots: bundle.slots, storage, servers, layout };
}

function mountInRuntime(runtime: ScreenRuntimeValue, node: ReturnType<typeof createElement>): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(ScreenRuntimeProvider, { value: runtime, children: node }));
  });
  mounted.push(() => { act(() => root.unmount()); host.remove(); });
  return host;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clearPendingServerJump();
  focused.length = 0;
  destinations.length = 0;
  commodoreList.selected.length = 0;
  commodoreList.rows = [];
  commodoreList.loaded = true;
  consoleState.objectiveRecords = [];
  consoleState.objectiveRecordsHydrated = true;
});

afterEach(() => {
  clearPendingServerJump();
  for (const unmount of mounted.splice(0)) unmount();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("mobile home multi-server sections (M2)", () => {
  const local = createElement("div", { className: "local-home" }, "local list");

  it("renders the current home unchanged with a single server (0 headers, 0 roster requests)", async () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home Mac", status: "open" });
    const runtime = createRuntime([connA]);
    const host = mountInRuntime(runtime, createElement(MobileConsoleHomeList, { local, scrollRef: createRef<HTMLElement>() }));
    await flush();

    expect(host.querySelector(".local-home")).not.toBeNull();
    expect(host.querySelector(".mobile-console-group")).toBeNull();
    expect(host.querySelector(".mobile-console-head")).toBeNull();
    expect(connA.requests).toEqual([]);
  });

  it("draws one section per server in connections.all order, renders inactive roster & jumps seamlessly on commander click", async () => {
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      label: "Lab GPU",
      status: "open",
      onRequest: (reqPath) => {
        if (reqPath === "/api/v1/console-roster") {
          return new Response(JSON.stringify({
            v: 1,
            commodores: [{
              id: "c-1",
              name: "보리",
              look: null,
              run: "working",
              preview: "hello",
              commanders: [{ id: "o-1", title: "Fix", done: 1, total: 3, run: "working" }],
            }],
            more: 0,
          }), { status: 200 });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
    });
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home Mac", status: "open" });
    const runtime = createRuntime([connB, connA], "srv-a");
    const host = mountInRuntime(runtime, createElement(MobileConsoleHomeList, { local, scrollRef: createRef<HTMLElement>() }));
    await flush();

    const groups = [...host.querySelectorAll<HTMLElement>(".mobile-console-group")];
    expect(groups.map((group) => group.dataset.consoleId)).toEqual(["srv-b", "srv-a"]);
    expect(groups[1]?.querySelector(".local-home")).not.toBeNull();
    expect(groups[0]?.querySelector(".local-home")).toBeNull();
    expect(groups[0]?.querySelector("[data-roster-commodore='c-1']")?.textContent).toContain("hello");

    const chip = groups[0]!.querySelector<HTMLButtonElement>("[data-roster-commander='o-1']")!;
    expect(chip.textContent).toContain("1/3");
    act(() => { chip.click(); });
    await flush();

    // Switches active server in-place without destroying the section list
    expect(runtime.servers.activeId.get()).toBe("srv-b");
    expect(host.querySelectorAll(".mobile-console-group")).toHaveLength(2);
  });

  it("shows closed, unauthorized, and incompatible statuses with appropriate actions and 0 requests to stopped servers", async () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home", status: "open" });
    const connClosed = createFakeServerConnection({ id: "srv-closed", kind: "remote", label: "Office", status: "closed", autoOpenOnReopen: false });
    const connUnauth = createFakeServerConnection({ id: "srv-unauth", kind: "remote", label: "Remote", status: "unauthorized" });
    const connIncompat = createFakeServerConnection({ id: "srv-incompat", kind: "remote", label: "Legacy", status: "incompatible" });

    const runtime = createRuntime([connA, connClosed, connUnauth, connIncompat], "srv-a");
    const host = mountInRuntime(runtime, createElement(MobileConsoleHomeList, { local, scrollRef: createRef<HTMLElement>() }));
    await flush();

    const group = (id: string) => host.querySelector<HTMLElement>(`.mobile-console-group[data-console-id='${id}']`)!;
    expect(group("srv-a").querySelector(".mobile-console-status")?.textContent).toBe("Current");
    expect(group("srv-closed").querySelector(".mobile-console-status")?.textContent).toBe("Disconnected");
    expect(group("srv-unauth").querySelector(".mobile-console-status")?.textContent).toBe("Re-pair required");
    expect(group("srv-incompat").querySelector(".mobile-console-status")?.textContent).toBe("Update required");

    // Zero network requests fired against stopped inactive servers
    expect(connClosed.requests).toEqual([]);
    expect(connUnauth.requests).toEqual([]);
    expect(connIncompat.requests).toEqual([]);

    // Reconnect action calls reopen() on closed server
    const reconnectBtn = [...group("srv-closed").querySelectorAll<HTMLButtonElement>(".mobile-console-action")]
      .find((btn) => btn.textContent === "Reconnect");
    expect(reconnectBtn).not.toBeUndefined();
    act(() => { reconnectBtn!.click(); });
    expect(connClosed.reopenCalls).toBe(1);
  });

  it("folds an inactive server section and persists folded ids in ScreenStorage", async () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home", status: "open" });
    const connB = createFakeServerConnection({
      id: "srv-b",
      kind: "remote",
      label: "Lab",
      status: "open",
      onRequest: (reqPath) => reqPath === "/api/v1/console-roster"
        ? new Response(JSON.stringify({ v: 1, commodores: [{ id: "c-1", name: "X", look: null, run: "quiet" }], more: 0 }), { status: 200 })
        : new Response(JSON.stringify({}), { status: 200 }),
    });
    const runtime = createRuntime([connA, connB], "srv-a");
    const host = mountInRuntime(runtime, createElement(MobileConsoleHomeList, { local, scrollRef: createRef<HTMLElement>() }));
    await flush();
    expect(host.querySelector("[data-roster-commodore='c-1']")).not.toBeNull();

    act(() => {
      host.querySelector<HTMLButtonElement>(".mobile-console-group[data-console-id='srv-b'] .mobile-console-toggle")!.click();
    });
    expect(host.querySelector("[data-roster-commodore='c-1']")).toBeNull();
    expect(JSON.parse(runtime.storage.device.get("fleet-console.mobile-console-folded") ?? "[]")).toEqual(["srv-b"]);
  });
});

describe("mobile multi-server arrival (M2)", () => {
  function Probe() {
    useMobileConsoleArrival();
    return null;
  }

  it("opens the jumped commander once after hydration and ignores subsequent mounts", () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", label: "Lab", status: "open" });
    const runtime = createRuntime([connA, connB], "srv-a");
    commodoreList.rows = [{ commodoreId: "c-1", theaters: [] }];
    consoleState.objectiveRecords = [{ id: "o-1", commodoreId: "c-1" }];

    requestServerJump(runtime.servers, runtime.servers.get("srv-b")!, { commodoreId: "c-1", commanderId: "o-1" });
    mountInRuntime(runtime, createElement(Probe));
    mountInRuntime(runtime, createElement(Probe));

    expect(commodoreList.selected).toEqual(["c-1"]);
    expect(focused).toEqual(["o-1"]);
  });

  it("waits for objective hydration before consuming a commander jump", () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", label: "Lab", status: "open" });
    const runtime = createRuntime([connA, connB], "srv-a");
    commodoreList.rows = [{ commodoreId: "c-1", theaters: [] }];
    consoleState.objectiveRecordsHydrated = false;

    requestServerJump(runtime.servers, runtime.servers.get("srv-b")!, { commodoreId: "c-1", commanderId: "o-1" });
    mountInRuntime(runtime, createElement(Probe));
    expect(destinations).toEqual([]);
    expect(focused).toEqual([]);

    consoleState.objectiveRecords = [{ id: "o-1", commodoreId: "c-1" }];
    consoleState.objectiveRecordsHydrated = true;
    mountInRuntime(runtime, createElement(Probe));
    expect(focused).toEqual(["o-1"]);
  });

  it("waits for commodore list load, then opens the jumped commodore", () => {
    const connA = createFakeServerConnection({ id: "srv-a", kind: "home", label: "Home", status: "open" });
    const connB = createFakeServerConnection({ id: "srv-b", kind: "remote", label: "Lab", status: "open" });
    const runtime = createRuntime([connA, connB], "srv-a");
    commodoreList.loaded = false;
    commodoreList.rows = [{ commodoreId: "c-1", theaters: [] }];

    requestServerJump(runtime.servers, runtime.servers.get("srv-b")!, { commodoreId: "c-1" });
    mountInRuntime(runtime, createElement(Probe));
    expect(destinations).toEqual([]);

    commodoreList.loaded = true;
    mountInRuntime(runtime, createElement(Probe));
    expect(destinations).toEqual([{ kind: "plugin", entryId: "commodore", params: { commodoreId: "c-1" } }]);
    expect(focused).toEqual([]);

    // Unknown commodore stays home and consumes the pending jump without navigating
    destinations.length = 0;
    commodoreList.selected.length = 0;
    requestServerJump(runtime.servers, runtime.servers.get("srv-b")!, { commodoreId: "gone" });
    mountInRuntime(runtime, createElement(Probe));
    expect(destinations).toEqual([]);
    expect(commodoreList.selected).toEqual([]);
  });
});
