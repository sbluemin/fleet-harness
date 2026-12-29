import http from "node:http";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { LOCAL_KEY_HEADER } from "@fleet-console/protocol/desktop";
import { DESKTOP_FLEET_PATH, DESKTOP_MACHINES_PATH, FLEET_LINK_CAPABILITY, FLEET_LINK_PROTOCOL, MACHINE_RELAY_CAPABILITY, MACHINE_TUNNEL_ACCESS_HEADER, MACHINE_TUNNEL_END_PATH, MACHINE_TUNNEL_SOCKET_HEADER, MACHINE_TUNNEL_VIEWER_HEADER, RELAY_SESSIONS_PATH, RELAYED_REQUEST_HEADER, type MachineSummary } from "@fleet-console/protocol/remote/machines";

import { createMachineGateway, type MachineGateway } from "../src/machine-gateway.js";

interface Seen { readonly method: string; readonly url: string; readonly headers: http.IncomingHttpHeaders; readonly body: string; }

describe("machine gateway", () => {
  const cleanup: (() => void)[] = [];
  afterEach(() => { for (const run of cleanup.splice(0)) run(); });

  async function serve(answer: (request: Seen) => readonly [number, unknown]) {
    const seen: Seen[] = [];
    const server = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += String(chunk);
      const request = { method: req.method!, url: req.url!, headers: req.headers, body };
      seen.push(request);
      if (request.url === "/api/v1/held") return;
      const [status, value] = answer(request);
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => { server.close(); server.closeAllConnections(); });
    return { seen, server, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  it("opens the Admiral's link to one fixed endpoint, and only for the home Console itself", async () => {
    const home = await serve(() => [200, {}]);
    let tunnel: http2.ClientHttp2Session | null = null;
    home.server.on("upgrade", (_req: http.IncomingMessage, socket: Duplex) => {
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: fleet-machines\r\n\r\n");
      tunnel = http2.connect("http://desktop", { createConnection: () => socket });
      tunnel.on("error", () => undefined);
    });
    const capable = (capabilities: readonly string[]) => serve(({ url }) => url === "/api/v1/contract" ? [200, { capabilities }] : [200, { name: "box" }]);
    const machine = await capable([MACHINE_RELAY_CAPABILITY, FLEET_LINK_CAPABILITY]);
    const old = await capable([MACHINE_RELAY_CAPABILITY]);
    const upgrades: http.IncomingMessage[] = [];
    machine.server.on("upgrade", (req: http.IncomingMessage, socket: Duplex) => {
      upgrades.push(req);
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: ${FLEET_LINK_PROTOCOL}\r\n\r\n`);
      socket.pipe(socket);
    });
    const connection = (key: string, origin: string) => ({ key, origin, token: `token-${key}`, ownerId: "owner", accessPath: "ssh" as const });
    const gateway = createMachineGateway({ log: () => undefined });
    cleanup.push(() => gateway.dispose());
    const sync = (proven: boolean) => gateway.sync(connection("home", home.origin), [
      { id: "m1", kind: "ssh", name: null, connection: proven ? connection("m1", machine.origin) : null },
      { id: "m2", kind: "ssh", name: null, connection: connection("m2", old.origin) },
    ]);
    await sync(true);
    const open = (path: string, headers = {}) => new Promise<{ readonly status: number; readonly stream: http2.ClientHttp2Stream }>((resolve) => {
      const stream = tunnel!.request({ ":path": path, ":method": "POST", [MACHINE_TUNNEL_SOCKET_HEADER]: "1", ...headers }, { endStream: false });
      stream.on("error", () => undefined);
      stream.once("response", (answer) => resolve({ status: Number(answer[":status"]), stream }));
    });
    // A device's request carries a viewer, whatever else it says.
    expect((await open("/m1/fleet", { [MACHINE_TUNNEL_VIEWER_HEADER]: "phone", [MACHINE_TUNNEL_ACCESS_HEADER]: "full" })).status).toBe(503);
    expect((await open("/m2/fleet")).status).toBe(404);
    expect(upgrades).toHaveLength(0);
    const { status, stream } = await open("/m1/fleet");
    expect([status, upgrades[0]!.url, upgrades[0]!.headers.authorization]).toEqual([200, DESKTOP_FLEET_PATH, "Bearer token-m1"]);
    const echoed = new Promise<string>((resolve) => stream.once("data", (data) => resolve(String(data))));
    stream.write("hello");
    expect(await echoed).toBe("hello");
    const closed = new Promise<void>((resolve) => stream.once("close", () => resolve()));
    await sync(false);
    await closed;
  });

  it("reports names and states only, and reaches a machine as the device's own session", async () => {
    let report: { readonly machines: readonly MachineSummary[] } | null = null;
    const home = await serve((request) => { if (request.url === DESKTOP_MACHINES_PATH) report = JSON.parse(request.body) as typeof report; return [200, {}]; });
    let tunnel: http2.ClientHttp2Session | null = null;
    let dialled: http.IncomingHttpHeaders | null = null;
    home.server.on("upgrade", (req: http.IncomingMessage, socket: Duplex) => {
      dialled = req.headers;
      socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: fleet-machines\r\n\r\n");
      tunnel = http2.connect("http://desktop", { createConnection: () => socket });
      tunnel.on("error", () => undefined);
    });
    let session = 0;
    let live = "";
    const machine = await serve(({ method, url, headers }) => {
      if (url === RELAY_SESSIONS_PATH) { if (method === "POST") live = `s${++session}`; return [200, { session: live }]; }
      if (url === "/api/v1/status") return [200, { name: "build-box" }];
      if (headers[RELAYED_REQUEST_HEADER] !== undefined && !headers.cookie?.endsWith(`=${live}`)) return [401, {}];
      if (url === "/api/v1/contract") return [200, { capabilities: [MACHINE_RELAY_CAPABILITY] }];
      return url === "/api/v1/local-only" ? [401, {}] : [200, {}];
    });
    const old = await serve(({ url }) => url === "/api/v1/contract" ? [200, { capabilities: [] }] : [200, { name: "old-box" }]);
    const connection = (key: string, origin: string) => ({ key, origin, token: `token-${key}`, ownerId: "owner", accessPath: "ssh" as const });
    const gateway: MachineGateway = createMachineGateway({ log: () => undefined });
    cleanup.push(() => gateway.dispose());
    await gateway.sync(connection("home", home.origin), [
      { id: "m1", kind: "ssh", name: null, connection: connection("m1", machine.origin) },
      { id: "m2", kind: "ssh", name: null, connection: connection("m2", old.origin) },
      { id: "m3", kind: "wsl", name: "Ubuntu", connection: null },
    ]);
    expect(report!.machines).toEqual([
      { id: "m1", name: "build-box", kind: "ssh", state: "on" },
      { id: "m2", name: "old-box", kind: "ssh", state: "outdated" },
      { id: "m3", name: "Ubuntu", kind: "wsl", state: "off" },
    ]);
    expect(JSON.stringify(report)).not.toMatch(/token-m|127\.0\.0\.1/u);

    expect(dialled).toMatchObject({ authorization: "Bearer token-home" });
    const send = (path: string, method = "GET") => new Promise<number>((resolve, reject) => {
      const stream = tunnel!.request({ ":path": path, ":method": method, [MACHINE_TUNNEL_VIEWER_HEADER]: "phone", [MACHINE_TUNNEL_ACCESS_HEADER]: "monitoring", authorization: "Bearer guess" }, { endStream: true });
      stream.once("response", (headers) => { stream.resume(); resolve(Number(headers[":status"])); });
      stream.once("error", reject);
    });
    const before = machine.seen.length;
    expect([await send("/m2/api/v1/x"), await send("/m3/api/v1/x"), await send("/m1/mcp/x")]).toEqual([503, 503, 503]);
    expect(machine.seen).toHaveLength(before);

    expect(await send("/m1/api/v1/x")).toBe(200);
    expect(JSON.parse(machine.seen.find(({ url }) => url === RELAY_SESSIONS_PATH)!.body)).toEqual({ access: "monitoring" });
    expect(machine.seen.at(-1)!.headers).toMatchObject({ [RELAYED_REQUEST_HEADER]: "1", [LOCAL_KEY_HEADER]: "token-m1", origin: machine.origin });
    expect(machine.seen.at(-1)!.headers.authorization).toBeUndefined();

    // A refusal keeps the session and its streams; only one the machine no longer knows is replaced.
    expect([await send("/m1/api/v1/local-only"), await send("/m1/attach", "POST"), session]).toEqual([401, 200, 1]);
    live = "restarted";
    expect([await send("/m1/api/v1/x"), await send("/m1/attach", "POST"), await send("/m1/api/v1/x"), session]).toEqual([401, 200, 200, 2]);

    // Losing the proof of a machine closes what is open on it, although its Console may still run.
    const held = tunnel!.request({ ":path": "/m1/api/v1/held", [MACHINE_TUNNEL_VIEWER_HEADER]: "tablet", [MACHINE_TUNNEL_ACCESS_HEADER]: "full" }, { endStream: true });
    const closed = new Promise<void>((resolve) => held.once("close", () => resolve()));
    held.on("error", () => undefined);
    await expect.poll(() => machine.seen.at(-1)?.url).toBe("/api/v1/held");
    const here = { id: "m1", kind: "ssh" as const, name: null };
    await gateway.sync(connection("home", home.origin), [{ ...here, connection: null }]);
    await closed;
    await gateway.sync(connection("home", home.origin), [{ ...here, connection: connection("m1", machine.origin) }]);
    expect([await send("/m1/api/v1/x"), session]).toEqual([200, 4]);

    expect(await send(MACHINE_TUNNEL_END_PATH, "POST")).toBe(200);
    await expect.poll(() => machine.seen.at(-1)).toMatchObject({ method: "DELETE", url: RELAY_SESSIONS_PATH, body: JSON.stringify({ session: "s4" }) });
  });
});
