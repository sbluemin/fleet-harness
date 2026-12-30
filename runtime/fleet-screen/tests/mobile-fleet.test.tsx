// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { createFakeScreenSlots, createFakeServerConnection, type FakeServerConnection } from "../core/client/src/runtime/fake-slots.js";
import { resetRegisteredServerBootHooksForTest } from "../core/client/src/runtime/server-boot.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Seed {
  readonly id: string;
  readonly fleetId?: string;
  readonly name: string;
  readonly commodoreId: string;
  readonly objectiveId: string;
}

const LEAD: Seed = { id: "lead", name: "Harbor", commodoreId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", objectiveId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" };
const REMOTE: Seed = { id: "remote", fleetId: "lead", name: "Dawn", commodoreId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", objectiveId: "ffffffff-ffff-4fff-8fff-ffffffffffff" };

/** 휴대폰은 함대의 대표에 연결하고, 같은 함대의 다른 머신은 대표를 거쳐 닿는다. */
function machine(seed: Seed): FakeServerConnection {
  const theater = { theaterId: `theater-${seed.id}`, label: `${seed.name} folder`, name: seed.name, status: "available", path: `/tmp/${seed.id}` };
  const answers: Readonly<Record<string, unknown>> = {
    "/api/v1/settings/global": { consolePortMode: "dynamic", consoleStaticPort: null, seenFeatureTours: ["commissioning", "taskforce"], theme: "dark", language: "en" },
    "/api/v1/commodore/list": { commodores: [{ commodoreId: seed.commodoreId, alias: `${seed.name} Commodore`, label: seed.name, theaters: [theater], active: false, run: { phase: "idle", totals: { actions: 0 } } }], order: [seed.commodoreId] },
    "/api/v1/objectives/records": { objectiveRecords: [{ id: seed.objectiveId, commodoreId: seed.commodoreId, theaterId: theater.theaterId, type: "agent", title: `${seed.name} objective`, session: { harness: "claude-code" }, ts: { createdAt: 1, updatedAt: 1 } }] },
    "/api/v1/commodore/transcript": { entries: [], hasMore: false, clearedThrough: 0 },
    "/api/v1/objectives/records/archive": { entries: [], total: 0, revision: 1 },
    "/api/v1/objectives/state": { objectives: [], launch: { available: true } },
    "/api/v1/agent/state": { agentClis: [] },
    "/api/v1/agent/sessions": { sessions: [] },
    "/api/v1/approvals/list": { requests: [{ id: `ask-${seed.id}`, type: "commodore.description", status: "pending", createdAt: 1, payload: { targetId: seed.commodoreId } }] },
    "/api/v1/avatars": { entries: {} },
    "/api/v1/updates/progress": { state: "idle" },
    "/api/v1/updates/release-notes": { notes: [], sourceRef: "main", fetchedAt: 1, stale: false },
  };
  return createFakeServerConnection({
    id: seed.id, kind: "remote", accessPath: "remote", label: seed.name, status: "open", ...(seed.fleetId ? { fleetId: seed.fleetId } : {}),
    onRequest: (path) => new Response(JSON.stringify(answers[path] ?? {}), { status: 200 }),
  });
}

describe("phone over every machine of the fleet", () => {
  let root: HTMLDivElement;
  let mounted: ScreenTestMount | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    window.history.replaceState(null, "", "/objectives");
    root = document.body.appendChild(document.createElement("div"));
    const session = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      get length() { return session.size; }, key: (index: number) => [...session.keys()][index] ?? null, getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => { session.set(key, value); }, removeItem: (key: string) => { session.delete(key); }, clear: () => session.clear(),
    });
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }));
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
    Object.defineProperty(document, "getAnimations", { configurable: true, value: () => [] });
  });

  afterEach(() => {
    act(() => mounted?.unmount());
    mounted = null;
    root.remove();
    resetRegisteredServerBootHooksForTest();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const flush = (ms = 600) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

  async function open(connections: readonly FakeServerConnection[]) {
    const bundle = createFakeScreenSlots({ connections, home: null });
    const slots = { ...bundle.slots, shell: { ...bundle.slots.shell, layout: "compact" as const } };
    await act(async () => { mounted = mountScreenForTest(root, slots); await vi.advanceTimersByTimeAsync(0); });
    await flush();
    await flush();
    return bundle;
  }

  const text = (): string => root.textContent ?? "";
  const press = (selector: string) => act(async () => { root.querySelector<HTMLElement>(selector)!.click(); await vi.advanceTimersByTimeAsync(400); });

  it("lists both machines at home and opens the other machine's Commodore without leaving the lead", async () => {
    await open([machine(LEAD), machine(REMOTE)]);
    expect(root.querySelectorAll("[data-commodore-id]")).toHaveLength(2);
    expect(root.querySelector(`[data-commodore-id="${REMOTE.commodoreId}"] .machine-chip`)?.textContent).toBe("Dawn");
    await press(`[data-commodore-id="${REMOTE.commodoreId}"]`);
    expect(window.location.search).toContain(REMOTE.commodoreId);
    expect(mounted!.servers.leadId.get()).toBe("lead");
    expect(text()).toContain("Dawn Commodore");
  });

  it("returns to the other machine's conversation after a reload, even when that machine joins late, and covers only that place when it stops", async () => {
    window.history.replaceState(null, "", `/objectives?op=${REMOTE.objectiveId}`);
    const remote = machine(REMOTE);
    await open([machine(LEAD), remote]);
    expect(root.querySelector(".mobile-session-view")).not.toBeNull();
    act(() => mounted?.unmount());

    const again = await open([machine(LEAD)]);
    expect(new URLSearchParams(window.location.search).get("op")).toBe(REMOTE.objectiveId);
    const late = machine(REMOTE);
    const lead = again.slots.connections.all.get()[0]!;
    await act(async () => { again.connections.all.set([lead, late]); await vi.advanceTimersByTimeAsync(800); });
    await flush();
    expect(root.querySelector(".mobile-session-view")).not.toBeNull();

    await act(async () => { late.status.set("closed"); await vi.advanceTimersByTimeAsync(800); });
    expect(root.querySelector(".mobile-conversation-stop")).not.toBeNull();
    expect(root.querySelector(".mobile-primary-nav")).not.toBeNull();
    expect(root.querySelector(".screen-stop-overlay")).toBeNull();
  });
});
