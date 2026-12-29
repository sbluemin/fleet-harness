import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { routeDelegation, type DelegationRouteRow } from "./fleet/routes.js";
import { setAsideBrokenLedger, writeFileAtomic } from "./ledger-file.js";
import { planShipsSchema } from "./plan-schema.js";
import { AdmiralRefusal } from "./refusal.js";
import { createCommodoreImages } from "../../commodore/host/images.js";
import fs from "node:fs";
import path from "node:path";

import {
  ADMIRAL_DEFAULT_REPORT_LEVEL,
  ADMIRAL_REPORT_LEVELS,
  ADMIRAL_TASK_RECENT_MS,
  areAdmiralStylesEqual,
  DEFAULT_ADMIRAL_STYLE,
  EMPTY_ADMIRAL_RUN_TOTALS,
  isTaskVisibleByDefault,
  MAX_ADMIRAL_ACTIVITY,
  MAX_ADMIRAL_DELEGATIONS,
  MAX_ADMIRAL_ROUTINES,
  MAX_ADMIRAL_TRANSCRIPT_PAGE,
  MAX_ADMIRAL_TRANSCRIPT_TEXT,
  sanitizeAdmiralStyle,
  type AdmiralActivityItem,
  type AdmiralCommandMode,
  type AdmiralCoordinates,
  type AdmiralDelegation,
  type AdmiralDelegationEvidence,
  type AdmiralDelegationFields,
  type AdmiralDelegationStatus,
  type AdmiralMachineRef,
  type AdmiralPlanShip,
  type AdmiralReportLevel,
  type AdmiralReportRef,
  type AdmiralRoutine,
  type AdmiralRoutineInput,
  type AdmiralRunTotals,
  type AdmiralStyle,
  type AdmiralStylePatch,
  type AdmiralStyleResponse,
  type AdmiralTask,
  type AdmiralTaskMetadata,
  type AdmiralTranscriptEntry,
  type AdmiralTranscriptInput,
  type AdmiralTranscriptPage,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreRoutineSchema, routineInputSchema } from "../../commodore/host/schemas/types.js";
import {
  deriveAdmiralTask,
  isDelegationActive,
  isDelegationHistory,
  isDelegationUnresolved,
  isExistingTaskRef,
  isTaskUnresolved,
  MAX_ADMIRAL_DELEGATION_REQUEST,
  normalizeSourceMessageSeqs,
  normalizeTaskMetadata,
  normalizeTaskMetadataPatch,
  normalizeTaskTitleKey,
  replacedIds,
  supersedeDelegations,
  waveStanding,
  type AdmiralDelegationTaskInput,
  type PersistedAdmiralTask,
  type WaveStanding,
} from "./tasks.js";

/**
 * Admiral 영속 상태 저장소 — `<consoleDataDir>/admiral/` 단일 소유자.
 *
 * ```
 * admiral/state.json         언어·좌표·누적 셈·완료/확인 시각
 * admiral/transcript.jsonl   Admiral 1급 대화 원장 (seq 단조 증가)
 * admiral/tasks.json         태스크·사령관 위임·보고 추적 통합 원장 (단일 원자 저장)
 * admiral/activity.json      우측 활동 레일 최근 사건 목록
 * admiral/routines.json      제독 루틴 목록 (정기/일회성 실행 일정)
 * admiral/plan.json          입안 중인 작전 (`plan.ts`)
 * admiral/approvals.json     사람의 승인을 기다리는 위임 (`approvals.ts`)
 * ```
 */

const STATE_VERSION = 1;
const MAX_TRANSCRIPT_LINES = 2_000;
/** 합친 답 위에 한 줄로 인용하는 사람의 말. */
const MAX_ASKED_TEXT = 200;

export interface AdmiralPersistedState {
  readonly version: 1;
  readonly language: "en" | "ko";
  readonly reportLevel: AdmiralReportLevel;
  readonly coordinates: AdmiralCoordinates | null;
  readonly runTotals: AdmiralRunTotals;
  readonly clearedThrough: number;
  readonly clearedAt?: number;
  readonly lastCompletedAt: number;
  readonly lastAcknowledgedAt: number;
  readonly style?: AdmiralStyle;
  /** 없으면 `ask`. */
  readonly command?: AdmiralCommandMode;
  readonly updatedAt: number;
}

/** 공개 원장과 같은 파일에 저장해 재기동 때 아직 전달하지 않은 변화만 다시 보낸다. */
export interface DelegationTracking {
  readonly attentionSignature?: string;
  readonly milestoneSignature?: string;
  readonly pendingLevel?: AdmiralReportLevel;
  readonly pending?: string;
  /** 보고할 변화가 이 목표들의 멈춤·실패·보관·재개뿐이다. 다른 변화가 섞이면 비운다. */
  readonly pendingShift?: readonly string[];
  readonly reportingTurn?: string;
  readonly outcome?: "completed" | "working" | "blocked" | "failed" | "cancelled" | "reply";
  readonly issue?: string;
  readonly resultSeq?: number;
  readonly pendingTurn?: boolean;
  readonly answeredDuringTurn?: boolean;
  /** 원장에 먼저 적은 위임의 전달. `pending`은 아직 보냈는지 모르고, `failed`는 받는 쪽에 닿지 않았다. 둘 다 감시하지 않는다. */
  readonly delivery?: "pending" | "failed";
  /** 함께 보낸 사람 이미지. 그대로 다시 맡길 때 쓴다. */
  readonly attachmentIds?: readonly string[];
  /** 거뒀지만 그 머신에 아직 알리지 못했다. 다시 이어지면 알린다. */
  readonly withdraw?: true;
  /** 실패하거나 취소되거나 답을 기다리며 멈춘 때의 마지막 대화 번호. 그 뒤에 온 사람 말인지 가린다. */
  readonly stoppedSeq?: number;
}

export interface ScopeExclusion {
  readonly ids: readonly string[];
  /** 제외를 요청한 사람 메시지. 사람 턴이 아니면 생략된다. */
  readonly messageSeq?: number;
}

export interface CreateAdmiralDelegationInput {
  readonly task: AdmiralDelegationTaskInput;
  readonly exclusion?: ScopeExclusion;
  readonly retryOf?: string;
  readonly id?: string;
  readonly targetKind?: "commodore" | "taskforce";
  readonly taskforceId?: string;
  readonly taskforceName?: string;
  readonly taskforceMessageSeq?: number;
  readonly taskforceMentions?: readonly string[];
  readonly taskforceMemberIds?: readonly string[];
  readonly objectives?: AdmiralDelegation["objectives"];
  readonly machine?: AdmiralMachineRef;
  readonly commodoreId: string;
  readonly commodoreAlias: string;
  readonly theaterId?: string;
  readonly theaterLabel?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly request: string;
  readonly fields?: AdmiralDelegationFields;
  readonly status?: AdmiralDelegationStatus;
  readonly needsAttention?: boolean;
  readonly attentionReason?: string;
  readonly summary?: string;
  readonly sourceMessageSeq?: number;
  readonly sourceTurnId?: string;
  readonly transcriptSeq?: number;
  readonly commodoreMessageSeq?: number;
  readonly evidence?: readonly AdmiralDelegationEvidence[];
  readonly attachmentIds?: readonly string[];
}

/** 보내기 전에 원장에 먼저 적는 위임 묶음. */
export interface ClaimDelegationsInput {
  /** `shipId`가 있으면 그 배가 떠나는 위임이다. 기다리는 배에서 빠지는 일과 위임 줄이 한 번의 쓰기다. */
  readonly rows: readonly (Omit<CreateAdmiralDelegationInput, "task" | "exclusion"> & { readonly id: string; readonly shipId?: string | undefined })[];
  readonly exclusion?: ScopeExclusion | undefined;
  readonly target:
    /** 사람이 고른 태스크. 새로 만들거나 보관한 것을 다시 연다. */
    | { readonly task: AdmiralDelegationTaskInput }
    /** 개시한 입안. 태스크 번호는 입안에서 나온다. `ships`는 1진을 포함한 편성 전체다. */
    | { readonly launch: AdmiralTaskMetadata & { readonly id: string; readonly due?: string | undefined; readonly win?: string | undefined; readonly sourceMessageSeqs: readonly number[]; readonly ships: readonly AdmiralPlanShip[] } }
    /** 다음 진. 보관은 풀지 않는다. */
    | { readonly wave: string };
}

export interface StrandedShip {
  readonly ship: AdmiralDelegation;
  readonly results: readonly AdmiralDelegation[];
}

/** 받는 쪽 기록에 남은 자리. */
export type DeliveredTo =
  | { readonly commodoreAlias: string; readonly commodoreMessageSeq: number }
  | { readonly taskforceName: string; readonly taskforceMemberIds: readonly string[]; readonly taskforceMessageSeq: number };

export interface UpdateAdmiralDelegationInput {
  readonly objectives?: AdmiralDelegation["objectives"];
  readonly openAsks?: AdmiralDelegation["openAsks"];
  readonly taskforceName?: string;
  readonly taskforceMemberIds?: readonly string[];
  readonly tracking?: DelegationTracking;
  readonly status?: AdmiralDelegationStatus;
  readonly needsAttention?: boolean;
  readonly attentionReason?: string | null;
  readonly summary?: string;
  readonly latestReply?: string;
  readonly latestReplyAt?: number;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly transcriptSeq?: number;
  readonly lastCheckedSeq?: number;
  readonly evidence?: readonly AdmiralDelegationEvidence[];
}

export interface AppendAdmiralActivityInput {
  readonly kind: AdmiralActivityItem["kind"];
  readonly title: string;
  readonly detail?: string;
  readonly commodoreId?: string;
  readonly commodoreAlias?: string;
  readonly taskforceId?: string;
  readonly delegationId?: string;
  readonly objectiveId?: string;
  readonly objectiveTitle?: string;
  readonly status?: AdmiralDelegationStatus;
  readonly needsAttention?: boolean;
}

const admiralRoutineSchema = commodoreRoutineSchema.extend({ pausedOnPromotion: z.literal(true).optional() });

export interface AdmiralStoreOptions {
  readonly pauseOnStartup?: boolean;
  readonly refreshAskRoutes?: (commodoreId: string) => void;
  /** 원장을 썼다. */
  readonly onLedgerWritten?: () => void;
  readonly consoleDataDir: string;
  readonly now?: () => number;
}

function readJsonSafe<T>(filePath: string, onError?: (file: string) => void): T | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
    if (parsed === null) onError?.(filePath);
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") onError?.(filePath);
    return null;
  }
}

function clipText(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}

function parsePersistedStyle(raw: unknown): AdmiralStyle | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  const hasKnownKey = "tone" in record || "hat" in record || "cape" in record || "trail" in record;
  if (!hasKnownKey) return undefined;
  return sanitizeAdmiralStyle(record, DEFAULT_ADMIRAL_STYLE);
}

export function createAdmiralStore(options: AdmiralStoreOptions) {
  const now = options.now ?? Date.now;
  const dir = path.join(options.consoleDataDir, CONSOLE_DATA_DIRECTORIES.admiral);
  const stateFile = path.join(dir, "state.json");
  const transcriptFile = path.join(dir, "transcript.jsonl");
  const tasksFile = path.join(dir, "tasks.json");
  const activityFile = path.join(dir, "activity.json");
  const routinesFile = path.join(dir, "routines.json");

  fs.mkdirSync(dir, { recursive: true });

  const loadState = (): AdmiralPersistedState => {
    const raw = readJsonSafe<Partial<AdmiralPersistedState>>(stateFile);
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || raw.version !== STATE_VERSION) {
      return {
        version: STATE_VERSION,
        language: "ko",
        reportLevel: ADMIRAL_DEFAULT_REPORT_LEVEL,
        coordinates: null,
        runTotals: EMPTY_ADMIRAL_RUN_TOTALS,
        clearedThrough: 0,
        lastCompletedAt: 0,
        lastAcknowledgedAt: 0,
        updatedAt: now(),
      };
    }
    const style = parsePersistedStyle((raw as Record<string, unknown>).style);
    return {
      version: STATE_VERSION,
      reportLevel: ADMIRAL_REPORT_LEVELS.find((level) => level === raw.reportLevel) ?? ADMIRAL_DEFAULT_REPORT_LEVEL,
      language: raw.language === "en" ? "en" : "ko",
      coordinates: raw.coordinates && typeof raw.coordinates.model === "string" && typeof raw.coordinates.effort === "string"
        ? {
            model: raw.coordinates.model,
            effort: raw.coordinates.effort,
            ...(raw.coordinates.speed === "standard" || raw.coordinates.speed === "fast" || raw.coordinates.speed === "ultrafast"
              ? { speed: raw.coordinates.speed }
              : {}),
          }
        : null,
      runTotals: {
        sessions: typeof raw.runTotals?.sessions === "number" && Number.isFinite(raw.runTotals.sessions) ? raw.runTotals.sessions : 0,
        costUsd: typeof raw.runTotals?.costUsd === "number" && Number.isFinite(raw.runTotals.costUsd) ? raw.runTotals.costUsd : 0,
        actions: typeof raw.runTotals?.actions === "number" && Number.isFinite(raw.runTotals.actions) ? raw.runTotals.actions : 0,
        delegations: typeof raw.runTotals?.delegations === "number" && Number.isFinite(raw.runTotals.delegations) ? raw.runTotals.delegations : 0,
      },
      clearedThrough: typeof raw.clearedThrough === "number" && Number.isInteger(raw.clearedThrough) && raw.clearedThrough >= 0 ? raw.clearedThrough : 0,
      ...(typeof raw.clearedAt === "number" && Number.isFinite(raw.clearedAt) ? { clearedAt: raw.clearedAt } : {}),
      lastCompletedAt: typeof raw.lastCompletedAt === "number" && Number.isFinite(raw.lastCompletedAt) ? raw.lastCompletedAt : 0,
      lastAcknowledgedAt: typeof raw.lastAcknowledgedAt === "number" && Number.isFinite(raw.lastAcknowledgedAt) ? raw.lastAcknowledgedAt : 0,
      ...(style ? { style } : {}),
      ...(raw.command === "full" ? { command: "full" as const } : {}),
      updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now(),
    };
  };

  const loadTranscript = (): AdmiralTranscriptEntry[] => {
    try {
      if (!fs.existsSync(transcriptFile)) return [];
      const lines = fs.readFileSync(transcriptFile, "utf8").split("\n").filter((line) => line.trim().length > 0);
      const parsed: AdmiralTranscriptEntry[] = [];
      for (const line of lines) {
        try {
          const item = JSON.parse(line) as AdmiralTranscriptEntry;
          if (item && typeof item.seq === "number" && typeof item.at === "number" && typeof item.kind === "string") {
            parsed.push(item);
          }
        } catch { /* skip malformed line */ }
      }
      return parsed;
    } catch {
      return [];
    }
  };

  // 승격 중 파일 전체가 깨졌으면 원본을 따로 보관하고 새 원장을 연다. 잘못된 개별 행은 평소대로 건너뛴다.
  const blockedWrites = new Set<string>();
  const preserveBroken = (file: string) => {
    if (options.pauseOnStartup && !setAsideBrokenLedger(file)) blockedWrites.add(file);
  };
  const tracking = new Map<string, DelegationTracking>();
  const loadLedger = (): { tasks: PersistedAdmiralTask[]; delegations: AdmiralDelegation[] } => {
    const raw = readJsonSafe<{
      version?: number;
      tasks?: unknown;
      delegations?: unknown;
      tracking?: Record<string, DelegationTracking>;
    }>(tasksFile, preserveBroken);
    if (!raw || raw.version !== STATE_VERSION || !Array.isArray(raw.tasks) || !Array.isArray(raw.delegations)) {
      if (raw !== null) preserveBroken(tasksFile);
      return { tasks: [], delegations: [] };
    }
    const loadedTasks: PersistedAdmiralTask[] = [];
    const taskIds = new Set<string>();
    for (const item of raw.tasks) {
      if (typeof item !== "object" || item === null) continue;
      const candidate = item as Partial<PersistedAdmiralTask>;
      if (
        typeof candidate.id !== "string"
        || !candidate.id
        || taskIds.has(candidate.id)
        || typeof candidate.title !== "string"
        || typeof candidate.description !== "string"
        || typeof candidate.emoji !== "string"
        || typeof candidate.createdAt !== "number"
        || !Number.isFinite(candidate.createdAt)
        || typeof candidate.updatedAt !== "number"
        || !Number.isFinite(candidate.updatedAt)
      ) {
        continue;
      }
      const meta = normalizeTaskMetadata({
        title: candidate.title,
        description: candidate.description,
        emoji: candidate.emoji,
      });
      if (!meta) continue;
      taskIds.add(candidate.id);
      const upcoming = planShipsSchema.safeParse(candidate.upcoming);
      loadedTasks.push({
        id: candidate.id,
        ...meta,
        sourceMessageSeqs: Array.isArray(candidate.sourceMessageSeqs)
          ? normalizeSourceMessageSeqs(candidate.sourceMessageSeqs)
          : [],
        createdAt: candidate.createdAt,
        updatedAt: candidate.updatedAt,
        ...(typeof candidate.archivedAt === "number" && Number.isFinite(candidate.archivedAt)
          ? { archivedAt: candidate.archivedAt }
          : {}),
        ...(candidate.lastStatus === "closed" || candidate.lastStatus === "completed" || candidate.lastStatus === "cancelled"
          ? { lastStatus: candidate.lastStatus }
          : {}),
        ...(typeof candidate.completedAt === "number" && Number.isFinite(candidate.completedAt)
          ? { completedAt: candidate.completedAt }
          : {}),
        ...(typeof candidate.due === "string" ? { due: candidate.due } : {}),
        ...(typeof candidate.win === "string" ? { win: candidate.win } : {}),
        ...(typeof candidate.wavesPausedAt === "number" ? { wavesPausedAt: candidate.wavesPausedAt } : {}),
        ...(upcoming.success && upcoming.data.length ? { upcoming: upcoming.data } : {}),
        ...(Array.isArray(candidate.passed) ? { passed: candidate.passed.filter((id) => typeof id === "string") } : {}),
        ...(candidate.sailed && typeof candidate.sailed === "object"
          ? { sailed: Object.fromEntries(Object.entries(candidate.sailed).filter(([, wave]) => Number.isInteger(wave))) } : {}),
      });
    }
    const loadedDelegations: AdmiralDelegation[] = [];
    const delegationIds = new Set<string>();
    for (const item of raw.delegations) {
      if (typeof item !== "object" || item === null) continue;
      const candidate = item as Partial<AdmiralDelegation>;
      if (
        typeof candidate.id !== "string"
        || !candidate.id
        || delegationIds.has(candidate.id)
        || typeof candidate.commodoreId !== "string"
        || typeof candidate.taskId !== "string"
        || !taskIds.has(candidate.taskId)
      ) {
        continue;
      }
      delegationIds.add(candidate.id);
      loadedDelegations.push(candidate as AdmiralDelegation);
    }
    for (const [id, saved] of Object.entries(raw.tracking ?? {})) {
      if (delegationIds.has(id) && saved && typeof saved === "object") {
        tracking.set(id, saved);
      }
    }
    return { tasks: loadedTasks, delegations: loadedDelegations };
  };

  const loadActivity = (): AdmiralActivityItem[] => {
    const raw = readJsonSafe<{ version?: number; items?: unknown }>(activityFile);
    if (!raw || raw.version !== STATE_VERSION || !Array.isArray(raw.items)) return [];
    return raw.items.filter(
      (item): item is AdmiralActivityItem =>
        typeof item === "object" && item !== null && typeof (item as AdmiralActivityItem).id === "string" && typeof (item as AdmiralActivityItem).kind === "string",
    );
  };

  const loadRoutines = (): AdmiralRoutine[] => {
    const raw = readJsonSafe<{ version?: number; routines?: unknown }>(routinesFile, preserveBroken);
    if (!raw || raw.version !== STATE_VERSION || !Array.isArray(raw.routines)) {
      if (raw !== null) preserveBroken(routinesFile);
      return [];
    }
    const parsed: AdmiralRoutine[] = [];
    for (const item of raw.routines) {
      const checked = admiralRoutineSchema.safeParse(item);
      if (checked.success) parsed.push(checked.data);
    }
    return parsed.slice(0, MAX_ADMIRAL_ROUTINES);
  };

  let state = loadState();
  let transcript = loadTranscript();
  const imageSeqs = () => new Map(transcript.flatMap((entry) =>
    entry.kind === "message" && entry.images ? [[entry.images.messageId, entry.seq] as const] : []));
  const images = createCommodoreImages(() => dir, { messageSeqs: imageSeqs });
  const pruneImages = () => {
    try { images.prune("admiral", new Set(imageSeqs().keys())); }
    catch { console.warn("[admiral] image cleanup deferred"); }
  };
  let lastSeq = transcript.reduce((max, entry) => Math.max(max, entry.seq), state.clearedThrough);
  const initialLedger = loadLedger();
  let tasks = initialLedger.tasks;
  let delegations: AdmiralDelegation[] = initialLedger.delegations;
  // 이전 버전에서 저장된 대체 대상(완료된 후속 위임이 있는 확인 대기·실패)도 로드 때 이력으로 정리한다.
  const supersede = () => {
    const result = supersedeDelegations(delegations);
    if (!result.superseded.length) return result.superseded;
    delegations = [...result.delegations];
    for (const item of result.superseded) tracking.delete(item.id);
    return result.superseded;
  };
  supersede();
  let cachedTasks: readonly AdmiralTask[] | null = null;
  let activity = loadActivity();
  let routines = loadRoutines();

  const groupDelegationsByTask = (): Map<string, AdmiralDelegation[]> => {
    const grouped = new Map<string, AdmiralDelegation[]>();
    for (const item of delegations) {
      const bucket = grouped.get(item.taskId);
      if (bucket) bucket.push(item);
      else grouped.set(item.taskId, [item]);
    }
    return grouped;
  };

  const persistState = (next: AdmiralPersistedState) => {
    state = next;
    const rawDisk = readJsonSafe<unknown>(stateFile);
    const merged: Record<string, unknown> = (
      typeof rawDisk === "object"
      && rawDisk !== null
      && !Array.isArray(rawDisk)
      && (rawDisk as Record<string, unknown>).version === STATE_VERSION
    )
      ? { ...(rawDisk as Record<string, unknown>), ...state }
      : { ...state };
    writeFileAtomic(stateFile, JSON.stringify(merged, null, 2));
  };

  const persistLedger = (exclusion?: ScopeExclusion) => {
    if (blockedWrites.has(tasksFile)) throw new Error("admiral_ledger_unreadable");
    cachedTasks = null;
    const at = now();
    if (delegations.length > MAX_ADMIRAL_DELEGATIONS) {
      const ownedByTask = groupDelegationsByTask();
      // 부분 위임만 삭제하면 태스크의 실제 상태·결과가 왜곡되므로 태스크 단위로만 위임을 정리한다.
      // 태스크 자체의 제목·설명·종결 요약은 검색 기록 유지를 위해 삭제하지 않는다.
      const removableTaskCandidates: {
        readonly record: PersistedAdmiralTask;
        readonly view: AdmiralTask;
        readonly items: readonly AdmiralDelegation[];
      }[] = [];
      for (const record of tasks) {
        const items = ownedByTask.get(record.id);
        if (!items?.length) continue;
        const view = deriveAdmiralTask(record, items);
        if (isTaskUnresolved(view)) continue;
        if (items.some((item) => tracking.get(item.id)?.pending || isDelegationUnresolved(item))) continue;
        if (isTaskVisibleByDefault(view, at)) continue;
        if (view.completedAt !== undefined && at - view.completedAt < ADMIRAL_TASK_RECENT_MS) continue;
        if (items.some((item) => at - (item.completedAt ?? item.updatedAt) < ADMIRAL_TASK_RECENT_MS)) continue;
        removableTaskCandidates.push({ record, view, items });
      }
      removableTaskCandidates.sort((a, b) => {
        const archivedA = a.record.archivedAt !== undefined ? 1 : 0;
        const archivedB = b.record.archivedAt !== undefined ? 1 : 0;
        if (archivedA !== archivedB) return archivedB - archivedA;
        const settledA = a.view.completedAt ?? a.view.updatedAt;
        const settledB = b.view.completedAt ?? b.view.updatedAt;
        return settledA - settledB || a.record.createdAt - b.record.createdAt;
      });

      const prunedTaskViews = new Map<string, AdmiralTask>();
      const expiredDelegationIds = new Set<string>();
      let remainingDelegations = delegations.length;
      for (const candidate of removableTaskCandidates) {
        if (remainingDelegations <= MAX_ADMIRAL_DELEGATIONS) break;
        prunedTaskViews.set(candidate.record.id, candidate.view);
        for (const item of candidate.items) {
          expiredDelegationIds.add(item.id);
        }
        remainingDelegations -= candidate.items.length;
      }

      if (expiredDelegationIds.size > 0) {
        tasks = tasks.map((record) => {
          const view = prunedTaskViews.get(record.id);
          if (!view) return record;
          return {
            ...record,
            sourceMessageSeqs: view.sourceMessageSeqs,
            lastStatus: view.status,
            ...(view.completedAt !== undefined ? { completedAt: view.completedAt } : {}),
          };
        });
        delegations = delegations.filter((item) => !expiredDelegationIds.has(item.id));
        for (const id of expiredDelegationIds) tracking.delete(id);
      }
    }
    writeFileAtomic(
      tasksFile,
      JSON.stringify({ version: STATE_VERSION, tasks, delegations, tracking: Object.fromEntries(tracking) }, null, 2),
    );
    // 제외는 실행을 멈추지 않는다. 질문 변경 방송이 원장을 다시 읽으므로 같은 쓰기의 새 위임 전달까지 마친 뒤 갱신한다.
    if (exclusion) {
      const owners = new Set(delegations.filter((row) => exclusion.ids.includes(row.id) && row.targetKind !== "taskforce").map((row) => row.commodoreId));
      queueMicrotask(() => { for (const id of owners) options.refreshAskRoutes?.(id); });
    }
    options.onLedgerWritten?.();
  };

  // 미완료 위임을 태스크 범위에서 뺀다. 실행은 취소하지 않고 이력은 남기며, 같은 쓰기에서 주의·질문·미전달 알림을 해제한다.
  const excludeDelegations = (taskId: string, exclusion: ScopeExclusion, at: number) => {
    const ids = new Set(exclusion.ids);
    const { messageSeq } = exclusion;
    if (messageSeq !== undefined
      && !transcript.some((entry) => entry.kind === "message" && entry.seq === messageSeq && entry.seq > state.clearedThrough)) {
      throw new Error("invalid_scope_change");
    }
    const rows = delegations.filter((item) => ids.has(item.id));
    if (!ids.size || rows.length !== ids.size || rows.some((item) => item.taskId !== taskId || isDelegationHistory(item)
      || item.status === "completed" || item.status === "cancelled")) {
      throw new Error("invalid_scope_change");
    }
    delegations = delegations.map((item) => {
      if (!ids.has(item.id)) return item;
      tracking.delete(item.id);
      const { openAsks: _asks, ...rest } = item;
      return { ...rest, excludedAt: at, ...(messageSeq !== undefined ? { excludedByMessageSeq: messageSeq } : {}), needsAttention: false, updatedAt: at };
    });
  };

  /** 끝나지 않은 위임을 닫고 추적을 비워 감시가 되살리지 못하게 한다. 쓰기는 부른 쪽이 한다. 닫은 위임의 앞 모습을 돌려준다. */
  const closeDelegations = (match: (item: AdmiralDelegation) => boolean, at: number): readonly AdmiralDelegation[] => {
    const closing = delegations.filter((item) => match(item) && !isDelegationHistory(item) && item.status !== "completed"
      && (item.status !== "cancelled" || tracking.get(item.id)?.outcome === "cancelled"));
    const ids = new Set(closing.map((item) => item.id));
    delegations = delegations.map((item) => {
      if (!ids.has(item.id)) return item;
      const posted = item.targetKind === "taskforce" && tracking.get(item.id)?.delivery === undefined;
      const { openAsks: _asks, attentionReason, ...rest } = item;
      // 멈춘 이유는 지우지 않고 이력에 남긴다.
      const evidence = item.status === "failed" && attentionReason
        ? { evidence: [...(item.evidence ?? []), { kind: "note" as const, label: attentionReason }] } : {};
      const { attachmentIds } = tracking.get(item.id) ?? {};
      tracking.set(item.id, { ...(attachmentIds ? { attachmentIds } : {}), stoppedSeq: lastSeq });
      return {
        ...rest, ...evidence, openAsks: [], needsAttention: false, updatedAt: at,
        ...(posted ? { excludedAt: at } : { status: "cancelled" as const, completedAt: at }),
      };
    });
    return closing;
  };

  /**
   * 배를 떠나보낸다(배 번호 → 위임 번호). 기다리는 배가 아니면 거절하므로, 저절로든 단추든 말이든 같은 배는 한 번만 나간다.
   * 다음 진이 모두 떠났으면 멈춰 있는 앞 진은 뒤의 진도 기다리지 않는다. 그 위임의 상태와 질문은 그대로 둔다.
   */
  const sail = (record: PersistedAdmiralTask, boarding: ReadonlyMap<string, string>): PersistedAdmiralTask => {
    const { upcoming: waiting = [], wavesPausedAt, ...rest } = record;
    const leaving = waiting.filter((ship) => boarding.has(ship.id));
    if (leaving.length !== boarding.size) throw new AdmiralRefusal("ship_not_waiting");
    const upcoming = waiting.filter((ship) => !boarding.has(ship.id));
    const next = Math.min(...waiting.map((ship) => ship.wave));
    const stillWaiting = upcoming.some((ship) => ship.wave === next);
    const passing = stillWaiting ? []
      : waveStanding(record, delegations.filter((item) => item.taskId === record.id))!.stuck.map((item) => item.id);
    return {
      ...rest, ...(upcoming.length ? { upcoming } : {}),
      ...(stillWaiting && wavesPausedAt !== undefined ? { wavesPausedAt } : {}),
      ...(passing.length ? { passed: [...new Set([...(record.passed ?? []), ...passing])] } : {}),
      sailed: { ...record.sailed, ...Object.fromEntries(leaving.map((ship) => [boarding.get(ship.id)!, ship.wave])) },
    };
  };

  const insertDelegation = (input: CreateAdmiralDelegationInput, at: number, keepArchived = false): AdmiralDelegation => {
    const id = input.id ?? randomUUID();
    if (delegations.some((item) => item.id === id)) {
      throw new Error("duplicate_delegation");
    }
    const priorRetry = input.retryOf ? delegations.find((item) => item.id === input.retryOf) : undefined;
    if (input.retryOf && !priorRetry) {
      throw new Error("invalid_retry");
    }

    let taskId: string;
    if (isExistingTaskRef(input.task)) {
      const refId = input.task.id;
      const existingIndex = tasks.findIndex((item) => item.id === refId);
      if (existingIndex === -1) throw new Error("unknown_task");
      if (priorRetry && priorRetry.taskId !== refId) throw new Error("invalid_retry");
      if (input.exclusion) excludeDelegations(refId, input.exclusion, at);
      const existing = tasks[existingIndex]!;
      const { archivedAt, lastStatus: _dropStatus, completedAt: _dropCompleted, ...rest } = existing;
      // 다시 맡긴 배는 같은 진에 남는다.
      const wave = priorRetry && existing.sailed?.[priorRetry.id];
      tasks[existingIndex] = {
        ...rest,
        ...(wave !== undefined ? { sailed: { ...existing.sailed, [id]: wave } } : {}),
        ...(keepArchived && archivedAt !== undefined ? { archivedAt } : {}),
        ...normalizeTaskMetadataPatch(input.task),
        sourceMessageSeqs: normalizeSourceMessageSeqs([...existing.sourceMessageSeqs, input.sourceMessageSeq]),
        updatedAt: at,
      };
      taskId = existing.id;
    } else {
      if (priorRetry) throw new Error("invalid_retry");
      const meta = normalizeTaskMetadata(input.task);
      if (!meta) throw new Error("invalid_task");
      const matchedIndex = input.sourceMessageSeq !== undefined
        ? tasks.findIndex(
          (item) => item.sourceMessageSeqs.includes(input.sourceMessageSeq!)
            && normalizeTaskTitleKey(item.title) === normalizeTaskTitleKey(meta.title),
        )
        : -1;
      if (matchedIndex !== -1) {
        const existing = tasks[matchedIndex]!;
        const { archivedAt: _unarchive, lastStatus: _dropStatus, completedAt: _dropCompleted, ...rest } = existing;
        tasks[matchedIndex] = {
          ...rest,
          sourceMessageSeqs: normalizeSourceMessageSeqs([...existing.sourceMessageSeqs, input.sourceMessageSeq]),
          updatedAt: at,
        };
        taskId = existing.id;
      } else {
        const createdTask: PersistedAdmiralTask = {
          id: `task_${randomUUID()}`,
          ...meta,
          sourceMessageSeqs: normalizeSourceMessageSeqs([input.sourceMessageSeq]),
          createdAt: at,
          updatedAt: at,
        };
        tasks.push(createdTask);
        taskId = createdTask.id;
      }
    }

    const delegation: AdmiralDelegation = {
      id,
      taskId,
      ...(input.targetKind ? { targetKind: input.targetKind } : {}),
      ...(input.taskforceId ? { taskforceId: input.taskforceId } : {}),
      ...(input.taskforceName ? { taskforceName: input.taskforceName } : {}),
      ...(input.taskforceMessageSeq !== undefined ? { taskforceMessageSeq: input.taskforceMessageSeq } : {}),
      ...(input.taskforceMentions?.length ? { taskforceMentions: input.taskforceMentions } : {}),
      ...(input.taskforceMemberIds?.length ? { taskforceMemberIds: input.taskforceMemberIds } : {}),
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
      ...(input.objectives ? { objectives: input.objectives } : {}),
      ...(input.machine ? { machine: input.machine } : {}),
      commodoreId: input.commodoreId,
      commodoreAlias: input.commodoreAlias,
      ...(input.theaterId ? { theaterId: input.theaterId } : {}),
      ...(input.theaterLabel ? { theaterLabel: input.theaterLabel } : {}),
      ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}),
      ...(input.objectiveTitle ? { objectiveTitle: input.objectiveTitle } : {}),
      request: clipText(input.request, MAX_ADMIRAL_DELEGATION_REQUEST),
      ...(input.fields ? { fields: input.fields } : {}),
      status: input.status ?? "working",
      needsAttention: input.needsAttention ?? false,
      ...(input.attentionReason ? { attentionReason: clipText(input.attentionReason, 240) } : {}),
      ...(input.summary ? { summary: clipText(input.summary, 1_000) } : {}),
      ...(input.evidence?.length ? { evidence: input.evidence } : {}),
      ...(input.sourceMessageSeq !== undefined ? { sourceMessageSeq: input.sourceMessageSeq } : {}),
      ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
      ...(input.transcriptSeq !== undefined ? { transcriptSeq: input.transcriptSeq } : {}),
      ...(input.commodoreMessageSeq !== undefined
        ? { commodoreMessageSeq: input.commodoreMessageSeq, lastCheckedSeq: input.commodoreMessageSeq }
        : input.taskforceMessageSeq !== undefined
          ? { lastCheckedSeq: input.taskforceMessageSeq }
          : {}),
      createdAt: at,
      updatedAt: at,
    };
    delegations.push(delegation);
    if (input.attachmentIds?.length) tracking.set(delegation.id, { attachmentIds: input.attachmentIds });
    return delegation;
  };

  const routeOf = (item: AdmiralDelegation): DelegationRouteRow => ({
    id: item.id, commodoreId: item.commodoreId, taskId: item.taskId, objectiveIds: item.objectives?.map((row) => row.objectiveId) ?? [],
    live: item.targetKind !== "taskforce" && isDelegationActive(item) && !tracking.get(item.id)?.delivery,
  });

  /** 막혔다고 보고하고 턴을 마친 1:1 위임. 열린 질문도 도는 턴도 없어, 누가 다시 부를 때까지 스스로 이어지지 않는다. */
  const isResting = (item: AdmiralDelegation): boolean => {
    const saved = tracking.get(item.id);
    return item.status === "waiting_input" && item.targetKind !== "taskforce" && !isDelegationHistory(item)
      && !item.openAsks?.length && saved?.outcome === "blocked" && !saved.pendingTurn;
  };

  const persistDelegations = (count: number, at: number, exclusion?: ScopeExclusion) => {
    persistLedger(exclusion);
    persistState({
      ...state,
      runTotals: { ...state.runTotals, delegations: state.runTotals.delegations + count },
      updatedAt: at,
    });
  };

  const persistActivity = () => {
    if (activity.length > MAX_ADMIRAL_ACTIVITY) {
      activity = activity.slice(-MAX_ADMIRAL_ACTIVITY);
    }
    writeFileAtomic(activityFile, JSON.stringify({ version: STATE_VERSION, items: activity }, null, 2));
  };

  const persistRoutines = () => {
    if (blockedWrites.has(routinesFile)) throw new Error("admiral_routines_unreadable");
    if (routines.length > MAX_ADMIRAL_ROUTINES) {
      routines = routines.slice(0, MAX_ADMIRAL_ROUTINES);
    }
    writeFileAtomic(routinesFile, JSON.stringify({ version: STATE_VERSION, routines }, null, 2));
  };

  const rewriteTranscript = (entries: AdmiralTranscriptEntry[]) => {
    const content = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    writeFileAtomic(transcriptFile, content);
  };

  return {
    dataDir: dir,
    images,
    pauseAutomaticWork(): boolean {
      if (routines.some((row) => row.enabled)) {
        routines = routines.map((row) => row.enabled
          ? { ...row, enabled: false, pausedBy: "person", pausedOnPromotion: true } : row);
        persistRoutines();
      }
      if (tasks.some((row) => row.upcoming?.length && row.wavesPausedAt === undefined)) {
        const at = now();
        tasks = tasks.map((row) => row.upcoming?.length && row.wavesPausedAt === undefined
          ? { ...row, wavesPausedAt: at } : row);
        persistLedger();
      }
      return blockedWrites.size === 0;
    },
    readState: (): AdmiralPersistedState => state,
    readStyle(): AdmiralStyleResponse {
      return {
        style: state.style ?? DEFAULT_ADMIRAL_STYLE,
        persisted: state.style !== undefined,
        updatedAt: state.updatedAt,
      };
    },
    setStyle(
      patch: AdmiralStylePatch,
      options?: { readonly ifUnset?: boolean },
    ): { readonly response: AdmiralStyleResponse; readonly changed: boolean } {
      if (options?.ifUnset && state.style !== undefined) {
        return {
          response: { style: state.style, persisted: true, updatedAt: state.updatedAt },
          changed: false,
        };
      }
      const base = state.style ?? DEFAULT_ADMIRAL_STYLE;
      const nextStyle = sanitizeAdmiralStyle({ ...base, ...patch }, base);
      const alreadyPersisted = state.style !== undefined;
      if (alreadyPersisted && areAdmiralStylesEqual(base, nextStyle)) {
        return {
          response: { style: state.style!, persisted: true, updatedAt: state.updatedAt },
          changed: false,
        };
      }
      const at = now();
      persistState({ ...state, style: nextStyle, updatedAt: at });
      return {
        response: { style: nextStyle, persisted: true, updatedAt: at },
        changed: true,
      };
    },
    setLanguage(language: "en" | "ko"): AdmiralPersistedState {
      if (state.language === language) return state;
      persistState({ ...state, language, updatedAt: now() });
      return state;
    },
    setReportLevel(reportLevel: AdmiralReportLevel) {
      if (state.reportLevel === reportLevel) return;
      persistState({ ...state, reportLevel, updatedAt: now() });
      // 이미 모아 둔 보고도 낮춘 수준을 즉시 따른다.
      const suppressed = this.pendingReports().filter(({ delegation }) => {
        const level = tracking.get(delegation.id)?.pendingLevel
          ?? (delegation.needsAttention ? "attention_only" : delegation.completedAt ? "outcomes" : "milestones");
        return ADMIRAL_REPORT_LEVELS.indexOf(level) > ADMIRAL_REPORT_LEVELS.indexOf(reportLevel);
      });
      if (suppressed.length) this.markReporting(suppressed);
    },
    setCoordinates(coordinates: AdmiralCoordinates | null): AdmiralPersistedState {
      persistState({ ...state, coordinates, updatedAt: now() });
      return state;
    },
    setCommand(command: AdmiralCommandMode): void {
      if ((state.command ?? "ask") !== command) persistState({ ...state, command, updatedAt: now() });
    },
    addRunTotals(delta: Partial<AdmiralRunTotals>): AdmiralPersistedState {
      persistState({
        ...state,
        runTotals: {
          sessions: state.runTotals.sessions + (delta.sessions ?? 0),
          costUsd: state.runTotals.costUsd + (delta.costUsd ?? 0),
          actions: state.runTotals.actions + (delta.actions ?? 0),
          delegations: state.runTotals.delegations + (delta.delegations ?? 0),
        },
        updatedAt: now(),
      });
      return state;
    },
    markCompleted(at = now()): AdmiralPersistedState {
      persistState({ ...state, lastCompletedAt: Math.max(state.lastCompletedAt, at), updatedAt: at });
      return state;
    },
    markAcknowledged(at = now()): AdmiralPersistedState {
      persistState({ ...state, lastAcknowledgedAt: Math.max(state.lastAcknowledgedAt, at), updatedAt: at });
      return state;
    },
    transcriptAppend(input: AdmiralTranscriptInput, onCompact?: (retainedFromSeq: number) => void): AdmiralTranscriptEntry {
      const seq = ++lastSeq;
      const at = now();
      const entry: AdmiralTranscriptEntry = (() => {
        switch (input.kind) {
          case "message":
            return {
              seq, at, kind: "message", text: clipText(input.text, MAX_ADMIRAL_TRANSCRIPT_TEXT),
              ...(input.planId ? { planId: input.planId } : {}),
              ...(input.images ? { images: input.images } : {}),
              ...(input.references?.length ? { references: input.references } : {}),
              ...(input.reportRef ? { reportRef: input.reportRef } : {}),
              ...(input.turnId ? { turnId: input.turnId } : {}),
            };
          case "text":
            return { seq, at, kind: "text", ...(input.planId ? { planId: input.planId } : {}), ...(input.messageSeq !== undefined ? { messageSeq: input.messageSeq } : {}), ...(input.answer ? { answer: input.answer } : {}), ...(input.launched ? { launched: true as const } : {}), ...(input.launch ? { launch: input.launch } : {}), ...(input.reportDelegationIds ? { reportDelegationIds: input.reportDelegationIds } : {}), ...(input.report ? { report: input.report } : {}), text: clipText(input.text, MAX_ADMIRAL_TRANSCRIPT_TEXT), ...(input.turnId ? { turnId: input.turnId } : {}) };
          case "question": {
            const { questionId, commodoreId, commodoreAlias, question, messageSeq, joined, retryOf, turnId } = input;
            return { seq, at, kind: "question", questionId, commodoreId, commodoreAlias, question, messageSeq, ...(joined ? { joined } : {}), ...(retryOf ? { retryOf } : {}), ...(turnId ? { turnId } : {}) };
          }
          case "thinking":
            return { seq, at, kind: "thinking", text: clipText(input.text, MAX_ADMIRAL_TRANSCRIPT_TEXT), ...(input.turnId ? { turnId: input.turnId } : {}) };
          case "tool":
            return { seq, at, kind: "tool", name: input.name, ...(input.detail ? { detail: clipText(input.detail, 400) } : {}), ...(input.ok !== undefined ? { ok: input.ok } : {}), ...(input.error ? { error: input.error } : {}), ...(input.toolUseId ? { toolUseId: input.toolUseId } : {}), ...(input.turnId ? { turnId: input.turnId } : {}) };
          case "delegation":
            return { seq, at, kind: "delegation", delegationId: input.delegationId, commodoreId: input.commodoreId, commodoreAlias: input.commodoreAlias, ...(input.taskforceId ? { taskforceId: input.taskforceId } : {}), status: input.status, summary: clipText(input.summary, 600), ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}), ...(input.turnId ? { turnId: input.turnId } : {}) };
          case "result":
            return { seq, at, kind: "result", outcome: input.outcome, ...(input.error ? { error: input.error } : {}), ...(input.detail ? { detail: clipText(input.detail, 400) } : {}), ...(input.costUsd !== undefined ? { costUsd: input.costUsd } : {}), ...(input.inputTokens !== undefined ? { inputTokens: input.inputTokens } : {}), ...(input.outputTokens !== undefined ? { outputTokens: input.outputTokens } : {}), ...(input.undelivered ? { undelivered: input.undelivered } : {}), ...(input.turnId ? { turnId: input.turnId } : {}) };
          case "clear":
            return { seq, at, kind: "clear" };
        }
      })();
      if (transcript.length >= MAX_TRANSCRIPT_LINES) {
        const kept = [...transcript, entry].slice(-Math.floor(MAX_TRANSCRIPT_LINES / 2));
        rewriteTranscript(kept);
        transcript = kept;
        pruneImages();
        onCompact?.(kept[0]!.seq);
      } else {
        fs.mkdirSync(dir, { recursive: true });
        fs.appendFileSync(transcriptFile, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
        transcript.push(entry);
      }
      return entry;
    },
    /** 마지막 대화 번호. 이보다 큰 번호의 말은 지금부터 온 것이다. */
    transcriptSeq: (): number => lastSeq,
    /** 지금 대화에 남아 있는 사람 메시지. 지운 대화의 번호는 근거로 쓰지 않는다. */
    personMessage(seq: number | undefined): { readonly seq: number; readonly at: number } | null {
      if (seq === undefined || seq <= state.clearedThrough) return null;
      return transcript.find((entry) => entry.kind === "message" && entry.seq === seq) ?? null;
    },
    lastPersonMessage: (): number | undefined => transcript.findLast((entry) => entry.kind === "message")?.seq,
    /** 합친 답이 풀어 주는 사람의 말과, 같은 말에 앞서 쓴 합친 답. 지운 대화의 말은 싣지 않는다. */
    answerContext(messageSeqs: readonly number[]) {
      const wanted = new Set(messageSeqs);
      const live = transcript.filter((entry) => entry.seq > state.clearedThrough);
      // 앞선 합친 답이 함께 풀어 준 말도 새 답이 이어받는다.
      for (const entry of live) if (entry.kind === "text" && entry.answer?.asked.some(({ seq }) => wanted.has(seq))) for (const { seq } of entry.answer.asked) wanted.add(seq);
      const asked = live.flatMap((entry) => entry.kind === "message" && wanted.has(entry.seq) ? [{ seq: entry.seq, text: clipText(referencePlainText(entry.text, entry.references?.map(({ id, title }) => ({ id, label: title }))), MAX_ASKED_TEXT) }] : []);
      const earlier = live.flatMap((entry) => entry.kind === "text" && (entry.messageSeq !== undefined && wanted.has(entry.messageSeq) || entry.answer?.asked.some(({ seq }) => wanted.has(seq))) ? [entry] : []);
      return { asked, earlier };
    },
    /** 이 목표들을 모두 실은 마지막 보고. 그 뒤에 다른 말이 없었으면 `latest`다. */
    lastReportOf(delegationId: string, objectiveIds: readonly string[]): { readonly latest: boolean } | null {
      const at = transcript.findLastIndex((entry) => entry.kind === "text" && entry.seq > state.clearedThrough
        && !!entry.report?.rows.some((row) => row.delegationId === delegationId && objectiveIds.every((id) => row.objectives.some((item) => item.objectiveId === id))));
      if (at < 0) return null;
      return { latest: !transcript.slice(at + 1).some((entry) => (entry.kind === "message" || entry.kind === "delegation" || entry.kind === "text") && !("planId" in entry && entry.planId)) };
    },
    /** 화면에 불러온 범위나 작전 원장의 보존 기간과 무관하게 그때 고른 보고 한 건만 읽는다. */
    reportText({ seq, delegationId }: AdmiralReportRef): string | null {
      if (!Number.isSafeInteger(seq) || seq <= state.clearedThrough || seq > lastSeq) return null;
      const entry = transcript.findLast((row) => row.seq === seq);
      if (entry?.kind !== "text" || entry.planId !== undefined || entry.launched
        || !Array.isArray(entry.reportDelegationIds) || !entry.reportDelegationIds.includes(delegationId)
        || typeof entry.text !== "string" || !entry.text.trim()) return null;
      return entry.text;
    },
    transcriptRead(query?: { readonly limit?: number; readonly before?: number; readonly taskId?: string; readonly reportsOnly?: boolean }): AdmiralTranscriptPage {
      const limit = Math.min(Math.max(query?.limit ?? 50, 1), MAX_ADMIRAL_TRANSCRIPT_PAGE);
      const sources = query?.taskId ? new Set(this.getTask(query.taskId)?.sourceMessageSeqs) : null;
      const visible = transcript.filter((entry) => entry.seq > state.clearedThrough
        && (query?.before === undefined || entry.seq < query.before)
        && (!query?.reportsOnly || (entry.kind === "text" && entry.reportDelegationIds?.length))
        && (!sources || (entry.kind === "message" && sources.has(entry.seq))));
      const hasMore = visible.length > limit;
      const entries = hasMore ? visible.slice(-limit) : visible;
      return { entries, hasMore, clearedThrough: state.clearedThrough };
    },
    /**
     * 위임에 실을 사람 이미지 — 지금 기록(마지막 clear 뒤)의 사람 메시지에 붙었고 보존 사본이 읽히는 것만.
     * 하나라도 아니면 null이다. 사령관 답·TaskForce·자동 보고에는 이 기록의 사람 메시지 ID가 없다.
     */
    personImages(attachmentIds: readonly string[]): readonly NonNullable<ReturnType<typeof images.read>>[] | null {
      const found: NonNullable<ReturnType<typeof images.read>>[] = [];
      for (const id of attachmentIds) {
        const owner = transcript.findLast((entry) => entry.kind === "message" && entry.seq > state.clearedThrough && entry.images?.attachmentIds.includes(id) === true);
        const messageId = owner?.kind === "message" ? owner.images?.messageId : undefined;
        const image = messageId ? images.read("admiral", messageId, id) : null;
        if (!image) return null;
        found.push(image);
      }
      return found;
    },
    transcriptClear(): { readonly clearedThrough: number; readonly state: AdmiralPersistedState } {
      const clearedThrough = ++lastSeq;
      writeFileAtomic(transcriptFile, "");
      transcript = [];
      pruneImages();
      const at = now();
      persistState({
        ...state,
        clearedThrough,
        clearedAt: at,
        lastAcknowledgedAt: Math.max(state.lastAcknowledgedAt, at),
        updatedAt: at,
      });
      return { clearedThrough, state };
    },
    tracking(id: string): DelegationTracking {
      return tracking.get(id) ?? {};
    },
    /** 같은 제독 턴에서 실제로 보낸 위임끼리만 기다린다. 시각이나 사령관 이름으로 추측하지 않는다. */
    hasPendingPeer(batch: readonly { delegation: AdmiralDelegation }[]): boolean {
      const pending = new Set(batch.map(({ delegation }) => delegation.id));
      const turns = new Set(batch.map(({ delegation }) => delegation.sourceTurnId));
      return delegations.some((item) => item.sourceTurnId && turns.has(item.sourceTurnId)
        && !pending.has(item.id) && (item.status === "queued" || item.status === "working"));
    },
    pendingReports() {
      return delegations.flatMap((delegation) => {
        const saved = tracking.get(delegation.id);
        if (!saved?.pending) return [];
        return [{ delegation, token: saved.pending }];
      });
    },
    markReporting(batch: readonly { delegation: AdmiralDelegation; token: string }[], turnId?: string) {
      for (const { delegation, token } of batch) {
        const saved = tracking.get(delegation.id);
        if (saved?.pending !== token) continue;
        const { pending, pendingLevel, pendingShift, reportingTurn: _previous, ...rest } = saved;
        tracking.set(delegation.id, turnId ? { ...rest, pending, pendingLevel, ...(pendingShift ? { pendingShift } : {}), reportingTurn: turnId } : rest);
      }
      persistLedger();
    },
    recoverReports() {
      const delivered = new Set(transcript.flatMap((entry) => entry.kind === "text" && entry.reportDelegationIds && entry.turnId ? [entry.turnId] : []));
      const recovered = this.pendingReports().filter(({ delegation }) => delivered.has(tracking.get(delegation.id)?.reportingTurn ?? ""));
      if (recovered.length) this.markReporting(recovered);
    },
    validateTaskInput(task: AdmiralDelegationTaskInput): { readonly ok: true } | { readonly ok: false; readonly error: "unknown_task" | "invalid_task" } {
      if (isExistingTaskRef(task)) {
        if (task.emoji !== undefined && !normalizeTaskMetadataPatch({ emoji: task.emoji })) {
          return { ok: false, error: "invalid_task" };
        }
        const refId = task.id;
        return tasks.some((item) => item.id === refId)
          ? { ok: true }
          : { ok: false, error: "unknown_task" };
      }
      return normalizeTaskMetadata(task) ? { ok: true } : { ok: false, error: "invalid_task" };
    },
    listTasks(): readonly AdmiralTask[] {
      if (cachedTasks) return cachedTasks;
      const ownedByTask = groupDelegationsByTask();
      cachedTasks = tasks
        .map((record) => deriveAdmiralTask(record, ownedByTask.get(record.id) ?? []))
        .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
      return cachedTasks;
    },
    getTask(taskId: string): AdmiralTask | null {
      const record = tasks.find((item) => item.id === taskId);
      return record ? deriveAdmiralTask(record, delegations) : null;
    },
    updateTask(taskId: string, patch: Partial<AdmiralTaskMetadata>, exclusion?: ScopeExclusion): AdmiralTask {
      const index = tasks.findIndex((item) => item.id === taskId);
      if (index === -1) throw new Error("unknown_task");
      const normalized = normalizeTaskMetadataPatch(patch);
      if (!normalized && (!exclusion || Object.keys(patch).length)) throw new Error("invalid_task");
      const at = now();
      if (exclusion) excludeDelegations(taskId, exclusion, at);
      const updated: PersistedAdmiralTask = {
        ...tasks[index]!,
        ...normalized,
        updatedAt: at,
      };
      tasks[index] = updated;
      persistLedger(exclusion);
      return deriveAdmiralTask(updated, delegations);
    },
    archiveTask(taskId: string, archived: boolean): AdmiralTask {
      const index = tasks.findIndex((item) => item.id === taskId);
      if (index === -1) throw new Error("unknown_task");
      // 어떤 상태든 보관할 수 있다. 실행은 계속되고, 명시적 복원이나 같은 태스크로 새로 맡길 때만 다시 보인다.
      const current = tasks[index]!;
      const at = now();
      const { archivedAt: _drop, ...rest } = current;
      const updated: PersistedAdmiralTask = archived
        ? { ...rest, archivedAt: current.archivedAt ?? at, updatedAt: at }
        : { ...rest, updatedAt: at };
      tasks[index] = updated;
      persistLedger();
      return deriveAdmiralTask(updated, delegations);
    },
    mergeTasks(
      targetTaskId: string,
      sourceTaskIds: readonly string[],
      patch?: Partial<AdmiralTaskMetadata>,
    ): AdmiralTask {
      const uniqueSources = [...new Set(sourceTaskIds)].filter((id) => id !== targetTaskId);
      if (uniqueSources.length === 0) throw new Error("invalid_task_merge");
      const targetIndex = tasks.findIndex((item) => item.id === targetTaskId);
      if (targetIndex === -1) throw new Error("unknown_task");
      const sourceSet = new Set(uniqueSources);
      const sourceRecords = tasks.filter((item) => sourceSet.has(item.id));
      if (sourceRecords.length !== uniqueSources.length) throw new Error("unknown_task");
      // 떠날 진은 앞 진의 위임으로 순서를 정한다. 섞이거나 나뉘면 그 순서를 잃는다.
      if ([tasks[targetIndex]!, ...sourceRecords].some((record) => record.upcoming?.length)) throw new AdmiralRefusal("waves_remaining");
      const normalizedPatch = patch !== undefined ? normalizeTaskMetadataPatch(patch) : undefined;
      if (patch !== undefined && !normalizedPatch) throw new Error("invalid_task");

      const at = now();
      // 보관하지 않은 원본의 미해결 작업을 보관된 대상에 합쳐 숨기지 않는다.
      const revealsWork = sourceRecords.some((record) => record.archivedAt === undefined
        && isTaskUnresolved(deriveAdmiralTask(record, delegations)));
      delegations = delegations.map((item) => (
        sourceSet.has(item.taskId) ? { ...item, taskId: targetTaskId } : item
      ));
      supersede();
      const targetCurrent = tasks[targetIndex]!;
      const mergedSeqs = normalizeSourceMessageSeqs([
        ...targetCurrent.sourceMessageSeqs,
        ...sourceRecords.flatMap((record) => record.sourceMessageSeqs),
        ...delegations.filter((item) => item.taskId === targetTaskId).map((item) => item.sourceMessageSeq),
      ]);
      const { archivedAt: currentArchivedAt, lastStatus: _dropStatus, completedAt: _dropCompleted, ...targetRest } = targetCurrent;
      const candidate: PersistedAdmiralTask = {
        ...targetRest,
        ...(normalizedPatch ?? {}),
        sourceMessageSeqs: mergedSeqs,
        updatedAt: at,
        ...(currentArchivedAt !== undefined ? { archivedAt: currentArchivedAt } : {}),
      };
      const nextTarget: PersistedAdmiralTask = revealsWork && candidate.archivedAt !== undefined
        ? (({ archivedAt: _clear, ...clean }) => clean)(candidate)
        : candidate;
      tasks = tasks
        .filter((record) => !sourceSet.has(record.id))
        .map((record) => (record.id === targetTaskId ? nextTarget : record));
      persistLedger();
      return deriveAdmiralTask(nextTarget, delegations);
    },
    splitTask(
      sourceTaskId: string,
      delegationIds: readonly string[],
      nextTask: AdmiralTaskMetadata,
    ): { readonly source: AdmiralTask; readonly created: AdmiralTask } {
      const sourceIndex = tasks.findIndex((item) => item.id === sourceTaskId);
      if (sourceIndex === -1) throw new Error("unknown_task");
      const meta = normalizeTaskMetadata(nextTask);
      if (!meta) throw new Error("invalid_task");
      if (tasks[sourceIndex]!.upcoming?.length) throw new AdmiralRefusal("waves_remaining");

      const moveSet = new Set(delegationIds);
      const owned = delegations.filter((item) => item.taskId === sourceTaskId);
      const ownedIds = new Set(owned.map((item) => item.id));
      if (moveSet.size === 0 || moveSet.size >= owned.length) throw new Error("invalid_task_split");
      for (const id of moveSet) {
        if (!ownedIds.has(id)) throw new Error("invalid_task_split");
      }
      // 재시도 체인(retryOf / recoveredBy)은 서로 다른 태스크로 분리할 수 없다.
      for (const item of owned) {
        if (item.retryOf && ownedIds.has(item.retryOf) && moveSet.has(item.id) !== moveSet.has(item.retryOf)) {
          throw new Error("invalid_task_split");
        }
        if (item.recoveredBy && ownedIds.has(item.recoveredBy) && moveSet.has(item.id) !== moveSet.has(item.recoveredBy)) {
          throw new Error("invalid_task_split");
        }
      }

      const at = now();
      const createdId = `task_${randomUUID()}`;
      const movedDelegations = owned.filter((item) => moveSet.has(item.id));
      const remainingDelegations = owned.filter((item) => !moveSet.has(item.id));
      delegations = delegations.map((item) => (
        moveSet.has(item.id) ? { ...item, taskId: createdId } : item
      ));

      const createdRecord: PersistedAdmiralTask = {
        id: createdId,
        ...meta,
        sourceMessageSeqs: normalizeSourceMessageSeqs(movedDelegations.map((item) => item.sourceMessageSeq)),
        createdAt: at,
        updatedAt: at,
      };
      const sourceCurrent = tasks[sourceIndex]!;
      const { lastStatus: _dropStatus, completedAt: _dropCompleted, ...sourceRest } = sourceCurrent;
      // 보관 여부는 원래 태스크를 그대로 따른다. 분리만으로 숨긴 작업을 되살리지 않는다.
      const updatedSource: PersistedAdmiralTask = {
        ...sourceRest,
        sourceMessageSeqs: normalizeSourceMessageSeqs(remainingDelegations.map((item) => item.sourceMessageSeq)),
        updatedAt: at,
      };

      tasks[sourceIndex] = updatedSource;
      tasks.push(createdRecord);
      persistLedger();
      return {
        source: deriveAdmiralTask(updatedSource, delegations),
        created: deriveAdmiralTask(createdRecord, delegations),
      };
    },
    listDelegations(): readonly AdmiralDelegation[] {
      return [...delegations].sort((a, b) => b.updatedAt - a.updatedAt);
    },
    delegationFor(commodoreId: string, objectiveId?: string, origin?: string, turn?: string): string | undefined {
      return routeDelegation(delegations.map(routeOf), commodoreId, objectiveId, origin, turn);
    },
    /** 그 머신의 사령관이 자기 일의 주인을 가릴 때 쓰는 줄. 끊긴 동안에도 그 머신이 스스로 가린다. */
    routesOn(machineId: string): readonly DelegationRouteRow[] {
      const rows = delegations.filter((item) => item.machine?.id === machineId && item.targetKind !== "taskforce").map(routeOf);
      const open = new Set(rows.filter((row) => row.live).map((row) => row.taskId));
      return rows.filter((row) => open.has(row.taskId));
    },
    /** 거둔 위임을 그 머신에 알렸는지 적는다. */
    markWithdraw(id: string, waiting: boolean): void {
      const { withdraw: _withdraw, ...saved } = tracking.get(id) ?? {};
      tracking.set(id, waiting ? { ...saved, withdraw: true } : saved);
      persistLedger();
    },
    getDelegation(id: string): AdmiralDelegation | null {
      return delegations.find((item) => item.id === id) ?? null;
    },
    createDelegation(input: CreateAdmiralDelegationInput): AdmiralDelegation {
      const at = now();
      const delegation = insertDelegation(input, at);
      persistDelegations(1, at, input.exclusion);
      return delegation;
    },
    /**
     * 보내기 전에 위임 묶음과 남은 진을 한 번의 쓰기로 적는다. 같은 진이나 승인을 다시 보내지 못하게 하는 자리다.
     * 보낸 뒤 `confirmDelivery`나 `updateDelegation`으로 결말을 적고, 그 사이에 꺼지면 다음 시작이 `delivery: "pending"`으로 알아본다.
     */
    claimDelegations({ target, rows, exclusion }: ClaimDelegationsInput): readonly AdmiralDelegation[] {
      const at = now();
      const previous = { tasks, delegations, tracking: new Map(tracking) };
      tasks = [...tasks];
      delegations = [...delegations];
      try {
        let task: AdmiralDelegationTaskInput;
        if ("launch" in target) {
          const { id, title, description, emoji, due, win, sourceMessageSeqs, ships } = target.launch;
          const meta = normalizeTaskMetadata({ title, description, emoji });
          if (!meta || tasks.some((item) => item.id === id)) throw new Error("invalid_task");
          tasks.push({
            id, ...meta, sourceMessageSeqs: normalizeSourceMessageSeqs(sourceMessageSeqs), createdAt: at, updatedAt: at,
            ...(due ? { due } : {}), ...(win ? { win } : {}), upcoming: ships,
          });
          task = { id };
        } else task = "wave" in target ? { id: target.wave } : target.task;
        const aboard = rows.filter((row) => row.shipId !== undefined);
        if (aboard.length) {
          const boarding = new Map(aboard.map((row) => [row.shipId!, row.id]));
          const record = isExistingTaskRef(task) ? tasks.findIndex((item) => item.id === (task as { id: string }).id) : -1;
          if (record < 0 || boarding.size !== aboard.length) throw new AdmiralRefusal("ship_not_waiting");
          tasks[record] = sail(tasks[record]!, boarding);
        }
        const claimed = rows.map(({ shipId: _shipId, ...row }, index) => {
          const delegation = insertDelegation({ ...row, task, ...(index === 0 && exclusion ? { exclusion } : {}) }, at, "wave" in target);
          task = { id: delegation.taskId };
          tracking.set(delegation.id, { ...tracking.get(delegation.id), delivery: "pending" });
          return delegation;
        });
        persistDelegations(claimed.length, at, exclusion);
        return claimed;
      } catch (error) {
        ({ tasks, delegations } = previous);
        tracking.clear();
        for (const [id, saved] of previous.tracking) tracking.set(id, saved);
        cachedTasks = null;
        throw error;
      }
    },
    confirmDelivery(id: string, sent: DeliveredTo): AdmiralDelegation | null {
      const index = delegations.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const seq = "commodoreMessageSeq" in sent ? sent.commodoreMessageSeq : sent.taskforceMessageSeq;
      const next = {
        ...delegations[index]!, ...sent, lastCheckedSeq: seq,
        ...("taskforceName" in sent ? { commodoreAlias: sent.taskforceName } : {}),
      };
      delegations[index] = next;
      const { delivery: _sent, ...rest } = tracking.get(id) ?? {};
      tracking.set(id, rest);
      persistLedger();
      return next;
    },
    /** 남은 진과, 다음 진이 떠날 수 있는지. 남은 진이 없으면 null. */
    waves(taskId: string): (WaveStanding & { readonly upcoming: readonly AdmiralPlanShip[]; /** 가장 먼저 떠날 진. */ readonly next: readonly AdmiralPlanShip[]; readonly due?: string | undefined; readonly win?: string | undefined }) | null {
      const record = tasks.find((item) => item.id === taskId);
      const standing = record && waveStanding(record, delegations.filter((item) => item.taskId === taskId));
      if (!standing) return null;
      const upcoming = record.upcoming!;
      const first = Math.min(...upcoming.map((ship) => ship.wave));
      return { ...standing, upcoming, next: upcoming.filter((ship) => ship.wave === first), due: record.due, win: record.win };
    },
    /**
     * 이 배보다 앞선 진에 맡긴 일을 맡긴 순서대로. 배로 떠난 위임이 아니면 비어 있다. 다시 맡긴 일은 마지막 위임만 든다.
     * 진을 적기 전의 원장에서 떠난 위임과 말로 더한 위임은 이 배보다 먼저 맡겼으면 앞선 일로 본다.
     */
    earlierWaves(id: string): readonly AdmiralDelegation[] {
      const item = delegations.find((row) => row.id === id);
      const record = item && tasks.find((row) => row.id === item.taskId);
      const wave = record?.sailed?.[id];
      if (!item || wave === undefined) return [];
      const owned = delegations.filter((row) => row.taskId === item.taskId);
      const replaced = replacedIds(owned);
      return owned.filter((row) => row.id !== id && !row.recoveredBy && !replaced.has(row.id)
        && (record!.sailed![row.id] ?? (row.createdAt < item.createdAt ? 0 : wave)) < wave);
    },
    /**
     * 앞 진의 결과가 나오기 전에 떠나 그 결과 없이 멈춘 배와, 떠난 뒤에 끝난 앞 진.
     * `finishing`은 지금 막 끝나 아직 원장에 적기 전인 위임이다.
     */
    strandedShips(taskId: string, finishing?: string): readonly StrandedShip[] {
      return delegations.filter((item) => item.taskId === taskId && isResting(item)).flatMap((ship) => {
        const results = this.earlierWaves(ship.id).filter((row) => row.id === finishing || (row.status === "completed" && (row.completedAt ?? 0) > ship.createdAt));
        return results.length ? [{ ship, results }] : [];
      });
    },
    /** 멈춘 채여서 같은 글을 다시 보내도 일이 겹치지 않는가. 열린 목표가 있으면 그 목표가 아직 일하는 중일 수 있어 아니다. */
    safeToResend(id: string): boolean {
      const item = delegations.find((row) => row.id === id);
      return !!item && isResting(item) && !item.objectives?.some((row) => row.status === "open" && !row.archived);
    },
    /**
     * 작전을 거둬들인다. 남은 진과 끝나지 않은 위임을 한 번의 쓰기로 닫고, 추적을 비워 감시가 되살리지 못하게 한다.
     * 태스크포스 방에 올라간 말은 되물릴 수 없어 범위에서만 뺀다. 거둔 위임의 앞 모습을 돌려준다.
     */
    recallTask(taskId: string): readonly AdmiralDelegation[] {
      const record = tasks.find((item) => item.id === taskId);
      if (!record) throw new AdmiralRefusal("unknown_task");
      const at = now();
      const recalled = closeDelegations((item) => item.taskId === taskId, at);
      tasks = tasks.map((item) => {
        if (item !== record) return item;
        const { upcoming: _upcoming, passed: _passed, ...rest } = item;
        return { ...rest, updatedAt: at };
      });
      persistLedger();
      return recalled;
    },
    /**
     * 다시 맡긴 위임이 나갔다. 같은 일을 하던 앞선 위임과, 보내지 못한 채 남은 다른 재시도를 한 번의 쓰기로 닫는다.
     * 태스크포스 방에 올라간 말은 되물릴 수 없어 그대로 둔다. 닫은 위임의 앞 모습을 돌려준다.
     */
    replaceRetried(id: string): readonly AdmiralDelegation[] {
      const chain = new Set<string>();
      for (let prior = delegations.find((item) => item.id === id)?.retryOf; prior && !chain.has(prior);) {
        chain.add(prior);
        prior = delegations.find((item) => item.id === prior)?.retryOf;
      }
      const unsent = (item: AdmiralDelegation) => tracking.get(item.id)?.delivery === "failed";
      const replaced = closeDelegations((item) => (item.targetKind !== "taskforce" || unsent(item))
        && (chain.has(item.id) || (item.id !== id && !!item.retryOf && chain.has(item.retryOf) && unsent(item))), now());
      if (replaced.length) persistLedger();
      return replaced;
    },
    updateDelegation(id: string, patch: UpdateAdmiralDelegationInput): AdmiralDelegation | null {
      const index = delegations.findIndex((item) => item.id === id);
      if (index === -1) return null;
      const current = delegations[index]!;
      const at = now();
      const nextStatus = patch.status ?? current.status;
      const { completedAt: previousCompletedAt, ...base } = current;
      const completedAt = nextStatus === "completed" || nextStatus === "cancelled" ? (previousCompletedAt ?? at) : undefined;
      const storedObjectives = patch.objectives?.map(({ executionMode: _liveMode, ...item }) => item);
      const next: AdmiralDelegation = {
        ...base,
        ...(storedObjectives ? { objectives: storedObjectives } : {}),
        ...(patch.openAsks ? { openAsks: patch.openAsks } : {}),
        ...(patch.taskforceName !== undefined ? { taskforceName: patch.taskforceName, commodoreAlias: patch.taskforceName } : {}),
        ...(patch.taskforceMemberIds !== undefined ? { taskforceMemberIds: patch.taskforceMemberIds } : {}),
        status: nextStatus,
        // 대체·제외된 이력은 뒤늦은 갱신으로 다시 주의를 울리지 않는다.
        needsAttention: isDelegationHistory(current) ? false
          : patch.needsAttention !== undefined ? patch.needsAttention
          : nextStatus === "waiting_input" || nextStatus === "failed" ? true
          : nextStatus === "completed" || nextStatus === "cancelled" ? false : current.needsAttention,
        ...(patch.attentionReason === null ? {} : patch.attentionReason !== undefined ? { attentionReason: clipText(patch.attentionReason, 240) } : current.attentionReason && nextStatus !== "completed" && nextStatus !== "cancelled" ? { attentionReason: current.attentionReason } : {}),
        ...(patch.summary !== undefined ? { summary: clipText(patch.summary, 1_000) } : {}),
        ...(patch.latestReplyAt !== undefined ? { latestReplyAt: patch.latestReplyAt } : {}),
        ...(patch.latestReply !== undefined ? { latestReply: clipText(patch.latestReply, 2_000) } : {}),
        ...(patch.objectiveId !== undefined ? { objectiveId: patch.objectiveId } : {}),
        ...(patch.objectiveTitle !== undefined ? { objectiveTitle: patch.objectiveTitle } : {}),
        ...(patch.transcriptSeq !== undefined ? { transcriptSeq: patch.transcriptSeq } : {}),
        ...(patch.lastCheckedSeq !== undefined ? { lastCheckedSeq: patch.lastCheckedSeq } : {}),
        ...(patch.evidence !== undefined ? { evidence: patch.evidence } : {}),
        updatedAt: at,
        ...(completedAt !== undefined ? { completedAt } : {}),
      };
      // attentionReason이 null로 명시된 경우 제거한다.
      if (patch.attentionReason === null || nextStatus === "completed" || nextStatus === "cancelled") {
        const { attentionReason: _drop, ...cleaned } = next;
        delegations[index] = cleaned;
      } else {
        delegations[index] = next;
      }
      const stopped = nextStatus === "failed" || nextStatus === "cancelled" || nextStatus === "waiting_input";
      if (patch.tracking || (stopped && nextStatus !== current.status)) {
        const saved = tracking.get(id);
        // 답을 기다리다 새 턴에서 또 막혔으면 그때가 멈춘 때다. 그 전에 온 사람 말은 새 사정을 모르고 한 말이다.
        const again = nextStatus === "waiting_input" && !!patch.tracking && patch.tracking.resultSeq !== saved?.resultSeq;
        const stoppedSeq = !stopped ? undefined : nextStatus !== current.status || again ? lastSeq : saved?.stoppedSeq;
        tracking.set(id, {
          ...(patch.tracking ?? saved),
          ...(saved?.attachmentIds ? { attachmentIds: saved.attachmentIds } : {}),
          stoppedSeq,
        });
      }
      // 성공과 해제를 같은 원장에 한 번에 기록한다. 연달아 재시도한 미완료 위임도 명시된 사슬만 따라간다.
      if (nextStatus === "completed" && current.retryOf) {
        let priorId: string | undefined = current.retryOf;
        while (priorId) {
          const atIndex = delegations.findIndex((entry) => entry.id === priorId);
          const previous = delegations[atIndex];
          if (!previous || previous.status === "completed" || isDelegationHistory(previous) || previous.commodoreId !== current.commodoreId) break;
          const { attentionReason: _reason, openAsks: _asks, ...history } = previous;
          delegations[atIndex] = { ...history, recoveredBy: id, needsAttention: false, updatedAt: at };
          tracking.delete(previous.id);
          priorId = previous.retryOf;
        }
      }
      // 재시도를 보내지 못한 사이 처음 위임이 스스로 끝냈다. 나간 적 없는 재시도가 끝난 일을 막지 않게 한다.
      if (nextStatus === "completed") {
        delegations = delegations.map((item) => {
          if (item.retryOf !== id || isDelegationHistory(item) || tracking.get(item.id)?.delivery !== "failed") return item;
          tracking.delete(item.id);
          return { ...item, recoveredBy: id, needsAttention: false, updatedAt: at };
        });
      }
      // 대체 여부는 원장 상태만으로 정한다. 후속 완료 뒤 앞선 위임이 멈추거나 질문이 해소된 경우도 같은 쓰기에 기록한다.
      supersede();
      // 진행 중 위임의 후속 사건은 보관을 풀지 않는다. 복원은 명시적 restore나 같은 태스크로 새로 맡길 때만 한다.
      persistLedger();
      if (nextStatus === "completed" && current.status !== "completed") {
        persistState({ ...state, lastCompletedAt: Math.max(state.lastCompletedAt, at), updatedAt: at });
      }
      return delegations.find((entry) => entry.id === id) ?? next;
    },
    listActivity(): readonly AdmiralActivityItem[] {
      return [...activity].sort((a, b) => b.at - a.at);
    },
    appendActivity(input: AppendAdmiralActivityInput): AdmiralActivityItem {
      const item: AdmiralActivityItem = {
        id: randomUUID(),
        kind: input.kind,
        at: now(),
        title: clipText(input.title, 200),
        ...(input.detail ? { detail: clipText(input.detail, 400) } : {}),
        ...(input.commodoreId ? { commodoreId: input.commodoreId } : {}),
        ...(input.commodoreAlias ? { commodoreAlias: input.commodoreAlias } : {}),
        ...(input.taskforceId ? { taskforceId: input.taskforceId } : {}),
        ...(input.delegationId ? { delegationId: input.delegationId } : {}),
        ...(input.objectiveId ? { objectiveId: input.objectiveId } : {}),
        ...(input.objectiveTitle ? { objectiveTitle: input.objectiveTitle } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.needsAttention !== undefined ? { needsAttention: input.needsAttention } : {}),
      };
      activity.push(item);
      persistActivity();
      return item;
    },
    listRoutines(): readonly AdmiralRoutine[] {
      return [...routines];
    },
    upsertRoutine(
      input: AdmiralRoutineInput & { readonly routineId?: string; readonly enabled?: boolean },
      actor: "person" | "admiral",
    ): AdmiralRoutine {
      const parsed = routineInputSchema.safeParse({
        name: input.name,
        task: input.task,
        schedule: input.schedule,
      });
      if (!parsed.success) throw new Error("invalid_routine");

      const existingIndex = input.routineId
        ? routines.findIndex((r) => r.id === input.routineId)
        : routines.findIndex((r) => r.name === parsed.data.name);

      if (input.routineId && existingIndex === -1) {
        throw new Error("unknown_routine");
      }

      const at = now();
      if (existingIndex === -1) {
        if (routines.length >= MAX_ADMIRAL_ROUTINES) throw new Error("routine_limit");
        const enabled = input.enabled ?? true;
        const created: AdmiralRoutine = {
          ...parsed.data,
          id: `r_${randomUUID()}`,
          enabled,
          ...(actor === "person" && !enabled ? { pausedBy: "person" as const } : {}),
          createdAt: at,
          updatedAt: at,
        };
        routines = [...routines, created];
        persistRoutines();
        persistState({ ...state, updatedAt: at });
        return created;
      }

      const current = routines[existingIndex]!;
      if (routines.some((r) => r.id !== current.id && r.name === parsed.data.name)) {
        throw new Error("routine_name_taken");
      }
      if (actor === "admiral" && input.enabled === true && current.pausedBy === "person") {
        throw new Error("routine_paused_by_person");
      }
      const enabled = input.enabled ?? current.enabled;
      const { pausedBy: _drop, pausedOnPromotion, ...rest } = current;
      const nextPausedBy = actor === "person"
        ? (enabled ? undefined : ("person" as const))
        : current.pausedBy;
      const updated: AdmiralRoutine = {
        ...rest,
        ...parsed.data,
        enabled,
        ...(!enabled && pausedOnPromotion ? { pausedOnPromotion } : {}),
        ...(nextPausedBy ? { pausedBy: nextPausedBy } : {}),
        updatedAt: at,
      };
      routines = routines.map((r) => (r.id === current.id ? updated : r));
      persistRoutines();
      persistState({ ...state, updatedAt: at });
      return updated;
    },
    toggleRoutine(routineId: string, enabled: boolean, actor: "person" | "admiral"): AdmiralRoutine {
      const current = routines.find((r) => r.id === routineId);
      if (!current) throw new Error("unknown_routine");
      if (actor === "admiral" && enabled && current.pausedBy === "person") {
        throw new Error("routine_paused_by_person");
      }
      const at = now();
      const { pausedBy: _drop, pausedOnPromotion, ...rest } = current;
      const nextPausedBy = actor === "person"
        ? (enabled ? undefined : ("person" as const))
        : current.pausedBy;
      const updated: AdmiralRoutine = {
        ...rest,
        enabled,
        ...(!enabled && pausedOnPromotion ? { pausedOnPromotion } : {}),
        ...(nextPausedBy ? { pausedBy: nextPausedBy } : {}),
        updatedAt: at,
      };
      routines = routines.map((r) => (r.id === routineId ? updated : r));
      persistRoutines();
      persistState({ ...state, updatedAt: at });
      return updated;
    },
    removeRoutine(routineId: string): AdmiralRoutine {
      const current = routines.find((r) => r.id === routineId);
      if (!current) throw new Error("unknown_routine");
      const at = now();
      routines = routines.filter((r) => r.id !== routineId);
      persistRoutines();
      persistState({ ...state, updatedAt: at });
      return current;
    },
    markRoutinesRun(routineIds: readonly string[]): readonly AdmiralRoutine[] {
      if (routineIds.length === 0) return routines;
      const ids = new Set(routineIds);
      const at = now();
      routines = routines.flatMap((r) => {
        if (!ids.has(r.id) || !r.enabled) return [r];
        if (r.schedule.kind === "once") return [];
        return [{ ...r, lastRunAt: at }];
      });
      persistRoutines();
      persistState({ ...state, updatedAt: at });
      return routines;
    },
  };
}

export type AdmiralStore = ReturnType<typeof createAdmiralStore>;
