/**
 * `connections` 도메인 브리지 동작·푸시 주제 목록, 사유 코드 정규화, 순수 인자 검증.
 *
 * - Node·DOM·Electron을 가져오지 않는다 — 메인 프로세스·샌드박스 preload·화면 렌더러가
 *   모두 같은 계약과 같은 상한·정규화 규칙을 공유한다.
 * - 동작 명세 모양(`{ name, validate, budget: { capacity, refillPerSecond }, detachedAllowed }`)은
 *   `bridge/shell.ts`·`bridge/chrome.ts`와 동일해 메인 분배기가 그대로 받아 1:1 처리기 표를 강제한다.
 * - 서버 출처·호스트·포트·인증서 지문·쿠키·1회용 티켓은 어떤 인자·결과·이벤트에도 싣지 않는다.
 */

import { encodeConsoleEventFrame, EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES } from "@fleet-console/protocol/foundation/events/contract";
import {
  PRESENCE_EVENTS,
  parsePresenceActivityClientPayload,
  parsePresenceClickClientPayload,
  parsePresenceCursorClientPayload,
} from "@fleet-console/protocol/foundation/presence/contract";
import {
  utf8ByteLength,
  type BridgeActionSpec,
  type BridgeEventAudience,
  type BridgeEventSpec,
} from "./shell.js";

/**
 * 메인이 발급하는 불투명 연결 id 규칙의 단일 정의.
 * 기기 저장소 키가 `c:<connectionId>:<key>` 모양이므로 콜론(`:`)을 금지하고,
 * 경로 조각 충돌을 막기 위해 `.`과 `..` 자체도 금지한다.
 * `src/app-scheme.ts`, `src/connection-registry.ts`, `bridge/chrome.ts`가 모두 이 상수를 가져다 쓴다.
 */
export const CONNECTION_ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,64}$/u;

export function isValidConnectionId(value: unknown): value is string {
  return typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
}

export const MAX_ACCESS_LINK_LENGTH = 4096;
export const MAX_CONNECTION_LABEL_LENGTH = 120;
export const MAX_RELAY_ID_LENGTH = 128;
export const MAX_SOCKET_ID_LENGTH = 128;
export const MAX_SOCKET_FIELD_VALUE_LENGTH = 256;
export const MAX_SOCKET_OUTGOING_FRAME_BYTES = 256 * 1024;
export const MAX_SOCKET_ACK_BYTES = 4 * 1024 * 1024;
export const MAX_SOCKET_CLOSE_REASON_BYTES = 123;

const SAFE_OPAQUE_TOKEN_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;

/** 계약 7.2절 소켓 티켓 허용 필드 목록. `remote-stream`·`events` 티켓은 빈 객체 `{}`만 허용한다. */
const CHAT_SOCKET_ALLOWED_FIELDS = new Set(["objectiveId"]);
const REMOTE_STREAM_SOCKET_ALLOWED_FIELDS = new Set<string>();
const EVENTS_SOCKET_ALLOWED_FIELDS = new Set<string>();

/**
 * 계약 6.1절 `ServerAddResult` 실패 사유 허용 목록(12개 코드).
 * 원격 서버의 임의 문자열이 화면 문서에 닿지 않게 메인과 화면 슬롯 양쪽에서 이 목록으로 정규화한다.
 */
export const SERVER_ADD_FAILURE_REASONS = [
  "pairing_target_invalid",
  "pin_mismatch",
  "unreachable",
  "remote_link_rejected",
  "host_mismatch",
  "paired_device_limit",
  "too_many_attempts",
  "busy",
  "remote_link_cookie_failed",
  "remote_target_persist_failed",
  "remote_host_is_self",
  "approval_canceled",
] as const;

export type ServerAddFailureReason = (typeof SERVER_ADD_FAILURE_REASONS)[number];

const SERVER_ADD_FAILURE_REASON_SET = new Set<string>(SERVER_ADD_FAILURE_REASONS);
const RETRY_AFTER_FAILURE_REASONS = new Set<ServerAddFailureReason>(["too_many_attempts", "busy"]);

export function isServerAddFailureReason(value: unknown): value is ServerAddFailureReason {
  return typeof value === "string" && SERVER_ADD_FAILURE_REASON_SET.has(value);
}

/** 12개 계약 코드 밖의 사유는 모두 `"unreachable"`로 접는다. */
export function normalizeServerAddReason(raw: unknown): ServerAddFailureReason {
  return isServerAddFailureReason(raw) ? raw : "unreachable";
}

// ─── Shared DTOs ──────────────────────────────────────────────────────────────

export type BridgeConnectionStatus =
  | "connecting"
  | "open"
  | "reconnecting"
  | "unauthorized"
  | "incompatible"
  | "closed";

export interface BridgeApiContractInfo {
  readonly contract: { readonly major: number; readonly minor: number };
  readonly server: { readonly id: string; readonly version: string };
  readonly capabilities: readonly string[];
}

export interface BridgeConnectionRecord {
  /** 메인이 발급한 불투명 연결 id (1..64자, 콜론 금지). 출처·지문·자격 없음. */
  readonly id: string;
  /**
   * 집 Console 통합 사이드바(`unifiedSidebar`)와 공유하는 안정 기계 id(옛 셸 `consoleIdOf` 원값:
   * 집 `"home"`, 원격 `knownHostId`, 관리 WSL `WslConsoleRecord.id`). 출처·호스트·지문 없음.
   */
  readonly machineId?: string;
  readonly accessPath?: import("@fleet-console/protocol/lifecycle/management").ConsoleAccessPath;
  readonly kind: "home" | "remote";
  readonly label: string;
  /** 영속 저장된 closed 여부(공용 연결 `ClosedFlag.get`의 초기값). */
  readonly closed?: boolean;
  /** 페어링 쿠키 기반 `POST /api/v1/join`이 필요한지(집 서버·로컬 관리 서버는 false). */
  readonly requiresJoin?: boolean;
  /**
   * 선택적 보조 필드(인메모리 가짜·구 호출 호환용).
   * 실시간 연결 상태·계약·권한 수준은 공용 연결(`createConnection`)이 소유한다.
   */
  readonly status?: BridgeConnectionStatus;
  readonly contract?: BridgeApiContractInfo | null;
  readonly access?: "full" | "monitoring" | null;
}

export type BridgeJoinCause = "open" | "session-lost" | "reopen";

export type BridgeJoinOutcome =
  | { readonly kind: "joined"; readonly access: "full" | "monitoring" | null }
  | { readonly kind: "pairing-needed" }
  | { readonly kind: "ended"; readonly reason: string }
  | { readonly kind: "unreachable"; readonly retryAfterMs: number | null };

export type BridgeAddConnectionResult =
  | { readonly ok: true; readonly id: string; readonly repaired?: boolean }
  | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number };

export type BridgeExternalAddResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number };

export type SanitizedServerAddResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: ServerAddFailureReason; readonly retryAfterMs?: number };

/**
 * `connections.add` 응답과 `connections.externalAdd` 이벤트를 계약 6.1절 `ServerAddResult` 모양으로 정규화한다.
 * - 성공 시 내부 `repaired` 플래그를 떼고 `{ ok: true, id }`만 남긴다.
 * - 실패 시 사유를 12개 허용 코드로 접고, `retryAfterMs`는 `too_many_attempts`·`busy`이면서 유한한 0 이상 숫자일 때만 싣는다.
 */
export function sanitizeServerAddResult(
  raw: BridgeAddConnectionResult | BridgeExternalAddResult,
): SanitizedServerAddResult {
  if (raw.ok) {
    return { ok: true, id: raw.id };
  }
  const reason = normalizeServerAddReason(raw.reason);
  if (
    RETRY_AFTER_FAILURE_REASONS.has(reason)
    && typeof raw.retryAfterMs === "number"
    && Number.isFinite(raw.retryAfterMs)
    && raw.retryAfterMs >= 0
  ) {
    return { ok: false, reason, retryAfterMs: raw.retryAfterMs };
  }
  return { ok: false, reason };
}

export interface BridgeConnectionsChangedEvent {
  readonly all: readonly BridgeConnectionRecord[];
  readonly homeId: string | null;
}

export interface BridgeConnectionsWakeEvent {
  readonly reason: "online" | "resume";
  /** 특정 관리 서버(집·WSL) 한 대가 돌아왔을 때만 지정한다. 생략하면 모든 연결을 깨운다. */
  readonly id?: string;
}

export type BridgeSocketKind = "chat" | "remote-stream" | "events";

export interface BridgeSocketOpenInput {
  readonly id: string;
  readonly kind: BridgeSocketKind;
  readonly fields: Readonly<Record<string, string>>;
}

export interface BridgeSocketOpenSuccess {
  readonly ok: true;
  readonly socketId: string;
  readonly grant: Readonly<Record<string, string | number>>;
}

export interface BridgeSocketOpenFailure {
  readonly ok: false;
  readonly kind: "refused" | "unreachable" | "unavailable";
  readonly code: string | null;
  readonly message?: string;
}

export type BridgeSocketOpenResult = BridgeSocketOpenSuccess | BridgeSocketOpenFailure;

export interface BridgeSocketSendInput {
  readonly socketId: string;
  readonly data: string | Uint8Array;
}

export interface BridgeSocketAckInput {
  readonly socketId: string;
  readonly bytes: number;
}

export interface BridgeSocketCloseInput {
  readonly socketId: string;
  readonly code?: number;
  readonly reason?: string;
}

export interface BridgeSocketMessageEvent {
  readonly socketId: string;
  readonly data: string | Uint8Array;
  readonly byteLength: number;
}

export interface BridgeSocketClosedEvent {
  readonly socketId: string;
  readonly code: number;
  readonly reason: string;
  readonly hadError?: boolean;
}

// ─── Pure Argument Validators ─────────────────────────────────────────────────

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeOpaqueToken(value: unknown, maxLength: number): value is string {
  return typeof value === "string"
    && value.length > 0
    && value.length <= maxLength
    && SAFE_OPAQUE_TOKEN_PATTERN.test(value);
}

function validateAddArgs(raw: unknown): { readonly accessLink: string } | null {
  if (!isPlainRecord(raw)) return null;
  const { accessLink } = raw;
  if (typeof accessLink !== "string" || accessLink.length === 0 || accessLink.length > MAX_ACCESS_LINK_LENGTH) {
    return null;
  }
  if (accessLink.includes("\0")) return null;
  const trimmed = accessLink.trim();
  if (trimmed.length === 0) return null;
  return { accessLink: trimmed };
}

function validateForgetArgs(raw: unknown): { readonly id: string } | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.id)) return null;
  return { id: raw.id };
}

function validateRenameArgs(raw: unknown): { readonly id: string; readonly label: string } | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.id) || typeof raw.label !== "string") {
    return null;
  }
  if (CONTROL_CHAR_PATTERN.test(raw.label)) return null;
  const label = raw.label.trim();
  if (label.length === 0 || label.length > MAX_CONNECTION_LABEL_LENGTH) return null;
  return { id: raw.id, label };
}

function validateJoinArgs(raw: unknown): { readonly id: string; readonly cause: BridgeJoinCause } | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.id)) return null;
  const { cause } = raw;
  if (cause !== "open" && cause !== "session-lost" && cause !== "reopen") return null;
  return { id: raw.id, cause };
}

function validateSetClosedArgs(raw: unknown): { readonly id: string; readonly closed: true } | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.id)) return null;
  // 계약 7.1절: 문서는 closed = true만 기록할 수 있다. 해제는 메인의 "reopen" join 성공에서만 일어난다.
  if (raw.closed !== true) return null;
  return { id: raw.id, closed: true };
}

function validateCancelRelayArgs(raw: unknown): { readonly relayId: string } | null {
  if (!isPlainRecord(raw) || !isSafeOpaqueToken(raw.relayId, MAX_RELAY_ID_LENGTH)) return null;
  return { relayId: raw.relayId };
}

function validateSocketOpenArgs(raw: unknown): BridgeSocketOpenInput | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.id)) return null;
  const { kind, fields } = raw;
  if (kind !== "chat" && kind !== "remote-stream" && kind !== "events") return null;
  if (!isPlainRecord(fields)) return null;
  const allowed = kind === "chat"
    ? CHAT_SOCKET_ALLOWED_FIELDS
    : kind === "events"
      ? EVENTS_SOCKET_ALLOWED_FIELDS
      : REMOTE_STREAM_SOCKET_ALLOWED_FIELDS;
  const entries = Object.entries(fields);
  if (entries.length > allowed.size) return null;
  const validatedFields: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (!allowed.has(key)) return null;
    if (typeof value !== "string" || value.length > MAX_SOCKET_FIELD_VALUE_LENGTH || value.includes("\0")) {
      return null;
    }
    validatedFields[key] = value;
  }
  return { id: raw.id, kind, fields: validatedFields };
}

function validateSocketSendArgs(raw: unknown): BridgeSocketSendInput | null {
  if (!isPlainRecord(raw) || !isSafeOpaqueToken(raw.socketId, MAX_SOCKET_ID_LENGTH)) return null;
  const { data } = raw;
  if (typeof data === "string") {
    if (utf8ByteLength(data) > MAX_SOCKET_OUTGOING_FRAME_BYTES) return null;
    return { socketId: raw.socketId, data };
  }
  if (data instanceof Uint8Array) {
    if (data.byteLength > MAX_SOCKET_OUTGOING_FRAME_BYTES) return null;
    return { socketId: raw.socketId, data };
  }
  return null;
}

// 대화 창은 일반 송신 권한이 없다. 메인에서 검증한 협업 데이터만 다시 직렬화한다.
function validatePresenceSend(raw: unknown): BridgeSocketSendInput | null {
  if (!isPlainRecord(raw) || !isSafeOpaqueToken(raw.socketId, MAX_SOCKET_ID_LENGTH)) return null;
  if (typeof raw.data !== "string" || utf8ByteLength(raw.data) > EVENTS_WS_MAX_CLIENT_PAYLOAD_BYTES) return null;
  let frame: unknown;
  try {
    frame = JSON.parse(raw.data);
  } catch {
    return null;
  }
  if (!isPlainRecord(frame) || Object.keys(frame).length !== 2) return null;
  const { event, data } = frame;
  const parsed = event === PRESENCE_EVENTS.activity ? parsePresenceActivityClientPayload(data)
    : event === PRESENCE_EVENTS.cursor ? parsePresenceCursorClientPayload(data)
    : event === PRESENCE_EVENTS.click ? parsePresenceClickClientPayload(data)
    : null;
  if (parsed?.status !== "apply" || typeof event !== "string") return null;
  return { socketId: raw.socketId, data: encodeConsoleEventFrame(event, parsed.data) };
}

function validateSocketAckArgs(raw: unknown): BridgeSocketAckInput | null {
  if (!isPlainRecord(raw) || !isSafeOpaqueToken(raw.socketId, MAX_SOCKET_ID_LENGTH)) return null;
  const { bytes } = raw;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_SOCKET_ACK_BYTES) {
    return null;
  }
  return { socketId: raw.socketId, bytes };
}

function validateSocketCloseArgs(raw: unknown): BridgeSocketCloseInput | null {
  if (!isPlainRecord(raw) || !isSafeOpaqueToken(raw.socketId, MAX_SOCKET_ID_LENGTH)) return null;
  const { code, reason } = raw;
  let validCode: number | undefined;
  if (code !== undefined) {
    if (typeof code !== "number" || !Number.isSafeInteger(code) || code < 1000 || code > 4999) {
      return null;
    }
    validCode = code;
  }
  let validReason: string | undefined;
  if (reason !== undefined) {
    if (typeof reason !== "string" || reason.includes("\0") || utf8ByteLength(reason) > MAX_SOCKET_CLOSE_REASON_BYTES) {
      return null;
    }
    validReason = reason;
  }
  return {
    socketId: raw.socketId,
    ...(validCode !== undefined ? { code: validCode } : {}),
    ...(validReason !== undefined ? { reason: validReason } : {}),
  };
}

function defineConnectionsAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

function defineConnectionsEvent<TTopic extends string, TSubscribeMethod extends string, TPayload>(
  topic: TTopic,
  subscribeMethod: TSubscribeMethod,
  policy: {
    readonly audience?: BridgeEventAudience;
  } = {},
): BridgeEventSpec<TTopic, TSubscribeMethod, TPayload> {
  return {
    topic,
    subscribeMethod,
    audience: policy.audience ?? "main",
  };
}

/**
 * `connections` 도메인 고정 동작 목록.
 * 기본은 본창 전용이다. 컴패니언 역할별 예외는 allowedRoles에서만 허용한다.
 * 키 이름은 `window.fleetDesktop.connections.<method>`와 1:1로 대응한다.
 */
export const CONNECTIONS_BRIDGE_ACTIONS = {
  add: defineConnectionsAction<"connections.add", { readonly accessLink: string }, BridgeAddConnectionResult>({
    name: "connections.add",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: false,
    validate: validateAddArgs,
  }),
  forget: defineConnectionsAction<"connections.forget", { readonly id: string }, { readonly ok: true }>({
    name: "connections.forget",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateForgetArgs,
  }),
  rename: defineConnectionsAction<
    "connections.rename",
    { readonly id: string; readonly label: string },
    { readonly ok: true }
  >({
    name: "connections.rename",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    validate: validateRenameArgs,
  }),
  join: defineConnectionsAction<
    "connections.join",
    { readonly id: string; readonly cause: BridgeJoinCause },
    BridgeJoinOutcome
  >({
    name: "connections.join",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateJoinArgs,
  }),
  setClosed: defineConnectionsAction<
    "connections.setClosed",
    { readonly id: string; readonly closed: true },
    { readonly ok: true }
  >({
    name: "connections.setClosed",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    validate: validateSetClosedArgs,
  }),
  cancelRelay: defineConnectionsAction<"connections.cancelRelay", { readonly relayId: string }, { readonly ok: true }>({
    name: "connections.cancelRelay",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    validate: validateCancelRelayArgs,
  }),
  socketOpen: defineConnectionsAction<"connections.socketOpen", BridgeSocketOpenInput, BridgeSocketOpenResult>({
    name: "connections.socketOpen",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay", "companion-chat"],
    validate: validateSocketOpenArgs,
  }),
  socketSend: defineConnectionsAction<"connections.socketSend", BridgeSocketSendInput, { readonly ok: boolean }>({
    name: "connections.socketSend",
    budget: { capacity: 240, refillPerSecond: 120 },
    detachedAllowed: false,
    validate: validateSocketSendArgs,
  }),
  socketSendPresence: defineConnectionsAction<"connections.socketSendPresence", BridgeSocketSendInput, { readonly ok: boolean }>({
    name: "connections.socketSendPresence",
    budget: { capacity: 40, refillPerSecond: 24 },
    detachedAllowed: false,
    allowedRoles: ["companion-chat"],
    validate: validatePresenceSend,
  }),
  socketAck: defineConnectionsAction<"connections.socketAck", BridgeSocketAckInput, { readonly ok: true }>({
    name: "connections.socketAck",
    budget: { capacity: 240, refillPerSecond: 120 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay", "companion-chat"],
    validate: validateSocketAckArgs,
  }),
  socketClose: defineConnectionsAction<"connections.socketClose", BridgeSocketCloseInput, { readonly ok: true }>({
    name: "connections.socketClose",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay", "companion-chat"],
    validate: validateSocketCloseArgs,
  }),
} as const;

export const CONNECTIONS_BRIDGE_EVENTS = {
  "connections.changed": defineConnectionsEvent<
    "connections.changed",
    "connectionsChanged",
    BridgeConnectionsChangedEvent
  >("connections.changed", "connectionsChanged", { audience: "main" }),
  "connections.externalAdd": defineConnectionsEvent<
    "connections.externalAdd",
    "connectionsExternalAdd",
    BridgeExternalAddResult
  >("connections.externalAdd", "connectionsExternalAdd", { audience: "main" }),
  "connections.wake": defineConnectionsEvent<"connections.wake", "connectionsWake", BridgeConnectionsWakeEvent>(
    "connections.wake",
    "connectionsWake",
    { audience: "main" },
  ),
  "connections.socketMessage": defineConnectionsEvent<
    "connections.socketMessage",
    "connectionsSocketMessage",
    BridgeSocketMessageEvent
  >("connections.socketMessage", "connectionsSocketMessage", {
    audience: ["main", "companion-overlay", "companion-chat"],
  }),
  "connections.socketClosed": defineConnectionsEvent<
    "connections.socketClosed",
    "connectionsSocketClosed",
    BridgeSocketClosedEvent
  >("connections.socketClosed", "connectionsSocketClosed", {
    audience: ["main", "companion-overlay", "companion-chat"],
  }),
} as const;
