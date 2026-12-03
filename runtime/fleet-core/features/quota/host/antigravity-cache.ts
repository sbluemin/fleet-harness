import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

import { createDurableJsonStore } from "@fleet-console/infra";
import type {
  CredentialMethod,
  CreditBalance,
  ProviderDto,
  ProviderStatus,
  QuotaScope,
  QuotaWindow,
  ResetCredits,
  WindowId,
} from "@fleet-console/protocol/features/ai-gateway/shared/quota";

export const ANTIGRAVITY_CACHE_FILE_NAME = "antigravity-quota-cache.json";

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
}

export interface AntigravityQuotaCache {
  /** 순수 캐시 읽기. CLI를 절대 호출하지 않는다. */
  read(): ProviderDto;
  /** 명시적 수동 새로고침. 동시 호출은 single-flight로 한 번만 실행한다. */
  refresh(): Promise<ProviderDto>;
  /** 직렬화된 디스크 쓰기 큐가 비기를 기다린다. */
  flushWrites(): Promise<void>;
}

export interface AntigravityCacheScopeDeps {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
}

export interface AntigravityQuotaCacheDeps {
  readonly readUsage: () => Promise<ProviderDto>;
  readonly store?: AntigravityQuotaCacheStore;
  readonly scopeKey?: string;
  readonly now?: () => number;
}

const MAX_WINDOWS = 16;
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
const SCOPE_SLUG_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SCOPE_KEY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const FALLBACK_ERROR_CODE = "antigravity_refresh_failed";
const TIMEOUT_ERROR_CODE = "antigravity_timeout";
const INVALID_RESPONSE_CODE = "antigravity_invalid_response";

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

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safeTime(value: unknown): number | undefined {
  const time = finite(value);
  return time !== undefined && time >= 0 && Number.isSafeInteger(time) ? time : undefined;
}

function isQuotaScope(value: unknown): value is QuotaScope {
  if (typeof value !== "string") return false;
  if (value === "auto") return true;
  if (value.startsWith("model:")) return SCOPE_SLUG_PATTERN.test(value.slice("model:".length));
  if (value.startsWith("pool:")) return SCOPE_SLUG_PATTERN.test(value.slice("pool:".length));
  return false;
}

function looksSensitive(value: string): boolean {
  if (/[\r\n\0]/.test(value)) return true;
  if (/\bbearer\s+\S+/i.test(value)) return true;
  if (/(?:access|refresh|id)_token|ya29\.|AIza[0-9A-Za-z_-]{10,}|(?:^|[^A-Za-z0-9])(?:sk-|ghp_)[A-Za-z0-9_-]{8,}/i.test(value)) return true;
  if (/[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]*/.test(value)) return true;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(value)) return true;
  if (/(?:^|[\s"'=(])(?:\/(?:Users|home|var|tmp|private|etc|opt|mnt|usr|Applications)\/|~\/|[A-Za-z]:[\\/]|\\\\)/.test(value)) return true;
  return false;
}

function sanitizeLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 48) return undefined;
  if (looksSensitive(trimmed)) return undefined;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizePlan(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 .+-]{0,31}$/.test(trimmed)) return undefined;
  if (/^\d+$/.test(trimmed)) return undefined;
  if (looksSensitive(trimmed)) return undefined;
  return trimmed;
}

function sanitizeMessage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > 120 || looksSensitive(trimmed)) return FALLBACK_ERROR_CODE;
  return trimmed;
}

function sanitizeWindow(value: unknown): QuotaWindow | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (!WINDOW_IDS.includes(record.id as WindowId)) return undefined;
  const usedPercent = finite(record.usedPercent);
  if (usedPercent === undefined || usedPercent < 0 || usedPercent > 100) return undefined;
  const rawScope = record.scope;
  const scope = isQuotaScope(rawScope) ? rawScope : undefined;
  if (rawScope !== undefined && scope === undefined) return undefined;
  const label = sanitizeLabel(record.label);
  const resetsAt = safeTime(record.resetsAt);
  let period: QuotaWindow["period"];
  if (typeof record.period === "object" && record.period !== null && !Array.isArray(record.period)) {
    const raw = record.period as Record<string, unknown>;
    const durationMs = finite(raw.durationMs);
    const durationBasis = raw.durationBasis === "upstream" || raw.durationBasis === "catalog"
      ? raw.durationBasis
      : undefined;
    if (durationMs !== undefined && durationMs > 0 && durationBasis !== undefined) {
      const startsAt = safeTime(raw.startsAt);
      const startsAtBasis = raw.startsAtBasis === "upstream" || raw.startsAtBasis === "derived"
        ? raw.startsAtBasis
        : undefined;
      period = {
        durationMs,
        durationBasis,
        ...(startsAt !== undefined ? { startsAt } : {}),
        ...(startsAtBasis !== undefined ? { startsAtBasis } : {}),
      };
    }
  }
  let amounts: QuotaWindow["amounts"];
  if (typeof record.amounts === "object" && record.amounts !== null && !Array.isArray(record.amounts)) {
    const raw = record.amounts as Record<string, unknown>;
    if (
      typeof raw.used === "string"
      && typeof raw.limit === "string"
      && /^[0-9]+(?:\.[0-9]+)?$/.test(raw.used)
      && /^[0-9]+(?:\.[0-9]+)?$/.test(raw.limit)
      && raw.used.length <= 32
      && raw.limit.length <= 32
    ) {
      amounts = { used: raw.used, limit: raw.limit };
    }
  }
  return {
    id: record.id as WindowId,
    usedPercent,
    ...(scope !== undefined ? { scope } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(period !== undefined ? { period } : {}),
    ...(record.isAggregate === true ? { isAggregate: true } : {}),
    ...(amounts !== undefined ? { amounts } : {}),
  };
}

function sanitizeCredits(value: unknown): ResetCredits | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const available = finite(raw.available);
  if (available === undefined || available < 0 || !Number.isSafeInteger(available)) return undefined;
  const nextExpiresAt = safeTime(raw.nextExpiresAt);
  return { available, ...(nextExpiresAt !== undefined ? { nextExpiresAt } : {}) };
}

function sanitizeCreditBalance(value: unknown): CreditBalance | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const overage = raw.overageLimitReached === true ? { overageLimitReached: true as const } : {};
  if (raw.unlimited === true) return { unlimited: true, ...overage };
  if (
    raw.unlimited !== false
    || typeof raw.balance !== "string"
    || !/^-?[0-9]{1,24}(?:\.[0-9]{1,12})?$/.test(raw.balance)
  ) {
    return undefined;
  }
  return { unlimited: false, balance: raw.balance, ...overage };
}

function sanitizeLastGood(value: unknown, fallbackFetchedAt?: number): AntigravityLastGood | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.status !== "ok" || !Array.isArray(record.windows)) return undefined;
  const fetchedAt = safeTime(record.fetchedAt) ?? safeTime(fallbackFetchedAt);
  if (fetchedAt === undefined) return undefined;
  const windows = record.windows
    .slice(0, MAX_WINDOWS)
    .map((entry) => sanitizeWindow(entry))
    .filter((entry): entry is QuotaWindow => entry !== undefined);
  if (windows.length === 0) return undefined;
  const plan = sanitizePlan(record.plan);
  const method: CredentialMethod | undefined = record.method === "keychain" || record.method === "file"
    ? record.method
    : undefined;
  const cycleDays = safeTime(record.cycleDays);
  const credits = sanitizeCredits(record.credits);
  const creditBalance = sanitizeCreditBalance(record.creditBalance);
  return {
    status: "ok",
    windows,
    fetchedAt,
    ...(plan !== undefined ? { plan } : {}),
    ...(method !== undefined ? { method } : {}),
    ...(cycleDays !== undefined && cycleDays > 0 ? { cycleDays } : {}),
    ...(credits !== undefined ? { credits } : {}),
    ...(creditBalance !== undefined ? { creditBalance } : {}),
  };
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

function failureDto(
  lastSuccess: AntigravityLastGood | null,
  status: Exclude<ProviderStatus, "ok">,
  message?: string,
): ProviderDto {
  if (lastSuccess !== null) {
    return {
      ...lastSuccess,
      status,
      ...(message !== undefined ? { message } : {}),
    };
  }
  return {
    status,
    ...(message !== undefined ? { message } : {}),
  };
}

function isAbortError(error: unknown): boolean {
  return (error instanceof DOMException && error.name === "AbortError")
    || (error instanceof Error && error.name === "AbortError");
}

function sanitizeNonOkResult(
  raw: unknown,
  lastSuccess: AntigravityLastGood | null,
): ProviderDto {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return failureDto(lastSuccess, "error", INVALID_RESPONSE_CODE);
  }
  const record = raw as Record<string, unknown>;
  const status = NON_OK_STATUSES.includes(record.status as Exclude<ProviderStatus, "ok">)
    ? record.status as Exclude<ProviderStatus, "ok">
    : "error";
  const message = sanitizeMessage(record.message);
  return failureDto(lastSuccess, status, message);
}

export function createAntigravityQuotaCache(deps: AntigravityQuotaCacheDeps): AntigravityQuotaCache {
  const now = deps.now ?? Date.now;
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
  let inFlight: Promise<ProviderDto> | null = null;
  let writeChain: Promise<void> = Promise.resolve();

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

  const applyResult = async (raw: unknown): Promise<ProviderDto> => {
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const record = raw as Record<string, unknown>;
      if (record.status === "ok") {
        const success = sanitizeLastGood(record, now());
        if (success) {
          lastSuccess = success;
          current = success;
          await persistLastGood(success);
          return current;
        }
        // `windows`가 명시적으로 빈 배열이고 이전 성공값이 없을 때만 빈 성공을 그대로 전한다.
        if (Array.isArray(record.windows) && record.windows.length === 0 && lastSuccess === null) {
          const fetchedAt = safeTime(record.fetchedAt) ?? now();
          const plan = sanitizePlan(record.plan);
          current = {
            status: "ok",
            windows: [],
            fetchedAt,
            ...(plan !== undefined ? { plan } : {}),
          };
          return current;
        }
        current = failureDto(lastSuccess, "error", INVALID_RESPONSE_CODE);
        return current;
      }
    }
    current = sanitizeNonOkResult(raw, lastSuccess);
    return current;
  };

  return {
    read(): ProviderDto {
      return current;
    },
    refresh(): Promise<ProviderDto> {
      if (inFlight !== null) return inFlight;
      const task = (async (): Promise<ProviderDto> => {
        try {
          const raw = await deps.readUsage();
          return await applyResult(raw);
        } catch (error: unknown) {
          const code = isAbortError(error) ? TIMEOUT_ERROR_CODE : FALLBACK_ERROR_CODE;
          current = failureDto(lastSuccess, "error", code);
          return current;
        }
      })().finally(() => {
        if (inFlight === task) inFlight = null;
      });
      inFlight = task;
      return task;
    },
    flushWrites(): Promise<void> {
      return writeChain;
    },
  };
}
