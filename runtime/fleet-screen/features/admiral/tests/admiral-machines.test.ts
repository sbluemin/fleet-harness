import { afterEach, expect, it, vi } from "vitest";
import { machineConnectionId } from "@fleet-console/protocol/remote/machines";
import { bindFleetForTest } from "../../../core/client/src/runtime/fleet.js";

const screen = vi.hoisted(() => ({ state: null as unknown }));
vi.mock("../client/admiral-state.js", () => ({ readAdmiralSnapshot: () => ({ state: screen.state }) }));
const { canOpenHere, serverOfAdmiralMachine } = await import("../client/machines.js");

const machine = { id: "2bc9c0a6-abe7", kind: "wsl", name: "Ubuntu" } as const;
const home = { id: "home", kind: "home", connection: { id: "home" } };
// Desktop names a managed machine by its bare registration id; a paired device by its place behind the home Console.
const wayTo = { desktop: { id: "c-7", connection: { id: "c-7", fleetId: "home", machineId: machine.id } }, phone: { id: machineConnectionId("home", machine.id), connection: { id: machineConnectionId("home", machine.id), fleetId: "home" } } };
let unbind = () => {};
const bind = (servers: readonly unknown[]) => { unbind(); unbind = bindFleetForTest(servers as never); };
afterEach(() => unbind());

it.each(["desktop", "phone"] as const)("finds the machine the Admiral names on this device (%s)", (path) => {
  screen.state = { machines: [{ ...machine, state: "on" }], taskforces: [], delegations: [], commodores: [
    { commodoreId: "near", objectives: [] }, { commodoreId: "far", machine, objectives: [{ objectiveId: "goal" }] },
  ] };
  bind([home, wayTo[path]]);
  expect(serverOfAdmiralMachine(machine)).toBe(wayTo[path]);
  expect([canOpenHere({ commodoreId: "near" }), canOpenHere({ objectiveId: "goal" })]).toEqual([true, true]);
  // A machine that left the fleet has no conversation to open.
  bind([home]);
  expect(canOpenHere({ commodoreId: "far" })).toBe(false);
});
