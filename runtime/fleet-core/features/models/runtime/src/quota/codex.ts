import type { CreditBalance, QuotaWindow, ResetCredits } from "./types.js";
import {
  MAX_CREDIT_ENTRIES,
  array,
  object,
  percent,
  safeTimestamp,
  titleCase,
  windowPeriod,
} from "./windows.js";

function codexWindow(source: unknown, fallbackId: "session" | "weekly"): QuotaWindow | null {
  const row = object(source);
  if (!row || typeof row.usedPercent !== "number" || !Number.isFinite(row.usedPercent)) return null;
  const minutes = typeof row.windowDurationMins === "number" ? row.windowDurationMins : 0;
  const id = minutes >= 240 && minutes <= 360
    ? "session"
    : minutes >= 8_064 && minutes <= 12_096 ? "weekly" : fallbackId;
  const resetsAt = safeTimestamp(row.resetsAt);
  // The upstream states the window length itself, so it ships as `upstream`.
  const period = minutes > 0 ? windowPeriod(minutes * 60_000, "upstream", resetsAt) : undefined;
  return {
    id,
    usedPercent: percent(row.usedPercent),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(period ? { period } : {}),
  };
}

/**
 * Codex `planType` is a product slug. OpenUsage maps the two Pro extra-usage
 * SKUs to the public 5x/20x labels; every other slug stays a title-cased name.
 */
function formatCodexPlan(value: unknown): string | undefined {
  if (typeof value !== "string") return titleCase(value);
  switch (value.trim().toLowerCase()) {
    case "prolite":
      return "Pro 5x";
    case "pro":
      return "Pro 20x";
    default:
      return titleCase(value);
  }
}

const DECIMAL = /^-?[0-9]{1,24}(?:\.[0-9]{1,12})?$/;

/**
 * `account/rateLimits/read`의 `credits` 블록. 무제한이면 잔액 없이 `unlimited`만, 크레딧이 있으면 잔액을
 * 십진 문자열 그대로 싣는다. 크레딧이 없는 계정(`hasCredits: false`)은 표시할 것이 없으므로 없다.
 */
export function parseCodexCreditBalance(source: unknown): CreditBalance | undefined {
  const credits = object(source);
  if (!credits) return undefined;
  const overage = credits.overageLimitReached === true ? { overageLimitReached: true as const } : {};
  if (credits.unlimited === true) return { unlimited: true, ...overage };
  if (credits.hasCredits !== true) return undefined;
  const raw = typeof credits.balance === "number" && Number.isFinite(credits.balance)
    ? String(credits.balance)
    : typeof credits.balance === "string" ? credits.balance.trim() : undefined;
  if (raw === undefined || !DECIMAL.test(raw)) return undefined;
  return { unlimited: false, balance: raw, ...overage };
}

export function parseCodexUsage(payload: unknown): {
  readonly windows: readonly QuotaWindow[];
  readonly plan?: string;
  readonly creditBalance?: CreditBalance;
} {
  const root = object(payload) ?? {};
  const rateLimit = object(root.rateLimits) ?? {};
  const creditBalance = parseCodexCreditBalance(rateLimit.credits);
  return {
    windows: [
      codexWindow(rateLimit.primary, "session"),
      codexWindow(rateLimit.secondary, "weekly"),
    ].filter((row): row is QuotaWindow => row !== null),
    plan: formatCodexPlan(rateLimit.planType),
    ...(creditBalance ? { creditBalance } : {}),
  };
}

export function parseResetCredits(payload: unknown): ResetCredits | undefined {
  const root = object(payload);
  if (!root || !Number.isSafeInteger(root.availableCount) || (root.availableCount as number) < 0) return undefined;
  const credits = array(root.credits);
  let nextExpiresAt: number | undefined;
  for (let index = 0; index < credits.length && index < MAX_CREDIT_ENTRIES; index += 1) {
    const credit = object(credits[index]);
    if (credit?.status !== "available") continue;
    const expiry = safeTimestamp(credit.expiresAt);
    if (expiry !== undefined && (nextExpiresAt === undefined || expiry < nextExpiresAt)) {
      nextExpiresAt = expiry;
    }
  }
  return {
    available: root.availableCount as number,
    ...(nextExpiresAt !== undefined ? { nextExpiresAt } : {}),
  };
}
