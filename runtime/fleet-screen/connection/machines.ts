// The machines behind a paired server: each is a connection of its own whose traffic all goes through that server's
// (docs/arch-transition-contract.md, "Machines behind a server"). No runtime holds an address or a credential for one.
import {
  MACHINE_RELAY_CAPABILITY,
  MACHINE_SESSION_LOST,
  MACHINES_CHANGED_EVENT,
  MACHINES_PATH,
  machineAttachPath,
  machineConnectionId,
  machinePath,
  parseMachines,
  type MachineState,
  type MachineSummary,
} from "@fleet-console/protocol/remote/machines";

import type { ServerEventStream, SlotValue } from "../slots/index.js";
import { createConnection, createSocketOpenError, createTransportError } from "./create-connection.js";
import type { ConnectionTransport, CreateConnectionOptions, ManagedConnection } from "./transport.js";

export interface MachineConnections {
  /** In the order the server gives them. Empty until it has told, and always for a server without machines. */
  readonly connections: SlotValue<readonly ManagedConnection[]>;
  dispose(): void;
}

interface Entry { readonly connection: ManagedConnection; readonly setLabel: (label: string) => void; state: MachineState; }

const RETRY_MS = 5_000;

export function createMachineConnections(
  parent: ManagedConnection,
  transport: ConnectionTransport,
  options: Pick<CreateConnectionOptions, "requiredMinor" | "reconnect" | "timers"> = {},
): MachineConnections {
  const timers = options.timers ?? { setTimeout: (run: () => void, ms: number) => globalThis.setTimeout(run, ms), clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as number) };
  const entries = new Map<string, Entry>();
  const list = value<readonly ManagedConnection[]>([]);
  let events: ServerEventStream | null = null;
  let retry: unknown = null;
  let reading = false;
  let again = false;
  let disposed = false;

  const create = (machine: MachineSummary): Entry => {
    const label = value(machine.name);
    const own = createConnection(machineTransport(parent, transport, machine.id), {
      ...options,
      id: machineConnectionId(parent.id, machine.id),
      fleetId: parent.id,
      kind: "remote",
      accessPath: "remote",
      label,
      detail: value(null),
      mark: value(null),
    });
    // Everything here goes through the server, so a person who reconnects a machine means the server first.
    const connection: ManagedConnection = { ...own, reopen: () => { parent.reopen(); own.reopen(); } };
    return { connection, setLabel: label.set, state: machine.state };
  };

  const apply = (machines: readonly MachineSummary[]): void => {
    const listed = new Set(machines.map(({ id }) => id));
    const gone = [...entries].filter(([id]) => !listed.has(id));
    for (const [id] of gone) entries.delete(id);
    for (const machine of machines) {
      const entry = entries.get(machine.id);
      if (!entry) { entries.set(machine.id, create(machine)); continue; }
      entry.setLabel(machine.name);
      if (entry.state === machine.state) continue;
      entry.state = machine.state;
      entry.connection.wake("online");
    }
    const next = machines.map(({ id }) => entries.get(id)!.connection);
    const current = list.get();
    if (next.length !== current.length || next.some((connection, index) => connection !== current[index])) list.set(next);
    for (const [, entry] of gone) entry.connection.dispose();
  };

  const read = async (): Promise<void> => {
    if (disposed || parent.status.get() !== "open") return;
    if (reading) { again = true; return; }
    reading = true;
    if (retry !== null) { timers.clearTimeout(retry); retry = null; }
    try {
      const answer = await parent.request(MACHINES_PATH);
      const body: unknown = answer.ok ? await answer.json() : null;
      const machines = parseMachines(body);
      if (disposed) return;
      // A server that just restarted has not heard from its Desktop yet. What was listed stays: dropping it would drop its drafts.
      if (machines && (body as { readonly reported?: unknown }).reported !== false) apply(machines);
      else if (answer.status !== 404 && !again) retry = timers.setTimeout(() => { retry = null; void read(); }, RETRY_MS);
    } catch {
      // The parent's own recovery reads again when it is open.
    } finally {
      reading = false;
      if (again) { again = false; void read(); }
    }
  };

  const follow = (): void => {
    if (disposed) return;
    const status = parent.status.get();
    // The server's own end is the machines' end too: they say so at once and come back with it, instead of trying a closed door.
    if (status === "closed" || status === "unauthorized") for (const { connection } of entries.values()) connection.wake("online");
    if (status !== "open") return;
    if (!parent.contract.get()?.capabilities.includes(MACHINE_RELAY_CAPABILITY)) return;
    if (events === null) {
      events = parent.events();
      events.on(MACHINES_CHANGED_EVENT, () => { void read(); });
      // A change told while the stream was down is not repeated.
      events.state.subscribe(() => { if (events?.state.get() === "open") void read(); });
    }
    for (const { connection } of entries.values()) {
      connection.paired();
      connection.reopen();
      if (connection.status.get() === "reconnecting") connection.wake("online");
    }
    void read();
  };
  const unsubscribe = parent.status.subscribe(follow);
  follow();

  return {
    connections: list,
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      events?.close();
      if (retry !== null) timers.clearTimeout(retry);
      for (const { connection } of entries.values()) connection.dispose();
      entries.clear();
    },
  };
}

function machineTransport(parent: ManagedConnection, transport: ConnectionTransport, machine: string): ConnectionTransport {
  // Through the parent connection, so a lost session with the server is the parent's to renew.
  const send = async (path: string, init?: RequestInit): Promise<Response> => {
    try {
      return await parent.request(path, init);
    } catch (error) {
      if (init?.signal?.aborted) throw error;
      if (parent.status.get() === "closed") return new Response(JSON.stringify({ error: "unauthorized", reason: "server_closed" }), { status: 401, headers: { "Content-Type": "application/json" } });
      throw createTransportError(parent.status.get() === "unauthorized" ? "pairing-needed" : "unreachable");
    }
  };
  return {
    async request(path, init) {
      const answer = await send(machinePath(machine, path), init);
      if (answer.status !== MACHINE_SESSION_LOST.status) return answer;
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
    },
    async join() {
      const answer = await send(machineAttachPath(machine), { method: "POST" });
      if (answer.status === 401 && parent.status.get() === "closed") return { kind: "ended", reason: "server_closed" };
      // An outdated machine has no session to give; the contract request that follows says so.
      if (answer.status === 404) return { kind: "joined", access: null };
      const body = answer.ok ? await answer.json() as { readonly access?: unknown } : null;
      return body?.access === "full" || body?.access === "monitoring" ? { kind: "joined", access: body.access } : { kind: "unreachable", retryAfterMs: null };
    },
    async openSocket(kind, fields) {
      try {
        return await transport.openSocket(kind, fields, machine);
      } catch (error) {
        if ((error as { readonly code?: unknown }).code === MACHINE_SESSION_LOST.error) throw createSocketOpenError("unreachable", "unauthorized");
        throw error;
      }
    },
    mediaUrl: (path) => transport.mediaUrl(machinePath(machine, path)),
    // Only the server's owner ends an attachment, and that closes the parent.
    closedFlag: { get: () => false, set: () => undefined },
  };
}

function value<T>(initial: T): SlotValue<T> & { readonly set: (next: T) => void } {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set(next) {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of [...listeners]) listener();
    },
  };
}
