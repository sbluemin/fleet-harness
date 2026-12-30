// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 방에 든 사령관의 이름. 머신이 꺼져 있거나 목록 읽기가 실패해도 이름이 남아야 한다. */
const world = vi.hoisted(() => ({ machines: [] as unknown[], lists: new Map<unknown, unknown[]>(), rosters: new Map<unknown, unknown>(), farNames: {} as Record<string, string>, followed: 0 }));
vi.mock("../core/client/src/runtime/fleet-lead.js", () => ({ getFleetLead: () => world.machines[0] ?? null, getFleetMachines: () => world.machines, fleetLeadOf: () => world.machines[0] }));
vi.mock("../core/client/src/runtime/server-bucket.js", () => ({ getActiveServer: () => world.machines[0] ?? null, subscribeActiveServer: () => () => undefined, subscribeServers: () => () => undefined }));
vi.mock("../core/client/src/runtime/server-attention.js", () => ({ getServerAttentionSnapshot: (server: unknown) => ({ roster: world.rosters.get(server) ?? null }), startServerAttention: () => () => undefined, subscribeServerAttention: () => () => undefined }));
vi.mock("../core/client/src/integration/fleet-machines.js", async () => {
  const { getServerAttentionSnapshot } = await import("../core/client/src/runtime/server-attention.js");
  let last: { inputs: readonly unknown[]; value: unknown } | null = null;
  return {
    NO_RUN: { phase: "idle" }, followMachine: () => () => undefined, onEveryMachine: () => { world.followed += 1; return () => undefined; }, isMachineOff: () => true,
    memoize: (compute: () => unknown) => (inputs: readonly unknown[]) => last && last.inputs.length === inputs.length && inputs.every((input, index) => input === last!.inputs[index]) ? last.value : (last = { inputs, value: compute() }).value,
    rosterRows: (server: never) => ((getServerAttentionSnapshot(server).roster as { commodores?: { id: string; name: string }[] } | null)?.commodores ?? []).map(({ id, name }) => ({ commodoreId: id, alias: name, label: name })),
  };
});
vi.mock("../features/commodore/client/commodore-list.js", () => ({ readCommodoreList: (server: unknown = world.machines[0]) => world.lists.get(server) ?? world.lists.get(null), subscribeCommodoreList: () => () => undefined, useCommodoreList: () => world.lists.get(world.machines[0]), commodoreSectionLabel: (row: { label: string }) => row.label }));
vi.mock("../features/commodore/client/board.js", () => ({ useObjectiveTheater: () => ({ objectives: [] }), finishedObjectives: () => null, finishedObjectivesLoaded: () => true, loadFinishedObjectives: () => undefined, subscribeFinishedObjectivesStore: () => () => undefined }));
vi.mock("../features/commodore/client/taskforce/state.js", () => ({ readFarNames: () => world.farNames, subscribeTaskforces: () => () => undefined }));
vi.mock("../features/commodore/client/avatars/avatar-events.js", () => ({ avatarBookOf: () => null, loadAvatarBookOf: async () => undefined }));

import { useReferenceGroups } from "../features/commodore/client/commodore-reference-groups.js";
import { canJoinRoomOn, readRoomCommodores } from "../features/commodore/client/taskforce/room-members.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const home = { id: "home" }, box = { id: "box" };
const names = () => readRoomCommodores().map((row) => row.label);
beforeEach(() => {
  world.machines = [home, box]; world.farNames = {}; world.followed = 0; world.rosters.clear(); world.lists.clear();
  world.lists.set(null, []); world.lists.set(home, [{ commodoreId: "a", label: "Gull" }]);
});

describe("room members", () => {
  it("keeps the roster's names after a machine's list failed to load", () => {
    world.rosters.set(box, { commodores: [{ id: "b", name: "Osprey" }] });
    expect(names()).toEqual(["Gull", "Osprey"]);
  });
  it("takes the name from the fleet Console for a machine this screen never met, and does not offer it as a new member", () => {
    world.farNames = { b: "Osprey" };
    expect(names()).toEqual(["Gull", "Osprey"]);
    const osprey = readRoomCommodores()[1]!;
    expect([osprey.away, canJoinRoomOn(home as never, osprey)]).toEqual([true, false]);
    world.machines = [home];
    expect(names()).toEqual(["Gull", "Osprey"]);
  });
  it("is the list itself where there is one Console", () => {
    world.machines = [home];
    expect(readRoomCommodores()).toBe(world.lists.get(home));
  });
  it("offers every member, on any machine, after @ in a room, and leaves other composers on this Console", () => {
    const row = (commodoreId: string, label: string) => ({ commodoreId, label, theaters: [], active: true, run: { phase: "idle" } });
    world.lists.set(home, [row("a", "Gull"), row("t", "Tern"), row("p", "Petrel"), row("s", "Skua")]);
    world.lists.set(box, [row("b", "Osprey"), row("h", "Heron")]);
    const offered = (owner: string, inRoom: boolean) => {
      let labels: string[] = [];
      const Probe = () => { labels = useReferenceGroups(owner, "Commodore", "", inRoom, inRoom ? ["a", "t", "p", "s", "b"] : undefined).commodores.hits.map((hit) => hit.row.label); return null; };
      const root = createRoot(document.createElement("div"));
      act(() => root.render(createElement(Probe)));
      act(() => root.unmount());
      return labels;
    };
    expect([offered("a", false), world.followed]).toEqual([["Tern", "Petrel", "Skua"], 0]);
    expect(offered("room", true)).toEqual(["Gull", "Tern", "Petrel", "Skua", "Osprey"]);
  });
});
