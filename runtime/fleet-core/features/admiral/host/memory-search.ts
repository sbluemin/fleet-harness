import { z } from "zod";
import { machineLabel } from "./fleet/mark.js";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type {
  AdmiralDelegation,
  AdmiralDelegationEvidence,
  AdmiralTask,
  AdmiralTranscriptEntry,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  clipSearchText,
  decodeSearchCursor,
  decodeSearchScan,
  encodeSearchCursor,
  encodeSearchScan,
  MEMORY_SEARCH_DEFAULT_CONTEXT,
  MEMORY_SEARCH_DEFAULT_LIMIT,
  MEMORY_SEARCH_MAX_CONTEXT,
  MEMORY_SEARCH_MAX_LIMIT,
  MEMORY_SEARCH_MAX_QUERY,
  MEMORY_SEARCH_MAX_TOKEN,
  MEMORY_SEARCH_SCAN_PER_SOURCE,
  searchFingerprint,
} from "../../commodore/host/memory-search.js";
import type {
  AdmiralCommodorePort,
  AdmiralCommodoreTranscriptSnippet,
  AdmiralObjectiveDetail,
  AdmiralObjectivesPort,
} from "./ports.js";
import { MAX_RESULT_BYTES } from "./tool-pages.js";
import type { AdmiralPersistedState, AdmiralStore } from "./store.js";
import { isDelegationUnresolved, isTaskUnresolved } from "./tasks.js";

/**
 * Admiral 대화 검색 · 전후 원문 조회 · 위임/결과 근거 추적 · 최소 토큰 시작 맥락.
 *
 * 사령관의 `memory-search.ts` 상수·클립·fingerprint·cursor/scan 토큰 코덱을 재사용하되,
 * 단일 소유자 `AdmiralStore`의 보존 원장(`seq > clearedThrough`)만 읽는다.
 * thinking은 검색·원문·시작 맥락 어디에도 노출하지 않는다.
 */

export const MAX_ADMIRAL_STARTUP_CONTEXT_CHARS = 900;
const ADMIRAL_SOURCE = Object.freeze({ kind: "admiral" as const, id: "primary" as const });

export const ADMIRAL_SEARCH_CONVERSATION_DESCRIPTION =
  'Literal search or epoch-ms range. For context use anchor.seq from a hit and before/after, omitting source, kind, id and limit.';

export const ADMIRAL_TRACE_DELEGATION_DESCRIPTION =
  "Replies and evidence by exactly one of delegationId, messageSeq or turnId.";

export const admiralSearchConversationInputSchema = z.object({
  query: z.string().min(1).max(MEMORY_SEARCH_MAX_QUERY).optional(),
  since: z.number().int().nonnegative().optional(),
  until: z.number().int().nonnegative().optional(),
  speaker: z.enum(["person", "self", "system"]).optional(),
  limit: z.number().int().min(1).max(MEMORY_SEARCH_MAX_LIMIT).optional(),
  cursor: z.string().min(1).max(MEMORY_SEARCH_MAX_TOKEN).optional(),
  scan: z.string().min(1).max(MEMORY_SEARCH_MAX_TOKEN).optional(),
  anchor: z.object({ seq: z.number().int().positive() }).strict().optional(),
  before: z.number().int().min(0).max(MEMORY_SEARCH_MAX_CONTEXT).optional(),
  after: z.number().int().min(0).max(MEMORY_SEARCH_MAX_CONTEXT).optional(),
}).strict();
export type AdmiralSearchConversationInput = z.output<typeof admiralSearchConversationInputSchema>;

export const admiralTraceDelegationInputSchema = z.object({
  delegationId: z.string().min(1).max(128).optional(),
  messageSeq: z.number().int().positive().optional(),
  turnId: z.string().min(1).max(128).optional(),
}).strict();
export type AdmiralTraceDelegationInput = z.output<typeof admiralTraceDelegationInputSchema>;

export interface AdmiralMemoryDeps {
  readonly store: AdmiralStore;
  readonly commodores: AdmiralCommodorePort;
  readonly objectives: AdmiralObjectivesPort;
}

type Role = "person" | "self" | "system";

export type BoundedReplyStatus =
  | "confirmed"
  | "no_reply_yet"
  | "unconfirmed_no_anchor"
  | "unconfirmed_anchor_not_visible";

export interface BoundedCommodoreReplies {
  readonly status: BoundedReplyStatus;
  readonly replies: readonly { readonly seq: number; readonly at: number; readonly text: string }[];
  readonly lastResult?: Extract<AdmiralCommodoreTranscriptSnippet, { readonly kind: "result" }>;
  readonly lastSeq: number;
}

function fail(code: string): never {
  throw new Error(code);
}

const stamp = (ms: number): string => new Date(ms).toISOString();

const clipInline = (value: string, max: number): string => {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1))}…`;
};

export function isActiveDelegation(delegation: AdmiralDelegation): boolean {
  return delegation.status === "queued" || delegation.status === "working" || delegation.status === "waiting_input";
}

/**
 * clear() 이전 구간에 속한 위임인지 판별한다.
 * clear 뒤에는 태스크 원장에 남아 있더라도 요청·요약·응답을
 * trace나 새 세션 시작 맥락으로 되살리지 않는다.
 */
export function predatesClear(delegation: AdmiralDelegation, state: AdmiralPersistedState): boolean {
  if (state.clearedThrough <= 0) return false;
  if (delegation.sourceMessageSeq !== undefined && delegation.sourceMessageSeq <= state.clearedThrough) return true;
  if (delegation.transcriptSeq !== undefined && delegation.transcriptSeq <= state.clearedThrough) return true;
  if (delegation.sourceMessageSeq !== undefined || delegation.transcriptSeq !== undefined) return false;
  return state.clearedAt === undefined || delegation.createdAt <= state.clearedAt;
}

/** 작전 조회에서 감출 위임. 대화를 비워도 끝나지 않은 일은 화면처럼 남아, 제독이 찾아 이을 수 있다. */
export function isClearedDelegation(delegation: AdmiralDelegation, state: AdmiralPersistedState): boolean {
  return !isDelegationUnresolved(delegation) && predatesClear(delegation, state);
}

export function isClearedTask(
  task: AdmiralTask,
  delegationsById: ReadonlyMap<string, AdmiralDelegation>,
  state: AdmiralPersistedState,
): boolean {
  if (state.clearedThrough <= 0 || isTaskUnresolved(task)) return false;
  if (task.sourceMessageSeqs.some((seq) => seq > state.clearedThrough)) return false;
  const members = task.delegationIds.flatMap((id) => {
    const item = delegationsById.get(id);
    return item ? [item] : [];
  });
  if (members.some((item) => !isClearedDelegation(item, state))) return false;
  if (members.length > 0 || task.sourceMessageSeqs.length > 0) return true;
  return state.clearedAt === undefined || task.createdAt <= state.clearedAt;
}

/**
 * 위임의 명시적 목표 연결만 검증한다. 사령관과 연결 목록이 일치해야 한다.
 */
export function resolveDelegationObjective(
  delegation: AdmiralDelegation,
  commodoreObjectives: readonly AdmiralObjectiveDetail[],
): { readonly status: "verified" | "mismatch" | "none"; readonly objective: AdmiralObjectiveDetail | null } {
  if (!delegation.objectiveId) return { status: "none", objective: null };
  if (delegation.objectives?.[0]?.objectiveId !== delegation.objectiveId) return { status: "mismatch", objective: null };
  const found = commodoreObjectives.find((item) => item.commodoreId === delegation.commodoreId && item.objectiveId === delegation.objectiveId) ?? null;
  return found ? { status: "verified", objective: found } : { status: "mismatch", objective: null };
}

/**
 * 위임 근거가 해당 위임의 사령관과 검증된 목표에만 속하는지 검사한다.
 * 같은 사령관의 다른 objectiveId도 검증된 근거로 허용하지 않는다.
 */
export function partitionDelegationEvidence(
  evidence: readonly AdmiralDelegationEvidence[] | undefined,
  commodoreId: string,
  verifiedObjectiveIds: ReadonlySet<string>,
): { readonly verified: readonly AdmiralDelegationEvidence[]; readonly unconfirmedCount: number } {
  const verified: AdmiralDelegationEvidence[] = [];
  let unconfirmedCount = 0;
  for (const item of evidence ?? []) {
    if (item.commodoreId && item.commodoreId !== commodoreId) {
      unconfirmedCount += 1;
      continue;
    }
    if (item.objectiveId && !verifiedObjectiveIds.has(item.objectiveId)) {
      unconfirmedCount += 1;
      continue;
    }
    verified.push(item);
  }
  return { verified, unconfirmedCount };
}

export function delegationWindow({ commodoreMessageSeq: seq }: AdmiralDelegation) {
  return seq === undefined ? { limit: 1 } : { requestSeq: seq, afterSeq: Math.max(0, seq - 1) };
}

/** 추적할 위임. 다른 머신의 기록을 미리 받을 때 쓰며, 지운 대화인지는 추적이 가린다. */
export function tracedDelegations(input: { readonly delegationId?: string | undefined; readonly messageSeq?: number | undefined; readonly turnId?: string | undefined }, deps: Pick<AdmiralMemoryDeps, "store">): readonly AdmiralDelegation[] {
  return deps.store.listDelegations().filter((item) => input.delegationId !== undefined ? item.id === input.delegationId
    : input.messageSeq !== undefined ? item.sourceMessageSeq === input.messageSeq : input.turnId !== undefined && item.sourceTurnId === input.turnId);
}

export function readDelegationWindow(port: AdmiralCommodorePort, delegation: AdmiralDelegation) {
  const read = port.readCommodore(delegation.commodoreId, delegationWindow(delegation));
  return read?.commodoreId === delegation.commodoreId ? read : null;
}

/** 요청 순번과 위임 키를 모두 확인한 뒤 같은 키로 전송된 응답만 인용한다. */
export function extractBoundedCommodoreReplies(
  entries: readonly AdmiralCommodoreTranscriptSnippet[],
  delegation: AdmiralDelegation,
): BoundedCommodoreReplies {
  if (delegation.commodoreMessageSeq === undefined) {
    return {
      status: "unconfirmed_no_anchor",
      replies: [],
      lastSeq: delegation.lastCheckedSeq ?? 0,
    };
  }

  const ordered = [...entries].sort((a, b) => a.seq - b.seq);
  const anchor = ordered.find((entry) => entry.seq === delegation.commodoreMessageSeq);
  if (anchor?.kind !== "message" || anchor.admiralDelegationId !== delegation.id) {
    return {
      status: "unconfirmed_anchor_not_visible",
      replies: [],
      lastSeq: delegation.lastCheckedSeq ?? delegation.commodoreMessageSeq,
    };
  }

  const own = ordered.filter((entry) => entry.seq > anchor.seq && "admiralDelegationId" in entry && entry.admiralDelegationId === delegation.id);
  const replies = own.flatMap((entry) => entry.kind === "text" ? [{ seq: entry.seq, at: entry.at, text: entry.text }] : []);
  const lastResult = own.findLast((entry) => entry.kind === "result");
  return { status: replies.length ? "confirmed" : "no_reply_yet", replies, ...(lastResult ? { lastResult } : {}), lastSeq: own.at(-1)?.seq ?? anchor.seq };
}

function entryHit(entry: AdmiralTranscriptEntry): {
  readonly role: Role;
  readonly text: string;
  readonly speaker: Record<string, unknown>;
  readonly attachmentIds?: readonly string[];
} | null {
  switch (entry.kind) {
    case "thinking":
      return null;
    case "message":
      return { role: "person", text: referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))), speaker: { role: "person", kind: "message" }, ...(entry.images?.preview ? { attachmentIds: entry.images.attachmentIds } : {}) };
    case "text":
      return { role: "self", text: entry.text, speaker: { role: "self", kind: "text" } };
    case "question":
      return {
        role: "system",
        text: `[question -> ${entry.commodoreAlias}: ${entry.question}]`,
        speaker: { role: "system", kind: "question", commodoreId: entry.commodoreId, commodoreAlias: entry.commodoreAlias },
      };
    case "delegation":
      return {
        role: "system",
        text: `[delegation ${entry.delegationId} -> ${entry.commodoreAlias} (${entry.status})${entry.objectiveId ? ` objective=${entry.objectiveId}` : ""}: ${entry.summary}]`,
        speaker: { role: "system", kind: "delegation", commodoreId: entry.commodoreId, commodoreAlias: entry.commodoreAlias },
      };
    case "tool":
      return {
        role: "system",
        text: `[tool ${entry.name}${entry.detail ? `: ${entry.detail}` : ""}${entry.ok === false ? " failed" : ""}]`,
        speaker: { role: "system", kind: "tool", name: entry.name },
      };
    case "result":
      return {
        role: "system",
        text: `[result ${entry.outcome}${entry.error ? `: ${entry.error}` : ""}${entry.detail ? ` (${entry.detail})` : ""}]`,
        speaker: { role: "system", kind: "result", outcome: entry.outcome },
      };
    case "clear":
      return { role: "system", text: "[clear]", speaker: { role: "system", kind: "clear" } };
  }
}

interface LinkedDelegationBrief {
  readonly operationId: string;
  readonly delegationId: string;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly status: AdmiralDelegation["status"];
  readonly objectiveId?: string;
  readonly objectiveLinkStatus: "explicit" | "none";
  readonly summary?: string;
  readonly hasEvidence: boolean;
  readonly linkBasis: "sourceMessageSeq" | "transcriptDelegation" | "sourceTurnId";
}

function linkedDelegationsForEntry(
  entry: AdmiralTranscriptEntry,
  activeDelegations: readonly AdmiralDelegation[],
): readonly LinkedDelegationBrief[] {
  const found: LinkedDelegationBrief[] = [];
  const seen = new Set<string>();
  const add = (delegation: AdmiralDelegation, linkBasis: LinkedDelegationBrief["linkBasis"]) => {
    if (seen.has(delegation.id)) return;
    seen.add(delegation.id);
    const explicitObj = delegation.objectives?.[0]?.objectiveId;
    found.push({
      operationId: delegation.taskId,
      delegationId: delegation.id,
      commodoreId: delegation.commodoreId,
      commodoreAlias: delegation.commodoreAlias,
      status: delegation.status,
      ...(explicitObj ? { objectiveId: delegation.objectiveId } : {}),
      objectiveLinkStatus: explicitObj ? "explicit" : "none",
      ...(delegation.summary ? { summary: clipInline(delegation.summary, 200) } : {}),
      hasEvidence: (delegation.evidence?.length ?? 0) > 0,
      linkBasis,
    });
  };

  if (entry.kind === "delegation") {
    const direct = activeDelegations.find((d) => d.id === entry.delegationId);
    if (direct) add(direct, "transcriptDelegation");
  }
  if (entry.kind === "message") {
    for (const d of activeDelegations) {
      if (d.sourceMessageSeq === entry.seq) add(d, "sourceMessageSeq");
    }
  }
  if ("turnId" in entry && entry.turnId) {
    for (const d of activeDelegations) {
      if (d.sourceTurnId === entry.turnId) add(d, "sourceTurnId");
    }
  }
  return found;
}

function scanTranscript(
  store: AdmiralStore,
  prevFloor?: number,
): { readonly items: readonly AdmiralTranscriptEntry[]; readonly complete: boolean; readonly floor: number | null } {
  const items: AdmiralTranscriptEntry[] = [];
  let before = prevFloor;
  let complete = true;
  let floor: number | null = null;
  for (;;) {
    const page = store.transcriptRead({ limit: 100, ...(before === undefined ? {} : { before }) });
    items.push(...page.entries);
    for (const entry of page.entries) {
      if (floor === null || entry.seq < floor) floor = entry.seq;
    }
    if (!page.hasMore) break;
    if (items.length >= MEMORY_SEARCH_SCAN_PER_SOURCE) {
      complete = false;
      break;
    }
    const oldest = page.entries[0]?.seq;
    if (oldest === undefined) break;
    before = oldest;
  }
  return { items, complete, floor: complete ? null : (floor ?? prevFloor ?? null) };
}

function readTranscriptEntryBySeq(store: AdmiralStore, seq: number): AdmiralTranscriptEntry | null {
  const page = store.transcriptRead({ limit: 1, before: seq + 1 });
  const entry = page.entries[0];
  return entry && entry.seq === seq ? entry : null;
}

export function searchAdmiralConversation(raw: AdmiralSearchConversationInput, deps: AdmiralMemoryDeps): unknown {
  if (raw.since !== undefined && raw.until !== undefined && raw.since > raw.until) fail("invalid_request");

  const state = deps.store.readState();
  const clearedThrough = state.clearedThrough;
  const activeDelegations = deps.store.listDelegations().filter((d) => !predatesClear(d, state));

  if (raw.anchor) {
    if (
      raw.cursor !== undefined
      || raw.scan !== undefined
      || raw.since !== undefined
      || raw.until !== undefined
      || raw.speaker !== undefined
      || raw.limit !== undefined
    ) {
      fail("invalid_request");
    }
    const beforeN = raw.before ?? MEMORY_SEARCH_DEFAULT_CONTEXT;
    const afterN = raw.after ?? MEMORY_SEARCH_DEFAULT_CONTEXT;
    const query = raw.query?.trim() || undefined;
    const qLower = query?.toLowerCase();
    const anchorSeq = raw.anchor.seq;

    if (anchorSeq <= clearedThrough) {
      return {
        anchor: { source: ADMIRAL_SOURCE, seq: anchorSeq },
        before: beforeN,
        after: afterN,
        ...(query ? { query } : {}),
        anchorFound: false,
        cleared: true,
        items: [],
        partial: false,
        sources: [{ source: ADMIRAL_SOURCE, status: "complete" as const, scanned: 0, matched: 0, clearedThrough }],
      };
    }

    const lo = Math.max(anchorSeq - beforeN, clearedThrough + 1);
    const hi = anchorSeq + afterN;
    const page = deps.store.transcriptRead({ limit: beforeN + afterN + 1, before: hi + 1 });
    const inRange = page.entries
      .filter((entry) => entry.seq >= lo && entry.seq <= hi)
      .sort((a, b) => a.seq - b.seq);

    const items = inRange.map((entry) => {
      const hit = entryHit(entry);
      if (!hit) return { source: ADMIRAL_SOURCE, seq: entry.seq, readable: false as const, reason: "withheld" as const };
      const linked = linkedDelegationsForEntry(entry, activeDelegations);
      return {
        source: ADMIRAL_SOURCE,
        seq: entry.seq,
        at: stamp(entry.at),
        kind: entry.kind,
        speaker: hit.speaker,
        ...("turnId" in entry && entry.turnId ? { turnId: entry.turnId } : {}),
        text: hit.text,
        ...(hit.attachmentIds ? { attachmentIds: hit.attachmentIds } : {}),
        ...(linked.length ? { linkedDelegations: linked } : {}),
        ...(qLower ? { matched: hit.text.toLowerCase().includes(qLower) } : {}),
        readable: true as const,
      };
    });

    return {
      anchor: { source: ADMIRAL_SOURCE, seq: anchorSeq },
      before: beforeN,
      after: afterN,
      ...(query ? { query } : {}),
      anchorFound: inRange.some((entry) => entry.seq === anchorSeq),
      items,
      partial: page.hasMore,
      sources: [{
        source: ADMIRAL_SOURCE,
        status: page.hasMore ? "partial" as const : "complete" as const,
        scanned: page.entries.length,
        matched: items.filter((item) => item.readable).length,
        ...(clearedThrough > 0 ? { clearedThrough } : {}),
      }],
    };
  }

  if (raw.before !== undefined || raw.after !== undefined) fail("invalid_request");
  if (raw.cursor !== undefined && raw.scan !== undefined) fail("invalid_request");

  const query = raw.query?.trim() || undefined;
  const qLower = query?.toLowerCase();
  const limit = raw.limit ?? MEMORY_SEARCH_DEFAULT_LIMIT;
  const expectedPrint = searchFingerprint(["admiral:primary", query ?? null, raw.since ?? null, raw.until ?? null, raw.speaker ?? null]);
  const advancing = raw.scan !== undefined;
  const keyset = raw.cursor !== undefined ? decodeSearchCursor(raw.cursor, expectedPrint) : null;
  const continued = raw.scan !== undefined
    ? decodeSearchScan(raw.scan, expectedPrint)
    : keyset ? { resume: keyset.resume, scanned: keyset.scanned } : null;

  const inTime = (at: number): boolean =>
    (raw.since === undefined || at >= raw.since) && (raw.until === undefined || at <= raw.until);
  const wantRole = (role: Role): boolean => raw.speaker === undefined || raw.speaker === role;
  const wantText = (text: string): boolean => qLower === undefined || text.toLowerCase().includes(qLower);

  const prevFloor = continued?.resume["admiral"];
  if (advancing && prevFloor === undefined) fail("invalid_scan");

  const scannedBatch = scanTranscript(deps.store, prevFloor);
  const matchedEntries: {
    readonly at: number;
    readonly seq: number;
    readonly kind: AdmiralTranscriptEntry["kind"];
    readonly turnId?: string;
    readonly speaker: Record<string, unknown>;
    readonly text: string;
    readonly attachmentIds?: readonly string[];
    readonly linkedDelegations: readonly LinkedDelegationBrief[];
  }[] = [];

  for (const entry of scannedBatch.items) {
    const hit = entryHit(entry);
    if (!hit) continue;
    if (!inTime(entry.at) || !wantRole(hit.role) || !wantText(hit.text)) continue;
    matchedEntries.push({
      at: entry.at,
      seq: entry.seq,
      kind: entry.kind,
      ...("turnId" in entry && entry.turnId ? { turnId: entry.turnId } : {}),
      speaker: hit.speaker,
      text: hit.text,
      ...(hit.attachmentIds ? { attachmentIds: hit.attachmentIds } : {}),
      linkedDelegations: linkedDelegationsForEntry(entry, activeDelegations),
    });
  }

  matchedEntries.sort((a, b) => b.at - a.at || b.seq - a.seq);
  const afterCursor = keyset
    ? matchedEntries.filter((item) => item.at < keyset.at || (item.at === keyset.at && item.seq < keyset.seq))
    : matchedEntries;

  const results = afterCursor.slice(0, limit).map((item) => {
    const clipped = clipSearchText(item.text);
    return {
      source: ADMIRAL_SOURCE,
      seq: item.seq,
      at: stamp(item.at),
      kind: item.kind,
      speaker: item.speaker,
      ...(item.turnId ? { turnId: item.turnId } : {}),
      text: clipped.text,
      ...(clipped.truncated ? { truncated: true as const } : {}),
      ...(item.attachmentIds ? { attachmentIds: item.attachmentIds } : {}),
      ...(item.linkedDelegations.length ? { linkedDelegations: item.linkedDelegations } : {}),
    };
  });

  // Keep the existing keyset cursor at the last hit actually returned.
  // Leave room for source metadata and continuation tokens. Even an
  // oversized first hit must advance (its fields can be paged separately).
  let remaining = MAX_RESULT_BYTES - 1_024 - Buffer.byteLength(JSON.stringify(query ?? ""));
  for (const [index, hit] of results.entries()) {
    remaining -= Buffer.byteLength(JSON.stringify(hit)) + 1;
    if (remaining < 0) {
      results.length = Math.max(1, index);
      break;
    }
  }
  const hasMore = afterCursor.length > results.length;
  const last = afterCursor[results.length - 1];
  const nextCursor = hasMore && last
    ? encodeSearchCursor({
      f: expectedPrint,
      last: { at: last.at, src: "admiral", seq: last.seq },
      resume: continued?.resume ?? {},
      scanned: ["admiral"],
    })
    : undefined;

  const nextFloor = scannedBatch.floor !== null && scannedBatch.floor < (prevFloor ?? Number.POSITIVE_INFINITY)
    ? scannedBatch.floor
    : null;
  const nextScan = nextFloor !== null
    ? encodeSearchScan({ f: expectedPrint, resume: { admiral: nextFloor } })
    : undefined;

  return {
    ...(query ? { query } : {}),
    ...(raw.speaker ? { speaker: raw.speaker } : {}),
    ...(raw.since !== undefined ? { since: raw.since } : {}),
    ...(raw.until !== undefined ? { until: raw.until } : {}),
    ...(advancing ? { scanContinued: true as const } : {}),
    limit,
    results,
    hasMore,
    ...(nextCursor ? { nextCursor } : {}),
    ...(nextScan ? { nextScan } : {}),
    partial: !scannedBatch.complete,
    sources: [{
      source: ADMIRAL_SOURCE,
      status: scannedBatch.complete ? "complete" as const : "partial" as const,
      scanned: scannedBatch.items.length,
      matched: matchedEntries.length,
      ...(clearedThrough > 0 ? { clearedThrough } : {}),
    }],
  };
}

export function traceAdmiralDelegation(raw: AdmiralTraceDelegationInput, deps: AdmiralMemoryDeps): unknown {
  const keys = [raw.delegationId !== undefined, raw.messageSeq !== undefined, raw.turnId !== undefined].filter(Boolean).length;
  if (keys !== 1) fail("invalid_request");

  const state = deps.store.readState();
  const clearedThrough = state.clearedThrough;
  const allDelegations = deps.store.listDelegations();

  if (raw.messageSeq !== undefined && raw.messageSeq <= clearedThrough) {
    return {
      query: { messageSeq: raw.messageSeq },
      cleared: true,
      clearedThrough,
      delegations: [],
    };
  }

  let matched: { readonly delegation: AdmiralDelegation; readonly linkBasis: "delegationId" | "sourceMessageSeq" | "sourceTurnId" }[] = [];
  if (raw.delegationId !== undefined) {
    const found = deps.store.getDelegation(raw.delegationId);
    if (!found) fail("unknown_delegation");
    if (predatesClear(found, state)) {
      return {
        query: { delegationId: raw.delegationId },
        cleared: true,
        clearedThrough,
        delegations: [{ delegationId: found.id, cleared: true as const, reason: "cleared" as const }],
      };
    }
    matched = [{ delegation: found, linkBasis: "delegationId" }];
  } else if (raw.messageSeq !== undefined) {
    matched = allDelegations
      .filter((d) => !predatesClear(d, state) && d.sourceMessageSeq === raw.messageSeq)
      .map((delegation) => ({ delegation, linkBasis: "sourceMessageSeq" as const }));
  } else if (raw.turnId !== undefined) {
    const byTurn = allDelegations.filter((d) => d.sourceTurnId === raw.turnId);
    const activeByTurn = byTurn.filter((d) => !predatesClear(d, state));
    if (byTurn.length > 0 && activeByTurn.length === 0) {
      return {
        query: { turnId: raw.turnId },
        cleared: true,
        clearedThrough,
        delegations: [],
      };
    }
    matched = activeByTurn.map((delegation) => ({ delegation, linkBasis: "sourceTurnId" as const }));
  }

  const traced = matched.map(({ delegation, linkBasis }) => {
    const sourceMessage = (() => {
      if (delegation.sourceMessageSeq === undefined) return null;
      if (delegation.sourceMessageSeq <= clearedThrough) {
        return { seq: delegation.sourceMessageSeq, cleared: true as const };
      }
      const entry = readTranscriptEntryBySeq(deps.store, delegation.sourceMessageSeq);
      if (!entry || entry.kind !== "message") return null;
      return { seq: entry.seq, at: stamp(entry.at), text: entry.text };
    })();

    if (delegation.targetKind === "taskforce" && delegation.taskforceId) {
      const startSeq = delegation.taskforceMessageSeq ?? 0;
      const allDelegations = deps.store.listDelegations();
      const nextDelegationSeq = allDelegations
        .filter((other) => other.id !== delegation.id && other.targetKind === "taskforce" && other.taskforceId === delegation.taskforceId
          && (other.taskforceMessageSeq ?? 0) > startSeq)
        .reduce((min, other) => Math.min(min, other.taskforceMessageSeq ?? Infinity), Infinity);
      const tfRead = deps.commodores.readTaskforce?.(delegation.taskforceId, {
        afterSeq: Math.max(0, (delegation.taskforceMessageSeq ?? 1) - 1),
        limit: 200,
      }) ?? null;
      const anchorFound = tfRead?.entries.some((entry) => entry.seq === delegation.taskforceMessageSeq && entry.speaker.kind === "admiral") ?? false;
      const tfReplies = tfRead && anchorFound
        ? tfRead.entries
          .filter((entry) => entry.seq > startSeq && entry.seq < nextDelegationSeq && entry.speaker.kind === "commodore" && entry.text.trim())
          .map((entry) => ({
            seq: entry.seq,
            at: stamp(entry.at),
            commodoreId: entry.speaker.kind === "commodore" ? entry.speaker.commodoreId : "",
            alias: entry.speaker.kind === "commodore" ? entry.speaker.alias : "",
            text: entry.text,
          }))
        : [];
      const replyBoundary: BoundedReplyStatus = delegation.taskforceMessageSeq === undefined
        ? "unconfirmed_no_anchor"
        : !anchorFound
          ? "unconfirmed_anchor_not_visible"
          : tfReplies.length ? "confirmed" : "no_reply_yet";
      const allObjs = deps.objectives.listObjectives();
      const linked = new Set(delegation.objectives?.map((item) => item.objectiveId));
      const verifiedObjectives = allObjs.filter((item) => linked.has(item.objectiveId));
      const verifiedObjectiveIds = new Set(verifiedObjectives.map((item) => item.objectiveId));
      const verifiedObjective = verifiedObjectives[0] ?? null;
      const relevantOpenAsks = tfRead
        ? tfRead.members.flatMap((m) => m.openAsks.filter((ask) => {
          if (ask.admiralDelegationId) return ask.admiralDelegationId === delegation.id;
          if (ask.objectiveId && verifiedObjectiveIds.has(ask.objectiveId)) return true;
          return ask.taskforceId === delegation.taskforceId && nextDelegationSeq === Infinity;
        }))
        : [];
      return {
        delegation: {
          operationId: delegation.taskId,
          id: delegation.id,
          targetKind: "taskforce" as const,
          taskforceId: delegation.taskforceId,
          taskforceName: delegation.taskforceName ?? delegation.commodoreAlias,
          ...(delegation.machine ? { machine: machineLabel(delegation.machine) } : {}),
          excludedByMessageSeq: delegation.excludedByMessageSeq,
          ...(verifiedObjective ? { objectiveId: verifiedObjective.objectiveId, objectiveTitle: verifiedObjective.title } : {}),
          request: delegation.request,
          status: delegation.status,
          needsAttention: delegation.needsAttention,
          ...(delegation.attentionReason ? { attentionReason: delegation.attentionReason } : {}),
          ...(delegation.summary ? { summary: delegation.summary } : {}),
          ...(delegation.sourceMessageSeq !== undefined ? { sourceMessageSeq: delegation.sourceMessageSeq } : {}),
          ...(delegation.sourceTurnId ? { sourceTurnId: delegation.sourceTurnId } : {}),
          ...(delegation.taskforceMessageSeq !== undefined ? { taskforceMessageSeq: delegation.taskforceMessageSeq } : {}),
          createdAt: stamp(delegation.createdAt),
          updatedAt: stamp(delegation.updatedAt),
          ...(delegation.completedAt !== undefined ? { completedAt: stamp(delegation.completedAt) } : {}),
        },
        grounding: {
          linkBasis,
          sourceTranscriptCleared: delegation.sourceMessageSeq !== undefined && delegation.sourceMessageSeq <= clearedThrough,
          replyBoundary,
          objectiveLinkStatus: verifiedObjective ? "verified" as const : "none" as const,
        },
        sourceMessage,
        taskforce: tfRead
          ? {
              taskforceId: tfRead.taskforceId,
              name: tfRead.name,
              topic: tfRead.topic,
              judging: tfRead.judging,
              chainPaused: tfRead.chain.paused,
              openAsks: relevantOpenAsks,
              replyBoundary,
              replies: tfReplies,
            }
          : null,
        objective: verifiedObjective
          ? {
              objectiveId: verifiedObjective.objectiveId,
              title: verifiedObjective.title,
              status: verifiedObjective.status,
            ...(verifiedObjective.archived ? { archived: true } : {}),
              ...(verifiedObjective.archived ? { archived: true } : {}),
              missionsDone: verifiedObjective.missionsDone,
              missionsTotal: verifiedObjective.missionsTotal,
              criteriaMet: verifiedObjective.criteriaMet,
              criteriaTotal: verifiedObjective.criteriaTotal,
              updatedAt: stamp(verifiedObjective.updatedAt),
              ...(verifiedObjective.results?.length ? { results: verifiedObjective.results } : {}),
            }
          : null,
        objectives: verifiedObjectives.map(({ objectiveId, commodoreId, title, status, archived }) => ({ objectiveId, commodoreId, title, status, ...(archived ? { archived: true } : {}) })),
        evidence: delegation.evidence ?? [],
      };
    }

    const liveRead = readDelegationWindow(deps.commodores, delegation);

    const bounded = liveRead
      ? extractBoundedCommodoreReplies(liveRead.entries, delegation)
      : {
          status: delegation.commodoreMessageSeq === undefined ? "unconfirmed_no_anchor" as const : "unconfirmed_anchor_not_visible" as const,
          replies: [],
          lastSeq: delegation.lastCheckedSeq ?? 0,
        };

    const commodoreObjectives = deps.objectives.listObjectives(delegation.commodoreId);
    const objResolved = resolveDelegationObjective(delegation, commodoreObjectives);
    const verifiedObjective = objResolved.objective;
    const linked = new Set(delegation.objectives?.map((item) => item.objectiveId));
    if (verifiedObjective) linked.add(verifiedObjective.objectiveId);
    const verifiedObjectives = commodoreObjectives.filter((item) =>
      item.commodoreId === delegation.commodoreId && linked.has(item.objectiveId));
    const verifiedObjectiveIds = new Set(verifiedObjectives.map((item) => item.objectiveId));

    const { verified: verifiedEvidence, unconfirmedCount: unconfirmedEvidenceCount } = partitionDelegationEvidence(
      delegation.evidence,
      delegation.commodoreId,
      verifiedObjectiveIds,
    );

    const relevantOpenAsks = liveRead
      ? liveRead.openAsks.filter((ask) => ask.admiralDelegationId === delegation.id)
      : [];

    const confirmedLatestReply = bounded.status === "confirmed"
      ? bounded.replies[bounded.replies.length - 1]?.text
      : undefined;

    return {
      delegation: {
        operationId: delegation.taskId,
        id: delegation.id,
        excludedByMessageSeq: delegation.excludedByMessageSeq,
        commodoreId: delegation.commodoreId,
        commodoreAlias: delegation.commodoreAlias,
        ...(delegation.machine ? { machine: machineLabel(delegation.machine) } : {}),
        ...(delegation.theaterId ? { theaterId: delegation.theaterId } : {}),
        ...(delegation.theaterLabel ? { theaterLabel: delegation.theaterLabel } : {}),
        ...(verifiedObjective ? { objectiveId: verifiedObjective.objectiveId, objectiveTitle: verifiedObjective.title } : {}),
        request: delegation.request,
        status: delegation.status,
        needsAttention: delegation.needsAttention,
        ...(delegation.attentionReason ? { attentionReason: delegation.attentionReason } : {}),
        ...(delegation.summary ? { summary: delegation.summary } : {}),
        ...(confirmedLatestReply !== undefined ? { latestReply: confirmedLatestReply } : {}),
        ...(delegation.sourceMessageSeq !== undefined ? { sourceMessageSeq: delegation.sourceMessageSeq } : {}),
        ...(delegation.sourceTurnId ? { sourceTurnId: delegation.sourceTurnId } : {}),
        ...(delegation.transcriptSeq !== undefined ? { transcriptSeq: delegation.transcriptSeq } : {}),
        ...(delegation.commodoreMessageSeq !== undefined ? { commodoreMessageSeq: delegation.commodoreMessageSeq } : {}),
        createdAt: stamp(delegation.createdAt),
        updatedAt: stamp(delegation.updatedAt),
        ...(delegation.completedAt !== undefined ? { completedAt: stamp(delegation.completedAt) } : {}),
      },
      grounding: {
        linkBasis,
        sourceTranscriptCleared: delegation.sourceMessageSeq !== undefined && delegation.sourceMessageSeq <= clearedThrough,
        replyBoundary: bounded.status,
        objectiveLinkStatus: objResolved.status,
        ...(objResolved.status === "mismatch"
          ? { unconfirmedObjectiveId: delegation.objectiveId }
          : {}),
        ...(unconfirmedEvidenceCount > 0 ? { unconfirmedEvidenceCount } : {}),
      },
      sourceMessage,
      commodore: liveRead
        ? {
            commodoreId: liveRead.commodoreId,
            alias: liveRead.alias,
            phase: liveRead.phase,
            openAsks: relevantOpenAsks,
            replyBoundary: bounded.status,
            ...(bounded.lastResult ? { result: { seq: bounded.lastResult.seq, outcome: bounded.lastResult.outcome } } : {}),
            replies: bounded.replies.map((r) => ({ seq: r.seq, at: stamp(r.at), text: r.text })),
          }
        : null,
      objective: verifiedObjective
        ? {
            objectiveId: verifiedObjective.objectiveId,
            title: verifiedObjective.title,
            status: verifiedObjective.status,
            ...(verifiedObjective.archived ? { archived: true } : {}),
            missionsDone: verifiedObjective.missionsDone,
            missionsTotal: verifiedObjective.missionsTotal,
            criteriaMet: verifiedObjective.criteriaMet,
            criteriaTotal: verifiedObjective.criteriaTotal,
            updatedAt: stamp(verifiedObjective.updatedAt),
            ...(verifiedObjective.results?.length ? { results: verifiedObjective.results } : {}),
          }
        : null,
      objectives: verifiedObjectives.map(({ objectiveId, title, status, archived }) => ({ objectiveId, title, status, ...(archived ? { archived: true } : {}) })),
      evidence: verifiedEvidence,
    };
  });

  return {
    query: {
      ...(raw.delegationId !== undefined ? { delegationId: raw.delegationId } : {}),
      ...(raw.messageSeq !== undefined ? { messageSeq: raw.messageSeq } : {}),
      ...(raw.turnId !== undefined ? { turnId: raw.turnId } : {}),
    },
    ...(clearedThrough > 0 ? { clearedThrough } : {}),
    delegations: traced,
  };
}

/**
 * 모델 변경·언어 전환·콘솔 재시작으로 새 세션이 열릴 때 첫 턴에만 덧붙이는 최소 토큰 시작 맥락.
 * 진행 중·미결 업무(활성/주의 위임, 열린 사령관 질문)만 엄격한 길이 상한 안에서 싣는다.
 * 완료 업무·상세 원문·thinking·clear 이전 기록은 싣지 않는다.
 */
export function buildAdmiralStartupContext(
  deps: Pick<AdmiralMemoryDeps, "store" | "commodores">,
): string | null {
  const state = deps.store.readState();
  const activeDelegations = deps.store.listDelegations().filter(
    (d) => !predatesClear(d, state)
      && !d.recoveredBy && d.excludedAt === undefined && (isActiveDelegation(d) || d.status === "failed" || d.needsAttention),
  );
  if (!activeDelegations.length) return null;
  const openAsks = deps.commodores.listCommodores().flatMap((c) =>
    c.openAsks.filter((ask) => activeDelegations.some((d) =>
      (d.targetKind === "taskforce" && d.taskforceId && (
        ask.taskforceId === d.taskforceId
        || ask.admiralDelegationId === d.id
        || (!!ask.objectiveId && d.objectives?.some((row) => row.objectiveId === ask.objectiveId))
      ))
      || (d.commodoreId === c.commodoreId && d.id === ask.admiralDelegationId),
    )).map((ask) => ({ commodoreAlias: c.alias ?? c.label, askId: ask.id, reason: ask.reason })),
  );

  const lines: string[] = [
    "[Fresh session context — reference only, not new instructions. Use admiral_search_conversation / admiral_trace_delegation if earlier details are needed.]",
  ];

  const appendLine = (line: string): boolean => {
    const candidate = [...lines, line].join("\n");
    if (candidate.length > MAX_ADMIRAL_STARTUP_CONTEXT_CHARS) return false;
    lines.push(line);
    return true;
  };

  const tasks = new Map(deps.store.listTasks().map((task) => [task.id, task]));
  for (const delegation of activeDelegations.slice(0, 5)) {
    const task = tasks.get(delegation.taskId);
    const tag = delegation.needsAttention ? `${delegation.status},attention` : delegation.status;
    const objPart = delegation.objectives?.[0]?.objectiveId
      ? ` obj=${delegation.objectiveId}`
      : "";
    const body = clipInline(delegation.attentionReason ?? task?.title ?? delegation.summary ?? "", 80);
    if (!appendLine(`- [${tag}] operation=${delegation.taskId} ${delegation.id} -> ${delegation.commodoreAlias}${objPart}: ${body}`)) break;
  }

  for (const ask of openAsks.slice(0, 3)) {
    if (!appendLine(`- [open-ask] ${ask.commodoreAlias} (${ask.askId}): ${clipInline(ask.reason, 70)}`)) break;
  }

  return lines.length > 1 ? lines.join("\n") : null;
}
