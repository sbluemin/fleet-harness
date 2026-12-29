/**
 * The machines of a fleet as a paired device reaches them (docs/arch-transition-contract.md, "Machines behind a server").
 *
 * paired device -> the fleet's home Console -> that computer's Desktop -> the machine's Console
 *
 * The device holds nothing but its pairing with the home Console. Desktop opens a tunnel to the home Console and takes
 * requests from it there (HTTP/2, the Console asking), so nothing new listens. Only Desktop knows where a machine is and
 * the token that opens it.
 */

export const MACHINES_PATH = "/api/v1/machines";
/** Desktop reports its machines here with PUT, and opens the tunnel with an upgrade to `MACHINE_TUNNEL_PROTOCOL`. Loopback, managing Desktop only. */
export const DESKTOP_MACHINES_PATH = "/api/v1/desktop/machines";
/** Pushed to paired devices when the list or a state changes. Carries no data; the reader asks again. */
export const MACHINES_CHANGED_EVENT = "machines:changed";
/** A Console that can admit relayed requests at a paired device's level. */
export const MACHINE_RELAY_CAPABILITY = "machine-relay-v1" as const;

/** A Console whose Commodores the Admiral of its fleet can reach. */
export const FLEET_LINK_CAPABILITY = "fleet-link-v1" as const;
/** The managing Desktop opens the Admiral's link to a machine here, with an upgrade to `FLEET_LINK_PROTOCOL` and the lock token. */
export const DESKTOP_FLEET_PATH = "/api/v1/desktop/fleet";
export const FLEET_LINK_PROTOCOL = "fleet-link";
/**
 * Inside the tunnel, after the machine's id: the home Console's own link, sent without a viewer. A paired device cannot
 * name it, because its requests always carry a viewer and a path under `/api/v1/`.
 */
export const MACHINE_TUNNEL_FLEET_PATH = "/fleet";

/** Desktop opens and ends a remote-grade session on a machine here, with the lock token. */
export const RELAY_SESSIONS_PATH = "/api/v1/relay-sessions";
/**
 * Marks a request that came from outside through a gateway. It can only take rights away: a loopback request that carries
 * it is judged as a remote one and needs a relay session.
 */
export const RELAYED_REQUEST_HEADER = "x-fleet-relayed";

export const MACHINE_TUNNEL_PROTOCOL = "fleet-machines";
/** Inside the tunnel: the paired device's session and level, and whether the stream is to become a WebSocket. */
export const MACHINE_TUNNEL_VIEWER_HEADER = "x-fleet-viewer";
export const MACHINE_TUNNEL_ACCESS_HEADER = "x-fleet-access";
export const MACHINE_TUNNEL_SOCKET_HEADER = "x-fleet-socket";
export const MACHINE_TUNNEL_END_PATH = "/end";
/**
 * One slow reader must not hold up the rest: data waiting in one stream counts against the whole tunnel, so the tunnel
 * has room for every stream's own window.
 */
export const MACHINE_TUNNEL_STREAMS = 256;
export const MACHINE_TUNNEL_STREAM_WINDOW = 256 * 1024;

/**
 * The home Console's answer when the machine refused its own session (its 401). It must not look like a 401 of the home
 * Console, which would make the device join there again.
 */
export const MACHINE_SESSION_LOST = { status: 424, error: "machine_session_lost" } as const;

/** `outdated`: it runs, but its Console cannot admit relayed requests, so nothing is sent to it. */
export type MachineState = "on" | "off" | "outdated";
export type MachineKind = "ssh" | "wsl";

/** Everything a paired device learns about a machine. Never an address, a port or a token. */
export interface MachineSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: MachineKind;
  readonly state: MachineState;
}

export interface MachinesAnswer {
  readonly machines: readonly MachineSummary[];
  /** False while no Desktop has reported since this Console started: the list is not known rather than empty. */
  readonly reported: boolean;
}

const MACHINE_ID = /^[A-Za-z0-9_-]{1,40}$/u;
const MAX_MACHINES = 64;
const MAX_NAME_LENGTH = 80;

export function isMachineId(value: unknown): value is string {
  return typeof value === "string" && MACHINE_ID.test(value);
}

/** Copies the four fields and nothing else, so an extra field in a report never travels on. Null when any entry is malformed. */
export function parseMachines(value: unknown): readonly MachineSummary[] | null {
  if (!isRecord(value) || !Array.isArray(value.machines) || value.machines.length > MAX_MACHINES) return null;
  const machines: MachineSummary[] = [];
  for (const entry of value.machines as readonly unknown[]) {
    if (!isRecord(entry) || !isMachineId(entry.id) || typeof entry.name !== "string") return null;
    if ((entry.kind !== "ssh" && entry.kind !== "wsl") || (entry.state !== "on" && entry.state !== "off" && entry.state !== "outdated")) return null;
    machines.push({ id: entry.id, name: entry.name.slice(0, MAX_NAME_LENGTH), kind: entry.kind, state: entry.state });
  }
  return new Set(machines.map(({ id }) => id)).size === machines.length ? machines : null;
}

/** The path on the home Console that stands for `path` on a machine. */
export function machinePath(id: string, path: string): string {
  return `${MACHINES_PATH}/${id}${path}`;
}
export function machineAttachPath(id: string): string {
  return `${MACHINES_PATH}/${id}/attach`;
}

/** `ServerConnection.id` of a machine behind the server `parent`. Stable, and short enough for a storage prefix whatever the parent's id is. */
export function machineConnectionId(parent: string, machine: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < parent.length; index += 1) hash = Math.imul(hash ^ parent.charCodeAt(index), 0x01000193) >>> 0;
  return `machine-${hash.toString(16).padStart(8, "0")}-${machine}`;
}
/** Whether a connection id names a machine behind `parent`: for a process that knows the servers but not their machines. */
export function isMachineConnectionOf(id: string, parent: string): boolean {
  const prefix = machineConnectionId(parent, "");
  return id.startsWith(prefix) && isMachineId(id.slice(prefix.length));
}

/**
 * Reads a raw request target under `MACHINES_PATH`. `inner` is the target on the machine, query included, or null for the
 * attach call. A target that a URL parser would rewrite (dot segments, also encoded) is not one.
 */
export function parseMachineTarget(target: string | undefined): { readonly id: string; readonly inner: string | null } | null {
  if (!target?.startsWith(`${MACHINES_PATH}/`)) return null;
  const query = target.indexOf("?");
  const raw = query === -1 ? target : target.slice(0, query);
  if (/[\\#\s]|\/\/|%(?:2f|5c|00)/iu.test(raw) || raw.split("/").some((segment) => /^(?:\.|%2e){1,2}$/iu.test(segment))) return null;
  const rest = raw.slice(MACHINES_PATH.length + 1);
  const slash = rest.indexOf("/");
  const id = slash === -1 ? rest : rest.slice(0, slash);
  if (slash === -1 || !isMachineId(id)) return null;
  const path = rest.slice(slash);
  if (path === "/attach") return { id, inner: null };
  if (!path.startsWith("/api/v1/")) return null;
  return { id, inner: `${path}${query === -1 ? "" : target.slice(query)}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
