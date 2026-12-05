import {
  isMongleBaseId,
  isPromotedBaseId,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  isIdentityTone,
  type IdentityTone,
} from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import defaultRosterFixture from "./roster.json";

export interface HarnessRosterEntry {
  readonly commodoreId: string;
  readonly label: string;
  readonly base: number;
  readonly tone: IdentityTone | null;
}

export interface HarnessRoster {
  readonly sourceLabel: string;
  readonly commodores: readonly HarnessRosterEntry[];
}

export type ParseHarnessRosterResult =
  | { readonly ok: true; readonly roster: HarnessRoster }
  | { readonly ok: false; readonly error: string };

const MAX_ROSTER_ENTRIES = 64;
const VALID_ID_CHARS = /^[A-Za-z0-9._:-]{1,120}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeCommodoreId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (VALID_ID_CHARS.test(trimmed)) return trimmed;
  const sanitized = trimmed
    .replaceAll(/[^A-Za-z0-9._:-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 120);
  return sanitized.length > 0 ? sanitized : null;
}

function projectRow(raw: unknown, index: number): { readonly ok: true; readonly entry: HarnessRosterEntry } | { readonly ok: false; readonly error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: `commodores[${index}] must be an object.` };
  }

  // Supports both bundled `{ commodoreId, label, base, tone? }` and
  // World draft `{ slug, alias, avatar: { base, tone? } }` while ignoring extra fields.
  const commodoreId = normalizeCommodoreId(raw.commodoreId ?? raw.slug);
  if (!commodoreId) {
    return { ok: false, error: `commodores[${index}] is missing a valid commodoreId or slug.` };
  }

  const rawLabel = typeof raw.label === "string" && raw.label.trim().length > 0
    ? raw.label.trim()
    : typeof raw.alias === "string" && raw.alias.trim().length > 0
      ? raw.alias.trim()
      : commodoreId;

  const avatar = isRecord(raw.avatar) ? raw.avatar : null;
  const rawBase = avatar ? avatar.base : raw.base;
  if (!isMongleBaseId(rawBase)) {
    return { ok: false, error: `commodores[${index}] (${commodoreId}) must specify base in 1..18.` };
  }

  const rawTone = avatar ? avatar.tone : raw.tone;
  const tone = !isPromotedBaseId(rawBase) && isIdentityTone(rawTone) ? rawTone : null;

  return {
    ok: true,
    entry: {
      commodoreId,
      label: rawLabel,
      base: rawBase,
      tone,
    },
  };
}

export function parseHarnessRosterValue(raw: unknown, sourceLabel: string): ParseHarnessRosterResult {
  if (!isRecord(raw) || !Array.isArray(raw.commodores)) {
    return { ok: false, error: "JSON root must be an object with a commodores array." };
  }
  if (raw.commodores.length === 0) {
    return { ok: false, error: "commodores array must contain at least one entry." };
  }

  const seen = new Set<string>();
  const entries: HarnessRosterEntry[] = [];
  if (raw.commodores.length > MAX_ROSTER_ENTRIES) {
    return { ok: false, error: `Choose a roster of at most ${MAX_ROSTER_ENTRIES} commodores.` };
  }

  for (let i = 0; i < raw.commodores.length; i += 1) {
    const projected = projectRow(raw.commodores[i], i);
    if (!projected.ok) return projected;
    if (seen.has(projected.entry.commodoreId)) {
      return {
        ok: false,
        error: `Duplicate commodore id "${projected.entry.commodoreId}" at commodores[${i}].`,
      };
    }
    seen.add(projected.entry.commodoreId);
    entries.push(projected.entry);
  }

  return {
    ok: true,
    roster: {
      sourceLabel,
      commodores: entries,
    },
  };
}

export function parseHarnessRosterJson(rawText: string, sourceLabel: string): ParseHarnessRosterResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid JSON";
    return { ok: false, error: `Failed to parse JSON: ${detail}` };
  }
  return parseHarnessRosterValue(parsed, sourceLabel);
}

export function getDefaultHarnessRoster(): HarnessRoster {
  const parsed = parseHarnessRosterValue(defaultRosterFixture, "roster.json (bundled)");
  if (!parsed.ok) {
    throw new Error(`Invalid bundled companion harness roster.json: ${parsed.error}`);
  }
  return parsed.roster;
}
