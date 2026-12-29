import { beforeEach, describe, expect, it, vi } from "vitest";

/** 방에 든 사령관의 이름. 머신이 꺼져 있거나 목록 읽기가 실패해도 이름이 남아야 한다. */
const world = vi.hoisted(() => ({ machines: [] as unknown[], lists: new Map<unknown, unknown[]>(), rosters: new Map<unknown, unknown>(), farNames: {} as Record<string, string> }));
vi.mock("../core/client/src/runtime/fleet-lead.js", () => ({ getFleetLead: () => world.machines[0] ?? null, getFleetMachines: () => world.machines, fleetLeadOf: () => world.machines[0] }));
vi.mock("../core/client/src/runtime/server-bucket.js", () => ({ getActiveServer: () => world.machines[0] ?? null, subscribeActiveServer: () => () => undefined, subscribeServers: () => () => undefined }));
vi.mock("../core/client/src/runtime/server-attention.js", () => ({ getServerAttentionSnapshot: (server: unknown) => ({ roster: world.rosters.get(server) ?? null }), startServerAttention: () => () => undefined, subscribeServerAttention: () => () => undefined }));
vi.mock("../core/client/src/integration/fleet-machines.js", async () => {
  const { getServerAttentionSnapshot } = await import("../core/client/src/runtime/server-attention.js");
  let last: { inputs: readonly unknown[]; value: unknown } | null = null;
  return {
    NO_RUN: { phase: "idle" }, followMachine: () => () => undefined, onEveryMachine: () => () => undefined, isMachineOff: () => true,
    memoize: (compute: () => unknown) => (inputs: readonly unknown[]) => last && last.inputs.length === inputs.length && inputs.every((input, index) => input === last!.inputs[index]) ? last.value : (last = { inputs, value: compute() }).value,
    rosterRows: (server: never) => ((getServerAttentionSnapshot(server).roster as { commodores?: { id: string; name: string }[] } | null)?.commodores ?? []).map(({ id, name }) => ({ commodoreId: id, alias: name, label: name })),
  };
});
vi.mock("../features/commodore/client/commodore-list.js", () => ({ readCommodoreList: (server: unknown = world.machines[0]) => world.lists.get(server) ?? world.lists.get(null), subscribeCommodoreList: () => () => undefined }));
vi.mock("../features/commodore/client/taskforce/state.js", () => ({ readFarNames: () => world.farNames, subscribeTaskforces: () => () => undefined }));
vi.mock("../features/commodore/client/avatars/avatar-events.js", () => ({ avatarBookOf: () => null, loadAvatarBookOf: async () => undefined }));

import { canJoinRoomOn, readRoomCommodores } from "../features/commodore/client/taskforce/room-members.js";

const home = { id: "home" }, box = { id: "box" };
const names = () => readRoomCommodores().map((row) => row.label);
beforeEach(() => {
  world.machines = [home, box]; world.farNames = {}; world.rosters.clear(); world.lists.clear();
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
});
