import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";
import tls from "node:tls";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DESKTOP_SCREEN_PERMISSION_REPORT_AGENT } from "@fleet-console/protocol/desktop";
import { EVENTS_TICKET_PATH, EVENTS_WS_PATH } from "@fleet-console/protocol/foundation/events/contract";
import { PRESENCE_NEGOTIATION_HEADER_LOWER } from "@fleet-console/protocol/foundation/presence/contract";
import {
  REMOTE_STREAM_PUBLISHER_WS_PATH,
  REMOTE_STREAM_VIEWER_TICKET_PATH,
  REMOTE_STREAM_VIEWER_WS_PATH,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

import { createConnectionRegistry } from "../src/connection-registry.js";
import {
  createConnectionSocketRelay,
  openManagedPublisherWebSocket,
  openPinnedWebSocket,
  openRemoteViewerStreamWebSocket,
  type SocketClosedPush,
  type SocketMessagePush,
} from "../src/connection-socket-relay.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const FP_A = "4E65DB042A0B820A0833F016ADAD49B03D7DB5BC43100696AD023A77B647E325";
const CERT_A = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBezCCASKgAwIBAgIBATAKBggqhkjOPQQDAjAdMRswGQYDVQQDDBJmbGVldC1j",
  "b25zb2xlLXRlc3QwHhcNMjYwODA3MTEzMTE4WhcNMzYwODA0MTEzMTE4WjAdMRsw",
  "GQYDVQQDDBJmbGVldC1jb25zb2xlLXRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMB",
  "BwNCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x2NhChPgNEidaSXCtbbiR5WcOhv9m",
  "tpQCzNOq7NTfL+7X9aKUYd3CG8Afo1MwUTAdBgNVHQ4EFgQUPIXykl6ADdwOykfp",
  "5di45jwyE3gwHwYDVR0jBBgwFoAUPIXykl6ADdwOykfp5di45jwyE3gwDwYDVR0T",
  "AQH/BAUwAwEB/zAKBggqhkjOPQQDAgNHADBEAiAcerFTzrB6EGtD6SQUbsvvAyTq",
  "YVJb5bEcgcrn6qUm5QIgB2vujyeKrfiyuxsANZse3zlHOstj3TFdaoxovsexxXM=",
  "-----END CERTIFICATE-----",
  "",
].join("\n");
const KEY_A = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgfN7fRhySfa0C/HaT",
  "fqgMoLJI4HcIrdRtEqR3r/SlwLWhRANCAATIGn5NFTF1E2zSev1fJbQh1d7vQX7x",
  "2NhChPgNEidaSXCtbbiR5WcOhv9mtpQCzNOq7NTfL+7X9aKUYd3CG8Af",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const FP_B = "18F783180F757FA2C0EBACD7F03147759BD9CE87C5E731E3E4586A2AB5D07A9D";
const CERT_B = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBcjCCARigAwIBAgIUcELYuuVSf7bV4DrCuVyDmcXxAl4wCgYIKoZIzj0EAwIw",
  "HzEdMBsGA1UEAwwUZmxlZXQtY29uc29sZS10ZXN0LTIwHhcNMjYxMjAyMTYzMTU4",
  "WhcNMzYxMTI5MTYzMTU4WjAfMR0wGwYDVQQDDBRmbGVldC1jb25zb2xlLXRlc3Qt",
  "MjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABHjddMC3ixkwqn57Mb4hdeBzLof8",
  "HVI7pxClrFdYmD7pBINqzInnPoVl+V9188Pk+e8cVCkc048hcnbjqWvssxCjMjAw",
  "MB0GA1UdDgQWBBSAXKk0B184JorYgrF0JWxT7DWn9DAPBgNVHRMBAf8EBTADAQH/",
  "MAoGCCqGSM49BAMCA0gAMEUCIC6Ba7FhQPN9mEzKz669SB2xkeLJSlKg1W5wyM3H",
  "nawUAiEA5MxoJfaf77nvFPyNjjyhA3pkI1IJRDkH8pdL1XCbKmk=",
  "-----END CERTIFICATE-----",
  "",
].join("\n");
const KEY_B = [
  "-----BEGIN PRIVATE KEY-----",
  "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgNK6l/qVmN0tWczIx",
  "0zKzis6YevvRO4/FGSAOc0bo6CWhRANCAAR43XTAt4sZMKp+ezG+IXXgcy6H/B1S",
  "O6cQpaxXWJg+6QSDasyJ5z6FZflfdfPD5PnvHFQpHNOPIXJ246lr7LMQ",
  "-----END PRIVATE KEY-----",
  "",
].join("\n");

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn();
  }
});

/** Pure-Node RFC 6455 server-side frame encoder (unmasked). */
function encodeServerFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.byteLength;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  if (len < 126) {
    frame[1] = len;
  } else if (len <= 0xffff) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }
  payload.copy(frame, offset);
  return frame;
}

interface MiniServerSocket {
  readonly req: http.IncomingMessage;
  readonly raw: Duplex;
  sendText(text: string): boolean;
  sendBinary(bytes: Uint8Array): boolean;
  sendClose(code: number, reason?: string): void;
  destroyAbruptly(): void;
  onMessage(listener: (kind: "text" | "binary", payload: string | Uint8Array) => void): void;
  onClose(listener: () => void): void;
}

function acceptWebSocketUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): MiniServerSocket {
  const key = req.headers["sec-websocket-key"] ?? "";
  const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
  socket.write(
    [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "",
      "",
    ].join("\r\n"),
  );

  let buf: Buffer = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
  const msgListeners: Array<(kind: "text" | "binary", payload: string | Uint8Array) => void> = [];
  const closeListeners: Array<() => void> = [];

  const parse = (): void => {
    for (;;) {
      if (buf.byteLength < 2) return;
      const opcode = buf[0]! & 0x0f;
      const masked = (buf[1]! & 0x80) !== 0;
      let len = buf[1]! & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.byteLength < offset + 2) return;
        len = buf.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (buf.byteLength < offset + 8) return;
        len = Number(buf.readBigUInt64BE(offset));
        offset += 8;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.byteLength < offset + maskLen + len) return;
      let payload: Buffer;
      if (masked) {
        const mask = buf.subarray(offset, offset + 4);
        offset += 4;
        payload = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i += 1) payload[i] = buf[offset + i]! ^ mask[i & 3]!;
      } else {
        payload = Buffer.from(buf.subarray(offset, offset + len));
      }
      buf = buf.subarray(offset + len);

      if (opcode === 0x1) {
        const text = payload.toString("utf8");
        for (const l of msgListeners) l("text", text);
      } else if (opcode === 0x2) {
        const bytes = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
        for (const l of msgListeners) l("binary", bytes);
      } else if (opcode === 0x8) {
        socket.end();
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    buf = buf.byteLength === 0 ? chunk : Buffer.concat([buf, chunk]);
    parse();
  });
  socket.once("close", () => {
    for (const l of closeListeners) l();
  });
  if (buf.byteLength > 0) parse();

  return {
    req,
    raw: socket,
    sendText: (text) => socket.write(encodeServerFrame(0x1, Buffer.from(text, "utf8"))),
    sendBinary: (bytes) => socket.write(encodeServerFrame(0x2, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))),
    sendClose: (code, reason = "") => {
      const rBuf = Buffer.from(reason, "utf8");
      const p = Buffer.allocUnsafe(2 + rBuf.byteLength);
      p.writeUInt16BE(code, 0);
      rBuf.copy(p, 2);
      socket.write(encodeServerFrame(0x8, p));
      socket.end();
    },
    destroyAbruptly: () => socket.destroy(),
    onMessage: (listener) => msgListeners.push(listener),
    onClose: (listener) => closeListeners.push(listener),
  };
}

async function startWsHttpsServer(options: {
  readonly onTicket: (req: http.IncomingMessage, body: Record<string, unknown>, res: http.ServerResponse) => void;
  readonly onUpgrade: (ws: MiniServerSocket) => void;
  readonly cert?: string;
  readonly key?: string;
}) {
  const openSockets = new Set<Duplex>();
  const server = https.createServer({ cert: options.cert ?? CERT_A, key: options.key ?? KEY_A }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
      } catch {
        // ignore
      }
      options.onTicket(req, body, res);
    });
  });

  server.on("upgrade", (req, socket, head) => {
    openSockets.add(socket);
    socket.once("close", () => openSockets.delete(socket));
    const ws = acceptWebSocketUpgrade(req, socket, head);
    options.onUpgrade(ws);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("no_addr");
  const close = (): Promise<void> =>
    new Promise<void>((resolve) => {
      for (const s of openSockets) s.destroy();
      server.close(() => resolve());
    });
  cleanups.push(close);
  return { origin: `https://127.0.0.1:${addr.port}`, port: addr.port, close };
}

describe("socket relay: FIFO ordering, credit flow control, close codes, ticket 401/pin-mismatch, and ownership", () => {
  it("preserves exact FIFO order across 400 concurrent interleaved text and binary frames in BOTH directions and strips ticket/ttlMs from grant", async () => {
    const FRAME_COUNT = 400;
    const serverReceived: Array<{ readonly kind: "text" | "binary"; readonly seq: number }> = [];
    const seenTicketBodies: Array<{ readonly url: string; readonly body: Record<string, unknown>; readonly origin: string | undefined }> = [];
    const seenUpgradeOrigins: Array<string | undefined> = [];
    const seenUpgradeUrls: Array<string | undefined> = [];

    const SECRET_TICKET = "ONE_TIME_SOCKET_TICKET_SECRET_987654321";

    const server = await startWsHttpsServer({
      onTicket(req, body, res) {
        seenTicketBodies.push({ url: req.url ?? "", body, origin: req.headers.origin });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({
          ticket: SECRET_TICKET,
          ttlMs: 10_000,
          role: "control",
          objectiveId: "obj-1",
        }));
      },
      onUpgrade(ws) {
        seenUpgradeOrigins.push(ws.req.headers.origin);
        seenUpgradeUrls.push(ws.req.url);
        ws.onMessage((kind, payload) => {
          if (kind === "text") {
            const parsed = JSON.parse(payload as string) as { seq: number };
            serverReceived.push({ kind: "text", seq: parsed.seq });
          } else {
            const bytes = payload as Uint8Array;
            const seq = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, false);
            serverReceived.push({ kind: "binary", seq });
          }
        });

        // Simultaneously push 400 interleaved text + binary frames from server -> client!
        for (let i = 0; i < FRAME_COUNT; i += 1) {
          if (i % 2 === 0) {
            ws.sendText(JSON.stringify({ kind: "srv-text", seq: i }));
          } else {
            const bin = new Uint8Array(12);
            new DataView(bin.buffer).setUint32(0, i, false);
            bin.fill(i & 0xff, 4);
            ws.sendBinary(bin);
          }
        }
      },
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Term Server",
      approved: true,
    }).connection;

    const ownerA = { id: "sender-a" };
    const ownerB = { id: "sender-b" };
    const clientReceived: Array<{ readonly kind: "text" | "binary"; readonly seq: number }> = [];
    const closedEvents: SocketClosedPush[] = [];

    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage(_sender, ev) {
        if (typeof ev.data === "string") {
          const parsed = JSON.parse(ev.data) as { seq: number };
          clientReceived.push({ kind: "text", seq: parsed.seq });
        } else {
          const seq = new DataView(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength).getUint32(0, false);
          clientReceived.push({ kind: "binary", seq });
        }
        socketRelay.socketAck(ev.socketId, ev.byteLength, ownerA);
      },
      emitClosed(_sender, ev) {
        closedEvents.push(ev);
      },
    });
    cleanups.push(() => socketRelay.dispose());

    const opened = await socketRelay.socketOpen(
      {
        id: remote.id,
        kind: "chat",
        fields: {
          objectiveId: "obj-1",
          // Unlisted field must be stripped by contract §7.2 allowlist!
          injectedField: "must-be-dropped",
        },
      },
      ownerA,
    );
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("expected ok");

    // ticket & ttlMs MUST NOT leak in grant; no server origin/port/fingerprint either.
    const serializedOpen = JSON.stringify(opened);
    expect(serializedOpen).not.toContain(SECRET_TICKET);
    expect(serializedOpen).not.toContain("ttlMs");
    expect(serializedOpen).not.toContain(server.origin);
    expect(serializedOpen).not.toContain(FP_A);
    expect(opened.grant).toEqual({
      role: "control",
      objectiveId: "obj-1",
    });

    // Ticket body filtered strictly by allowlist, and both ticket + WS upgrade carry server Origin.
    expect(seenTicketBodies[0]).toEqual({
      url: "/api/v1/agent/ticket",
      body: { objectiveId: "obj-1", channel: "chat" },
      origin: server.origin,
    });
    expect(seenUpgradeOrigins).toEqual([server.origin]);
    expect(seenUpgradeUrls).toEqual([`/api/v1/agent/ws?ticket=${encodeURIComponent(SECRET_TICKET)}`]);

    expect(socketRelay.socketSend(opened.socketId, "wrong-kind", ownerA, "events")).toEqual({ ok: false });
    // Concurrently send 400 interleaved text (`take_input` style) + binary frames from client -> server!
    for (let i = 0; i < FRAME_COUNT; i += 1) {
      if (i % 2 === 0) {
        expect(socketRelay.socketSend(opened.socketId, JSON.stringify({ type: "take_input", seq: i }), ownerA)).toEqual({ ok: true });
      } else {
        const bin = new Uint8Array(12);
        new DataView(bin.buffer).setUint32(0, i, false);
        expect(socketRelay.socketSend(opened.socketId, bin, ownerA)).toEqual({ ok: true });
      }
    }

    // Another document (ownerB) MUST NOT be able to send to or close ownerA's socket!
    expect(socketRelay.socketSend(opened.socketId, "hijack", ownerB)).toEqual({ ok: false });

    await vi.waitFor(() => {
      expect(clientReceived).toHaveLength(FRAME_COUNT);
      expect(serverReceived).toHaveLength(FRAME_COUNT);
    }, { timeout: 5_000 });

    // Verify exact 1:1 FIFO order & type preservation in BOTH directions!
    for (let i = 0; i < FRAME_COUNT; i += 1) {
      const expectedKind = i % 2 === 0 ? "text" : "binary";
      expect(clientReceived[i]).toEqual({ kind: expectedKind, seq: i });
      expect(serverReceived[i]).toEqual({ kind: expectedKind, seq: i });
    }

    socketRelay.socketClose(opened.socketId, 1000, "done", ownerA);
    expect(closedEvents[0]).toMatchObject({ socketId: opened.socketId, code: 1000, reason: "done" });
  });

  it("enforces credit-window flow control ceiling and resumes delivery in order as socketAck replenishes credit", async () => {
    const TOTAL_FRAMES = 40;
    const FRAME_BYTES = 1024;
    const INITIAL_CREDIT = 4 * FRAME_BYTES; // 4 KiB ceiling

    const server = await startWsHttpsServer({
      onTicket(_req, _body, res) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "flow-ticket-1", ttlMs: 10_000, role: "control" }));
      },
      onUpgrade(ws) {
        // Burst 40 KiB (10x the 4 KiB credit window)
        for (let i = 0; i < TOTAL_FRAMES; i += 1) {
          const payload = new Uint8Array(FRAME_BYTES);
          new DataView(payload.buffer).setUint32(0, i, false);
          ws.sendBinary(payload);
        }
      },
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Flow Server",
      approved: true,
    }).connection;

    const owner = { id: "flow-owner" };
    const delivered: SocketMessagePush[] = [];
    const socketRelay = createConnectionSocketRelay({
      registry,
      initialCreditBytes: INITIAL_CREDIT,
      emitMessage(_sender, ev) {
        delivered.push(ev);
      },
      emitClosed() {},
    });
    cleanups.push(() => socketRelay.dispose());

    const opened = await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner);
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error("expected ok");

    // Wait until initial window fills — delivery MUST stop at 4 frames (4 KiB), NOT deliver all 40!
    await vi.waitFor(() => {
      expect(delivered.length).toBe(4);
    }, { timeout: 2_000 });
    await new Promise((r) => setTimeout(r, 80));
    expect(delivered.length).toBe(4);

    // Acknowledge in 4 KiB steps until all 40 frames arrive in exact FIFO order.
    let ackedIndex = 0;
    while (delivered.length < TOTAL_FRAMES) {
      let toAck = 0;
      while (ackedIndex < delivered.length) {
        toAck += delivered[ackedIndex]!.byteLength;
        ackedIndex += 1;
      }
      socketRelay.socketAck(opened.socketId, toAck, owner);
      await new Promise((r) => setTimeout(r, 10));
    }

    expect(delivered).toHaveLength(TOTAL_FRAMES);
    for (let i = 0; i < TOTAL_FRAMES; i += 1) {
      const bin = delivered[i]!.data as Uint8Array;
      const seq = new DataView(bin.buffer, bin.byteOffset, bin.byteLength).getUint32(0, false);
      expect(seq).toBe(i);
    }
  });

  it("propagates server close codes verbatim (including 4000 second-control displacement, 1013, 4001, 4003, and abrupt 1006)", async () => {
    let activeControlWs: MiniServerSocket | null = null;
    let ticketSeq = 0;

    const server = await startWsHttpsServer({
      onTicket(_req, body, res) {
        ticketSeq += 1;
        const mode = String(body.objectiveId ?? "control");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: `${mode}-${ticketSeq}`, ttlMs: 10_000, role: "control" }));
      },
      onUpgrade(ws) {
        const ticket = new URL(ws.req.url ?? "/", "https://localhost").searchParams.get("ticket") ?? "";
        if (ticket.startsWith("control-")) {
          // Core current behavior: a second control socket closes the first with code 4000!
          if (activeControlWs) {
            activeControlWs.sendClose(4000, "control_superseded");
          }
          activeControlWs = ws;
        } else if (ticket.startsWith("close1013-")) {
          ws.sendClose(1013, "chat_unavailable");
        } else if (ticket.startsWith("close4001-")) {
          ws.sendClose(4001, "session_expired");
        } else if (ticket.startsWith("close4003-")) {
          ws.sendClose(4003, "forbidden");
        } else if (ticket.startsWith("drop1006-")) {
          ws.destroyAbruptly();
        }
      },
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Close Server",
      approved: true,
    }).connection;

    const owner = { id: "close-owner" };
    const closedBySocket = new Map<string, SocketClosedPush>();
    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage() {},
      emitClosed(_sender, ev) {
        closedBySocket.set(ev.socketId, ev);
      },
    });
    cleanups.push(() => socketRelay.dispose());

    // 1. Second control socket closes first socket with 4000 ("control_superseded")
    const first = await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "control" } }, owner);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error("expected ok");
    const second = await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "control" } }, owner);
    expect(second.ok).toBe(true);
    await vi.waitFor(() => {
      expect(closedBySocket.get(first.socketId)).toMatchObject({ code: 4000, reason: "control_superseded" });
    }, { timeout: 2_000 });

    // 2. 1013, 4001, 4003, and abrupt 1006
    const cases: Array<{ readonly mode: string; readonly expectedCode: number; readonly expectedReason: string }> = [
      { mode: "close1013", expectedCode: 1013, expectedReason: "chat_unavailable" },
      { mode: "close4001", expectedCode: 4001, expectedReason: "session_expired" },
      { mode: "close4003", expectedCode: 4003, expectedReason: "forbidden" },
      { mode: "drop1006", expectedCode: 1006, expectedReason: "" },
    ];
    for (const tc of cases) {
      const res = await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: tc.mode } }, owner);
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error("expected ok");
      await vi.waitFor(() => {
        expect(closedBySocket.get(res.socketId)).toMatchObject({
          code: tc.expectedCode,
          reason: tc.expectedReason,
        });
      }, { timeout: 2_000 });
    }
  });

  it("maps ticket 401 and TLS pin mismatch (with 0 bytes sent) to unreachable/unauthorized, 403 to refused, and blocks closed/unapproved connections", async () => {
    let ticketStatus = 401;
    let ticketBody: Record<string, unknown> = { error: "unauthorized" };
    let ticketHits = 0;

    const server = await startWsHttpsServer({
      onTicket(_req, body, res) {
        ticketHits += 1;
        // Chat tickets automatically include channel: "chat"
        if (body.objectiveId === "verify-chat") {
          expect(body).toEqual({ objectiveId: "verify-chat", channel: "chat" });
        }
        res.writeHead(ticketStatus, { "Content-Type": "application/json" });
        res.end(JSON.stringify(ticketBody));
      },
      onUpgrade() {},
    });

    // Separate raw TLS server with wrong cert to verify ZERO application bytes leave on pin mismatch
    let mismatchAppBytes = 0;
    const wrongTls = tls.createServer({ cert: CERT_B, key: KEY_B }, (socket) => {
      socket.on("data", (chunk: Buffer) => {
        mismatchAppBytes += chunk.byteLength;
      });
    });
    await new Promise<void>((resolve) => wrongTls.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => wrongTls.close(() => resolve())));
    const wrongAddr = wrongTls.address();
    if (!wrongAddr || typeof wrongAddr === "string") throw new Error("no_addr");

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Ticket Status Server",
      approved: true,
    }).connection;
    const mismatchConn = registry.upsertRemote({
      origin: `https://127.0.0.1:${wrongAddr.port}`,
      hostname: "127.0.0.1",
      port: wrongAddr.port,
      fingerprint: FP_A, // mismatch against CERT_B!
      label: "Mismatch Server",
      approved: true,
    }).connection;
    const unapprovedConn = registry.upsertRemote({
      origin: "https://127.0.0.1:65432",
      hostname: "127.0.0.1",
      port: 65432,
      fingerprint: FP_A,
      label: "Unapproved",
      approved: false,
    }).connection;

    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage() {},
      emitClosed() {},
    });
    cleanups.push(() => socketRelay.dispose());
    const owner = { id: "status-owner" };

    // 1. Ticket 401 -> unreachable / unauthorized
    expect(await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "verify-chat" } }, owner))
      .toEqual({ ok: false, kind: "unreachable", code: "unauthorized" });

    // 2. Ticket 403 monitoring_read_only -> refused
    ticketStatus = 403;
    ticketBody = { error: "monitoring_read_only" };
    expect(await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner))
      .toEqual({ ok: false, kind: "refused", code: "monitoring_read_only" });

    // 3. Ticket 503 -> unreachable
    ticketStatus = 503;
    ticketBody = { error: "chat_unavailable" };
    expect(await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner))
      .toEqual({ ok: false, kind: "unreachable", code: "chat_unavailable" });

    // 4. Pin mismatch -> unreachable / unauthorized AND ZERO application bytes sent to server!
    expect(await socketRelay.socketOpen({ id: mismatchConn.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner))
      .toEqual({ ok: false, kind: "unreachable", code: "unauthorized" });
    await new Promise((r) => setTimeout(r, 40));
    expect(mismatchAppBytes).toBe(0);

    // 5. Unapproved and closed -> rejected with 0 server hits
    const hitsBefore = ticketHits;
    expect(await socketRelay.socketOpen({ id: unapprovedConn.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner))
      .toEqual({ ok: false, kind: "unreachable", code: "unauthorized" });
    registry.markClosed(remote.id);
    expect(await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: "obj-1" } }, owner))
      .toEqual({ ok: false, kind: "unreachable", code: "closed" });
    expect(ticketHits).toBe(hitsBefore);
  });

  it("disconnects cleanly on RFC 6455 violations: RSV bits set, control frame > 125 bytes, masked server frame, and fragmented message exceeding 4 MiB ceiling", async () => {
    let ticketSeq = 0;
    const server = await startWsHttpsServer({
      onTicket(_req, body, res) {
        ticketSeq += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: `${String(body.objectiveId ?? "x")}-${ticketSeq}`, ttlMs: 10_000, role: "control" }));
      },
      onUpgrade(ws) {
        const ticket = new URL(ws.req.url ?? "/", "https://localhost").searchParams.get("ticket") ?? "";
        if (ticket.startsWith("frag-4mib-")) {
          // Five 1 MiB binary fragments = 5 MiB > default 4 MiB maxIncomingMessageBytes ceiling.
          const oneMiB = Buffer.alloc(1024 * 1024, 0x41);
          for (let i = 0; i < 5; i += 1) {
            const header = Buffer.alloc(10);
            const isFirst = i === 0;
            const isLast = i === 4;
            header[0] = (isLast ? 0x80 : 0x00) | (isFirst ? 0x02 : 0x00);
            header[1] = 127;
            header.writeBigUInt64BE(BigInt(oneMiB.byteLength), 2);
            if (!ws.raw.destroyed) ws.raw.write(Buffer.concat([header, oneMiB]));
          }
        } else if (ticket.startsWith("rsv1-set-")) {
          // RFC 6455 §5.2 violation: RSV1 bit (0x40) set when no extension (perMessageDeflate: false) is negotiated.
          const body = Buffer.from("rsv1");
          ws.raw.write(Buffer.concat([Buffer.from([0x81 | 0x40, body.length]), body]));
        } else if (ticket.startsWith("rsv2-set-")) {
          // RFC 6455 §5.2 violation: RSV2 bit (0x20) set.
          const body = Buffer.from("rsv2");
          ws.raw.write(Buffer.concat([Buffer.from([0x81 | 0x20, body.length]), body]));
        } else if (ticket.startsWith("ctrl-over-125-")) {
          // RFC 6455 §5.5 violation: control frame (Ping 0x89) with payload length 126 (> 125 bytes).
          const payload = Buffer.alloc(126, 0x70);
          const header = Buffer.alloc(4);
          header[0] = 0x89; // FIN=1, Ping
          header[1] = 126; // extended 16-bit length
          header.writeUInt16BE(126, 2);
          ws.raw.write(Buffer.concat([header, payload]));
        } else if (ticket.startsWith("masked-server-")) {
          // RFC 6455 §5.1 violation: server sends a masked frame (MASK bit 0x80 set).
          const mask = Buffer.from([1, 2, 3, 4]);
          const body = Buffer.from("bad!");
          for (let i = 0; i < body.length; i += 1) body[i] = body[i]! ^ mask[i & 3]!;
          ws.raw.write(Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), mask, body]));
        }
      },
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "RFC Violation Server",
      approved: true,
    }).connection;

    const owner = { id: "rfc-owner" };
    const closedBySocket = new Map<string, SocketClosedPush>();
    const receivedMessages: SocketMessagePush[] = [];
    // Use default maxIncomingMessageBytes (4 MiB) to verify the exact default fragmented ceiling!
    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage(_sender, ev) {
        receivedMessages.push(ev);
      },
      emitClosed(_sender, ev) {
        closedBySocket.set(ev.socketId, ev);
      },
    });
    cleanups.push(() => socketRelay.dispose());

    const cases: ReadonlyArray<{ readonly tag: string; readonly code: number; readonly reason: string }> = [
      { tag: "frag-4mib", code: 1009, reason: "message_too_big" },
      { tag: "rsv1-set", code: 1002, reason: "protocol_error" },
      { tag: "rsv2-set", code: 1002, reason: "protocol_error" },
      { tag: "ctrl-over-125", code: 1002, reason: "protocol_error" },
      { tag: "masked-server", code: 1002, reason: "protocol_error" },
    ];

    for (const c of cases) {
      const opened = await socketRelay.socketOpen({ id: remote.id, kind: "chat", fields: { objectiveId: c.tag } }, owner);
      expect(opened.ok).toBe(true);
      if (!opened.ok) throw new Error(`expected ok for ${c.tag}`);
      await vi.waitFor(() => {
        expect(closedBySocket.get(opened.socketId)).toMatchObject({
          code: c.code,
          reason: c.reason,
          hadError: true,
        });
      }, { timeout: 3_000 });
    }

    expect(receivedMessages).toEqual([]);
    expect(socketRelay.activeSocketCount()).toBe(0);
  });

  it("omits management lock token on home loopback ticket requests and stamps Origin + Sec-Fetch-Site: same-origin", async () => {
    const observedTickets: Array<{
      readonly path: string;
      readonly origin: string | undefined;
      readonly auth: string | undefined;
      readonly secFetchSite: string | string[] | undefined;
    }> = [];
    const sockets = new Set<Duplex>();
    const homeServer = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c: Buffer) => { raw += c.toString("utf8"); });
      req.on("end", () => {
        observedTickets.push({
          path: req.url ?? "",
          origin: req.headers.origin,
          auth: req.headers.authorization,
          secFetchSite: req.headers["sec-fetch-site"],
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "home-ticket-1", ttlMs: 10_000, role: "control" }));
      });
    });
    homeServer.on("upgrade", (req, socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      const key = req.headers["sec-websocket-key"];
      const accept = crypto.createHash("sha1").update(`${String(key)}${WS_GUID}`).digest("base64");
      socket.write([
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"));
    });
    await new Promise<void>((resolve) => homeServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      homeServer.close(() => resolve());
    }));
    const addr = homeServer.address();
    if (!addr || typeof addr === "string") throw new Error("no_addr");
    const homeOrigin = `http://127.0.0.1:${addr.port}`;

    const registry = createConnectionRegistry();
    registry.registerHome({ origin: homeOrigin, label: "Home" });

    const socketRelay = createConnectionSocketRelay({
      registry,
      emitMessage() {},
      emitClosed() {},
    });
    cleanups.push(() => socketRelay.dispose());

    const owner = { id: "home-owner" };
    const chatRes = await socketRelay.socketOpen({ id: "home", kind: "chat", fields: { objectiveId: "obj-1" } }, owner);
    expect(chatRes.ok).toBe(true);

    expect(observedTickets).toEqual([
      { path: "/api/v1/agent/ticket", origin: homeOrigin, auth: undefined, secFetchSite: "same-origin" },
    ]);
  });

  it("keeps a permanent error listener on ws immediately after open so pre-session errors never crash the process and log id only", async () => {
    const server = await startWsHttpsServer({
      onTicket(_req, _body, res) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ticket: "pre-session-secret-ticket", ttlMs: 10_000 }));
      },
      onUpgrade() {
        // stay open
      },
    });

    const logs: string[] = [];
    const opened = await openPinnedWebSocket({
      connectionId: "remote-pre-err-1",
      origin: server.origin,
      expectedFingerprint: FP_A,
      pathWithQuery: "/api/v1/agent/ws?ticket=pre-session-secret-ticket",
      cookieHeader: null,
      maxIncomingMessageBytes: 4 * 1024 * 1024,
      timeoutMs: 5_000,
      log: (line) => logs.push(line),
    });
    cleanups.push(() => {
      try { opened.ws.terminate(); } catch { /* ignore */ }
    });

    // Permanent error listener is present BEFORE any session attaches.
    expect(opened.ws.listenerCount("error")).toBeGreaterThanOrEqual(1);

    // Emitting an error immediately after open (before session attaches) must NOT throw!
    expect(() => {
      opened.ws.emit("error", new Error(`synthetic pre-session failure ${server.origin}`));
    }).not.toThrow();

    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("remote-pre-err-1");
    expect(logs[0]).not.toContain("127.0.0.1");
    expect(logs[0]).not.toContain(String(server.port));
    expect(logs[0]).not.toContain("pre-session-secret-ticket");

    // Once session attaches, the permanent guard yields to the session's listener without duplicate logs.
    opened.markSessionAttached();
    opened.ws.emit("error", new Error("post-attach"));
    expect(logs).toHaveLength(1);
  });

  it("matches strict core viewer ticket/upgrade contract ({} body, exact Origin, Electron UA, Sec-Fetch-Site, cookie) for both relay and D1 viewer", async () => {
    const issuedTickets = new Set<string>();
    let ticketSeq = 0;
    const ticketRecords: Array<{
      readonly url: string;
      readonly body: Record<string, unknown>;
      readonly origin: string | undefined;
      readonly secFetchSite: string | undefined;
      readonly userAgent: string | undefined;
      readonly cookie: string | undefined;
      readonly hasAuth: boolean;
      readonly hasOwner: boolean;
    }> = [];
    const upgradeRecords: Array<{
      readonly url: string | undefined;
      readonly origin: string | undefined;
      readonly secFetchSite: string | undefined;
      readonly userAgent: string | undefined;
      readonly cookie: string | undefined;
      readonly hasAuth: boolean;
      readonly hasOwner: boolean;
    }> = [];

    const server = await startWsHttpsServer({
      onTicket(req, body, res) {
        ticketRecords.push({
          url: req.url ?? "",
          body,
          origin: req.headers.origin,
          secFetchSite: typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined,
          userAgent: typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined,
          cookie: typeof req.headers.cookie === "string" ? req.headers.cookie : undefined,
          hasAuth: req.headers.authorization !== undefined,
          hasOwner: req.headers["x-fleet-desktop-owner"] !== undefined,
        });
        // Strict mirror of core `transport.ts:178` & `server.ts:1746-1775`.
        if (req.url !== REMOTE_STREAM_VIEWER_TICKET_PATH) {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "not_found" }));
          return;
        }
        if (req.headers.origin !== server.origin || req.headers["sec-fetch-site"] !== "same-origin") {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "forbidden" }));
          return;
        }
        if (req.headers.cookie !== "fleet_session=viewer-cookie-1") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        if (req.headers.authorization !== undefined || req.headers["x-fleet-desktop-owner"] !== undefined) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unexpected_manager_credentials" }));
          return;
        }
        if (typeof req.headers["user-agent"] !== "string" || !/\bElectron\//u.test(req.headers["user-agent"])) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "not_desktop_ua" }));
          return;
        }
        if (Object.keys(body).length !== 0) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_request" }));
          return;
        }
        const ticket = `remote-stream-ticket-secret-${++ticketSeq}`;
        issuedTickets.add(ticket);
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ticket, ttlMs: 10_000, role: "viewer" }));
      },
      onUpgrade(ws) {
        const parsed = new URL(ws.req.url ?? "/", server.origin);
        const ticket = parsed.searchParams.get("ticket");
        const valid =
          parsed.pathname === REMOTE_STREAM_VIEWER_WS_PATH
          && ticket !== null
          && issuedTickets.delete(ticket)
          && ws.req.headers.origin === server.origin
          && ws.req.headers["sec-fetch-site"] === "same-origin"
          && ws.req.headers.cookie === "fleet_session=viewer-cookie-1"
          && typeof ws.req.headers["user-agent"] === "string"
          && /\bElectron\//u.test(ws.req.headers["user-agent"])
          && ws.req.headers.authorization === undefined
          && ws.req.headers["x-fleet-desktop-owner"] === undefined;
        upgradeRecords.push({
          url: ws.req.url,
          origin: ws.req.headers.origin,
          secFetchSite: typeof ws.req.headers["sec-fetch-site"] === "string" ? ws.req.headers["sec-fetch-site"] : undefined,
          userAgent: typeof ws.req.headers["user-agent"] === "string" ? ws.req.headers["user-agent"] : undefined,
          cookie: typeof ws.req.headers.cookie === "string" ? ws.req.headers.cookie : undefined,
          hasAuth: ws.req.headers.authorization !== undefined,
          hasOwner: ws.req.headers["x-fleet-desktop-owner"] !== undefined,
        });
        if (!valid) {
          ws.destroyAbruptly();
          return;
        }
        ws.onMessage((_kind, payload) => {
          if (payload instanceof Uint8Array) ws.sendBinary(payload);
        });
      },
    });

    const registry = createConnectionRegistry();
    const remote = registry.upsertRemote({
      origin: server.origin,
      hostname: "127.0.0.1",
      port: server.port,
      fingerprint: FP_A,
      label: "Stream Server",
      approved: true,
    }).connection;
    await registry.applyRelaySetCookies(remote.id, 0, ["fleet_session=viewer-cookie-1; Path=/; HttpOnly"]);

    const electronUa = "FleetDesktop Electron/43.1.0";
    const relay = createConnectionSocketRelay({
      registry,
      userAgent: electronUa,
      emitMessage: () => {},
      emitClosed: () => {},
    });
    cleanups.push(() => relay.dispose());

    const owner = { id: "main-doc" };
    // Rejects any non-empty ticket fields (channel, targetId, role) before hitting core.
    const badFieldCases: ReadonlyArray<Readonly<Record<string, string>>> = [
      { role: "publisher" },
      { targetId: "target-1" },
      { channel: "computer-use" },
      { channel: "computer-use", targetId: "win-1" },
    ];
    for (const badFields of badFieldCases) {
      const rejected = await relay.socketOpen(
        { id: remote.id, kind: "remote-stream", fields: badFields },
        owner,
      );
      expect(rejected).toEqual({ ok: false, kind: "refused", code: "invalid_fields" });
    }
    expect(ticketRecords).toHaveLength(0);

    // 1. General viewer relay opens with strict `{}` body and exact same-origin + Electron UA headers.
    const opened = await relay.socketOpen(
      { id: remote.id, kind: "remote-stream", fields: {} },
      owner,
    );
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.grant).toEqual({ role: "viewer" });
      expect("ticket" in opened.grant).toBe(false);
      expect("ttlMs" in opened.grant).toBe(false);
    }

    // 2. D1 remote browser viewer opens with strict `{}` body (tab selection is subscribe-only) and exchanges binary packets.
    const receivedFromD1: Array<Uint8Array | string> = [];
    const d1Result = await openRemoteViewerStreamWebSocket({
      registry,
      connectionId: remote.id,
      userAgent: electronUa,
      onMessage: (data) => receivedFromD1.push(data),
      onClose: () => {},
    });
    expect(d1Result.ok).toBe(true);
    if (d1Result.ok) {
      cleanups.push(() => d1Result.socket.close(1000, "test_done"));
      const probe = Uint8Array.from([0x46, 0x52, 0x53, 0x31]);
      expect(d1Result.socket.send(probe)).toBe(true);
      await vi.waitFor(() => {
        expect(receivedFromD1).toHaveLength(1);
      });
      expect(receivedFromD1[0]).toEqual(probe);
    }

    expect(ticketRecords).toHaveLength(2);
    expect(upgradeRecords).toHaveLength(2);
    for (const rec of ticketRecords) {
      expect(rec).toEqual({
        url: REMOTE_STREAM_VIEWER_TICKET_PATH,
        body: {},
        origin: server.origin,
        secFetchSite: "same-origin",
        userAgent: electronUa,
        cookie: "fleet_session=viewer-cookie-1",
        hasAuth: false,
        hasOwner: false,
      });
    }
    expect(upgradeRecords.map((r) => r.url)).toEqual([
      `${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=remote-stream-ticket-secret-1`,
      `${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=remote-stream-ticket-secret-2`,
    ]);
    for (const rec of upgradeRecords) {
      expect(rec.origin).toBe(server.origin);
      expect(rec.secFetchSite).toBe("same-origin");
      expect(rec.userAgent).toBe(electronUa);
      expect(rec.cookie).toBe("fleet_session=viewer-cookie-1");
      expect(rec.hasAuth).toBe(false);
      expect(rec.hasOwner).toBe(false);
    }

    // Main-only report agent string must never be forwarded on viewer ticket requests.
    const reportAgentBlocked = await openRemoteViewerStreamWebSocket({
      registry,
      connectionId: remote.id,
      userAgent: DESKTOP_SCREEN_PERMISSION_REPORT_AGENT,
      onMessage: () => {},
      onClose: () => {},
    });
    expect(reportAgentBlocked).toEqual({ ok: false, kind: "refused", code: "not_desktop_ua" });
    expect(ticketRecords[2]?.userAgent).not.toBe(DESKTOP_SCREEN_PERMISSION_REPORT_AGENT);
  });

  it("separates native managed publisher WS (zero Sec-Fetch-Site for core managerGate) from viewer WS and blocks non-loopback publisher origins", async () => {
    const EXPECTED_TOKEN = "managed-lock-token-secret";
    const EXPECTED_OWNER = "desktop-owner-uuid-1";
    const observedUpgrades: Array<{
      readonly url: string | undefined;
      readonly origin: string | undefined;
      readonly secFetchSite: string | undefined;
      readonly auth: string | undefined;
      readonly owner: string | undefined;
      readonly cookie: string | undefined;
      readonly admitted: boolean;
    }> = [];
    const openSockets = new Set<Duplex>();

    // Strict mirror of core `server.ts` `managerGate:2856-2862` + `authorizePublisherUpgrade:1787-1801`.
    const loopbackServer = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    loopbackServer.on("upgrade", (req, socket, head) => {
      openSockets.add(socket);
      socket.once("close", () => openSockets.delete(socket));
      const secFetchSite = typeof req.headers["sec-fetch-site"] === "string" ? req.headers["sec-fetch-site"] : undefined;
      const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : undefined;
      const owner = typeof req.headers["x-fleet-desktop-owner"] === "string" ? req.headers["x-fleet-desktop-owner"] : undefined;
      const cookie = typeof req.headers.cookie === "string" ? req.headers.cookie : undefined;
      const admitted =
        req.url === REMOTE_STREAM_PUBLISHER_WS_PATH
        && secFetchSite === undefined
        && auth === `Bearer ${EXPECTED_TOKEN}`
        && owner === EXPECTED_OWNER
        && cookie === undefined;
      observedUpgrades.push({
        url: req.url,
        origin: req.headers.origin,
        secFetchSite,
        auth,
        owner,
        cookie,
        admitted,
      });
      if (!admitted) {
        socket.destroy();
        return;
      }
      const ws = acceptWebSocketUpgrade(req, socket, head);
      ws.onMessage((_kind, payload) => {
        if (payload instanceof Uint8Array) ws.sendBinary(payload);
      });
    });

    await new Promise<void>((resolve) => loopbackServer.listen(0, "127.0.0.1", resolve));
    const addr = loopbackServer.address();
    if (!addr || typeof addr === "string") throw new Error("no_addr");
    const loopbackOrigin = `http://127.0.0.1:${addr.port}`;
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          for (const s of openSockets) s.destroy();
          loopbackServer.close(() => resolve());
        }),
    );

    // 1. Native managed publisher connects cleanly with lock/owner proof and ZERO Sec-Fetch-Site (even if accidentally passed in extraHeaders).
    const echoed: Array<Uint8Array | string> = [];
    const pubSocket = await openManagedPublisherWebSocket({
      connectionId: "home",
      origin: loopbackOrigin,
      extraHeaders: {
        Authorization: `Bearer ${EXPECTED_TOKEN}`,
        "x-fleet-desktop-owner": EXPECTED_OWNER,
        "User-Agent": "FleetDesktop Electron/43.1.0",
        "Sec-Fetch-Site": "same-origin",
      },
      onMessage: (data) => echoed.push(data),
      onClose: () => {},
    });
    cleanups.push(() => pubSocket.close(1000, "test_done"));
    const sample = Uint8Array.from([1, 2, 3, 4]);
    expect(pubSocket.send(sample)).toBe(true);
    await vi.waitFor(() => {
      expect(echoed).toHaveLength(1);
    });
    expect(echoed[0]).toEqual(sample);

    // 2. Viewer profile MUST still send Sec-Fetch-Site: same-origin (so managerGate rejects it with socket hang up).
    await expect(
      openPinnedWebSocket({
        connectionId: "home",
        origin: loopbackOrigin,
        expectedFingerprint: null,
        pathWithQuery: REMOTE_STREAM_PUBLISHER_WS_PATH,
        cookieHeader: null,
        extraHeaders: {
          Authorization: `Bearer ${EXPECTED_TOKEN}`,
          "x-fleet-desktop-owner": EXPECTED_OWNER,
        },
        maxIncomingMessageBytes: 64 * 1024,
        timeoutMs: 3_000,
      }),
    ).rejects.toThrow();

    expect(observedUpgrades).toEqual([
      {
        url: REMOTE_STREAM_PUBLISHER_WS_PATH,
        origin: loopbackOrigin,
        secFetchSite: undefined,
        auth: `Bearer ${EXPECTED_TOKEN}`,
        owner: EXPECTED_OWNER,
        cookie: undefined,
        admitted: true,
      },
      {
        url: REMOTE_STREAM_PUBLISHER_WS_PATH,
        origin: loopbackOrigin,
        secFetchSite: "same-origin",
        auth: `Bearer ${EXPECTED_TOKEN}`,
        owner: EXPECTED_OWNER,
        cookie: undefined,
        admitted: false,
      },
    ]);

    // 3. Publisher WS helper still rejects non-loopback origins before any socket attempt.
    await expect(
      openManagedPublisherWebSocket({
        connectionId: "remote-1",
        origin: "https://remote.example:44443",
        onMessage: () => {},
        onClose: () => {},
      }),
    ).rejects.toThrow("unauthorized");
  });

  it("sends X-Fleet-Presence: 1/desktop on events ticket POST while keeping body empty", async () => {
    const ticketHeaders: Array<string | string[] | undefined> = [];
    const ticketBodies: string[] = [];

    const httpServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === EVENTS_TICKET_PATH) {
        ticketHeaders.push(req.headers[PRESENCE_NEGOTIATION_HEADER_LOWER]);
        const chunks: Buffer[] = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          ticketBodies.push(Buffer.concat(chunks).toString("utf8"));
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ticket: "events-ticket-1", ttlMs: 10_000 }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    httpServer.on("upgrade", (req, socket) => {
      if (!req.url?.startsWith(EVENTS_WS_PATH)) {
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string") {
        socket.destroy();
        return;
      }
      const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.on("error", () => {});
      cleanups.push(() => { socket.destroy(); });
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>((resolve) => {
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    }));
    const addr = httpServer.address() as { port: number };
    const origin = `http://127.0.0.1:${addr.port}`;

    const registry = createConnectionRegistry();
    registry.registerHome({ origin });

    const relay = createConnectionSocketRelay({
      registry,
      userAgent: "FleetDesktop Electron/43.1.0",
      emitMessage: () => {},
      emitClosed: () => {},
    });
    cleanups.push(() => relay.dispose());

    const owner = { id: "companion-chat" };
    const result = await relay.socketOpen({ id: "home", kind: "events", fields: {} }, owner);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const data = JSON.stringify({ event: "presence:activity", data: { v: 1, seq: 1, surface: "companion", target: null, mode: "idle" } });
    expect(relay.socketSend(result.socketId, data, { id: "other" }, "events")).toEqual({ ok: false });
    expect(relay.socketSend(result.socketId, data, owner, "events")).toEqual({ ok: true });
    expect(ticketHeaders).toEqual(["1/desktop"]);
    expect(ticketBodies).toEqual(["{}"]);
  });
});
