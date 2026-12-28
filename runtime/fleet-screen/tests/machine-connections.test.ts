import { expect, it, vi } from "vitest";

import { groupFleets } from "../core/client/src/runtime/fleets.js";
import { createConnection, createMachineConnections, type ConnectionTransport } from "../connection/index.js";

const slot = <T>(value: T) => ({ get: () => value, subscribe: () => () => undefined });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const contract = { contract: { major: 2, minor: 2 }, server: { id: "s", version: "1" }, capabilities: ["machine-relay-v1"] };

it("gives each machine a connection through the server, and never lets a machine's trouble become the server's", async () => {
  let answer: unknown = { reported: true, machines: [{ id: "m1", name: "build-box", kind: "ssh", state: "on" }] };
  let machineSession = true;
  let emit: ((event: string) => void) | null = null;
  const joins = vi.fn(async () => ({ kind: "joined" as const, access: "full" as const }));
  const asked: string[] = [];
  const opened: (string | undefined)[] = [];
  const transport: ConnectionTransport = {
    join: joins,
    async request(path) {
      asked.push(path);
      if (path === "/api/v1/machines") return json(200, answer);
      if (path === "/api/v1/machines/m1/attach") { machineSession = true; return json(200, { access: "full" }); }
      if (path.startsWith("/api/v1/machines/m1/") && !machineSession) return json(424, { error: "machine_session_lost" });
      return json(200, contract);
    },
    async openSocket(_kind, _fields, machine) {
      opened.push(machine);
      const socket = { readyState: 1, binaryType: "arraybuffer" as const, onmessage: null as ((event: { data: string }) => void) | null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
      if (machine === undefined) emit = (event) => socket.onmessage?.({ data: JSON.stringify({ event, data: {} }) });
      return { socket, grant: {} } as never;
    },
    mediaUrl: (path) => `/s/parent${path}`,
    closedFlag: { get: () => false, set: () => undefined },
  };
  const parent = createConnection(transport, { id: "parent", kind: "remote", label: slot("Mac"), detail: slot(null), mark: slot(null) });
  const machines = createMachineConnections(parent, transport);
  await vi.waitFor(() => expect(machines.connections.get()[0]?.status.get()).toBe("open"));
  const child = machines.connections.get()[0]!;
  expect([child.label.get(), child.fleetId, child.accessPath, child.id.length <= 64]).toEqual(["build-box", "parent", "remote", true]);
  // It joins the fleet it is reached through, not the one of the device that looks.
  const store = (connection: { readonly id: string }) => ({ id: connection.id, connection }) as never;
  const home = { id: "home", accessPath: "loopback" } as never;
  expect(groupFleets([store(home), store(parent), store(child)], home).map((fleet) => fleet.machines.map(({ id }) => id))).toEqual([["home"], ["parent", child.id]]);
  expect(child.mediaUrl("/api/v1/x")).toBe("/s/parent/api/v1/machines/m1/api/v1/x");
  await child.socket("chat", { objectiveId: "o" });
  expect(opened.at(-1)).toBe("m1");

  const joined = joins.mock.calls.length;
  machineSession = false;
  expect((await child.request("/api/v1/x")).status).toBe(200);
  expect([joins.mock.calls.length, parent.status.get(), child.status.get()]).toEqual([joined, "open", "open"]);

  // A server that restarted does not know its machines yet: they stay. One that says they are gone is believed.
  await vi.waitFor(() => expect(emit).not.toBeNull());
  const reads = () => asked.filter((path) => path === "/api/v1/machines").length;
  const tell = async (next: unknown) => { answer = next; const before = reads(); emit!("machines:changed"); await vi.waitFor(() => expect(reads()).toBeGreaterThan(before)); await new Promise((resolve) => setTimeout(resolve, 5)); };
  await tell({ reported: false, machines: [] });
  expect(machines.connections.get()).toEqual([child]);
  await tell({ reported: true, machines: [] });
  expect(machines.connections.get()).toEqual([]);
  machines.dispose();
  parent.dispose();
});

it("brings the server back when a person reconnects a machine, and asks for a new link once the pairing is gone", async () => {
  let access: "open" | "ended" | "removed" = "open";
  const transport: ConnectionTransport = {
    async join() {
      if (access === "removed") return { kind: "pairing-needed" as const };
      access = "open";
      return { kind: "joined" as const, access: "full" as const };
    },
    async request(path) {
      if (access !== "open") return json(401, { error: "unauthorized", reason: "session_ended" });
      if (path === "/api/v1/machines") return json(200, { reported: true, machines: [{ id: "m1", name: "build-box", kind: "ssh", state: "on" }] });
      if (path === "/api/v1/machines/m1/attach") return json(200, { access: "full" });
      return json(200, contract);
    },
    openSocket: async () => { throw new Error("no socket"); },
    mediaUrl: (path) => path,
    closedFlag: { get: () => false, set: () => undefined },
  };
  const parent = createConnection(transport, { id: "parent", kind: "remote", label: slot("Mac"), detail: slot(null), mark: slot(null), reconnect: { baseMs: 5, maxMs: 5 } });
  const machines = createMachineConnections(parent, transport, { reconnect: { baseMs: 5, maxMs: 5 } });
  await vi.waitFor(() => expect(machines.connections.get()[0]?.status.get()).toBe("open"));
  const child = machines.connections.get()[0]!;
  const states = () => [parent.status.get(), child.status.get()];

  access = "ended";
  await child.request("/api/v1/x").catch(() => undefined);
  await vi.waitFor(() => expect(states()).toEqual(["closed", "closed"]));
  child.reopen();
  await vi.waitFor(() => expect(states()).toEqual(["open", "open"]));

  access = "ended";
  await parent.request("/api/v1/x").catch(() => undefined);
  await vi.waitFor(() => expect(states()).toEqual(["closed", "closed"]));
  parent.reopen();
  await vi.waitFor(() => expect(states()).toEqual(["open", "open"]));

  access = "ended";
  await child.request("/api/v1/x").catch(() => undefined);
  await vi.waitFor(() => expect(states()).toEqual(["closed", "closed"]));
  access = "removed";
  child.reopen();
  await vi.waitFor(() => expect(states()).toEqual(["unauthorized", "unauthorized"]));
  access = "open";
  parent.paired();
  await vi.waitFor(() => expect(states()).toEqual(["open", "open"]));
  machines.dispose();
  parent.dispose();
});
