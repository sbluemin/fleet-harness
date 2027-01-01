import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { MEMORY_STALE_MS, type MemoryBranch, type MemoryEntry, type MemorySource } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { z } from "zod";

import { CommodoreStoreError } from "./errors.js";
import {
  containedInMemoryRoot,
  hasMemoryBodyHeading,
  isSafeMemoryLocator,
  looksSecret,
  maskMemorySecrets,
  MAX_MEMORY_BODY,
  MAX_MEMORY_JOINED_HOW,
  MAX_MEMORY_DESCRIPTION,
  MAX_MEMORY_ENTRIES,
  MAX_MEMORY_LINKS,
  MAX_MEMORY_SOURCES,
  MAX_MEMORY_TITLE,
  memoryContentVersion,
  parseMemoryRef,
  prepareMemoryDirectory,
  pruneEmptyMemoryDirs,
  memoryDirectory,
  rebuildMemoryIndex,
  resolveMemoryTopicDir,
  serializeMemoryEntry,
  writeFileAtomic,
  type CommodoreMemory,
  type MemoryChange,
  type MemoryStoredRecord,
} from "./memory.js";
import { maskSensitiveInfo } from "./session.js";

/**
 * 사령관 fleet-memory 정리 저장소 — 후보 선별·변경 추적·재시도 상태·CAS·중복 방지·로컬 실행/변경 기록의 단일 소유자.
 *
 * 디렉터리 구조(`<commodoreDir>/memory-maintenance/`):
 * - `state.json`: 기준 시각(`baselineAt`), 일반 변경 ref 집합(`pendingChanges`), 실행·재시도 시각, 미확인 재확인 쿨다운(`recheckStates`),
 *   중간 장애 복구용 `inflightOps`.
 * - `runs.jsonl`: 실행 요약(시각·트리거·수량·결과·오류). 원문 본문을 복제하지 않는다.
 * - `changes.jsonl`: 변경별 ref·사유·호스트 발급 근거 좌표·전후 버전.
 */

export const MEMORY_CONSOLIDATION_MAX_CANDIDATES = MAX_MEMORY_ENTRIES;
export const MEMORY_CONSOLIDATION_MIN_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
export const MEMORY_CONSOLIDATION_BURST_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;
export const MEMORY_CONSOLIDATION_DIRTY_THRESHOLD = 10;
export const MEMORY_CONSOLIDATION_STALE_THRESHOLD = 10;
export const MEMORY_CONSOLIDATION_BURST_DIRTY_THRESHOLD = 20;
export const MEMORY_CONSOLIDATION_BURST_ADDED_THRESHOLD = 15;
export const MEMORY_CONSOLIDATION_PRESSURE_ENTRIES = 160;
export const MEMORY_CONSOLIDATION_PRESSURE_THRESHOLD = 5;
export const MEMORY_CONSOLIDATION_RETRY_DELAY_MS = 6 * 60 * 60 * 1000;
export const MEMORY_RECHECK_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
export const MEMORY_CONSOLIDATION_MAX_FAILURE_RAW_OUTPUT = 4_000;
export const MEMORY_CONSOLIDATION_MAX_FAILURE_DETAIL = 1_000;
export const MEMORY_CONSOLIDATION_MAX_FAILURE_SCHEMA_ISSUES = 20;
const MAX_FAILURE_SCHEMA_ISSUE_LENGTH = 240;

export const MEMORY_CONSOLIDATION_TRIGGERS = ["idle", "manual", "retry"] as const;
export type MemoryConsolidationTrigger = (typeof MEMORY_CONSOLIDATION_TRIGGERS)[number];

export type MemoryConsolidationInspectMode = "auto" | "manual";
export type MemoryCandidateReason = "stale_recheck" | "dirty" | "topic_peer" | "manual_review" | "full_sweep";
export type MemoryEvidenceKind = "file" | "objective" | "conversation" | "taskforce" | "memory" | "other";

export interface MemoryEvidenceItem {
  /** 호스트가 발급한 근거 ID. */
  readonly id: string;
  readonly kind: MemoryEvidenceKind;
  /** 원시 절대 경로·원문 본문이 아닌 상대/구조화 좌표. */
  readonly locator: string;
  /** 이 근거가 실제로 관련되어 있다고 호스트가 바인딩한 대상 ref 목록. */
  readonly refs: readonly string[];
}

export interface MemoryEvidenceAuditRef {
  readonly id: string;
  readonly kind: MemoryEvidenceKind;
  readonly locator: string;
}

/** 정리 모델이 제안할 수 있는 본문 패치 — 출처(sources)·연결(links) 임의 교체 금지. */
export interface MemoryConsolidationPatch {
  readonly title?: string;
  readonly description?: string;
  readonly why?: string;
  readonly how?: string;
  readonly principle?: boolean;
}

interface MemoryRefAction<Op extends "delete" | "verify" | "keep_unverified"> {
  readonly op: Op;
  readonly opKey?: string;
  readonly ref: string;
  readonly reason: string;
  readonly evidenceIds?: readonly string[];
}

export type MemoryConsolidationAction =
  | {
      readonly op: "merge";
      readonly opKey?: string;
      readonly targetRef: string;
      readonly sourceRefs: readonly string[];
      readonly patch: MemoryConsolidationPatch;
      readonly reason: string;
      readonly evidenceIds?: readonly string[];
      readonly confirmVerified?: boolean;
    }
  | {
      readonly op: "update";
      readonly opKey?: string;
      readonly ref: string;
      readonly patch: MemoryConsolidationPatch;
      readonly reason: string;
      readonly evidenceIds?: readonly string[];
      readonly confirmVerified?: boolean;
    }
  | MemoryRefAction<"delete">
  | MemoryRefAction<"verify">
  | MemoryRefAction<"keep_unverified">
  | {
      readonly op: "keep";
      readonly opKey?: string;
      readonly ref: string;
      readonly reason: string;
    };

export interface MemoryConsolidationCandidateRef {
  readonly ref: string;
  readonly version: string;
}

export interface MemoryConsolidationHeldAction {
  readonly index: number;
  readonly op?: string;
  readonly ref?: string;
  readonly sourceRefs?: readonly string[];
  readonly reason: string;
}

export interface MemoryConsolidationPlan {
  readonly runId: string;
  readonly commodoreId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly startedAt: number;
  readonly evaluatedAt: number;
  readonly candidates: readonly MemoryConsolidationCandidateRef[];
  readonly actions: readonly MemoryConsolidationAction[];
  readonly heldActions?: readonly MemoryConsolidationHeldAction[];
  readonly citedEvidence: readonly MemoryEvidenceItem[];
}

export interface MemoryRecheckState {
  readonly status: "unconfirmed";
  readonly checkedAt: number;
  readonly nextRecheckAt: number;
  readonly entryVersion: string;
  readonly reason: string;
}

export interface MemoryConsolidationCandidate {
  readonly ref: string;
  readonly branch: MemoryBranch;
  readonly topic: string;
  readonly slug: string;
  readonly version: string;
  readonly reasons: readonly MemoryCandidateReason[];
  readonly waitingSince: number;
  readonly updated: number;
  readonly verified: number;
  readonly stale: boolean;
  readonly recheckState?: MemoryRecheckState;
}

export interface MemoryConsolidationInspectOptions {
  readonly mode?: MemoryConsolidationInspectMode;
  readonly now?: number;
  readonly maxCandidates?: number;
  readonly newEvidenceRefs?: readonly string[];
}

export interface MemoryConsolidationInspection {
  readonly commodoreId: string;
  readonly mode: MemoryConsolidationInspectMode;
  readonly inspectedAt: number;
  readonly baselineAt: number;
  readonly pendingChangedRefs: readonly string[];
  readonly pendingChangedCount: number;
  readonly pendingAddedCount: number;
  readonly staleRecheckCount: number;
  readonly candidates: readonly MemoryConsolidationCandidate[];
  readonly totalEligibleCount: number;
  readonly lastSuccessAt: number | null;
  readonly lastAttemptAt: number | null;
  readonly lastFailureAt: number | null;
  readonly consecutiveFailures: number;
  readonly nextRetryAt: number | null;
  readonly lastNormalChangeAt: number | null;
}

export interface MemoryConsolidationRunCounts {
  readonly inspected: number;
  readonly updated: number;
  readonly merged: number;
  readonly deleted: number;
  readonly verified: number;
  readonly unconfirmed: number;
  readonly kept: number;
  readonly held: number;
  readonly deduplicated: number;
  readonly errors: number;
}

export type MemoryConsolidationRunOutcome = "ok" | "partial" | "error" | "deferred" | "noop";

export interface MemoryConsolidationRunRecord {
  readonly runId: string;
  readonly trigger: MemoryConsolidationTrigger;
  readonly startedAt: number;
  readonly finishedAt: number;
  readonly outcome: MemoryConsolidationRunOutcome;
  readonly counts: MemoryConsolidationRunCounts;
  readonly error?: string;
  readonly errorDetail?: string;
  readonly resultDetail?: string;
  readonly rawOutput?: string;
  readonly schemaIssues?: readonly string[];
  readonly heldReasons?: readonly string[];
}

export type MemoryConsolidationChangeKind = "update" | "merge" | "delete" | "verify" | "keep_unverified";

export interface MemoryConsolidationChangeRecord {
  readonly changeId: string;
  readonly runId: string;
  readonly opKey: string;
  readonly kind: MemoryConsolidationChangeKind;
  readonly ref: string;
  readonly sourceRefs?: readonly string[];
  readonly reason: string;
  readonly evidence: readonly MemoryEvidenceAuditRef[];
  readonly preVersions: Readonly<Record<string, string>>;
  readonly postVersion?: string;
  readonly at: number;
}

export interface MemoryConsolidationActionResult {
  readonly opKey: string;
  readonly op: MemoryConsolidationAction["op"];
  readonly ref: string;
  readonly sourceRefs?: readonly string[];
  readonly status: "applied" | "deduplicated" | "noop" | "held" | "rejected";
  readonly recovered?: boolean;
  readonly error?: string;
  readonly preVersion?: string;
  readonly postVersion?: string;
}

export interface MemoryConsolidationApplyResult {
  readonly runId: string;
  readonly commodoreId: string;
  readonly outcome: "ok" | "partial" | "error";
  readonly deduplicatedRun: boolean;
  readonly counts: MemoryConsolidationRunCounts;
  readonly actions: readonly MemoryConsolidationActionResult[];
  readonly runRecord: MemoryConsolidationRunRecord;
}

export interface CommodoreMemoryConsolidation {
  /** 일반 저장·내용 수정·삭제만 distinct ref로 누적한다(verify·copy·정리 자체 쓰기 제외). */
  recordNormalChange(commodoreId: string, change: "save" | "update" | "delete", ref: string): void;
  /** 모델 호출 전 호스트가 후보·더티 수·재시도 상태를 단일 조회한다. */
  inspectCandidates(commodoreId: string, options?: MemoryConsolidationInspectOptions): MemoryConsolidationInspection;
  /** 정리 계획을 보호·근거·CAS·중복·장애복구 검증을 거쳐 적용한다. */
  applyPlan(plan: MemoryConsolidationPlan): MemoryConsolidationApplyResult;
  /** 정리 실행 실패 기록 — lastSuccessAt을 올리지 않고 1회 실패 시 +1시간 재시도 시각을 설정한다. */
  recordRunFailure(commodoreId: string, input: {
    readonly runId: string;
    readonly trigger: MemoryConsolidationTrigger;
    readonly startedAt: number;
    readonly finishedAt?: number;
    readonly error: string;
    readonly errorDetail?: string;
    readonly resultDetail?: string;
    readonly rawOutput?: string;
    readonly schemaIssues?: readonly string[];
    readonly counts?: Partial<MemoryConsolidationRunCounts>;
  }): MemoryConsolidationRunRecord;
  /** 사람 메시지 등 우선 입력으로 양보/중단된 실행 기록 — lastSuccessAt·연속 실패 횟수를 바꾸지 않는다. */
  recordRunDeferred(commodoreId: string, input: { readonly runId: string; readonly trigger: MemoryConsolidationTrigger; readonly startedAt: number; readonly finishedAt?: number; readonly reason: string; readonly counts?: Partial<MemoryConsolidationRunCounts> }): MemoryConsolidationRunRecord;
  listRuns(commodoreId: string, limit?: number): readonly MemoryConsolidationRunRecord[];
  listChanges(commodoreId: string, options?: { readonly ref?: string; readonly runId?: string; readonly limit?: number }): readonly MemoryConsolidationChangeRecord[];
}

export interface CommodoreMemoryConsolidationOptions {
  readonly dirFor: (commodoreId: string) => string;
  readonly memory: CommodoreMemory;
  readonly now: () => number;
  readonly writeFile?: (file: string, data: string) => void;
  readonly emitMemoryChange?: (commodoreId: string, change: MemoryChange, ref: string) => void;
}

interface PendingNormalChange {
  readonly firstChangedAt: number;
  readonly lastChangedAt: number;
  readonly firstChange?: "save" | "update" | "delete";
  readonly lastChange: "save" | "update" | "delete";
}

interface InflightConsolidationOp {
  readonly runId: string;
  readonly opKey: string;
  readonly op: "update" | "merge" | "delete" | "verify";
  readonly ref: string;
  readonly sourceRefs?: readonly string[];
  readonly preVersions: Readonly<Record<string, string>>;
  readonly targetExpectedPostRaw?: string;
  readonly targetExpectedPostVersion?: string;
  readonly reason: string;
  readonly evidence: readonly MemoryEvidenceAuditRef[];
  readonly startedAt: number;
}

interface MaintenanceState {
  readonly baselineAt: number;
  readonly pendingChanges: Record<string, PendingNormalChange>;
  readonly lastSuccessAt: number | null;
  readonly lastAttemptAt: number | null;
  readonly lastFailureAt: number | null;
  readonly consecutiveFailures: number;
  readonly nextRetryAt: number | null;
  readonly lastNormalChangeAt: number | null;
  readonly recheckStates: Record<string, MemoryRecheckState>;
  readonly inflightOps: Record<string, InflightConsolidationOp>;
}

const MAINT_DIR = "memory-maintenance";
const STATE_FILE = "state.json";
const RUNS_FILE = "runs.jsonl";
const CHANGES_FILE = "changes.jsonl";
const MAX_REASON_LENGTH = 300;
const MAX_ID_LENGTH = 128;

const patchSchema = z.object({
  title: z.string().trim().min(1).max(MAX_MEMORY_TITLE).optional(),
  description: z.string().trim().min(1).max(MAX_MEMORY_DESCRIPTION).optional(),
  why: z.string().trim().min(1).max(MAX_MEMORY_BODY).optional(),
  how: z.string().trim().min(1).max(MAX_MEMORY_BODY).optional(),
  principle: z.boolean().optional(),
}).strict();

const evidenceItemSchema = z.object({
  id: z.string().trim().min(1).max(MAX_ID_LENGTH),
  kind: z.enum(["file", "objective", "conversation", "taskforce", "memory", "other"]),
  locator: z.string().min(1).max(300),
  refs: z.array(z.string().min(5).max(160)).min(1).max(MAX_MEMORY_ENTRIES),
}).strict();

function emptyCounts(inspected = 0): MemoryConsolidationRunCounts {
  return {
    inspected,
    updated: 0,
    merged: 0,
    deleted: 0,
    verified: 0,
    unconfirmed: 0,
    kept: 0,
    held: 0,
    deduplicated: 0,
    errors: 0,
  };
}

function sanitizeFailureDiagnostic(text: string | undefined, maxLength: number): string | undefined {
  if (text === undefined || !text.trim()) return undefined;
  const masked = maskMemorySecrets(maskSensitiveInfo(text));
  const clipped = masked.length > maxLength ? `${masked.slice(0, maxLength - 1)}…` : masked;
  return looksSecret(clipped) ? "[redacted_secret]" : clipped;
}

function sanitizeSchemaIssues(issues: readonly string[] | undefined): readonly string[] | undefined {
  if (!issues?.length) return undefined;
  const sanitized = issues
    .slice(0, MEMORY_CONSOLIDATION_MAX_FAILURE_SCHEMA_ISSUES)
    .map((issue) => sanitizeFailureDiagnostic(issue, MAX_FAILURE_SCHEMA_ISSUE_LENGTH))
    .filter((issue): issue is string => issue !== undefined);
  return sanitized.length > 0 ? sanitized : undefined;
}

function refOf(branch: MemoryBranch, topic: string, slug: string): string {
  return `${branch}/${topic}/${slug}`;
}

function normalizeRef(ref: string): string {
  const parsed = parseMemoryRef(ref);
  return refOf(parsed.branch, parsed.topic, parsed.slug);
}

function isRealFile(target: string): boolean {
  try { return fs.lstatSync(target).isFile(); } catch { return false; }
}

function readContainedJson<T>(root: string, file: string): T | null {
  if (!isRealFile(file) || !containedInMemoryRoot(root, file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")) as T; } catch { return null; }
}

function readContainedJsonl<T>(root: string, file: string): T[] {
  if (!isRealFile(file) || !containedInMemoryRoot(root, file)) return [];
  const raw = fs.readFileSync(file, "utf8");
  const items: T[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try { items.push(JSON.parse(line) as T); } catch { /* 손상된 줄은 건너뛴다 */ }
  }
  return items;
}

function appendContainedJsonl(root: string, file: string, record: unknown): void {
  prepareMemoryDirectory(root, []);
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || !containedInMemoryRoot(root, file)) {
      throw new CommodoreStoreError("invalid_ref");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

export function createCommodoreMemoryConsolidation(options: CommodoreMemoryConsolidationOptions): CommodoreMemoryConsolidation {
  const writeFile = options.writeFile ?? writeFileAtomic;

  const memoryRootFor = (commodoreId: string) => memoryDirectory(options.dirFor(commodoreId), "memory");
  const maintRootFor = (commodoreId: string) => memoryDirectory(options.dirFor(commodoreId), MAINT_DIR);
  const stateFileFor = (commodoreId: string) => path.join(maintRootFor(commodoreId), STATE_FILE);
  const runsFileFor = (commodoreId: string) => path.join(maintRootFor(commodoreId), RUNS_FILE);
  const changesFileFor = (commodoreId: string) => path.join(maintRootFor(commodoreId), CHANGES_FILE);

  const memoryFileOf = (commodoreId: string, ref: string) => {
    const { branch, topic, slug } = parseMemoryRef(ref);
    const root = memoryRootFor(commodoreId);
    const topicDir = resolveMemoryTopicDir(root, branch, topic);
    return { root, branch, topic, slug, topicDir, file: path.join(topicDir, `${slug}.md`) };
  };

  const readState = (commodoreId: string, createIfMissing: boolean): MaintenanceState => {
    const root = maintRootFor(commodoreId);
    const file = stateFileFor(commodoreId);
    const parsed = readContainedJson<Partial<MaintenanceState>>(root, file);
    if (parsed && typeof parsed.baselineAt === "number" && Number.isFinite(parsed.baselineAt)) {
      return {
        baselineAt: parsed.baselineAt,
        pendingChanges: parsed.pendingChanges && typeof parsed.pendingChanges === "object" ? { ...parsed.pendingChanges } : {},
        lastSuccessAt: typeof parsed.lastSuccessAt === "number" ? parsed.lastSuccessAt : null,
        lastAttemptAt: typeof parsed.lastAttemptAt === "number" ? parsed.lastAttemptAt : null,
        lastFailureAt: typeof parsed.lastFailureAt === "number" ? parsed.lastFailureAt : null,
        consecutiveFailures: typeof parsed.consecutiveFailures === "number" ? parsed.consecutiveFailures : 0,
        nextRetryAt: typeof parsed.nextRetryAt === "number" ? parsed.nextRetryAt : null,
        lastNormalChangeAt: typeof parsed.lastNormalChangeAt === "number" ? parsed.lastNormalChangeAt : null,
        recheckStates: parsed.recheckStates && typeof parsed.recheckStates === "object" ? { ...parsed.recheckStates } : {},
        inflightOps: parsed.inflightOps && typeof parsed.inflightOps === "object" ? { ...parsed.inflightOps } : {},
      };
    }
    const initial: MaintenanceState = {
      baselineAt: options.now(),
      pendingChanges: {},
      lastSuccessAt: null,
      lastAttemptAt: null,
      lastFailureAt: null,
      consecutiveFailures: 0,
      nextRetryAt: null,
      lastNormalChangeAt: null,
      recheckStates: {},
      inflightOps: {},
    };
    if (createIfMissing) saveState(commodoreId, initial);
    return initial;
  };

  const saveState = (commodoreId: string, state: MaintenanceState): void => {
    const root = maintRootFor(commodoreId);
    prepareMemoryDirectory(root, []);
    const file = stateFileFor(commodoreId);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || !containedInMemoryRoot(root, file)) {
        throw new CommodoreStoreError("invalid_ref");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    writeFile(file, JSON.stringify(state));
  };

  const readDiskRaw = (commodoreId: string, ref: string): string | null => {
    const { root, file } = memoryFileOf(commodoreId, ref);
    if (!isRealFile(file) || !containedInMemoryRoot(root, file)) return null;
    try { return fs.readFileSync(file, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };

  const writeDiskRaw = (commodoreId: string, ref: string, raw: string): void => {
    const { root, branch, topicDir, file } = memoryFileOf(commodoreId, ref);
    prepareMemoryDirectory(root, [path.join(root, branch), topicDir]);
    writeFile(file, raw);
  };

  const unlinkMemoryFileIfPresent = (commodoreId: string, ref: string): boolean => {
    const { root, file } = memoryFileOf(commodoreId, ref);
    if (!isRealFile(file)) return false;
    if (!containedInMemoryRoot(root, file)) throw new CommodoreStoreError("unknown_memory");
    try { fs.unlinkSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
    pruneEmptyMemoryDirs(file);
    return true;
  };

  const listAllRuns = (commodoreId: string): MemoryConsolidationRunRecord[] =>
    readContainedJsonl<MemoryConsolidationRunRecord>(maintRootFor(commodoreId), runsFileFor(commodoreId));

  const listAllChanges = (commodoreId: string): MemoryConsolidationChangeRecord[] =>
    readContainedJsonl<MemoryConsolidationChangeRecord>(maintRootFor(commodoreId), changesFileFor(commodoreId));

  const validateReason = (reason: string): string => {
    const trimmed = reason.trim();
    if (!trimmed || trimmed.length > MAX_REASON_LENGTH || looksSecret(trimmed)) {
      throw new CommodoreStoreError("invalid_request");
    }
    return trimmed;
  };

  const validateEvidenceCatalog = (citedEvidence: readonly MemoryEvidenceItem[]): ReadonlyMap<string, MemoryEvidenceItem> => {
    const map = new Map<string, MemoryEvidenceItem>();
    for (const item of citedEvidence) {
      const parsed = evidenceItemSchema.safeParse(item);
      if (!parsed.success || !isSafeMemoryLocator(parsed.data.locator)) {
        throw new CommodoreStoreError("invalid_evidence");
      }
      const normalizedRefs = [...new Set(parsed.data.refs.map(normalizeRef))];
      if (map.has(parsed.data.id)) throw new CommodoreStoreError("invalid_evidence");
      map.set(parsed.data.id, { ...parsed.data, refs: normalizedRefs });
    }
    return map;
  };

  const resolveRelevantEvidence = (
    evidenceIds: readonly string[] | undefined,
    catalog: ReadonlyMap<string, MemoryEvidenceItem>,
    involvedRefs: readonly string[],
    required: boolean,
  ): readonly MemoryEvidenceAuditRef[] => {
    const ids = [...new Set((evidenceIds ?? []).map((id) => id.trim()).filter(Boolean))];
    if (required && ids.length === 0) throw new CommodoreStoreError("evidence_required");
    const involvedSet = new Set(involvedRefs);
    const out: MemoryEvidenceAuditRef[] = [];
    for (const id of ids) {
      const item = catalog.get(id);
      if (!item) throw new CommodoreStoreError("unknown_evidence");
      if (!item.refs.some((ref) => involvedSet.has(ref))) {
        throw new CommodoreStoreError("irrelevant_evidence");
      }
      out.push({ id: item.id, kind: item.kind, locator: item.locator });
    }
    return out;
  };

  const validatePatch = (rawPatch: MemoryConsolidationPatch): MemoryConsolidationPatch => {
    const parsed = patchSchema.safeParse(rawPatch);
    if (!parsed.success) throw new CommodoreStoreError("invalid_request");
    const fields = [parsed.data.title, parsed.data.description, parsed.data.why, parsed.data.how];
    if (fields.some((field) => field !== undefined && looksSecret(field))) {
      throw new CommodoreStoreError("memory_secret");
    }
    if ([parsed.data.why, parsed.data.how].some((field) => field !== undefined && hasMemoryBodyHeading(field))) {
      throw new CommodoreStoreError("memory_heading");
    }
    return parsed.data;
  };

  const mergeSourcesStrict = (records: readonly MemoryStoredRecord[]): MemorySource[] => {
    const merged: MemorySource[] = [];
    const seen = new Set<string>();
    for (const record of records) {
      for (const source of record.entry.sources) {
        if (seen.has(source.objectiveId)) continue;
        seen.add(source.objectiveId);
        merged.push({ objectiveId: source.objectiveId, title: source.title });
      }
    }
    if (merged.length > MAX_MEMORY_SOURCES) throw new CommodoreStoreError("memory_sources_limit_exceeded");
    return merged;
  };

  const mergeLinksStrict = (targetRef: string, sourceRefs: ReadonlySet<string>, records: readonly MemoryStoredRecord[]): string[] => {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const record of records) {
      for (const link of record.entry.links) {
        const normalized = normalizeRef(link);
        if (normalized === targetRef || sourceRefs.has(normalized) || seen.has(normalized)) continue;
        seen.add(normalized);
        merged.push(normalized);
      }
    }
    if (merged.length > MAX_MEMORY_LINKS) throw new CommodoreStoreError("memory_links_limit_exceeded");
    return merged;
  };

  const recordNormalChange = (commodoreId: string, change: "save" | "update" | "delete", ref: string): void => {
    const normalized = normalizeRef(ref);
    const at = options.now();
    const state = readState(commodoreId, true);
    const existing = state.pendingChanges[normalized];
    const nextPending: PendingNormalChange = existing
      ? {
          firstChangedAt: existing.firstChangedAt,
          lastChangedAt: at,
          firstChange: existing.firstChange ?? existing.lastChange,
          lastChange: change,
        }
      : { firstChangedAt: at, lastChangedAt: at, firstChange: change, lastChange: change };
    const nextRecheck = { ...state.recheckStates };
    delete nextRecheck[normalized];
    saveState(commodoreId, {
      ...state,
      pendingChanges: { ...state.pendingChanges, [normalized]: nextPending },
      lastNormalChangeAt: at,
      recheckStates: nextRecheck,
    });
  };

  const inspectCandidates = (commodoreId: string, inspectOptions: MemoryConsolidationInspectOptions = {}): MemoryConsolidationInspection => {
    const mode: MemoryConsolidationInspectMode = inspectOptions.mode ?? "auto";
    const now = inspectOptions.now ?? options.now();
    const maxCandidates = Math.max(1, Math.min(MEMORY_CONSOLIDATION_MAX_CANDIDATES, inspectOptions.maxCandidates ?? MEMORY_CONSOLIDATION_MAX_CANDIDATES));
    const newEvidenceSet = new Set((inspectOptions.newEvidenceRefs ?? []).map((ref) => {
      try { return normalizeRef(ref); } catch { return ref; }
    }));

    const state = reconcileInflightOps(commodoreId, readState(commodoreId, true)).state;
    const records = options.memory.inspectAll(commodoreId);
    const pendingChangedRefs = Object.keys(state.pendingChanges).sort();
    const pendingAddedCount = Object.values(state.pendingChanges).filter(
      (meta) => (meta.firstChange ?? meta.lastChange) === "save" && meta.lastChange !== "delete",
    ).length;

    let staleRecheckCount = 0;

    // dirty/stale이 속한 (branch, topic)을 수집해 우선순위 표식에 반영한다.
    const touchedTopics = new Set<string>();
    for (const dirtyRef of pendingChangedRefs) {
      try {
        const parsed = parseMemoryRef(dirtyRef);
        touchedTopics.add(`${parsed.branch}/${parsed.topic}`);
      } catch { /* 무시 */ }
    }

    interface ScoredCandidate {
      readonly priority: number;
      readonly candidate: MemoryConsolidationCandidate;
    }

    const staleRefs = new Set<string>();

    for (const record of records) {
      const stale = now - record.entry.verified > MEMORY_STALE_MS;
      const recheck = state.recheckStates[record.entry.ref];
      const inCooldown = recheck !== undefined
        && recheck.status === "unconfirmed"
        && now < recheck.nextRecheckAt
        && recheck.entryVersion === record.version
        && !newEvidenceSet.has(record.entry.ref);
      if (stale && !inCooldown) {
        staleRecheckCount += 1;
        staleRefs.add(record.entry.ref);
        touchedTopics.add(`${record.entry.branch}/${record.entry.topic}`);
      }
    }

    const scored: ScoredCandidate[] = [];
    for (const record of records) {
      const ref = record.entry.ref;
      const stale = now - record.entry.verified > MEMORY_STALE_MS;
      const recheck = state.recheckStates[ref];
      const isStaleCandidate = staleRefs.has(ref);
      const dirty = state.pendingChanges[ref];
      const isTopicPeer = !isStaleCandidate && !dirty && touchedTopics.has(`${record.entry.branch}/${record.entry.topic}`);

      const reasons: MemoryCandidateReason[] = [];
      let priority = 99;
      let waitingSince = record.entry.updated;

      if (isStaleCandidate) {
        reasons.push("stale_recheck");
        priority = Math.min(priority, 1);
        waitingSince = recheck?.nextRecheckAt ?? (record.entry.verified + MEMORY_STALE_MS);
      }
      if (dirty) {
        reasons.push("dirty");
        priority = Math.min(priority, 2);
        if (!isStaleCandidate) waitingSince = dirty.firstChangedAt;
      }
      if (isTopicPeer) {
        reasons.push("topic_peer");
        priority = Math.min(priority, 3);
        waitingSince = record.entry.updated;
      }
      if (reasons.length === 0) {
        reasons.push(mode === "manual" ? "manual_review" : "full_sweep");
        priority = 4;
        waitingSince = Math.min(record.entry.verified, record.entry.updated);
      }

      scored.push({
        priority,
        candidate: {
          ref,
          branch: record.entry.branch,
          topic: record.entry.topic,
          slug: record.entry.slug,
          version: record.version,
          reasons,
          waitingSince,
          updated: record.entry.updated,
          verified: record.entry.verified,
          stale,
          ...(recheck ? { recheckState: recheck } : {}),
        },
      });
    }

    scored.sort((a, b) =>
      a.priority - b.priority
      || a.candidate.waitingSince - b.candidate.waitingSince
      || a.candidate.ref.localeCompare(b.candidate.ref));

    return {
      commodoreId,
      mode,
      inspectedAt: now,
      baselineAt: state.baselineAt,
      pendingChangedRefs,
      pendingChangedCount: pendingChangedRefs.length,
      pendingAddedCount,
      staleRecheckCount,
      candidates: scored.slice(0, maxCandidates).map((item) => item.candidate),
      totalEligibleCount: scored.length,
      lastSuccessAt: state.lastSuccessAt,
      lastAttemptAt: state.lastAttemptAt,
      lastFailureAt: state.lastFailureAt,
      consecutiveFailures: state.consecutiveFailures,
      nextRetryAt: state.nextRetryAt,
      lastNormalChangeAt: state.lastNormalChangeAt,
    };
  };

  /** 중간 장애로 중단된 in-flight 연산을 CAS·보호 재검증 후 복구·정산한다. */
  const recoverInflightOp = (
    commodoreId: string,
    state: MaintenanceState,
    inflight: InflightConsolidationOp,
    at: number,
  ): { readonly state: MaintenanceState; readonly change: MemoryConsolidationChangeRecord; readonly emitted: readonly { readonly change: MemoryChange; readonly ref: string }[] } => {
    // 쓰기 전 모든 대상·원본의 CAS를 먼저 확인한다(사람 수정이 있으면 절대 덮어쓰거나 재활성화하지 않음).
    let needWriteTarget = false;
    const sourcesToUnlink: string[] = [];

    if (inflight.op === "update" || inflight.op === "verify" || inflight.op === "merge") {
      const currentRaw = readDiskRaw(commodoreId, inflight.ref);
      if (currentRaw === null) throw new CommodoreStoreError("memory_conflict");
      const currentVersion = memoryContentVersion(currentRaw);
      if (currentVersion === inflight.preVersions[inflight.ref]) {
        needWriteTarget = true;
      } else if (currentVersion !== inflight.targetExpectedPostVersion) {
        throw new CommodoreStoreError("memory_conflict");
      }
    }

    if (inflight.op === "merge") {
      for (const sourceRef of inflight.sourceRefs ?? []) {
        const currentSourceRaw = readDiskRaw(commodoreId, sourceRef);
        if (currentSourceRaw !== null) {
          const currentSourceVersion = memoryContentVersion(currentSourceRaw);
          if (currentSourceVersion !== inflight.preVersions[sourceRef]) {
            throw new CommodoreStoreError("memory_conflict");
          }
          sourcesToUnlink.push(sourceRef);
        }
      }
    } else if (inflight.op === "delete") {
      const currentRaw = readDiskRaw(commodoreId, inflight.ref);
      if (currentRaw !== null) {
        const currentVersion = memoryContentVersion(currentRaw);
        if (currentVersion !== inflight.preVersions[inflight.ref]) {
          throw new CommodoreStoreError("memory_conflict");
        }
        sourcesToUnlink.push(inflight.ref);
      }
    }

    const emitted: { readonly change: MemoryChange; readonly ref: string }[] = [];
    const postVersion = inflight.op === "delete" ? undefined : inflight.targetExpectedPostVersion;

    if (needWriteTarget) {
      writeDiskRaw(commodoreId, inflight.ref, inflight.targetExpectedPostRaw!);
    }
    if (inflight.op === "update" || inflight.op === "verify" || inflight.op === "merge") {
      emitted.push({ change: inflight.op === "verify" ? "verify" : "update", ref: inflight.ref });
    }
    for (const removeRef of sourcesToUnlink) {
      unlinkMemoryFileIfPresent(commodoreId, removeRef);
    }
    if (inflight.op === "merge") {
      for (const sourceRef of inflight.sourceRefs ?? []) emitted.push({ change: "delete", ref: sourceRef });
    } else if (inflight.op === "delete") {
      emitted.push({ change: "delete", ref: inflight.ref });
    }

    rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);

    const changeRecord: MemoryConsolidationChangeRecord = {
      changeId: `chg_${randomUUID()}`,
      runId: inflight.runId,
      opKey: inflight.opKey,
      kind: inflight.op,
      ref: inflight.ref,
      ...(inflight.sourceRefs ? { sourceRefs: inflight.sourceRefs } : {}),
      reason: inflight.reason,
      evidence: inflight.evidence,
      preVersions: inflight.preVersions,
      ...(postVersion ? { postVersion } : {}),
      at,
    };
    appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);

    const nextInflight = { ...state.inflightOps };
    delete nextInflight[inflight.opKey];
    const nextRecheck = { ...state.recheckStates };
    if (inflight.op === "verify" || inflight.op === "delete") delete nextRecheck[inflight.ref];
    for (const sourceRef of inflight.sourceRefs ?? []) delete nextRecheck[sourceRef];

    const nextState: MaintenanceState = {
      ...state,
      recheckStates: nextRecheck,
      inflightOps: nextInflight,
    };
    saveState(commodoreId, nextState);
    return { state: nextState, change: changeRecord, emitted };
  };

  /**
   * 재시작·다음 inspect/apply 진입 시 남아 있는 이전 실행의 in-flight 저널을 자체 정산한다.
   * - `changes.jsonl`에 이미 커밋된 opKey면 중복 로그를 쓰지 않고 `recheckStates`·`inflightOps` 정리만 맞춘다.
   * - 아직 미커밋이면 CAS·보호 재검증 후 `recoverInflightOp`로 정산하고, 사람 수정/보호 전환 충돌이면 덮어쓰지 않고
   *   충돌 기록만 남긴 채 저널에서 비운다.
   */
  const reconcileInflightOps = (
    commodoreId: string,
    initialState: MaintenanceState,
  ): {
    readonly state: MaintenanceState;
    readonly recovered: ReadonlyMap<string, MemoryConsolidationChangeRecord>;
    readonly conflicts: ReadonlyMap<string, string>;
  } => {
    const entries = Object.entries(initialState.inflightOps);
    if (entries.length === 0) {
      return { state: initialState, recovered: new Map(), conflicts: new Map() };
    }

    const committedByOpKey = new Map<string, MemoryConsolidationChangeRecord>();
    for (const record of listAllChanges(commodoreId)) {
      committedByOpKey.set(record.opKey, record);
    }

    let state = initialState;
    const recovered = new Map<string, MemoryConsolidationChangeRecord>();
    const conflicts = new Map<string, string>();
    const at = options.now();

    for (const [opKey, inflight] of entries) {
      const alreadyCommitted = committedByOpKey.get(opKey);
      if (alreadyCommitted) {
        // changes.jsonl append 직후 state.json 저장 전 크래시 — 중복 로그 없이 재확인 상태·저널만 맞춘다.
        const nextRecheck = { ...state.recheckStates };
        if (inflight.op === "verify" || inflight.op === "delete") delete nextRecheck[inflight.ref];
        for (const sourceRef of inflight.sourceRefs ?? []) delete nextRecheck[sourceRef];
        const nextInflight = { ...state.inflightOps };
        delete nextInflight[opKey];
        state = { ...state, recheckStates: nextRecheck, inflightOps: nextInflight };
        saveState(commodoreId, state);
        rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);
        continue;
      }

      try {
        const result = recoverInflightOp(commodoreId, state, inflight, at);
        state = result.state;
        committedByOpKey.set(opKey, result.change);
        recovered.set(opKey, result.change);
        for (const event of result.emitted) options.emitMemoryChange?.(commodoreId, event.change, event.ref);
      } catch (error) {
        const code = error instanceof CommodoreStoreError ? error.code : "commodore_failed";
        conflicts.set(opKey, code);
        // 사람 수정·보호 전환 등으로 CAS/보호 검증에 걸린 저널은 덮어쓰지 않고 충돌 기록 후 저널만 비운다.
        const nextInflight = { ...state.inflightOps };
        delete nextInflight[opKey];
        state = { ...state, inflightOps: nextInflight };
        saveState(commodoreId, state);
        const recoveryRunId = `recover:${inflight.runId}:${opKey}`;
        if (!listAllRuns(commodoreId).some((run) => run.runId === recoveryRunId)) {
          appendContainedJsonl(maintRootFor(commodoreId), runsFileFor(commodoreId), {
            runId: recoveryRunId,
            trigger: "retry",
            startedAt: inflight.startedAt,
            finishedAt: at,
            outcome: "error",
            counts: { ...emptyCounts(1), errors: 1 },
            error: `inflight_recovery_${code}`.slice(0, 128),
          } satisfies MemoryConsolidationRunRecord);
        }
      }
    }

    return { state, recovered, conflicts };
  };

  const applyPlan = (plan: MemoryConsolidationPlan): MemoryConsolidationApplyResult => {
    if (!plan.runId.trim() || plan.runId.length > MAX_ID_LENGTH) throw new CommodoreStoreError("invalid_request");
    const commodoreId = plan.commodoreId;

    // 이미 완료된 동일 runId 재시도 -> 중복 적용 없이 기존 요약 반환.
    const existingRun = listAllRuns(commodoreId).find((run) => run.runId === plan.runId && run.outcome !== "error" && run.outcome !== "deferred");
    if (existingRun) {
      return {
        runId: plan.runId,
        commodoreId,
        outcome: existingRun.outcome === "partial" ? "partial" : "ok",
        deduplicatedRun: true,
        counts: existingRun.counts,
        actions: [],
        runRecord: existingRun,
      };
    }

    const evidenceCatalog = validateEvidenceCatalog(plan.citedEvidence);
    const candidateVersions = new Map<string, string>();
    for (const item of plan.candidates) {
      const normalized = normalizeRef(item.ref);
      candidateVersions.set(normalized, item.version);
    }

    const reconciled = reconcileInflightOps(commodoreId, readState(commodoreId, true));
    let state = reconciled.state;

    const committedByOpKey = new Map<string, MemoryConsolidationChangeRecord>();
    for (const record of listAllChanges(commodoreId)) {
      committedByOpKey.set(record.opKey, record);
    }

    const counts = { ...emptyCounts(plan.candidates.length) };
    const actionResults: MemoryConsolidationActionResult[] = [];
    const mutatedInThisRun = new Set<string>();
    const processedRefs = new Set<string>();
    const rawHeldReasons: string[] = [];

    const isKnownOp = (op: string | undefined): op is MemoryConsolidationAction["op"] =>
      op === "merge" || op === "update" || op === "delete" || op === "verify" || op === "keep_unverified" || op === "keep";

    for (const held of plan.heldActions ?? []) {
      const sanitizedReason = sanitizeFailureDiagnostic(held.reason, MAX_FAILURE_SCHEMA_ISSUE_LENGTH) ?? "invalid_action";
      counts.held += 1;
      rawHeldReasons.push(sanitizedReason);
      actionResults.push({
        opKey: `${plan.runId}:held:${held.index}`,
        op: isKnownOp(held.op) ? held.op : "keep",
        ref: held.ref ?? "",
        ...(held.sourceRefs?.length ? { sourceRefs: held.sourceRefs } : {}),
        status: "held",
        error: sanitizedReason,
      });
    }

    const incrementForOp = (op: MemoryConsolidationAction["op"]) => {
      if (op === "update") counts.updated += 1;
      else if (op === "merge") counts.merged += 1;
      else if (op === "delete") counts.deleted += 1;
      else if (op === "verify") counts.verified += 1;
      else if (op === "keep_unverified") counts.unconfirmed += 1;
      else if (op === "keep") counts.kept += 1;
    };

    for (let index = 0; index < plan.actions.length; index += 1) {
      const action = plan.actions[index]!;
      const opKey = action.opKey?.trim() || `${plan.runId}:${index}`;
      const primaryRawRef = action.op === "merge" ? action.targetRef : action.ref;
      let primaryRef: string;
      try {
        primaryRef = normalizeRef(primaryRawRef);
      } catch {
        counts.errors += 1;
        actionResults.push({ opKey, op: action.op, ref: primaryRawRef, status: "rejected", error: "invalid_ref" });
        continue;
      }

      // 1) 직전 reconcile에서 이 runId의 in-flight가 방금 복구되었거나 충돌했다면 그대로 보고한다.
      const justRecovered = reconciled.recovered.get(opKey);
      if (justRecovered && justRecovered.runId === plan.runId) {
        incrementForOp(action.op);
        processedRefs.add(justRecovered.ref);
        for (const s of justRecovered.sourceRefs ?? []) processedRefs.add(s);
        mutatedInThisRun.add(justRecovered.ref);
        for (const s of justRecovered.sourceRefs ?? []) mutatedInThisRun.add(s);
        actionResults.push({
          opKey,
          op: action.op,
          ref: justRecovered.ref,
          ...(justRecovered.sourceRefs ? { sourceRefs: justRecovered.sourceRefs } : {}),
          status: "applied",
          recovered: true,
          ...(justRecovered.postVersion ? { postVersion: justRecovered.postVersion } : {}),
        });
        continue;
      }
      const justConflicted = reconciled.conflicts.get(opKey);
      if (justConflicted) {
        counts.errors += 1;
        actionResults.push({ opKey, op: action.op, ref: primaryRef, status: "rejected", error: justConflicted });
        continue;
      }

      // 2) 이미 커밋된 opKey -> 중복 적용 방지
      const alreadyCommitted = committedByOpKey.get(opKey);
      if (alreadyCommitted) {
        counts.deduplicated += 1;
        processedRefs.add(alreadyCommitted.ref);
        for (const s of alreadyCommitted.sourceRefs ?? []) processedRefs.add(s);
        actionResults.push({
          opKey,
          op: action.op,
          ref: alreadyCommitted.ref,
          ...(alreadyCommitted.sourceRefs ? { sourceRefs: alreadyCommitted.sourceRefs } : {}),
          status: "deduplicated",
          ...(alreadyCommitted.postVersion ? { postVersion: alreadyCommitted.postVersion } : {}),
        });
        continue;
      }

      // 3) 새 액션 검증 및 실행
      try {
        const reason = validateReason(action.reason);
        const at = options.now();

        if (action.op === "keep") {
          const expectedVersion = candidateVersions.get(primaryRef);
          if (!expectedVersion) throw new CommodoreStoreError("candidate_not_in_plan");
          const current = options.memory.inspect(commodoreId, primaryRef);
          if (current.version !== expectedVersion) throw new CommodoreStoreError("memory_conflict");
          counts.kept += 1;
          processedRefs.add(primaryRef);
          actionResults.push({ opKey, op: "keep", ref: primaryRef, status: "noop", preVersion: current.version });
          continue;
        }

        if (action.op === "keep_unverified") {
          const expectedVersion = candidateVersions.get(primaryRef);
          if (!expectedVersion) throw new CommodoreStoreError("candidate_not_in_plan");
          const current = options.memory.inspect(commodoreId, primaryRef);
          if (current.version !== expectedVersion) throw new CommodoreStoreError("memory_conflict");
          const evidence = resolveRelevantEvidence(action.evidenceIds, evidenceCatalog, [primaryRef], false);
          // .md 파일은 한 바이트도 수정하지 않고 7일 재확인 쿨다운만 sidecar에 남긴다.
          const recheckState: MemoryRecheckState = {
            status: "unconfirmed",
            checkedAt: at,
            nextRecheckAt: at + MEMORY_RECHECK_COOLDOWN_MS,
            entryVersion: current.version,
            reason,
          };
          const changeRecord: MemoryConsolidationChangeRecord = {
            changeId: `chg_${randomUUID()}`,
            runId: plan.runId,
            opKey,
            kind: "keep_unverified",
            ref: primaryRef,
            reason,
            evidence,
            preVersions: { [primaryRef]: current.version },
            at,
          };
          appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);
          committedByOpKey.set(opKey, changeRecord);
          state = {
            ...state,
            recheckStates: { ...state.recheckStates, [primaryRef]: recheckState },
          };
          saveState(commodoreId, state);
          counts.unconfirmed += 1;
          processedRefs.add(primaryRef);
          actionResults.push({ opKey, op: "keep_unverified", ref: primaryRef, status: "applied", preVersion: current.version });
          continue;
        }

        if (action.op === "verify") {
          const expectedVersion = candidateVersions.get(primaryRef);
          if (!expectedVersion) throw new CommodoreStoreError("candidate_not_in_plan");
          if (mutatedInThisRun.has(primaryRef)) throw new CommodoreStoreError("memory_conflict");
          const evidence = resolveRelevantEvidence(action.evidenceIds, evidenceCatalog, [primaryRef], false);
          const current = options.memory.inspect(commodoreId, primaryRef);
          if (current.version !== expectedVersion) throw new CommodoreStoreError("memory_conflict");

          const updatedEntry: MemoryEntry = { ...current.entry, verified: at };
          const postRaw = serializeMemoryEntry(updatedEntry);
          const postVersion = memoryContentVersion(postRaw);

          const inflight: InflightConsolidationOp = {
            runId: plan.runId,
            opKey,
            op: "verify",
            ref: primaryRef,
            preVersions: { [primaryRef]: current.version },
            targetExpectedPostRaw: postRaw,
            targetExpectedPostVersion: postVersion,
            reason,
            evidence,
            startedAt: at,
          };
          state = { ...state, inflightOps: { ...state.inflightOps, [opKey]: inflight } };
          saveState(commodoreId, state);

          writeDiskRaw(commodoreId, primaryRef, postRaw);
          rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);

          const changeRecord: MemoryConsolidationChangeRecord = {
            changeId: `chg_${randomUUID()}`,
            runId: plan.runId,
            opKey,
            kind: "verify",
            ref: primaryRef,
            reason,
            evidence,
            preVersions: { [primaryRef]: current.version },
            postVersion,
            at,
          };
          appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);
          committedByOpKey.set(opKey, changeRecord);

          const nextInflight = { ...state.inflightOps };
          delete nextInflight[opKey];
          const nextRecheck = { ...state.recheckStates };
          delete nextRecheck[primaryRef];
          const nextState: MaintenanceState = { ...state, recheckStates: nextRecheck, inflightOps: nextInflight };
          saveState(commodoreId, nextState);
          state = nextState;
          options.emitMemoryChange?.(commodoreId, "verify", primaryRef);

          counts.verified += 1;
          mutatedInThisRun.add(primaryRef);
          processedRefs.add(primaryRef);
          actionResults.push({ opKey, op: "verify", ref: primaryRef, status: "applied", preVersion: current.version, postVersion });
          continue;
        }

        if (action.op === "update") {
          const expectedVersion = candidateVersions.get(primaryRef);
          if (!expectedVersion) throw new CommodoreStoreError("candidate_not_in_plan");
          if (mutatedInThisRun.has(primaryRef)) throw new CommodoreStoreError("memory_conflict");
          const patch = validatePatch(action.patch);
          if (!Object.values(patch).some((value) => value !== undefined)) {
            throw new CommodoreStoreError("invalid_request");
          }
          const evidence = resolveRelevantEvidence(action.evidenceIds, evidenceCatalog, [primaryRef], false);
          const current = options.memory.inspect(commodoreId, primaryRef);
          if (current.version !== expectedVersion) throw new CommodoreStoreError("memory_conflict");

          // 정리 수정은 confirmVerified: true일 때만 verified를 올린다.
          const updatedEntry: MemoryEntry = {
            ...current.entry,
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.why !== undefined ? { why: patch.why } : {}),
            ...(patch.how !== undefined ? { how: patch.how } : {}),
            ...(patch.principle !== undefined ? { principle: patch.principle } : {}),
            updated: at,
            verified: action.confirmVerified === true ? at : current.entry.verified,
          };
          const postRaw = serializeMemoryEntry(updatedEntry);
          const postVersion = memoryContentVersion(postRaw);

          const inflight: InflightConsolidationOp = {
            runId: plan.runId,
            opKey,
            op: "update",
            ref: primaryRef,
            preVersions: { [primaryRef]: current.version },
            targetExpectedPostRaw: postRaw,
            targetExpectedPostVersion: postVersion,
            reason,
            evidence,
            startedAt: at,
          };
          const inflightState: MaintenanceState = { ...state, inflightOps: { ...state.inflightOps, [opKey]: inflight } };
          saveState(commodoreId, inflightState);
          state = inflightState;

          writeDiskRaw(commodoreId, primaryRef, postRaw);
          rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);

          const changeRecord: MemoryConsolidationChangeRecord = {
            changeId: `chg_${randomUUID()}`,
            runId: plan.runId,
            opKey,
            kind: "update",
            ref: primaryRef,
            reason,
            evidence,
            preVersions: { [primaryRef]: current.version },
            postVersion,
            at,
          };
          appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);
          committedByOpKey.set(opKey, changeRecord);

          const nextInflight = { ...state.inflightOps };
          delete nextInflight[opKey];
          const nextRecheck = { ...state.recheckStates };
          if (action.confirmVerified === true) delete nextRecheck[primaryRef];
          const nextState: MaintenanceState = { ...state, recheckStates: nextRecheck, inflightOps: nextInflight };
          saveState(commodoreId, nextState);
          state = nextState;
          options.emitMemoryChange?.(commodoreId, "update", primaryRef);

          counts.updated += 1;
          mutatedInThisRun.add(primaryRef);
          processedRefs.add(primaryRef);
          actionResults.push({
            opKey,
            op: "update",
            ref: primaryRef,
            status: "applied",
            preVersion: current.version,
            postVersion,
          });
          continue;
        }

        if (action.op === "delete") {
          const expectedVersion = candidateVersions.get(primaryRef);
          if (!expectedVersion) throw new CommodoreStoreError("candidate_not_in_plan");
          if (mutatedInThisRun.has(primaryRef)) throw new CommodoreStoreError("memory_conflict");
          const evidence = resolveRelevantEvidence(action.evidenceIds, evidenceCatalog, [primaryRef], false);
          const current = options.memory.inspect(commodoreId, primaryRef);
          if (current.version !== expectedVersion) throw new CommodoreStoreError("memory_conflict");

          const inflight: InflightConsolidationOp = {
            runId: plan.runId,
            opKey,
            op: "delete",
            ref: primaryRef,
            preVersions: { [primaryRef]: current.version },
            reason,
            evidence,
            startedAt: at,
          };
          const inflightState: MaintenanceState = { ...state, inflightOps: { ...state.inflightOps, [opKey]: inflight } };
          saveState(commodoreId, inflightState);
          state = inflightState;

          unlinkMemoryFileIfPresent(commodoreId, primaryRef);
          rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);

          const changeRecord: MemoryConsolidationChangeRecord = {
            changeId: `chg_${randomUUID()}`,
            runId: plan.runId,
            opKey,
            kind: "delete",
            ref: primaryRef,
            reason,
            evidence,
            preVersions: { [primaryRef]: current.version },
            at,
          };
          appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);
          committedByOpKey.set(opKey, changeRecord);

          const nextInflight = { ...state.inflightOps };
          delete nextInflight[opKey];
          const nextRecheck = { ...state.recheckStates };
          delete nextRecheck[primaryRef];
          const nextState: MaintenanceState = {
            ...state,
            recheckStates: nextRecheck,
            inflightOps: nextInflight,
          };
          saveState(commodoreId, nextState);
          state = nextState;
          options.emitMemoryChange?.(commodoreId, "delete", primaryRef);

          counts.deleted += 1;
          mutatedInThisRun.add(primaryRef);
          processedRefs.add(primaryRef);
          actionResults.push({
            opKey,
            op: "delete",
            ref: primaryRef,
            status: "applied",
            preVersion: current.version,
          });
          continue;
        }

        // action.op === "merge"
        const normalizedSources = [...new Set(action.sourceRefs.map(normalizeRef))];
        if (normalizedSources.length === 0 || normalizedSources.includes(primaryRef)) {
          throw new CommodoreStoreError("invalid_request");
        }
        const allInvolvedRefs = [primaryRef, ...normalizedSources];
        for (const ref of allInvolvedRefs) {
          if (!candidateVersions.has(ref)) throw new CommodoreStoreError("candidate_not_in_plan");
          if (mutatedInThisRun.has(ref)) throw new CommodoreStoreError("memory_conflict");
        }
        const patch = validatePatch(action.patch);
        const evidence = resolveRelevantEvidence(action.evidenceIds, evidenceCatalog, allInvolvedRefs, false);

        const targetRecord = options.memory.inspect(commodoreId, primaryRef);
        if (targetRecord.version !== candidateVersions.get(primaryRef)) throw new CommodoreStoreError("memory_conflict");

        const sourceRecords: MemoryStoredRecord[] = [];
        for (const sourceRef of normalizedSources) {
          const sourceRecord = options.memory.inspect(commodoreId, sourceRef);
          if (sourceRecord.version !== candidateVersions.get(sourceRef)) throw new CommodoreStoreError("memory_conflict");
          sourceRecords.push(sourceRecord);
        }

        // 참조·출처 합집합이 상한을 넘으면 조용히 자르지 않고 작업을 보류한다.
        const sourceRefSet = new Set(normalizedSources);
        const mergedSources = mergeSourcesStrict([targetRecord, ...sourceRecords]);
        const mergedLinks = mergeLinksStrict(primaryRef, sourceRefSet, [targetRecord, ...sourceRecords]);

        // 모델이 본문을 고쳐 쓰지 않았으면 원본의 설명과 지시를 그대로 이어 붙인다. 상한을 넘으면 줄이지 않고 병합을 보류한다.
        const mergedHow = patch.how ?? [targetRecord, ...sourceRecords].map(({ entry }) => `${entry.description}\n${entry.how}`).join("\n\n");
        if (mergedHow.length > MAX_MEMORY_JOINED_HOW) throw new CommodoreStoreError("memory_body_limit_exceeded");

        const minVerified = Math.min(targetRecord.entry.verified, ...sourceRecords.map((r) => r.entry.verified));
        const mergedEntry: MemoryEntry = {
          ...targetRecord.entry,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
          ...(patch.why !== undefined ? { why: patch.why } : {}),
          how: mergedHow,
          ...(patch.principle !== undefined ? { principle: patch.principle } : {}),
          sources: mergedSources,
          links: mergedLinks,
          updated: at,
          // 단순 병합은 확인이 아니다 — confirmVerified: true일 때만 갱신, 아니면 보수적 min(verified) 유지.
          verified: action.confirmVerified === true ? at : minVerified,
        };

        const postRaw = serializeMemoryEntry(mergedEntry);
        const postVersion = memoryContentVersion(postRaw);

        const preVersions: Record<string, string> = {
          [primaryRef]: targetRecord.version,
          ...Object.fromEntries(sourceRecords.map((r) => [r.entry.ref, r.version] as const)),
        };

        const inflight: InflightConsolidationOp = {
          runId: plan.runId,
          opKey,
          op: "merge",
          ref: primaryRef,
          sourceRefs: normalizedSources,
          preVersions,
          targetExpectedPostRaw: postRaw,
          targetExpectedPostVersion: postVersion,
          reason,
          evidence,
          startedAt: at,
        };
        const inflightState: MaintenanceState = { ...state, inflightOps: { ...state.inflightOps, [opKey]: inflight } };
        saveState(commodoreId, inflightState);
        state = inflightState;

        writeDiskRaw(commodoreId, primaryRef, postRaw);
        for (const sourceRef of normalizedSources) unlinkMemoryFileIfPresent(commodoreId, sourceRef);
        rebuildMemoryIndex(memoryRootFor(commodoreId), writeFile);

        const changeRecord: MemoryConsolidationChangeRecord = {
          changeId: `chg_${randomUUID()}`,
          runId: plan.runId,
          opKey,
          kind: "merge",
          ref: primaryRef,
          sourceRefs: normalizedSources,
          reason,
          evidence,
          preVersions,
          postVersion,
          at,
        };
        appendContainedJsonl(maintRootFor(commodoreId), changesFileFor(commodoreId), changeRecord);
        committedByOpKey.set(opKey, changeRecord);

        const nextInflight = { ...state.inflightOps };
        delete nextInflight[opKey];
        const nextRecheck = { ...state.recheckStates };
        if (action.confirmVerified === true) delete nextRecheck[primaryRef];
        for (const sourceRef of normalizedSources) delete nextRecheck[sourceRef];
        const nextState: MaintenanceState = { ...state, recheckStates: nextRecheck, inflightOps: nextInflight };
        saveState(commodoreId, nextState);
        state = nextState;

        options.emitMemoryChange?.(commodoreId, "update", primaryRef);
        for (const sourceRef of normalizedSources) options.emitMemoryChange?.(commodoreId, "delete", sourceRef);

        counts.merged += 1;
        for (const ref of allInvolvedRefs) {
          mutatedInThisRun.add(ref);
          processedRefs.add(ref);
        }
        actionResults.push({
          opKey,
          op: "merge",
          ref: primaryRef,
          sourceRefs: normalizedSources,
          status: "applied",
          preVersion: targetRecord.version,
          postVersion,
        });
      } catch (error) {
        const code = error instanceof CommodoreStoreError ? error.code : "commodore_failed";
        if (code === "memory_sources_limit_exceeded" || code === "memory_links_limit_exceeded" || code === "memory_body_limit_exceeded") {
          counts.held += 1;
          actionResults.push({
            opKey,
            op: action.op,
            ref: primaryRef,
            ...(action.op === "merge" ? { sourceRefs: action.sourceRefs } : {}),
            status: "held",
            error: code,
          });
        } else {
          counts.errors += 1;
          actionResults.push({
            opKey,
            op: action.op,
            ref: primaryRef,
            ...(action.op === "merge" ? { sourceRefs: action.sourceRefs } : {}),
            status: "rejected",
            error: code,
          });
        }
      }
    }

    const finishedAt = options.now();
    const succeededCount = counts.updated + counts.merged + counts.deleted + counts.verified + counts.unconfirmed + counts.kept + counts.deduplicated + counts.held;
    const outcome: "ok" | "partial" | "error" = counts.errors === 0
      ? "ok"
      : succeededCount > 0
        ? "partial"
        : "error";

    const heldReasons = sanitizeSchemaIssues(rawHeldReasons);
    const runRecord: MemoryConsolidationRunRecord = {
      runId: plan.runId,
      trigger: plan.trigger,
      startedAt: plan.startedAt,
      finishedAt,
      outcome,
      counts,
      ...(heldReasons ? { heldReasons } : {}),
    };
    appendContainedJsonl(maintRootFor(commodoreId), runsFileFor(commodoreId), runRecord);

    // pendingChanges 정리: 실행 시작(startedAt) 이후 새로 바뀐 ref는 남기고, 처리된(또는 ok 시 시작 전 삭제된) ref만 비운다.
    const nextPending = { ...state.pendingChanges };
    for (const [ref, meta] of Object.entries(nextPending)) {
      if (meta.lastChangedAt > plan.startedAt) continue;
      if (processedRefs.has(ref)) {
        delete nextPending[ref];
        continue;
      }
      if (outcome === "ok" && readDiskRaw(commodoreId, ref) === null) {
        delete nextPending[ref];
      }
    }

    if (outcome === "ok" || outcome === "partial") {
      state = {
        ...state,
        pendingChanges: nextPending,
        lastAttemptAt: finishedAt,
        lastSuccessAt: finishedAt,
        consecutiveFailures: 0,
        nextRetryAt: null,
      };
    } else {
      const consecutiveFailures = state.consecutiveFailures + 1;
      state = {
        ...state,
        pendingChanges: nextPending,
        lastAttemptAt: finishedAt,
        lastFailureAt: finishedAt,
        consecutiveFailures,
        nextRetryAt: consecutiveFailures === 1 ? finishedAt + MEMORY_CONSOLIDATION_RETRY_DELAY_MS : null,
      };
    }
    saveState(commodoreId, state);

    return {
      runId: plan.runId,
      commodoreId,
      outcome,
      deduplicatedRun: false,
      counts,
      actions: actionResults,
      runRecord,
    };
  };

  const recordRunFailure: CommodoreMemoryConsolidation["recordRunFailure"] = (commodoreId, input) => {
    const finishedAt = input.finishedAt ?? options.now();
    const state = readState(commodoreId, true);
    const consecutiveFailures = state.consecutiveFailures + 1;
    const counts: MemoryConsolidationRunCounts = { ...emptyCounts(0), ...input.counts, errors: Math.max(1, input.counts?.errors ?? 1) };
    const errorDetail = sanitizeFailureDiagnostic(input.errorDetail, MEMORY_CONSOLIDATION_MAX_FAILURE_DETAIL);
    const resultDetail = sanitizeFailureDiagnostic(input.resultDetail, MEMORY_CONSOLIDATION_MAX_FAILURE_DETAIL);
    const rawOutput = sanitizeFailureDiagnostic(input.rawOutput, MEMORY_CONSOLIDATION_MAX_FAILURE_RAW_OUTPUT);
    const schemaIssues = sanitizeSchemaIssues(input.schemaIssues);
    const runRecord: MemoryConsolidationRunRecord = {
      runId: input.runId,
      trigger: input.trigger,
      startedAt: input.startedAt,
      finishedAt,
      outcome: "error",
      counts,
      error: input.error.slice(0, 128),
      ...(errorDetail ? { errorDetail } : {}),
      ...(resultDetail ? { resultDetail } : {}),
      ...(rawOutput ? { rawOutput } : {}),
      ...(schemaIssues ? { schemaIssues } : {}),
    };
    appendContainedJsonl(maintRootFor(commodoreId), runsFileFor(commodoreId), runRecord);
    saveState(commodoreId, {
      ...state,
      lastAttemptAt: finishedAt,
      lastFailureAt: finishedAt,
      consecutiveFailures,
      // 1회 실패는 1시간 뒤 1회 재시도; 반복 실패는 수동 요청 또는 새 변경/근거까지 보류한다.
      nextRetryAt: consecutiveFailures === 1 ? finishedAt + MEMORY_CONSOLIDATION_RETRY_DELAY_MS : null,
    });
    return runRecord;
  };

  const recordRunDeferred: CommodoreMemoryConsolidation["recordRunDeferred"] = (commodoreId, input) => {
    const finishedAt = input.finishedAt ?? options.now();
    const state = readState(commodoreId, true);
    const counts: MemoryConsolidationRunCounts = { ...emptyCounts(0), ...input.counts };
    const runRecord: MemoryConsolidationRunRecord = {
      runId: input.runId,
      trigger: input.trigger,
      startedAt: input.startedAt,
      finishedAt,
      outcome: "deferred",
      counts,
      error: input.reason.slice(0, 128),
    };
    appendContainedJsonl(maintRootFor(commodoreId), runsFileFor(commodoreId), runRecord);
    saveState(commodoreId, {
      ...state,
      lastAttemptAt: finishedAt,
    });
    return runRecord;
  };

  return {
    recordNormalChange,
    inspectCandidates,
    applyPlan,
    recordRunFailure,
    recordRunDeferred,
    listRuns(commodoreId, limit = 50) {
      const runs = listAllRuns(commodoreId);
      return runs.slice(Math.max(0, runs.length - Math.max(1, limit)));
    },
    listChanges(commodoreId, filterOptions = {}) {
      let changes = listAllChanges(commodoreId);
      if (filterOptions.ref) {
        const normalized = normalizeRef(filterOptions.ref);
        changes = changes.filter((item) => item.ref === normalized || item.sourceRefs?.includes(normalized));
      }
      if (filterOptions.runId) {
        changes = changes.filter((item) => item.runId === filterOptions.runId);
      }
      const limit = Math.max(1, filterOptions.limit ?? 100);
      return changes.slice(Math.max(0, changes.length - limit));
    },
  };
}
