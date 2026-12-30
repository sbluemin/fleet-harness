// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mountScreenForTest, type ScreenTestMount } from "../core/client/src/app/mount-screen.js";
import { applySidebarCommand, FLEET_SIDEBAR_PATH, fleetSidebarPlacement, type UnifiedSidebarLayout } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { SIDEBAR_API_PATH, SIDEBAR_CHANNEL, type SidebarCommand } from "@fleet-console/protocol/features/workbench/shared/sidebar";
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
function machine(seed: Seed, more: (path: string, init?: RequestInit) => unknown = () => undefined): FakeServerConnection {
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
    onRequest: (path, init) => {
      const own = more(path, init);
      return own === null ? new Response("{}", { status: 404 }) : new Response(JSON.stringify(own ?? answers[path] ?? {}), { status: 200 });
    },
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

  it("shows the fleet's one placement and changes it there, and keeps to the lead's own sidebar on an older Core", async () => {
    const room = "99999999-9999-4999-8999-999999999999";
    const row = (commodoreId: string) => ({ consoleId: "any", commodoreId });
    const starting: UnifiedSidebarLayout = {
      v: 1, seeded: true, sections: [{ id: "deck", name: "Deck", collapsed: false }, { id: "yard", name: "Yard", collapsed: true }],
      membership: [{ ...row(REMOTE.commodoreId), sectionId: "deck" }, { ...row(`taskforce:${room}`), sectionId: "deck" }], order: [row(`taskforce:${room}`), row(REMOTE.commodoreId)], unsectionedCollapsed: false,
    };
    const drawn = () => [...root.querySelectorAll<HTMLElement>(".mobile-home-section")].map((section) => [
      section.getAttribute("aria-label"), section.querySelector(".mobile-home-section-toggle")!.getAttribute("aria-expanded") === "true",
      [...section.querySelectorAll<HTMLElement>("[data-commodore-id], [data-taskforce-id]")].map((item) => item.dataset.commodoreId ?? item.dataset.taskforceId),
    ]);
    const toggle = (label: string) => press(`.mobile-home-section[aria-label="${label}"] .mobile-home-section-toggle`);

    for (const oldCore of [false, true]) {
      // An older lead knows only its own rows, and names the room by its bare id.
      let layout: UnifiedSidebarLayout = oldCore
        ? { ...starting, membership: [{ ...row(LEAD.commodoreId), sectionId: "deck" }, starting.membership[1]!], order: [row(`taskforce:${room}`), row(LEAD.commodoreId)] } : starting;
      const own = () => {
        const { order, membership, sections, unsectionedCollapsed } = fleetSidebarPlacement(layout);
        const plain = (id: string) => id.replace("taskforce:", "");
        return { order: order.map(plain), sidebarLayout: { sections, unsectionedCollapsed, membership: Object.fromEntries(Object.entries(membership).map(([id, section]) => [plain(id), section])) } };
      };
      const commodores = [{ commodoreId: LEAD.commodoreId, alias: "Harbor Commodore", label: "Harbor", theaters: [], active: false, run: { phase: "idle", totals: { actions: 0 } } }];
      const sent: SidebarCommand[] = [];
      const lead = machine(LEAD, (path, init) => {
        if (path === "/api/v1/taskforce/list") return { taskforces: [{ id: room, name: "Room", topic: "Topic", members: [], lastSeq: 0, createdAt: 1, counts: { person: 0, commodore: 0 }, judging: [] }] };
        if (path === "/api/v1/commodore/list" && oldCore) return { commodores, ...own() };
        if (path !== FLEET_SIDEBAR_PATH && path !== SIDEBAR_API_PATH) return undefined;
        if (oldCore && path === FLEET_SIDEBAR_PATH) return null;
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as SidebarCommand & { command?: SidebarCommand };
          const command = body.command ?? body;
          sent.push(command);
          layout = applySidebarCommand(layout, command, () => "made")!;
        }
        return oldCore ? { commodores, ...own() } : fleetSidebarPlacement(layout);
      });
      await open([lead, machine(REMOTE)]);
      // The lead's Commodore is not in the new placement yet, and the older one does not know the other machine's. Neither is left out.
      const [placed, loose] = oldCore ? [LEAD.commodoreId, REMOTE.commodoreId] : [REMOTE.commodoreId, LEAD.commodoreId];
      expect(drawn()).toEqual([["Deck", true, [room, placed]], ["Yard", false, []], ["No section", true, [loose]]]);
      await toggle("Yard");
      expect(sent).toEqual([{ op: "collapse", sectionId: "yard", collapsed: false }]);
      expect(drawn()[1]).toEqual(["Yard", true, []]);

      // The row's own menu moves it, and a reload finds the same.
      await act(async () => { root.querySelector(`[data-commodore-id="${placed}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); await vi.advanceTimersByTimeAsync(400); });
      const choose = (label: string) => act(async () => { [...document.querySelectorAll<HTMLButtonElement>(".mobile-sheet-row")].find((item) => item.textContent?.includes(label))!.click(); await vi.advanceTimersByTimeAsync(600); });
      await choose("Move to section");
      await choose("Yard");
      const moved = [["Deck", true, [room]], ["Yard", true, [placed]], ["No section", true, [loose]]];
      expect(drawn()).toEqual(moved);
      act(() => mounted?.unmount());
      await open([lead, machine(REMOTE)]);
      expect(drawn()).toEqual(moved);

      if (!oldCore) {
        layout = { ...layout, sections: [...layout.sections].reverse() };
        await act(async () => { lead.emitEvent(SIDEBAR_CHANNEL, JSON.stringify({ op: "changed" })); await vi.advanceTimersByTimeAsync(300); });
        expect(drawn().map(([name]) => name)).toEqual(["Yard", "Deck", "No section"]);
      }
      act(() => mounted?.unmount());
    }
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
