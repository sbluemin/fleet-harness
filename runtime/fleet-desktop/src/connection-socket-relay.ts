import crypto from "node:crypto";
import type http from "node:http";
import type tls from "node:tls";

import WebSocket, { type RawData } from "ws";

import {
  RelayPinMismatchError,
  connectPinnedTlsSocket,
  executePinnedHttpRequest,
  readIncomingBodyCapped,
} from "./connection-relay.js";
import type { ConnectionRegistry } from "./connection-registry.js";
import { isLoopbackConsoleOrigin, isRemoteConsoleOrigin } from "./console-links.js";

/**
 * Desktop 메인 프로세스 터미널·채팅 WebSocket 중계 (`src/connection-socket-relay.ts`).
 *
 * WebSocket 라이브러리 선정(`ws`):
 * - `fleet-core`와 같은 `ws` 라이브러리를 사용해 터미널 입력 경로에서 수제 RFC 6455 구현이
 *   떠안아야 할 규약 모서리(마스킹, 125바이트 초과 제어 프레임, RSV1~3 비트, 조각 사이 제어 프레임,
 *   UTF-8 검증, 조각 합계 `maxPayload` 상한, 닫힘 핸드셰이크)를 검증된 구현에 맡긴다.
 * - 원격 HTTPS는 `connectPinnedTlsSocket`으로 TLS 핸드셰이크 직후 SHA-256 지문을 직접 대조해
 *   검증이 끝난 소켓만 `ws`의 `createConnection`에 넘긴다. 지문이 어긋나면 `new WebSocket`을
 *   열기 전에 소켓을 파괴하므로 상류 서버로 HTTP/WS 바이트가 단 1바이트도 전송되지 않는다.
 * - 흐름 제어는 송신 크레딧 창(`initialCreditBytes`, 기본 256 KiB)이 바닥나면 `ws.pause()`로
 *   소켓 읽기를 멈추고 문서의 `socketAck({ socketId, bytes })`로 보충되면 `ws.resume()`한다.
 * - 문서(렌더러)는 서버 출처·소켓 URL·1회용 티켓을 절대 받지 못하며, 티켓 응답의 `ticket`·`ttlMs`를
 *   제거한 `grant`만 받는다.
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
  readonly emitMessage: (ownerSender: unknown, event: SocketMessagePush) => void;
  readonly emitClosed: (ownerSender: unknown, event: SocketClosedPush) => void;
  /** 소켓당 초기 수신 크레딧 창(기본값 256 KiB). */
  readonly initialCreditBytes?: number;
  /** 단일 발신 프레임 최대 바이트(기본값 256 KiB). */
  readonly maxOutgoingFrameBytes?: number;
  /** 단일 수신 메시지(조각 합계 포함) 최대 바이트(기본값 4 MiB). */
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
const WS_CLOSE_HANDSHAKE_TIMEOUT_MS = 1_000;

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

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function sanitizeClientCloseCode(code: number | undefined): number {
  if (code === undefined) return 1000;
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000;
}

function mapWsErrorToClose(err: unknown): { readonly code: number; readonly reason: string } {
  const errCode = typeof (err as { readonly code?: unknown })?.code === "string"
    ? (err as { readonly code: string }).code
    : "";
  if (errCode === "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" || errCode === "WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH") {
    return { code: 1009, reason: "message_too_big" };
  }
  if (errCode === "WS_ERR_INVALID_UTF8") {
    return { code: 1007, reason: "invalid_utf8" };
  }
  if (errCode === "WS_ERR_TOO_MANY_BUFFERED_PARTS") {
    return { code: 1008, reason: "policy_violation" };
  }
  if (errCode.startsWith("WS_ERR_")) {
    return { code: 1002, reason: "protocol_error" };
  }
  return { code: 1006, reason: "" };
}

interface PendingIncomingMessage {
  readonly data: string | Uint8Array;
  readonly byteLength: number;
}

interface OpenedWebSocket {
  readonly ws: WebSocket;
  readonly earlyMessages: PendingIncomingMessage[];
  readonly earlyClose: { readonly code: number; readonly reason: string; readonly hadError: boolean } | null;
}

/**
 * `ws` 클라이언트로 상류 WebSocket을 연다.
 * - 원격 HTTPS는 먼저 `connectPinnedTlsSocket`으로 인증서 SHA-256 지문을 검증한 뒤에만
 *   그 소켓을 `ws`의 `createConnection`으로 넘긴다(지문 불일치 시 HTTP/WS 바이트 0바이트 전송).
 * - `perMessageDeflate: false`로 RSV1~3 비트를 엄격히 차단하고, `maxPayload`로 조각 합계 크기를 제한한다.
 * - `"open"` 직후 즉시 `ws.pause()`를 걸어 `socketOpen` 응답이 문서로 돌아가기 전 도착한 초기 프레임을
 *   순서대로 보관한다.
 */
async function openPinnedWebSocket(params: {
  readonly origin: string;
  readonly expectedFingerprint: string | null;
  readonly pathWithQuery: string;
  readonly cookieHeader: string | null;
  readonly maxIncomingMessageBytes: number;
  readonly timeoutMs: number;
}): Promise<OpenedWebSocket> {
  const parsed = new URL(params.origin);
  const isHttps = parsed.protocol === "https:";
  const hostname = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  const port = parsed.port === "" ? (isHttps ? 443 : 80) : Number(parsed.port);

  // 원격 HTTPS는 반드시 `ws` 인스턴스 생성 전에 지문 고정 TLS 핸드셰이크를 끝낸다.
  let preVerifiedTlsSocket: tls.TLSSocket | null = null;
  if (isHttps) {
    if (!params.expectedFingerprint) {
      throw new RelayPinMismatchError();
    }
    preVerifiedTlsSocket = await connectPinnedTlsSocket(hostname, port, params.expectedFingerprint, {
      timeoutMs: params.timeoutMs,
    });
    preVerifiedTlsSocket.setNoDelay(true);
  }

  const wsUrl = `${isHttps ? "wss:" : "ws:"}//${parsed.host}${params.pathWithQuery}`;
  const headers: Record<string, string> = {
    "Sec-Fetch-Site": "same-origin",
  };
  if (params.cookieHeader) {
    headers.Cookie = params.cookieHeader;
  }

  return new Promise<OpenedWebSocket>((resolve, reject) => {
    let settled = false;
    let opened = false;
    const earlyMessages: PendingIncomingMessage[] = [];
    let earlyClose: { readonly code: number; readonly reason: string; readonly hadError: boolean } | null = null;

    const ws = new WebSocket(wsUrl, {
      origin: parsed.origin,
      headers,
      maxPayload: params.maxIncomingMessageBytes,
      perMessageDeflate: false,
      followRedirects: false,
      handshakeTimeout: params.timeoutMs,
      ...(preVerifiedTlsSocket
        ? {
          // 이미 지문 대조가 끝난 TLS 소켓을 ws에 넘긴다.
          createConnection: () => preVerifiedTlsSocket!,
        }
        : {}),
    });

    const failBeforeOpen = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanupPreOpen();
      try {
        ws.terminate();
      } catch {
        // ignore
      }
      if (preVerifiedTlsSocket && !preVerifiedTlsSocket.destroyed) {
        preVerifiedTlsSocket.destroy();
      }
      reject(err);
    };

    const onUnexpectedResponse = (_req: http.ClientRequest, res: http.IncomingMessage): void => {
      const statusCode = res.statusCode ?? 0;
      res.resume();
      failBeforeOpen(new Error(statusCode === 401 ? "unauthorized" : `ws_upgrade_status_${statusCode}`));
    };

    const onEarlyMessage = (raw: RawData, isBinary: boolean): void => {
      const buf = rawDataToBuffer(raw);
      if (isBinary) {
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        earlyMessages.push({ data: copy, byteLength: copy.byteLength });
      } else {
        const text = buf.toString("utf8");
        earlyMessages.push({ data: text, byteLength: Buffer.byteLength(text, "utf8") });
      }
    };

    const onError = (err: Error): void => {
      if (!opened) {
        failBeforeOpen(err);
        return;
      }
      if (earlyClose === null) {
        const mapped = mapWsErrorToClose(err);
        earlyClose = { code: mapped.code, reason: mapped.reason, hadError: true };
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    };

    const onClose = (code: number, reasonBuf: Buffer): void => {
      if (!opened) {
        failBeforeOpen(new Error("ws_upgrade_closed"));
        return;
      }
      if (earlyClose === null) {
        earlyClose = { code, reason: reasonBuf.toString("utf8"), hadError: false };
      }
    };

    const onOpen = (): void => {
      opened = true;
      // socketOpen 응답이 먼저 문서로 돌아가도록 열리자마자 상류 소켓 읽기를 잠깐 멈춘다.
      ws.pause();
      if (settled) return;
      settled = true;
      ws.removeListener("unexpected-response", onUnexpectedResponse);
      ws.removeListener("open", onOpen);
      // early 리스너는 RelayedWebSocketSession 생성자에서 인계될 때까지 그대로 둔다(동일 틱 내).
      ws.removeListener("message", onEarlyMessage);
      ws.removeListener("error", onError);
      ws.removeListener("close", onClose);
      resolve({ ws, earlyMessages, earlyClose });
    };

    const cleanupPreOpen = (): void => {
      ws.removeListener("open", onOpen);
      ws.removeListener("unexpected-response", onUnexpectedResponse);
      ws.removeListener("message", onEarlyMessage);
      ws.removeListener("error", onError);
      ws.removeListener("close", onClose);
    };

    ws.once("open", onOpen);
    ws.once("unexpected-response", onUnexpectedResponse);
    ws.on("message", onEarlyMessage);
    ws.on("error", onError);
    ws.on("close", onClose);
  });
}

class RelayedWebSocketSession {
  readonly socketId: string;
  readonly connectionId: string;
  readonly ownerSender: unknown;

  private readonly ws: WebSocket;
  private readonly maxCreditBytes: number;
  private readonly maxOutgoingFrameBytes: number;
  private readonly emitMessage: (event: SocketMessagePush) => void;
  private readonly emitClosed: (event: SocketClosedPush) => void;
  private readonly onFinalized: () => void;

  private availableCreditBytes: number;
  private readonly pendingDelivery: PendingIncomingMessage[] = [];
  private pendingClose: { readonly code: number; readonly reason: string; readonly hadError: boolean } | null = null;
  private started = false;
  private closeSent = false;
  private closedEmitted = false;
  private disposed = false;

  constructor(params: {
    readonly socketId: string;
    readonly connectionId: string;
    readonly ownerSender: unknown;
    readonly opened: OpenedWebSocket;
    readonly initialCreditBytes: number;
    readonly maxOutgoingFrameBytes: number;
    readonly emitMessage: (event: SocketMessagePush) => void;
    readonly emitClosed: (event: SocketClosedPush) => void;
    readonly onFinalized: () => void;
  }) {
    this.socketId = params.socketId;
    this.connectionId = params.connectionId;
    this.ownerSender = params.ownerSender;
    this.ws = params.opened.ws;
    this.maxCreditBytes = Math.max(1, params.initialCreditBytes);
    this.availableCreditBytes = this.maxCreditBytes;
    this.maxOutgoingFrameBytes = params.maxOutgoingFrameBytes;
    this.emitMessage = params.emitMessage;
    this.emitClosed = params.emitClosed;
    this.onFinalized = params.onFinalized;

    if (params.opened.earlyMessages.length > 0) {
      this.pendingDelivery.push(...params.opened.earlyMessages);
    }
    if (params.opened.earlyClose !== null) {
      this.pendingClose = params.opened.earlyClose;
    }

    this.ws.on("message", (raw: RawData, isBinary: boolean) => {
      if (this.disposed) return;
      const buf = rawDataToBuffer(raw);
      if (isBinary) {
        const copy = new Uint8Array(buf.byteLength);
        copy.set(buf);
        this.enqueueMessage(copy, copy.byteLength);
      } else {
        const text = buf.toString("utf8");
        this.enqueueMessage(text, Buffer.byteLength(text, "utf8"));
      }
    });

    this.ws.on("error", (err: Error) => {
      if (this.disposed) return;
      const mapped = mapWsErrorToClose(err);
      // ws가 이미 1002/1007/1008/1009 닫힘 프레임을 써 보낸 직후이므로,
      // 규약 위반 서버의 응답을 기다리며 매달리지 않도록 즉시 소켓을 종료한다.
      try {
        this.ws.terminate();
      } catch {
        // ignore
      }
      this.scheduleClose(mapped.code, mapped.reason, true);
    });

    this.ws.on("close", (code: number, reasonBuf: Buffer) => {
      if (this.disposed) return;
      this.scheduleClose(code, reasonBuf.toString("utf8"), false);
    });
  }

  start(): void {
    if (this.disposed || this.started) return;
    this.started = true;
    this.drainPendingDelivery();
    if (!this.disposed && !this.pendingClose && this.pendingDelivery.length === 0 && this.availableCreditBytes > 0) {
      this.ws.resume();
    }
  }

  send(data: string | Uint8Array): boolean {
    if (this.disposed || this.closeSent || this.ws.readyState !== WebSocket.OPEN) return false;
    const isText = typeof data === "string";
    const byteLength = isText ? Buffer.byteLength(data, "utf8") : data.byteLength;
    if (byteLength > this.maxOutgoingFrameBytes) {
      return false;
    }
    try {
      this.ws.send(data, { binary: !isText });
      return true;
    } catch {
      return false;
    }
  }

  ack(bytes: number): void {
    if (this.disposed || !Number.isSafeInteger(bytes) || bytes <= 0) return;
    this.availableCreditBytes = Math.min(this.maxCreditBytes, this.availableCreditBytes + bytes);
    if (!this.started) return;
    this.drainPendingDelivery();
    if (!this.disposed && !this.pendingClose && this.pendingDelivery.length === 0 && this.availableCreditBytes > 0) {
      this.ws.resume();
    }
  }

  close(code?: number, reason?: string): void {
    if (this.disposed) return;
    const finalCode = sanitizeClientCloseCode(code);
    const finalReason = reason ?? "";
    if (!this.closeSent && this.ws.readyState === WebSocket.OPEN) {
      this.closeSent = true;
      try {
        if (code === undefined && reason === undefined) {
          this.ws.close();
        } else {
          this.ws.close(finalCode, finalReason.slice(0, 123));
        }
      } catch {
        try {
          this.ws.terminate();
        } catch {
          // ignore
        }
      }
      const timer = setTimeout(() => {
        if (this.ws.readyState !== WebSocket.CLOSED) {
          try {
            this.ws.terminate();
          } catch {
            // ignore
          }
        }
      }, WS_CLOSE_HANDSHAKE_TIMEOUT_MS);
      timer.unref?.();
    }
    // 명시적 닫기는 남은 대기 프레임을 버리고 즉시 정리한다.
    this.pendingDelivery.length = 0;
    this.finishClosed(finalCode, finalReason, false);
  }

  forceDestroy(code = 1001, reason = "connection_closed"): void {
    if (this.disposed) return;
    this.pendingDelivery.length = 0;
    if (!this.closeSent && this.ws.readyState === WebSocket.OPEN) {
      this.closeSent = true;
      try {
        this.ws.close(sanitizeClientCloseCode(code), reason.slice(0, 123));
      } catch {
        // ignore
      }
    }
    try {
      this.ws.terminate();
    } catch {
      // ignore
    }
    this.finishClosed(code, reason, false);
  }

  private enqueueMessage(data: string | Uint8Array, byteLength: number): void {
    if (this.disposed) return;
    this.pendingDelivery.push({ data, byteLength });
    if (!this.started) {
      this.ws.pause();
      return;
    }
    this.drainPendingDelivery();
  }

  private drainPendingDelivery(): void {
    while (!this.disposed && this.pendingDelivery.length > 0) {
      const next = this.pendingDelivery[0]!;
      const cost = Math.max(1, next.byteLength);
      if (this.availableCreditBytes <= 0) {
        this.ws.pause();
        return;
      }
      this.pendingDelivery.shift();
      this.availableCreditBytes -= cost;
      this.emitMessage({
        socketId: this.socketId,
        data: next.data,
        byteLength: next.byteLength,
      });
      if (this.availableCreditBytes <= 0) {
        this.ws.pause();
        return;
      }
    }
    if (!this.disposed && this.pendingDelivery.length === 0 && this.pendingClose !== null) {
      const closeInfo = this.pendingClose;
      this.pendingClose = null;
      this.finishClosed(closeInfo.code, closeInfo.reason, closeInfo.hadError);
    }
  }

  private scheduleClose(code: number, reason: string, hadError: boolean): void {
    if (this.disposed || this.closedEmitted) return;
    if (this.pendingClose === null) {
      this.pendingClose = { code, reason, hadError };
    }
    if (this.started && this.pendingDelivery.length === 0) {
      const closeInfo = this.pendingClose;
      this.pendingClose = null;
      this.finishClosed(closeInfo.code, closeInfo.reason, closeInfo.hadError);
    }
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
    if (sessions.size >= maxOpenSockets) {
      return { ok: false, kind: "unreachable", code: "busy" };
    }

    const connection = registry.get(input.id);
    if (!connection) {
      return { ok: false, kind: "unreachable", code: "unknown_connection" };
    }
    if (!connection.approved) {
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

    // 두 티켓 경로(`/api/v1/standalone-cli/ticket`, `/api/v1/agent/ticket`) 모두 core에서
    // `isTerminalAuthorized(req)`(`server.ts` 2329~2334행 -> `isAllowedTerminalOrigin`: 리스너 Origin 일치)만
    // 검사하며 관리 락 토큰(`isLockAuthorized`)을 요구하지 않는다. 따라서 문서발 소켓 티켓 요청에도
    // 락 토큰을 싣지 않고 `Sec-Fetch-Site: same-origin` + 대상 리스너 `Origin`(원격은 쿠키)만 보낸다.
    const ticketHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
    };
    if (isRemote && creds.cookieHeader) {
      ticketHeaders.Cookie = creds.cookieHeader;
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

    let openedWs: OpenedWebSocket;
    try {
      openedWs = await openPinnedWebSocket({
        origin: freshConn.origin,
        expectedFingerprint: isRemote ? freshConn.fingerprint : null,
        pathWithQuery: `${TERMINAL_WS_PATH}?ticket=${encodeURIComponent(ticket)}`,
        cookieHeader: isRemote ? (freshCreds?.cookieHeader ?? null) : null,
        maxIncomingMessageBytes,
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
      try {
        openedWs.ws.terminate();
      } catch {
        // ignore
      }
      return { ok: false, kind: "unreachable", code: "busy" };
    }

    const socketId = `sock-${++nextSocketSeq}-${crypto.randomBytes(8).toString("hex")}`;
    const session = new RelayedWebSocketSession({
      socketId,
      connectionId: connection.id,
      ownerSender,
      opened: openedWs,
      initialCreditBytes,
      maxOutgoingFrameBytes,
      emitMessage: (ev) => deps.emitMessage(ownerSender, ev),
      emitClosed: (ev) => deps.emitClosed(ownerSender, ev),
      onFinalized: () => {
        if (sessions.get(socketId) === session) {
          sessions.delete(socketId);
        }
      },
    });
    sessions.set(socketId, session);

    // socketOpen 응답이 먼저 나간 직후 상류 읽기(및 101 직후 도착한 초기 프레임)를 시작한다.
    queueMicrotask(() => {
      session.start();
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
