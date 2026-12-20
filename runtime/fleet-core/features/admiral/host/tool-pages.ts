import type { DelegationMonitor } from "./delegations.js";

type PendingPage = { detail: object; next: number };

// Only the current Admiral turn can resume a snapshot. No transcript data
// is written to disk or encoded into a caller-controlled continuation.
export class AdmiralPages {
  readonly tasks = new Map<string, PendingPage & { token?: string }>();
  readonly delegations = new Map<string, PendingPage & { token?: string }>();
  readonly replies = new Map<string, ReturnType<DelegationMonitor["refresh"]>["replies"]>();
  readonly conversations = new Map<string, PendingPage>();

  clear() {
    this.tasks.clear();
    this.delegations.clear();
    this.replies.clear();
    this.conversations.clear();
  }
}

// agy can replace a large result with a file URI. Budget the serialized JSON
// text, including escapes, independently of the provider's changing threshold.
export const MAX_RESULT_BYTES = 8_000;
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export function preview(value: string | undefined, length: number) {
  if (!value || value.length <= length) return value;
  const chars = Array.from(value);
  return chars.length <= length ? value : chars.slice(0, length).join("") + "…";
}

export function listPage<T>(
  key: string, items: readonly T[], offset: number, project: (item: T) => unknown,
  metadata: Record<string, unknown> = {},
) {
  const rows: unknown[] = [];
  const header = { ...metadata, total: items.length };
  const capacity = MAX_RESULT_BYTES - bytes({ ...header, [key]: [] });
  let used = 0;
  for (let i = offset; i < items.length; i++) {
    const row = project(items[i]!);
    const continuation = i + 1 < items.length ? bytes({ nextOffset: i + 1 }) - 1 : 0;
    used += bytes(row) + (rows.length ? 1 : 0);
    if (used + continuation > capacity) break;
    rows.push(row);
  }
  const next = offset + rows.length;
  if (!rows.length && next < items.length) throw new Error("oversized_summary");
  return { ...metadata, [key]: rows, total: items.length, ...(next < items.length ? { nextOffset: next } : {}) };
}

// Split only oversized subtrees. Each part names its original field and
// array index, keeping identifiers, links and small records intact.
type Part = { path: (string | number)[]; value: unknown; start?: number };
function* parts(value: unknown, path: Part["path"]): Generator<Part> {
  if (value === undefined) return;
  if (bytes(value) <= MAX_RESULT_BYTES - 512) {
    yield { path, value };
  } else if (typeof value === "string") {
    const chars = Array.from(value);
    for (let start = 0; start < chars.length;) {
      let end = Math.min(chars.length, start + MAX_RESULT_BYTES - 512);
      while (bytes(chars.slice(start, end).join("")) > MAX_RESULT_BYTES - 512) end = Math.floor((start + end) / 2);
      yield { path, start, value: chars.slice(start, end).join("") };
      start = end;
    }
  } else if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) yield* parts(item, [...path, index]);
  } else if (value && typeof value === "object") {
    for (const [name, child] of Object.entries(value)) yield* parts(child, [...path, name]);
  }
}

export function detailPage<T>(value: T, offset: number) {
  if (offset === 0 && bytes(value) <= MAX_RESULT_BYTES) return value;
  const page: Part[] = [];
  let index = 0;
  let remaining = MAX_RESULT_BYTES - 128;
  for (const part of parts(value, [])) {
    if (index++ < offset) continue;
    remaining -= bytes(part) + 1;
    if (remaining < 0) {
      if (!page.length) throw new Error("oversized_part");
      return { parts: page, nextOffset: offset + page.length };
    }
    page.push(part);
  }
  return { parts: page };
}
