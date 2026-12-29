import { beforeEach, expect, it, vi } from "vitest";
import { machineConnectionId } from "@fleet-console/protocol/remote/machines";

const screen = vi.hoisted(() => ({ active: null as unknown, servers: [] as unknown[], state: null as unknown, selected: [] as string[] }));
vi.mock("../client/admiral-state.js", () => ({ readAdmiralSnapshot: () => ({ state: screen.state }) }));
vi.mock("../../../core/client/src/runtime/fleet-lead.js", () => ({ getFleetLead: () => screen.servers[0], fleetLeadOf: () => screen.servers[0] }));
vi.mock("../../../core/client/src/runtime/server-bucket.js", async (original) => ({
  ...await original<object>(), getActiveServer: () => screen.active, getBoundActiveServerAccess: () => ({ all: () => screen.servers }),
  selectActiveServer: (server: { id: string }) => { screen.selected.push(server.id); },
}));
const { jumpToAdmiralTarget } = await import("../client/machines.js");
const { consumePendingServerJump } = await import("../../../core/client/src/runtime/server-navigation.js");

const machine = { id: "2bc9c0a6-abe7", kind: "wsl", name: "Ubuntu" };
const home = { id: "home", connection: { id: "home" } };
// Desktop names a managed machine by its bare registration id; a paired device by its place behind the home Console.
const wayTo = { desktop: { id: "c-7", connection: { id: "c-7", machineId: machine.id } }, phone: { id: machineConnectionId("home", machine.id), connection: {} } };

beforeEach(() => {
  screen.selected.length = 0;
  screen.active = home;
  screen.state = { machines: [{ ...machine, state: "on" }], taskforces: [], delegations: [], commodores: [
    { commodoreId: "near", objectives: [] }, { commodoreId: "far", machine, objectives: [{ objectiveId: "goal" }] },
  ] };
});

it.each(["desktop", "phone"] as const)("opens what the Admiral names on the machine it is on (%s)", (path) => {
  const server = wayTo[path];
  screen.servers = [home, server];
  expect(jumpToAdmiralTarget({ commodoreId: "near" })).toBe(false);
  expect(jumpToAdmiralTarget({ objectiveId: "goal" })).toBe(true);
  expect(screen.selected).toEqual([server.id]);
  expect(consumePendingServerJump(server.id)).toMatchObject({ commodoreId: "far", commanderId: "goal" });
  // The sidebar opens a machine's own Commodore through the same call. It must never be swallowed there.
  screen.active = server;
  expect(jumpToAdmiralTarget({ commodoreId: "far" })).toBe(false);
  screen.servers = [home];
  expect(jumpToAdmiralTarget({ commodoreId: "far" })).toBe(false);
});
