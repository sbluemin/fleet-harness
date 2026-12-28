import crypto from "node:crypto";
import type http from "node:http";
import type tls from "node:tls";

import WebSocket, { type RawData } from "ws";

import { DESKTOP_SCREEN_PERMISSION_REPORT_AGENT, LOCAL_KEY_HEADER } from "@fleet-console/protocol/desktop";
import { machinePath } from "@fleet-console/protocol/remote/machines";
import {
  EVENTS_TICKET_PATH,
  EVENTS_WS_PATH,
} from "@fleet-console/protocol/foundation/events/contract";
import {
  PRESENCE_NEGOTIATION_HEADER,
  formatPresenceNegotiationHeader,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  REMOTE_STREAM_MAX_PACKET_BYTES,
  REMOTE_STREAM_PUBLISHER_WS_PATH,
  REMOTE_STREAM_VIEWER_TICKET_PATH,
  REMOTE_STREAM_VIEWER_WS_PATH,
} from "@fleet-console/protocol/foundation/remote-stream/contract";

import {
  RelayPinMismatchError,
  connectPinnedTlsSocket,
  executePinnedHttpRequest,
  readIncomingBodyCapped,
  type HomeRelayLifecycleEvent,
  type ManagedRelayLifecycleEvent,
} from "./connection-relay.js";
import { HOME_CONNECTION_ID, type ConnectionRegistry } from "./connection-registry.js";
import { isLoopbackConsoleOrigin, isRemoteConsoleOrigin } from "./console-links.js";

/**
 * Desktop 메인 프로세스 채팅 WebSocket 중계 (`src/connection-socket-relay.ts`).
 *
 * WebSocket 라이브러리 선정(`ws`):
 * - `fleet-core`와 같은 `ws` 라이브러리를 사용해 수제 RFC 6455 구현이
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

export type SocketRelayKind = "chat" | "remote-stream" | "events";

export interface SocketOpenRequest {
  readonly id: string;
  readonly kind: SocketRelayKind;
  readonly fields: Readonly<Record<string, string>>;
  /** A machine behind a paired server: the same ticket and socket, at the server's path for that machine. */
  readonly machine?: string;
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
  /** 소켓당 초기 수신 크레딧 창(기본값 1 MiB). */
  readonly initialCreditBytes?: number;
  /** 단일 발신 프레임 최대 바이트(기본값 256 KiB). */
  readonly maxOutgoingFrameBytes?: number;
  /** 단일 수신 메시지(조각 합계 포함) 최대 바이트(기본값 4 MiB). */
  readonly maxIncomingMessageBytes?: number;
  /**
   * 메인이 지정하는 뷰어 상류 `User-Agent`(Electron 환경에서는 기본값 `FleetDesktop Electron/<ver>`).
   * 코어의 `clientKindOf(req)` 판별을 유지하되, 메인 전용 보고 에이전트 문자열은 거부한다.
   */
  readonly userAgent?: string;
  /** 전체 동시 개방 소켓 상한(기본값 128). */
  readonly maxOpenSockets?: number;
  readonly ticketTimeoutMs?: number;
  readonly upgradeTimeoutMs?: number;
  /** 집 서버(`home`) `events` WebSocket 개방·예기치 않은 단절을 메인에 알린다. */
  readonly onHomeRelayEvent?: (event: HomeRelayLifecycleEvent) => void;
  /** 관리 루프백 연결(예: WSL) `events` WebSocket 개방·예기치 않은 단절을 메인에 알린다. */
  readonly onManagedRelayEvent?: (event: ManagedRelayLifecycleEvent) => void;
  readonly log?: (message: string) => void;
}

export interface ConnectionSocketRelay {
  socketOpen(input: SocketOpenRequest, ownerSender: unknown): Promise<SocketOpenResult>;
  socketSend(socketId: string, data: string | Uint8Array, ownerSender: unknown, requiredKind?: SocketRelayKind): { readonly ok: boolean };
  socketAck(socketId: string, bytes: number, ownerSender: unknown): { readonly ok: true };
  socketClose(socketId: string, code: number | undefined, reason: string | undefined, ownerSender: unknown): { readonly ok: true };
  closeForConnection(connectionId: string): void;
  closeForSender(ownerSender: unknown): void;
  activeSocketCount(): number;
  dispose(): void;
}

const CHAT_TICKET_PATH = "/api/v1/agent/ticket";
const CHAT_WS_PATH = "/api/v1/agent/ws";

/** 계약 7.2절 허용 채팅 티켓 요청 필드 목록. `remote-stream` 티켓은 빈 객체 `{}`만 허용한다. */
const CHAT_TICKET_ALLOWED_FIELDS = new Set(["objectiveId"]);

const DEFAULT_INITIAL_CREDIT_BYTES = 1024 * 1024;
const DEFAULT_MAX_OUTGOING_FRAME_BYTES = 256 * 1024;
const DEFAULT_MAX_INCOMING_MESSAGE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_OPEN_SOCKETS = 128;
const DEFAULT_TICKET_TIMEOUT_MS = 10_000;
const DEFAULT_UPGRADE_TIMEOUT_MS = 10_000;
const MAX_TICKET_RESPONSE_BYTES = 64 * 1024;
const WS_CLOSE_HANDSHAKE_TIMEOUT_MS = 1_000;

function resolveSocketUserAgent(explicit?: string): string | null {
  const raw = typeof explicit === "string" && explicit.trim().length > 0 && !/[\r\n]/u.test(explicit)
    ? explicit.trim()
    : typeof process.versions.electron === "string" && process.versions.electron.length > 0
      ? `FleetDesktop Electron/${process.versions.electron}`
      : null;
  return raw !== null && raw !== DESKTOP_SCREEN_PERMISSION_REPORT_AGENT ? raw : null;
}

function buildViewerWebSocketHeaders(
  extraHeaders: Readonly<Record<string, string>> | undefined,
  cookieHeader: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      if (key.toLowerCase() === "sec-fetch-site") continue;
      headers[key] = value;
    }
  }
  headers["Sec-Fetch-Site"] = "same-origin";
  if (cookieHeader) {
    headers.Cookie = cookieHeader;
  }
  return headers;
}

function buildNativeManagedWebSocketHeaders(
  extraHeaders: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (extraHeaders) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      const lower = key.toLowerCase();
      // 관리 Main의 네이티브 루프백 발행 요청은 브라우저 발신 `Sec-Fetch-Site`와 원격 쿠키를 싣지 않는다
      // (`shellPublishHeaders` / `browserJsonHeaders` + `managedBrowserHeaders` 경로와 일치).
      if (lower === "sec-fetch-site" || lower === "cookie") continue;
      headers[key] = value;
    }
  }
  return headers;
}

function filterTicketFields(
  kind: SocketRelayKind,
  rawFields: Readonly<Record<string, string>>,
): Record<string, string> | null {
  if (kind === "chat") {
    const filtered: Record<string, string> = {};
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
  if (kind === "remote-stream" || kind === "events") {
    // `remote-stream`·`events` 티켓은 빈 객체 `{}`만 허용한다.
    return Object.keys(rawFields).length === 0 ? {} : null;
  }
  return null;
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

export interface OpenedWebSocket {
  readonly ws: WebSocket;
  /** `RelayedWebSocketSession`이 자체 error 리스너를 붙인 뒤 호출해 영구 안전 리스너의 미부착 경고를 끈다. */
  markSessionAttached(): void;
}

/**
 * `ws` 클라이언트로 상류 WebSocket을 연다.
 * - 원격 HTTPS는 먼저 `connectPinnedTlsSocket`으로 인증서 SHA-256 지문을 검증한 뒤에만
 *   그 소켓을 `ws`의 `createConnection`으로 넘긴다(지문 불일치 시 HTTP/WS 바이트 0바이트 전송).
 * - `perMessageDeflate: false`로 RSV1~3 비트를 엄격히 차단하고, `maxPayload`로 조각 합계 크기를 제한한다.
 * - 생성 시점에 떼지 않는 영구 `"error"` 리스너를 붙여 `"open"` 직후~세션 부착 사이 또는
 *   `busy`/`disposed` 정리 경로에서 리스너 없는 EventEmitter error로 메인 프로세스가 죽지 않게 한다.
 * - `"open"` 직후 즉시 `ws.pause()`를 걸어 `socketOpen` 응답이 문서로 돌아간 뒤에 상류 읽기를 시작한다.
 */
export type PinnedWebSocketRequestProfile = "viewer" | "native-managed";

export async function openPinnedWebSocket(params: {
  readonly connectionId: string;
  readonly origin: string;
  readonly expectedFingerprint: string | null;
  readonly pathWithQuery: string;
  readonly cookieHeader: string | null;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  /**
   * `"viewer"`(기본): 채팅·뷰어 WS 업그레이드로 `Sec-Fetch-Site: same-origin`과 원격 쿠키를 전송한다.
   * `"native-managed"`: 관리 Main의 루프백 발행자 전용 업그레이드로, 네이티브 HTTP 경로와 같이
   * `Sec-Fetch-Site`·쿠키 없이 lock/owner 증명 헤더만 전송한다.
   */
  readonly requestProfile?: PinnedWebSocketRequestProfile;
  readonly maxIncomingMessageBytes: number;
  readonly timeoutMs: number;
  readonly log?: (message: string) => void;
}): Promise<OpenedWebSocket> {
  const requestProfile = params.requestProfile ?? "viewer";
  if (requestProfile === "native-managed" && !isLoopbackConsoleOrigin(params.origin)) {
    throw new Error("unauthorized");
  }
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
  const headers = requestProfile === "native-managed"
    ? buildNativeManagedWebSocketHeaders(params.extraHeaders)
    : buildViewerWebSocketHeaders(params.extraHeaders, params.cookieHeader);

  return new Promise<OpenedWebSocket>((resolve, reject) => {
    let settled = false;
    let opened = false;
    let sessionAttached = false;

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

    // 영구 error 리스너(절대 제거하지 않는다):
    // open~세션 부착 구간이나 busy/disposed 경로의 ws.terminate() 뒤 오류가 나도
    // 미처리 EventEmitter error로 메인 프로세스가 죽지 않게 막고, 세션이 없을 때만 연결 id로 한 줄 기록한다.
    ws.on("error", () => {
      if (!opened || sessionAttached) return;
      params.log?.(`socket-relay ws error without attached session id=${params.connectionId}`);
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

    const onErrorBeforeOpen = (err: Error): void => {
      if (!opened) {
        failBeforeOpen(err);
      }
    };

    const onCloseBeforeOpen = (): void => {
      if (!opened) {
        failBeforeOpen(new Error("ws_upgrade_closed"));
      }
    };

    const onOpen = (): void => {
      opened = true;
      // socketOpen 응답이 먼저 문서로 돌아가도록 열리자마자 상류 소켓 읽기를 잠깐 멈춘다.
      ws.pause();
      if (settled) return;
      settled = true;
      // 핸드셰이크 전용 리스너만 떼고, 영구 error 리스너는 유지한 채 호출자에게 넘긴다.
      cleanupPreOpen();
      resolve({
        ws,
        markSessionAttached() {
          sessionAttached = true;
        },
      });
    };

    const cleanupPreOpen = (): void => {
      ws.removeListener("open", onOpen);
      ws.removeListener("unexpected-response", onUnexpectedResponse);
      ws.removeListener("error", onErrorBeforeOpen);
      ws.removeListener("close", onCloseBeforeOpen);
    };

    ws.once("open", onOpen);
    ws.once("unexpected-response", onUnexpectedResponse);
    ws.on("error", onErrorBeforeOpen);
    ws.on("close", onCloseBeforeOpen);
  });
}

class RelayedWebSocketSession {
  readonly kind: SocketRelayKind;
  readonly socketId: string;
  readonly connectionId: string;
  readonly ownerSender: unknown;

  private readonly ws: WebSocket;
  private readonly maxCreditBytes: number;
  private readonly maxOutgoingFrameBytes: number;
  private readonly emitMessage: (event: SocketMessagePush) => void;
  private readonly emitClosed: (event: SocketClosedPush) => void;
  private readonly onFinalized: (unexpectedClose: boolean) => void;

  private availableCreditBytes: number;
  private readonly pendingDelivery: PendingIncomingMessage[] = [];
  private pendingClose: { readonly code: number; readonly reason: string; readonly hadError: boolean } | null = null;
  private started = false;
  private closeSent = false;
  private closedEmitted = false;
  private disposed = false;

  constructor(params: {
    readonly kind: SocketRelayKind;
    readonly socketId: string;
    readonly connectionId: string;
    readonly ownerSender: unknown;
    readonly opened: OpenedWebSocket;
    readonly initialCreditBytes: number;
    readonly maxOutgoingFrameBytes: number;
    readonly emitMessage: (event: SocketMessagePush) => void;
    readonly emitClosed: (event: SocketClosedPush) => void;
    readonly onFinalized: (unexpectedClose: boolean) => void;
  }) {
    this.kind = params.kind;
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

    params.opened.markSessionAttached();
  }

  start(): void {
    if (this.disposed || this.started) return;
    this.started = true;
    if (this.ws.readyState === WebSocket.CLOSED && !this.pendingClose) {
      this.scheduleClose(1006, "", true);
      return;
    }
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
    this.finishClosed(finalCode, finalReason, false, false);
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
    this.finishClosed(code, reason, false, false);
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
      this.finishClosed(closeInfo.code, closeInfo.reason, closeInfo.hadError, true);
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
      this.finishClosed(closeInfo.code, closeInfo.reason, closeInfo.hadError, true);
    }
  }

  private finishClosed(code: number, reason: string, hadError: boolean, unexpectedClose: boolean): void {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.disposed = true;
    this.onFinalized(unexpectedClose);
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
  const resolvedUserAgent = resolveSocketUserAgent(deps.userAgent);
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
    const isHomeEvents = input.kind === "events" && connection.id === HOME_CONNECTION_ID;
    const managedLoopbackKey =
      input.kind === "events" && connection.id !== HOME_CONNECTION_ID && !isRemote && connection.managedKey !== null
        ? connection.managedKey
        : null;
    if (isRemote) {
      if (!isRemoteConsoleOrigin(connection.origin) || !connection.fingerprint) {
        return { ok: false, kind: "unreachable", code: "unauthorized" };
      }
    } else if (!isLoopbackConsoleOrigin(connection.origin)) {
      return { ok: false, kind: "unreachable", code: "unauthorized" };
    }

    // This computer's own servers know no machines: those have connections of their own here.
    if (input.machine !== undefined && !isRemote) return { ok: false, kind: "refused", code: "invalid_fields" };
    const bodyFields = filterTicketFields(input.kind, input.fields);
    if (!bodyFields) {
      return { ok: false, kind: "refused", code: "invalid_fields" };
    }

    const creds = registry.snapshotRequestCredentials(connection.id);
    if (!creds) {
      return { ok: false, kind: "unreachable", code: "unknown_connection" };
    }

    // 채팅·뷰어 티켓 경로는 core에서 리스너 Origin 일치·세션 쿠키·UA(`clientKindOf`)를 검사하며
    // 관리 락 토큰(`isLockAuthorized`)을 요구하지 않는다. 따라서 문서발 소켓 티켓 요청에도
    // 락 토큰을 싣지 않고 `Sec-Fetch-Site: same-origin` + 대상 리스너 `Origin`(원격은 쿠키) + UA만 보낸다.
    const ticketHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "Sec-Fetch-Site": "same-origin",
      ...(resolvedUserAgent ? { "User-Agent": resolvedUserAgent } : {}),
    };
    if (isRemote && creds.cookieHeader) {
      ticketHeaders.Cookie = creds.cookieHeader;
    }
    if (!isRemote && creds.localKey) ticketHeaders[LOCAL_KEY_HEADER] = creds.localKey;
    if (input.kind === "events") {
      ticketHeaders[PRESENCE_NEGOTIATION_HEADER] = formatPresenceNegotiationHeader("desktop");
    }

    const ticketPath = input.kind === "remote-stream"
      ? REMOTE_STREAM_VIEWER_TICKET_PATH
      : input.kind === "events"
        ? EVENTS_TICKET_PATH
        : CHAT_TICKET_PATH;
    const wsPath = input.kind === "remote-stream"
      ? REMOTE_STREAM_VIEWER_WS_PATH
      : input.kind === "events"
        ? EVENTS_WS_PATH
        : CHAT_WS_PATH;
    const at = (path: string): string => input.machine === undefined ? path : machinePath(input.machine, path);
    const effectiveMaxIncomingBytes = input.kind === "remote-stream"
      ? Math.max(maxIncomingMessageBytes, REMOTE_STREAM_MAX_PACKET_BYTES)
      : maxIncomingMessageBytes;

    let ticketRes;
    let ticketBody: Buffer;
    try {
      ticketRes = await executePinnedHttpRequest({
        origin: connection.origin,
        expectedFingerprint: isRemote ? connection.fingerprint : null,
        method: "POST",
        pathWithSearch: at(ticketPath),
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
      if (!disposed) {
        if (isHomeEvents) {
          deps.onHomeRelayEvent?.({ kind: "disconnected", origin: connection.origin });
        } else if (managedLoopbackKey !== null) {
          deps.onManagedRelayEvent?.({
            kind: "disconnected",
            connectionId: connection.id,
            managedKey: managedLoopbackKey,
            origin: connection.origin,
          });
        }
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
        connectionId: connection.id,
        origin: freshConn.origin,
        expectedFingerprint: isRemote ? freshConn.fingerprint : null,
        pathWithQuery: `${at(wsPath)}?ticket=${encodeURIComponent(ticket)}`,
        cookieHeader: isRemote ? (freshCreds?.cookieHeader ?? null) : null,
        requestProfile: "viewer",
        extraHeaders: { ...(resolvedUserAgent ? { "User-Agent": resolvedUserAgent } : {}), ...(!isRemote && freshCreds?.localKey ? { [LOCAL_KEY_HEADER]: freshCreds.localKey } : {}) },
        maxIncomingMessageBytes: effectiveMaxIncomingBytes,
        timeoutMs: upgradeTimeoutMs,
        ...(deps.log ? { log: deps.log } : {}),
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
      if (!disposed) {
        if (isHomeEvents) {
          deps.onHomeRelayEvent?.({ kind: "disconnected", origin: freshConn.origin });
        } else if (managedLoopbackKey !== null) {
          deps.onManagedRelayEvent?.({
            kind: "disconnected",
            connectionId: connection.id,
            managedKey: managedLoopbackKey,
            origin: freshConn.origin,
          });
        }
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

    const targetOrigin = freshConn.origin;
    const socketId = `sock-${++nextSocketSeq}-${crypto.randomBytes(8).toString("hex")}`;
    const session = new RelayedWebSocketSession({
      kind: input.kind,
      socketId,
      connectionId: connection.id,
      ownerSender,
      opened: openedWs,
      initialCreditBytes,
      maxOutgoingFrameBytes,
      emitMessage: (ev) => deps.emitMessage(ownerSender, ev),
      emitClosed: (ev) => deps.emitClosed(ownerSender, ev),
      onFinalized: (unexpectedClose) => {
        if (sessions.get(socketId) === session) {
          sessions.delete(socketId);
        }
        if (unexpectedClose && !disposed) {
          if (isHomeEvents) {
            deps.onHomeRelayEvent?.({ kind: "disconnected", origin: targetOrigin });
          } else if (managedLoopbackKey !== null) {
            deps.onManagedRelayEvent?.({
              kind: "disconnected",
              connectionId: connection.id,
              managedKey: managedLoopbackKey,
              origin: targetOrigin,
            });
          }
        }
      },
    });
    sessions.set(socketId, session);

    if (isHomeEvents && !disposed) {
      deps.onHomeRelayEvent?.({ kind: "event-stream-opened", origin: targetOrigin });
    } else if (managedLoopbackKey !== null && !disposed) {
      deps.onManagedRelayEvent?.({
        kind: "event-stream-opened",
        connectionId: connection.id,
        managedKey: managedLoopbackKey,
        origin: targetOrigin,
      });
    }

    // socketOpen 응답이 먼저 나간 직후 상류 읽기(및 101 직후 도착한 초기 프레임)를 시작한다.
    queueMicrotask(() => {
      session.start();
    });

    return { ok: true, socketId, grant };
  };

  const socketSend = (socketId: string, data: string | Uint8Array, ownerSender: unknown, requiredKind?: SocketRelayKind): { readonly ok: boolean } => {
    const session = sessions.get(socketId);
    if (!session || session.ownerSender !== ownerSender || (requiredKind !== undefined && session.kind !== requiredKind)) {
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

/** 메인 프로세스 전용(송신기 업링크 · D1 원격 뷰어 업링크) WebSocket 핸들. */
export interface ManagedStreamWebSocket {
  send(data: string | Uint8Array): boolean;
  close(code?: number, reason?: string): void;
  isOpen(): boolean;
}

function wrapManagedStreamWebSocket(
  opened: OpenedWebSocket,
  callbacks: {
    readonly onMessage: (data: Uint8Array | string) => void;
    readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  },
): ManagedStreamWebSocket {
  const { ws } = opened;
  let closed = false;
  let closeSent = false;

  const finishClose = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    callbacks.onClose({ code, reason });
  };

  ws.on("message", (raw: RawData, isBinary: boolean) => {
    if (closed) return;
    const buf = rawDataToBuffer(raw);
    if (isBinary) {
      callbacks.onMessage(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
    } else {
      callbacks.onMessage(buf.toString("utf8"));
    }
  });

  ws.on("error", (err: Error) => {
    if (closed) return;
    const mapped = mapWsErrorToClose(err);
    try {
      ws.terminate();
    } catch {
      // ignore
    }
    finishClose(mapped.code, mapped.reason);
  });

  ws.on("close", (code: number, reasonBuf: Buffer) => {
    finishClose(code, reasonBuf.toString("utf8"));
  });

  opened.markSessionAttached();
  ws.resume();

  return {
    send(data: string | Uint8Array): boolean {
      if (closed || closeSent || ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      try {
        if (typeof data === "string") {
          ws.send(data, { binary: false }, () => {});
        } else {
          ws.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength), { binary: true }, () => {});
        }
        return true;
      } catch {
        return false;
      }
    },
    close(code?: number, reason?: string): void {
      if (closed || closeSent) return;
      closeSent = true;
      const safeCode = sanitizeClientCloseCode(code);
      const safeReason = typeof reason === "string" ? reason.slice(0, 123) : "";
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(safeCode, safeReason);
          const timer = setTimeout(() => {
            if (!closed) {
              try {
                ws.terminate();
              } catch {
                // ignore
              }
            }
          }, WS_CLOSE_HANDSHAKE_TIMEOUT_MS);
          timer.unref?.();
        } else {
          ws.terminate();
        }
      } catch {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
    },
    isOpen(): boolean {
      return !closed && !closeSent && ws.readyState === WebSocket.OPEN;
    },
  };
}

/**
 * 관리 로컬 코어 전용 송신(publisher) WebSocket(`/api/v1/desktop/remote-stream/ws`)을 연다.
 * 루프백 출처만 허용하며 네이티브 관리 HTTP 경로와 같이 lock/owner 증명 헤더만 싣고
 * 브라우저 발신 `Sec-Fetch-Site` 헤더와 원격 쿠키는 전송하지 않는다.
 */
export async function openManagedPublisherWebSocket(params: {
  readonly connectionId: string;
  readonly origin: string;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly onMessage: (data: Uint8Array | string) => void;
  readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  readonly timeoutMs?: number;
  readonly log?: (message: string) => void;
}): Promise<ManagedStreamWebSocket> {
  if (!isLoopbackConsoleOrigin(params.origin)) {
    throw new Error("unauthorized");
  }
  const opened = await openPinnedWebSocket({
    connectionId: params.connectionId,
    origin: params.origin,
    expectedFingerprint: null,
    pathWithQuery: REMOTE_STREAM_PUBLISHER_WS_PATH,
    cookieHeader: null,
    requestProfile: "native-managed",
    ...(params.extraHeaders ? { extraHeaders: params.extraHeaders } : {}),
    maxIncomingMessageBytes: REMOTE_STREAM_MAX_PACKET_BYTES,
    timeoutMs: params.timeoutMs ?? DEFAULT_UPGRADE_TIMEOUT_MS,
    ...(params.log ? { log: params.log } : {}),
  });
  return wrapManagedStreamWebSocket(opened, {
    onMessage: params.onMessage,
    onClose: params.onClose,
  });
}

export type RemoteViewerStreamOpenResult =
  | {
    readonly ok: true;
    readonly socket: ManagedStreamWebSocket;
  }
  | {
    readonly ok: false;
    readonly kind: "refused" | "unreachable";
    readonly code: string | null;
  };

/**
 * 메인 프로세스가 detached/docked 원격 브라우저 표면을 대신해
 * 공통 viewer 티켓(`/api/v1/remote-stream/ticket`, 본문 `{}`)과 WS(`/api/v1/remote-stream/ws`)를 연다.
 * 자격(원격 쿠키·TLS 지문·출처)은 메인을 떠나지 않으며, 채널·대상 선택은 업그레이드 후 `subscribe`에서만 수행한다.
 */
export async function openRemoteViewerStreamWebSocket(params: {
  readonly registry: ConnectionRegistry;
  readonly connectionId: string;
  readonly userAgent?: string;
  readonly onMessage: (data: Uint8Array | string) => void;
  readonly onClose: (event: { readonly code: number; readonly reason: string }) => void;
  readonly ticketTimeoutMs?: number;
  readonly upgradeTimeoutMs?: number;
  readonly log?: (message: string) => void;
}): Promise<RemoteViewerStreamOpenResult> {
  const { registry } = params;
  const resolvedUserAgent = resolveSocketUserAgent(params.userAgent);
  const connection = registry.get(params.connectionId);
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

  const creds = registry.snapshotRequestCredentials(connection.id);
  if (!creds) {
    return { ok: false, kind: "unreachable", code: "unknown_connection" };
  }

  const ticketHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "Sec-Fetch-Site": "same-origin",
    ...(resolvedUserAgent ? { "User-Agent": resolvedUserAgent } : {}),
  };
  if (isRemote && creds.cookieHeader) {
    ticketHeaders.Cookie = creds.cookieHeader;
  }
  if (!isRemote && creds.localKey) ticketHeaders[LOCAL_KEY_HEADER] = creds.localKey;

  let ticketRes;
  let ticketBody: Buffer;
  try {
    ticketRes = await executePinnedHttpRequest({
      origin: connection.origin,
      expectedFingerprint: isRemote ? connection.fingerprint : null,
      method: "POST",
      pathWithSearch: REMOTE_STREAM_VIEWER_TICKET_PATH,
      headers: ticketHeaders,
      body: "{}",
      agent: false,
      timeoutMs: params.ticketTimeoutMs ?? DEFAULT_TICKET_TIMEOUT_MS,
    });
    ticketBody = await readIncomingBodyCapped(ticketRes.stream, MAX_TICKET_RESPONSE_BYTES);
  } catch (error: unknown) {
    if (error instanceof RelayPinMismatchError) {
      params.log?.(`remote-stream ticket pin mismatch id=${connection.id}`);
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

  const freshConn = registry.get(connection.id);
  if (!freshConn || !freshConn.approved || freshConn.closed || !freshConn.origin) {
    return { ok: false, kind: "unreachable", code: freshConn?.closed ? "closed" : "unauthorized" };
  }
  const freshCreds = registry.snapshotRequestCredentials(connection.id);

  try {
    const opened = await openPinnedWebSocket({
      connectionId: connection.id,
      origin: freshConn.origin,
      expectedFingerprint: isRemote ? freshConn.fingerprint : null,
      pathWithQuery: `${REMOTE_STREAM_VIEWER_WS_PATH}?ticket=${encodeURIComponent(ticket)}`,
      cookieHeader: isRemote ? (freshCreds?.cookieHeader ?? null) : null,
      requestProfile: "viewer",
      extraHeaders: { ...(resolvedUserAgent ? { "User-Agent": resolvedUserAgent } : {}), ...(!isRemote && freshCreds?.localKey ? { [LOCAL_KEY_HEADER]: freshCreds.localKey } : {}) },
      maxIncomingMessageBytes: REMOTE_STREAM_MAX_PACKET_BYTES,
      timeoutMs: params.upgradeTimeoutMs ?? DEFAULT_UPGRADE_TIMEOUT_MS,
      ...(params.log ? { log: params.log } : {}),
    });
    return {
      ok: true,
      socket: wrapManagedStreamWebSocket(opened, {
        onMessage: params.onMessage,
        onClose: params.onClose,
      }),
    };
  } catch (error: unknown) {
    if (error instanceof RelayPinMismatchError) {
      params.log?.(`remote-stream ws upgrade pin mismatch id=${connection.id}`);
      return { ok: false, kind: "unreachable", code: "unauthorized" };
    }
    const msg = error instanceof Error ? error.message : "";
    if (msg === "unauthorized") {
      return { ok: false, kind: "unreachable", code: "unauthorized" };
    }
    return { ok: false, kind: "unreachable", code: null };
  }
}
