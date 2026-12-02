import crypto from "node:crypto";
import net from "node:net";
import type { Duplex } from "node:stream";

import {
  RelayPinMismatchError,
  connectPinnedTlsSocket,
  executePinnedHttpRequest,
  readIncomingBodyCapped,
  type ManagedServerAuth,
} from "./connection-relay.js";
import type { ConnectionRegistry, RegisteredConnection } from "./connection-registry.js";
import { isLoopbackConsoleOrigin, isRemoteConsoleOrigin } from "./console-links.js";

/**
 * Desktop 메인 프로세스 터미널·채팅 WebSocket 중계 (`src/connection-socket-relay.ts`).
 *
 * - 문서(렌더러)는 서버 출처·소켓 URL·1회용 티켓을 절대 받지 못한다.
 * - `socketOpen({ id, kind, fields })`:
 *   1. 승인·closed·연결 상태를 검사하고 계약 7.2절 허용 필드만 추려 티켓을 요청한다.
 *   2. 티켓 응답에서 `ticket`과 `ttlMs`를 제거한 `grant`만 문서에 돌려준다.
 *   3. 원격 HTTPS는 `connectPinnedTlsSocket`으로 지문을 직접 대조한 소켓 위에서,
 *      루프백 HTTP는 `net.connect` 위에서 RFC 6455 업그레이드(`GET /api/v1/terminal/ws?ticket=…`)를
 *      대상 리스너의 `Origin`으로 연다.
 * - 양방향 텍스트(`0x1`)·바이너리(`0x2`) 프레임은 도착 순서 그대로(FIFO) 전달한다(계약 8절).
 * - 송신 크레딧 창(`initialCreditBytes`, 기본 256 KiB)이 다 차면 상류 소켓에 `pause()`를 걸어
 *   TCP 역압을 걸고, 문서의 `socketAck({ socketId, bytes })`로 보충되면 `resume()`한다.
 * - 소켓마다 소유 문서(`ownerSender`)를 기록해 다른 문서가 send/ack/close할 수 없게 막고,
 *   문서 재적재·종료·연결 closed/forget 시 상류 소켓을 즉시 정리한다.
 */

export type SocketRelayKind = "terminal" | "chat";

export interface SocketOpenRequest {
  readonly id: string;
  readonly kind: SocketRelayKind;
  readonly fields: Readonly<Record<string, string>>;
}

export type SocketOpenResult =
  | {
    readonly ok: true;
    readonly socketId: string;
    readonly grant: Readonly<Record<string, string | number>>;
  }
  | {
    readonly ok: false;
    readonly kind: "refused" | "unreachable";
    readonly code: string | null;
    readonly message?: string;
  };

export interface SocketMessagePush {
  readonly socketId: string;
  readonly data: string | Uint8Array;
  readonly byteLength: number;
}

export interface SocketClosedPush {
  readonly socketId: string;
  readonly code: number;
  readonly reason: string;
  readonly hadError?: boolean;
}

export interface ConnectionSocketRelayDeps {
  readonly registry: ConnectionRegistry;
  readonly getManagedAuth?: (connection: RegisteredConnection) => Promise<ManagedServerAuth | null> | ManagedServerAuth | null;
  readonly emitMessage: (ownerSender: unknown, event: SocketMessagePush) => void;
  readonly emitClosed: (ownerSender: unknown, event: SocketClosedPush) => void;
  /** 소켓당 초기 수신 크레딧 창(기본값 256 KiB). */
  readonly initialCreditBytes?: number;
  /** 단일 발신 프레임 최대 바이트(기본값 256 KiB). */
  readonly maxOutgoingFrameBytes?: number;
  /** 단일 수신 메시지 최대 바이트(기본값 4 MiB). */
  readonly maxIncomingMessageBytes?: number;
  /** 전체 동시 개방 소켓 상한(기본값 64). */
  readonly maxOpenSockets?: number;
  readonly ticketTimeoutMs?: number;
  readonly upgradeTimeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface ConnectionSocketRelay {
  socketOpen(input: SocketOpenRequest, ownerSender: unknown): Promise<SocketOpenResult>;
  socketSend(socketId: string, data: string | Uint8Array, ownerSender: unknown): { readonly ok: boolean };
  socketAck(socketId: string, bytes: number, ownerSender: unknown): { readonly ok: true };
  socketClose(socketId: string, code: number | undefined, reason: string | undefined, ownerSender: unknown): { readonly ok: true };
  closeForConnection(connectionId: string): void;
  closeForSender(ownerSender: unknown): void;
  activeSocketCount(): number;
  dispose(): void;
}

const TERMINAL_TICKET_PATH = "/api/v1/standalone-cli/ticket";
const CHAT_TICKET_PATH = "/api/v1/agent/ticket";
const TERMINAL_WS_PATH = "/api/v1/terminal/ws";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** 계약 7.2절 허용 티켓 요청 필드 목록. */
const TERMINAL_TICKET_ALLOWED_FIELDS = new Set([
  "cli",
  "commodoreId",
  "theaterId",
  "colorScheme",
  "role",
]);
const CHAT_TICKET_ALLOWED_FIELDS = new Set(["objectiveId"]);

const DEFAULT_INITIAL_CREDIT_BYTES = 256 * 1024;
const DEFAULT_MAX_OUTGOING_FRAME_BYTES = 256 * 1024;
const DEFAULT_MAX_INCOMING_MESSAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_OPEN_SOCKETS = 64;
const DEFAULT_TICKET_TIMEOUT_MS = 10_000;
const DEFAULT_UPGRADE_TIMEOUT_MS = 10_000;
const MAX_TICKET_RESPONSE_BYTES = 64 * 1024;
const MAX_UPGRADE_HEADER_BYTES = 16 * 1024;

function filterTicketFields(
  kind: SocketRelayKind,
  rawFields: Readonly<Record<string, string>>,
): Record<string, string> | null {
  const filtered: Record<string, string> = {};
  if (kind === "terminal") {
    for (const [key, value] of Object.entries(rawFields)) {
      if (!TERMINAL_TICKET_ALLOWED_FIELDS.has(key)) continue;
      if (typeof value === "string") filtered[key] = value;
    }
    return filtered;
  }
  for (const [key, value] of Object.entries(rawFields)) {
    if (!CHAT_TICKET_ALLOWED_FIELDS.has(key)) continue;
    if (typeof value === "string") filtered[key] = value;
  }
  if (typeof filtered.objectiveId !== "string" || filtered.objectiveId.length === 0) {
    return null;
  }
  filtered.channel = "chat";
  return filtered;
}

function parseJsonRecord(buffer: Buffer): Record<string, unknown> | null {
  if (buffer.byteLength === 0) return null;
  try {
    const parsed: unknown = JSON.parse(buffer.toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.byteLength;
  let headerLen = 2 + 4; // FIN+opcode, MASK+len, 4-byte mask
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len <= 0xffff) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  const mask = crypto.randomBytes(4);
  mask.copy(frame, offset);
  offset += 4;

  for (let i = 0; i < len; i += 1) {
    frame[offset + i] = payload[i]! ^ mask[i & 3]!;
  }
  return frame;
}

function encodeClosePayload(code?: number, reason?: string): Buffer {
  if (code === undefined) return Buffer.alloc(0);
  const safeCode = code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
  const reasonBuf = reason ? Buffer.from(reason, "utf8").subarray(0, 123) : Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(2 + reasonBuf.byteLength);
  buf.writeUInt16BE(safeCode, 0);
  reasonBuf.copy(buf, 2);
  return buf;
}

interface ParsedCloseFrame {
  readonly code: number;
  readonly reason: string;
}

function parseClosePayload(payload: Buffer): ParsedCloseFrame {
  if (payload.byteLength < 2) {
    return { code: 1005, reason: "" };
  }
  const code = payload.readUInt16BE(0);
  const reason = payload.byteLength > 2 ? payload.subarray(2).toString("utf8") : "";
  return { code, reason };
}

interface UpgradedWebSocket {
  readonly socket: Duplex;
  readonly head: Buffer;
}

async function openPinnedWebSocketUpgrade(params: {
  readonly origin: string;
  readonly expectedFingerprint: string | null;
  readonly pathWithQuery: string;
  readonly cookieHeader: string | null;
  readonly timeoutMs: number;
}): Promise<UpgradedWebSocket> {
  const parsed = new URL(params.origin);
  const isHttps = parsed.protocol === "https:";
  const hostname = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  const port = parsed.port === "" ? (isHttps ? 443 : 80) : Number(parsed.port);

  const socket: Duplex = isHttps
    ? await connectPinnedTlsSocket(hostname, port, params.expectedFingerprint!, { timeoutMs: params.timeoutMs })
    : await new Promise<net.Socket>((resolve, reject) => {
      let settled = false;
      const tcp = net.connect({ host: hostname, port });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        tcp.destroy();
        reject(new Error("ws_connect_timeout"));
      }, params.timeoutMs);
      tcp.once("connect", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(tcp);
      });
      tcp.once("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        tcp.destroy();
        reject(err);
      });
    });

  // TCP_NODELAY로 소형 터미널 키 입력·제어 프레임의 Nagle 지연을 없앤다.
  if ("setNoDelay" in socket && typeof (socket as net.Socket).setNoDelay === "function") {
    (socket as net.Socket).setNoDelay(true);
  }

  const wsKey = crypto.randomBytes(16).toString("base64");
  const expectedAccept = crypto.createHash("sha1").update(`${wsKey}${WS_GUID}`).digest("base64");

  const headerLines = [
    `GET ${params.pathWithQuery} HTTP/1.1`,
    `Host: ${parsed.host}`,
    `Origin: ${parsed.origin}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Key: ${wsKey}`,
    "Sec-WebSocket-Version: 13",
  ];
  if (params.cookieHeader) {
    headerLines.push(`Cookie: ${params.cookieHeader}`);
  }
  headerLines.push("", "");

  return new Promise<UpgradedWebSocket>((resolve, reject) => {
    let settled = false;
    let rawHeader: Buffer = Buffer.alloc(0);

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => fail(new Error("ws_upgrade_timeout")), params.timeoutMs);

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "latin1") : chunk;
      rawHeader = rawHeader.byteLength === 0 ? buf : Buffer.concat([rawHeader, buf]);
      const headerEnd = rawHeader.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (rawHeader.byteLength > MAX_UPGRADE_HEADER_BYTES) {
          fail(new Error("ws_upgrade_headers_too_large"));
        }
        return;
      }

      const headerBlock = rawHeader.subarray(0, headerEnd).toString("latin1");
      const head = rawHeader.subarray(headerEnd + 4);
      const lines = headerBlock.split("\r\n");
      const statusLine = lines[0] ?? "";
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/u.exec(statusLine);
      const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
      if (statusCode !== 101) {
        fail(new Error(statusCode === 401 ? "unauthorized" : `ws_upgrade_status_${statusCode}`));
        return;
      }

      const respHeaders = new Map<string, string>();
      for (let i = 1; i < lines.length; i += 1) {
        const colon = lines[i]!.indexOf(":");
        if (colon <= 0) continue;
        const name = lines[i]!.slice(0, colon).trim().toLowerCase();
        const value = lines[i]!.slice(colon + 1).trim();
        respHeaders.set(name, value);
      }

      const upgradeVal = (respHeaders.get("upgrade") ?? "").toLowerCase();
      const acceptVal = respHeaders.get("sec-websocket-accept") ?? "";
      if (upgradeVal !== "websocket" || acceptVal !== expectedAccept) {
        fail(new Error("ws_upgrade_invalid_handshake"));
        return;
      }

      settled = true;
      cleanup();
      // socketOpen 응답이 돌아갈 때까지 잠깐 멈춰 초기 프레임이 순서대로 흐르게 한다.
      socket.pause();
      resolve({ socket, head });
    };

    const onError = (err: Error): void => fail(err);
    const onClose = (): void => fail(new Error("ws_upgrade_closed"));

    const cleanup = (): void => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("close", onClose);
    };

    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
    socket.write(headerLines.join("\r\n"));
  });
}

interface PendingIncomingMessage {
  readonly data: string | Uint8Array;
  readonly byteLength: number;
}

class RelayedWebSocketSession {
  readonly socketId: string;
  readonly connectionId: string;
  readonly ownerSender: unknown;

  private readonly socket: Duplex;
  private readonly maxCreditBytes: number;
  private readonly maxOutgoingFrameBytes: number;
  private readonly maxIncomingMessageBytes: number;
  private readonly emitMessage: (event: SocketMessagePush) => void;
  private readonly emitClosed: (event: SocketClosedPush) => void;
  private readonly onFinalized: () => void;

  private availableCreditBytes: number;
  private readonly pendingDelivery: PendingIncomingMessage[] = [];
  private pendingClose: { readonly code: number; readonly reason: string; readonly hadError: boolean } | null = null;
  private recvBuffer: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragBytes = 0;

  private closeSent = false;
  private closedEmitted = false;
  private disposed = false;

  constructor(params: {
    readonly socketId: string;
    readonly connectionId: string;
    readonly ownerSender: unknown;
    readonly socket: Duplex;
    readonly initialCreditBytes: number;
    readonly maxOutgoingFrameBytes: number;
    readonly maxIncomingMessageBytes: number;
    readonly emitMessage: (event: SocketMessagePush) => void;
    readonly emitClosed: (event: SocketClosedPush) => void;
    readonly onFinalized: () => void;
  }) {
    this.socketId = params.socketId;
    this.connectionId = params.connectionId;
    this.ownerSender = params.ownerSender;
    this.socket = params.socket;
    this.maxCreditBytes = Math.max(1, params.initialCreditBytes);
    this.availableCreditBytes = this.maxCreditBytes;
    this.maxOutgoingFrameBytes = params.maxOutgoingFrameBytes;
    this.maxIncomingMessageBytes = params.maxIncomingMessageBytes;
    this.emitMessage = params.emitMessage;
    this.emitClosed = params.emitClosed;
    this.onFinalized = params.onFinalized;

    this.socket.on("data", (chunk: Buffer | string) => {
      if (this.disposed) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      this.ingestBytes(buf);
    });

    this.socket.once("error", () => {
      if (this.disposed) return;
      this.scheduleClose(1006, "", true);
    });

    this.socket.once("close", () => {
      if (this.disposed) return;
      this.scheduleClose(1006, "", false);
    });
  }

  start(head: Buffer): void {
    if (this.disposed) return;
    if (head.byteLength > 0) {
      this.ingestBytes(head);
    }
    if (!this.disposed && this.availableCreditBytes > 0 && this.pendingDelivery.length === 0) {
      this.socket.resume();
    }
  }

  send(data: string | Uint8Array): boolean {
    if (this.disposed || this.closeSent || this.socket.destroyed) return false;
    const isText = typeof data === "string";
    const payload = isText ? Buffer.from(data, "utf8") : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (payload.byteLength > this.maxOutgoingFrameBytes) {
      return false;
    }
    try {
      const frame = encodeClientFrame(isText ? 0x1 : 0x2, payload);
      this.socket.write(frame);
      return true;
    } catch {
      return false;
    }
  }

  ack(bytes: number): void {
    if (this.disposed || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    this.availableCreditBytes = Math.min(this.maxCreditBytes, this.availableCreditBytes + bytes);
    this.drainPendingDelivery();
    if (!this.disposed && !this.pendingClose && this.pendingDelivery.length === 0 && this.availableCreditBytes > 0) {
      this.socket.resume();
    }
  }

  close(code?: number, reason?: string): void {
    if (this.disposed) return;
    if (!this.closeSent && !this.socket.destroyed) {
      this.closeSent = true;
      try {
        this.socket.write(encodeClientFrame(0x8, encodeClosePayload(code, reason)));
      } catch {
        // ignore write failure during close
      }
      this.socket.end();
      const closeTimer = setTimeout(() => {
        if (!this.socket.destroyed) this.socket.destroy();
      }, 1_000);
      closeTimer.unref?.();
    }
    const finalCode = code ?? 1000;
    const finalReason = reason ?? "";
    // 명시적 닫기는 남은 대기 프레임을 버리고 즉시 정리한다.
    this.pendingDelivery.length = 0;
    this.finishClosed(finalCode, finalReason, false);
  }

  forceDestroy(code = 1001, reason = "connection_closed"): void {
    if (this.disposed) return;
    this.pendingDelivery.length = 0;
    if (!this.socket.destroyed) {
      if (!this.closeSent) {
        this.closeSent = true;
        try {
          this.socket.write(encodeClientFrame(0x8, encodeClosePayload(code, reason)));
        } catch {
          // ignore
        }
      }
      this.socket.destroy();
    }
    this.finishClosed(code, reason, false);
  }

  private ingestBytes(chunk: Buffer): void {
    this.recvBuffer = this.recvBuffer.byteLength === 0 ? chunk : Buffer.concat([this.recvBuffer, chunk]);
    for (;;) {
      if (this.disposed) return;
      const frame = this.tryParseNextFrame();
      if (!frame) break;
      this.handleFrame(frame.fin, frame.opcode, frame.payload);
    }
  }

  private tryParseNextFrame(): { readonly fin: boolean; readonly opcode: number; readonly payload: Buffer } | null {
    const buf = this.recvBuffer;
    if (buf.byteLength < 2) return null;
    const b0 = buf[0]!;
    const b1 = buf[1]!;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    if (masked) {
      // RFC 6455 §5.1: 서버가 클라이언트에게 마스크된 프레임을 보내면 규약 위반(1002)으로 닫는다.
      if (!this.closeSent && !this.socket.destroyed) {
        this.closeSent = true;
        try {
          this.socket.write(encodeClientFrame(0x8, encodeClosePayload(1002, "protocol_error")));
        } catch {
          // ignore
        }
      }
      this.socket.destroy();
      this.scheduleClose(1002, "protocol_error", true);
      return null;
    }
    let payloadLen = b1 & 0x7f;
    let offset = 2;

    if (payloadLen === 126) {
      if (buf.byteLength < offset + 2) return null;
      payloadLen = buf.readUInt16BE(offset);
      offset += 2;
    } else if (payloadLen === 127) {
      if (buf.byteLength < offset + 8) return null;
      const bigLen = buf.readBigUInt64BE(offset);
      if (bigLen > BigInt(this.maxIncomingMessageBytes)) {
        this.socket.destroy();
        this.scheduleClose(1009, "message_too_big", true);
        return null;
      }
      payloadLen = Number(bigLen);
      offset += 8;
    }

    if (payloadLen > this.maxIncomingMessageBytes) {
      this.socket.destroy();
      this.scheduleClose(1009, "message_too_big", true);
      return null;
    }

    if (buf.byteLength < offset + payloadLen) return null;

    // 독립 사본을 만들어 후속 recvBuffer 재배치와 겹치지 않게 한다.
    const payload = Buffer.from(buf.subarray(offset, offset + payloadLen));
    this.recvBuffer = buf.subarray(offset + payloadLen);
    return { fin, opcode, payload };
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    // 제어 프레임(Close 0x8, Ping 0x9, Pong 0xA)은 조각난 데이터 프레임 사이에도 끼어들 수 있다.
    if (opcode === 0x9) {
      // Ping -> 즉시 Pong 회신
      if (!this.socket.destroyed && !this.closeSent) {
        try {
          this.socket.write(encodeClientFrame(0xA, payload));
        } catch {
          // ignore
        }
      }
      return;
    }
    if (opcode === 0xA) {
      // Pong 무시
      return;
    }
    if (opcode === 0x8) {
      const { code, reason } = parseClosePayload(payload);
      if (!this.closeSent && !this.socket.destroyed) {
        this.closeSent = true;
        try {
          this.socket.write(encodeClientFrame(0x8, encodeClosePayload(code, reason)));
        } catch {
          // ignore
        }
        this.socket.end();
      }
      this.scheduleClose(code, reason, false);
      return;
    }

    // 데이터 프레임(0x1 텍스트, 0x2 바이너리, 0x0 연속)
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        this.enqueueMessage(opcode, payload);
        return;
      }
      this.fragOpcode = opcode;
      this.fragChunks = [payload];
      this.fragBytes = payload.byteLength;
      return;
    }
    if (opcode === 0x0 && this.fragOpcode !== null) {
      this.fragBytes += payload.byteLength;
      if (this.fragBytes > this.maxIncomingMessageBytes) {
        this.socket.destroy();
        this.scheduleClose(1009, "message_too_big", true);
        return;
      }
      this.fragChunks.push(payload);
      if (fin) {
        const merged = Buffer.concat(this.fragChunks);
        const messageOpcode = this.fragOpcode;
        this.fragOpcode = null;
        this.fragChunks = [];
        this.fragBytes = 0;
        this.enqueueMessage(messageOpcode, merged);
      }
    }
  }

  private enqueueMessage(opcode: number, payload: Buffer): void {
    const byteLength = payload.byteLength;
    const data: string | Uint8Array = opcode === 0x1
      ? payload.toString("utf8")
      : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
    this.pendingDelivery.push({ data, byteLength });
    this.drainPendingDelivery();
  }

  private drainPendingDelivery(): void {
    while (!this.disposed && this.pendingDelivery.length > 0 && this.availableCreditBytes > 0) {
      const next = this.pendingDelivery.shift()!;
      const charge = Math.max(1, next.byteLength);
      this.availableCreditBytes -= charge;
      this.emitMessage({
        socketId: this.socketId,
        data: next.data,
        byteLength: next.byteLength,
      });
    }
    if (!this.disposed && (this.availableCreditBytes <= 0 || this.pendingDelivery.length > 0)) {
      // 크레딧 상한에 닿으면 상류 TCP 소켓 읽기를 즉시 멈춘다(역압).
      this.socket.pause();
    }
    if (!this.disposed && this.pendingDelivery.length === 0 && this.pendingClose !== null) {
      const ev = this.pendingClose;
      this.pendingClose = null;
      this.finishClosed(ev.code, ev.reason, ev.hadError);
    }
  }

  private scheduleClose(code: number, reason: string, hadError: boolean): void {
    if (this.closedEmitted || this.pendingClose !== null) return;
    if (this.pendingDelivery.length === 0) {
      this.finishClosed(code, reason, hadError);
      return;
    }
    // 아직 크레딧 대기 중인 프레임이 있으면 프레임들을 먼저 순서대로 전달한 뒤 닫힘을 알린다.
    this.pendingClose = { code, reason, hadError };
  }

  private finishClosed(code: number, reason: string, hadError: boolean): void {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.disposed = true;
    this.onFinalized();
    this.emitClosed({
      socketId: this.socketId,
      code,
      reason,
      ...(hadError ? { hadError: true } : {}),
    });
  }
}

export function createConnectionSocketRelay(deps: ConnectionSocketRelayDeps): ConnectionSocketRelay {
  const { registry } = deps;
  const initialCreditBytes = deps.initialCreditBytes ?? DEFAULT_INITIAL_CREDIT_BYTES;
  const maxOutgoingFrameBytes = deps.maxOutgoingFrameBytes ?? DEFAULT_MAX_OUTGOING_FRAME_BYTES;
  const maxIncomingMessageBytes = deps.maxIncomingMessageBytes ?? DEFAULT_MAX_INCOMING_MESSAGE_BYTES;
  const maxOpenSockets = deps.maxOpenSockets ?? DEFAULT_MAX_OPEN_SOCKETS;
  const ticketTimeoutMs = deps.ticketTimeoutMs ?? DEFAULT_TICKET_TIMEOUT_MS;
  const upgradeTimeoutMs = deps.upgradeTimeoutMs ?? DEFAULT_UPGRADE_TIMEOUT_MS;

  const sessions = new Map<string, RelayedWebSocketSession>();
  let nextSocketSeq = 0;
  let disposed = false;

  const socketOpen = async (input: SocketOpenRequest, ownerSender: unknown): Promise<SocketOpenResult> => {
    if (disposed) {
      return { ok: false, kind: "unreachable", code: "disposed" };
    }
    if (input.kind !== "terminal" && input.kind !== "chat") {
      return { ok: false, kind: "refused", code: "invalid_socket_kind" };
    }
    if (sessions.size >= maxOpenSockets) {
      return { ok: false, kind: "unreachable", code: "busy" };
    }

    const connection = registry.get(input.id);
    if (!connection) {
      return { ok: false, kind: "unreachable", code: "unknown_connection" };
    }
    if (!connection.approved) {
      // 계약 7.2·사령관 판단: 지문 불일치/미승인은 unauthorized로 내려 1회 계약 조회 → pairing-needed를 유도한다.
      return { ok: false, kind: "unreachable", code: "unauthorized" };
    }
    if (connection.closed) {
      return { ok: false, kind: "unreachable", code: "closed" };
    }
    if (!connection.origin) {
      return { ok: false, kind: "unreachable", code: "unreachable" };
    }

    const isRemote = connection.requiresJoin;
    if (isRemote) {
      if (!isRemoteConsoleOrigin(connection.origin) || !connection.fingerprint) {
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
    } else if (!isLoopbackConsoleOrigin(connection.origin)) {
      return { ok: false, kind: "unreachable", code: "unauthorized" };
    }

    const bodyFields = filterTicketFields(input.kind, input.fields);
    if (!bodyFields) {
      return { ok: false, kind: "refused", code: "invalid_fields" };
    }

    const creds = registry.snapshotRequestCredentials(connection.id);
    if (!creds) {
      return { ok: false, kind: "unreachable", code: "unknown_connection" };
    }

    const ticketHeaders: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (isRemote && creds.cookieHeader) {
      ticketHeaders.Cookie = creds.cookieHeader;
    }
    if (!isRemote && connection.managedKey !== null && deps.getManagedAuth) {
      const auth = await deps.getManagedAuth(connection);
      if (auth && auth.token.length > 0) {
        ticketHeaders.Authorization = `Bearer ${auth.token}`;
      }
    }

    const ticketPath = input.kind === "terminal" ? TERMINAL_TICKET_PATH : CHAT_TICKET_PATH;

    let ticketRes;
    let ticketBody: Buffer;
    try {
      ticketRes = await executePinnedHttpRequest({
        origin: connection.origin,
        expectedFingerprint: isRemote ? connection.fingerprint : null,
        method: "POST",
        pathWithSearch: ticketPath,
        headers: ticketHeaders,
        body: JSON.stringify(bodyFields),
        agent: false,
        timeoutMs: ticketTimeoutMs,
      });
      ticketBody = await readIncomingBodyCapped(ticketRes.stream, MAX_TICKET_RESPONSE_BYTES);
    } catch (error: unknown) {
      if (error instanceof RelayPinMismatchError) {
        deps.log?.(`socket-relay ticket pin mismatch id=${connection.id}`);
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
      return { ok: false, kind: "unreachable", code: null };
    }

    if (isRemote && ticketRes.setCookies.length > 0) {
      await registry.applyRelaySetCookies(connection.id, creds.cookieGeneration, ticketRes.setCookies);
    }

    const payload = parseJsonRecord(ticketBody);

    if (ticketRes.status < 200 || ticketRes.status >= 300) {
      if (ticketRes.status === 401) {
        const reason = typeof payload?.reason === "string" && payload.reason.trim().length > 0
          ? payload.reason.trim()
          : null;
        if (isRemote && reason !== null) {
          registry.markClosed(connection.id);
          closeForConnection(connection.id);
        }
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
      const errorCode = typeof payload?.error === "string" && payload.error.length > 0
        ? payload.error
        : `http_${ticketRes.status}`;
      if (ticketRes.status === 503 || ticketRes.status === 429 || ticketRes.status >= 500) {
        return { ok: false, kind: "unreachable", code: errorCode };
      }
      return { ok: false, kind: "refused", code: errorCode };
    }

    const ticket = typeof payload?.ticket === "string" && payload.ticket.length > 0 ? payload.ticket : null;
    if (!ticket) {
      return { ok: false, kind: "unreachable", code: "invalid_ticket" };
    }

    // 계약 7.2절: grant에서는 ticket과 ttlMs를 반드시 뺀다(표와 주소는 메인을 떠나지 않는다).
    const grant: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(payload!)) {
      if (key === "ticket" || key === "ttlMs") continue;
      if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) {
        grant[key] = value;
      }
    }

    // 업그레이드 직전 최신 쿠키(티켓 응답에서 갱신됐을 수 있음)와 연결 상태 재확인
    const freshConn = registry.get(connection.id);
    if (!freshConn || !freshConn.approved || freshConn.closed || !freshConn.origin) {
      return { ok: false, kind: "unreachable", code: freshConn?.closed ? "closed" : "unauthorized" };
    }
    const freshCreds = registry.snapshotRequestCredentials(connection.id);

    let upgraded: UpgradedWebSocket;
    try {
      upgraded = await openPinnedWebSocketUpgrade({
        origin: freshConn.origin,
        expectedFingerprint: isRemote ? freshConn.fingerprint : null,
        pathWithQuery: `${TERMINAL_WS_PATH}?ticket=${encodeURIComponent(ticket)}`,
        cookieHeader: isRemote ? (freshCreds?.cookieHeader ?? null) : null,
        timeoutMs: upgradeTimeoutMs,
      });
    } catch (error: unknown) {
      if (error instanceof RelayPinMismatchError) {
        deps.log?.(`socket-relay ws upgrade pin mismatch id=${connection.id}`);
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
      const msg = error instanceof Error ? error.message : "";
      if (msg === "unauthorized") {
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
      return { ok: false, kind: "unreachable", code: null };
    }

    if (disposed || sessions.size >= maxOpenSockets) {
      upgraded.socket.destroy();
      return { ok: false, kind: "unreachable", code: "busy" };
    }

    const socketId = `sock-${++nextSocketSeq}-${crypto.randomBytes(8).toString("hex")}`;
    const session = new RelayedWebSocketSession({
      socketId,
      connectionId: connection.id,
      ownerSender,
      socket: upgraded.socket,
      initialCreditBytes,
      maxOutgoingFrameBytes,
      maxIncomingMessageBytes,
      emitMessage: (ev) => deps.emitMessage(ownerSender, ev),
      emitClosed: (ev) => deps.emitClosed(ownerSender, ev),
      onFinalized: () => {
        if (sessions.get(socketId) === session) {
          sessions.delete(socketId);
        }
      },
    });
    sessions.set(socketId, session);

    // socketOpen 응답이 먼저 나간 직후 상류 읽기(및 101 패킷의 head 프레임)를 시작한다.
    queueMicrotask(() => {
      session.start(upgraded.head);
    });

    return { ok: true, socketId, grant };
  };

  const socketSend = (socketId: string, data: string | Uint8Array, ownerSender: unknown): { readonly ok: boolean } => {
    const session = sessions.get(socketId);
    if (!session || session.ownerSender !== ownerSender) {
      return { ok: false };
    }
    return { ok: session.send(data) };
  };

  const socketAck = (socketId: string, bytes: number, ownerSender: unknown): { readonly ok: true } => {
    const session = sessions.get(socketId);
    if (session && session.ownerSender === ownerSender) {
      session.ack(bytes);
    }
    return { ok: true };
  };

  const socketClose = (
    socketId: string,
    code: number | undefined,
    reason: string | undefined,
    ownerSender: unknown,
  ): { readonly ok: true } => {
    const session = sessions.get(socketId);
    if (session && session.ownerSender === ownerSender) {
      session.close(code, reason);
    }
    return { ok: true };
  };

  const closeForConnection = (connectionId: string): void => {
    for (const session of [...sessions.values()]) {
      if (session.connectionId === connectionId) {
        session.forceDestroy(1001, "connection_closed");
      }
    }
  };

  const closeForSender = (ownerSender: unknown): void => {
    for (const session of [...sessions.values()]) {
      if (session.ownerSender === ownerSender) {
        session.forceDestroy(1001, "document_disposed");
      }
    }
  };

  return {
    socketOpen,
    socketSend,
    socketAck,
    socketClose,
    closeForConnection,
    closeForSender,
    activeSocketCount: () => sessions.size,
    dispose() {
      disposed = true;
      for (const session of [...sessions.values()]) {
        session.forceDestroy(1001, "relay_disposed");
      }
      sessions.clear();
    },
  };
}
