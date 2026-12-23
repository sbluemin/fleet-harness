import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";

import { readConsoleLockFile } from "@fleet-console/lifecycle";
import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR, API_CONTRACT_PATH } from "@fleet-console/protocol/api/contract";
import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import {
  EVENTS_TICKET_PATH,
  EVENTS_WS_PATH,
  parseConsoleEventFrame,
} from "@fleet-console/protocol/foundation/events/contract";

import { createConsoleServer, type ConsoleServer } from "../core/host/bootstrap/server.js";
import { parseAccessLink } from "../features/remote-access/host/access-link.js";

const REMOTE_HOST = findBindableHost();

function findBindableHost(): string | null {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return null;
}

const servers: ConsoleServer[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()!.stop();
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function reservePort(host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function startFixture(options: { readonly remote?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-events-ws-"));
  tempDirs.push(dir);
  const fleetDataDir = path.join(dir, "fleet-data");
  const lockFile = path.join(dir, "console.lock");
  if (options.remote && REMOTE_HOST !== null) {
    const remotePort = await reservePort(REMOTE_HOST);
    const consoleDir = path.join(fleetDataDir, "console");
    fs.mkdirSync(consoleDir, { recursive: true });
    fs.writeFileSync(
      path.join(consoleDir, "settings.json"),
      JSON.stringify({
        version: 1,
        general: {
          remoteAccess: {
            enabled: true,
            publicEndpointEnabled: true,
            listenAddress: REMOTE_HOST,
            advertisedHost: REMOTE_HOST,
            listenPort: { mode: "custom", value: remotePort },
            advertisedPort: { mode: "custom", value: remotePort },
            acknowledgment: {
              version: 1,
              listenAddress: REMOTE_HOST,
              listenPort: remotePort,
              advertisedHost: REMOTE_HOST,
              advertisedPort: remotePort,
            },
          },
        },
        plugins: {},
      }),
    );
  }
  const server = createConsoleServer({ port: 0, dataDir: fleetDataDir, version: "test" });
  servers.push(server);
  const endpoint = await server.start({ dir, lockFile });
  const lock = readConsoleLockFile(lockFile)!;
  return { dir, fleetDataDir, server, endpoint, origin: new URL(endpoint).origin, lock };
}

function collectWsFrames(ws: WebSocket): {
  readonly frames: Array<{ readonly event: string; readonly data: Record<string, unknown> }>;
  waitFor(event: string, match?: (data: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
} {
  const frames: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = [];
  const waiters: Array<{
    readonly event: string;
    readonly match: (data: Record<string, unknown>) => boolean;
    readonly resolve: (data: Record<string, unknown>) => void;
    readonly reject: (err: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
  }> = [];
  ws.on("message", (raw) => {
    const parsed = parseConsoleEventFrame(String(raw));
    if (!parsed) return;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(parsed.data) as Record<string, unknown>;
    } catch {
      return;
    }
    frames.push({ event: parsed.event, data: payload });
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i]!;
      if (waiter.event === parsed.event && waiter.match(payload)) {
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(payload);
      }
    }
  });
  return {
    frames,
    waitFor(event, match = () => true, timeoutMs = 4_000) {
      const existing = frames.find((f) => f.event === event && match(f.data));
      if (existing) return Promise.resolve(existing.data);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for WS event "${event}"`)), timeoutMs);
        waiters.push({ event, match, resolve, reject, timer });
      });
    },
  };
}

function openSse(url: string): Promise<{
  readonly status: number;
  readonly contentType: string | null;
  waitFor(event: string, match?: (data: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
  close(): void;
}> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      const frames: Array<{ readonly event: string; readonly data: Record<string, unknown> }> = [];
      const waiters: Array<{
        readonly event: string;
        readonly match: (data: Record<string, unknown>) => boolean;
        readonly resolve: (data: Record<string, unknown>) => void;
        readonly timer: ReturnType<typeof setTimeout>;
      }> = [];
      let buf = "";
      let currentEvent = "message";
      let dataLines: string[] = [];
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        const lines = buf.split(/\r?\n/u);
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (line.length === 0) {
            if (dataLines.length > 0) {
              try {
                const payload = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
                frames.push({ event: currentEvent, data: payload });
                for (let i = waiters.length - 1; i >= 0; i -= 1) {
                  const w = waiters[i]!;
                  if (w.event === currentEvent && w.match(payload)) {
                    waiters.splice(i, 1);
                    clearTimeout(w.timer);
                    w.resolve(payload);
                  }
                }
              } catch { /* ignore */ }
            }
            currentEvent = "message";
            dataLines = [];
          } else if (line.startsWith("event:")) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice(5).trim());
          }
        }
      });
      resolve({
        status: res.statusCode ?? 0,
        contentType: res.headers["content-type"] ?? null,
        waitFor(event, match = () => true, timeoutMs = 4_000) {
          const existing = frames.find((f) => f.event === event && match(f.data));
          if (existing) return Promise.resolve(existing.data);
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => rejWait(new Error(`Timed out waiting for SSE event "${event}"`)), timeoutMs);
            waiters.push({ event, match, resolve: resWait, timer });
          });
        },
        close() {
          req.destroy();
          res.destroy();
        },
      });
    });
    req.on("error", reject);
  });
}

function remoteHttpsRequest(options: {
  readonly port: number;
  readonly method: string;
  readonly path: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}): Promise<{ readonly status: number; readonly headers: http.IncomingHttpHeaders; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: REMOTE_HOST!,
        port: options.port,
        method: options.method,
        path: options.path,
        rejectUnauthorized: false,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8"),
        }));
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

describe("unified console events WebSocket and legacy SSE adapters", () => {
  it("enforces exact origin & one-use tickets, streams live objective/settings/agent events over WS, and keeps legacy SSE adapters working", async () => {
    const fixture = await startFixture();

    // Minor 2 retains the events transport introduced in 2.1.
    const contractRes = await fetch(`${fixture.origin}${API_CONTRACT_PATH}`);
    expect(contractRes.status).toBe(200);
    expect(await contractRes.json()).toMatchObject({
      contract: { major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR },
    });
    expect(API_CONTRACT_MAJOR).toBe(2);
    expect(API_CONTRACT_MINOR).toBeGreaterThanOrEqual(2);

    // Cross-origin and missing-origin ticket requests are refused with 403.
    const noOrigin = await fetch(`${fixture.origin}${EVENTS_TICKET_PATH}`, { method: "POST", body: "{}" });
    expect(noOrigin.status).toBe(403);
    const badOrigin = await fetch(`${fixture.origin}${EVENTS_TICKET_PATH}`, {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: "{}",
    });
    expect(badOrigin.status).toBe(403);

    // Non-empty body fields are rejected (empty object `{}` only).
    const badBody = await fetch(`${fixture.origin}${EVENTS_TICKET_PATH}`, {
      method: "POST",
      headers: { Origin: fixture.origin, "Content-Type": "application/json" },
      body: JSON.stringify({ extra: "no" }),
    });
    expect(badBody.status).toBe(400);

    // Valid ticket + upgrade opens unified Events WS and emits initial snapshots.
    const ticketRes = await fetch(`${fixture.origin}${EVENTS_TICKET_PATH}`, {
      method: "POST",
      headers: { Origin: fixture.origin, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(ticketRes.status).toBe(200);
    const ticketBody = await ticketRes.json() as { ticket: string; ttlMs: number; role: string };
    expect(ticketBody.role).toBe("events");
    expect(ticketBody.ticket.length).toBeGreaterThan(10);

    const wsUrl = `${fixture.origin.replace(/^http:/, "ws:")}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticketBody.ticket)}`;
    const ws = new WebSocket(wsUrl, { headers: { Origin: fixture.origin } });
    const collector = collectWsFrames(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    await collector.waitFor("objective-use:state");
    await collector.waitFor(APPROVAL_CHANNEL);

    // Reusing the same one-use ticket fails upgrade cleanly.
    const replayWs = new WebSocket(wsUrl, { headers: { Origin: fixture.origin } });
    await expect(new Promise<void>((resolve, reject) => {
      replayWs.once("open", () => resolve());
      replayWs.once("error", (err) => reject(err));
      replayWs.once("close", () => reject(new Error("closed")));
    })).rejects.toThrow();

    // Legacy SSE compat adapters remain open and receive the same live events for already-installed apps.
    const legacyObjSse = await openSse(`${fixture.origin}/api/v1/objectives/events`);
    const legacyAgentSse = await openSse(`${fixture.origin}/api/v1/agent/events`);
    expect(legacyObjSse.status).toBe(200);
    expect(legacyObjSse.contentType).toContain("text/event-stream");
    expect(legacyAgentSse.status).toBe(200);
    expect(legacyAgentSse.contentType).toContain("text/event-stream");
    await legacyObjSse.waitFor("objective-use:state");

    try {
      // Installed clients read this boolean on load, save and subsequent settings events.
      const path = `${fixture.origin}/api/v1/settings/global`;
      expect(await (await fetch(path)).json()).toMatchObject({ experiments: { admiral: true } });
      const saved = await fetch(path, {
        method: "PUT",
        headers: { Origin: fixture.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ experiments: { admiral: false, theWorld: true } }),
      });
      const experiments = { admiral: true, theWorld: true };
      expect(saved.status).toBe(200);
      expect(await saved.json()).toMatchObject({ state: { experiments } });
      await expect(collector.waitFor("settings:experiments")).resolves.toMatchObject({ experiments });
      await expect(legacyObjSse.waitFor("settings:experiments")).resolves.toMatchObject({ experiments });

      // Settings language update reaches BOTH Events WS and legacy objectives SSE adapter.
      const langRes = await fetch(`${fixture.origin}/api/v1/settings/global`, {
        method: "PUT",
        headers: { Origin: fixture.origin, "Content-Type": "application/json" },
        body: JSON.stringify({ language: "en" }),
      });
      expect(langRes.status).toBe(200);
      await expect(collector.waitFor("settings:language", (d) => d.language === "en")).resolves.toMatchObject({ language: "en" });
      await expect(legacyObjSse.waitFor("settings:language", (d) => d.language === "en")).resolves.toMatchObject({ language: "en" });
    } finally {
      ws.close();
      legacyObjSse.close();
      legacyAgentSse.close();
    }
  });

  it.skipIf(REMOTE_HOST === null)("admits monitoring remote sessions on events ticket/WS and terminates open WS on session revoke", async () => {
    const fixture = await startFixture({ remote: true });

    // Issue a monitoring access link on loopback.
    const linkRes = await fetch(`${fixture.origin}/api/v1/access-links?access=monitoring`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${fixture.lock.token}`,
      },
    });
    expect(linkRes.status).toBe(201);
    const { link } = await linkRes.json() as { link: string };
    const parsed = parseAccessLink(link)!;
    const remotePort = Number(new URL(parsed.origin).port);

    // Join the monitoring session on the remote listener.
    const joinRes = await remoteHttpsRequest({
      port: remotePort,
      method: "POST",
      path: "/api/v1/join",
      headers: { "Content-Type": "application/json", Host: `${REMOTE_HOST}:${remotePort}` },
      body: JSON.stringify({ token: parsed.token, device: "Monitor Device" }),
    });
    expect(joinRes.status).toBe(200);
    const setCookies = joinRes.headers["set-cookie"] ?? [];
    const cookieHeader = setCookies.map((c) => c.split(";")[0]!).join("; ");
    const joinBody = JSON.parse(joinRes.body) as { access: string };
    expect(joinBody.access).toBe("monitoring");

    // Monitoring session can obtain an events ticket & upgrade, while unrelated POST stays 403 monitoring_read_only.
    const deniedWrite = await remoteHttpsRequest({
      port: remotePort,
      method: "PUT",
      path: "/api/v1/settings/global",
      headers: {
        Host: `${REMOTE_HOST}:${remotePort}`,
        Origin: parsed.origin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ language: "en" }),
    });
    expect(deniedWrite.status).toBe(403);

    const ticketRes = await remoteHttpsRequest({
      port: remotePort,
      method: "POST",
      path: EVENTS_TICKET_PATH,
      headers: {
        Host: `${REMOTE_HOST}:${remotePort}`,
        Origin: parsed.origin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(ticketRes.status).toBe(200);
    const { ticket } = JSON.parse(ticketRes.body) as { ticket: string };

    // Also issue a second unused ticket to verify revoke invalidates unused tickets.
    const unusedTicketRes = await remoteHttpsRequest({
      port: remotePort,
      method: "POST",
      path: EVENTS_TICKET_PATH,
      headers: {
        Host: `${REMOTE_HOST}:${remotePort}`,
        Origin: parsed.origin,
        Cookie: cookieHeader,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(unusedTicketRes.status).toBe(200);
    const { ticket: unusedTicket } = JSON.parse(unusedTicketRes.body) as { ticket: string };

    const ws = new WebSocket(
      `${parsed.origin.replace(/^https:/, "wss:")}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(ticket)}`,
      {
        rejectUnauthorized: false,
        headers: { Origin: parsed.origin, Cookie: cookieHeader },
      },
    );
    const collector = collectWsFrames(ws);
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    await collector.waitFor("objective-use:state");

    // Revoke the monitoring session from loopback -> open Events WS terminates cleanly (1006) & unused ticket fails.
    const statusRes = await fetch(`${fixture.origin}/api/v1/access-links`);
    const accessStatus = await statusRes.json() as { devices: Array<{ sessionHandle: string | null }> };
    const sessionHandle = accessStatus.devices[0]!.sessionHandle!;

    const closedPromise = new Promise<number>((resolve) => {
      ws.once("close", (code) => resolve(code));
    });
    const revokeRes = await fetch(`${fixture.origin}/api/v1/access-sessions/${encodeURIComponent(sessionHandle)}`, {
      method: "DELETE",
      headers: { Origin: fixture.origin },
    });
    expect(revokeRes.status).toBe(204);
    const closeCode = await closedPromise;
    expect(closeCode).toBe(1006);

    const revokedWs = new WebSocket(
      `${parsed.origin.replace(/^https:/, "wss:")}${EVENTS_WS_PATH}?ticket=${encodeURIComponent(unusedTicket)}`,
      {
        rejectUnauthorized: false,
        headers: { Origin: parsed.origin, Cookie: cookieHeader },
      },
    );
    await expect(new Promise<void>((resolve, reject) => {
      revokedWs.once("open", () => resolve());
      revokedWs.once("error", (err) => reject(err));
      revokedWs.once("close", () => reject(new Error("closed")));
    })).rejects.toThrow();
  });
});
