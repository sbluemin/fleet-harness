import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable, type Duplex } from "node:stream";
import tls from "node:tls";

import { DESKTOP_SCREEN_PERMISSION_REPORT_AGENT } from "@fleet-console/protocol/desktop";
import {
  AVATARS_API_PATH,
  COMPANION_APPEARANCE_INVALIDATED_HEADER,
  isCompanionAppearanceInvalidationKind,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import { normalizeFingerprint } from "@fleet-console/protocol/remote";

import { validateRelayContractPath, type DesktopRelayHandler, type ParsedRelayPath } from "./app-scheme.js";
import { HOME_CONNECTION_ID, type ConnectionRegistry, type RegisteredConnection } from "./connection-registry.js";
import { isLoopbackConsoleOrigin, isRemoteConsoleOrigin } from "./console-links.js";

/**
 * Desktop 메인 프로세스 HTTP·SSE 중계 (`src/connection-relay.ts`).
 *
 * - `fleet-desktop://app/s/<connectionId>/api/v1/…` 요청을 메인이 직접 상류 Console로 중계한다.
 * - Chromium의 호스트 단위 인증서 캐시(`setCertificateVerifyProc`, Windows 127.0.0.1 교차 포트·실패 고착 문제)를
 *   우회하기 위해 Node `http`/`https`와 연결별 직접 TLS 지문 검증(`getPeerX509Certificate`)을 사용한다.
 *   지문이 어긋나면 TLS 핸드셰이크 직후 소켓을 즉시 닫아 HTTP 요청 바이트(경로·쿠키·본문)를 한 바이트도 보내지 않는다.
 * - 요청·응답 본문은 스트림으로 흘린다(큰 올리기·내려받기·무버퍼 SSE).
 * - 상류 `Set-Cookie`는 `ConnectionRegistry.applyRelaySetCookies`가 쿠키 세대 잠금 안에서 흡수하고 문서에는 절대 내리지 않는다.
 * - 중계 자신의 거절·실패만 HTTP 502 + `X-Fleet-Relay-Error`로 표시하며, 실제 상류 응답에서는 같은 이름의 헤더를 무조건 뗀다.
 * - 상류로 나가는 `Origin`은 언제나 대상 서버 리스너의 출처다(`fleet-desktop://app`은 절대 보내지 않는다).
 */

export const RELAY_ERROR_HEADER = "X-Fleet-Relay-Error";
export const RELAY_REQUEST_ID_HEADER = "X-Fleet-Relay-Request-Id";
/**
 * 모든 중계 응답(`/s/<connectionId>/api/v1/…`)에 강제 덮어쓰는 격리 CSP.
 * 중계 응답이 문서로 열리더라도 불투명 출처(sandbox)와 무권한(`default-src 'none'`)으로 가두며,
 * `fetch`, SSE(`text/event-stream`), `<img>`, 첨부 내려받기 소비에는 영향을 주지 않는다.
 */
export const RELAY_RESPONSE_CSP = "sandbox; default-src 'none'";

export type RelayErrorReason =
  | "pairing-needed"
  | "unreachable"
  | "closed"
  | "unapproved"
  | "unknown-connection";

export class RelayPinMismatchError extends Error {
  constructor() {
    super("relay_certificate_pin_mismatch");
    this.name = "RelayPinMismatchError";
  }
}

export interface PinnedHttpRequestOptions {
  readonly origin: string;
  /** 원격 HTTPS 서버의 대문자 SHA-256 지문. 루프백 HTTP 서버는 null. */
  readonly expectedFingerprint: string | null;
  readonly method: string;
  /** 원문 계약 경로 + 원문 쿼리(`/api/v1/…` 또는 `/api/v1/…?…`). */
  readonly pathWithSearch: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: ReadableStream<Uint8Array> | Uint8Array | string | null;
  readonly signal?: AbortSignal;
  /** 선택적 연결별 keep-alive agent. 생략하면 단발 연결(join·티켓 등)을 연다. */
  readonly agent?: http.Agent | https.Agent | false;
  readonly timeoutMs?: number;
}

export interface PinnedHttpResponse {
  readonly status: number;
  readonly statusMessage: string;
  readonly headers: http.IncomingHttpHeaders;
  readonly setCookies: readonly string[];
  readonly stream: http.IncomingMessage;
  readonly abort: () => void;
}

export type HomeRelayLifecycleEvent =
  | { readonly kind: "disconnected"; readonly origin: string }
  | { readonly kind: "event-stream-opened"; readonly origin: string };

export type ManagedRelayLifecycleEvent =
  | { readonly kind: "disconnected"; readonly connectionId: string; readonly managedKey: string; readonly origin: string }
  | { readonly kind: "event-stream-opened"; readonly connectionId: string; readonly managedKey: string; readonly origin: string };

export interface ConnectionRelayDeps {
  readonly registry: ConnectionRegistry;
  /**
   * 메인이 직접 지정하는 상류 `User-Agent`(Electron 환경에서는 기본값 `FleetDesktop Electron/<ver>`).
   * 문서가 보낸 `User-Agent`는 절대 전달하지 않으며, 메인 전용 보고 에이전트 문자열도 거부한다.
   */
  readonly userAgent?: string;
  /**
   * Electron `session.resolveProxy(url)` 조회기.
   * 원격 중계가 TCP/TLS 연결에 실패했을 때 OS 프록시 설정 여부를 확인해 연결 id당 한 줄만 기록한다.
   */
  readonly resolveProxy?: (url: string) => Promise<string>;
  /**
   * 집 서버(`home`) 중계의 상류 단절과 `text/event-stream` 재개를 메인에 알린다.
   * 셸이 시키지 않은 집 Console 재기동 뒤 `publishShellHome` 재게시의 2차 신호로 사용한다.
   */
  readonly onHomeRelayEvent?: (event: HomeRelayLifecycleEvent) => void;
  /**
   * 집 서버 외 로컬 관리 루프백 연결(예: WSL 관리 Console) 중계의 상류 단절과 `text/event-stream` 재개를 알린다.
   * 관리 셸 증명(`PUT /api/v1/desktop/shell`) 게시·재게시의 2차 신호로 사용한다.
   */
  readonly onManagedRelayEvent?: (event: ManagedRelayLifecycleEvent) => void;
  /**
   * 집 서버(`home`)에서 컴패니언이 소비하는 솜결(`avatarFuzz`) 또는 사령관 아바타 쓰기가 2xx로 성공했을 때만 알린다.
   * 수정된 값이나 전체 설정은 싣지 않고, 열린 오버레이가 해당 원천만 다시 읽게 하는 좁은 무효화 신호다.
   */
  readonly onHomeCompanionAppearanceInvalidated?: (kind: CompanionAppearanceInvalidationKind) => void;
  readonly requestTimeoutMs?: number;
  readonly log?: (message: string) => void;
}

export interface ConnectionRelay {
  /** `createDesktopAppProtocolHandler({ relayHandler })`에 그대로 연결하는 처리기. */
  readonly handler: DesktopRelayHandler;
  /** `connections.cancelRelay({ relayId })`: 해당 중계 요청/SSE 스트림의 상류 소켓을 즉시 끊는다. */
  cancelRelay(relayId: string): boolean;
  /** 특정 연결의 모든 진행 중 중계 요청·스트림과 keep-alive 풀을 즉시 정리한다. */
  cancelConnection(connectionId: string): void;
  /** 렌더러 재적재·소멸·종료 시 모든 진행 중 중계와 keep-alive 풀을 즉시 정리한다. */
  cancelAll(): void;
  /** 진단·테스트용 활성 중계 수. */
  activeCount(): number;
  dispose(): void;
}

const DEFAULT_RELAY_TIMEOUT_MS = 0; // SSE 및 장시간 스트림은 타임아웃 없이 취소 신호로 끝낸다.
/**
 * 서버당 상류 TCP 연결 상한.
 * 화면 하나가 서버당 상시 SSE 스트림 2~3개와 동시 REST·미디어 요청을 함께 여므로
 * 구 Chromium 6연결 한도보다 여유를 두되(12), 폭주 시 서버 소켓 고갈을 막는다.
 */
export const RELAY_MAX_SOCKETS_PER_SERVER = 12;
const MAX_401_INSPECT_BYTES = 64 * 1024;
const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";
const MAX_RELAY_ID_LENGTH = 128;
const RELAY_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

/**
 * 문서발 중계 요청에서 상류로 넘길 허용 헤더 목록(blocklist 대신 allowlist).
 *
 * 근거(`runtime/fleet-screen/**`, `runtime/fleet-desktop/screen/**` 전수 확인):
 * - 화면은 `Content-Type`, `Accept`와 표준 HTTP 프레이밍·조건부 캐시·범위·SSE 재접속 헤더만 보낸다.
 * - 커스텀 `X-` 요청 헤더는 `X-Fleet-Relay-Request-Id` 하나뿐이며 이는 메인 중계 취소 추적에 쓰고
 *   상류로 전달하지 않는다(`X-Fleet-Preview-Seq`/`X-Fleet-Preview-Age-Ms`는 서버 응답 헤더).
 * - 따라서 문서가 `Authorization`, `X-Fleet-Desktop-Owner`, `X-Fleet-Desktop-View`, `Cookie`,
 *   `Origin`, `Host`, `Referer`, `User-Agent`, `Sec-Fetch-*` 또는 임의의 `X-` 헤더를 넣어도
 *   상류에는 단 하나도 전달되지 않는다.
 */
export const ALLOWED_RELAY_REQUEST_HEADERS = new Set([
  "content-type",
  "content-length",
  "accept",
  "accept-language",
  "last-event-id",
  "if-none-match",
  "if-modified-since",
  "range",
  "cache-control",
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "set-cookie",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-content-security-policy",
  "x-webkit-csp",
  "x-content-type-options",
  "referrer-policy",
  "service-worker-allowed",
  "clear-site-data",
  "refresh",
  "link",
  RELAY_ERROR_HEADER.toLowerCase(),
  COMPANION_APPEARANCE_INVALIDATED_HEADER.toLowerCase(),
]);

/**
 * `Sec-Fetch-Dest`가 실려 온 경우(심층 방어) 중계 입구에서 즉시 거절할 문서·실행·스타일 용도.
 * Electron 43.1.0 Chromium은 `fleet-desktop://` `protocol.handle` 요청에 `Sec-Fetch-*` 헤더를
 * 싣지 않으므로(`null`), 실제 런타임 1차 차단은 `app-scheme.ts`의 `webRequest.onBeforeRequest`
 * `resourceType` 관문·문서 CSP·항해 울타리가 맡고, 여기서는 헤더가 존재할 때 추가로 차단한다.
 */
const FORBIDDEN_RELAY_FETCH_DESTS = new Set([
  "document",
  "iframe",
  "frame",
  "fencedframe",
  "script",
  "worker",
  "sharedworker",
  "serviceworker",
  "embed",
  "object",
  "style",
  "xslt",
  "manifest",
]);

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const DISPOSITION_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
const RFC5987_EXT_VALUE_RE = /^[a-z0-9._-]+'[a-z0-9-]*'([a-z0-9%!#$&+\-.^_`|~]+)$/iu;

function encodeRfc5987Filename(name: string): string {
  return encodeURIComponent(name).replace(/[!'()*]/gu, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sanitizeDownloadFilename(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.replace(/\\/gu, "/");
  const segments = normalized.split("/").filter((s) => s.length > 0);
  const base = segments.at(-1)?.trim() ?? "";
  if (base.length === 0 || base === "." || base === ".." || DISPOSITION_CONTROL_CHAR_RE.test(base)) {
    return null;
  }
  return base;
}

/**
 * 내려받기 응답에 서버가 파일 이름을 주지 않았을 때 요청 경로에서 안전한 대체 파일 이름을 뽑는다.
 * 공유 파일(`/api/v1/objectives/shared/file?path=…`)은 `path` 쿼리의 끝 이름을 우선 쓰고,
 * 그 외에는 계약 경로 끝 세그먼트를 쓴다.
 */
export function extractDownloadFallbackFilename(contractPath: string, search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const fromQueryPath = sanitizeDownloadFilename(params.get("path"));
    if (fromQueryPath) return fromQueryPath;
  } catch {
    // ignore malformed query string
  }
  const rawLast = contractPath.split("/").filter((s) => s.length > 0).at(-1) ?? "";
  if (!rawLast) return null;
  try {
    return sanitizeDownloadFilename(decodeURIComponent(rawLast));
  } catch {
    return sanitizeDownloadFilename(rawLast);
  }
}

function splitContentDispositionParams(raw: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (inQuotes && ch === "\\") {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ";" && !inQuotes) {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim().length > 0) parts.push(current.trim());
  return parts;
}

function isSafeLegacyFilenameParamValue(value: string): boolean {
  if (value.length === 0 || DISPOSITION_CONTROL_CHAR_RE.test(value)) return false;
  let unquoted = value;
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) return false;
    unquoted = value.slice(1, -1).replace(/\\(.)/gu, "$1");
  } else if (/[\s;"]/u.test(value)) {
    return false;
  }
  const trimmed = unquoted.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === "..") return false;
  if (trimmed.includes("/") || trimmed.includes("\\") || DISPOSITION_CONTROL_CHAR_RE.test(trimmed)) return false;
  return true;
}

function isSafeExtFilenameParamValue(value: string): boolean {
  if (value.length === 0 || DISPOSITION_CONTROL_CHAR_RE.test(value)) return false;
  const match = RFC5987_EXT_VALUE_RE.exec(value);
  if (!match) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]!);
  } catch {
    return false;
  }
  const trimmed = decoded.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === "..") return false;
  if (trimmed.includes("/") || trimmed.includes("\\") || DISPOSITION_CONTROL_CHAR_RE.test(trimmed)) return false;
  return true;
}

/**
 * 계약 v0.50 7절 규칙 6(내려받기 예외): 내려받기 응답의 `Content-Disposition`을 `attachment`로 강제한다.
 * 서버가 보낸 안전한 `filename`·`filename*`(한글 UTF-8 포함) 매개변수는 보존하고,
 * 서버가 `inline`만 보내거나 파일 이름을 빠뜨린 경우 안전한 대체 파일 이름(`filename*=UTF-8''…`)을 붙인다.
 */
export function forceAttachmentContentDisposition(
  rawHeader: string | readonly string[] | undefined,
  fallbackFilename: string | null = null,
): string {
  const firstRaw = Array.isArray(rawHeader)
    ? (rawHeader.find((item) => typeof item === "string" && item.trim().length > 0) ?? "")
    : typeof rawHeader === "string"
      ? rawHeader
      : "";
  const preserved: string[] = [];
  if (firstRaw.trim().length > 0 && !DISPOSITION_CONTROL_CHAR_RE.test(firstRaw)) {
    const parts = splitContentDispositionParams(firstRaw);
    for (let i = 1; i < parts.length; i += 1) {
      const part = parts[i]!;
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim().toLowerCase();
      const value = part.slice(eq + 1).trim();
      if (name === "filename" && isSafeLegacyFilenameParamValue(value)) {
        preserved.push(`filename=${value}`);
      } else if (name === "filename*" && isSafeExtFilenameParamValue(value)) {
        preserved.push(`filename*=${value}`);
      }
    }
  }
  if (preserved.length > 0) {
    return `attachment; ${preserved.join("; ")}`;
  }
  const safeFallback = sanitizeDownloadFilename(fallbackFilename);
  if (safeFallback) {
    return `attachment; filename*=UTF-8''${encodeRfc5987Filename(safeFallback)}`;
  }
  return "attachment";
}

/** 중계 자신의 거절·실패 응답(HTTP 502, 빈 본문, `Cache-Control: no-store`, `X-Fleet-Relay-Error`). */
export function createRelayErrorResponse(reason: RelayErrorReason): Response {
  return new Response(null, {
    status: 502,
    headers: {
      "Cache-Control": "no-store",
      "Content-Security-Policy": RELAY_RESPONSE_CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      [RELAY_ERROR_HEADER]: reason,
    },
  });
}

/**
 * TLS 핸드셰이크 직후 HTTP 바이트가 나가기 전에 피어 인증서의 SHA-256 지문을 직접 대조하는 소켓을 연다.
 * Chromium 인증서 캐시를 전혀 타지 않으며, 호스트가 같아도 연결·포트·지문별로 완전히 독립된다.
 */
export function connectPinnedTlsSocket(
  hostname: string,
  port: number,
  expectedFingerprint: string,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<tls.TLSSocket> {
  const expected = normalizeFingerprint(expectedFingerprint);
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let settled = false;
    const finish = (err: Error | null, socket?: tls.TLSSocket): void => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener("abort", onAbort);
      if (timer) clearTimeout(timer);
      if (err) {
        tlsSocket.destroy();
        reject(err);
      } else {
        resolve(socket!);
      }
    };

    const tlsSocket = tls.connect({
      host: hostname,
      port,
      rejectUnauthorized: false,
      ...(net.isIP(hostname) === 0 ? { servername: hostname } : {}),
    });

    const onAbort = (): void => {
      finish(createAbortError());
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timer = options.timeoutMs && options.timeoutMs > 0
      ? setTimeout(() => finish(new Error("relay_tls_timeout")), options.timeoutMs)
      : null;

    tlsSocket.once("secureConnect", () => {
      try {
        const peer = tlsSocket.getPeerX509Certificate();
        const presented = peer ? normalizeFingerprint(peer.fingerprint256) : null;
        if (!presented || presented !== expected) {
          finish(new RelayPinMismatchError());
          return;
        }
        finish(null, tlsSocket);
      } catch {
        finish(new RelayPinMismatchError());
      }
    });

    tlsSocket.once("error", (err) => {
      finish(err instanceof Error ? err : new Error(String(err)));
    });
    tlsSocket.once("close", () => {
      if (!settled) {
        finish(new Error("relay_tls_closed_before_handshake"));
      }
    });
  });
}

/**
 * 연결·지문 하나에만 묶인 `https.Agent`.
 * 새 소켓을 열 때마다 `secureConnect`에서 지문을 직접 대조한 뒤에만 callback으로 HTTP 요청에 넘기므로
 * 지문이 어긋난 서버에는 HTTP 요청 바이트가 단 한 바이트도 전송되지 않는다.
 * (향후 시스템/환경 프록시 지원이 필요하면 이 `createConnection` 한 곳에서 HTTP CONNECT 터널을 연 뒤
 * `tls.connect({ socket: tunnelSocket })`로 감싸 동일 지문 대조를 적용한다.)
 */
class PinnedHttpsAgent extends https.Agent {
  private readonly expectedFingerprint: string;

  constructor(expectedFingerprint: string, options: https.AgentOptions = {}) {
    super({ keepAlive: true, maxSockets: RELAY_MAX_SOCKETS_PER_SERVER, ...options });
    this.expectedFingerprint = normalizeFingerprint(expectedFingerprint);
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    // callback 없이 미검증 소켓을 먼저 돌려주면 핸드셰이크 직후 요청 바이트가 새어 나갈 수 있으므로 금지한다.
    if (typeof callback !== "function") {
      throw new Error("pinned_https_agent_callback_required");
    }

    const rawHost = String(options.host ?? options.hostname ?? "");
    const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    const port = Number(options.port ?? 443);

    const tlsSocket = tls.connect({
      host,
      port,
      rejectUnauthorized: false,
      ...(net.isIP(host) === 0 ? { servername: host } : {}),
    });

    let done = false;
    const finish = (err: Error | null, socket?: tls.TLSSocket): void => {
      if (done) return;
      done = true;
      if (err) {
        tlsSocket.destroy();
        callback(err, tlsSocket);
      } else {
        callback(null, socket!);
      }
    };

    tlsSocket.once("secureConnect", () => {
      try {
        const peer = tlsSocket.getPeerX509Certificate();
        const presented = peer ? normalizeFingerprint(peer.fingerprint256) : null;
        if (!presented || presented !== this.expectedFingerprint) {
          finish(new RelayPinMismatchError());
          return;
        }
        finish(null, tlsSocket);
      } catch {
        finish(new RelayPinMismatchError());
      }
    });
    tlsSocket.once("error", (err) => finish(err instanceof Error ? err : new Error(String(err))));
    tlsSocket.once("close", () => {
      if (!done) finish(new Error("relay_tls_closed_before_handshake"));
    });

    // http.Agent.createSocket은 callback이 제공된 경우 반환값이 undefined이면 callback을 기다린다.
    return undefined;
  }
}

/**
 * 지문 검증된 상류 HTTP/HTTPS 요청을 연다.
 * - HTTP 중계, SSE 스트림, `POST /api/v1/join`, 소켓 티켓 발급이 모두 이 함수를 공유한다.
 * - 리다이렉트를 자동으로 따라가지 않으며, `signal`이 중단되면 상류 소켓을 즉시 파괴한다.
 */
export function executePinnedHttpRequest(options: PinnedHttpRequestOptions): Promise<PinnedHttpResponse> {
  const parsed = new URL(options.origin);
  const isHttps = parsed.protocol === "https:";
  if (isHttps && !options.expectedFingerprint) {
    return Promise.reject(new RelayPinMismatchError());
  }
  const hostname = parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
    ? parsed.hostname.slice(1, -1)
    : parsed.hostname;
  const port = parsed.port === "" ? (isHttps ? 443 : 80) : Number(parsed.port);

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(createAbortError());
      return;
    }

    let settled = false;
    let upstreamRes: http.IncomingMessage | null = null;
    let bodyReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let singleUseAgent: https.Agent | null = null;

    const cleanupSingleAgent = (): void => {
      if (singleUseAgent) {
        singleUseAgent.destroy();
        singleUseAgent = null;
      }
    };

    const abortUpstream = (): void => {
      if (bodyReader) {
        const reader = bodyReader;
        bodyReader = null;
        void reader.cancel().catch(() => {});
      }
      if (upstreamRes && !upstreamRes.destroyed) {
        upstreamRes.destroy();
      }
      if (!req.destroyed) {
        req.destroy();
      }
      cleanupSingleAgent();
    };

    let agentToUse: http.Agent | https.Agent | false;
    if (isHttps) {
      if (options.agent && options.agent instanceof https.Agent) {
        agentToUse = options.agent;
      } else {
        singleUseAgent = new PinnedHttpsAgent(options.expectedFingerprint!, { keepAlive: false });
        agentToUse = singleUseAgent;
      }
    } else {
      agentToUse = options.agent ?? false;
    }

    const reqHeaders: Record<string, string> = {
      ...options.headers,
      Host: parsed.host,
      Origin: parsed.origin,
    };

    const requestOptions: http.RequestOptions = {
      protocol: parsed.protocol,
      hostname,
      port,
      method: options.method,
      path: options.pathWithSearch,
      headers: reqHeaders,
      agent: agentToUse,
    };

    const req = isHttps
      ? https.request(requestOptions)
      : http.request(requestOptions);

    if (options.timeoutMs && options.timeoutMs > 0) {
      req.setTimeout(options.timeoutMs, () => {
        req.destroy(new Error("relay_request_timeout"));
      });
    }

    const onAbort = (): void => {
      abortUpstream();
      if (!settled) {
        settled = true;
        reject(createAbortError());
      }
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    req.once("response", (res) => {
      upstreamRes = res;
      if (settled) {
        options.signal?.removeEventListener("abort", onAbort);
        res.destroy();
        cleanupSingleAgent();
        return;
      }
      settled = true;
      const cleanupOnFinish = (): void => {
        options.signal?.removeEventListener("abort", onAbort);
        cleanupSingleAgent();
      };
      res.once("close", cleanupOnFinish);
      res.once("end", cleanupOnFinish);
      const rawSetCookies = res.headers["set-cookie"];
      const setCookies = Array.isArray(rawSetCookies)
        ? rawSetCookies.filter((line): line is string => typeof line === "string")
        : typeof rawSetCookies === "string"
          ? [rawSetCookies]
          : [];
      resolve({
        status: res.statusCode ?? 502,
        statusMessage: res.statusMessage ?? "",
        headers: res.headers,
        setCookies,
        stream: res,
        abort: () => {
          options.signal?.removeEventListener("abort", onAbort);
          abortUpstream();
        },
      });
    });

    req.once("error", (err) => {
      options.signal?.removeEventListener("abort", onAbort);
      cleanupSingleAgent();
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    // 요청 본문 스트리밍 전송
    const body = options.body;
    if (body === null || body === undefined) {
      req.end();
      return;
    }
    if (typeof body === "string" || body instanceof Uint8Array) {
      req.end(body);
      return;
    }

    // ReadableStream<Uint8Array>을 청크 단위로 흘려 큰 업로드를 메모리에 쌓지 않는다.
    const reader = body.getReader();
    bodyReader = reader;
    void (async () => {
      try {
        for (;;) {
          if (options.signal?.aborted || req.destroyed) break;
          const { done, value } = await reader.read();
          if (done) break;
          if (options.signal?.aborted || req.destroyed) break;
          if (value && value.byteLength > 0) {
            const ok = req.write(value);
            if (!ok && !req.destroyed) {
              await new Promise<void>((resDrain) => {
                const onDone = (): void => {
                  req.removeListener("drain", onDone);
                  req.removeListener("close", onDone);
                  req.removeListener("error", onDone);
                  resDrain();
                };
                req.once("drain", onDone);
                req.once("close", onDone);
                req.once("error", onDone);
              });
            }
          }
        }
        if (!req.destroyed && !options.signal?.aborted) {
          req.end();
        }
      } catch (err) {
        if (!req.destroyed) {
          req.destroy(err instanceof Error ? err : new Error(String(err)));
        }
      } finally {
        if (bodyReader === reader) bodyReader = null;
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    })();
  });
}

/** `IncomingMessage`의 본문을 최대 `maxBytes`까지 읽는다(401 reason 판정·join·티켓 응답용). */
export function readIncomingBodyCapped(stream: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let overflowed = false;

    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        overflowed = true;
        chunks.length = 0;
        return;
      }
      if (!overflowed) chunks.push(buf);
    };
    const onEnd = (): void => {
      cleanup();
      resolve(overflowed ? Buffer.alloc(0) : Buffer.concat(chunks));
    };
    const onError = (err: Error): void => {
      cleanup();
      reject(err);
    };
    const onClose = (): void => {
      if (!stream.complete) {
        cleanup();
        resolve(overflowed ? Buffer.alloc(0) : Buffer.concat(chunks));
      }
    };
    const cleanup = (): void => {
      stream.removeListener("data", onData);
      stream.removeListener("end", onEnd);
      stream.removeListener("error", onError);
      stream.removeListener("close", onClose);
    };

    stream.on("data", onData);
    stream.once("end", onEnd);
    stream.once("error", onError);
    stream.once("close", onClose);
  });
}

function buildSanitizedResponseHeaders(
  raw: http.IncomingHttpHeaders,
  options: { readonly forceAttachment?: boolean; readonly fallbackFilename?: string | null } = {},
): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lower)) continue;
    if (options.forceAttachment && lower === "content-disposition") continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") headers.append(key, item);
      }
    } else if (typeof value === "string") {
      headers.set(key, value);
    }
  }
  if (options.forceAttachment) {
    headers.set(
      "Content-Disposition",
      forceAttachmentContentDisposition(raw["content-disposition"], options.fallbackFilename ?? null),
    );
  }
  headers.set("Content-Security-Policy", RELAY_RESPONSE_CSP);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

function extractClosedReasonFrom401(bodyBuffer: Buffer): string | null {
  if (bodyBuffer.byteLength === 0) return null;
  try {
    const parsed: unknown = JSON.parse(bodyBuffer.toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const reason = (parsed as { readonly reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim().length > 0) {
      return reason.trim();
    }
    return null;
  } catch {
    return null;
  }
}

function createAbortError(): Error {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

/**
 * Electron `session.resolveProxy(url)`가 돌려주는 PAC 형식 문자열(예: `"DIRECT"`,
 * `"PROXY host:8080; DIRECT"`, `"SOCKS5 10.0.0.1:1080"`)에 `DIRECT`가 아닌 프록시 항목이
 * 하나라도 있는지 판정한다.
 */
export function hasConfiguredOsProxy(resolvedProxy: string): boolean {
  if (typeof resolvedProxy !== "string") return false;
  const parts = resolvedProxy
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.some((part) => !/^DIRECT$/iu.test(part));
}

interface ActiveRelayEntry {
  readonly connectionId: string;
  readonly controller: AbortController;
  abortUpstream: () => void;
}

export function readHomeCompanionAppearanceInvalidation(
  contractPath: string,
  method: string,
  status: number,
  headers: http.IncomingHttpHeaders,
): CompanionAppearanceInvalidationKind | null {
  if (method.toUpperCase() !== "PUT" || status < 200 || status >= 300) return null;
  const expectedKind: CompanionAppearanceInvalidationKind | null =
    contractPath === GLOBAL_SETTINGS_API_PATH
      ? "avatarFuzz"
      : contractPath === AVATARS_API_PATH
        ? "avatars"
        : null;
  if (expectedKind === null) return null;
  const raw = headers[COMPANION_APPEARANCE_INVALIDATED_HEADER.toLowerCase()];
  const marker = Array.isArray(raw) ? (raw.length === 1 ? raw[0] : null) : raw;
  if (typeof marker !== "string") return null;
  const trimmed = marker.trim();
  return isCompanionAppearanceInvalidationKind(trimmed) && trimmed === expectedKind ? expectedKind : null;
}

export function createConnectionRelay(deps: ConnectionRelayDeps): ConnectionRelay {
  const { registry } = deps;
  const rawUserAgent = typeof deps.userAgent === "string" && deps.userAgent.trim().length > 0 && !/[\r\n]/u.test(deps.userAgent)
    ? deps.userAgent.trim()
    : typeof process.versions.electron === "string" && process.versions.electron.length > 0
      ? `FleetDesktop Electron/${process.versions.electron}`
      : null;
  // 메인 전용 셸 보고 에이전트 문자열은 문서 중계에 절대 쓰지 않는다(`server.ts` `isShellReport`).
  const resolvedUserAgent = rawUserAgent !== null && rawUserAgent !== DESKTOP_SCREEN_PERMISSION_REPORT_AGENT
    ? rawUserAgent
    : null;
  const activeById = new Map<string, ActiveRelayEntry>();
  const activeAll = new Set<ActiveRelayEntry>();
  /** `(connectionId, origin, fingerprint)`별 전용 keep-alive agent. 다른 포트·지문과 절대 섞이지 않는다. */
  const httpsAgents = new Map<string, { readonly connectionId: string; readonly agent: PinnedHttpsAgent }>();
  const httpAgents = new Map<string, { readonly connectionId: string; readonly agent: http.Agent }>();
  const proxyLoggedConnections = new Set<string>();
  const proxyCheckInFlight = new Set<string>();
  let disposed = false;

  const noteOsProxyIfConfigured = (connectionId: string, origin: string): void => {
    if (!deps.resolveProxy || !deps.log) return;
    if (proxyLoggedConnections.has(connectionId) || proxyCheckInFlight.has(connectionId)) return;
    proxyCheckInFlight.add(connectionId);
    void Promise.resolve()
      .then(() => deps.resolveProxy!(origin))
      .then((resolved) => {
        if (disposed || proxyLoggedConnections.has(connectionId)) return;
        if (hasConfiguredOsProxy(resolved)) {
          proxyLoggedConnections.add(connectionId);
          // 프록시 주소·포트·자격과 서버 주소는 일절 로그에 찍지 않는다.
          deps.log?.(
            `connection-relay unreachable: OS proxy is configured for connection id=${connectionId} (relay does not use proxy)`,
          );
        }
      })
      .catch(() => {
        // resolveProxy 실패는 중계 동작에 영향을 주지 않는다.
      })
      .finally(() => {
        proxyCheckInFlight.delete(connectionId);
      });
  };

  const getAgentFor = (connection: RegisteredConnection): http.Agent | https.Agent | false => {
    if (!connection.origin) return false;
    if (connection.origin.startsWith("https:")) {
      if (!connection.fingerprint) return false;
      const cacheKey = `${connection.id}\0${connection.origin}\0${connection.fingerprint}`;
      const existing = httpsAgents.get(cacheKey);
      if (existing) return existing.agent;
      // 같은 connectionId의 옛 출처/지문 agent가 있으면 즉시 닫는다.
      destroyAgentsForConnection(connection.id);
      const agent = new PinnedHttpsAgent(connection.fingerprint);
      httpsAgents.set(cacheKey, { connectionId: connection.id, agent });
      return agent;
    }
    const cacheKey = `${connection.id}\0${connection.origin}`;
    const existing = httpAgents.get(cacheKey);
    if (existing) return existing.agent;
    destroyAgentsForConnection(connection.id);
    const agent = new http.Agent({ keepAlive: true, maxSockets: RELAY_MAX_SOCKETS_PER_SERVER });
    httpAgents.set(cacheKey, { connectionId: connection.id, agent });
    return agent;
  };

  const destroyAgentsForConnection = (connectionId: string): void => {
    for (const [key, item] of [...httpsAgents.entries()]) {
      if (item.connectionId === connectionId) {
        item.agent.destroy();
        httpsAgents.delete(key);
      }
    }
    for (const [key, item] of [...httpAgents.entries()]) {
      if (item.connectionId === connectionId) {
        item.agent.destroy();
        httpAgents.delete(key);
      }
    }
  };

  const teardownEntry = (entry: ActiveRelayEntry, relayId: string | null): void => {
    activeAll.delete(entry);
    if (relayId && activeById.get(relayId) === entry) {
      activeById.delete(relayId);
    }
    if (!entry.controller.signal.aborted) {
      entry.controller.abort();
    }
    entry.abortUpstream();
  };

  const cancelConnection = (connectionId: string, except?: ActiveRelayEntry): void => {
    for (const [relayId, entry] of [...activeById.entries()]) {
      if (entry.connectionId === connectionId && entry !== except) {
        teardownEntry(entry, relayId);
      }
    }
    for (const entry of [...activeAll]) {
      if (entry.connectionId === connectionId && entry !== except) {
        teardownEntry(entry, null);
      }
    }
    destroyAgentsForConnection(connectionId);
    if (!except) {
      proxyLoggedConnections.delete(connectionId);
    }
  };

  const cancelRelay = (relayId: string): boolean => {
    const entry = activeById.get(relayId);
    if (!entry) return false;
    teardownEntry(entry, relayId);
    return true;
  };

  const cancelAll = (): void => {
    for (const [relayId, entry] of [...activeById.entries()]) {
      teardownEntry(entry, relayId);
    }
    for (const entry of [...activeAll]) {
      teardownEntry(entry, null);
    }
    for (const item of httpsAgents.values()) item.agent.destroy();
    httpsAgents.clear();
    for (const item of httpAgents.values()) item.agent.destroy();
    httpAgents.clear();
  };

  const handler: DesktopRelayHandler = async (request: Request, target: ParsedRelayPath): Promise<Response> => {
    if (disposed) {
      return createRelayErrorResponse("unreachable");
    }

    // 심층 방어: 문서·프레임·스크립트·워커·객체·스타일 용도의 Sec-Fetch-Dest와
    // 내려받기 예외(GET + Sec-Fetch-Mode: navigate + Sec-Fetch-Dest: empty) 밖의 navigate 요청을 중계 입구에서 거절한다.
    const requestMethod = (request.method || "GET").toUpperCase();
    const fetchDest = request.headers.get("sec-fetch-dest")?.trim().toLowerCase() ?? "";
    const fetchMode = request.headers.get("sec-fetch-mode")?.trim().toLowerCase() ?? "";
    const isFetchMetaDownload = requestMethod === "GET" && fetchMode === "navigate" && fetchDest === "empty";
    const isForbiddenFetchMeta =
      (fetchDest.length > 0 && FORBIDDEN_RELAY_FETCH_DESTS.has(fetchDest))
      || (fetchMode === "navigate" && !isFetchMetaDownload);
    if (isForbiddenFetchMeta) {
      return new Response("Forbidden", {
        status: 403,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": RELAY_RESPONSE_CSP,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    // 방어 심층: 계약 경로·`/api/v1/join` 거부를 중계 입구에서도 한 번 더 확인한다.
    const validated = validateRelayContractPath(target.contractPath, target.search);
    if (!validated) {
      return new Response("Not Found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "Content-Security-Policy": RELAY_RESPONSE_CSP,
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
      });
    }

    // 계약 v0.50 7절 규칙 6(내려받기 예외): Fetch metadata(GET navigate+empty) 또는
    // 데스크톱 앱 스킴 내려받기 쿼리(GET download=1)로 식별된 요청은 응답을 attachment로 강제한다.
    let hasDownloadQuery = false;
    if (requestMethod === "GET" && validated.search.length > 0) {
      try {
        hasDownloadQuery = new URLSearchParams(validated.search).get("download") === "1";
      } catch {
        hasDownloadQuery = false;
      }
    }
    const forceAttachment = isFetchMetaDownload || hasDownloadQuery;
    const downloadFallbackFilename = forceAttachment
      ? extractDownloadFallbackFilename(validated.contractPath, validated.search)
      : null;

    const connection = registry.get(target.connectionId);
    if (!connection) {
      return createRelayErrorResponse("unknown-connection");
    }
    if (!connection.approved) {
      return createRelayErrorResponse("unapproved");
    }
    if (connection.closed) {
      return createRelayErrorResponse("closed");
    }
    if (!connection.origin) {
      return createRelayErrorResponse("unreachable");
    }
    const targetOrigin = connection.origin;

    const isRemote = connection.requiresJoin;
    const managedLoopbackKey =
      connection.id !== HOME_CONNECTION_ID && !isRemote && connection.managedKey !== null
        ? connection.managedKey
        : null;
    if (isRemote) {
      if (!isRemoteConsoleOrigin(connection.origin) || !connection.fingerprint) {
        return createRelayErrorResponse("unapproved");
      }
    } else if (!isLoopbackConsoleOrigin(connection.origin)) {
      return createRelayErrorResponse("unapproved");
    }

    const rawRelayId = request.headers.get(RELAY_REQUEST_ID_HEADER)?.trim() ?? "";
    const relayId =
      rawRelayId.length > 0 && rawRelayId.length <= MAX_RELAY_ID_LENGTH && RELAY_ID_PATTERN.test(rawRelayId)
        ? rawRelayId
        : null;

    const controller = new AbortController();
    const entry: ActiveRelayEntry = {
      connectionId: connection.id,
      controller,
      abortUpstream: () => {},
    };
    activeAll.add(entry);
    if (relayId) {
      const previous = activeById.get(relayId);
      if (previous) teardownEntry(previous, relayId);
      activeById.set(relayId, entry);
    }

    const onRequestSignalAbort = (): void => {
      teardownEntry(entry, relayId);
    };
    request.signal?.addEventListener("abort", onRequestSignalAbort, { once: true });

    const cleanupTracking = (): void => {
      request.signal?.removeEventListener("abort", onRequestSignalAbort);
      activeAll.delete(entry);
      if (relayId && activeById.get(relayId) === entry) {
        activeById.delete(relayId);
      }
    };

    try {
      // 출발 시점 쿠키 스냅샷(쿠키 세대 포함)
      const creds = registry.snapshotRequestCredentials(connection.id);
      if (!creds) {
        cleanupTracking();
        return createRelayErrorResponse("unknown-connection");
      }

      // 허용 목록(allowlist)에 든 표준 요청 헤더만 문서에서 상류로 넘긴다.
      // 관리 증명(락 토큰 `Authorization`), 소유자 헤더(`X-Fleet-Desktop-Owner`), 뷰 헤더,
      // 임의 `X-` 헤더, 문서 `User-Agent`, `Cookie`, `Origin`, `Host`, `Referer`는 절대 전달하지 않는다.
      // 집·관리 루프백 서버의 문서 호출은 상류 `Origin`(리스너 출처)으로 인가되며(구 셸의 루프백 직접 호출과 동일),
      // 수명 stop 및 `managerGate` 보호 경로(브라우저·컴퓨터 유즈 Desktop 전용 경로)는 중계가 아닌
      // 메인 프로세스의 별도 관리 호출에서만 락 토큰·소유자 헤더를 붙인다.
      const outgoingHeaders: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        if (!ALLOWED_RELAY_REQUEST_HEADERS.has(key.toLowerCase())) return;
        outgoingHeaders[key] = value;
      });
      // `Sec-Fetch-Site` 처리(core `runtime/fleet-core/core/host/bootstrap/server.ts` 확인 근거):
      // - `managerGate(req)`(2817행): `req.headers["sec-fetch-site"] !== undefined`이면 `"forbidden"` 거절.
      // - `isShellReport(req)`(1541행): `req.headers["sec-fetch-site"] === undefined`를 요구.
      // - `isSameOriginConsoleRead(req)`(2354행): `Origin` 부재 시 `sec-fetch-site === "same-origin"` 허용.
      // 즉 서버는 `Sec-Fetch-Site`의 존재 자체를 "메인 관리 호출이 아니라 브라우저/문서발 요청"이라는
      // 심층 방어 신호로 사용한다. 따라서 중계는 `Sec-Fetch-Site`를 지우지 않고(문서가 누락·위조해도)
      // 모든 문서발 중계 요청에 `Sec-Fetch-Site: same-origin`을 고정 부착한다.
      outgoingHeaders["Sec-Fetch-Site"] = "same-origin";

      if (resolvedUserAgent !== null) {
        outgoingHeaders["User-Agent"] = resolvedUserAgent;
      }
      if (isRemote && creds.cookieHeader) {
        outgoingHeaders.Cookie = creds.cookieHeader;
      }

      const method = request.method.toUpperCase();
      const requestBody = method === "GET" || method === "HEAD" ? null : request.body;

      const upstream = await executePinnedHttpRequest({
        origin: connection.origin,
        expectedFingerprint: isRemote ? connection.fingerprint : null,
        method,
        pathWithSearch: `${validated.contractPath}${validated.search}`,
        headers: outgoingHeaders,
        body: requestBody,
        signal: controller.signal,
        agent: getAgentFor(connection),
        timeoutMs: deps.requestTimeoutMs ?? DEFAULT_RELAY_TIMEOUT_MS,
      });

      entry.abortUpstream = upstream.abort;

      if (controller.signal.aborted) {
        upstream.abort();
        cleanupTracking();
        return createRelayErrorResponse("unreachable");
      }

      if (connection.id === HOME_CONNECTION_ID && !disposed) {
        const invalidatedKind = readHomeCompanionAppearanceInvalidation(
          validated.contractPath,
          method,
          upstream.status,
          upstream.headers,
        );
        if (invalidatedKind !== null) {
          deps.onHomeCompanionAppearanceInvalidated?.(invalidatedKind);
        }
      }

      // 상류 Set-Cookie를 쿠키 세대 잠금 안에서 흡수하고 문서 응답에서는 제거한다.
      if (isRemote && upstream.setCookies.length > 0) {
        await registry.applyRelaySetCookies(connection.id, creds.cookieGeneration, upstream.setCookies);
      }

      const responseHeaders = buildSanitizedResponseHeaders(upstream.headers, {
        forceAttachment,
        fallbackFilename: downloadFallbackFilename,
      });

      const rawContentType = upstream.headers["content-type"];
      const contentType = (
        Array.isArray(rawContentType)
          ? (rawContentType[0] ?? "")
          : typeof rawContentType === "string"
            ? rawContentType
            : ""
      ).trim().toLowerCase();
      const isEventStream =
        upstream.status >= 200 &&
        upstream.status < 300 &&
        contentType.startsWith("text/event-stream");
      const isHomeEventStream = connection.id === HOME_CONNECTION_ID && isEventStream;
      const isManagedLoopbackEventStream = managedLoopbackKey !== null && isEventStream;
      if (isHomeEventStream && !disposed) {
        deps.onHomeRelayEvent?.({ kind: "event-stream-opened", origin: targetOrigin });
      } else if (isManagedLoopbackEventStream && !disposed) {
        deps.onManagedRelayEvent?.({
          kind: "event-stream-opened",
          connectionId: connection.id,
          managedKey: managedLoopbackKey,
          origin: targetOrigin,
        });
      }

      // 401 응답에 사유(reason)가 실려 있으면 값이 무엇이든 메인이 직접 영속 closed를 기록한다.
      if (isRemote && upstream.status === 401 && method !== "HEAD") {
        const body401 = await readIncomingBodyCapped(upstream.stream, MAX_401_INSPECT_BYTES);
        cleanupTracking();
        const closedReason = extractClosedReasonFrom401(body401);
        if (closedReason !== null) {
          registry.markClosed(connection.id);
          cancelConnection(connection.id, entry);
        }
        return new Response(new Uint8Array(body401), {
          status: 401,
          statusText: upstream.statusMessage,
          headers: responseHeaders,
        });
      }

      if (method === "HEAD" || NULL_BODY_STATUSES.has(upstream.status)) {
        upstream.stream.resume();
        cleanupTracking();
        return new Response(null, {
          status: upstream.status,
          statusText: upstream.statusMessage,
          headers: responseHeaders,
        });
      }

      // 응답 본문 스트리밍(SSE 무버퍼 + 큰 내려받기 역압 + 소비자 취소 시 상류 소켓 즉시 파괴).
      const upstreamStream = upstream.stream;
      let streamClosed = false;
      let clientCancelled = false;
      const notifyHomeStreamDisconnected = (): void => {
        if (disposed || clientCancelled || controller.signal.aborted) return;
        if (isHomeEventStream) {
          deps.onHomeRelayEvent?.({ kind: "disconnected", origin: targetOrigin });
        } else if (isManagedLoopbackEventStream) {
          deps.onManagedRelayEvent?.({
            kind: "disconnected",
            connectionId: connection.id,
            managedKey: managedLoopbackKey,
            origin: targetOrigin,
          });
        }
      };
      const bodyStream = new ReadableStream<Uint8Array>({
        start(streamController) {
          const finishClose = (): void => {
            if (streamClosed) return;
            streamClosed = true;
            cleanupTracking();
            notifyHomeStreamDisconnected();
            try {
              streamController.close();
            } catch {
              // already closed
            }
          };
          const finishError = (err: unknown): void => {
            if (streamClosed) return;
            streamClosed = true;
            cleanupTracking();
            notifyHomeStreamDisconnected();
            try {
              streamController.error(err);
            } catch {
              // already errored/closed
            }
          };

          upstreamStream.on("data", (chunk: Buffer | string) => {
            if (streamClosed) return;
            const bytes = typeof chunk === "string"
              ? new TextEncoder().encode(chunk)
              : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            try {
              streamController.enqueue(bytes);
              if (streamController.desiredSize !== null && streamController.desiredSize <= 0) {
                upstreamStream.pause();
              }
            } catch {
              upstream.abort();
              finishClose();
            }
          });
          upstreamStream.once("end", finishClose);
          upstreamStream.once("error", finishError);
          upstreamStream.once("close", () => {
            if (!streamClosed) {
              if (upstreamStream.complete) finishClose();
              else finishError(new Error("relay_upstream_closed"));
            }
          });
        },
        pull() {
          if (!streamClosed && !upstreamStream.destroyed) {
            upstreamStream.resume();
          }
        },
        cancel() {
          clientCancelled = true;
          streamClosed = true;
          upstream.abort();
          cleanupTracking();
        },
      });

      return new Response(bodyStream, {
        status: upstream.status,
        statusText: upstream.statusMessage,
        headers: responseHeaders,
      });
    } catch (error: unknown) {
      cleanupTracking();
      if (error instanceof RelayPinMismatchError) {
        destroyAgentsForConnection(connection.id);
        deps.log?.(`connection-relay pin mismatch id=${connection.id}`);
        return createRelayErrorResponse("pairing-needed");
      }
      if (!disposed && !controller.signal.aborted && !isAbortError(error)) {
        if (connection.id === HOME_CONNECTION_ID) {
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
      if (isRemote && !controller.signal.aborted && !isAbortError(error)) {
        noteOsProxyIfConfigured(connection.id, connection.origin);
      }
      return createRelayErrorResponse("unreachable");
    }
  };

  return {
    handler,
    cancelRelay,
    cancelConnection: (connectionId) => cancelConnection(connectionId),
    cancelAll,
    activeCount: () => activeAll.size,
    dispose() {
      disposed = true;
      cancelAll();
    },
  };
}

/** Node Readable을 Web ReadableStream으로 바꿀 때 쓰는 보조(테스트·호출자 편의). */
export function toWebStream(nodeReadable: Readable): ReadableStream<Uint8Array> {
  return Readable.toWeb(nodeReadable) as unknown as ReadableStream<Uint8Array>;
}
