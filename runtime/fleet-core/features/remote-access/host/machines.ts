import type http from "node:http";
import http2 from "node:http2";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

import {
  MACHINE_SESSION_LOST,
  MACHINE_TUNNEL_ACCESS_HEADER,
  MACHINE_TUNNEL_END_PATH,
  MACHINE_TUNNEL_FLEET_PATH,
  MACHINE_TUNNEL_PROTOCOL,
  MACHINE_TUNNEL_SOCKET_HEADER,
  MACHINE_TUNNEL_STREAM_WINDOW,
  MACHINE_TUNNEL_STREAMS,
  MACHINE_TUNNEL_VIEWER_HEADER,
  MACHINES_PATH,
  parseMachines,
  parseMachineTarget,
  type MachinesAnswer,
  type MachineSummary,
} from "@fleet-console/protocol/remote/machines";
import { ACTOR_HEADER } from "@fleet-console/protocol/features/console-use/shared/contract";
import { PRESENCE_NEGOTIATION_HEADER } from "@fleet-console/protocol/foundation/presence/contract";

import type { AccessClass } from "./auth.js";

/** The live remote session a request was admitted with. */
export interface MachineViewer { readonly handle: string; readonly access: AccessClass; }

export interface MachineRelayDeps {
  /** Null for a loopback request, a request that was itself relayed, and an ended session: none of them reaches a machine. */
  readonly viewerOf: (req: http.IncomingMessage) => MachineViewer | null;
  readonly isManagingDesktop: (req: http.IncomingMessage) => boolean;
  readonly isOriginAdmitted: (req: http.IncomingMessage) => boolean;
  readonly onChanged: () => void;
  readonly readJsonBody: <T>(req: http.IncomingMessage) => Promise<T | null>;
  readonly writeJson: (res: http.ServerResponse, status: number, body: unknown) => void;
}

/** The Console's own way to its machines, for the Admiral. It never carries anyone else's request. */
export interface MachineLinks {
  /** Null while no Desktop has told: the list is not known rather than empty. */
  readonly list: () => readonly MachineSummary[] | null;
  readonly open: (id: string) => Promise<{ readonly link: Duplex } | { readonly refused: "off" | "outdated" }>;
  readonly subscribe: (listener: () => void) => () => void;
}

const REQUEST_HEADERS = [
  "content-type", "content-length", "accept", "accept-language", "last-event-id", "if-none-match", "if-modified-since", "range",
  "cache-control", "user-agent", "sec-fetch-site", "x-fleet-client-send", ACTOR_HEADER.toLowerCase(), PRESENCE_NEGOTIATION_HEADER.toLowerCase(),
] as const;
const SOCKET_HEADERS = ["sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol"] as const;
/** Hop-by-hop headers (HTTP/2 refuses them) and what would speak for the machine's own origin. */
const DROPPED_RESPONSE_HEADERS = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer", "set-cookie", "location"]);

/**
 * The machines of this fleet, as the managing Desktop reports them, and the way to them for paired devices. The list lives
 * in memory only. The way is the tunnel Desktop opened: while there is none, every machine is off.
 */
export function createMachineRelay(deps: MachineRelayDeps) {
  let reported: readonly MachineSummary[] | null = null;
  let tunnel: http2.ClientHttp2Session | null = null;
  let told = JSON.stringify(answer());
  const listeners = new Set<() => void>();

  function answer(): MachinesAnswer {
    return { machines: (reported ?? []).map((machine) => tunnel ? machine : { ...machine, state: "off" }), reported: reported !== null };
  }
  function tell(): void {
    const next = JSON.stringify(answer());
    if (next === told) return;
    told = next;
    deps.onChanged();
    for (const listener of listeners) listener();
  }

  async function handleReport(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!deps.isManagingDesktop(req)) return deps.writeJson(res, 404, { error: "not_found" });
    if (req.method !== "PUT") return deps.writeJson(res, 405, { error: "method_not_allowed" });
    const machines = parseMachines(await deps.readJsonBody<unknown>(req));
    if (!machines) return deps.writeJson(res, 400, { error: "invalid_request" });
    reported = machines;
    tell();
    deps.writeJson(res, 200, { ok: true });
  }

  function handleTunnel(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    if (!deps.isManagingDesktop(req) || req.headers.upgrade !== MACHINE_TUNNEL_PROTOCOL) return false;
    if ("setTimeout" in socket) (socket as Socket).setTimeout(0);
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${MACHINE_TUNNEL_PROTOCOL}\r\n\r\n`);
    if (head.length > 0) socket.unshift(head);
    const opened = http2.connect("http://desktop", { createConnection: () => socket, settings: { initialWindowSize: MACHINE_TUNNEL_STREAM_WINDOW, enablePush: false } });
    opened.once("connect", () => opened.setLocalWindowSize(MACHINE_TUNNEL_STREAMS * MACHINE_TUNNEL_STREAM_WINDOW));
    opened.on("error", () => { /* `close` follows. */ });
    opened.once("close", () => {
      if (tunnel !== opened) return;
      tunnel = null;
      tell();
    });
    const before = tunnel;
    tunnel = opened;
    before?.destroy();
    tell();
    return true;
  }

  /** What stands between this request and the machine, or the headers that open the way there. */
  function route(req: http.IncomingMessage): { readonly refused: readonly [number, string] } | { readonly via: http2.ClientHttp2Session; readonly headers: http2.OutgoingHttpHeaders } {
    const viewer = deps.viewerOf(req);
    const target = parseMachineTarget(req.url);
    if (viewer === null || target === null) return { refused: [404, "not_found"] };
    if (!deps.isOriginAdmitted(req)) return { refused: [403, "forbidden"] };
    const machine = reported?.find(({ id }) => id === target.id);
    if (!machine) return { refused: [404, "machine_unknown"] };
    // The answer an old server gives to the contract request, which the screen already reads as "update the server".
    if (machine.state === "outdated") return { refused: [404, "machine_outdated"] };
    if (machine.state === "off" || tunnel === null) return { refused: [503, "machine_unreachable"] };
    const headers: http2.OutgoingHttpHeaders = {
      ":method": req.method,
      ":path": `/${target.id}${target.inner ?? "/attach"}`,
      [MACHINE_TUNNEL_VIEWER_HEADER]: viewer.handle,
      [MACHINE_TUNNEL_ACCESS_HEADER]: viewer.access,
    };
    for (const name of REQUEST_HEADERS) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    return { via: tunnel, headers };
  }

  function handleRequest(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): void {
    if (pathname === MACHINES_PATH) {
      if (deps.viewerOf(req) === null) return deps.writeJson(res, 404, { error: "not_found" });
      if (req.method !== "GET" && req.method !== "HEAD") return deps.writeJson(res, 405, { error: "method_not_allowed" });
      return deps.writeJson(res, 200, answer());
    }
    const way = route(req);
    if ("refused" in way) return deps.writeJson(res, way.refused[0], { error: way.refused[1] });
    const bodiless = req.method === "GET" || req.method === "HEAD";
    const stream = way.via.request(way.headers, { endStream: bodiless });
    // Ending the session destroys `res`, and with it the request on the machine.
    res.once("close", () => stream.close(http2.constants.NGHTTP2_CANCEL));
    stream.once("response", (received) => {
      if (received[":status"] === 401) {
        stream.resume();
        return deps.writeJson(res, MACHINE_SESSION_LOST.status, { error: MACHINE_SESSION_LOST.error });
      }
      const headers: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(received)) if (value !== undefined && !name.startsWith(":") && !DROPPED_RESPONSE_HEADERS.has(name)) headers[name] = value;
      res.writeHead(received[":status"] ?? 502, headers);
      res.flushHeaders?.();
      stream.pipe(res);
    });
    stream.on("error", () => { /* `close` follows. */ });
    stream.once("close", () => {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) { if (stream.rstCode !== http2.constants.NGHTTP2_NO_ERROR) res.destroy(); }
      else deps.writeJson(res, 503, { error: "machine_unreachable" });
    });
    if (bodiless) return;
    req.on("error", () => stream.close(http2.constants.NGHTTP2_CANCEL));
    req.pipe(stream);
  }

  function handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const way = route(req);
    if ("refused" in way) return false;
    const headers: http2.OutgoingHttpHeaders = { ...way.headers, ":method": "POST", [MACHINE_TUNNEL_SOCKET_HEADER]: "1" };
    for (const name of SOCKET_HEADERS) if (req.headers[name] !== undefined) headers[name] = req.headers[name];
    const stream = way.via.request(headers, { endStream: false });
    socket.on("error", () => socket.destroy());
    socket.once("close", () => stream.close(http2.constants.NGHTTP2_CANCEL));
    stream.on("error", () => { /* `close` follows. */ });
    stream.once("close", () => socket.destroy());
    stream.once("response", (received) => {
      if (received[":status"] !== 200 || socket.destroyed) { socket.destroy(); return; }
      const lines = ["HTTP/1.1 101 Switching Protocols", "Connection: Upgrade", "Upgrade: websocket"];
      for (const name of ["sec-websocket-accept", "sec-websocket-extensions", "sec-websocket-protocol"]) {
        const value = received[name];
        if (typeof value === "string") lines.push(`${name}: ${value}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) stream.write(head);
      stream.pipe(socket);
      socket.pipe(stream);
    });
    return true;
  }

  /** The device's session is over, so its sessions on the machines end as well. Its open requests are already closed. */
  function endViewer(handle: string): void {
    if (tunnel === null || tunnel.destroyed) return;
    const stream = tunnel.request({ ":method": "POST", ":path": MACHINE_TUNNEL_END_PATH, [MACHINE_TUNNEL_VIEWER_HEADER]: handle }, { endStream: true });
    stream.on("error", () => { /* Desktop is gone; the machine's own idle limit ends the session. */ });
    stream.resume();
  }

  const links: MachineLinks = {
    list: () => reported && answer().machines,
    open(id) {
      const machine = reported?.find((entry) => entry.id === id);
      if (machine?.state === "outdated") return Promise.resolve({ refused: "outdated" });
      if (machine?.state !== "on" || tunnel === null || tunnel.destroyed) return Promise.resolve({ refused: "off" });
      const stream = tunnel.request({ ":method": "POST", ":path": `/${id}${MACHINE_TUNNEL_FLEET_PATH}`, [MACHINE_TUNNEL_SOCKET_HEADER]: "1" }, { endStream: false });
      return new Promise((resolve) => {
        stream.on("error", () => { /* `close` follows. */ });
        stream.once("close", () => resolve({ refused: "off" }));
        stream.once("response", (received) => {
          if (received[":status"] === 200) return resolve({ link: stream });
          resolve({ refused: received[":status"] === 404 ? "outdated" : "off" });
          stream.close(http2.constants.NGHTTP2_CANCEL);
        });
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };

  return { handleReport, handleTunnel, handleRequest, handleUpgrade, endViewer, links };
}
