import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { createDurableJsonStore } from "@fleet-console/infra";

import type { CreditBalance, CredentialMethod, ProviderSuccess, QuotaWindow, ResetCredits, WindowId } from "./types.js";
import { isQuotaScope, titleCase } from "./windows.js";

/**
 * 공급자별 마지막 성공 사용량. 자리는 호스트가 넘긴다 — 이 모듈은 데이터 루트를 찾지 않는다.
 * 자격·토큰·key 응답 원본은 항목에 없다. 깨진 파일은 빈 스냅샷으로 읽는다.
 */
export interface QuotaLastGoodStore {
  read(): LastGoodEntries;
  write(providers: LastGoodEntries): void;
}

export type CodexQuotaKey = `codex:${string}`;
type LastGoodEntries = Partial<Record<QuotaLastGoodProviderId | CodexQuotaKey, ProviderSuccess>>;

/** 슬롯을 재연결하면 새 자리다. 파일 키에 연결 식별자나 표시 정보를 직접 쓰지 않는다. */
export function codexQuotaKey(id: string, connectionKey: string): CodexQuotaKey {
  return `codex:${createHash("sha256").update(JSON.stringify([id, connectionKey])).digest("hex")}`;
}

export const QUOTA_LAST_GOOD_PROVIDERS = [
  "claude",
  "codex",
] as const;

export type QuotaLastGoodProviderId = (typeof QUOTA_LAST_GOOD_PROVIDERS)[number];

const WINDOW_IDS: readonly WindowId[] = ["session", "weekly", "model", "cycle"];

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function safeTime(value: unknown): number | undefined {
  const time = finite(value);
  return time !== undefined && Number.isSafeInteger(time) ? time : undefined;
}

function shortLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return undefined;
  if (/[\r\n]/.test(trimmed) || /^bearer /i.test(trimmed)) return undefined;
  return trimmed;
}

function sanitizeWindow(value: unknown): QuotaWindow | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const window = value as Record<string, unknown>;
  if (!WINDOW_IDS.includes(window.id as WindowId)) return undefined;
  const usedPercent = finite(window.usedPercent);
  if (usedPercent === undefined || usedPercent < 0 || usedPercent > 100) return undefined;
  const rawScope = window.scope;
  const label = shortLabel(window.label);
  const scope = isQuotaScope(rawScope) ? rawScope : undefined;
  // 은퇴한 풀의 창은 scope를 비우면 공유 제한으로 둔갑해 배정을 그르치므로 버린다.
  if (rawScope !== undefined && scope === undefined) return undefined;
  const resetsAt = safeTime(window.resetsAt);
  let period: QuotaWindow["period"];
  if (typeof window.period === "object" && window.period !== null && !Array.isArray(window.period)) {
    const raw = window.period as Record<string, unknown>;
    const durationMs = finite(raw.durationMs);
    const durationBasis = raw.durationBasis === "upstream" || raw.durationBasis === "catalog" ? raw.durationBasis : undefined;
    if (durationMs !== undefined && durationMs > 0 && durationBasis !== undefined) {
      const startsAt = safeTime(raw.startsAt);
      const startsAtBasis = raw.startsAtBasis === "upstream" || raw.startsAtBasis === "derived" ? raw.startsAtBasis : undefined;
      period = {
        durationMs,
        durationBasis,
        ...(startsAt !== undefined ? { startsAt } : {}),
        ...(startsAtBasis !== undefined ? { startsAtBasis } : {}),
      };
    }
  }
  let amounts: QuotaWindow["amounts"];
  if (typeof window.amounts === "object" && window.amounts !== null && !Array.isArray(window.amounts)) {
    const raw = window.amounts as Record<string, unknown>;
    if (typeof raw.used === "string" && typeof raw.limit === "string"
      && /^[0-9]+(?:\.[0-9]+)?$/.test(raw.used) && /^[0-9]+(?:\.[0-9]+)?$/.test(raw.limit)
      && raw.used.length <= 32 && raw.limit.length <= 32) {
      amounts = { used: raw.used, limit: raw.limit };
    }
  }
  return {
    id: window.id as WindowId,
    usedPercent,
    ...(scope ? { scope } : {}),
    ...(label ? { label } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(period ? { period } : {}),
    ...(window.isAggregate === true ? { isAggregate: true } : {}),
    ...(amounts ? { amounts } : {}),
  };
}

function sanitizeCredits(value: unknown): ResetCredits | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const credits = value as Record<string, unknown>;
  const available = finite(credits.available);
  if (available === undefined || available < 0 || !Number.isSafeInteger(available)) return undefined;
  const nextExpiresAt = safeTime(credits.nextExpiresAt);
  return { available, ...(nextExpiresAt !== undefined ? { nextExpiresAt } : {}) };
}

function sanitizeCreditBalance(value: unknown): CreditBalance | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const overage = raw.overageLimitReached === true ? { overageLimitReached: true as const } : {};
  if (raw.unlimited === true) return { unlimited: true, ...overage };
  if (raw.unlimited !== false || typeof raw.balance !== "string" || !/^-?[0-9]{1,24}(?:\.[0-9]{1,12})?$/.test(raw.balance)) {
    return undefined;
  }
  return { unlimited: false, balance: raw.balance, ...overage };
}

function sanitizeSuccess(value: unknown): ProviderSuccess | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (record.status !== "ok" || !Array.isArray(record.windows)) return undefined;
  const fetchedAt = safeTime(record.fetchedAt);
  if (fetchedAt === undefined) return undefined;
  const windows = record.windows.map((window) => sanitizeWindow(window)).filter((window): window is QuotaWindow => window !== undefined);
  if (windows.length === 0) return undefined;
  const plan = titleCase(record.plan);
  const method: CredentialMethod | undefined = record.method === "keychain" || record.method === "file" ? record.method : undefined;
  const cycleDays = safeTime(record.cycleDays);
  const credits = sanitizeCredits(record.credits);
  const creditBalance = sanitizeCreditBalance(record.creditBalance);
  return {
    status: "ok",
    fetchedAt,
    windows,
    ...(plan ? { plan } : {}),
    ...(method ? { method } : {}),
    ...(cycleDays !== undefined && cycleDays > 0 ? { cycleDays } : {}),
    ...(credits ? { credits } : {}),
    ...(creditBalance ? { creditBalance } : {}),
  };
}

const REGISTERED_PROVIDERS: ReadonlySet<string> = new Set(QUOTA_LAST_GOOD_PROVIDERS);

export function isLastGoodKey(id: string): id is QuotaLastGoodProviderId | CodexQuotaKey {
  return REGISTERED_PROVIDERS.has(id) || /^codex:[a-f0-9]{64}$/.test(id);
}

interface QuotaLastGoodDocument {
  readonly version: 1;
  readonly providers: Record<string, ProviderSuccess>;
}

function rawProvidersOf(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const root = value as Record<string, unknown>;
  if (root.version !== 1 || typeof root.providers !== "object" || root.providers === null || Array.isArray(root.providers)) {
    return undefined;
  }
  return root.providers as Record<string, unknown>;
}

/** 런타임에 노출할 등록 공급자만 추린다. 미등록 공급자는 디스크에만 남기고 반환하지 않는다. */
function onlyRegistered(providers: Record<string, ProviderSuccess>): LastGoodEntries {
  return Object.fromEntries(Object.entries(providers).filter(([id]) => isLastGoodKey(id)));
}

/**
 * 디스크 저장용 전체 정제 문서. 등록 여부와 무관하게 유효한 항목만 기존 정제 규칙으로 보존하고,
 * `registeredOverride`가 주어지면 등록 공급자 키만 그 값으로 교체한다.
 */
function sanitizeStoredDocument(
  value: unknown,
  registeredOverride?: LastGoodEntries,
): QuotaLastGoodDocument {
  const raw = rawProvidersOf(value);
  const entries: Array<[string, ProviderSuccess]> = [];
  if (raw) {
    for (const [id, entry] of Object.entries(raw)) {
      if (registeredOverride && isLastGoodKey(id)) continue;
      const success = sanitizeSuccess(entry);
      if (success) entries.push([id, success]);
    }
  }
  if (registeredOverride) {
    for (const [id, value] of Object.entries(registeredOverride)) {
      if (!isLastGoodKey(id)) continue;
      const success = sanitizeSuccess(value);
      if (success) entries.push([id, success]);
    }
  }
  return { version: 1, providers: Object.fromEntries(entries) };
}

/** 읽은 원본에 정제 대상(비밀·깨진·알 수 없는 필드)이 실제로 있는지 판정한다. */
function needsSanitizeRewrite(raw: unknown, cleaned: QuotaLastGoodDocument): boolean {
  if (rawProvidersOf(raw) === undefined || Object.keys(cleaned.providers).length === 0) return false;
  return !isDeepStrictEqual(raw, cleaned);
}

export function createQuotaLastGoodStore(deps: { readonly filePath: string }): QuotaLastGoodStore {
  const store = createDurableJsonStore<unknown>({
    filePath: deps.filePath,
    lockDir: `${deps.filePath}.lock`,
    lockOwnerFileName: "owner.json",
    sanitize: (value) => value,
    sensitivity: "sensitive",
    tempCleanupPrefix: "quota-last-good.json.",
  });
  return {
    read() {
      const raw = store.load();
      const cleaned = sanitizeStoredDocument(raw);
      // 읽기에서 걸러 낸 비밀·깨진 필드가 실제로 있을 때만 잠금 아래 최신 원본을 다시 확인해 정제 저장한다.
      if (needsSanitizeRewrite(raw, cleaned)) {
        try {
          const updated = store.update((current) => {
            const next = sanitizeStoredDocument(current);
            return needsSanitizeRewrite(current, next) ? next : undefined;
          });
          return onlyRegistered(sanitizeStoredDocument(updated).providers);
        } catch {
          // 디스크가 거절해도 읽은 스냅샷은 메모리에 남긴다.
        }
      }
      return onlyRegistered(cleaned.providers);
    },
    write(providers) {
      store.update((current) => {
        const next = sanitizeStoredDocument(current, providers);
        return isDeepStrictEqual(current, next) ? undefined : next;
      });
    },
  };
}
