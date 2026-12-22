import type { TaskforceEvent } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  type CommodoreAsk,
  type CommodoreEvent,
  type CommodoreRunStep,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { reviewReason, waitingActions, type WaitingAction } from "./companion-waiting.js";
import { isObjectiveStarted } from "@fleet-console/protocol/features/objectives/shared/board-state";
import { OBJECTIVE_PURGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import {
  OBJECTIVE_CHANNEL,
  type Objective,
  type ObjectiveEvent,
} from "@fleet-console/protocol/features/objectives/shared/types";
import {
  AVATARS_API_PATH,
  isWorldAdmiralHat,
  sanitizeAvatarBook,
  type AvatarBook,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import {
  DEFAULT_WORLD_WEATHER_MODE,
  THE_WORLD_CHANNEL,
  THE_WORLD_STATE_PATH,
  sanitizeWorldWeatherMode,
  type TheWorldEvent,
  type TheWorldStateResponse,
  type WorldWeatherMode,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  APPROVAL_CHANNEL,
  APPROVAL_LIST_ROUTE,
  APPROVAL_NOTICE_CHANNEL,
  type ApprovalRequestView,
  type ApprovalSnapshot,
} from "@fleet-console/protocol/foundation/approval/contract";

import { createCompanionAdmiralSource, RELAY_ERROR_HEADER, type CompanionAdmiralSource } from "./companion-admiral-source.js";
import { createRoomDirectory, type CompanionRoom } from "./companion-rooms.js";

import {
  projectWorldCommodoreActor,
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
} from "../shared/companion-types.js";

/**
 * 데스크톱 컴패니언 오버레이용 실제 사령관·아바타·승인 데이터 소스.
 *
 * - 호스트가 주입한 `CompanionHostTransport` 포트로 계약 경로(`/api/v1/commodore/list`,
 *   `/api/v1/avatars`, `/api/v1/approvals/list`)와 통합 실시간 이벤트 WebSocket(`"events"`)만 소비한다.
 * - 다중 연결(`connections`: Home + Remote + WSL)을 구독·집계하며, `connections` 생략 시
 *   `homeConnectionId` 1건으로 하위호환 폴백한다.
 * - P2: 목록 갱신 시 이벤트로 이미 동기화된 사령관의 중복 `2×N` POST 폭발을 차단하고
 *   미조회 대상만 동시성 제한·디바운스로 증분 조회한다.
 */

const OBJECTIVES_STATE_API_PATH = "/api/v1/objectives/state";
const COMMODORE_STATE_API_PATH = "/api/v1/commodore/state";
const APPROVALS_LIST_API_PATH = `/api/v1/${APPROVAL_LIST_ROUTE}`;
const AVATAR_STALE_MS = 60_000;
const LIST_REFRESH_DEBOUNCE_MS = 120;
const MAX_HYDRATE_CONCURRENCY = 4;

export interface CompanionCommodoreSourceOptions {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly transport: CompanionHostTransport;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly onRoomsChanged?: (rooms: readonly CompanionRoom[]) => void;
  readonly onActorsChanged?: ((actors: readonly CompanionActorSpec[]) => void) | undefined;
  readonly onAvatarFuzzChanged?: ((fuzz: number) => void) | undefined;
}

export interface CompanionCommodoreSource {
  getWaitingActions(connectionId: string, commodoreId: string): readonly WaitingAction[];
  getActors(): readonly CompanionActorSpec[];
  /** 설정을 기다리는 동안은 undefined, 활성 제독이 없으면 null. */
  getSummonAdmiral(waitForSettings?: boolean): CompanionActorSpec | null | undefined;
  getAvatarFuzz(): number;
  setHomeConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[] | undefined): void;
  setLocale(locale: string): void;
  setVisible(visible: boolean): void;
  /** 해당 외형 원천(`avatarFuzz` 또는 `avatars`)이 성공 저장됐을 때 그 원천만 다시 읽는다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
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
  weatherMode: WorldWeatherMode;
  worldStateFetchSeq: number;
  readonly giftHatByCommodoreId: Map<string, WorldAdmiralHat>;
  readonly worldSseVersionByCommodoreId: Map<string, number>;
  avatarBook: AvatarBook | null;
  avatarLoadedAt: number;
  avatarFetchSeq: number;
  readonly pendingAsks: Map<string, readonly CommodoreAsk[]>;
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
  readonly lastCommandReactionByCommodoreId: Map<string, CompanionCommandReactionEvent>;
  listRefreshInFlight: Promise<void> | null;
  listRefreshAgain: boolean;
  listRefreshForceAgain: boolean;
  listRefreshDebounceTimer: ReturnType<typeof setTimeout> | null;
}

export function deriveObjectiveSignal(objectives: Iterable<Objective>): CompanionObjectiveSignal {
  let hasActiveObjective = false;
  let hasObjectiveAttention = false;
  let objectiveWorkStep: CommodoreRunStep | null = null;

  for (const obj of objectives) {
    if (!obj || obj.removed || obj.archived) continue;
    if (reviewReason(obj) !== null) hasObjectiveAttention = true;
    const isRunning = !obj.done
      && obj.stoppedAt === null
      && isObjectiveStarted(obj)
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

type CompanionCommodore = CompanionActorSpec & { readonly role: "commodore" };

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
  lastCommandReactionByCommodoreId?: ReadonlyMap<string, CompanionCommandReactionEvent>,
  weatherMode: WorldWeatherMode = DEFAULT_WORLD_WEATHER_MODE,
): readonly CompanionCommodore[] {
  const actors: CompanionCommodore[] = [];
  const isRemoteConnection = connectionMeta?.kind !== undefined && connectionMeta.kind !== "home";
  const scopedGifts: Record<string, WorldAdmiralHat> = {};
  for (let i = 0; i < commodores.length; i += 1) {
    const row = commodores[i]!;
    const cid = row.commodoreId;
    if (isWorldAdmiralHat(row.world?.giftHat)) {
      scopedGifts[cid] = row.world.giftHat;
      continue;
    }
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
      weatherMode,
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

function parseCommodoreEvent(raw: string): CommodoreEvent | TaskforceEvent | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.op !== "string") return null;
    if (rec.op.startsWith("taskforce-") && typeof rec.taskforceId === "string") return parsed as TaskforceEvent;
    return typeof rec.commodoreId === "string" ? parsed as CommodoreEvent : null;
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
    weatherMode: DEFAULT_WORLD_WEATHER_MODE,
    worldStateFetchSeq: 0,
    giftHatByCommodoreId: new Map(),
    worldSseVersionByCommodoreId: new Map(),
    avatarBook: null,
    avatarLoadedAt: 0,
    avatarFetchSeq: 0,
    pendingAsks: new Map(),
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
    lastCommandReactionByCommodoreId: new Map(),
    listRefreshInFlight: null,
    listRefreshAgain: false,
    listRefreshForceAgain: false,
    listRefreshDebounceTimer: null,
  };
}

export function createCompanionCommodoreSource(
  options: CompanionCommodoreSourceOptions,
): CompanionCommodoreSource {
  const transport = options.transport;
  const rooms = options.onRoomsChanged ? createRoomDirectory(transport, options.onRoomsChanged) : null;
  const scheduleTimer = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
  const cancelTimer = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);

  let locale = options.locale ?? "ko";
  let visible = options.visible ?? true;
  let disposed = false;

  const buckets = new Map<string, ConnectionBucket>();
  let connectionOrder: string[] = [];
  let admiralSource: CompanionAdmiralSource | null = null;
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

  const clearBucketTimers = (bucket: ConnectionBucket): void => {
    if (bucket.listRefreshDebounceTimer !== null) {
      cancelTimer(bucket.listRefreshDebounceTimer);
      bucket.listRefreshDebounceTimer = null;
    }
  };

  const disposeBucket = (bucket: ConnectionBucket): void => {
    rooms?.remove(bucket.descriptor.id);
    bucket.generation += 1;
    bucket.worldStateFetchSeq += 1;
    bucket.avatarFetchSeq += 1;
    clearBucketTimers(bucket);
    bucket.commodores = [];
    bucket.weatherMode = DEFAULT_WORLD_WEATHER_MODE;
    bucket.giftHatByCommodoreId.clear();
    bucket.worldSseVersionByCommodoreId.clear();
    bucket.avatarBook = null;
    bucket.pendingAsks.clear();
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
    bucket.lastCommandReactionByCommodoreId.clear();
  };

  const recomputeObjectiveSignal = (bucket: ConnectionBucket, commodoreId: string): boolean => {
    const map = bucket.objectivesByCommodoreId.get(commodoreId);
    const next = map && map.size > 0 ? deriveObjectiveSignal(map.values()) : EMPTY_OBJECTIVE_SIGNAL;
    const prev = bucket.objectiveSignalsByCommodoreId.get(commodoreId) ?? EMPTY_OBJECTIVE_SIGNAL;
    // A changed title, hold reason or prerequisite can matter even with unchanged counts.
    if (objectiveSignalsEqual(prev, next)) return next.hasObjectiveAttention || bucket.pendingAsks.has(commodoreId);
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

  const emitActors = (): void => {
    const next: CompanionActorSpec[] = [];
    for (const connId of connectionOrder) {
      const bucket = buckets.get(connId);
      if (!bucket) continue;
      let asks = bucket.openAsksByCommodoreId;
      const questions = admiralSource?.getSnapshot(connId)?.questions;
      if (questions?.size) {
        const delegated = new Map<string, number>();
        for (const { commodoreId, count } of questions.values()) {
          delegated.set(commodoreId, (delegated.get(commodoreId) ?? 0) + count);
        }
        asks = new Map(asks);
        for (const [id, count] of delegated) asks.set(id, Math.max(count, asks.get(id) ?? 0));
      }
      const bucketGifts: Record<string, WorldAdmiralHat> = {};
      for (const [cid, hat] of bucket.giftHatByCommodoreId.entries()) {
        bucketGifts[buildCompanionActorKey(bucket.descriptor.id, cid)] = hat;
      }
      const projected = projectCommodoresToCompanionActors(
        bucket.descriptor.id,
        bucket.commodores,
        bucket.avatarBook,
        asks,
        locale,
        bucketGifts,
        bucket.objectiveSignalsByCommodoreId,
        bucket.approvalCountsByCommodoreId,
        { kind: bucket.descriptor.kind, label: bucket.descriptor.label },
        bucket.lastCommandReactionByCommodoreId,
        bucket.weatherMode,
      );
      for (let i = 0; i < projected.length; i += 1) {
        next.push(projected[i]!);
      }
      const admiral = admiralSource?.getActors().find(actor => actor.connectionId === connId);
      if (admiral) next.push(admiral);
    }
    currentActors = next;
    options.onActorsChanged?.(next);
  };

  const applyBucketGiftHat = (
    bucket: ConnectionBucket,
    commodoreId: string,
    rawHat: unknown,
  ): boolean => {
    const nextHat = isWorldAdmiralHat(rawHat) ? rawHat : null;
    const prevHat = bucket.giftHatByCommodoreId.get(commodoreId) ?? null;
    if (nextHat === null) {
      bucket.giftHatByCommodoreId.delete(commodoreId);
    } else {
      bucket.giftHatByCommodoreId.set(commodoreId, nextHat);
    }
    let rowChanged = false;
    bucket.commodores = bucket.commodores.map((row) => {
      if (row.commodoreId !== commodoreId) return row;
      const currentRowHat = isWorldAdmiralHat(row.world?.giftHat) ? row.world.giftHat : null;
      if (currentRowHat === nextHat) return row;
      rowChanged = true;
      return {
        ...row,
        world: nextHat !== null ? { giftHat: nextHat } : { giftHat: null },
      };
    });
    return prevHat !== nextHat || rowChanged;
  };

  const fetchWorldState = async (bucket: ConnectionBucket, gen: number): Promise<void> => {
    const seq = ++bucket.worldStateFetchSeq;
    try {
      const response = await transport.request(bucket.descriptor.id, THE_WORLD_STATE_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!isBucketActive(bucket, gen) || seq !== bucket.worldStateFetchSeq) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) {
        if (bucket.weatherMode !== DEFAULT_WORLD_WEATHER_MODE) {
          bucket.weatherMode = DEFAULT_WORLD_WEATHER_MODE;
          if (bucket.commodores.length > 0) emitActors();
        }
        return;
      }
      const payload = (await response.json()) as Partial<TheWorldStateResponse>;
      if (!isBucketActive(bucket, gen) || seq !== bucket.worldStateFetchSeq) return;
      const nextMode = sanitizeWorldWeatherMode(payload?.state?.weatherMode, DEFAULT_WORLD_WEATHER_MODE);
      if (bucket.weatherMode !== nextMode) {
        bucket.weatherMode = nextMode;
        if (bucket.commodores.length > 0) emitActors();
      }
    } catch {
      if (!isBucketActive(bucket, gen) || seq !== bucket.worldStateFetchSeq) return;
      if (bucket.weatherMode !== DEFAULT_WORLD_WEATHER_MODE) {
        bucket.weatherMode = DEFAULT_WORLD_WEATHER_MODE;
        if (bucket.commodores.length > 0) emitActors();
      }
    }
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
      const startWorldVersion = bucket.worldSseVersionByCommodoreId.get(row.commodoreId) ?? 0;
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
        // 조회 중 SSE world 이벤트가 먼저 도착했다면 최신 SSE 값을 덮어쓰지 않는다.
        const stateObj = (payload as { state?: { asks?: CommodoreAsk[]; world?: { giftHat?: unknown } } }).state;
        if (
          stateObj
          && typeof stateObj === "object"
          && "world" in stateObj
          && stateObj.world !== undefined
          && (bucket.worldSseVersionByCommodoreId.get(row.commodoreId) ?? 0) === startWorldVersion
        ) {
          if (applyBucketGiftHat(bucket, row.commodoreId, stateObj.world?.giftHat)) {
            changed = true;
          }
        }
        // 조회 중 SSE asks 이벤트가 먼저 도착했다면 최신 SSE 값을 덮어쓰지 않는다.
        if ((bucket.asksSseVersionByCommodoreId.get(row.commodoreId) ?? 0) !== startVersion) return;
        const openCount = extractOpenAsksCountFromStateView(payload);
        if (openCount === null) return;
        const prev = bucket.openAsksByCommodoreId.get(row.commodoreId) ?? 0;
        const asks = stateObj?.asks;
        if (openCount && Array.isArray(asks)) bucket.pendingAsks.set(row.commodoreId, asks.filter(ask => ask && !ask.settled));
        else bucket.pendingAsks.delete(row.commodoreId);
        if (prev !== openCount || openCount > 0) {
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
        const worldStateTask = fetchWorldState(bucket, gen);
        const startWorldVersions = new Map(bucket.worldSseVersionByCommodoreId);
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
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) {
            await worldStateTask;
            return;
          }
          const payload = (await response.json()) as Partial<CommodoreListResponse>;
          if (!isBucketActive(bucket, gen)) return;
          const rawList = Array.isArray(payload?.commodores) ? payload.commodores : [];
          bucket.commodores = rawList.filter(isCommodoreSummaryLike).map((row) => {
            const sseVersion = bucket.worldSseVersionByCommodoreId.get(row.commodoreId) ?? 0;
            const startVersion = startWorldVersions.get(row.commodoreId) ?? 0;
            if (sseVersion !== startVersion) {
              const liveHat = bucket.giftHatByCommodoreId.get(row.commodoreId) ?? null;
              return { ...row, world: { giftHat: liveHat } };
            }
            const summaryHat = isWorldAdmiralHat(row.world?.giftHat) ? row.world.giftHat : null;
            if (summaryHat !== null) {
              bucket.giftHatByCommodoreId.set(row.commodoreId, summaryHat);
            } else {
              bucket.giftHatByCommodoreId.delete(row.commodoreId);
            }
            return row;
          });
          const validIds = new Set(bucket.commodores.map((row) => row.commodoreId));
          const pruneByValidIds = (collection: { keys(): IterableIterator<string>; delete(key: string): boolean }) => {
            for (const key of [...collection.keys()]) {
              if (!validIds.has(key)) collection.delete(key);
            }
          };
          pruneByValidIds(bucket.giftHatByCommodoreId);
          pruneByValidIds(bucket.worldSseVersionByCommodoreId);
          pruneByValidIds(bucket.pendingAsks);
          pruneByValidIds(bucket.openAsksByCommodoreId);
          pruneByValidIds(bucket.asksSseVersionByCommodoreId);
          pruneByValidIds(bucket.asksHydratedIds);
          pruneByValidIds(bucket.objectivesByCommodoreId);
          pruneByValidIds(bucket.objectiveSignalsByCommodoreId);
          pruneByValidIds(bucket.objectiveSseUpdatesByCommodoreId);
          pruneByValidIds(bucket.objectivesHydratedIds);
          pruneByValidIds(bucket.lastCommandReactionByCommodoreId);
          recomputeApprovalCounts(bucket);
          emitActors();
          await Promise.all([
            worldStateTask,
            hydrateOpenAsksForCommodores(bucket, gen, bucket.commodores, shouldForce),
            hydrateObjectivesForCommodores(bucket, gen, bucket.commodores, shouldForce),
          ]);
        } catch {
          await worldStateTask;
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
      bucket.giftHatByCommodoreId.delete(ev.commodoreId);
      bucket.worldSseVersionByCommodoreId.delete(ev.commodoreId);
      bucket.pendingAsks.delete(ev.commodoreId);
      bucket.openAsksByCommodoreId.delete(ev.commodoreId);
      bucket.asksSseVersionByCommodoreId.delete(ev.commodoreId);
      bucket.asksHydratedIds.delete(ev.commodoreId);
      bucket.objectivesByCommodoreId.delete(ev.commodoreId);
      bucket.objectiveSignalsByCommodoreId.delete(ev.commodoreId);
      bucket.objectiveSseUpdatesByCommodoreId.delete(ev.commodoreId);
      bucket.objectivesHydratedIds.delete(ev.commodoreId);
      bucket.lastCommandReactionByCommodoreId.delete(ev.commodoreId);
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
      if (ev.change === "world") {
        bucket.worldSseVersionByCommodoreId.set(
          ev.commodoreId,
          (bucket.worldSseVersionByCommodoreId.get(ev.commodoreId) ?? 0) + 1,
        );
        const hasCommodore = bucket.commodores.some((row) => row.commodoreId === ev.commodoreId);
        const changed = applyBucketGiftHat(bucket, ev.commodoreId, ev.state?.world?.giftHat);
        if (changed && hasCommodore) {
          emitActors();
        }
        if (!hasCommodore) {
          scheduleDebouncedListRefresh(bucket, gen);
        }
        return;
      }
      let worldChanged = false;
      if (ev.state && "world" in ev.state && ev.state.world !== undefined) {
        bucket.worldSseVersionByCommodoreId.set(
          ev.commodoreId,
          (bucket.worldSseVersionByCommodoreId.get(ev.commodoreId) ?? 0) + 1,
        );
        worldChanged = applyBucketGiftHat(bucket, ev.commodoreId, ev.state.world.giftHat);
      }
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
        if (openCount) bucket.pendingAsks.set(ev.commodoreId, asks.filter(ask => ask && !ask.settled));
        else bucket.pendingAsks.delete(ev.commodoreId);
        if (prev !== openCount || openCount > 0 || worldChanged) {
          bucket.openAsksByCommodoreId.set(ev.commodoreId, openCount);
          if (hasCommodore) emitActors();
        }
        if (!hasCommodore) {
          scheduleDebouncedListRefresh(bucket, gen);
        }
        return;
      }
      if (worldChanged && bucket.commodores.some((row) => row.commodoreId === ev.commodoreId)) {
        emitActors();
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

  const dispatchConsoleEvent = (bucket: ConnectionBucket, gen: number, name: string, payload: string): void => {
    if (!isBucketActive(bucket, gen)) return;
    if (name === THE_WORLD_CHANNEL) {
      let parsed: Partial<TheWorldEvent> | null = null;
      try {
        const raw: unknown = JSON.parse(payload);
        if (typeof raw === "object" && raw !== null) {
          parsed = raw as Partial<TheWorldEvent>;
        }
      } catch {
        return;
      }
      if (parsed?.op === "state") {
        bucket.worldStateFetchSeq += 1;
        const nextMode = sanitizeWorldWeatherMode(parsed.state?.weatherMode, DEFAULT_WORLD_WEATHER_MODE);
        if (bucket.weatherMode !== nextMode) {
          bucket.weatherMode = nextMode;
          if (bucket.commodores.length > 0) emitActors();
        }
      }
    } else if (name === COMMODORE_CHANNEL) {
      const parsed = parseCommodoreEvent(payload);
      if (parsed && "taskforceId" in parsed) {
        rooms?.receive(bucket.descriptor.id, parsed);
      } else if (parsed) {
        handleCommodoreEvent(bucket, parsed, gen);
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
    } else if (name === "objective:archived" || name === OBJECTIVE_PURGED_EVENT) {
      const objectiveId = parseObjectiveIdPayload(payload);
      if (objectiveId) handleObjectiveRemovedById(bucket, objectiveId, gen);
    } else if (name === "objective:restored") {
      if (bucket.commodores.length > 0) {
        void hydrateObjectivesForCommodores(bucket, gen, bucket.commodores, true);
      }
    }
  };

  const refreshBucket = (bucket: ConnectionBucket): void => {
    const gen = bucket.generation;
    bucket.approvalsStreamed = false;
    void fetchCommodoreListNow(bucket, gen, true);
    void fetchApprovals(bucket, gen, true);
    if (Date.now() - bucket.avatarLoadedAt > AVATAR_STALE_MS) {
      void fetchAvatars(bucket, gen);
    }
  };

  admiralSource = createCompanionAdmiralSource({
    homeConnectionId: options.homeConnectionId,
    connections: options.connections,
    transport,
    locale: options.locale,
    visible: options.visible,
    setTimeoutImpl: options.setTimeoutImpl,
    clearTimeoutImpl: options.clearTimeoutImpl,
    onActorsChanged: emitActors,
    onAvatarFuzzChanged: options.onAvatarFuzzChanged,
    peer: {
      connections(ordered) {
        connectionOrder = ordered.map((descriptor) => descriptor.id);
        for (const descriptor of ordered) {
          const bucket = buckets.get(descriptor.id);
          if (bucket) bucket.descriptor = descriptor;
          else buckets.set(descriptor.id, createConnectionBucket(descriptor));
        }
      },
      attached(connectionId) {
        const bucket = buckets.get(connectionId)!;
        const gen = bucket.generation;
        void fetchCommodoreListNow(bucket, gen, false);
        void fetchAvatars(bucket, gen);
        void fetchApprovals(bucket, gen, false);
      },
      opened(connectionId) {
        void rooms?.refresh(connectionId);
      },
      refresh(connectionId) {
        refreshBucket(buckets.get(connectionId)!);
      },
      hidden(connectionId) {
        clearBucketTimers(buckets.get(connectionId)!);
      },
      detached(connectionId) {
        const bucket = buckets.get(connectionId);
        if (!bucket) return;
        disposeBucket(bucket);
        buckets.delete(connectionId);
      },
      event(connectionId, name, data) {
        const bucket = buckets.get(connectionId);
        if (bucket) dispatchConsoleEvent(bucket, bucket.generation, name, data);
      },
    },
  });
  const admirals = admiralSource;

  return {
    getWaitingActions(connectionId, commodoreId) {
      const bucket = buckets.get(connectionId);
      return waitingActions(bucket?.pendingAsks.get(commodoreId) ?? [], bucket?.objectivesByCommodoreId.get(commodoreId), locale.startsWith("ko"));
    },
    getActors() {
      return currentActors;
    },

    getSummonAdmiral: admirals.getSummonAdmiral,
    getAvatarFuzz: admirals.getAvatarFuzz,
    setHomeConnectionId: admirals.setHomeConnectionId,
    setConnections: admirals.setConnections,

    setLocale(nextLocale) {
      if (!nextLocale || nextLocale === locale) return;
      locale = nextLocale;
      admirals.setLocale(nextLocale);
      if (currentActors.length > 0) emitActors();
    },

    setVisible(nextVisible) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      admirals.setVisible(nextVisible);
    },

    invalidateAppearance(kind) {
      admirals.invalidateAppearance(kind);
      if (disposed || kind !== "avatars") return;
      for (const bucket of buckets.values()) {
        if (visible) {
          void fetchAvatars(bucket, bucket.generation);
        } else {
          bucket.avatarFetchSeq += 1;
          bucket.avatarLoadedAt = 0;
        }
      }
    },

    async refreshNow() {
      if (disposed) return;
      await Promise.all([
        admirals.refreshNow(),
        ...[...buckets.values()].flatMap((bucket) => [
          fetchCommodoreListNow(bucket, bucket.generation, true),
          fetchAvatars(bucket, bucket.generation),
          fetchApprovals(bucket, bucket.generation, true),
        ]),
      ]);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      admirals.dispose();
      buckets.clear();
      connectionOrder = [];
      currentActors = [];
    },
  };
}
