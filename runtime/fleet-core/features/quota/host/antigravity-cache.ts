import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

import {
  MAX_WINDOWS,
  attachProviderQuotaRisk,
  isQuotaScope,
  sanitizeWindowPeriod,
  withoutLapsedWindows,
} from "@fleet-console/ai-gateway";
import { createDurableJsonStore } from "@fleet-console/infra";
import {
  ANTIGRAVITY_POLL_INTERVAL_MS,
  type ProviderDto,
  type ProviderStatus,
  type QuotaScope,
  type QuotaWindow,
  type WindowId,
} from "@fleet-console/protocol/features/ai-gateway/shared/quota";

export const ANTIGRAVITY_CACHE_FILE_NAME = "antigravity-quota-cache.json";
/** Gateway `MAX_WINDOWS`(8)와 맞춘 공통 버킷 상한. 초과 응답은 자르지 않고 오류로 거절한다. */
export const ANTIGRAVITY_MAX_WINDOWS = MAX_WINDOWS;

/**
 * CLI 조회기(`antigravity-usage.ts`)와 캐시 호스트가 공유하는 고정 오류 코드 화이트리스트.
 * 목록 밖의 임의 CLI 문자열은 정규식으로 거르지 않고 고정 오류 코드(`antigravity_refresh_failed`)로 매핑한다.
 */
export const ANTIGRAVITY_ERROR_CODES = [
  "antigravity_unavailable",
  "antigravity_unsupported_version",
  "antigravity_login_required",
  "antigravity_model_turn_latched",
  "antigravity_wsl_stopped",
  "antigravity_timeout",
  "antigravity_invalid_response",
  "antigravity_refresh_failed",
] as const;

export type AntigravityErrorCode = (typeof ANTIGRAVITY_ERROR_CODES)[number];

/** 초기 미조회 상태 — `fetchedAt`과 `windows`가 없다. */
export const INITIAL_ANTIGRAVITY_QUOTA: ProviderDto = Object.freeze({ status: "ok" });

export interface AntigravityLastGood extends ProviderDto {
  readonly status: "ok";
  readonly windows: readonly QuotaWindow[];
  readonly fetchedAt: number;
}

export interface AntigravityQuotaCacheStore {
  read(scopeKey: string): AntigravityLastGood | undefined;
  write(scopeKey: string, value: AntigravityLastGood): void | Promise<void>;
  clear?(scopeKey: string): void | Promise<void>;
}

export interface AntigravityQuotaCache {
  /** 순수 캐시 읽기. CLI를 절대 호출하지 않는다. */
  read(): ProviderDto;
  /** 표시용 마지막 성공값과 달리, 이번 실행에서 관측한 유효한 수치만 배정에 쓴다. */
  readForRouting(): ProviderDto;
  /**
   * CLI 조회. 자동 조회 주기와 수동 새로고침이 모두 이 길을 지나며, 동시 호출은 single-flight로 CLI를 한 번만 실행한다.
   * 끝나면 다음 자동 조회를 그 시점부터 한 주기 뒤로 다시 잡는다. `dispose()` 뒤에는 CLI를 부르지 않고 현재 값을 돌려준다.
   */
  refresh(): Promise<ProviderDto>;
  syncAuth(signedIn: boolean): Promise<void>;
  /**
   * 자동 조회를 시작한다. 캐시가 없거나 마지막 성공(`fetchedAt`)이 한 주기 이상 지났으면 바로 한 번 조회하고,
   * 아니면 남은 시간 뒤에 조회한다. 두 번째 호출과 `dispose()` 뒤 호출은 무시한다.
   */
  start(): void;
  /** 자동 조회 타이머를 풀고 진행 중인 CLI 자식을 중단시킨 뒤, 그 조회와 디스크 쓰기가 끝나기를 기다린다. */
  dispose(): Promise<void>;
  /** 직렬화된 디스크 쓰기 큐가 비기를 기다린다. */
  flushWrites(): Promise<void>;
}

export interface AntigravityCacheScopeDeps {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}

export interface AntigravityQuotaCacheDeps {
  /** CLI 조회기. `signal`이 중단되면 실행 중인 `agy` 자식을 끝내고 돌아와야 한다. */
  readonly readUsage: (signal: AbortSignal) => Promise<ProviderDto>;
  readonly store?: AntigravityQuotaCacheStore;
  readonly scopeKey?: string;
  readonly now?: () => number;
  /** 자동 조회 주기. 기본값은 `ANTIGRAVITY_POLL_INTERVAL_MS`. */
  readonly pollIntervalMs?: number;
}

const MAX_SCOPES = 8;
const WINDOW_IDS: readonly WindowId[] = ["session", "weekly", "model", "cycle"];
const NON_OK_STATUSES: readonly Exclude<ProviderStatus, "ok">[] = [
  "not_connected",
  "signed_out",
  "expired",
  "no_subscription",
  "stale",
  "error",
];
const ALLOWED_ERROR_CODES: ReadonlySet<string> = new Set(ANTIGRAVITY_ERROR_CODES);
const SCOPE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const LABEL_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} ._/+()-]{0,47}$/u;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function isValidScopeKey(value: unknown): value is string {
  return typeof value === "string" && SCOPE_KEY_PATTERN.test(value) && !FORBIDDEN_KEYS.has(value);
}

/**
 * 토큰·자격 파일을 읽지 않고 실행 환경 좌표만 해시해 캐시 분리 키를 만든다.
 * 원문 경로·사용자명·환경 변수 값은 파일과 DTO에 남기지 않는다.
 */
export function resolveAntigravityCacheScopeKey(deps: AntigravityCacheScopeDeps = {}): string {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const homeDir = deps.homeDir ?? os.homedir();
  const fingerprint = JSON.stringify([
    platform,
    env.WSL_DISTRO_NAME ?? "",
    homeDir,
    env.XDG_CONFIG_HOME ?? "",
    env.APPDATA ?? "",
    env.LOCALAPPDATA ?? "",
    env.AGY_BIN ?? "",
  ]);
  return crypto.createHash("sha256").update(fingerprint).digest("hex");
}

function safeTime(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function sanitizeLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!LABEL_PATTERN.test(trimmed)) return undefined;
  if (/^bearer\s/i.test(trimmed) || trimmed.includes("//")) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return undefined;
  if (/^[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]*$/.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizeAntigravityErrorCode(value: unknown): AntigravityErrorCode | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" && ALLOWED_ERROR_CODES.has(value)
    ? value as AntigravityErrorCode
    : "antigravity_refresh_failed";
}

/**
 * CLI가 생산하는 쿼터 창 필드(`id`, `usedPercent?`, `scope?`, `label?`, `resetsAt?`, `period?`)만 엄격하게 검증한다.
 * `usedPercent`가 없으면 사용률을 모르는 창으로 그대로 두고, 있으면 [0, 100] 유한수여야 한다.
 * 파생 판정(`risk`)은 영속화하지 않으며 읽기 시점에 `fetchedAt` 기준으로 다시 계산한다.
 */
function sanitizeWindow(value: unknown): QuotaWindow | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!WINDOW_IDS.includes(record.id as WindowId)) return undefined;
  const usedPercent = record.usedPercent;
  if (usedPercent !== undefined
    && (typeof usedPercent !== "number" || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100)) {
    return undefined;
  }
  let scope: QuotaScope | undefined;
  if (record.scope !== undefined) {
    if (!isQuotaScope(record.scope)) return undefined;
    scope = record.scope;
  }
  let label: string | undefined;
  if (record.label !== undefined) {
    label = sanitizeLabel(record.label);
    if (label === undefined) return undefined;
  }
  let resetsAt: number | undefined;
  if (record.resetsAt !== undefined) {
    resetsAt = safeTime(record.resetsAt);
    if (resetsAt === undefined) return undefined;
  }
  let period: QuotaWindow["period"];
  if (record.period !== undefined) {
    period = sanitizeWindowPeriod(record.period);
    if (period === undefined) return undefined;
  }
  return {
    id: record.id as WindowId,
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(period !== undefined ? { period } : {}),
  };
}

/**
 * 전체 창 목록을 부분 절단·필터링 없이 검증한다.
 * 빈 배열, 버킷 상한(`ANTIGRAVITY_MAX_WINDOWS`) 초과, 단 하나의 잘못된 창이라도 있으면 전체를 거절한다.
 */
function sanitizeLastGood(value: unknown, fallbackFetchedAt?: number): AntigravityLastGood | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.status !== "ok" || !Array.isArray(record.windows)) return undefined;
  if (record.windows.length === 0 || record.windows.length > ANTIGRAVITY_MAX_WINDOWS) return undefined;
  const fetchedAt = record.fetchedAt === undefined ? safeTime(fallbackFetchedAt) : safeTime(record.fetchedAt);
  if (fetchedAt === undefined) return undefined;
  const windows: QuotaWindow[] = [];
  for (const entry of record.windows) {
    const window = sanitizeWindow(entry);
    if (window === undefined) return undefined;
    windows.push(window);
  }
  return { status: "ok", windows, fetchedAt };
}

interface AntigravityCacheDocument {
  readonly version: 1;
  readonly scopes: Readonly<Record<string, AntigravityLastGood>>;
}

function pruneScopes(scopes: Readonly<Record<string, AntigravityLastGood>>): Record<string, AntigravityLastGood> {
  const entries = Object.entries(scopes)
    .filter(([key]) => isValidScopeKey(key))
    .sort((left, right) => right[1].fetchedAt - left[1].fetchedAt)
    .slice(0, MAX_SCOPES);
  const result: Record<string, AntigravityLastGood> = {};
  for (const [key, value] of entries) result[key] = value;
  return result;
}

function sanitizeDocument(value: unknown): AntigravityCacheDocument {
  const empty: AntigravityCacheDocument = { version: 1, scopes: {} };
  if (typeof value !== "object" || value === null || Array.isArray(value)) return empty;
  const root = value as Record<string, unknown>;
  if (root.version !== 1 || typeof root.scopes !== "object" || root.scopes === null || Array.isArray(root.scopes)) {
    return empty;
  }
  const scopes: Record<string, AntigravityLastGood> = {};
  const raw = root.scopes as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (!isValidScopeKey(key)) continue;
    const entry = sanitizeLastGood(raw[key]);
    if (entry) scopes[key] = entry;
  }
  return { version: 1, scopes: pruneScopes(scopes) };
}

/**
 * Antigravity 마지막 성공 쿼터 전용 영속 저장소.
 * `quota.json`(연결 동의 설정)과 파일을 분리하고, 디렉터리 락 + 원자적 쓰기로 기록한다.
 */
export function createAntigravityQuotaCacheStore(deps: { readonly dataDir: string }): AntigravityQuotaCacheStore {
  const filePath = path.join(deps.dataDir, ANTIGRAVITY_CACHE_FILE_NAME);
  const store = createDurableJsonStore<AntigravityCacheDocument>({
    filePath,
    lockDir: `${filePath}.lock`,
    lockOwnerFileName: "owner.json",
    sanitize: sanitizeDocument,
    sensitivity: "sensitive",
    tempCleanupPrefix: `${ANTIGRAVITY_CACHE_FILE_NAME}.`,
  });
  return {
    read(scopeKey) {
      if (!isValidScopeKey(scopeKey)) return undefined;
      const doc = store.load();
      return Object.prototype.hasOwnProperty.call(doc.scopes, scopeKey) ? doc.scopes[scopeKey] : undefined;
    },
    clear(scopeKey) {
      if (!isValidScopeKey(scopeKey)) return;
      store.update((current) => {
        const scopes = { ...current.scopes };
        delete scopes[scopeKey];
        return { version: 1, scopes };
      });
    },
    write(scopeKey, value) {
      if (!isValidScopeKey(scopeKey)) return;
      const sanitized = sanitizeLastGood(value);
      if (!sanitized) return;
      store.update((current) => ({
        version: 1,
        scopes: pruneScopes({
          ...current.scopes,
          [scopeKey]: sanitized,
        }),
      }));
    },
  };
}

function staleOrError(
  lastSuccess: AntigravityLastGood | null,
  at: number,
  message?: AntigravityErrorCode,
): ProviderDto {
  const failure: ProviderDto = { status: "error", ...(message !== undefined ? { message } : {}) };
  if (lastSuccess === null) return failure;
  return withoutLapsedWindows({ ...lastSuccess, status: "stale", ...(message !== undefined ? { message } : {}) }, at)
    ?? failure;
}

function presentRead(value: ProviderDto, at: number): ProviderDto {
  if (value.status === "stale") {
    const kept = withoutLapsedWindows(value, at);
    if (kept === null) {
      return { status: "error", ...(value.message !== undefined ? { message: value.message } : {}) };
    }
    return attachProviderQuotaRisk(kept, at);
  }
  if (value.status === "ok") {
    if (!value.windows || value.windows.length === 0) return value;
    const kept = withoutLapsedWindows(value, at);
    if (kept === null) return INITIAL_ANTIGRAVITY_QUOTA;
    return attachProviderQuotaRisk(kept, at);
  }
  return value;
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException && error.name === "AbortError")
    || (error instanceof Error && error.name === "AbortError");
}

function parseNonOkResult(raw: unknown): {
  readonly status: Exclude<ProviderStatus, "ok">;
  readonly message?: AntigravityErrorCode;
} {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { status: "error", message: "antigravity_invalid_response" };
  }
  const record = raw as Record<string, unknown>;
  const status = NON_OK_STATUSES.includes(record.status as Exclude<ProviderStatus, "ok">)
    ? record.status as Exclude<ProviderStatus, "ok">
    : "error";
  const message = sanitizeAntigravityErrorCode(record.message);
  return { status, ...(message !== undefined ? { message } : {}) };
}

export function createAntigravityQuotaCache(deps: AntigravityQuotaCacheDeps): AntigravityQuotaCache {
  const now = deps.now ?? Date.now;
  const pollIntervalMs = typeof deps.pollIntervalMs === "number" && Number.isFinite(deps.pollIntervalMs) && deps.pollIntervalMs > 0
    ? deps.pollIntervalMs
    : ANTIGRAVITY_POLL_INTERVAL_MS;
  const scopeKey = deps.scopeKey !== undefined && isValidScopeKey(deps.scopeKey)
    ? deps.scopeKey
    : resolveAntigravityCacheScopeKey();

  let lastSuccess: AntigravityLastGood | null = null;
  if (deps.store) {
    try {
      const restored = deps.store.read(scopeKey);
      if (restored) lastSuccess = sanitizeLastGood(restored) ?? null;
    } catch {
      // 손상되었거나 읽을 수 없는 캐시 파일은 빈 상태로 시작한다.
      lastSuccess = null;
    }
  }

  let current: ProviderDto = lastSuccess ?? INITIAL_ANTIGRAVITY_QUOTA;
  // 디스크 키는 실행 환경만 가른다. 같은 환경에서 계정이 바뀌어도 복원값은 인증 근거가 아니다.
  let observedHere = false;
  let inFlight: Promise<ProviderDto> | null = null;
  let writeChain: Promise<void> = Promise.resolve();
  // 수명 전체에 하나. `dispose()`가 중단하면 실행 중인 `agy` 자식이 끝나고, 이후 조회는 시작하지 않는다.
  const lifetime = new AbortController();
  let account = new AbortController();
  let polling = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const schedulePoll = (delayMs: number): void => {
    if (!polling || lifetime.signal.aborted) return;
    if (pollTimer !== undefined) clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void refresh();
    }, Math.max(0, delayMs));
    // 자동 조회 타이머가 프로세스 종료를 붙잡지 않는다.
    pollTimer.unref?.();
  };

  const persistLastGood = (value: AntigravityLastGood): Promise<void> => {
    const store = deps.store;
    if (!store) return Promise.resolve();
    const next = writeChain.then(async () => {
      await store.write(scopeKey, value);
    }).catch(() => {
      // 디스크 쓰기가 거절되어도 메모리의 최신 성공값과 응답은 유지한다.
    });
    writeChain = next;
    return next;
  };

  const clearPersisted = (): Promise<void> => {
    const store = deps.store;
    if (!store?.clear) return Promise.resolve();
    const next = writeChain.then(async () => {
      await store.clear?.(scopeKey);
    }).catch(() => undefined);
    writeChain = next;
    return next;
  };

  const refresh = (): Promise<ProviderDto> => {
    if (inFlight !== null) return inFlight;
    if (lifetime.signal.aborted) return Promise.resolve(presentRead(current, now()));
    // 수동 새로고침이 먼저 돌면 그 끝에서 다음 자동 조회를 다시 잡으므로, 그사이 예약은 필요 없다.
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
    const signal = AbortSignal.any([lifetime.signal, account.signal]);
    const task = (async (): Promise<ProviderDto> => {
      try {
        const raw: unknown = await deps.readUsage(signal);
        if (signal.aborted) return presentRead(current, now());
        const at = now();
        if (typeof raw === "object" && raw !== null && !Array.isArray(raw) && (raw as Record<string, unknown>).status === "ok") {
          const success = sanitizeLastGood(raw, at);
          if (success) {
            lastSuccess = success;
            current = success;
            observedHere = true;
            await persistLastGood(success);
            return presentRead(current, now());
          }
          current = staleOrError(lastSuccess, at, "antigravity_invalid_response");
          return presentRead(current, at);
        }
        const nonOk = parseNonOkResult(raw);
        if (nonOk.status === "error" || nonOk.status === "stale") {
          current = staleOrError(lastSuccess, at, nonOk.message);
          return presentRead(current, at);
        }
        // 확정된 로그아웃·만료·미연결·구독 없음: 이전 계정의 마지막 성공값과 영속 캐시를 지운다.
        lastSuccess = null;
        observedHere = false;
        current = nonOk;
        await clearPersisted();
        return current;
      } catch (error: unknown) {
        if (signal.aborted) return presentRead(current, now());
        const at = now();
        const code: AntigravityErrorCode = isAbortError(error) ? "antigravity_timeout" : "antigravity_refresh_failed";
        current = staleOrError(lastSuccess, at, code);
        return presentRead(current, at);
      }
    })().finally(() => {
      if (inFlight === task) {
        inFlight = null;
        schedulePoll(pollIntervalMs);
      }
    });
    inFlight = task;
    return task;
  };

  return {
    read(): ProviderDto {
      return presentRead(current, now());
    },
    readForRouting(): ProviderDto {
      const at = now();
      const { status, fetchedAt, windows } = current;
      if (status === "ok" && observedHere) {
        const live = withoutLapsedWindows(current, at);
        if (live !== null) return live;
        if (fetchedAt !== undefined && windows) {
          return { status: "stale", fetchedAt, windows: windows.map(({ id, scope }) => ({ id, ...(scope ? { scope } : {}) })) };
        }
        return { status: "error" };
      }
      if ((status === "ok" || status === "stale" || status === "error") && fetchedAt !== undefined && windows) {
        // 복원·조회 실패 시에는 어느 풀의 관측이 얼마나 오래됐는지만 남긴다.
        return { status: "stale", fetchedAt, windows: windows.map(({ id, scope }) => ({ id, ...(scope ? { scope } : {}) })) };
      }
      return { status };
    },
    refresh,
    async syncAuth(signedIn) {
      // 환경 키는 계정 키가 아니다. 옛 조회·디스크 쓰기가 새 계정에 섞이지 않도록 격리한다.
      account.abort();
      account = new AbortController();
      inFlight = null;
      observedHere = false;
      lastSuccess = null;
      current = signedIn ? INITIAL_ANTIGRAVITY_QUOTA : { status: "signed_out" };
      writeChain = writeChain.then(() => deps.store?.clear?.(scopeKey)).catch(() => undefined);
      if (signedIn) await refresh();
      else schedulePoll(pollIntervalMs);
    },
    start(): void {
      if (polling || lifetime.signal.aborted) return;
      polling = true;
      if (inFlight !== null) return;
      const age = lastSuccess === null ? Number.POSITIVE_INFINITY : now() - lastSuccess.fetchedAt;
      if (age >= pollIntervalMs || age < 0) {
        void refresh();
      } else {
        schedulePoll(pollIntervalMs - age);
      }
    },
    async dispose(): Promise<void> {
      polling = false;
      if (pollTimer !== undefined) {
        clearTimeout(pollTimer);
        pollTimer = undefined;
      }
      lifetime.abort();
      if (inFlight !== null) await inFlight.catch(() => undefined);
      await writeChain;
    },
    flushWrites(): Promise<void> {
      return writeChain;
    },
  };
}
