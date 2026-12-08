import { normalizeFingerprint, parseAccessLink, type ValidatedAccessLink } from "@fleet-console/protocol/remote";

import {
  RelayPinMismatchError,
  executePinnedHttpRequest,
  readIncomingBodyCapped,
  type ConnectionRelay,
} from "./connection-relay.js";
import type { ConnectionRegistry, RegisteredConnection } from "./connection-registry.js";
import { confirmRemoteIdentity } from "./remote-access.js";

/**
 * Desktop 메인 프로세스 join 실행기 및 원격 서버 관리 (`src/connection-join.ts`).
 *
 * - 연결 상태 기계는 메인에 두지 않는다(`@fleet-console/screen/connection` 몫).
 * - 메인은 계약 7.1의 강제 불변식만 집행한다:
 *   1. 같은 서버(`origin`)로 가는 모든 join(추가·재페어링·`"open"`·`"session-lost"`·`"reopen"`)은
 *      서버별 직렬 큐에서 한 번에 하나씩만 실행한다.
 *   2. `"reopen"`은 앞서 돌던 붙기 결과에 편승하지 않고 자기 차례에 자기 join을 보낸다.
 *   3. `"reopen"`이 아닌 붙기가 도는 동안 `closed`가 찍히면 200이 돌아와도 `joined` 대신
 *      `{ kind: "ended", reason: "closed" }`로 돌려준다.
 *   4. `closed === true` 동안 서버로 나가는 join은 `"reopen"` 하나뿐이다. 그 밖의 까닭은
 *      서버에 닿지 않고 즉시 `{ kind: "ended", reason: "closed" }`로 거절한다.
 *   5. 서버별 join 예산(토큰 버킷)을 강제해 문서 쪽 오동작으로도 서버를 두드리지 않게 한다.
 *   6. 원격 추가(`add`)는 링크 파싱 → 평문 TLS 지문 대조 → 메인의 네이티브 지문 확인 대화상자 →
 *      토큰 실린 `POST /api/v1/join` → 명부 등록 순서로 진행하며, 사용자 승인 전에는 어떤 HTTP 요청도 보내지 않는다.
 */

export type JoinCause = "open" | "session-lost" | "reopen";

export type BridgeJoinOutcome =
  | { readonly kind: "joined"; readonly access: "full" | "monitoring" | null }
  | { readonly kind: "pairing-needed" }
  | { readonly kind: "ended"; readonly reason: string }
  | { readonly kind: "unreachable"; readonly retryAfterMs: number | null };

export type AddRemoteConnectionResult =
  | {
    readonly ok: true;
    readonly id: string;
    readonly repaired?: boolean;
  }
  | {
    readonly ok: false;
    readonly reason: string;
    readonly retryAfterMs?: number;
  };

/**
 * 화면 계약 `ServerAddResult`와 1:1 대응하는 공개 결과 모양.
 * 링크·토큰·출처·지문·내부 `repaired` 플래그를 절대 싣지 않는다.
 */
export type ExternalAddResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly reason: string; readonly retryAfterMs?: number };

export function toPublicAddResult(result: AddRemoteConnectionResult): ExternalAddResult {
  if (result.ok) {
    return { ok: true, id: result.id };
  }
  return typeof result.retryAfterMs === "number" && Number.isFinite(result.retryAfterMs)
    ? { ok: false, reason: result.reason, retryAfterMs: result.retryAfterMs }
    : { ok: false, reason: result.reason };
}

export interface ExternalAccessLinkCoordinatorDeps {
  readonly joinExecutor: Pick<ConnectionJoinExecutor, "add">;
  /** OS 링크 처리 직전 창을 드러내는 등 메인 준비 훅(실패해도 링크 처리는 이어간다). */
  readonly onBeforeHandleLink?: () => Promise<void> | void;
  /**
   * OS 링크 추가 결과를 화면 문서로 push한다(`connections.externalAdd`).
   * 성공 시 `registry.commitRemotePairing`이 이미 `connections.changed`를 방출한 뒤 호출되므로,
   * 문서는 `connections.all`에 `id`가 들어간 뒤에 이 결과를 받는다.
   */
  readonly emitExternalAdd: (result: ExternalAddResult) => void;
  readonly log?: (message: string) => void;
}

export interface ExternalAccessLinkCoordinator {
  /** OS(`open-url`·`second-instance`·시작 argv)가 넘긴 `fleet://join…` 링크를 접수한다. */
  enqueue(accessLink: string): void;
  /** 화면 문서가 준비되면 보류된 OS 링크와 미전달 최신 결과를 흘려보낸다. */
  markDocumentReady(): void;
  /** 화면 문서 재적재·종료 시 준비 상태를 내린다(이후 링크는 다시 보류). */
  markDocumentNotReady(): void;
  /** 진행 중인 모든 외부 링크 처리가 끝날 때까지 대기한다(테스트·정리용). */
  whenIdle(): Promise<void>;
}

export interface RemoteApprovalPrompt {
  readonly label: string;
  readonly hostname: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly repairing: boolean;
}

export interface SelfTargetCandidate {
  readonly origin: string;
  readonly fingerprint: string;
}

export interface JoinRateBudget {
  readonly capacity: number;
  readonly refillPerSecond: number;
}

export interface ConnectionJoinExecutorDeps {
  readonly registry: ConnectionRegistry;
  readonly relay?: Pick<ConnectionRelay, "cancelConnection">;
  /** 원격 연결의 join·재join·페어링이 쿠키 커밋까지 끝난 직후 호출한다(예: 셸 능력 게시). 실패해도 join 성공은 유지된다. */
  readonly onJoined?: (connectionId: string, reason: "add" | JoinCause) => Promise<void> | void;
  /** `connections.forget`이 명부·쿠키를 지우기 직전 호출한다(비차단 정리 용도). */
  readonly onBeforeForget?: (connection: RegisteredConnection, cookieHeader: string | null) => void;
  /** 연결이 닫히거나 잊힐 때 소켓 중계 정리 콜백. */
  readonly onConnectionTeardown?: (connectionId: string) => void;
  /** `connections.forget` 시 `c:<id>:` 저장소 접두 삭제 및 푸시 콜백. */
  readonly onRemoveStoragePrefix?: (prefix: string) => void;
  /** 평문 TLS 소켓으로 라이브 인증서 지문을 대조한다(기본값 `confirmRemoteIdentity`). */
  readonly confirmIdentity?: (hostname: string, port: number, fingerprint: string, timeoutMs?: number) => Promise<void>;
  /**
   * 사용자가 원격 서버 지문을 확인하는 메인의 네이티브 대화상자.
   * `true`를 돌려주기 전에는 그 서버로 어떤 HTTP 요청(`POST /api/v1/join` 포함)도 나가지 않는다.
   */
  readonly confirmApproval: (prompt: RemoteApprovalPrompt) => Promise<boolean>;
  /** 원격 서버에 `POST /api/v1/join`을 실행하는 전송 구현(기본값 `executePinnedHttpRequest`). */
  readonly sendJoinRequest?: typeof executePinnedHttpRequest;
  /** 원격 콘솔 세션 목록에 남길 이 기기 이름. */
  readonly deviceName?: string;
  /** 서버별 join 예산(기본값 버스트 3, 분당 12회 = 0.2/초). */
  readonly joinBudget?: JoinRateBudget;
  readonly joinTimeoutMs?: number;
  readonly now?: () => number;
  /**
   * 이 Desktop이 이미 집(로컬) 서버로 들고 있는 대상인지 확인한다(원격 HTTPS 리스너의 지문·출처 포함).
   * 일치하면 자기 자신을 원격으로 추가하지 않도록 `remote_host_is_self`로 거절한다.
   */
  readonly isSelfOrigin?: (target: SelfTargetCandidate) => Promise<boolean> | boolean;
  /** 기존 `known-hosts.json` / 집 Console과 호환 동기화가 필요할 때 호출한다. */
  readonly onKnownHostSync?: {
    readonly added?: (link: ValidatedAccessLink, connection: RegisteredConnection) => Promise<void> | void;
    readonly renamed?: (connection: RegisteredConnection, label: string) => Promise<void> | void;
    readonly forgotten?: (connection: RegisteredConnection) => Promise<void> | void;
  };
  readonly log?: (message: string) => void;
}

export interface ConnectionJoinExecutor {
  /** 토큰 없는 `POST /api/v1/join` 실행(`connections.join`). 결과 종류만 문서에 돌려준다. */
  join(id: string, cause: JoinCause): Promise<BridgeJoinOutcome>;
  /** 영속 `closed = true` 설정(`connections.setClosed`). `false`는 거절한다. */
  setClosed(id: string, closed: boolean): { readonly ok: true };
  /** 액세스 링크 검증 → 지문 대조 → 네이티브 승인 → 토큰 join → 등록/재페어링(`connections.add`). */
  add(accessLink: string): Promise<AddRemoteConnectionResult>;
  /** 원격 서버 이름 변경(`connections.rename`). */
  rename(id: string, label: string): Promise<{ readonly ok: true }>;
  /** 원격 서버 삭제 + `c:<id>:` 저장소 접두 정리(`connections.forget`). */
  forget(id: string): Promise<{ readonly ok: true }>;
}

const JOIN_PATH = "/api/v1/join";
const DEFAULT_JOIN_TIMEOUT_MS = 10_000;
const MAX_JOIN_BODY_BYTES = 64 * 1024;
/** 문서 준비 전 OS가 넘긴 링크 대기열 상한(모바일 `FleetLinkInbox`와 동일한 4개). */
export const MAX_PENDING_EXTERNAL_LINKS = 4;
const DEFAULT_JOIN_BUDGET: JoinRateBudget = {
  capacity: 3,
  refillPerSecond: 12 / 60, // 분당 12회, 버스트 3
};

interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

function parseRetryAfterHeader(raw: string | readonly string[] | undefined, nowMs: number): number | null {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (/^\d+$/u.test(trimmed)) {
    return Math.max(0, Number.parseInt(trimmed, 10) * 1_000);
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.max(0, timestamp - nowMs);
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

export function createConnectionJoinExecutor(deps: ConnectionJoinExecutorDeps): ConnectionJoinExecutor {
  const { registry } = deps;
  const confirmIdentity = deps.confirmIdentity ?? confirmRemoteIdentity;
  const sendJoinRequest = deps.sendJoinRequest ?? executePinnedHttpRequest;
  const budgetSpec = deps.joinBudget ?? DEFAULT_JOIN_BUDGET;
  const timeoutMs = deps.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;
  const now = deps.now ?? (() => Date.now());

  /** 서버별(`origin`) 직렬 실행 큐 — 추가·재페어링·open·session-lost·reopen이 한 줄에 선다. */
  const serverQueues = new Map<string, Promise<void>>();
  /** 서버별 현재 망을 기다리는 진행 중 join의 중단 제어기 — 잊기·다시 페어링이 걸린 join을 즉시 끊는다. */
  const activeJoinAbortByServer = new Map<string, AbortController>();
  /** 서버별(`origin`) join 토큰 버킷 예산. */
  const joinBuckets = new Map<string, BucketState>();

  const abortInFlightJoin = (serverKey: string | null): void => {
    if (!serverKey) return;
    const active = activeJoinAbortByServer.get(serverKey);
    if (active && !active.signal.aborted) {
      active.abort();
    }
  };

  const enqueueForServer = async <T>(serverKey: string, task: () => Promise<T>): Promise<T> => {
    const previous = serverQueues.get(serverKey) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => next);
    serverQueues.set(serverKey, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (serverQueues.get(serverKey) === tail) {
        serverQueues.delete(serverKey);
      }
    }
  };

  const sweepRefilledJoinBuckets = (currentMs: number): void => {
    if (budgetSpec.refillPerSecond <= 0) return;
    for (const [key, entry] of [...joinBuckets.entries()]) {
      const elapsedSec = Math.max(0, (currentMs - entry.lastRefillMs) / 1_000);
      if (entry.tokens + elapsedSec * budgetSpec.refillPerSecond >= budgetSpec.capacity) {
        joinBuckets.delete(key);
      }
    }
  };

  const consumeJoinBudget = (serverKey: string): { readonly ok: true } | { readonly ok: false; readonly retryAfterMs: number } => {
    const currentMs = now();
    sweepRefilledJoinBuckets(currentMs);
    let state = joinBuckets.get(serverKey);
    if (!state) {
      state = { tokens: budgetSpec.capacity, lastRefillMs: currentMs };
      joinBuckets.set(serverKey, state);
    } else {
      const elapsedSec = Math.max(0, (currentMs - state.lastRefillMs) / 1_000);
      state.tokens = Math.min(budgetSpec.capacity, state.tokens + elapsedSec * budgetSpec.refillPerSecond);
      state.lastRefillMs = currentMs;
    }
    if (state.tokens < 1) {
      const missing = 1 - state.tokens;
      const waitMs = budgetSpec.refillPerSecond > 0
        ? Math.max(1_000, Math.ceil((missing / budgetSpec.refillPerSecond) * 1_000))
        : 60_000;
      return { ok: false, retryAfterMs: waitMs };
    }
    state.tokens -= 1;
    return { ok: true };
  };

  const teardownConnection = (id: string): void => {
    deps.relay?.cancelConnection(id);
    deps.onConnectionTeardown?.(id);
  };

  const join = async (id: string, cause: JoinCause): Promise<BridgeJoinOutcome> => {
    const initial = registry.get(id);
    if (!initial) {
      return { kind: "unreachable", retryAfterMs: null };
    }
    if (!initial.approved) {
      return { kind: "pairing-needed" };
    }
    if (!initial.requiresJoin) {
      return { kind: "joined", access: "full" };
    }
    if (!initial.origin || !initial.fingerprint) {
      return { kind: "pairing-needed" };
    }

    const serverKey = initial.origin;
    // 서버별로 줄을 세운다. "reopen"은 앞서 돌던 붙기에 편승하지 않고 자기 차례에 자기 join을 실행한다.
    return enqueueForServer(serverKey, async (): Promise<BridgeJoinOutcome> => {
      const current = registry.get(id);
      if (!current) return { kind: "unreachable", retryAfterMs: null };
      if (!current.approved || !current.origin || !current.fingerprint) {
        return { kind: "pairing-needed" };
      }

      // closed 동안 서버에 닿을 수 있는 join은 오직 "reopen" 하나뿐이다.
      // 그 밖의 까닭은 서버에 나가지 않고 반드시 ended(reason: "closed")로 답한다(unreachable이면 문서가 재시도함).
      if (current.closed && cause !== "reopen") {
        return { kind: "ended", reason: "closed" };
      }

      const budget = consumeJoinBudget(serverKey);
      if (!budget.ok) {
        deps.log?.(`connection-join budget exhausted id=${id} cause=${cause}`);
        return { kind: "unreachable", retryAfterMs: budget.retryAfterMs };
      }

      const creds = registry.snapshotRequestCredentials(id);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (creds?.cookieHeader) {
        headers.Cookie = creds.cookieHeader;
      }

      const payload = deps.deviceName ? JSON.stringify({ device: deps.deviceName }) : "{}";
      const attemptAbort = new AbortController();
      activeJoinAbortByServer.set(serverKey, attemptAbort);

      let response;
      let bodyBuffer: Buffer;
      try {
        response = await sendJoinRequest({
          origin: current.origin,
          expectedFingerprint: current.fingerprint,
          method: "POST",
          pathWithSearch: JOIN_PATH,
          headers,
          body: payload,
          signal: attemptAbort.signal,
          agent: false,
          timeoutMs,
        });
        bodyBuffer = await readIncomingBodyCapped(response.stream, MAX_JOIN_BODY_BYTES);
      } catch (error: unknown) {
        if (error instanceof RelayPinMismatchError) {
          deps.log?.(`connection-join pin mismatch id=${id}`);
          return { kind: "pairing-needed" };
        }
        return { kind: "unreachable", retryAfterMs: null };
      } finally {
        if (activeJoinAbortByServer.get(serverKey) === attemptAbort) {
          activeJoinAbortByServer.delete(serverKey);
        }
      }

      const json = parseJsonRecord(bodyBuffer);

      if (response.status >= 200 && response.status < 300) {
        // non-reopen 붙기가 도는 동안 401(reason) 또는 setClosed(true)로 closed가 찍혔으면
        // 같은 쿠키 잠금 안에서 원자적으로 감지해 쿠키를 반영하지 않고 ended(reason: "closed")로 돌려준다.
        // "reopen" 성공이면 같은 잠금 안에서 쿠키 저장 + cookieGeneration 증가 + closed 해제를 응답 반환 전에 끝낸다.
        const commit = await registry.commitJoinCookies(id, response.setCookies, {
          rejectIfClosed: cause !== "reopen",
          clearClosed: cause === "reopen",
        });
        if (!commit.committed) {
          return commit.closed
            ? { kind: "ended", reason: "closed" }
            : { kind: "unreachable", retryAfterMs: null };
        }
        const access = json?.access === "full" || json?.access === "monitoring" ? json.access : null;
        if (deps.onJoined) {
          try {
            await deps.onJoined(id, cause);
          } catch {
            // 셸 능력 게시 실패가 join 성공을 뒤집지 않는다.
          }
          const latestAfter = registry.get(id);
          if (!latestAfter) {
            return { kind: "unreachable", retryAfterMs: null };
          }
          if (latestAfter.closed) {
            return { kind: "ended", reason: "closed" };
          }
        }
        return { kind: "joined", access };
      }

      if (response.status === 401) {
        const reason = typeof json?.reason === "string" && json.reason.trim().length > 0
          ? json.reason.trim()
          : null;
        if (reason !== null) {
          registry.markClosed(id);
          teardownConnection(id);
          return { kind: "ended", reason };
        }
        if (response.setCookies.length > 0) {
          await registry.commitJoinCookies(id, response.setCookies);
        }
        return { kind: "pairing-needed" };
      }

      if (response.status === 403) {
        return { kind: "pairing-needed" };
      }

      if (response.status === 409) {
        // 1.0 서버는 토큰 없는 join에 409를 내지 않는다(`control_held`는 core `12f07d026`에서 제거된
        // 옛 서버 규칙). 계약 밖 409 응답은 재시도 루프("unreachable")를 피하기 위해 ended로 닫아 둔다.
        const errorCode = typeof json?.error === "string" && json.error.trim().length > 0
          ? json.error.trim()
          : "conflict";
        return { kind: "ended", reason: errorCode };
      }

      if (response.status === 429 || response.status === 503) {
        return {
          kind: "unreachable",
          retryAfterMs: parseRetryAfterHeader(response.headers["retry-after"], now()),
        };
      }

      return { kind: "unreachable", retryAfterMs: null };
    });
  };

  const setClosed = (id: string, closed: boolean): { readonly ok: true } => {
    if (closed !== true) {
      throw new Error("bridge_rejected:invalid_args");
    }
    const existing = registry.get(id);
    if (!existing || !existing.requiresJoin) {
      throw new Error("bridge_rejected:invalid_args");
    }
    registry.markClosed(id);
    teardownConnection(id);
    return { ok: true };
  };

  const add = async (accessLink: string): Promise<AddRemoteConnectionResult> => {
    let link: ValidatedAccessLink;
    try {
      link = parseAccessLink(accessLink);
    } catch {
      return { ok: false, reason: "pairing_target_invalid" };
    }

    // 자기 집 서버나 관리 대상 출처(집 서버의 원격 HTTPS 리스너 포함)를 원격으로 추가하는 것은 거절한다.
    const existingByOrigin = registry.findByOrigin(link.origin);
    if (existingByOrigin && (!existingByOrigin.requiresJoin || existingByOrigin.kind === "home")) {
      return { ok: false, reason: "remote_host_is_self" };
    }
    if (deps.isSelfOrigin) {
      let isSelf = false;
      try {
        isSelf = await deps.isSelfOrigin({ origin: link.origin, fingerprint: link.fingerprint });
      } catch {
        isSelf = false;
      }
      if (isSelf) {
        return { ok: false, reason: "remote_host_is_self" };
      }
    }

    // 1. 평문 TLS 소켓으로 라이브 인증서 지문을 먼저 대조한다(HTTP 요청 없음).
    try {
      await confirmIdentity(link.hostname, link.port, link.fingerprint, timeoutMs);
    } catch (error: unknown) {
      const code = error instanceof Error ? error.message : "";
      if (code === "remote_link_fingerprint_mismatch") {
        return { ok: false, reason: "pin_mismatch" };
      }
      return { ok: false, reason: "unreachable" };
    }

    // 2. 메인의 네이티브 지문 확인 대화상자. 승인 전에는 서버로 어떤 HTTP 요청도 보내지 않는다.
    const repairing = existingByOrigin !== null;
    let approved = false;
    try {
      approved = await deps.confirmApproval({
        label: existingByOrigin?.label ?? link.label,
        hostname: link.hostname,
        port: link.port,
        fingerprint: link.fingerprint,
        repairing,
      });
    } catch {
      approved = false;
    }
    if (!approved) {
      return { ok: false, reason: "approval_canceled" };
    }

    // 3. 승인된 뒤에야 서버별 join 직렬 큐에서 토큰이 실린 POST /api/v1/join을 보낸다.
    //    이미 같은 서버에 걸려 있는 join이 있으면 연결을 끊어 기다리지 않고 자기 차례를 받는다(순서 보장은 유지).
    abortInFlightJoin(link.origin);
    return enqueueForServer(link.origin, async (): Promise<AddRemoteConnectionResult> => {
      const latestExisting = registry.findByOrigin(link.origin);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      // 이미 등록된 원격을 다시 페어링할 때, 옛 페어링 쿠키는 새 링크의 지문이 저장된 지문과 같을 때만 싣는다.
      // - 지문이 같으면 core 토큰 join(`features/remote-access/host/pairing-routes.ts` 122~149행)이
      //   같은 기기의 자기 교체로 처리해 PAIRED_DEVICE_LIMIT에 닿아 있어도 순증가 0으로 통과한다.
      // - 지문이 다르면 옛 쿠키는 옛 신원이 발급한 자격이므로 가짜 링크·다른 서버로 새지 않게 싣지 않고
      //   토큰만으로 join한다(409 `paired_device_limit`가 돌아오면 아래에서 `paired_device_limit`로 안내).
      const normalizedLinkFp = normalizeFingerprint(link.fingerprint);
      const sameIdentityRepair = latestExisting !== null
        && latestExisting.fingerprint !== null
        && normalizeFingerprint(latestExisting.fingerprint) === normalizedLinkFp;
      if (sameIdentityRepair) {
        const creds = registry.snapshotRequestCredentials(latestExisting.id);
        if (creds?.cookieHeader) {
          headers.Cookie = creds.cookieHeader;
        }
      }

      const body = JSON.stringify({
        token: link.token,
        ...(deps.deviceName ? { device: deps.deviceName } : {}),
      });

      const attemptAbort = new AbortController();
      activeJoinAbortByServer.set(link.origin, attemptAbort);

      let response;
      let bodyBuffer: Buffer;
      try {
        response = await sendJoinRequest({
          origin: link.origin,
          expectedFingerprint: link.fingerprint,
          method: "POST",
          pathWithSearch: JOIN_PATH,
          headers,
          body,
          signal: attemptAbort.signal,
          agent: false,
          timeoutMs,
        });
        bodyBuffer = await readIncomingBodyCapped(response.stream, MAX_JOIN_BODY_BYTES);
      } catch (error: unknown) {
        if (error instanceof RelayPinMismatchError) {
          return { ok: false, reason: "pin_mismatch" };
        }
        return { ok: false, reason: "unreachable" };
      } finally {
        if (activeJoinAbortByServer.get(link.origin) === attemptAbort) {
          activeJoinAbortByServer.delete(link.origin);
        }
      }

      const json = parseJsonRecord(bodyBuffer);

      // 실패 사유는 `ServerAddResult` 표의 12개 코드로만 정규화해 원격 서버의 임의 문자열이 문서로 넘어가게 두지 않는다.
      if (response.status === 401) {
        return { ok: false, reason: "remote_link_rejected" };
      }
      if (response.status === 403) {
        return { ok: false, reason: "host_mismatch" };
      }
      if (response.status === 409) {
        if (json?.error === "paired_device_limit") {
          return { ok: false, reason: "paired_device_limit" };
        }
        // 1.0 계약 밖 409(알 수 없는 코드·누락)는 서버 임의 문자열을 넘기지 않고 unreachable로 닫는다.
        return { ok: false, reason: "unreachable" };
      }
      if (response.status === 429) {
        const retryAfterMs = parseRetryAfterHeader(response.headers["retry-after"], now());
        return retryAfterMs !== null
          ? { ok: false, reason: "too_many_attempts", retryAfterMs }
          : { ok: false, reason: "too_many_attempts" };
      }
      if (response.status === 503) {
        const retryAfterMs = parseRetryAfterHeader(response.headers["retry-after"], now());
        return retryAfterMs !== null
          ? { ok: false, reason: "busy", retryAfterMs }
          : { ok: false, reason: "busy" };
      }
      if (response.status < 200 || response.status >= 300) {
        return { ok: false, reason: "unreachable" };
      }

      // 2xx라도 본문이 계약 밖(JSON이 아니거나 access가 full/monitoring이 아님)이면 등록하지 않고 unreachable로 끝낸다.
      if (json === null || (json.access !== "full" && json.access !== "monitoring")) {
        return { ok: false, reason: "unreachable" };
      }

      // 쿠키 정책 검증 + 명부 등록/재페어링 + 영속 저장을 원자적으로 커밋한다.
      // 실패 시 반쯤 등록된 항목이나 쿠키를 남기지 않고 예외도 밖으로 던지지 않는다.
      let committed;
      try {
        committed = await registry.commitRemotePairing({
          origin: link.origin,
          hostname: link.hostname,
          port: link.port,
          fingerprint: link.fingerprint,
          label: link.label,
          setCookieHeaders: response.setCookies,
          clearClosed: true,
        });
      } catch (error: unknown) {
        deps.log?.(`connection-join commitRemotePairing failed: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: false, reason: "remote_target_persist_failed" };
      }
      if (!committed.ok) {
        return { ok: false, reason: committed.reason };
      }

      const { connection, repaired } = committed;
      deps.relay?.cancelConnection(connection.id);
      if (deps.onJoined) {
        try {
          await deps.onJoined(connection.id, "add");
        } catch {
          // 셸 능력 게시 실패가 페어링 성공을 뒤집지 않는다.
        }
      }

      try {
        await deps.onKnownHostSync?.added?.(link, connection);
      } catch (error: unknown) {
        deps.log?.(`known-hosts sync on add failed: ${error instanceof Error ? error.message : String(error)}`);
      }

      return repaired
        ? { ok: true, id: connection.id, repaired: true }
        : { ok: true, id: connection.id };
    });
  };

  const rename = async (id: string, label: string): Promise<{ readonly ok: true }> => {
    const updated = registry.rename(id, label);
    if (!updated) {
      throw new Error("bridge_rejected:invalid_args");
    }
    try {
      await deps.onKnownHostSync?.renamed?.(updated, updated.label);
    } catch (error: unknown) {
      deps.log?.(`known-hosts sync on rename failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  };

  const forget = async (id: string): Promise<{ readonly ok: true }> => {
    const existing = registry.get(id);
    if (!existing || existing.kind === "home" || existing.managedKey !== null) {
      throw new Error("bridge_rejected:invalid_args");
    }
    // 걸려 있는 join이 있으면 먼저 망 연결을 끊어 사람이 응답 없는 서버를 기다리지 않게 한다.
    abortInFlightJoin(existing.origin);
    const forgetCreds = existing.requiresJoin && !existing.closed
      ? registry.snapshotRequestCredentials(id)
      : null;
    try {
      deps.onBeforeForget?.(existing, forgetCreds?.cookieHeader ?? null);
    } catch {
      // 잊기 전 최선 노력 정리 실패가 forget 동작을 막지 않는다.
    }
    const { removed, connection } = registry.forget(id);
    if (!removed || !connection) {
      throw new Error("bridge_rejected:invalid_args");
    }
    teardownConnection(id);
    deps.onRemoveStoragePrefix?.(`c:${id}:`);
    try {
      await deps.onKnownHostSync?.forgotten?.(connection);
    } catch (error: unknown) {
      deps.log?.(`known-hosts sync on forget failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: true };
  };

  return {
    join,
    setClosed,
    add,
    rename,
    forget,
  };
}

/**
 * OS가 앱으로 넘긴 `fleet://join…` 링크를 화면의 `connections.add`와 완전히 같은 `joinExecutor.add()`
 * 경로(평문 TLS 지문 대조 → 네이티브 지문 확인 대화상자 → 서버별 직렬 join 큐)로 처리하고,
 * 끝난 순서대로 `ServerAddResult` 모양의 결과를 화면 문서로 push한다.
 */
export function createExternalAccessLinkCoordinator(
  deps: ExternalAccessLinkCoordinatorDeps,
): ExternalAccessLinkCoordinator {
  let documentReady = false;
  const pendingLinks: string[] = [];
  const inFlight = new Set<Promise<void>>();
  let pendingResultWhileNotReady: ExternalAddResult | null = null;

  const deliverResult = (result: ExternalAddResult): void => {
    if (!documentReady) {
      // 문서가 재적재 중이면 마지막 결과 하나만 보관했다가 준비 직후 전달한다.
      pendingResultWhileNotReady = result;
      return;
    }
    deps.emitExternalAdd(result);
  };

  const processLink = (accessLink: string): void => {
    const task = (async () => {
      try {
        await deps.onBeforeHandleLink?.();
      } catch (error: unknown) {
        deps.log?.(`external access link prep failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      let outcome: AddRemoteConnectionResult;
      try {
        outcome = await deps.joinExecutor.add(accessLink);
      } catch (error: unknown) {
        deps.log?.(`external access link add failed: ${error instanceof Error ? error.message : String(error)}`);
        outcome = { ok: false, reason: "unreachable" };
      }
      deliverResult(toPublicAddResult(outcome));
    })().finally(() => {
      inFlight.delete(task);
    });
    inFlight.add(task);
  };

  return {
    enqueue(accessLink: string): void {
      if (typeof accessLink !== "string" || accessLink.trim().length === 0) return;
      if (!documentReady) {
        // 대기 중인 링크와 완전히 같은 문자열이면 하나로 합친다(최신 순위로 이동).
        const existingIndex = pendingLinks.indexOf(accessLink);
        if (existingIndex !== -1) {
          pendingLinks.splice(existingIndex, 1);
          pendingLinks.push(accessLink);
          return;
        }
        let dropped = 0;
        while (pendingLinks.length >= MAX_PENDING_EXTERNAL_LINKS) {
          pendingLinks.shift();
          dropped += 1;
        }
        pendingLinks.push(accessLink);
        if (dropped > 0) {
          // 링크 내용·토큰·주소·지문은 일절 기록하지 않고 버린 개수만 남긴다.
          deps.log?.(`external access link pending queue overflow: dropped=${dropped}`);
        }
        return;
      }
      processLink(accessLink);
    },

    markDocumentReady(): void {
      documentReady = true;
      if (pendingResultWhileNotReady !== null) {
        const latest = pendingResultWhileNotReady;
        pendingResultWhileNotReady = null;
        deps.emitExternalAdd(latest);
      }
      if (pendingLinks.length > 0) {
        for (const link of pendingLinks.splice(0)) {
          processLink(link);
        }
      }
    },

    markDocumentNotReady(): void {
      documentReady = false;
    },

    async whenIdle(): Promise<void> {
      while (inFlight.size > 0) {
        await Promise.all([...inFlight]);
      }
    },
  };
}

/**
 * 집 서버의 루프백 `GET /api/v1/access-links` 응답(`fingerprint`와 `listener.origin`)을 조회해
 * 액세스 링크가 이 Desktop의 집 서버(다른 LAN IP·호스트 이름·인터페이스로 접속하는 경우 포함)인지 판정한다.
 * - 링크의 정규화된 지문이 집 서버 원격 리스너 지문과 같거나, 출처가 같으면 `true` → `remote_host_is_self`(요청 0건).
 * - 이 GET은 루프백 게이트만 요구하므로 메인에서 인증 없이 읽으며, 응답의 다른 값(기기·링크·주소 등)은
 *   판정에만 쓰고 저장하거나 문서로 보내지 않는다.
 * - 집 서버가 아직 없거나 조회 실패 시에는 `false`를 돌려 정상 원격 추가를 막지 않는다.
 */
export function createHomeSelfOriginChecker(
  getHomeOrigin: () => string | null,
  options: { readonly timeoutMs?: number } = {},
): (target: SelfTargetCandidate) => Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  return async (target: SelfTargetCandidate): Promise<boolean> => {
    const homeOrigin = getHomeOrigin();
    if (!homeOrigin) return false;
    if (target.origin === homeOrigin) return true;
    let targetFingerprint: string | null = null;
    try {
      targetFingerprint = normalizeFingerprint(target.fingerprint);
    } catch {
      targetFingerprint = null;
    }
    try {
      const response = await executePinnedHttpRequest({
        origin: homeOrigin,
        expectedFingerprint: null,
        method: "GET",
        pathWithSearch: "/api/v1/access-links",
        headers: { Accept: "application/json" },
        agent: false,
        timeoutMs,
      });
      const body = await readIncomingBodyCapped(response.stream, MAX_JOIN_BODY_BYTES);
      if (response.status < 200 || response.status >= 300) return false;
      const parsed = parseJsonRecord(body);
      if (!parsed) return false;
      if (targetFingerprint !== null && typeof parsed.fingerprint === "string" && parsed.fingerprint.length > 0) {
        try {
          if (normalizeFingerprint(parsed.fingerprint) === targetFingerprint) {
            return true;
          }
        } catch {
          // ignore malformed fingerprint
        }
      }
      const listener = parsed.listener;
      if (typeof listener === "object" && listener !== null && !Array.isArray(listener)) {
        const remoteOrigin = (listener as { readonly origin?: unknown }).origin;
        if (typeof remoteOrigin === "string" && remoteOrigin === target.origin) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  };
}
