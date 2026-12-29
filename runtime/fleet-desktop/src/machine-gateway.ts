import http from "node:http";
import http2 from "node:http2";
import type { Duplex } from "node:stream";

import { API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import { LOCAL_KEY_HEADER } from "@fleet-console/protocol/desktop";
import {
  DESKTOP_FLEET_PATH,
  DESKTOP_MACHINES_PATH,
  FLEET_LINK_CAPABILITY,
  FLEET_LINK_PROTOCOL,
  isMachineId,
  MACHINE_RELAY_CAPABILITY,
  MACHINE_TUNNEL_ACCESS_HEADER,
  MACHINE_TUNNEL_END_PATH,
  MACHINE_TUNNEL_FLEET_PATH,
  MACHINE_TUNNEL_PROTOCOL,
  MACHINE_TUNNEL_SOCKET_HEADER,
  MACHINE_TUNNEL_STREAM_WINDOW,
  MACHINE_TUNNEL_STREAMS,
  MACHINE_TUNNEL_VIEWER_HEADER,
  RELAY_SESSIONS_PATH,
  RELAYED_REQUEST_HEADER,
  type MachineKind,
  type MachineState,
  type MachineSummary,
} from "@fleet-console/protocol/remote/machines";

import { browserJsonHeaders, managedBrowserHeaders, type ManagedBrowserConnection } from "./browser-connection.js";

/** One Console this Desktop manages on another machine. `connection` is null while it is not proven to run. */
export interface GatewayMachine {
  readonly id: string;
  readonly kind: MachineKind;
  /** Shown where it is a name (a WSL distribution). An SSH address never leaves this process, so it is null there. */
  readonly name: string | null;
  readonly connection: ManagedBrowserConnection | null;
}

export interface MachineGateway {
  /** Takes the machines as they stand and reports them to the home Console. Opens the tunnel again when it was lost, so call it on every look. */
  sync(home: ManagedBrowserConnection | null, machines: readonly GatewayMachine[]): Promise<void>;
  dispose(): void;
}

interface Known { readonly token: string; readonly origin: string; readonly state: Exclude<MachineState, "off">; readonly fleetLink: boolean; readonly name: string | null; }
interface Session { readonly token: string; readonly origin: string; readonly access: string; readonly id: Promise<string>; readonly streams: Set<http2.ServerHttp2Stream>; lost: boolean; }

const PROBE_TIMEOUT_MS = 5_000;
/** What the home Console hands on; everything else a request to a machine needs is written here. */
const TUNNEL_HEADERS = new Set(["host", "cookie", "authorization", "origin", MACHINE_TUNNEL_VIEWER_HEADER, MACHINE_TUNNEL_ACCESS_HEADER, MACHINE_TUNNEL_SOCKET_HEADER, LOCAL_KEY_HEADER, RELAYED_REQUEST_HEADER]);
/** HTTP/2 carries none of these. */
const CONNECTION_HEADERS = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

/**
 * The way from this computer's Console to the machines Desktop manages (docs/console-lifecycle-contract.md, "Machines for
 * paired devices"). The Console names a machine and the paired device's session; where the machine is and the token that
 * opens it stay in this process, which dials out to the Console and listens nowhere. On the machine every request runs in a remote-grade session of that device, never with
 * the rights of someone at the machine.
 *
 * One stream is the Console's own: the Admiral's link to a machine's Commodores. It reaches one fixed endpoint and nothing else.
 */
export function createMachineGateway(deps: { readonly log: (message: string) => void }): MachineGateway {
  const sessions = new Map<string, Session>();
  const known = new Map<string, Known>();
  const fleetLinks = new Map<http2.ServerHttp2Stream, { readonly machine: string; readonly token: string; readonly origin: string }>();
  let machines = new Map<string, GatewayMachine>();
  let tunnel: { readonly token: string; readonly origin: string; readonly session: http2.ServerHttp2Session } | null = null;
  let used = false;
  let disposed = false;
  let generation = 0;

  /** False when the home Console does not take a tunnel: it is from before this, or not ready. */
  function dial(home: ManagedBrowserConnection): Promise<boolean> {
    if (tunnel && !tunnel.session.destroyed && tunnel.token === home.token && tunnel.origin === home.origin) return Promise.resolve(true);
    tunnel?.session.destroy();
    tunnel = null;
    return new Promise((resolve) => {
      const request = http.request(`${home.origin}${DESKTOP_MACHINES_PATH}`, {
        agent: false, timeout: PROBE_TIMEOUT_MS, headers: { ...nativeHeaders(home), Connection: "Upgrade", Upgrade: MACHINE_TUNNEL_PROTOCOL },
      });
      request.once("timeout", () => request.destroy());
      request.once("error", () => resolve(false));
      request.once("response", (answer) => { answer.resume(); resolve(false); });
      request.once("upgrade", (_answer, socket, head) => {
        if (disposed) { socket.destroy(); resolve(false); return; }
        socket.setTimeout(0);
        if (head.length > 0) socket.unshift(head);
        const session = http2.performServerHandshake(socket, { settings: { initialWindowSize: MACHINE_TUNNEL_STREAM_WINDOW, maxConcurrentStreams: MACHINE_TUNNEL_STREAMS } });
        session.setLocalWindowSize(MACHINE_TUNNEL_STREAMS * MACHINE_TUNNEL_STREAM_WINDOW);
        session.on("error", () => { /* `close` follows, and the next look dials again. */ });
        session.on("stream", handleStream);
        tunnel?.session.destroy();
        tunnel = { token: home.token, origin: home.origin, session };
        resolve(true);
      });
      request.end();
    });
  }

  // ── sessions on the machines ─────────────────────────────────────────────────

  async function openSession(connection: ManagedBrowserConnection, access: string): Promise<string> {
    const answer = await fetch(`${connection.origin}${RELAY_SESSIONS_PATH}`, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      headers: nativeHeaders(connection), body: JSON.stringify({ access }),
    });
    const body = answer.ok ? await answer.json() as { readonly session?: unknown } : null;
    if (typeof body?.session !== "string" || !/^[A-Za-z0-9_-]+$/u.test(body.session)) throw new Error("machine_session_refused");
    return body.session;
  }

  function sessionFor(viewer: string, machine: string, access: string, connection: ManagedBrowserConnection, renew: boolean): Session {
    const slot = `${viewer}\n${machine}`;
    const held = sessions.get(slot);
    if (held && held.token === connection.token && held.origin === connection.origin && held.access === access && !(renew && held.lost)) return held;
    if (held) endSession(slot, held);
    const opened: Session = { token: connection.token, origin: connection.origin, access, id: openSession(connection, access), streams: new Set(), lost: false };
    sessions.set(slot, opened);
    opened.id.catch(() => { if (sessions.get(slot) === opened) sessions.delete(slot); });
    return opened;
  }

  /** A 401 is also how a route refuses what a remote session may not do. Only a session the machine really lost is replaced, so its streams stay. */
  async function settle(session: Session): Promise<void> {
    const id = await session.id;
    const answer = await fetch(`${session.origin}${API_CONTRACT_PATH}`, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: relayedHeaders(session, id) });
    await answer.body?.cancel();
    if (answer.ok) session.lost = false;
  }

  function endSession(slot: string, session: Session): void {
    if (sessions.get(slot) === session) sessions.delete(slot);
    for (const stream of session.streams) stream.close(http2.constants.NGHTTP2_CANCEL);
    const connection = machines.get(slot.slice(slot.indexOf("\n") + 1))?.connection;
    // A Console that restarted has forgotten it already, and the address may be another one's now.
    if (!connection || connection.token !== session.token || connection.origin !== session.origin) return;
    void session.id.then((id) => fetch(`${connection.origin}${RELAY_SESSIONS_PATH}`, {
      method: "DELETE", redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: nativeHeaders(connection), body: JSON.stringify({ session: id }),
    })).catch(() => undefined);
  }

  // ── relaying ─────────────────────────────────────────────────────────────────

  interface Way { readonly session: Session; readonly attach: boolean; readonly access: string; readonly options: http.RequestOptions; }

  async function route(given: http2.IncomingHttpHeaders): Promise<Way | null> {
    const [, machine, rest] = /^\/([A-Za-z0-9_-]+)(\/.*)$/u.exec(given[":path"] ?? "") ?? [];
    const viewer = given[MACHINE_TUNNEL_VIEWER_HEADER];
    const access = given[MACHINE_TUNNEL_ACCESS_HEADER];
    if (!machine || !rest || typeof viewer !== "string" || !viewer || (access !== "full" && access !== "monitoring")) return null;
    const attach = rest === "/attach";
    if (!attach && !rest.startsWith("/api/v1/")) return null;
    const connection = machines.get(machine)?.connection;
    const seen = known.get(machine);
    if (!connection || seen?.state !== "on" || seen.token !== connection.token || seen.origin !== connection.origin) return null;
    const held = attach ? sessions.get(`${viewer}\n${machine}`) : undefined;
    if (held?.lost && held.token === connection.token && held.origin === connection.origin) await settle(held);
    const session = sessionFor(viewer, machine, access, connection, attach);
    const id = await session.id;
    const target = new URL(connection.origin);
    const headers: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(given)) if (value !== undefined && !name.startsWith(":") && !TUNNEL_HEADERS.has(name)) headers[name] = value;
    Object.assign(headers, { host: target.host }, relayedHeaders(session, id));
    return { session, attach, access, options: { host: target.hostname, port: target.port, method: given[":method"], path: rest, headers, agent: false } };
  }

  function handleStream(stream: http2.ServerHttp2Stream, given: http2.IncomingHttpHeaders): void {
    stream.on("error", () => { /* `close` follows. */ });
    const answer = (status: number, body: unknown): void => {
      if (stream.destroyed || stream.closed) return;
      if (stream.headersSent) { stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR); return; }
      stream.respond({ ":status": status, "content-type": "application/json", "cache-control": "no-store" });
      stream.end(JSON.stringify(body));
    };
    const unreachable = (): void => answer(503, { error: "machine_unreachable" });
    if (given[":path"] === MACHINE_TUNNEL_END_PATH) {
      const viewer = `${String(given[MACHINE_TUNNEL_VIEWER_HEADER] ?? "")}\n`;
      for (const [slot, session] of [...sessions]) if (slot.startsWith(viewer)) endSession(slot, session);
      return answer(200, {});
    }
    const linked = given[MACHINE_TUNNEL_VIEWER_HEADER] === undefined && given[":path"]?.endsWith(MACHINE_TUNNEL_FLEET_PATH)
      ? given[":path"].slice(1, -MACHINE_TUNNEL_FLEET_PATH.length) : "";
    if (isMachineId(linked)) return openFleetLink(stream, linked, answer);
    void route(given).then((way) => {
      if (stream.destroyed || stream.closed) return;
      if (!way) return unreachable();
      if (way.attach) return answer(200, { access: way.access });
      way.session.streams.add(stream);
      stream.once("close", () => way.session.streams.delete(stream));
      if (given[MACHINE_TUNNEL_SOCKET_HEADER] !== undefined) return openMachineSocket(stream, way, unreachable);
      const upstream = http.request(way.options);
      stream.once("close", () => upstream.destroy());
      upstream.once("response", (received) => {
        if (received.statusCode === 401) way.session.lost = true;
        if (stream.destroyed || stream.closed) return;
        const headers: http2.OutgoingHttpHeaders = { ":status": received.statusCode ?? 502 };
        for (const [name, value] of Object.entries(received.headers)) if (value !== undefined && !CONNECTION_HEADERS.has(name)) headers[name] = value;
        stream.respond(headers);
        received.on("error", () => stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR));
        received.pipe(stream);
      });
      upstream.on("error", unreachable);
      stream.pipe(upstream);
    }).catch(unreachable);
  }

  function openMachineSocket(stream: http2.ServerHttp2Stream, way: Way, unreachable: () => void): void {
    joinSocket(stream, { ...way.options, method: "GET", headers: { ...way.options.headers as http.OutgoingHttpHeaders, connection: "Upgrade", upgrade: "websocket" } }, unreachable);
  }

  /** The Admiral of this computer's Console and the Commodores of one machine. It ends with the proof it was opened on. */
  function openFleetLink(stream: http2.ServerHttp2Stream, machine: string, answer: (status: number, body: unknown) => void): void {
    const unreachable = (): void => answer(503, { error: "machine_unreachable" });
    const connection = machines.get(machine)?.connection;
    const seen = known.get(machine);
    if (!connection || seen?.token !== connection.token || seen.origin !== connection.origin) return unreachable();
    if (!seen.fleetLink) return answer(404, { error: "machine_outdated" });
    fleetLinks.set(stream, { machine, token: connection.token, origin: connection.origin });
    stream.once("close", () => fleetLinks.delete(stream));
    const target = new URL(connection.origin);
    joinSocket(stream, {
      host: target.hostname, port: target.port, method: "GET", path: DESKTOP_FLEET_PATH, agent: false,
      headers: { ...nativeHeaders(connection), host: target.host, connection: "Upgrade", upgrade: FLEET_LINK_PROTOCOL },
    }, unreachable);
  }

  function joinSocket(stream: http2.ServerHttp2Stream, options: http.RequestOptions, unreachable: () => void): void {
    const upstream = http.request(options);
    stream.once("close", () => upstream.destroy());
    upstream.once("upgrade", (received, machine: Duplex, first: Buffer) => {
      machine.on("error", () => machine.destroy());
      if (stream.destroyed || stream.closed) { machine.destroy(); return; }
      stream.once("close", () => machine.destroy());
      machine.once("close", () => stream.close());
      const headers: http2.OutgoingHttpHeaders = { ":status": 200 };
      for (const [name, value] of Object.entries(received.headers)) if (value !== undefined && name.startsWith("sec-websocket-")) headers[name] = value;
      stream.respond(headers);
      if (first.length > 0) stream.write(first);
      machine.pipe(stream);
      stream.pipe(machine);
    });
    upstream.once("response", (received) => { received.resume(); unreachable(); });
    upstream.on("error", unreachable);
    upstream.end();
  }

  // ── reporting ────────────────────────────────────────────────────────────────

  /** Whether the Console can take relayed requests, and what its computer calls itself. Asked once for each running instance. */
  async function look(machine: GatewayMachine): Promise<void> {
    const { connection } = machine;
    if (!connection) return;
    const seen = known.get(machine.id);
    if (seen?.token === connection.token && seen.origin === connection.origin) return;
    const read = async (path: string): Promise<Record<string, unknown> | null> => {
      const answer = await fetch(`${connection.origin}${path}`, { redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: nativeHeaders(connection) });
      if (answer.status === 404) return {};
      return answer.ok ? await answer.json() as Record<string, unknown> : null;
    };
    try {
      const [contract, status] = await Promise.all([read(API_CONTRACT_PATH), machine.name === null ? read("/api/v1/status") : null]);
      if (contract === null) return;
      const capabilities: readonly unknown[] = Array.isArray(contract.capabilities) ? contract.capabilities : [];
      const name = typeof status?.name === "string" && status.name.trim() ? status.name.trim() : seen?.name ?? null;
      known.set(machine.id, { token: connection.token, origin: connection.origin, state: capabilities.includes(MACHINE_RELAY_CAPABILITY) ? "on" : "outdated", fleetLink: capabilities.includes(FLEET_LINK_CAPABILITY), name });
    } catch { /* No answer: it stays off for now and the next look asks again. */ }
  }

  function summary(machine: GatewayMachine): MachineSummary {
    const seen = known.get(machine.id);
    const { connection } = machine;
    const current = connection && seen?.token === connection.token && seen.origin === connection.origin;
    return { id: machine.id, name: machine.name ?? seen?.name ?? "SSH", kind: machine.kind, state: current ? seen.state : "off" };
  }

  return {
    async sync(home, next) {
      if (disposed) return;
      const mine = ++generation;
      machines = new Map(next.filter(({ id }) => isMachineId(id)).map((machine) => [machine.id, machine]));
      // A machine whose proof is gone, or another instance of it, keeps nothing that was opened on the old proof.
      for (const [slot, session] of [...sessions]) {
        const connection = machines.get(slot.slice(slot.indexOf("\n") + 1))?.connection;
        if (connection?.token !== session.token || connection.origin !== session.origin) endSession(slot, session);
      }
      for (const [stream, link] of fleetLinks) {
        const connection = machines.get(link.machine)?.connection;
        if (connection?.token !== link.token || connection.origin !== link.origin) stream.close(http2.constants.NGHTTP2_CANCEL);
      }
      // Nothing was ever added, so the home Console has nothing to hear.
      if (machines.size === 0 && !used) return;
      used = true;
      await Promise.all([...machines.values()].map(look));
      if (disposed || mine !== generation || !home) return;
      try {
        // A home Console from before this answers 404 and goes on without machines.
        if (!await dial(home) || disposed || mine !== generation) return;
        const answer = await fetch(`${home.origin}${DESKTOP_MACHINES_PATH}`, {
          method: "PUT", redirect: "manual", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS), headers: nativeHeaders(home), body: JSON.stringify({ machines: [...machines.values()].map(summary) }),
        });
        await answer.body?.cancel();
      } catch { deps.log("machine list not reported to the home Console"); }
    },
    dispose() {
      disposed = true;
      tunnel?.session.destroy();
      sessions.clear();
    },
  };
}

/** What makes a request the paired device's: its session, and the mark that keeps the machine from taking it for a local one. */
function relayedHeaders(session: { readonly token: string; readonly origin: string }, id: string): Record<string, string> {
  return {
    origin: session.origin,
    cookie: `fleet_console_session_${new URL(session.origin).port}=${id}`,
    [LOCAL_KEY_HEADER]: session.token,
    [RELAYED_REQUEST_HEADER]: "1",
  };
}

/** The managing Desktop's own calls. */
function nativeHeaders(connection: ManagedBrowserConnection): Record<string, string> {
  return { ...browserJsonHeaders(connection.origin), ...managedBrowserHeaders(connection) };
}
