import type {
  ProviderResult,
  QuotaScope,
  QuotaWindow,
  ResetCredits,
} from "./types.js";
import {
  HOUR_MS,
  MAX_CREDIT_ENTRIES,
  MAX_WINDOWS,
  WEEK_MS,
  array,
  expired,
  getJson,
  modelLabel,
  modelQuotaScope,
  object,
  percent,
  safeTimestamp,
  titleCase,
  windowPeriod,
} from "./windows.js";
import { resolveClaudeCredentials, type CredentialResolverDeps } from "./credentials.js";

// Claude states its window lengths only as block names (`five_hour`,
// `seven_day`), never as numbers, so these are product knowledge and ship with
// `durationBasis: "catalog"` — visibly an assumption that can go stale.
const CLAUDE_SESSION_MS = 5 * HOUR_MS;

/**
 * OpenUsage reads `subscriptionType` plus a `\d+x` suffix from `rateLimitTier`.
 * Only Max carries that extra-usage multiplier; Pro/Team/Free stay the product name.
 */
export function formatClaudePlan(
  subscriptionType: unknown,
  rateLimitTier?: unknown,
): string | undefined {
  const base = titleCase(subscriptionType);
  if (!base) return undefined;
  if (base.toLowerCase() !== "max" || typeof rateLimitTier !== "string") return base;
  const match = /\d+x/i.exec(rateLimitTier.trim());
  return match ? titleCase(`${base} ${match[0].toLowerCase()}`) : base;
}

/**
 * The subscription's own display name from the OAuth profile
 * (`organization.plan_display_name`, e.g. `Ultra`). Used verbatim — never
 * mapped through a hardcoded table — so a product rename follows without a
 * code change. Label hygiene is the same `titleCase` rule every plan label
 * passes before entering the DTO. Returns undefined when the profile carries
 * no usable name, and the caller falls back to the login-snapshot derivation.
 */
export function parseClaudePlanDisplayName(payload: unknown): string | undefined {
  const organization = object(object(payload)?.organization);
  return titleCase(organization?.plan_display_name);
}

/**
 * Profile display name first, login-snapshot derivation when the profile
 * cannot be read. The profile only names the plan, so any failure here —
 * including an auth rejection the usage call did not see — leaves the
 * usage result standing on the fallback instead of failing the read.
 */
async function resolveClaudePlan(
  fetchImpl: typeof fetch,
  accessToken: string,
  fallback: string | undefined,
): Promise<string | undefined> {
  try {
    const profile = await getJson(fetchImpl, "https://api.anthropic.com/api/oauth/profile", {
      Authorization: `Bearer ${accessToken}`,
      "anthropic-beta": "oauth-2025-04-20",
    });
    return parseClaudePlanDisplayName(profile) ?? fallback;
  } catch {
    return fallback;
  }
}

function firstClaudePercent(row: Record<string, unknown>): number | undefined {
  for (const key of ["percent", "used_percentage", "utilization"] as const) {
    const value = row[key];
    if (typeof value === "number" && Number.isFinite(value)) return percent(value);
  }
  return undefined;
}

const NON_MODEL_TOP_LEVEL_SCOPES = new Set(["all", "shared", "oauth_apps"]);
const FALLBACK_MODEL_SCOPE: QuotaScope = "model:unclassified";

function claudeScopeFromName(raw: string): QuotaScope | undefined {
  const normalized = raw
    .trim()
    .replace(/^claude[\s-]+/i, "")
    .replace(/(?:-\d+(?:-\d+)*|\s+\d+(?:\.\d+)*)$/, "")
    .trim();
  return modelQuotaScope(normalized);
}

function claudeModelScope(label: string, model: Record<string, unknown> | null): QuotaScope {
  if (typeof model?.id === "string") {
    const fromId = claudeScopeFromName(model.id);
    if (fromId) return fromId;
  }
  if (typeof model?.display_name === "string") {
    const fromDisplay = claudeScopeFromName(label);
    if (fromDisplay) return fromDisplay;
  }
  return FALLBACK_MODEL_SCOPE;
}

function topLevelModelAlias(key: string): string | undefined {
  const suffixed = /^([a-z][a-z0-9_-]{0,31})_(?:weekly|seven_day)$/i.exec(key);
  if (suffixed?.[1]) return suffixed[1];
  const prefixed = /^seven_day_([a-z][a-z0-9_-]{0,31})$/i.exec(key);
  return prefixed?.[1];
}

function claudeWindow(
  id: QuotaWindow["id"],
  source: unknown,
  durationMs: number,
  label?: string,
  scope?: QuotaScope,
): QuotaWindow | null {
  const row = object(source);
  if (!row) return null;
  const usedPercent = firstClaudePercent(row);
  if (usedPercent === undefined) return null;
  const resetsAt = safeTimestamp(row.resets_at);
  const period = windowPeriod(durationMs, "catalog", resetsAt);
  return {
    id,
    ...(scope ? { scope } : {}),
    ...(label ? { label } : {}),
    usedPercent,
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    ...(period ? { period } : {}),
  };
}

export function parseClaudeUsage(payload: unknown): { readonly windows: readonly QuotaWindow[] } {
  const root = object(payload) ?? {};
  const namedSession = claudeWindow("session", root.five_hour, CLAUDE_SESSION_MS);
  const namedWeekly = claudeWindow("weekly", root.seven_day, WEEK_MS);
  let fallbackSession: QuotaWindow | null = null;
  let fallbackWeekly: QuotaWindow | null = null;
  const modelWindows: QuotaWindow[] = [];
  const limits = array(root.limits);
  for (
    let index = 0;
    index < limits.length && index < MAX_CREDIT_ENTRIES;
    index += 1
  ) {
    const item = limits[index];
    const limit = object(item);
    if (!limit) continue;
    if (limit.kind === "session" && !namedSession && !fallbackSession) {
      fallbackSession = claudeWindow("session", limit, CLAUDE_SESSION_MS);
      continue;
    }
    if (limit.kind === "weekly_all" && !namedWeekly && !fallbackWeekly) {
      fallbackWeekly = claudeWindow("weekly", limit, WEEK_MS);
      continue;
    }
    if (limit.kind === "weekly_scoped" && modelWindows.length < MAX_WINDOWS) {
      const model = object(object(limit.scope)?.model);
      const label = modelLabel(model?.display_name);
      const row = claudeWindow("model", limit, WEEK_MS, label, claudeModelScope(label, model));
      if (row) modelWindows.push(row);
    }
  }
  if (modelWindows.length === 0) {
    const seenScopes = new Set<QuotaScope>();
    for (const [key, value] of Object.entries(root)) {
      if (modelWindows.length >= MAX_WINDOWS) break;
      const alias = topLevelModelAlias(key);
      if (!alias || NON_MODEL_TOP_LEVEL_SCOPES.has(alias.toLowerCase())) continue;
      const scope = claudeScopeFromName(alias);
      if (!scope || seenScopes.has(scope)) continue;
      const row = claudeWindow("model", value, WEEK_MS, titleCase(alias) ?? modelLabel(alias), scope);
      if (row) {
        seenScopes.add(scope);
        modelWindows.push(row);
      }
    }
  }
  const windows: QuotaWindow[] = [];
  for (const row of [namedSession ?? fallbackSession, namedWeekly ?? fallbackWeekly, ...modelWindows]) {
    if (row) windows.push(row);
    if (windows.length === MAX_WINDOWS) break;
  }
  return { windows };
}

/**
 * Claude's usage-limit resets arrive in the usage body's `cedar_ember` block as
 * grants, each carrying its own remaining count and deadline. A grant counts
 * toward what the user holds only while it can still be spent: not paused and
 * not past `ends_at` — the same test Claude Code applies before offering one.
 * An ineligible block (wrong surface, old CLI, plan without the program) is the
 * absence of resets, not zero of them, so it yields nothing.
 */
export function parseClaudeResetCredits(payload: unknown, now: number): ResetCredits | undefined {
  const block = object(object(payload)?.cedar_ember);
  if (!block || block.eligible !== true) return undefined;
  const grants = array(block.grants);
  let available = 0;
  let nextExpiresAt: number | undefined;
  for (let index = 0; index < grants.length && index < MAX_CREDIT_ENTRIES; index += 1) {
    const grant = object(grants[index]);
    if (!grant || grant.paused === true) continue;
    const left = grant.resets_left;
    if (!Number.isSafeInteger(left) || (left as number) <= 0) continue;
    const endsAt = safeTimestamp(grant.ends_at);
    if (endsAt !== undefined && endsAt <= now) continue;
    available += left as number;
    if (endsAt !== undefined && (nextExpiresAt === undefined || endsAt < nextExpiresAt)) nextExpiresAt = endsAt;
  }
  return {
    available,
    ...(nextExpiresAt !== undefined ? { nextExpiresAt } : {}),
  };
}

export async function fetchClaudeUsage(deps: { credentials: CredentialResolverDeps; fetch?: typeof fetch; now?: () => number }): Promise<ProviderResult> {
  const credentials = await resolveClaudeCredentials(deps.credentials);
  // The caller has already asked the CLI whether this home is signed in. A token that cannot be read, or one an idle CLI
  // renews on its next turn, only means usage is unknown now, never that the person must sign in again.
  if (!credentials) return { status: "error" };
  if (credentials.expiresAt !== undefined && credentials.expiresAt <= (deps.now ?? Date.now)()) {
    return { status: "error", method: credentials.method };
  }
  // The reset block rides the same request as the windows (`cedar_ember=1` only
  // adds it), so resets cost no extra call against an endpoint that rate-limits.
  // The server answers that block to the Claude Code CLI surface alone, which it
  // reads from the CLI's own User-Agent form.
  const version = await deps.credentials.version();
  try {
    const payload = await getJson(
      deps.fetch ?? fetch,
      "https://api.anthropic.com/api/oauth/usage?cedar_ember=1",
      {
        Authorization: `Bearer ${credentials.accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": `claude-cli/${version} (external, cli)`,
      },
    );
    const parsed = parseClaudeUsage(payload);
    const fetchedAt = (deps.now ?? Date.now)();
    const credits = parseClaudeResetCredits(payload, fetchedAt);
    const plan = await resolveClaudePlan(
      deps.fetch ?? fetch,
      credentials.accessToken,
      formatClaudePlan(credentials.subscriptionType, credentials.rateLimitTier),
    );
    return {
      status: "ok",
      method: credentials.method,
      plan,
      windows: parsed.windows,
      ...(credits ? { credits } : {}),
      fetchedAt,
    };
  } catch (error) {
    const result = expired(error);
    if (result) return { ...result, method: credentials.method };
    throw error;
  }
}
