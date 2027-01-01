import { randomUUID } from "node:crypto";
import { Buffer } from "node:buffer";

import { z } from "zod";

import { isDefaultMemoryBranch, MEMORY_BRANCHES, MEMORY_STALE_MS, type MemoryBranch, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { ConsoleIsolatedAgentHost } from "../../execution/host/agent/console-resident.js";
import type { InternalAgentSession } from "../../execution/host/agent/agent-session.js";
import type { AgentEvent } from "../../execution/shared/agent.js";
import type { CommodoreBoardAdapter, CommodoreBoardMemoryEvidence, CommodoreBoardMemorySummaryItem } from "../../objectives/shared/commodore-board.js";
import { MAX_MEMORY_BODY, MAX_MEMORY_DESCRIPTION, MAX_MEMORY_TITLE, looksSecret, maskMemorySecrets, renderMemoryIndex } from "./memory.js";
import { searchCommodoreLedger, type MemorySearchTaskforce } from "./memory-search.js";
import { MEMORY_CONSOLIDATION_PROMPT } from "./prompt.js";
import { classifyFailure, maskSensitiveInfo, type CommodoreSessionCoordinates } from "./session.js";
import type { CommodoreStore } from "./store.js";
import {
  CONSOLIDATION_BURST_ADDED_REFS,
  CONSOLIDATION_BURST_CHANGED_REFS,
  CONSOLIDATION_BURST_INTERVAL_MS,
  CONSOLIDATION_INTERVAL_MS,
  CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES,
  CONSOLIDATION_MAX_BOARD_SUMMARY_ITEMS,
  CONSOLIDATION_MAX_CANDIDATES,
  CONSOLIDATION_MAX_EVIDENCE_EXCERPT,
  CONSOLIDATION_MAX_EVIDENCE_ITEMS,
  CONSOLIDATION_MAX_INPUT_BYTES,
  CONSOLIDATION_MAX_LEDGER_SEARCHES,
  CONSOLIDATION_MIN_CHANGED_REFS,
  CONSOLIDATION_MIN_STALE_REFS,
  CONSOLIDATION_PRESSURE_ENTRIES,
  CONSOLIDATION_PRESSURE_THRESHOLD,
  CONSOLIDATION_RETRY_DELAY_MS,
  CONSOLIDATION_TIMEOUT_MS,
  type MemoryConsolidationAction,
  type MemoryConsolidationApplyPlanInput,
  type MemoryConsolidationCitedEvidence,
  type MemoryConsolidationHeldAction,
  type MemoryConsolidationInspectedCandidate,
  type MemoryConsolidationInspection,
  type MemoryConsolidationMode,
  type MemoryConsolidationModelCandidate,
  type MemoryConsolidationModelEvidence,
  type MemoryConsolidationModelInput,
  type MemoryConsolidationPatch,
  type MemoryConsolidationRequestResult,
  type MemoryConsolidationRunOutcome,
  type MemoryConsolidationStorePort,
  type MemoryConsolidationTrigger,
} from "./memory-consolidation-types.js";

const BODY_HEADING = /^## /m;
export const CONSOLIDATION_MAX_REASON = 300;
const MAX_REASON = CONSOLIDATION_MAX_REASON;
const MAX_SUMMARY = 1_000;
const MAX_EVIDENCE_IDS_PER_ACTION = 8;
const BATCH_META_RESERVE_BYTES = 48;

export type ConsolidationGateDecision =
  | { readonly eligible: true; readonly trigger: MemoryConsolidationTrigger }
  | {
      readonly eligible: false;
      readonly reason: "no_baseline" | "interval_not_elapsed" | "below_threshold" | "retry_wait" | "retry_exhausted" | "no_candidates";
    };

/**
 * 저장소 점검 결과와 현재 시각으로 전체 훑기 정리 실행 자격을 판정한다.
 *
 * - 수동 요청은 주기·임계치·재시도 백오프를 무시하되 후보가 없으면 모델을 부르지 않는다.
 * - 초기 빈 상태(`lastSuccessAt === null && baselineAt === null`)는 자동 소급 실행을 막기 위해 fail-closed다.
 * - 전체 훑기(약 180KB+ 입력) 비용을 고려해 기본 최소 주기는 7일(변경 10건 이상 또는 재확인 필요 stale 10건 이상)이다.
 * - 기억 급증·다량 변경(고유 변경 20건 이상, 직전 정리 이후 신규 추가 15건 이상)이나 상한 압박(160개 이상 + 변경/stale 5건 이상)일 때만
 *   최소 3일(72시간) 경과 후 조기 실행한다.
 * - 첫 실패(`consecutiveFailures === 1`)는 6시간 뒤 다음 유휴 기회에 1회만 재시도한다.
 * - 재시도까지 실패(`consecutiveFailures >= 2`)하면 새 일반 변경이 생기고 기본 7일 주기가 지난 뒤 조건을 충족할 때까지 차단한다.
 */
export function evaluateConsolidationGate(
  inspection: MemoryConsolidationInspection,
  mode: MemoryConsolidationMode,
  now: number,
): ConsolidationGateDecision {
  if (mode === "manual") {
    if (inspection.candidates.length === 0) return { eligible: false, reason: "no_candidates" };
    return { eligible: true, trigger: "manual" };
  }

  if (inspection.consecutiveFailures === 1) {
    const retryAt = inspection.nextRetryAt ?? (inspection.lastFailureAt !== null ? inspection.lastFailureAt + CONSOLIDATION_RETRY_DELAY_MS : null);
    if (retryAt === null || !Number.isFinite(retryAt) || now < retryAt) {
      return { eligible: false, reason: "retry_wait" };
    }
    if (inspection.candidates.length === 0) return { eligible: false, reason: "no_candidates" };
    return { eligible: true, trigger: "retry" };
  }

  const pendingAddedCount = inspection.pendingAddedCount ?? 0;
  const hasCapacityPressure = inspection.totalEligibleCount >= CONSOLIDATION_PRESSURE_ENTRIES
    && (
      inspection.pendingChangedCount >= CONSOLIDATION_PRESSURE_THRESHOLD
      || inspection.staleRecheckCount >= CONSOLIDATION_PRESSURE_THRESHOLD
    );
  const meetsBurstThreshold = inspection.pendingChangedCount >= CONSOLIDATION_BURST_CHANGED_REFS
    || pendingAddedCount >= CONSOLIDATION_BURST_ADDED_REFS
    || hasCapacityPressure;
  const meetsNormalThreshold = inspection.pendingChangedCount >= CONSOLIDATION_MIN_CHANGED_REFS
    || pendingAddedCount >= CONSOLIDATION_MIN_CHANGED_REFS
    || inspection.staleRecheckCount >= CONSOLIDATION_MIN_STALE_REFS
    || hasCapacityPressure;

  if (inspection.consecutiveFailures >= 2) {
    if (!inspection.lastNormalChangeAt || !inspection.lastFailureAt || inspection.lastNormalChangeAt <= inspection.lastFailureAt) {
      return { eligible: false, reason: "retry_exhausted" };
    }
    if (now - inspection.lastFailureAt < CONSOLIDATION_INTERVAL_MS) return { eligible: false, reason: "retry_wait" };
    if (!meetsNormalThreshold) return { eligible: false, reason: "below_threshold" };
  } else {
    const anchor = inspection.lastSuccessAt ?? inspection.baselineAt;
    if (anchor === null || !Number.isFinite(anchor)) return { eligible: false, reason: "no_baseline" };
    const elapsed = now - anchor;
    if (elapsed < CONSOLIDATION_BURST_INTERVAL_MS) return { eligible: false, reason: "interval_not_elapsed" };
    if (elapsed < CONSOLIDATION_INTERVAL_MS) {
      if (!meetsBurstThreshold) return { eligible: false, reason: "interval_not_elapsed" };
    } else if (!meetsNormalThreshold) {
      return { eligible: false, reason: "below_threshold" };
    }
  }

  if (inspection.candidates.length === 0) return { eligible: false, reason: "no_candidates" };
  return { eligible: true, trigger: "idle" };
}

interface LoadedCandidate {
  readonly inspected: MemoryConsolidationInspectedCandidate;
  readonly entry: MemoryEntry;
  readonly model: MemoryConsolidationModelCandidate;
}

interface GatheredEvidence {
  readonly model: MemoryConsolidationModelEvidence;
  readonly locator: string;
}

const patchSchema = z.object({
  title: z.string().trim().min(1).max(MAX_MEMORY_TITLE).optional(),
  description: z.string().trim().min(1).max(MAX_MEMORY_DESCRIPTION).optional(),
  why: z.string().trim().min(1).max(MAX_MEMORY_BODY).optional(),
  how: z.string().trim().min(1).max(MAX_MEMORY_BODY).optional(),
  principle: z.boolean().optional(),
}).strict();

const evidenceIdsSchema = z.array(z.string().trim().min(1).max(200)).max(MAX_EVIDENCE_IDS_PER_ACTION);
const reasonSchema = z.string().trim().min(1).max(MAX_REASON);
const refSchema = z.string().trim().min(5).max(160);

const rawActionSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("merge"),
    targetRef: refSchema,
    sourceRefs: z.array(refSchema).min(1).max(CONSOLIDATION_MAX_CANDIDATES - 1),
    patch: patchSchema.default({}),
    reason: reasonSchema,
    evidenceIds: evidenceIdsSchema.optional(),
  }),
  z.object({
    op: z.literal("update"),
    ref: refSchema,
    patch: patchSchema,
    reason: reasonSchema,
    evidenceIds: evidenceIdsSchema.optional(),
  }),
  z.object({
    op: z.literal("delete"),
    ref: refSchema,
    reason: reasonSchema,
    evidenceIds: evidenceIdsSchema.optional(),
  }),
  z.object({
    op: z.literal("verify"),
    ref: refSchema,
    reason: reasonSchema,
    evidenceIds: evidenceIdsSchema.optional(),
  }),
  z.object({
    op: z.literal("keep_unverified"),
    ref: refSchema,
    reason: reasonSchema,
    evidenceIds: evidenceIdsSchema.optional(),
  }),
  z.object({
    op: z.literal("keep"),
    ref: refSchema,
    reason: reasonSchema,
  }),
]);

const rawEnvelopeSchema = z.object({
  actions: z.array(z.unknown()),
});

export interface ValidatedConsolidationDecisions {
  readonly summary: string;
  readonly actions: readonly MemoryConsolidationAction[];
  readonly heldActions: readonly MemoryConsolidationHeldAction[];
  readonly citedEvidence: readonly MemoryConsolidationCitedEvidence[];
}

/** 모델 출력 파싱·스키마 검증 실패 — 오류 코드는 유지하되 실패 상세와 zod issue 경로를 함께 보존한다. */
export class ConsolidationOutputError extends Error {
  readonly code = "invalid_consolidation_output";
  readonly detail: string;
  readonly schemaIssues?: readonly string[];

  constructor(detail: string, schemaIssues?: readonly string[]) {
    super("invalid_consolidation_output");
    this.name = "ConsolidationOutputError";
    this.detail = detail;
    if (schemaIssues?.length) this.schemaIssues = schemaIssues;
  }
}

function formatZodIssues(issues: readonly z.ZodIssue[], prefix: readonly PropertyKey[] = []): string[] {
  return issues.map((issue) => {
    const fullPath = [...prefix, ...issue.path];
    const issuePath = fullPath.length > 0 ? fullPath.map((segment) => String(segment)).join(".") : "(root)";
    return `${issuePath}: ${issue.message}`;
  });
}

function extractRawActionMeta(rawAction: unknown): {
  readonly op?: string;
  readonly ref?: string;
  readonly sourceRefs?: readonly string[];
  readonly refs: readonly string[];
} {
  if (!isJsonRecord(rawAction)) return { refs: [] };
  const op = typeof rawAction.op === "string" && rawAction.op.trim() ? rawAction.op.trim() : undefined;
  const targetRef = typeof rawAction.targetRef === "string" && rawAction.targetRef.trim() ? rawAction.targetRef.trim() : undefined;
  const singleRef = typeof rawAction.ref === "string" && rawAction.ref.trim() ? rawAction.ref.trim() : undefined;
  const ref = targetRef ?? singleRef;
  const sourceRefs = Array.isArray(rawAction.sourceRefs)
    ? rawAction.sourceRefs.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim())
    : undefined;
  const refs = [...new Set([...(ref ? [ref] : []), ...(sourceRefs ?? [])])];
  return {
    ...(op ? { op } : {}),
    ...(ref ? { ref } : {}),
    ...(sourceRefs?.length ? { sourceRefs } : {}),
    refs,
  };
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tryParseJsonRecord(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 모델이 반환한 텍스트에서 JSON 객체를 추출한다.
 * - 순수 JSON 객체, 코드 펜스(앞뒤 설명 문장 포함), 또는 설명 문장 사이의 균형 잡힌 JSON 객체를 허용한다.
 * - 후보가 여러 개면 `actions` 키를 가진 객체를 우선 선택한다.
 * - 긴 출력에서 괄호 하나가 어긋나 전체가 깨졌으면 온전한 action만 건지고, 깨진 action은 null로 남겨 보류로 기록하게 한다.
 */
function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const direct = tryParseJsonRecord(trimmed);
  if (direct) return direct;

  let fallback: Record<string, unknown> | null = null;
  const fencePattern = /```(?:json)?\s*\n?([\s\S]*?)```/giu;
  for (const match of trimmed.matchAll(fencePattern)) {
    const parsed = tryParseJsonRecord(match[1]!.trim());
    if (!parsed) continue;
    if ("actions" in parsed) return parsed;
    fallback ??= parsed;
  }
  if (fallback) return fallback;

  // 펜스 없이 앞뒤 문장이 붙은 경우 문자열 리터럴을 존중해 균형 잡힌 최상위 `{...}` 구간을 찾는다.
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const parsed = tryParseJsonRecord(trimmed.slice(start, i + 1));
        start = -1;
        if (!parsed) continue;
        if ("actions" in parsed) return parsed;
        fallback ??= parsed;
      }
    }
  }
  const actionsAt = trimmed.indexOf('"actions"');
  const actions = actionsAt < 0 ? [] : trimmed.slice(actionsAt).split(/(?=\{\s*"op"\s*:)/u).slice(1).map((chunk) => {
    try { return extractJsonObject(chunk); } catch { return null; }
  });
  if (actions.some((action) => action !== null)) return { actions };
  if (fallback) return fallback;

  throw new Error("no JSON object found in model output");
}

function isPatchSafe(patch: MemoryConsolidationPatch, requireNonEmpty: boolean): boolean {
  const fields = [patch.title, patch.description, patch.why, patch.how];
  if (requireNonEmpty && patch.principle === undefined && fields.every((value) => value === undefined)) return false;
  if (fields.some((value) => value !== undefined && looksSecret(value))) return false;
  if ((patch.why !== undefined && BODY_HEADING.test(patch.why)) || (patch.how !== undefined && BODY_HEADING.test(patch.how))) {
    return false;
  }
  return true;
}

/**
 * 모델 JSON 출력을 검증해 `applyPlan`에 넘길 안전한 결정 목록으로 정제한다.
 *
 * - 최상위 JSON 파싱 실패나 `actions` 배열 누락만 전체 실패(`ConsolidationOutputError`)로 처리한다.
 * - 개별 action의 스키마 위반은 전체 답을 버리지 않고 보류(`heldActions`)로 기록하며 나머지 action은 그대로 진행한다.
 * - `summary`가 길이 상한을 넘으면 실패시키지 않고 잘라서 사용한다.
 * - 입력 후보 집합 밖의 ref나 배치 내 중복 사용 ref(merge 양쪽 포함)는 거절한다.
 * - 근거 ID가 없더라도 merge·update·delete·verify를 보류하거나 강등하지 않고, 유효한 관련 근거 ID만 인용 기록으로 남긴다.
 * - 누락된 stale 후보도 명시적 `keep_unverified`로 보태 7일 보류를 남긴다.
 */
export function parseAndValidateConsolidationOutput(
  rawText: string,
  candidates: readonly { readonly ref: string; readonly stale: boolean }[],
  evidence: readonly GatheredEvidence[],
): ValidatedConsolidationDecisions {
  let json: Record<string, unknown>;
  try { json = extractJsonObject(rawText); }
  catch (error) {
    const parseMessage = error instanceof Error ? error.message : String(error);
    throw new ConsolidationOutputError(`json_parse: ${parseMessage}`);
  }

  const envelope = rawEnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    const issues = formatZodIssues(envelope.error.issues);
    throw new ConsolidationOutputError(`schema: ${issues.slice(0, 5).join("; ")}`, issues);
  }

  const rawSummary = typeof json.summary === "string" ? json.summary.trim() : "";
  const summary = rawSummary.slice(0, MAX_SUMMARY) || "Memory consolidation reviewed";

  const candidateByRef = new Map(candidates.map((candidate) => [candidate.ref, candidate] as const));
  const evidenceById = new Map(evidence.map((item) => [item.model.id, item] as const));
  const usedRefs = new Set<string>();
  const actions: MemoryConsolidationAction[] = [];
  const heldActions: MemoryConsolidationHeldAction[] = [];
  const citedRefsByEvidenceId = new Map<string, Set<string>>();

  const collectRelevantEvidence = (ids: readonly string[] | undefined, actionRefs: readonly string[]): string[] => {
    if (!ids?.length) return [];
    const unique = [...new Set(ids)];
    const valid: string[] = [];
    for (const id of unique) {
      const found = evidenceById.get(id);
      if (!found || !found.model.relatedRefs.some((ref) => actionRefs.includes(ref))) continue;
      valid.push(id);
    }
    return valid;
  };

  const recordCitation = (evidenceIds: readonly string[], refs: readonly string[]) => {
    for (const id of evidenceIds) {
      let set = citedRefsByEvidenceId.get(id);
      if (!set) { set = new Set<string>(); citedRefsByEvidenceId.set(id, set); }
      for (const ref of refs) if (evidenceById.get(id)!.model.relatedRefs.includes(ref)) set.add(ref);
    }
  };

  const deferRefs = (refs: readonly string[], reason: string) => {
    for (const ref of refs) {
      if (usedRefs.has(ref)) continue;
      const candidate = candidateByRef.get(ref);
      if (!candidate) continue;
      usedRefs.add(ref);
      actions.push(candidate.stale
        ? { op: "keep_unverified", ref, reason }
        : { op: "keep", ref, reason });
    }
  };

  const rawActions = envelope.data.actions.slice(0, CONSOLIDATION_MAX_CANDIDATES * 2);
  for (let index = 0; index < rawActions.length; index += 1) {
    const rawAction = rawActions[index];
    const parsedAction = rawActionSchema.safeParse(rawAction);
    if (!parsedAction.success) {
      const issues = formatZodIssues(parsedAction.error.issues, ["actions", index]);
      const meta = extractRawActionMeta(rawAction);
      for (const ref of meta.refs) {
        if (candidateByRef.has(ref)) usedRefs.add(ref);
      }
      heldActions.push({
        index,
        ...(meta.op ? { op: meta.op } : {}),
        ...(meta.ref ? { ref: meta.ref } : {}),
        ...(meta.sourceRefs?.length ? { sourceRefs: meta.sourceRefs } : {}),
        reason: issues.slice(0, 5).join("; "),
      });
      continue;
    }
    const action = parsedAction.data;
    if (action.op === "merge") {
      const sources = [...new Set(action.sourceRefs)];
      if (sources.length !== action.sourceRefs.length || sources.includes(action.targetRef)) continue;
      const allRefs = [action.targetRef, ...sources];
      if (allRefs.some((ref) => !candidateByRef.has(ref) || usedRefs.has(ref))) continue;
      if (!isPatchSafe(action.patch, false)) {
        deferRefs(allRefs, "unsafe_patch");
        continue;
      }
      const evidenceIds = collectRelevantEvidence(action.evidenceIds, allRefs);
      for (const ref of allRefs) usedRefs.add(ref);
      recordCitation(evidenceIds, allRefs);
      actions.push({
        op: "merge",
        targetRef: action.targetRef,
        sourceRefs: sources,
        patch: action.patch,
        reason: action.reason,
        evidenceIds,
      });
      continue;
    }

    if (!candidateByRef.has(action.ref) || usedRefs.has(action.ref)) continue;

    if (action.op === "update") {
      if (!isPatchSafe(action.patch, true)) {
        deferRefs([action.ref], "unsafe_patch");
        continue;
      }
      const evidenceIds = collectRelevantEvidence(action.evidenceIds, [action.ref]);
      usedRefs.add(action.ref);
      recordCitation(evidenceIds, [action.ref]);
      actions.push({
        op: "update",
        ref: action.ref,
        patch: action.patch,
        reason: action.reason,
        evidenceIds,
      });
      continue;
    }

    if (action.op === "delete") {
      const evidenceIds = collectRelevantEvidence(action.evidenceIds, [action.ref]);
      usedRefs.add(action.ref);
      recordCitation(evidenceIds, [action.ref]);
      actions.push({
        op: "delete",
        ref: action.ref,
        reason: action.reason,
        evidenceIds,
      });
      continue;
    }

    if (action.op === "verify") {
      const evidenceIds = collectRelevantEvidence(action.evidenceIds, [action.ref]);
      usedRefs.add(action.ref);
      recordCitation(evidenceIds, [action.ref]);
      actions.push({
        op: "verify",
        ref: action.ref,
        reason: action.reason,
        evidenceIds,
      });
      continue;
    }

    if (action.op === "keep_unverified") {
      const evidenceIds = collectRelevantEvidence(action.evidenceIds, [action.ref]);
      usedRefs.add(action.ref);
      recordCitation(evidenceIds, [action.ref]);
      actions.push({
        op: "keep_unverified",
        ref: action.ref,
        reason: action.reason,
        ...(evidenceIds.length ? { evidenceIds } : {}),
      });
      continue;
    }

    usedRefs.add(action.ref);
    actions.push(candidateByRef.get(action.ref)?.stale
      ? { op: "keep_unverified", ref: action.ref, reason: "not_confirmed" }
      : { op: "keep", ref: action.ref, reason: action.reason || "unchanged" });
  }

  for (const candidate of candidates) {
    if (!usedRefs.has(candidate.ref)) deferRefs([candidate.ref], candidate.stale ? "not_confirmed" : "unchanged");
  }

  const citedEvidence: MemoryConsolidationCitedEvidence[] = [];
  for (const [id, refs] of citedRefsByEvidenceId) {
    const found = evidenceById.get(id);
    if (!found) continue;
    citedEvidence.push({
      id,
      kind: found.model.kind,
      locator: found.locator,
      refs: [...refs],
    });
  }

  return {
    summary,
    actions,
    heldActions,
    citedEvidence,
  };
}

function clipExcerpt(raw: string, max = CONSOLIDATION_MAX_EVIDENCE_EXCERPT): string {
  const clean = maskSensitiveInfo(raw.replace(/\s+/gu, " ").trim());
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const BOARD_SUMMARY_TEXT_MAX = 120;
const BOARD_SUMMARY_STATUSES = new Set<string>(["open", "done", "archived"]);
const BOARD_SUMMARY_PR_STATES = new Set<string>(["open", "merged", "closed"]);

/** 보드 요약 한 조각 — 개행·제어문자를 공백으로 접고 비밀값·홈 경로를 가린 뒤 코드 포인트 단위로 자른다. */
function cleanBoardSummaryText(raw: string, max = BOARD_SUMMARY_TEXT_MAX): string {
  const flat = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu, " ").replace(/\s+/gu, " ").trim();
  const masked = maskMemorySecrets(maskSensitiveInfo(flat));
  const chars = Array.from(masked);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : masked;
}

function boardSummaryDate(at: number): string {
  if (!Number.isFinite(at) || Math.abs(at) > 8.64e15) return "unknown";
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * 정리 모델에 주는 보드 요약 — 목표 하나를 한 줄로 그린다(`- [YYYY-MM-DD] [status] 제목 | PR #n(state): 제목; ...`).
 * 입력 순서(진행 중 먼저, 이어서 완료·보관 최신순)를 지키고, UTF-8 바이트 상한은 줄 경계에서만 자른다.
 */
export function renderBoardSummary(
  items: readonly CommodoreBoardMemorySummaryItem[],
  maxBytes: number = CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES,
): string {
  const lines: string[] = [];
  let bytes = 0;
  for (const item of items) {
    const status = BOARD_SUMMARY_STATUSES.has(item.status) ? item.status : "open";
    const title = cleanBoardSummaryText(item.title) || "(untitled)";
    const prs = item.prs
      .filter((pr) => Number.isSafeInteger(pr.number) && pr.number > 0)
      .map((pr) => {
        const state = pr.state && BOARD_SUMMARY_PR_STATES.has(pr.state) ? `(${pr.state})` : "";
        const prTitle = pr.title ? cleanBoardSummaryText(pr.title) : "";
        return `PR #${pr.number}${state}${prTitle ? `: ${prTitle}` : ""}`;
      })
      .join("; ");
    const line = `- [${boardSummaryDate(item.updatedAt)}] [${status}] ${title}${prs ? ` | ${prs}` : ""}`;
    const lineBytes = Buffer.byteLength(line, "utf8") + (lines.length ? 1 : 0);
    if (bytes + lineBytes > maxBytes) break;
    lines.push(line);
    bytes += lineBytes;
  }
  return lines.join("\n");
}

function candidateSearchKeywords(candidate: LoadedCandidate): readonly string[] {
  const tokens: string[] = [];
  if (candidate.entry.topic.trim().length >= 2) tokens.push(candidate.entry.topic.trim());
  const titleWords = candidate.entry.title
    .split(/[\s/,:;()[\]_-]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length >= 3);
  for (const word of titleWords.slice(0, 3)) {
    if (!tokens.includes(word)) tokens.push(word);
  }
  return tokens;
}

function matchesBoardRecord(candidate: LoadedCandidate, record: CommodoreBoardMemoryEvidence): boolean {
  const haystack = `${record.title} ${record.summary}`.toLowerCase();
  return candidateSearchKeywords(candidate).some((keyword) => haystack.includes(keyword.toLowerCase()));
}

/**
 * 호스트가 허용된 원본 출처(해당 사령관 소유 보드 목표, 본인/참여 검증 TF 기록)에서만 제한된 근거를 선별한다.
 * 모델에는 일반 도구·파일 읽기 권한을 주지 않으며, 여기서 모은 발췌는 데이터로만 전달된다.
 */
function gatherConsolidationEvidence(
  commodoreId: string,
  candidates: readonly LoadedCandidate[],
  deps: {
    readonly store: CommodoreStore;
    readonly board: () => CommodoreBoardAdapter | null;
    readonly taskforce?: MemorySearchTaskforce;
  },
): GatheredEvidence[] {
  const gathered: GatheredEvidence[] = [];
  const seenIds = new Set<string>();
  const refsWithEvidence = new Set<string>();

  const objectiveToRefs = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    for (const source of candidate.entry.sources) {
      let set = objectiveToRefs.get(source.objectiveId);
      if (!set) { set = new Set<string>(); objectiveToRefs.set(source.objectiveId, set); }
      set.add(candidate.entry.ref);
    }
  }

  const board = deps.board();
  if (board?.memoryEvidence) {
    let records: readonly CommodoreBoardMemoryEvidence[] = [];
    try {
      records = board.memoryEvidence(commodoreId, [...objectiveToRefs.keys()], { recentLimit: 5 });
    } catch {
      records = [];
    }
    for (const record of records) {
      if (gathered.length >= CONSOLIDATION_MAX_EVIDENCE_ITEMS) break;
      const id = `objective:${record.objectiveId}`;
      if (seenIds.has(id)) continue;
      const related = new Set<string>(objectiveToRefs.get(record.objectiveId) ?? []);
      if (related.size === 0) {
        for (const candidate of candidates) {
          if (matchesBoardRecord(candidate, record)) related.add(candidate.entry.ref);
        }
      }
      if (related.size === 0) continue;
      seenIds.add(id);
      for (const ref of related) refsWithEvidence.add(ref);
      gathered.push({
        locator: record.objectiveId,
        model: {
          id,
          kind: "objective",
          at: new Date(record.updatedAt).toISOString(),
          title: record.title,
          status: record.status,
          objectiveId: record.objectiveId,
          relatedRefs: [...related],
          excerpt: clipExcerpt(record.summary),
        },
      });
    }
  }

  const alias = deps.store.read(commodoreId)?.alias ?? null;
  const searchDeps = {
    store: deps.store,
    ...(deps.taskforce ? { taskforce: deps.taskforce } : {}),
  };
  // 전체 훑기에서는 모든 항목을 동기 검색하지 않고 stale·dirty 우선, 상한(CONSOLIDATION_MAX_LEDGER_SEARCHES) 안에서만 원장을 조회한다.
  const isStaleRecheck = (candidate: LoadedCandidate) =>
    candidate.inspected.stale || candidate.inspected.reasons.includes("stale_recheck");
  const isDirty = (candidate: LoadedCandidate) => candidate.inspected.reasons.includes("dirty");
  const prioritized = [
    ...candidates.filter((candidate) => isStaleRecheck(candidate)),
    ...candidates.filter((candidate) => !isStaleRecheck(candidate) && isDirty(candidate)),
    ...candidates.filter((candidate) => !isStaleRecheck(candidate) && !isDirty(candidate) && !refsWithEvidence.has(candidate.entry.ref)),
  ];

  const seenQueries = new Set<string>();
  let ledgerSearches = 0;

  for (const candidate of prioritized) {
    if (gathered.length >= CONSOLIDATION_MAX_EVIDENCE_ITEMS || ledgerSearches >= CONSOLIDATION_MAX_LEDGER_SEARCHES) break;
    const query = candidate.entry.sources[0]?.objectiveId ?? candidateSearchKeywords(candidate)[0];
    if (!query || seenQueries.has(query)) continue;
    seenQueries.add(query);
    ledgerSearches += 1;
    let searched: {
      readonly results?: readonly {
        readonly source: { readonly kind: "own" | "taskforce"; readonly id: string; readonly name: string };
        readonly seq: number;
        readonly at: string;
        readonly speaker?: { readonly role?: string };
        readonly text: string;
      }[];
    };
    try {
      searched = searchCommodoreLedger(
        commodoreId,
        alias,
        { target: deps.taskforce ? "all" : "own", query, limit: 2 },
        searchDeps,
      ) as typeof searched;
    } catch {
      continue;
    }
    for (const hit of searched.results ?? []) {
      if (gathered.length >= CONSOLIDATION_MAX_EVIDENCE_ITEMS) break;
      if (hit.speaker?.role === "system") continue;
      const isOwn = hit.source.kind === "own";
      const id = isOwn ? `transcript:own:${hit.seq}` : `transcript:tf:${hit.source.id}:${hit.seq}`;
      const existing = gathered.find((item) => item.model.id === id);
      if (existing) {
        if (!existing.model.relatedRefs.includes(candidate.entry.ref)) {
          const updated: GatheredEvidence = {
            locator: existing.locator,
            model: { ...existing.model, relatedRefs: [...existing.model.relatedRefs, candidate.entry.ref] },
          };
          gathered[gathered.indexOf(existing)] = updated;
        }
        continue;
      }
      seenIds.add(id);
      gathered.push({
        locator: isOwn ? `own:${hit.seq}` : `taskforce:${hit.source.id}:${hit.seq}`,
        model: {
          id,
          kind: isOwn ? "conversation" : "taskforce",
          at: hit.at,
          ...(!isOwn ? { title: hit.source.name } : {}),
          relatedRefs: [candidate.entry.ref],
          excerpt: clipExcerpt(hit.text),
        },
      });
    }
  }

  return gathered;
}

interface PlannedConsolidationBatch {
  readonly input: MemoryConsolidationModelInput;
  readonly candidates: readonly LoadedCandidate[];
  readonly kept: readonly GatheredEvidence[];
}

/**
 * 후보 전체를 한 배치에 담는다 — 후보가 상한에 안 들면 null(갈래·청크 분할은 호출자 몫).
 * 담는 순서: 후보 > 후보별 첫 근거 > 보드 요약(앞쪽 줄부터, 뒤쪽 오래된 줄부터 덜어냄) > 나머지 근거.
 * 보드 요약은 후보를 버리거나 배치를 쪼개게 만들지 않는다.
 */
function packSingleBatch(
  base: Omit<MemoryConsolidationModelInput, "candidates" | "evidence">,
  candidates: readonly LoadedCandidate[],
  gathered: readonly GatheredEvidence[],
  maxInputBytes: number,
): PlannedConsolidationBatch | null {
  const { boardSummary, ...rest } = base;
  const summaryLines = boardSummary ? boardSummary.split("\n") : [];
  const modelCandidates = candidates.map((candidate) => candidate.model);
  const refSet = new Set(modelCandidates.map((candidate) => candidate.ref));
  const relevantEvidence = gathered.filter((item) => item.model.relatedRefs.some((ref) => refSet.has(ref)));
  const pack = (kept: readonly GatheredEvidence[], summaryLineCount: number): MemoryConsolidationModelInput => {
    const summary = summaryLines.slice(0, summaryLineCount).join("\n");
    return {
      ...rest,
      candidates: modelCandidates,
      evidence: kept.map((item) => item.model),
      ...(summary ? { boardSummary: summary } : {}),
    };
  };
  const fits = (kept: readonly GatheredEvidence[], summaryLineCount: number) =>
    Buffer.byteLength(buildConsolidationUserMessage(pack(kept, summaryLineCount)), "utf8") <= maxInputBytes;

  if (!fits([], 0)) return null;

  const kept: GatheredEvidence[] = [];
  for (const candidate of modelCandidates) {
    const first = relevantEvidence.find((item) => item.model.relatedRefs.includes(candidate.ref) && !kept.includes(item));
    if (!first) continue;
    kept.push(first);
    if (!fits(kept, 0)) kept.pop();
  }
  // 보드 요약은 줄 단위로만 덜어낸다 — 들어가는 최대 앞쪽 줄 수를 이분 탐색한다.
  let summaryLineCount = summaryLines.length;
  if (summaryLineCount > 0 && !fits(kept, summaryLineCount)) {
    let low = 0;
    let high = summaryLineCount;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2);
      if (fits(kept, mid)) low = mid;
      else high = mid;
    }
    summaryLineCount = low;
  }
  for (const item of relevantEvidence) {
    if (kept.includes(item)) continue;
    kept.push(item);
    if (!fits(kept, summaryLineCount)) kept.pop();
  }
  return { input: pack(kept, summaryLineCount), candidates, kept };
}

function chunkBranchBatches(
  base: Omit<MemoryConsolidationModelInput, "scope" | "batch" | "index" | "candidates" | "evidence">,
  branch: MemoryBranch,
  branchCandidates: readonly LoadedCandidate[],
  branchIndex: string,
  gathered: readonly GatheredEvidence[],
  maxInputBytes: number,
): PlannedConsolidationBatch[] {
  const batches: PlannedConsolidationBatch[] = [];
  // 청크 크기는 후보만으로 정한다 — 보드 요약은 packSingleBatch가 남는 예산에 맞춰 줄인다.
  const { boardSummary: _summary, ...probeBase } = base;
  let offset = 0;
  while (offset < branchCandidates.length) {
    const chunk: LoadedCandidate[] = [];
    let bestIndex = "";
    while (offset < branchCandidates.length) {
      const nextChunk = [...chunk, branchCandidates[offset]!];
      const chunkIndex = renderMemoryIndex(nextChunk.map((item) => item.entry));
      const candidateIndexes = [branchIndex, chunkIndex, ""];
      let fittedIndex: string | null = null;
      for (const indexText of candidateIndexes) {
        const probe: MemoryConsolidationModelInput = {
          ...probeBase,
          scope: branch,
          index: indexText,
          candidates: nextChunk.map((item) => item.model),
          evidence: [],
        };
        if (Buffer.byteLength(buildConsolidationUserMessage(probe), "utf8") <= maxInputBytes) {
          fittedIndex = indexText;
          break;
        }
      }
      if (fittedIndex === null) break;
      chunk.push(branchCandidates[offset]!);
      bestIndex = fittedIndex;
      offset += 1;
    }
    if (!chunk.length) {
      offset += 1;
      continue;
    }
    const packed = packSingleBatch({ ...base, scope: branch, index: bestIndex }, chunk, gathered, maxInputBytes);
    if (packed) batches.push(packed);
  }
  return batches;
}

/**
 * 전체 기억(목차+본문)을 단일 배치로 담고, 바이트 상한을 넘으면 갈래별(필요 시 갈래 내 청크)로 나눠 모든 기억을 빠짐없이 구성한다.
 */
function buildBoundedModelInput(
  base: Omit<MemoryConsolidationModelInput, "scope" | "batch" | "candidates" | "evidence">,
  candidates: readonly LoadedCandidate[],
  gathered: readonly GatheredEvidence[],
  maxInputBytes = CONSOLIDATION_MAX_INPUT_BYTES,
): readonly PlannedConsolidationBatch[] {
  if (!candidates.length) return [];

  const fullSweep = packSingleBatch({ ...base, scope: "all" }, candidates, gathered, maxInputBytes);
  if (fullSweep) return [fullSweep];

  const splitBudget = Math.max(0, maxInputBytes - BATCH_META_RESERVE_BYTES);
  const rawBatches: PlannedConsolidationBatch[] = [];
  // 작은 사용자 갈래마다 전체 목차와 모델 호출이 반복되지 않도록 하나의 묶음으로 분할한다.
  for (const branch of [...MEMORY_BRANCHES, "all"]) {
    const branchCandidates = candidates.filter(({ entry }) =>
      branch === "all" ? !isDefaultMemoryBranch(entry.branch) : entry.branch === branch);
    if (!branchCandidates.length) continue;

    const withFullIndex = packSingleBatch({ ...base, scope: branch }, branchCandidates, gathered, splitBudget);
    if (withFullIndex) {
      rawBatches.push(withFullIndex);
      continue;
    }

    const branchIndex = renderMemoryIndex(branchCandidates.map((candidate) => candidate.entry));
    const withBranchIndex = packSingleBatch({ ...base, scope: branch, index: branchIndex }, branchCandidates, gathered, splitBudget);
    if (withBranchIndex) {
      rawBatches.push(withBranchIndex);
      continue;
    }

    rawBatches.push(...chunkBranchBatches(
      { runId: base.runId, trigger: base.trigger, now: base.now, maxCandidates: base.maxCandidates, ...(base.boardSummary ? { boardSummary: base.boardSummary } : {}) },
      branch,
      branchCandidates,
      branchIndex,
      gathered,
      splitBudget,
    ));
  }

  if (rawBatches.length <= 1) return rawBatches;
  const total = rawBatches.length;
  return rawBatches.map((item, idx) => ({
    ...item,
    input: { ...item.input, batch: { index: idx + 1, total } },
  }));
}

/**
 * 갈래별·청크별 검증 결과를 단일 실행 계획으로 합친다.
 * - 실행 전체에서 각 ref가 최대 한 번만 등장하도록 보장한다.
 * - 여러 배치에서 인용된 동일 근거 ID는 refs를 합쳐 중복 없이 정리한다.
 */
export function mergeValidatedBatchDecisions(
  batches: readonly ValidatedConsolidationDecisions[],
): ValidatedConsolidationDecisions {
  const usedRefs = new Set<string>();
  const actions: MemoryConsolidationAction[] = [];
  const heldActions: MemoryConsolidationHeldAction[] = [];
  const evidenceById = new Map<string, { kind: MemoryConsolidationCitedEvidence["kind"]; locator: string; refs: Set<string> }>();
  const summaries: string[] = [];

  for (const batch of batches) {
    if (batch.summary.trim()) summaries.push(batch.summary.trim());
    const batchAcceptedRefs = new Set<string>();
    for (const action of batch.actions) {
      const refs = action.op === "merge" ? [action.targetRef, ...action.sourceRefs] : [action.ref];
      if (refs.some((ref) => usedRefs.has(ref))) continue;
      for (const ref of refs) {
        usedRefs.add(ref);
        batchAcceptedRefs.add(ref);
      }
      actions.push(action);
    }
    for (const held of batch.heldActions) {
      heldActions.push({ ...held, index: heldActions.length });
    }
    for (const item of batch.citedEvidence) {
      const accepted = item.refs.filter((ref) => batchAcceptedRefs.has(ref));
      if (!accepted.length) continue;
      let entry = evidenceById.get(item.id);
      if (!entry) {
        entry = { kind: item.kind, locator: item.locator, refs: new Set<string>() };
        evidenceById.set(item.id, entry);
      }
      for (const ref of accepted) entry.refs.add(ref);
    }
  }

  const citedEvidence: MemoryConsolidationCitedEvidence[] = [];
  for (const [id, entry] of evidenceById) {
    citedEvidence.push({ id, kind: entry.kind, locator: entry.locator, refs: [...entry.refs] });
  }

  return {
    summary: summaries.join(" | ").slice(0, MAX_SUMMARY) || "Memory consolidation reviewed",
    actions,
    heldActions,
    citedEvidence,
  };
}

const CONSOLIDATION_OUTPUT_CONTRACT = [
  "Return one raw JSON object. Write summary first. Replace A-E with real refs. Give one matching merge per group, in order.",
  '{"summary":"<rule>: A, B, C\\n<rule>: D, E","actions":[{"op":"merge","targetRef":"A","sourceRefs":["B","C"],"reason":"...","patch":{"title":"<when, do what>","description":"...","why":"...","principle":true}},{"op":"merge","targetRef":"D","sourceRefs":["E"],"reason":"...","patch":{"title":"...","description":"...","why":"..."}}]}',
  "Append any needed deletes and updates after merges.",
  '- {"op":"delete","ref":"<ref>","reason":"..."}',
  '- {"op":"update","ref":"<ref>","reason":"...","patch":{"how":"..."}}',
  "For verification changes only, verify and keep_unverified take ref and reason.",
  "Use each ref at most once in actions. Merges remove sourceRefs. Omit unchanged entries. Give a reason. Optional evidenceIds is an array of IDs.",
  "Patch only changed fields (title, description, why, how, principle). Omit principle unless it changes. Missing input means false. Emit false only to clear an explicit true. No secrets or ## headings.",
  `Field length limits: title <= ${MAX_MEMORY_TITLE} characters, description <= ${MAX_MEMORY_DESCRIPTION} characters, why <= ${MAX_MEMORY_BODY} characters, how <= ${MAX_MEMORY_BODY} characters, reason <= ${MAX_REASON} characters.`,
].join("\n");

export function buildConsolidationUserMessage(input: MemoryConsolidationModelInput): string {
  return `${CONSOLIDATION_OUTPUT_CONTRACT}\n${JSON.stringify(input)}`;
}

export interface CommodoreMemoryConsolidatorDeps {
  readonly store: CommodoreStore;
  readonly isolatedAgent?: ConsoleIsolatedAgentHost;
  readonly board: () => CommodoreBoardAdapter | null;
  readonly taskforce?: MemorySearchTaskforce;
  readonly canRun: (commodoreId: string) => boolean;
  readonly isIdle: (commodoreId: string) => boolean;
  readonly resolveCoordinates: (commodoreId: string) => Promise<Pick<CommodoreSessionCoordinates, "model" | "effort"> | null>;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly maxInputBytes?: number;
  readonly recordFailure?: (kind: string, error: unknown) => void;
}

export interface CommodoreMemoryConsolidator {
  /** 수동 정리 요청 — 유휴면 즉시 시작, 바쁘면 다음 유휴 기회에 예약, 후보 없거나 미지원이면 모델 호출 없이 종료. */
  requestManual(commodoreId: string): MemoryConsolidationRequestResult;
  /** 일반 턴 종료 후 유휴 시점에 호출. 조건 미충족·후보 없음·미지원이면 모델을 부르지 않고 끝낸다. */
  onIdle(commodoreId: string): Promise<MemoryConsolidationRunOutcome> | null;
  /** 사람·보드·TF 우선 제어 또는 종료 시 즉시 실행 중인 정리 세션을 취소한다. */
  cancel(commodoreId: string, options?: { readonly clearManualQueue?: boolean }): void;
  /** 진행 중 정리가 있으면 취소하고 정리가 끝날 때까지 기다린다. */
  stop(commodoreId: string): Promise<void>;
  /** 실행 중 여부 조회. */
  isRunning(commodoreId: string): boolean;
  dispose(): Promise<void>;
}

interface ActiveConsolidationRun {
  readonly runId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly controller: AbortController;
  session: InternalAgentSession | null;
  promise: Promise<MemoryConsolidationRunOutcome>;
}

export function createCommodoreMemoryConsolidator(deps: CommodoreMemoryConsolidatorDeps): CommodoreMemoryConsolidator {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? CONSOLIDATION_TIMEOUT_MS;
  const maxInputBytes = deps.maxInputBytes ?? CONSOLIDATION_MAX_INPUT_BYTES;
  const active = new Map<string, ActiveConsolidationRun>();
  const manualQueued = new Set<string>();
  let disposed = false;

  const storagePort = (): MemoryConsolidationStorePort | null => {
    return deps.store.memoryConsolidation;
  };

  /**
   * 7일 재확인 보류 중인 오래된 항목에 대해 마지막 정리 이후 보드 근거가 갱신됐는지 확인한다.
   * 갱신된 출처가 있으면 `newEvidenceRefs`로 저장소에 전달해 저장소가 자격을 재판정하게 한다.
   */
  const inspectWithNewEvidence = (
    port: MemoryConsolidationStorePort,
    commodoreId: string,
    mode: MemoryConsolidationMode,
    at: number,
  ): MemoryConsolidationInspection => {
    const initial = port.inspectCandidates(commodoreId, { now: at, mode, maxCandidates: CONSOLIDATION_MAX_CANDIDATES });
    const board = deps.board();
    if (!board?.memoryEvidence) return initial;

    const cutoff = Math.max(initial.lastSuccessAt ?? 0, initial.lastFailureAt ?? 0);
    if (cutoff <= 0) return initial;

    const alreadyStaleRecheck = new Set(
      initial.candidates
        .filter((candidate) => candidate.reasons.includes("stale_recheck"))
        .map((candidate) => candidate.ref),
    );
    let entries: readonly MemoryEntry[];
    try { entries = deps.store.memory.list(commodoreId); }
    catch { return initial; }

    const staleWithSources = entries.filter((entry) =>
      !alreadyStaleRecheck.has(entry.ref)
      && entry.sources.length > 0
      && at - entry.verified > MEMORY_STALE_MS,
    );
    if (!staleWithSources.length) return initial;

    const objectiveIds = [...new Set(staleWithSources.flatMap((entry) => entry.sources.map((source) => source.objectiveId)))];
    let records: readonly CommodoreBoardMemoryEvidence[];
    try { records = board.memoryEvidence(commodoreId, objectiveIds); }
    catch { return initial; }

    const updatedById = new Map(records.map((record) => [record.objectiveId, record.updatedAt] as const));
    const newEvidenceRefs = staleWithSources
      .filter((entry) => entry.sources.some((source) => {
        const updatedAt = updatedById.get(source.objectiveId);
        return updatedAt !== undefined && updatedAt > Math.max(entry.verified, cutoff);
      }))
      .map((entry) => entry.ref);

    if (!newEvidenceRefs.length) return initial;
    return port.inspectCandidates(commodoreId, {
      now: at,
      mode,
      maxCandidates: CONSOLIDATION_MAX_CANDIDATES,
      newEvidenceRefs,
    });
  };

  /** 저장소가 점검한 전체 기억 후보를 `memory.inspect`로 적재하고 CAS 버전·중복만 확인한다. */
  const loadCandidates = (commodoreId: string, inspected: readonly MemoryConsolidationInspectedCandidate[]): LoadedCandidate[] => {
    const loaded: LoadedCandidate[] = [];
    const seen = new Set<string>();
    for (const candidate of inspected) {
      if (loaded.length >= CONSOLIDATION_MAX_CANDIDATES) break;
      if (seen.has(candidate.ref)) continue;
      if (!candidate.version) continue;
      let entry: MemoryEntry;
      try {
        const current = deps.store.memory.inspect(commodoreId, candidate.ref);
        if (current.version !== candidate.version) continue;
        entry = current.entry;
      }
      catch { continue; }
      seen.add(candidate.ref);
      loaded.push({
        inspected: candidate,
        entry,
        model: {
          ref: entry.ref,
          branch: entry.branch,
          topic: entry.topic,
          slug: entry.slug,
          ...(entry.principle ? { principle: true } : {}),
          title: entry.title,
          description: entry.description,
          why: entry.why,
          how: entry.how,
          sources: entry.sources.map((source) => ({ objectiveId: source.objectiveId, title: source.title })),
          links: [...entry.links],
          created: new Date(entry.created).toISOString(),
          updated: new Date(entry.updated).toISOString(),
          verified: new Date(entry.verified).toISOString(),
          stale: candidate.stale,
          reasons: [...candidate.reasons],
        },
      });
    }
    return loaded;
  };

  const logFailure = (commodoreId: string, runId: string, error: unknown, detailOverride?: string) => {
    const log = deps.recordFailure;
    if (!log) return;
    try {
      const failure = classifyFailure(error);
      const detail = detailOverride ?? failure.detail;
      const logged = new Error(maskMemorySecrets(maskSensitiveInfo(`commodore ${commodoreId} memory consolidation ${runId} · ${failure.code}${detail ? ` · ${detail}` : ""}`)));
      log("commodore_memory_consolidation_failed", logged);
    } catch { /* 진단 기록 실패가 실행 결과에 영향을 주지 않는다 */ }
  };

  const startRun = (
    commodoreId: string,
    trigger: MemoryConsolidationTrigger,
    port: MemoryConsolidationStorePort,
    isolatedAgent: ConsoleIsolatedAgentHost,
    candidates: readonly LoadedCandidate[],
  ): ActiveConsolidationRun => {
    const runId = `mc_${randomUUID()}`;
    const startedAt = now();
    const controller = new AbortController();

    const runState: ActiveConsolidationRun = {
      runId,
      trigger,
      controller,
      session: null,
      promise: Promise.resolve({ status: "skipped" }),
    };
    active.set(commodoreId, runState);

    const execute = async (): Promise<MemoryConsolidationRunOutcome> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let timedOut = false;
      const lastOutput: { textBuffer: string; resultDetail: string | undefined } = { textBuffer: "", resultDetail: undefined };
      const resetLastOutput = () => {
        lastOutput.textBuffer = "";
        lastOutput.resultDetail = undefined;
      };
      const safeDefer = (reason: string): MemoryConsolidationRunOutcome => {
        try {
          port.recordRunDeferred(commodoreId, { runId, trigger, startedAt, finishedAt: now(), reason });
        } catch { /* 상태 기록 실패로 호출자를 깨뜨리지 않는다 */ }
        return { status: "cancelled", trigger, runId, reason, candidateCount: candidates.length };
      };

      try {
        if (controller.signal.aborted || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
          return safeDefer("preempted");
        }

        const coordinates = await deps.resolveCoordinates(commodoreId);
        if (!coordinates?.model) {
          return safeDefer("unsupported_runtime");
        }
        if (controller.signal.aborted || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
          return safeDefer("preempted");
        }

        const index = deps.store.memory.index(commodoreId) || renderMemoryIndex(candidates.map((candidate) => candidate.entry));
        const gathered = gatherConsolidationEvidence(commodoreId, candidates, {
          store: deps.store,
          board: deps.board,
          ...(deps.taskforce ? { taskforce: deps.taskforce } : {}),
        });
        // 보드 요약은 선택 근거다 — 읽기 실패는 요약 없이 진행한다.
        let boardSummary = "";
        try {
          const items = deps.board()?.boardSummary?.(commodoreId, { limit: CONSOLIDATION_MAX_BOARD_SUMMARY_ITEMS }) ?? [];
          boardSummary = renderBoardSummary(items.slice(0, CONSOLIDATION_MAX_BOARD_SUMMARY_ITEMS));
        } catch {
          boardSummary = "";
        }
        const batches = buildBoundedModelInput(
          {
            runId,
            trigger,
            now: new Date(startedAt).toISOString(),
            maxCandidates: CONSOLIDATION_MAX_CANDIDATES,
            index,
            ...(boardSummary ? { boardSummary } : {}),
          },
          candidates,
          gathered,
          maxInputBytes,
        );
        if (!batches.length) return safeDefer("input_budget");

        const selectedCandidates: LoadedCandidate[] = [];
        const batchDecisions: ValidatedConsolidationDecisions[] = [];

        for (const batch of batches) {
          if (controller.signal.aborted || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
            return safeDefer("preempted");
          }

          const userMessage = buildConsolidationUserMessage(batch.input);
          resetLastOutput();
          let resultIsError = false;
          let resultSeen = false;
          let sessionCancelled = false;

          const onEvent = (event: AgentEvent) => {
            if (event.kind === "text") {
              lastOutput.textBuffer += event.text;
            } else if (event.kind === "result") {
              resultSeen = true;
              resultIsError = event.isError;
              if (event.detail !== undefined) lastOutput.resultDetail = event.detail;
            } else if (event.kind === "cancelled") {
              sessionCancelled = true;
            }
          };

          const session = await isolatedAgent.createSession({
            model: coordinates.model,
            ...(coordinates.effort ? { effort: coordinates.effort } : {}),
            sessionName: `commodore-memory-${commodoreId.slice(0, 12)}`,
            systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
            settlement: "result-required",
            timeoutMs,
            // 도구 없는 단발(oneshot) 세션은 도구 반복이 없고 Antigravity가 turn.limits(maxTurns)를 거절하므로 limits를 넘기지 않는다.
            // 사령관과 정리 전용 세션 모두 SDK 자동 메모리는 항상 끈다.
            autoMemoryEnabled: false,
            tools: { builtins: [], custom: [] },
            onEvent,
          });
          runState.session = session;

          try {
            if (controller.signal.aborted || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
              session.cancel("close");
              return safeDefer("preempted");
            }

            timer = setTimeout(() => {
              timedOut = true;
              session.cancel("close");
            }, timeoutMs);
            timer.unref?.();

            await session.send(userMessage);

            if (timedOut) {
              throw new Error("consolidation_timeout");
            }
            if (controller.signal.aborted || sessionCancelled || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
              return safeDefer("preempted");
            }
            if (resultIsError) {
              throw new Error(lastOutput.resultDetail || "consolidation_turn_failed");
            }
            const rawOutput = lastOutput.textBuffer.trim() || lastOutput.resultDetail?.trim() || "";
            if (!resultSeen || !rawOutput) {
              throw new Error("no_result");
            }

            const validated = parseAndValidateConsolidationOutput(
              rawOutput,
              batch.candidates.map((candidate) => ({ ref: candidate.entry.ref, stale: candidate.inspected.stale })),
              batch.kept,
            );
            batchDecisions.push(validated);
            selectedCandidates.push(...batch.candidates);
          } finally {
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
            if (runState.session === session) runState.session = null;
            try { await session.dispose(); }
            catch { /* 세션 정리 오류는 무시한다 */ }
          }
        }

        const merged = mergeValidatedBatchDecisions(batchDecisions);

        // 적용 직전에 유휴·취소 상태를 마지막으로 재확인한다 — 사람·보드·TF가 끼어들었으면 쓰지 않는다.
        if (controller.signal.aborted || disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) {
          return safeDefer("preempted");
        }

        const evaluatedAt = now();
        const plan: MemoryConsolidationApplyPlanInput = {
          runId,
          commodoreId,
          trigger,
          startedAt,
          evaluatedAt,
          candidates: selectedCandidates.map((candidate) => ({ ref: candidate.entry.ref, version: candidate.inspected.version })),
          actions: merged.actions,
          ...(merged.heldActions.length ? { heldActions: merged.heldActions } : {}),
          citedEvidence: merged.citedEvidence,
        };
        const applied = port.applyPlan(plan);
        return {
          status: applied.outcome === "error" ? "failed" : "applied",
          trigger,
          runId,
          candidateCount: selectedCandidates.length,
          actionCount: merged.actions.length,
        };
      } catch (error) {
        if (controller.signal.aborted && !timedOut) {
          return safeDefer("preempted");
        }
        const failure = classifyFailure(error);
        const errorDetail = error instanceof ConsolidationOutputError ? error.detail : failure.detail;
        const schemaIssues = error instanceof ConsolidationOutputError ? error.schemaIssues : undefined;
        logFailure(commodoreId, runId, error, errorDetail);
        try {
          port.recordRunFailure(commodoreId, {
            runId,
            trigger,
            startedAt,
            finishedAt: now(),
            error: failure.code,
            ...(errorDetail ? { errorDetail } : {}),
            ...(lastOutput.resultDetail?.trim() ? { resultDetail: lastOutput.resultDetail } : {}),
            ...(lastOutput.textBuffer.trim() ? { rawOutput: lastOutput.textBuffer } : {}),
            ...(schemaIssues?.length ? { schemaIssues } : {}),
          });
        } catch { /* 실패 기록 오류로 호스트를 깨뜨리지 않는다 */ }
        return {
          status: "failed",
          trigger,
          runId,
          error: failure.code,
          candidateCount: candidates.length,
        };
      } finally {
        if (timer) clearTimeout(timer);
        const session = runState.session;
        runState.session = null;
        if (session) {
          try { await session.dispose(); }
          catch { /* 세션 정리 오류는 무시한다 */ }
        }
        if (active.get(commodoreId) === runState) active.delete(commodoreId);
      }
    };

    runState.promise = execute();
    return runState;
  };

  return {
    requestManual(commodoreId) {
      if (disposed || !deps.canRun(commodoreId)) {
        return { status: "unavailable", reason: "commodore_unavailable" };
      }
      const port = storagePort();
      const isolatedAgent = deps.isolatedAgent;
      if (!port || !isolatedAgent) {
        return { status: "unavailable", reason: "memory_consolidation_unavailable" };
      }
      const running = active.get(commodoreId);
      if (running) {
        return { status: "already_running", runId: running.runId };
      }
      if (!deps.isIdle(commodoreId)) {
        if (manualQueued.has(commodoreId)) {
          return { status: "queued" };
        }
        // 사령관 대화 턴 안(memory consolidate 도구 등)에서 요청되면 다음 유휴 기회에 실행한다.
        const at = now();
        let inspection: MemoryConsolidationInspection;
        try { inspection = inspectWithNewEvidence(port, commodoreId, "manual", at); }
        catch { return { status: "unavailable", reason: "memory_consolidation_unavailable" }; }
        const loaded = loadCandidates(commodoreId, inspection.candidates);
        if (!loaded.length) {
          return { status: "no_candidates", reason: "no_candidates" };
        }
        manualQueued.add(commodoreId);
        return { status: "queued" };
      }
      const at = now();
      let inspection: MemoryConsolidationInspection;
      try { inspection = inspectWithNewEvidence(port, commodoreId, "manual", at); }
      catch { return { status: "unavailable", reason: "memory_consolidation_unavailable" }; }
      const loaded = loadCandidates(commodoreId, inspection.candidates);
      if (!loaded.length) {
        return { status: "no_candidates", reason: "no_candidates" };
      }
      const started = startRun(commodoreId, "manual", port, isolatedAgent, loaded);
      return { status: "started", runId: started.runId };
    },

    onIdle(commodoreId) {
      if (disposed || !deps.canRun(commodoreId) || !deps.isIdle(commodoreId)) return null;
      if (active.has(commodoreId)) return null;

      const isManual = manualQueued.delete(commodoreId);
      const port = storagePort();
      const isolatedAgent = deps.isolatedAgent;
      if (!port || !isolatedAgent) return null;

      const mode: MemoryConsolidationMode = isManual ? "manual" : "auto";
      const at = now();
      let inspection: MemoryConsolidationInspection;
      try { inspection = inspectWithNewEvidence(port, commodoreId, mode, at); }
      catch { return null; }

      const gate = evaluateConsolidationGate(inspection, mode, at);
      if (!gate.eligible) {
        if (isManual && gate.reason === "no_candidates") {
          try {
            port.recordRunDeferred(commodoreId, {
              runId: `mc_${randomUUID()}`,
              trigger: "manual",
              startedAt: at,
              finishedAt: at,
              reason: "no_candidates",
            });
          } catch { /* 무시 */ }
        }
        return null;
      }

      const loaded = loadCandidates(commodoreId, inspection.candidates);
      if (!loaded.length) {
        if (isManual) {
          try {
            port.recordRunDeferred(commodoreId, {
              runId: `mc_${randomUUID()}`,
              trigger: "manual",
              startedAt: at,
              finishedAt: at,
              reason: "no_candidates",
            });
          } catch { /* 무시 */ }
        }
        return null;
      }

      return startRun(commodoreId, gate.trigger, port, isolatedAgent, loaded).promise;
    },

    cancel(commodoreId, options) {
      if (options?.clearManualQueue) manualQueued.delete(commodoreId);
      const running = active.get(commodoreId);
      if (!running) return;
      running.controller.abort();
      running.session?.cancel("close");
    },

    async stop(commodoreId) {
      manualQueued.delete(commodoreId);
      const running = active.get(commodoreId);
      if (!running) return;
      running.controller.abort();
      running.session?.cancel("close");
      await running.promise;
    },

    isRunning(commodoreId) {
      return active.has(commodoreId);
    },

    async dispose() {
      disposed = true;
      manualQueued.clear();
      const running = [...active.values()];
      for (const item of running) {
        item.controller.abort();
        item.session?.cancel("close");
      }
      await Promise.allSettled(running.map((item) => item.promise));
    },
  };
}
