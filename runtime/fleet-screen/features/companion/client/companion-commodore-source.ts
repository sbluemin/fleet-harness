import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  type CommodoreEvent,
  type CommodoreRunStep,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { OBJECTIVE_PURGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import {
  OBJECTIVE_CHANNEL,
  PERSON_HOLD_TARGETS,
  type Objective,
  type ObjectiveEvent,
} from "@fleet-console/protocol/features/objectives/shared/types";
import {
  AVATARS_API_PATH,
  DEFAULT_AVATAR_FUZZ,
  sanitizeAvatarBook,
  sanitizeAvatarFuzz,
  type AvatarBook,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  APPROVAL_CHANNEL,
  APPROVAL_LIST_ROUTE,
  APPROVAL_NOTICE_CHANNEL,
  type ApprovalRequestView,
  type ApprovalSnapshot,
} from "@fleet-console/protocol/foundation/approval/contract";

import {
  areWorldCommodoreGiftsEqual,
  projectWorldCommodoreActor,
  sanitizeWorldCommodoreGifts,
  type WorldAdmiralHat,
  type WorldCommodoreGifts,
} from "../../the-world/shared/world-actor-identity.js";
import {
  buildCompanionActorKey,
  type CompanionActorSpec,
  type CompanionCommandReactionEvent,
  type CompanionCommandReactionKind,
  type CompanionConnectionDescriptor,
  type CompanionConnectionKind,
  type CompanionHostTransport,
  type CompanionTaskforceSeenInput,
} from "../shared/companion-types.js";

/**
 * 데스크톱 컴패니언 오버레이용 실제 사령관·아바타·승인 데이터 소스.
 *
 * - 호스트가 주입한 `CompanionHostTransport` 포트로 계약 경로(`/api/v1/commodore/list`,
 *   `/api/v1/avatars`, `/api/v1/approvals/list`, SSE `/api/v1/objectives/events`)만 소비한다.
 * - 다중 연결(`connections`: Home + Remote + WSL)을 구독·집계하며, `connections` 생략 시
 *   `homeConnectionId` 1건으로 하위호환 폴백한다.
 * - P2: 목록 갱신 시 SSE로 이미 동기화된 사령관의 중복 `2×N` POST 폭발을 차단하고
 *   미조회 대상만 동시성 제한·디바운스로 증분 조회한다.
 */

const OBJECTIVES_EVENTS_PATH = "/api/v1/objectives/events";
const OBJECTIVES_STATE_API_PATH = "/api/v1/objectives/state";
const COMMODORE_STATE_API_PATH = "/api/v1/commodore/state";
const APPROVALS_LIST_API_PATH = `/api/v1/${APPROVAL_LIST_ROUTE}`;
const TASKFORCE_LIST_API_PATH = "/api/v1/taskforce/list";
const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";
const AVATAR_STALE_MS = 60_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const LIST_REFRESH_DEBOUNCE_MS = 120;
const MAX_HYDRATE_CONCURRENCY = 4;
const RELAY_ERROR_HEADER = "x-fleet-relay-error";

export interface CompanionCommodoreSourceOptions {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly transport: CompanionHostTransport;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly initialSeenTaskforceSeq?: Readonly<Record<string, number>> | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly onActorsChanged?: ((actors: readonly CompanionActorSpec[]) => void) | undefined;
  readonly onAvatarFuzzChanged?: ((fuzz: number) => void) | undefined;
}

export interface CompanionCommodoreSource {
  getActors(): readonly CompanionActorSpec[];
  getAvatarFuzz(): number;
  setHomeConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[] | undefined): void;
  setLocale(locale: string): void;
  setVisible(visible: boolean): void;
  setCommodoreGifts(gifts: WorldCommodoreGifts | null | undefined): void;
  /** 해당 외형 원천(`avatarFuzz` 또는 `avatars`)이 성공 저장됐을 때 그 원천만 다시 읽는다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  /** 채팅창에서 단체방을 열람했을 때 해당 방의 미열람 상태를 즉시 동기화한다. */
  markTaskforceSeen(input: CompanionTaskforceSeenInput): void;
  refreshNow(): Promise<void>;
  dispose(): void;
}

export interface CompanionObjectiveSignal {
  readonly hasActiveObjective: boolean;
  readonly hasObjectiveAttention: boolean;
  readonly objectiveWorkStep: CommodoreRunStep | null;
}

const EMPTY_OBJECTIVE_SIGNAL: CompanionObjectiveSignal = {
  hasActiveObjective: false,
  hasObjectiveAttention: false,
  objectiveWorkStep: null,
};

interface PendingApprovalRecord {
  readonly id: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

interface ConnectionBucket {
  descriptor: CompanionConnectionDescriptor;
  generation: number;
  commodores: ConsoleCommodoreSummary[];
  avatarBook: AvatarBook | null;
  avatarLoadedAt: number;
  avatarFetchSeq: number;
  settingsLoadedAt: number;
  settingsFetchSeq: number;
  readonly openAsksByCommodoreId: Map<string, number>;
  readonly asksSseVersionByCommodoreId: Map<string, number>;
  readonly asksHydratedIds: Set<string>;
  readonly objectivesByCommodoreId: Map<string, Map<string, Objective>>;
  readonly objectiveSignalsByCommodoreId: Map<string, CompanionObjectiveSignal>;
  objectivesSseSeq: number;
  objectivesHydrationInFlight: number;
  readonly objectiveSseUpdatesByCommodoreId: Map<string, Map<string, { readonly seq: number; readonly objective: Objective | null }>>;
  readonly removedObjectiveSseSeqById: Map<string, number>;
  readonly objectivesHydratedIds: Set<string>;
  approvals: readonly PendingApprovalRecord[];
  readonly approvalCountsByCommodoreId: Map<string, number>;
  approvalsStreamed: boolean;
  approvalsInitialized: boolean;
  readonly taskforceMembersById: Map<string, Set<string>>;
  readonly taskforceUnreadByTaskforceId: Map<string, Set<string>>;
  readonly taskforceUnreadCommodoreIds: Set<string>;
  readonly seenTaskforceSeqById: Map<string, number>;
  readonly taskforceSseVersionById: Map<string, number>;
  readonly lastCommandReactionByCommodoreId: Map<string, CompanionCommandReactionEvent>;
  listRefreshInFlight: Promise<void> | null;
  listRefreshAgain: boolean;
  listRefreshForceAgain: boolean;
  listRefreshDebounceTimer: ReturnType<typeof setTimeout> | null;
  sseController: AbortController | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
}

export function deriveObjectiveSignal(objectives: Iterable<Objective>): CompanionObjectiveSignal {
  let hasActiveObjective = false;
  let hasObjectiveAttention = false;
  let objectiveWorkStep: CommodoreRunStep | null = null;

  for (const obj of objectives) {
    if (!obj || obj.removed || obj.archived) continue;
    const hasHold = Array.isArray(obj.personHolds)
      && PERSON_HOLD_TARGETS.some((target) => livePersonHold(obj, target) !== null);
    const hasCriteriaProposals = !obj.done
      && Array.isArray(obj.criteriaProposals)
      && obj.criteriaProposals.length > 0;
    const hasUnansweredConsult = !obj.done
      && Array.isArray(obj.consultations)
      && obj.consultations.some((c) => Boolean(c) && !c.reply);
    if (
      hasHold
      || hasCriteriaProposals
      || hasUnansweredConsult
      || (!obj.done && (obj.awaitingReview || obj.awaitingHandoff))
    ) {
      hasObjectiveAttention = true;
    }
    const isRunning = !obj.done
      && obj.stoppedAt === null
      && (obj.commenced === true || obj.commander?.started === true)
      && !obj.awaitingReview
      && !obj.awaitingHandoff;
    if (isRunning) {
      hasActiveObjective = true;
      if (!objectiveWorkStep) {
        if (obj.planning) {
          objectiveWorkStep = "think";
        } else if (Array.isArray(obj.missions) && obj.missions.some((m) => m && !m.done)) {
          objectiveWorkStep = "delegate";
        }
      }
    }
  }

  return { hasActiveObjective, hasObjectiveAttention, objectiveWorkStep };
}

function objectiveSignalsEqual(a: CompanionObjectiveSignal, b: CompanionObjectiveSignal): boolean {
  return (
    a.hasActiveObjective === b.hasActiveObjective
    && a.hasObjectiveAttention === b.hasObjectiveAttention
    && a.objectiveWorkStep === b.objectiveWorkStep
  );
}

export function projectCommodoresToCompanionActors(
  connectionId: string,
  commodores: readonly ConsoleCommodoreSummary[],
  avatarBook: AvatarBook | null,
  openAsksByCommodoreId: ReadonlyMap<string, number>,
  locale: string,
  commodoreGifts: WorldCommodoreGifts = {},
  objectiveSignalsByCommodoreId?: ReadonlyMap<string, CompanionObjectiveSignal>,
  approvalCountsByCommodoreId?: ReadonlyMap<string, number>,
  connectionMeta?: { readonly kind?: CompanionConnectionKind | undefined; readonly label?: string | undefined },
  taskforceUnreadCommodoreIds?: ReadonlySet<string>,
  lastCommandReactionByCommodoreId?: ReadonlyMap<string, CompanionCommandReactionEvent>,
): readonly CompanionActorSpec[] {
  const actors: CompanionActorSpec[] = [];
  const isRemoteConnection = connectionMeta?.kind !== undefined && connectionMeta.kind !== "home";
  const scopedGifts: Record<string, WorldAdmiralHat> = {};
  for (let i = 0; i < commodores.length; i += 1) {
    const cid = commodores[i]!.commodoreId;
    const compositeKey = buildCompanionActorKey(connectionId, cid);
    const gift = commodoreGifts[compositeKey] ?? (!isRemoteConnection ? commodoreGifts[cid] : undefined);
    if (gift !== undefined) scopedGifts[cid] = gift;
  }
  for (let i = 0; i < commodores.length; i += 1) {
    const row = commodores[i]!;
    const signal = objectiveSignalsByCommodoreId?.get(row.commodoreId);
    const approvalCount = Math.max(0, approvalCountsByCommodoreId?.get(row.commodoreId) ?? 0);
    const hasObjectiveAttention = signal?.hasObjectiveAttention === true;
    const hasErrorState = row.run.phase === "error" || row.run.phase === "retrying";
    const hasTaskforceUnread = taskforceUnreadCommodoreIds?.has(row.commodoreId) === true;
    const lastCommandReaction = lastCommandReactionByCommodoreId?.get(row.commodoreId) ?? null;
    const shared = projectWorldCommodoreActor({
      commodore: row,
      avatarBook,
      openAsksCount: openAsksByCommodoreId.get(row.commodoreId) ?? 0,
      locale,
      commodoreGifts: scopedGifts,
      hasActiveObjective: signal?.hasActiveObjective,
      hasObjectiveAttention: hasObjectiveAttention || approvalCount > 0,
      objectiveWorkStep: signal?.objectiveWorkStep,
    });
    actors.push({
      ...shared,
      connectionId,
      ...(connectionMeta?.kind ? { connectionKind: connectionMeta.kind } : {}),
      ...(connectionMeta?.label ? { connectionLabel: connectionMeta.label } : {}),
      approvalCount,
      hasObjectiveAttention,
      hasErrorState,
      ...(hasTaskforceUnread ? { hasTaskforceUnread: true } : {}),
      ...(lastCommandReaction ? { lastCommandReaction } : {}),
    });
  }
  return actors;
}

function isCommodoreSummaryLike(value: unknown): value is ConsoleCommodoreSummary {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.commodoreId === "string"
    && r.commodoreId.length > 0
    && typeof r.label === "string"
    && typeof r.run === "object"
    && r.run !== null
  );
}

function extractOpenAsksCountFromStateView(payload: unknown): number | null {
  if (typeof payload !== "object" || payload === null) return null;
  const rec = payload as {
    readonly asks?: { readonly open?: unknown } | undefined;
    readonly state?: { readonly asks?: unknown } | undefined;
  };
  if (typeof rec.asks?.open === "number" && Number.isFinite(rec.asks.open) && rec.asks.open >= 0) {
    return Math.floor(rec.asks.open);
  }
  if (Array.isArray(rec.state?.asks)) {
    return rec.state.asks.filter((ask) => ask && typeof ask === "object" && !(ask as { readonly settled?: unknown }).settled).length;
  }
  return null;
}

function parseCommodoreEvent(raw: string): CommodoreEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.op !== "string" || typeof rec.commodoreId !== "string") return null;
    return parsed as CommodoreEvent;
  } catch {
    return null;
  }
}

type ParsedTaskforceSseEvent =
  | { readonly op: "taskforce-state"; readonly taskforceId: string; readonly memberIds: readonly string[] }
  | {
    readonly op: "taskforce-ledger";
    readonly taskforceId: string;
    readonly speakerKind: string;
    readonly commodoreId: string | null;
    readonly seq?: number | undefined;
  }
  | { readonly op: "taskforce-removed"; readonly taskforceId: string };

function parseTaskforceEvent(raw: string, eventName?: string): ParsedTaskforceSseEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    const taskforceId = typeof rec.taskforceId === "string" && rec.taskforceId.length > 0 ? rec.taskforceId : null;
    if (!taskforceId) return null;
    const op = typeof rec.op === "string"
      ? rec.op
      : eventName === "taskforce:removed" || eventName === "taskforce:deleted"
        ? "taskforce-removed"
        : eventName === "taskforce:ledger" || eventName === "taskforce:post"
          ? "taskforce-ledger"
          : eventName === "taskforce:state"
            ? "taskforce-state"
            : null;
    if (op === "taskforce-removed") {
      return { op: "taskforce-removed", taskforceId };
    }
    if (op === "taskforce-state") {
      const state = rec.state && typeof rec.state === "object" ? (rec.state as Record<string, unknown>) : null;
      const rawMembers = Array.isArray(state?.members) ? state.members : [];
      const memberIds: string[] = [];
      for (const m of rawMembers) {
        if (typeof m === "string" && m.length > 0) {
          memberIds.push(m);
        } else if (m && typeof m === "object" && typeof (m as Record<string, unknown>).commodoreId === "string") {
          const id = (m as Record<string, unknown>).commodoreId as string;
          if (id.length > 0) memberIds.push(id);
        }
      }
      return { op: "taskforce-state", taskforceId, memberIds };
    }
    if (op === "taskforce-ledger") {
      const entry = rec.entry && typeof rec.entry === "object" ? (rec.entry as Record<string, unknown>) : null;
      const speaker = entry?.speaker && typeof entry.speaker === "object"
        ? (entry.speaker as Record<string, unknown>)
        : null;
      const speakerKind = typeof speaker?.kind === "string" ? speaker.kind : "";
      const commodoreId = typeof speaker?.commodoreId === "string" && speaker.commodoreId.length > 0
        ? speaker.commodoreId
        : null;
      const seq = typeof entry?.seq === "number" && Number.isFinite(entry.seq) ? Math.floor(entry.seq) : undefined;
      return { op: "taskforce-ledger", taskforceId, speakerKind, commodoreId, ...(seq !== undefined ? { seq } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

function parseObjectiveEvent(raw: string): ObjectiveEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.op !== "string" || typeof rec.objectiveId !== "string" || typeof rec.commodoreId !== "string") {
      return null;
    }
    return parsed as ObjectiveEvent;
  } catch {
    return null;
  }
}

function parseObjectiveIdPayload(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const id = (parsed as { readonly objectiveId?: unknown }).objectiveId;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

function isObjectiveLike(value: unknown): value is Objective {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.id === "string" && rec.id.length > 0 && typeof rec.commodoreId === "string";
}

function parsePendingApprovals(value: unknown): readonly PendingApprovalRecord[] {
  if (typeof value !== "object" || value === null) return [];
  const requests = (value as Partial<ApprovalSnapshot>).requests;
  if (!Array.isArray(requests)) return [];
  const out: PendingApprovalRecord[] = [];
  for (let i = 0; i < requests.length; i += 1) {
    const entry = requests[i];
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Partial<ApprovalRequestView>;
    if (typeof rec.id !== "string" || rec.id.length === 0) continue;
    if (rec.status !== undefined && rec.status !== "pending") continue;
    const payload = rec.payload && typeof rec.payload === "object" && !Array.isArray(rec.payload)
      ? (rec.payload as Readonly<Record<string, unknown>>)
      : {};
    out.push({ id: rec.id, payload });
  }
  return out;
}

function normalizeConnections(
  homeConnectionId: string | null,
  explicitConnections: readonly CompanionConnectionDescriptor[] | undefined,
): readonly CompanionConnectionDescriptor[] {
  const out: CompanionConnectionDescriptor[] = [];
  const seen = new Set<string>();
  if (Array.isArray(explicitConnections) && explicitConnections.length > 0) {
    for (const raw of explicitConnections) {
      if (!raw || typeof raw.id !== "string") continue;
      const id = raw.id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const kind: CompanionConnectionKind = raw.kind === "remote" || raw.kind === "wsl" ? raw.kind : "home";
      const label = typeof raw.label === "string" ? raw.label.trim().slice(0, 120) : "";
      out.push({ id, kind, label });
    }
  }
  if (out.length === 0 && typeof homeConnectionId === "string" && homeConnectionId.trim().length > 0) {
    out.push({ id: homeConnectionId.trim(), kind: "home", label: "" });
  }
  return out;
}

async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const maxWorkers = Math.max(1, Math.min(limit, items.length));
  let cursor = 0;
  const runners: Array<Promise<void>> = [];
  for (let w = 0; w < maxWorkers; w += 1) {
    runners.push((async () => {
      while (cursor < items.length) {
        const idx = cursor;
        cursor += 1;
        await worker(items[idx]!);
      }
    })());
  }
  await Promise.all(runners);
}

function createConnectionBucket(descriptor: CompanionConnectionDescriptor): ConnectionBucket {
  return {
    descriptor,
    generation: 0,
    commodores: [],
    avatarBook: null,
    avatarLoadedAt: 0,
    avatarFetchSeq: 0,
    settingsLoadedAt: 0,
    settingsFetchSeq: 0,
    openAsksByCommodoreId: new Map(),
    asksSseVersionByCommodoreId: new Map(),
    asksHydratedIds: new Set(),
    objectivesByCommodoreId: new Map(),
    objectiveSignalsByCommodoreId: new Map(),
    objectivesSseSeq: 0,
    objectivesHydrationInFlight: 0,
    objectiveSseUpdatesByCommodoreId: new Map(),
    removedObjectiveSseSeqById: new Map(),
    objectivesHydratedIds: new Set(),
    approvals: [],
    approvalCountsByCommodoreId: new Map(),
    approvalsStreamed: false,
    approvalsInitialized: false,
    taskforceMembersById: new Map(),
    taskforceUnreadByTaskforceId: new Map(),
    taskforceUnreadCommodoreIds: new Set(),
    seenTaskforceSeqById: new Map(),
    taskforceSseVersionById: new Map(),
    lastCommandReactionByCommodoreId: new Map(),
    listRefreshInFlight: null,
    listRefreshAgain: false,
    listRefreshForceAgain: false,
    listRefreshDebounceTimer: null,
    sseController: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
  };
}

export function createCompanionCommodoreSource(
  options: CompanionCommodoreSourceOptions,
): CompanionCommodoreSource {
  const transport = options.transport;
  const scheduleTimer = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
  const cancelTimer = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);

  let homeConnectionId: string | null =
    typeof options.homeConnectionId === "string" && options.homeConnectionId.trim().length > 0
      ? options.homeConnectionId.trim()
      : null;
  let explicitConnections: readonly CompanionConnectionDescriptor[] | undefined = options.connections;
  let locale = options.locale ?? "ko";
  let visible = options.visible ?? true;
  let disposed = false;

  let avatarFuzz: number = DEFAULT_AVATAR_FUZZ;
  let commodoreGifts: WorldCommodoreGifts = sanitizeWorldCommodoreGifts(options.commodoreGifts);
  const persistedSeenTaskforceSeq = new Map<string, number>();
  if (options.initialSeenTaskforceSeq && typeof options.initialSeenTaskforceSeq === "object") {
    for (const [key, rawSeq] of Object.entries(options.initialSeenTaskforceSeq)) {
      if (typeof rawSeq === "number" && Number.isFinite(rawSeq) && rawSeq > 0) {
        persistedSeenTaskforceSeq.set(key, Math.floor(rawSeq));
      }
    }
  }
  const seedBucketSeenTaskforceSeq = (bucket: ConnectionBucket): void => {
    const connPrefix = `${bucket.descriptor.id}::`;
    const allowEmptyPrefix = isHomeBucket(bucket);
    for (const [key, seq] of persistedSeenTaskforceSeq.entries()) {
      let tfId: string | null = null;
      if (key.startsWith(connPrefix)) {
        tfId = key.slice(connPrefix.length);
      } else if (allowEmptyPrefix && key.startsWith("::")) {
        tfId = key.slice(2);
      }
      if (!tfId) continue;
      const prev = bucket.seenTaskforceSeqById.get(tfId) ?? 0;
      if (seq > prev) {
        bucket.seenTaskforceSeqById.set(tfId, seq);
      }
    }
  };
  const buckets = new Map<string, ConnectionBucket>();
  let connectionOrder: string[] = [];
  let currentActors: readonly CompanionActorSpec[] = [];
  let commandReactionSeq = 0;

  const recordCommandReaction = (
    bucket: ConnectionBucket,
    commodoreId: string,
    kind: CompanionCommandReactionKind,
  ): void => {
    commandReactionSeq += 1;
    bucket.lastCommandReactionByCommodoreId.set(commodoreId, {
      kind,
      seq: commandReactionSeq,
      at: Date.now(),
    });
  };

  const isBucketActive = (bucket: ConnectionBucket, gen: number): boolean =>
    !disposed && buckets.get(bucket.descriptor.id) === bucket && bucket.generation === gen;

  const isHomeBucket = (bucket: ConnectionBucket): boolean =>
    bucket.descriptor.kind === "home" || bucket.descriptor.id === homeConnectionId;

  const clearBucketTimers = (bucket: ConnectionBucket): void => {
    if (bucket.reconnectTimer !== null) {
      cancelTimer(bucket.reconnectTimer);
      bucket.reconnectTimer = null;
    }
    if (bucket.listRefreshDebounceTimer !== null) {
      cancelTimer(bucket.listRefreshDebounceTimer);
      bucket.listRefreshDebounceTimer = null;
    }
  };

  const stopBucketSse = (bucket: ConnectionBucket): void => {
    if (bucket.reconnectTimer !== null) {
      cancelTimer(bucket.reconnectTimer);
      bucket.reconnectTimer = null;
    }
    if (bucket.sseController) {
      bucket.sseController.abort();
      bucket.sseController = null;
    }
  };

  const disposeBucket = (bucket: ConnectionBucket): void => {
    bucket.generation += 1;
    bucket.avatarFetchSeq += 1;
    bucket.settingsFetchSeq += 1;
    clearBucketTimers(bucket);
    stopBucketSse(bucket);
    bucket.commodores = [];
    bucket.avatarBook = null;
    bucket.openAsksByCommodoreId.clear();
    bucket.asksSseVersionByCommodoreId.clear();
    bucket.asksHydratedIds.clear();
    bucket.objectivesByCommodoreId.clear();
    bucket.objectiveSignalsByCommodoreId.clear();
    bucket.objectivesSseSeq = 0;
    bucket.objectivesHydrationInFlight = 0;
    bucket.objectiveSseUpdatesByCommodoreId.clear();
    bucket.removedObjectiveSseSeqById.clear();
    bucket.objectivesHydratedIds.clear();
    bucket.approvals = [];
    bucket.approvalCountsByCommodoreId.clear();
    bucket.approvalsInitialized = false;
    bucket.taskforceMembersById.clear();
    bucket.taskforceUnreadByTaskforceId.clear();
    bucket.taskforceUnreadCommodoreIds.clear();
    bucket.seenTaskforceSeqById.clear();
    bucket.taskforceSseVersionById.clear();
    bucket.lastCommandReactionByCommodoreId.clear();
  };

  const recomputeObjectiveSignal = (bucket: ConnectionBucket, commodoreId: string): boolean => {
    const map = bucket.objectivesByCommodoreId.get(commodoreId);
    const next = map && map.size > 0 ? deriveObjectiveSignal(map.values()) : EMPTY_OBJECTIVE_SIGNAL;
    const prev = bucket.objectiveSignalsByCommodoreId.get(commodoreId) ?? EMPTY_OBJECTIVE_SIGNAL;
    if (objectiveSignalsEqual(prev, next)) return false;
    if (next === EMPTY_OBJECTIVE_SIGNAL) {
      bucket.objectiveSignalsByCommodoreId.delete(commodoreId);
    } else {
      bucket.objectiveSignalsByCommodoreId.set(commodoreId, next);
    }
    return true;
  };

  const recomputeApprovalCounts = (bucket: ConnectionBucket): boolean => {
    const nextCounts = new Map<string, number>();
    if (bucket.approvals.length > 0) {
      const knownCommodoreIds = new Set(bucket.commodores.map((row) => row.commodoreId));
      const objectiveOwnerById = new Map<string, string>();
      for (const [commodoreId, objMap] of bucket.objectivesByCommodoreId.entries()) {
        for (const objId of objMap.keys()) {
          objectiveOwnerById.set(objId, commodoreId);
        }
      }
      for (const item of bucket.approvals) {
        const p = item.payload;
        let ownerId: string | null = null;
        if (typeof p.commodoreId === "string" && p.commodoreId.length > 0) {
          ownerId = p.commodoreId;
        } else if (typeof p.targetId === "string" && knownCommodoreIds.has(p.targetId)) {
          ownerId = p.targetId;
        } else if (typeof p.objectiveId === "string" && objectiveOwnerById.has(p.objectiveId)) {
          ownerId = objectiveOwnerById.get(p.objectiveId) ?? null;
        } else if (typeof p.proposerId === "string" && knownCommodoreIds.has(p.proposerId)) {
          ownerId = p.proposerId;
        }
        if (ownerId) {
          nextCounts.set(ownerId, (nextCounts.get(ownerId) ?? 0) + 1);
        }
      }
    }

    let changed = nextCounts.size !== bucket.approvalCountsByCommodoreId.size;
    if (!changed) {
      for (const [id, count] of nextCounts.entries()) {
        if (bucket.approvalCountsByCommodoreId.get(id) !== count) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;

    bucket.approvalCountsByCommodoreId.clear();
    for (const [id, count] of nextCounts.entries()) {
      bucket.approvalCountsByCommodoreId.set(id, count);
    }
    return true;
  };

  const recomputeTaskforceUnread = (bucket: ConnectionBucket): boolean => {
    const nextIds = new Set<string>();
    for (const memberSet of bucket.taskforceUnreadByTaskforceId.values()) {
      for (const id of memberSet) {
        nextIds.add(id);
      }
    }
    let changed = nextIds.size !== bucket.taskforceUnreadCommodoreIds.size;
    if (!changed) {
      for (const id of nextIds) {
        if (!bucket.taskforceUnreadCommodoreIds.has(id)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return false;
    bucket.taskforceUnreadCommodoreIds.clear();
    for (const id of nextIds) {
      bucket.taskforceUnreadCommodoreIds.add(id);
    }
    return true;
  };

  const bumpTaskforceVersion = (bucket: ConnectionBucket, taskforceId: string): void => {
    bucket.taskforceSseVersionById.set(
      taskforceId,
      (bucket.taskforceSseVersionById.get(taskforceId) ?? 0) + 1,
    );
  };

  const handleTaskforceEvent = (bucket: ConnectionBucket, ev: ParsedTaskforceSseEvent, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    if (ev.op === "taskforce-state") {
      bumpTaskforceVersion(bucket, ev.taskforceId);
      bucket.taskforceMembersById.set(ev.taskforceId, new Set(ev.memberIds));
      return;
    }
    if (ev.op === "taskforce-removed") {
      bumpTaskforceVersion(bucket, ev.taskforceId);
      bucket.taskforceMembersById.delete(ev.taskforceId);
      bucket.taskforceUnreadByTaskforceId.delete(ev.taskforceId);
      if (recomputeTaskforceUnread(bucket) && bucket.commodores.length > 0) {
        emitActors();
      }
      return;
    }
    if (ev.op === "taskforce-ledger") {
      if (ev.speakerKind === "person") {
        bumpTaskforceVersion(bucket, ev.taskforceId);
        if (ev.seq !== undefined && ev.seq > 0) {
          const prev = bucket.seenTaskforceSeqById.get(ev.taskforceId) ?? 0;
          if (ev.seq > prev) bucket.seenTaskforceSeqById.set(ev.taskforceId, ev.seq);
        }
        bucket.taskforceUnreadByTaskforceId.delete(ev.taskforceId);
      } else if (ev.speakerKind === "commodore") {
        const seenSeq = bucket.seenTaskforceSeqById.get(ev.taskforceId) ?? 0;
        if (ev.seq !== undefined && ev.seq <= seenSeq) {
          return;
        }
        bumpTaskforceVersion(bucket, ev.taskforceId);
        const unread = bucket.taskforceUnreadByTaskforceId.get(ev.taskforceId) ?? new Set<string>();
        if (ev.commodoreId) unread.add(ev.commodoreId);
        const members = bucket.taskforceMembersById.get(ev.taskforceId);
        if (members) {
          for (const memberId of members) unread.add(memberId);
        }
        bucket.taskforceUnreadByTaskforceId.set(ev.taskforceId, unread);
      } else {
        return;
      }
      if (recomputeTaskforceUnread(bucket) && bucket.commodores.length > 0) {
        emitActors();
      }
    }
  };

  const emitActors = (): void => {
    const next: CompanionActorSpec[] = [];
    for (const connId of connectionOrder) {
      const bucket = buckets.get(connId);
      if (!bucket || bucket.commodores.length === 0) continue;
      const projected = projectCommodoresToCompanionActors(
        bucket.descriptor.id,
        bucket.commodores,
        bucket.avatarBook,
        bucket.openAsksByCommodoreId,
        locale,
        commodoreGifts,
        bucket.objectiveSignalsByCommodoreId,
        bucket.approvalCountsByCommodoreId,
        { kind: bucket.descriptor.kind, label: bucket.descriptor.label },
        bucket.taskforceUnreadCommodoreIds,
        bucket.lastCommandReactionByCommodoreId,
      );
      for (let i = 0; i < projected.length; i += 1) {
        next.push(projected[i]!);
      }
    }
    currentActors = next;
    options.onActorsChanged?.(next);
  };

  const emitAvatarFuzz = (nextFuzz: number): void => {
    if (nextFuzz === avatarFuzz) return;
    avatarFuzz = nextFuzz;
    options.onAvatarFuzzChanged?.(avatarFuzz);
  };

  const fetchAvatars = async (bucket: ConnectionBucket, gen: number): Promise<void> => {
    const seq = ++bucket.avatarFetchSeq;
    try {
      const response = await transport.request(bucket.descriptor.id, AVATARS_API_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!isBucketActive(bucket, gen) || seq !== bucket.avatarFetchSeq) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly avatars?: unknown };
      if (!isBucketActive(bucket, gen) || seq !== bucket.avatarFetchSeq) return;
      bucket.avatarBook = sanitizeAvatarBook(payload?.avatars);
      bucket.avatarLoadedAt = Date.now();
      emitActors();
    } catch {
      // 아바타 책 조회 실패 시 키 기반 결정론적 베이스(fallbackMongleBase)로 3D 렌더링을 유지한다.
    }
  };

  const fetchGlobalSettings = async (bucket: ConnectionBucket, gen: number): Promise<void> => {
    if (!isHomeBucket(bucket)) return;
    const seq = ++bucket.settingsFetchSeq;
    try {
      const response = await transport.request(bucket.descriptor.id, GLOBAL_SETTINGS_API_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!isBucketActive(bucket, gen) || seq !== bucket.settingsFetchSeq) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly avatarFuzz?: unknown };
      if (!isBucketActive(bucket, gen) || seq !== bucket.settingsFetchSeq) return;
      bucket.settingsLoadedAt = Date.now();
      emitAvatarFuzz(sanitizeAvatarFuzz(payload?.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ);
    } catch {
      // 전역 설정 조회 실패 시 마지막 정상 솜결 값(기본 DEFAULT_AVATAR_FUZZ)을 유지한다.
    }
  };

  const fetchApprovals = async (bucket: ConnectionBucket, gen: number, force = false): Promise<void> => {
    if (!force && bucket.approvalsStreamed) return;
    try {
      const response = await transport.request(bucket.descriptor.id, APPROVALS_LIST_API_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "{}",
      });
      if (!isBucketActive(bucket, gen)) return;
      if (!force && bucket.approvalsStreamed) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload: unknown = await response.json();
      if (!isBucketActive(bucket, gen)) return;
      if (!force && bucket.approvalsStreamed) return;
      bucket.approvals = parsePendingApprovals(payload);
      bucket.approvalsInitialized = true;
      if (recomputeApprovalCounts(bucket) && bucket.commodores.length > 0) {
        emitActors();
      }
    } catch {
      // 승인 목록 조회 실패 시 기존 승인 투영 값을 유지한다.
    }
  };

  const fetchTaskforces = async (bucket: ConnectionBucket, gen: number): Promise<void> => {
    const startVersions = new Map(bucket.taskforceSseVersionById);
    try {
      const response = await transport.request(bucket.descriptor.id, TASKFORCE_LIST_API_PATH, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: "{}",
      });
      if (!isBucketActive(bucket, gen)) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly taskforces?: unknown };
      if (!isBucketActive(bucket, gen)) return;
      const list = Array.isArray(payload?.taskforces) ? payload.taskforces : [];
      const presentIds = new Set<string>();
      for (const item of list) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" && rec.id.length > 0 ? rec.id : null;
        if (!id) continue;
        presentIds.add(id);
        const rawMembers = Array.isArray(rec.members) ? rec.members : [];
        const memberSet = new Set<string>();
        for (const m of rawMembers) {
          if (typeof m === "string" && m.length > 0) {
            memberSet.add(m);
          } else if (m && typeof m === "object" && typeof (m as Record<string, unknown>).commodoreId === "string") {
            const cid = (m as Record<string, unknown>).commodoreId as string;
            if (cid.length > 0) memberSet.add(cid);
          }
        }
        // 조회 중 SSE(또는 markTaskforceSeen)로 더 최신 상태가 도착한 방은 스냅숏으로 덮어쓰지 않는다.
        if ((bucket.taskforceSseVersionById.get(id) ?? 0) !== (startVersions.get(id) ?? 0)) {
          const activeUnread = bucket.taskforceUnreadByTaskforceId.get(id);
          if (activeUnread && !bucket.taskforceMembersById.has(id)) {
            bucket.taskforceMembersById.set(id, memberSet);
            for (const memberId of memberSet) {
              activeUnread.add(memberId);
            }
          }
          continue;
        }
        bucket.taskforceMembersById.set(id, memberSet);

        const rawLastSeq = typeof rec.lastSeq === "number" && Number.isFinite(rec.lastSeq) && rec.lastSeq > 0
          ? Math.floor(rec.lastSeq)
          : 0;
        const seenSeq = bucket.seenTaskforceSeqById.get(id) ?? 0;
        if (rawLastSeq > seenSeq) {
          const preview = rec.preview && typeof rec.preview === "object"
            ? (rec.preview as Record<string, unknown>)
            : null;
          const previewSeq = typeof preview?.seq === "number" && Number.isFinite(preview.seq)
            ? Math.floor(preview.seq)
            : null;
          const previewSpeaker = preview?.speaker && typeof preview.speaker === "object"
            ? (preview.speaker as Record<string, unknown>)
            : null;
          const speakerKind = typeof previewSpeaker?.kind === "string" ? previewSpeaker.kind : null;
          const speakerCommodoreId = typeof previewSpeaker?.commodoreId === "string" && previewSpeaker.commodoreId.length > 0
            ? previewSpeaker.commodoreId
            : null;
          if (speakerKind === "person" && (previewSeq === null || previewSeq >= rawLastSeq)) {
            bucket.seenTaskforceSeqById.set(id, rawLastSeq);
            bucket.taskforceUnreadByTaskforceId.delete(id);
          } else {
            const unread = bucket.taskforceUnreadByTaskforceId.get(id) ?? new Set<string>();
            if (speakerKind === "commodore" && speakerCommodoreId) {
              unread.add(speakerCommodoreId);
            }
            for (const memberId of memberSet) {
              unread.add(memberId);
            }
            if (unread.size > 0) {
              bucket.taskforceUnreadByTaskforceId.set(id, unread);
            }
          }
        } else {
          bucket.taskforceUnreadByTaskforceId.delete(id);
        }
      }
      for (const existingId of [...bucket.taskforceMembersById.keys()]) {
        if (!presentIds.has(existingId)) {
          if ((bucket.taskforceSseVersionById.get(existingId) ?? 0) !== (startVersions.get(existingId) ?? 0)) {
            continue;
          }
          bucket.taskforceMembersById.delete(existingId);
          bucket.taskforceUnreadByTaskforceId.delete(existingId);
        }
      }
      if (recomputeTaskforceUnread(bucket) && bucket.commodores.length > 0) {
        emitActors();
      }
    } catch {
      // 단체방 목록 초기 수화 실패 시 SSE taskforce-state 이벤트로 점진 보강한다.
    }
  };

  const hydrateOpenAsksForCommodores = async (
    bucket: ConnectionBucket,
    gen: number,
    list: readonly ConsoleCommodoreSummary[],
    force = false,
  ): Promise<void> => {
    const targets = force
      ? list
      : list.filter((row) => !bucket.asksHydratedIds.has(row.commodoreId));
    if (targets.length === 0) return;

    let changed = false;
    await runWithConcurrency(targets, MAX_HYDRATE_CONCURRENCY, async (row) => {
      if (!isBucketActive(bucket, gen)) return;
      if (!force && bucket.asksHydratedIds.has(row.commodoreId)) return;
      const startVersion = bucket.asksSseVersionByCommodoreId.get(row.commodoreId) ?? 0;
      try {
        const response = await transport.request(bucket.descriptor.id, COMMODORE_STATE_API_PATH, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify({ commodoreId: row.commodoreId }),
        });
        if (!isBucketActive(bucket, gen)) return;
        if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
        const payload: unknown = await response.json();
        if (!isBucketActive(bucket, gen)) return;
        bucket.asksHydratedIds.add(row.commodoreId);
        // 조회 중 SSE asks 이벤트가 먼저 도착했다면 최신 SSE 값을 덮어쓰지 않는다.
        if ((bucket.asksSseVersionByCommodoreId.get(row.commodoreId) ?? 0) !== startVersion) return;
        const openCount = extractOpenAsksCountFromStateView(payload);
        if (openCount === null) return;
        const prev = bucket.openAsksByCommodoreId.get(row.commodoreId) ?? 0;
        if (prev !== openCount) {
          bucket.openAsksByCommodoreId.set(row.commodoreId, openCount);
          changed = true;
        }
      } catch {
        // 개별 사령관 상태 조회 실패 시 기존 openAsks 값을 유지한다.
      }
    });
    if (changed && isBucketActive(bucket, gen)) {
      emitActors();
    }
  };

  const hydrateObjectivesForCommodores = async (
    bucket: ConnectionBucket,
    gen: number,
    list: readonly ConsoleCommodoreSummary[],
    force = false,
  ): Promise<void> => {
    const targets = force
      ? list
      : list.filter((row) => !bucket.objectivesHydratedIds.has(row.commodoreId));
    if (targets.length === 0) return;

    let changed = false;
    bucket.objectivesHydrationInFlight += 1;
    try {
      await runWithConcurrency(targets, MAX_HYDRATE_CONCURRENCY, async (row) => {
        if (!isBucketActive(bucket, gen)) return;
        if (!force && bucket.objectivesHydratedIds.has(row.commodoreId)) return;
        const startSeq = bucket.objectivesSseSeq;
        try {
          const response = await transport.request(bucket.descriptor.id, OBJECTIVES_STATE_API_PATH, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ commodoreId: row.commodoreId }),
          });
          if (!isBucketActive(bucket, gen)) return;
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
          const payload = (await response.json()) as { readonly objectives?: unknown };
          if (!isBucketActive(bucket, gen)) return;
          if (!Array.isArray(payload?.objectives)) return;
          bucket.objectivesHydratedIds.add(row.commodoreId);
          const map = new Map<string, Objective>();
          for (const candidate of payload.objectives) {
            if (isObjectiveLike(candidate) && !candidate.archived && !candidate.removed) {
              const removedSeq = bucket.removedObjectiveSseSeqById.get(candidate.id) ?? 0;
              if (removedSeq > startSeq) continue;
              map.set(candidate.id, candidate);
            }
          }
          const sseUpdates = bucket.objectiveSseUpdatesByCommodoreId.get(row.commodoreId);
          if (sseUpdates) {
            for (const [objectiveId, update] of [...sseUpdates.entries()]) {
              if (update.seq > startSeq) {
                if (update.objective === null) {
                  map.delete(objectiveId);
                } else {
                  map.set(objectiveId, update.objective);
                }
              } else {
                sseUpdates.delete(objectiveId);
              }
            }
            if (sseUpdates.size === 0) {
              bucket.objectiveSseUpdatesByCommodoreId.delete(row.commodoreId);
            }
          }
          if (map.size > 0) {
            bucket.objectivesByCommodoreId.set(row.commodoreId, map);
          } else {
            bucket.objectivesByCommodoreId.delete(row.commodoreId);
          }
          if (recomputeObjectiveSignal(bucket, row.commodoreId)) {
            changed = true;
          }
        } catch {
          // 개별 사령관 목표 상태 조회 실패 시 기존 목표 투영 값을 유지한다.
        }
      });
    } finally {
      bucket.objectivesHydrationInFlight = Math.max(0, bucket.objectivesHydrationInFlight - 1);
      if (bucket.objectivesHydrationInFlight === 0) {
        bucket.objectiveSseUpdatesByCommodoreId.clear();
        bucket.removedObjectiveSseSeqById.clear();
      }
    }
    if (recomputeApprovalCounts(bucket)) {
      changed = true;
    }
    if (changed && isBucketActive(bucket, gen)) {
      emitActors();
    }
  };

  const fetchCommodoreListNow = (bucket: ConnectionBucket, gen: number, forceHydrate = false): Promise<void> => {
    if (bucket.listRefreshInFlight) {
      bucket.listRefreshAgain = true;
      if (forceHydrate) bucket.listRefreshForceAgain = true;
      return bucket.listRefreshInFlight;
    }
    let currentForce = forceHydrate;
    const task = (async () => {
      do {
        const shouldForce = currentForce;
        bucket.listRefreshAgain = false;
        bucket.listRefreshForceAgain = false;
        currentForce = false;
        if (!isBucketActive(bucket, gen)) return;
        try {
          const response = await transport.request(bucket.descriptor.id, COMMODORE_ROUTES.list, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: "{}",
          });
          if (!isBucketActive(bucket, gen)) return;
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
          const payload = (await response.json()) as Partial<CommodoreListResponse>;
          if (!isBucketActive(bucket, gen)) return;
          const rawList = Array.isArray(payload?.commodores) ? payload.commodores : [];
          bucket.commodores = rawList.filter(isCommodoreSummaryLike);
          const validIds = new Set(bucket.commodores.map((row) => row.commodoreId));
          for (const key of [...bucket.openAsksByCommodoreId.keys()]) {
            if (!validIds.has(key)) {
              bucket.openAsksByCommodoreId.delete(key);
              bucket.asksSseVersionByCommodoreId.delete(key);
              bucket.asksHydratedIds.delete(key);
            }
          }
          for (const key of [...bucket.objectivesByCommodoreId.keys()]) {
            if (!validIds.has(key)) {
              bucket.objectivesByCommodoreId.delete(key);
              bucket.objectiveSignalsByCommodoreId.delete(key);
              bucket.objectiveSseUpdatesByCommodoreId.delete(key);
              bucket.objectivesHydratedIds.delete(key);
            }
          }
          recomputeApprovalCounts(bucket);
          emitActors();
          await Promise.all([
            hydrateOpenAsksForCommodores(bucket, gen, bucket.commodores, shouldForce),
            hydrateObjectivesForCommodores(bucket, gen, bucket.commodores, shouldForce),
          ]);
        } catch {
          // 일시적 연결 오류 시 마지막 정상 목록을 유지하고 SSE 재연결 시 재조회한다.
        }
        currentForce = bucket.listRefreshForceAgain;
      } while (bucket.listRefreshAgain && isBucketActive(bucket, gen));
    })().finally(() => {
      if (bucket.listRefreshInFlight === task) {
        bucket.listRefreshInFlight = null;
      }
    });
    bucket.listRefreshInFlight = task;
    return task;
  };

  const scheduleDebouncedListRefresh = (bucket: ConnectionBucket, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    if (bucket.listRefreshDebounceTimer !== null) return;
    bucket.listRefreshDebounceTimer = scheduleTimer(() => {
      bucket.listRefreshDebounceTimer = null;
      if (!isBucketActive(bucket, gen)) return;
      void fetchCommodoreListNow(bucket, gen, false);
    }, LIST_REFRESH_DEBOUNCE_MS);
  };

  const handleCommodoreEvent = (bucket: ConnectionBucket, ev: CommodoreEvent, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    if (ev.op === "removing" || ev.op === "removed") {
      const prevLen = bucket.commodores.length;
      bucket.commodores = bucket.commodores.filter((row) => row.commodoreId !== ev.commodoreId);
      bucket.openAsksByCommodoreId.delete(ev.commodoreId);
      bucket.asksSseVersionByCommodoreId.delete(ev.commodoreId);
      bucket.asksHydratedIds.delete(ev.commodoreId);
      bucket.objectivesByCommodoreId.delete(ev.commodoreId);
      bucket.objectiveSignalsByCommodoreId.delete(ev.commodoreId);
      bucket.objectiveSseUpdatesByCommodoreId.delete(ev.commodoreId);
      bucket.objectivesHydratedIds.delete(ev.commodoreId);
      recomputeApprovalCounts(bucket);
      if (bucket.commodores.length !== prevLen) emitActors();
      return;
    }
    if (ev.op === "run") {
      let matched = false;
      let startedTurn = false;
      bucket.commodores = bucket.commodores.map((row) => {
        if (row.commodoreId !== ev.commodoreId) return row;
        matched = true;
        if (row.run.phase !== "turn" && ev.run.phase === "turn") {
          startedTurn = true;
        }
        return { ...row, run: ev.run };
      });
      if (startedTurn) {
        recordCommandReaction(bucket, ev.commodoreId, "wave");
      }
      if (matched) {
        emitActors();
      } else {
        scheduleDebouncedListRefresh(bucket, gen);
      }
      return;
    }
    if (ev.op === "state") {
      if (ev.change === "asks" || ev.change === "clear") {
        bucket.asksSseVersionByCommodoreId.set(
          ev.commodoreId,
          (bucket.asksSseVersionByCommodoreId.get(ev.commodoreId) ?? 0) + 1,
        );
        bucket.asksHydratedIds.add(ev.commodoreId);
        const asks = Array.isArray(ev.state?.asks) ? ev.state.asks : [];
        const openCount = asks.filter((ask) => ask && !ask.settled).length;
        const prev = bucket.openAsksByCommodoreId.get(ev.commodoreId) ?? 0;
        const hasCommodore = bucket.commodores.some((row) => row.commodoreId === ev.commodoreId);
        if (prev !== openCount) {
          bucket.openAsksByCommodoreId.set(ev.commodoreId, openCount);
          if (hasCommodore) emitActors();
        }
        if (!hasCommodore) {
          scheduleDebouncedListRefresh(bucket, gen);
        }
        return;
      }
      if (
        ev.change === "alias"
        || ev.change === "created"
        || ev.change === "order"
        || ev.change === "theaters"
        || ev.change === "run"
      ) {
        scheduleDebouncedListRefresh(bucket, gen);
      }
    }
  };

  const recordObjectiveSseUpdate = (
    bucket: ConnectionBucket,
    commodoreId: string,
    objectiveId: string,
    objective: Objective | null,
  ): void => {
    if (bucket.objectivesHydrationInFlight <= 0) return;
    bucket.objectivesSseSeq += 1;
    const seq = bucket.objectivesSseSeq;
    let updates = bucket.objectiveSseUpdatesByCommodoreId.get(commodoreId);
    if (!updates) {
      updates = new Map();
      bucket.objectiveSseUpdatesByCommodoreId.set(commodoreId, updates);
    }
    updates.set(objectiveId, { seq, objective });
    if (objective === null) {
      bucket.removedObjectiveSseSeqById.set(objectiveId, seq);
    } else {
      bucket.removedObjectiveSseSeqById.delete(objectiveId);
    }
  };

  const handleObjectiveEvent = (bucket: ConnectionBucket, ev: ObjectiveEvent, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    let map = bucket.objectivesByCommodoreId.get(ev.commodoreId);
    const prevObjective = map?.get(ev.objectiveId) ?? null;
    let reacted = false;
    if (ev.op === "remove" || ev.objective?.removed || ev.objective?.archived) {
      recordObjectiveSseUpdate(bucket, ev.commodoreId, ev.objectiveId, null);
      map?.delete(ev.objectiveId);
      if (map && map.size === 0) bucket.objectivesByCommodoreId.delete(ev.commodoreId);
    } else if (ev.objective && isObjectiveLike(ev.objective)) {
      recordObjectiveSseUpdate(bucket, ev.commodoreId, ev.objective.id, ev.objective);
      if (!map) {
        map = new Map<string, Objective>();
        bucket.objectivesByCommodoreId.set(ev.commodoreId, map);
      }
      map.set(ev.objective.id, ev.objective);
      if (
        bucket.objectivesHydratedIds.has(ev.commodoreId)
        && ((!prevObjective?.done && ev.objective.done !== null)
          || (!prevObjective?.awaitingHandoff && ev.objective.awaitingHandoff === true))
      ) {
        recordCommandReaction(bucket, ev.commodoreId, "cheer");
        reacted = true;
      }
    } else {
      return;
    }
    const signalChanged = recomputeObjectiveSignal(bucket, ev.commodoreId);
    const approvalChanged = recomputeApprovalCounts(bucket);
    if ((signalChanged || approvalChanged || reacted) && bucket.commodores.some((row) => row.commodoreId === ev.commodoreId)) {
      emitActors();
    }
  };

  const handleObjectiveRemovedById = (bucket: ConnectionBucket, objectiveId: string, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    let seq = 0;
    if (bucket.objectivesHydrationInFlight > 0) {
      bucket.objectivesSseSeq += 1;
      seq = bucket.objectivesSseSeq;
      bucket.removedObjectiveSseSeqById.set(objectiveId, seq);
    }
    let changed = false;
    for (const [commodoreId, map] of [...bucket.objectivesByCommodoreId.entries()]) {
      if (!map.delete(objectiveId)) continue;
      if (seq > 0) {
        let updates = bucket.objectiveSseUpdatesByCommodoreId.get(commodoreId);
        if (!updates) {
          updates = new Map();
          bucket.objectiveSseUpdatesByCommodoreId.set(commodoreId, updates);
        }
        updates.set(objectiveId, { seq, objective: null });
      }
      if (map.size === 0) bucket.objectivesByCommodoreId.delete(commodoreId);
      if (recomputeObjectiveSignal(bucket, commodoreId)) changed = true;
    }
    if (recomputeApprovalCounts(bucket)) changed = true;
    if (changed) emitActors();
  };

  const handleApprovalSnapshotPayload = (bucket: ConnectionBucket, raw: string, gen: number): void => {
    if (!isBucketActive(bucket, gen)) return;
    try {
      const parsed: unknown = JSON.parse(raw);
      const wasInitialized = bucket.approvalsInitialized;
      const prevCounts = wasInitialized ? new Map(bucket.approvalCountsByCommodoreId) : null;
      bucket.approvalsStreamed = true;
      bucket.approvalsInitialized = true;
      bucket.approvals = parsePendingApprovals(parsed);
      const changed = recomputeApprovalCounts(bucket);
      let reacted = false;
      if (prevCounts) {
        for (const [cid, prevCount] of prevCounts.entries()) {
          if (prevCount > 0 && (bucket.approvalCountsByCommodoreId.get(cid) ?? 0) < prevCount) {
            recordCommandReaction(bucket, cid, "clap");
            reacted = true;
          }
        }
      }
      if ((changed || reacted) && bucket.commodores.length > 0) {
        emitActors();
      }
    } catch {
      // 잘못된 승인 스냅숏 프레임은 무시한다.
    }
  };

  const scheduleSseReconnect = (bucket: ConnectionBucket, gen: number): void => {
    if (!isBucketActive(bucket, gen) || !visible) return;
    if (bucket.reconnectTimer !== null) {
      cancelTimer(bucket.reconnectTimer);
      bucket.reconnectTimer = null;
    }
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** bucket.reconnectAttempt);
    bucket.reconnectAttempt = Math.min(bucket.reconnectAttempt + 1, 6);
    bucket.reconnectTimer = scheduleTimer(() => {
      bucket.reconnectTimer = null;
      if (!isBucketActive(bucket, gen) || !visible) return;
      bucket.approvalsStreamed = false;
      startSse(bucket, gen);
      void fetchCommodoreListNow(bucket, gen, true);
      void fetchApprovals(bucket, gen, true);
      if (Date.now() - bucket.avatarLoadedAt > AVATAR_STALE_MS) {
        void fetchAvatars(bucket, gen);
      }
      if (isHomeBucket(bucket) && Date.now() - bucket.settingsLoadedAt > AVATAR_STALE_MS) {
        void fetchGlobalSettings(bucket, gen);
      }
    }, delay);
  };

  const startSse = (bucket: ConnectionBucket, gen: number): void => {
    stopBucketSse(bucket);
    if (!isBucketActive(bucket, gen)) return;
    const controller = new AbortController();
    bucket.sseController = controller;

    void (async () => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      const onAbort = (): void => {
        if (reader) {
          void reader.cancel().catch(() => {});
        }
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const response = await transport.request(bucket.descriptor.id, OBJECTIVES_EVENTS_PATH, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (!isBucketActive(bucket, gen) || controller.signal.aborted) return;
        if (!response.ok || response.headers.get(RELAY_ERROR_HEADER) || !response.body) {
          if (bucket.sseController === controller) bucket.sseController = null;
          scheduleSseReconnect(bucket, gen);
          return;
        }

        bucket.reconnectAttempt = 0;
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "message";
        let dataLines: string[] = [];

        const flushFrame = (): void => {
          if (dataLines.length === 0) {
            eventName = "message";
            return;
          }
          const payload = dataLines.join("\n");
          const name = eventName || "message";
          eventName = "message";
          dataLines = [];
          if (!isBucketActive(bucket, gen) || controller.signal.aborted) return;
          if (name === COMMODORE_CHANNEL) {
            const parsed = parseCommodoreEvent(payload);
            if (parsed) {
              handleCommodoreEvent(bucket, parsed, gen);
            } else {
              const tfEvent = parseTaskforceEvent(payload);
              if (tfEvent) handleTaskforceEvent(bucket, tfEvent, gen);
            }
          } else if (name === OBJECTIVE_CHANNEL) {
            const parsed = parseObjectiveEvent(payload);
            if (parsed) handleObjectiveEvent(bucket, parsed, gen);
          } else if (name === APPROVAL_CHANNEL) {
            handleApprovalSnapshotPayload(bucket, payload, gen);
          } else if (name === APPROVAL_NOTICE_CHANNEL) {
            void fetchApprovals(bucket, gen, true);
          } else if (
            name === "theater:registered"
            || name === "theater:forgotten"
            || name === "theater:restored"
            || name === "theater:updated"
          ) {
            scheduleDebouncedListRefresh(bucket, gen);
          } else if (name.startsWith("taskforce:")) {
            const tfEvent = parseTaskforceEvent(payload, name);
            if (tfEvent) handleTaskforceEvent(bucket, tfEvent, gen);
          } else if (name === "objective:archived" || name === OBJECTIVE_PURGED_EVENT) {
            const objectiveId = parseObjectiveIdPayload(payload);
            if (objectiveId) handleObjectiveRemovedById(bucket, objectiveId, gen);
          } else if (name === "objective:restored") {
            if (bucket.commodores.length > 0) {
              void hydrateObjectivesForCommodores(bucket, gen, bucket.commodores, true);
            }
          }
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (!isBucketActive(bucket, gen) || controller.signal.aborted) break;
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/u);
          buffer = lines.pop() ?? "";
          for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i]!;
            if (line.length === 0) {
              flushFrame();
            } else if (!line.startsWith(":")) {
              const colon = line.indexOf(":");
              const field = colon === -1 ? line : line.slice(0, colon);
              const rawVal = colon === -1 ? "" : line.slice(colon + 1);
              const val = rawVal.startsWith(" ") ? rawVal.slice(1) : rawVal;
              if (field === "event") eventName = val;
              else if (field === "data") dataLines.push(val);
            }
          }
        }
        if (isBucketActive(bucket, gen) && !controller.signal.aborted) {
          if (bucket.sseController === controller) bucket.sseController = null;
          scheduleSseReconnect(bucket, gen);
        }
      } catch {
        if (isBucketActive(bucket, gen) && !controller.signal.aborted) {
          if (bucket.sseController === controller) bucket.sseController = null;
          scheduleSseReconnect(bucket, gen);
        }
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
        if (bucket.sseController === controller) {
          bucket.sseController = null;
        }
        if (reader) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
      }
    })();
  };

  const bootBucket = (bucket: ConnectionBucket): void => {
    bucket.generation += 1;
    const gen = bucket.generation;
    clearBucketTimers(bucket);
    stopBucketSse(bucket);
    bucket.listRefreshInFlight = null;
    bucket.listRefreshAgain = false;
    bucket.listRefreshForceAgain = false;
    bucket.reconnectAttempt = 0;
    bucket.commodores = [];
    bucket.avatarBook = null;
    bucket.avatarLoadedAt = 0;
    bucket.avatarFetchSeq += 1;
    bucket.settingsLoadedAt = 0;
    bucket.settingsFetchSeq += 1;
    bucket.openAsksByCommodoreId.clear();
    bucket.asksSseVersionByCommodoreId.clear();
    bucket.asksHydratedIds.clear();
    bucket.objectivesByCommodoreId.clear();
    bucket.objectiveSignalsByCommodoreId.clear();
    bucket.objectivesSseSeq = 0;
    bucket.objectivesHydrationInFlight = 0;
    bucket.objectiveSseUpdatesByCommodoreId.clear();
    bucket.removedObjectiveSseSeqById.clear();
    bucket.objectivesHydratedIds.clear();
    bucket.approvals = [];
    bucket.approvalCountsByCommodoreId.clear();
    bucket.approvalsStreamed = false;
    bucket.approvalsInitialized = false;
    bucket.taskforceMembersById.clear();
    bucket.taskforceUnreadByTaskforceId.clear();
    bucket.taskforceUnreadCommodoreIds.clear();
    bucket.lastCommandReactionByCommodoreId.clear();

    void fetchCommodoreListNow(bucket, gen, false);
    void fetchAvatars(bucket, gen);
    void fetchApprovals(bucket, gen, false);
    void fetchTaskforces(bucket, gen);
    if (isHomeBucket(bucket)) {
      void fetchGlobalSettings(bucket, gen);
    }
    if (visible) {
      startSse(bucket, gen);
    }
  };

  const reconcileConnections = (): void => {
    if (disposed) return;
    const nextDescriptors = normalizeConnections(homeConnectionId, explicitConnections);
    const nextIds = new Set(nextDescriptors.map((d) => d.id));
    const nextOrder = nextDescriptors.map((d) => d.id);

    let removedAny = false;
    for (const [id, bucket] of [...buckets.entries()]) {
      if (!nextIds.has(id)) {
        disposeBucket(bucket);
        buckets.delete(id);
        removedAny = true;
      }
    }

    let metaChanged = false;
    const added: ConnectionBucket[] = [];
    for (const desc of nextDescriptors) {
      const existing = buckets.get(desc.id);
      if (existing) {
        if (existing.descriptor.kind !== desc.kind || existing.descriptor.label !== desc.label) {
          existing.descriptor = desc;
          metaChanged = true;
        }
      } else {
        const created = createConnectionBucket(desc);
        seedBucketSeenTaskforceSeq(created);
        buckets.set(desc.id, created);
        added.push(created);
      }
    }

    const orderChanged =
      connectionOrder.length !== nextOrder.length
      || connectionOrder.some((id, idx) => id !== nextOrder[idx]);
    connectionOrder = nextOrder;

    if (buckets.size === 0) {
      emitAvatarFuzz(DEFAULT_AVATAR_FUZZ);
      emitActors();
      return;
    }

    for (const bucket of added) {
      bootBucket(bucket);
    }

    if (removedAny || metaChanged || orderChanged) {
      emitActors();
    }
  };

  reconcileConnections();

  return {
    getActors() {
      return currentActors;
    },

    getAvatarFuzz() {
      return avatarFuzz;
    },

    setHomeConnectionId(nextId) {
      const normalized = typeof nextId === "string" && nextId.trim().length > 0 ? nextId.trim() : null;
      if (normalized === homeConnectionId) return;
      homeConnectionId = normalized;
      reconcileConnections();
    },

    setConnections(nextConnections) {
      explicitConnections = nextConnections;
      reconcileConnections();
    },

    setLocale(nextLocale) {
      if (!nextLocale || nextLocale === locale) return;
      locale = nextLocale;
      if (currentActors.length > 0) emitActors();
    },

    setVisible(nextVisible) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (disposed || buckets.size === 0) return;
      if (!visible) {
        for (const bucket of buckets.values()) {
          clearBucketTimers(bucket);
          stopBucketSse(bucket);
        }
        return;
      }
      for (const bucket of buckets.values()) {
        const gen = bucket.generation;
        bucket.approvalsStreamed = false;
        void fetchCommodoreListNow(bucket, gen, true);
        void fetchApprovals(bucket, gen, true);
        void fetchTaskforces(bucket, gen);
        if (Date.now() - bucket.avatarLoadedAt > AVATAR_STALE_MS) {
          void fetchAvatars(bucket, gen);
        }
        if (isHomeBucket(bucket) && Date.now() - bucket.settingsLoadedAt > AVATAR_STALE_MS) {
          void fetchGlobalSettings(bucket, gen);
        }
        if (!bucket.sseController || bucket.sseController.signal.aborted) {
          startSse(bucket, gen);
        }
      }
    },

    setCommodoreGifts(nextGifts) {
      const sanitized = sanitizeWorldCommodoreGifts(nextGifts);
      if (areWorldCommodoreGiftsEqual(commodoreGifts, sanitized)) return;
      commodoreGifts = sanitized;
      if (currentActors.length > 0) emitActors();
    },

    invalidateAppearance(kind) {
      if (disposed || buckets.size === 0) return;
      if (!visible) {
        for (const bucket of buckets.values()) {
          if (kind === "avatarFuzz" && isHomeBucket(bucket)) {
            bucket.settingsFetchSeq += 1;
            bucket.settingsLoadedAt = 0;
          } else if (kind === "avatars") {
            bucket.avatarFetchSeq += 1;
            bucket.avatarLoadedAt = 0;
          }
        }
        return;
      }
      for (const bucket of buckets.values()) {
        const gen = bucket.generation;
        if (kind === "avatarFuzz" && isHomeBucket(bucket)) {
          void fetchGlobalSettings(bucket, gen);
        } else if (kind === "avatars") {
          void fetchAvatars(bucket, gen);
        }
      }
    },

    markTaskforceSeen(input) {
      if (disposed || buckets.size === 0 || !input) return;
      const taskforceId = typeof input.taskforceId === "string" ? input.taskforceId.trim() : "";
      if (!taskforceId) return;
      const targetConnId = typeof input.connectionId === "string" && input.connectionId.trim().length > 0
        ? input.connectionId.trim()
        : null;
      const targetBuckets: ConnectionBucket[] = [];
      if (targetConnId) {
        const exact = buckets.get(targetConnId);
        if (exact) targetBuckets.push(exact);
      } else if (homeConnectionId && buckets.has(homeConnectionId)) {
        targetBuckets.push(buckets.get(homeConnectionId)!);
      } else {
        targetBuckets.push(...buckets.values());
      }
      let anyChanged = false;
      for (const bucket of targetBuckets) {
        bumpTaskforceVersion(bucket, taskforceId);
        if (typeof input.seenSeq === "number" && Number.isFinite(input.seenSeq) && input.seenSeq > 0) {
          const nextSeq = Math.floor(input.seenSeq);
          const prevSeq = bucket.seenTaskforceSeqById.get(taskforceId) ?? 0;
          if (nextSeq > prevSeq) {
            bucket.seenTaskforceSeqById.set(taskforceId, nextSeq);
          }
        }
        const hadUnread = bucket.taskforceUnreadByTaskforceId.delete(taskforceId);
        if (hadUnread && recomputeTaskforceUnread(bucket)) {
          anyChanged = true;
        }
      }
      if (anyChanged) {
        emitActors();
      }
    },

    async refreshNow() {
      if (disposed || buckets.size === 0) return;
      await Promise.all(
        [...buckets.values()].map((bucket) => {
          const gen = bucket.generation;
          const tasks: Array<Promise<void>> = [
            fetchCommodoreListNow(bucket, gen, true),
            fetchAvatars(bucket, gen),
            fetchApprovals(bucket, gen, true),
            fetchTaskforces(bucket, gen),
          ];
          if (isHomeBucket(bucket)) {
            tasks.push(fetchGlobalSettings(bucket, gen));
          }
          return Promise.all(tasks);
        }),
      );
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const bucket of buckets.values()) {
        disposeBucket(bucket);
      }
      buckets.clear();
      connectionOrder = [];
      currentActors = [];
    },
  };
}
