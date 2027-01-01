import { referenceModes } from "./reference-modes.js";
import type { CommodoreClientHost } from "../../commodore/shared/contracts/client.js";
import type { ObjectivesClientDeps } from "./deps.js";
import { FRESH_SURFACE_ID } from "./surface-ids.js";
import { useSyncExternalStore } from "react";
import { getFleetLead, getFleetMachines, isFleetMachine, onEveryMachine } from "../../../core/client/src/runtime/fleet.js";
import { useMachine } from "../../../core/client/src/runtime/machine-scope.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import {
  isConnectionStoppedError,
  isNoActiveConnectionError,
  NoActiveConnectionError,
  type ServerStore,
} from "../../../core/client/src/runtime/server-store.js";
import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import { readObjectiveSummaries } from "../../../core/client/src/integration/objective-summaries.js";
import { subscribeLiveConsoleChannel, subscribeLiveConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { getServerConsoleState, machineOfObjective, subscribeServerConsoleState } from "../../../core/client/src/integration/store.js";

import { OBJECTIVE_DESCRIPTIONS_CAPABILITY } from "@fleet-console/protocol/api/contract";
import { OBJECTIVE_DESCRIPTIONS_LIMIT, OBJECTIVE_PURGED_EVENT } from "@fleet-console/protocol/features/objectives/shared/records/archive";
import { accessObjective, ApiError, describeObjectives } from "../../execution/client/objective-records.js";
import { serverOfCommodore } from "../../commodore/client/commodore-list.js";
import { forgetObjectiveFollowups } from "./followups.js";
import { readObjectiveLaunch } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ConsoleObjectiveSummary, ObjectiveRuntimeHydration } from "../../execution/shared/client-contract.js";

import { isObjectiveStarted, livePersonHold } from "@fleet-console/protocol/features/objectives/shared/board-state";
import type { Objective, ObjectiveEvent, PersonHoldTarget } from "@fleet-console/protocol/features/objectives/shared/types";

/**
 * 표면·캡션·팔레트가 함께 구독하는 서버별 스토어(`ServerStore.retain("objectives:state")`).
 *
 * 화면은 응답이 아니라 사건으로 갱신된다 — 자기 변경도 `objectives:objective` 프레임으로 들어온다. 그룹은 코어의
 * `group:changed`/`group:removed` 를 같은 스트림에서 듣는다. Objective 의 활동은 호스트 consoleState 가 진실이다.
 * 따로 만든 에이전트 Objective 도 가상 목표로 받아 온다. Objective 이 없는 새 목표는 보드 사건에서 받는다.
 */

export const OBJECTIVES_STATE_RETAIN_KEY = "objectives:state";

interface OwnerState {
  readonly objectives: readonly Objective[];
  readonly loaded: boolean;
  readonly launchAvailable: boolean;
}

export interface RevealTarget {
  readonly objectiveId: string;
  readonly server: ServerStore | null;
  readonly at: number;
}

export interface ObjectiveViewState { readonly detailTab?: string; }

interface LoadRetry {
  readonly permanent: boolean;
  readonly failures: number;
  readonly failedAt: number;
  readonly nextAt: number;
}

interface ObjectivesStateBucket {
  readonly boards: Map<string, OwnerState>;
  boardsRevision: number;
  allObjectivesCachedRev: number;
  allObjectivesSnapshot: readonly Objective[];
  readonly removedOwners: Set<string>;
  readonly prunedOwners: Set<string>;
  readonly removedOwnerObjectiveIds: Map<string, ReadonlySet<string>>;
  /** 착지 예약은 화면에 하나라 함대의 대표 것만 쓴다. */
  reveal: RevealTarget | null;
  // useSyncExternalStore 는 스냅샷의 참조가 같아야 멈춘다 — 호스트의 getObjectiveRecords 가 매번 새 배열을 줄 수 있으므로 여기서 한 번만 받아 둔다.
  objectiveRecordsSnapshot: readonly ConsoleObjectiveSummary[];
  readonly inflight: Map<string, Promise<void>>;
  /** 받으러 간 목표 — 같은 Objective 을 두 번 묻지 않는다. */
  readonly fetching: Set<string>;
  /**
   * 서버가 unknown_objective(404)로 목표가 아니라고 답한 id. 401·네트워크·5xx 같은 일시 거절은 넣지 않고 세션 게이트(`degraded`)가 내려간 뒤 다시 묻는다.
   * 그 id 의 목표 사건이나 영구 삭제가 오기 전에는 지우지 않는다.
   */
  readonly unknownToServer: Set<string>;
  /**
   * 스트림 재연결 뒤 다시 읽어야 할, 이미 읽은 Theater. 서버는 단절 중의 사건을 다시 보내지 않으므로 `loaded` 만 보고 건너뛰면
   * 놓친 변경(정리함의 복원·영구 삭제 등)이 그대로 남는다. 스냅숏 경로가 이 Theater 를 강제로 다시 묻고, 성공하거나 확정 실패하면 지운다.
   * 일시 실패면 남겨 두어 게이트가 내려간 뒤 다시 묻는다.
   */
  readonly refreshAfterReconnect: Set<string>;
  /**
   * `/state` 실패 장부 — 화면 상태가 아니라 재시도 일정이다. 성공하면 지운다. 일시 실패는 `loaded` 를 올리지 않고 기한
   * (2s→×2→30s)까지 기다리고, 확정 실패는 `loaded` 로 정착시켜 그 Theater 가 다시 등록되기 전에는 묻지 않는다.
   */
  readonly loadRetries: Map<string, LoadRetry>;
  /**
   * 세션 일시 거절 게이트 — `/state`·`/objective/get` 이 일시 거절을 받으면 서고, 성공 증거(objectives 요청 성공·스트림 프레임)가
   * 오면 내려간다. 서 있는 동안 스냅숏 경로는 기한이 지난 뒤 탐침 하나만 보내고, `/objective/get` 은 기한까지 보류한다.
   */
  degraded: { readonly failures: number; readonly until: number } | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  retryAt: number;
  generation: number;
  reconnectGeneration: number;
  /**
   * 보관된 Objective 의 요약 — 완료한 목표의 지휘관·구성원은 Core 보관함으로 옮겨져 일반 목록에 없다. 세션 줄이 이름을
   * 잃지 않고 지금의 휴면처럼 서도록, 목표가 가리키는데 목록에 없는 id 만 부작용 없는 describe 로 한 번 읽어 둔다.
   * null 은 삭제·영구 삭제로 더는 없다는 뜻이고, 그 줄은 지금처럼 닫힘으로 선다. 새 문구나 보관 표기는 붙이지 않는다.
   */
  readonly described: Map<string, ConsoleObjectiveSummary | null>;
  readonly describing: Map<string, readonly string[]>;
  combinedSnapshot: readonly ConsoleObjectiveSummary[];
  combinedSource: { readonly active: readonly ConsoleObjectiveSummary[]; readonly revision: number } | null;
  describedRevision: number;
  /** 보관 사건은 진행 중이던 조회 응답보다 우선한다. 복원 사건이 오면 같은 ID를 다시 받는다. */
  readonly objectiveRecordLocations: Map<string, "active" | "archived" | "deleted">;
  /**
   * 완료로 지휘관 Objective 이 보관된 목표들(`/finished`) — 보관된 목표는 `/state` 에서 빠지므로 Theater 마다 따로 읽어 둔다. 완료 목록과
   * 가운데 칸의 완료 화면(범위 넓히기 입력창)이 같은 레코드를 읽는다. 보는 사람의 편의라 메모리에만 둔다.
   */
  readonly finishedByOwner: Map<string, readonly Objective[]>;
  /** 단건 조회(`/objective/get`)로 읽어 둔 보관 목표(미완료 포함) — `/finished` 재로딩으로 지워지지 않는다. */
  readonly archivedById: Map<string, Objective>;
  readonly finishedInflight: Set<string>;
  /** 마지막 읽기가 실패한 Theater — 완료 화면이 오류와 다시 시도를 보인다. 다음 읽기가 성공하면 걷힌다. */
  readonly finishedFailed: Set<string>;
  /** 읽는 사이 다시 낡은 Theater — 그 읽기가 끝나면 한 번 더 읽는다(읽는 중의 응답은 바뀌기 전 목록일 수 있다). */
  readonly finishedDirty: Set<string>;
  readonly finishedPendingBatch: Set<string>;
  finishedBatchQueued: boolean;
  readonly finishedStartedReconnectGen: Map<string, number>;
  mobileFinishedRoster: string;
  finishedRevision: number;
  readonly objectiveRequests: Map<string, Promise<Objective>>;
  readonly views: Map<string, ObjectiveViewState>;
  previousObjective: string | null;
  listedCommodores: Set<string>;
  lastConnection: string;
}

const EMPTY: OwnerState = { objectives: [], loaded: false, launchAvailable: false };
const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const VIEW_DEFAULT: ObjectiveViewState = {};
const MAX_ARCHIVED_BY_ID = 48;
const MAX_RECONNECT_ARCHIVED_REVALIDATIONS = 4;

function rememberArchivedObjective(bucket: ObjectivesStateBucket, objective: Objective): void {
  bucket.archivedById.delete(objective.id);
  bucket.archivedById.set(objective.id, objective);
  while (bucket.archivedById.size > MAX_ARCHIVED_BY_ID) {
    const oldestId = bucket.archivedById.keys().next().value;
    if (oldestId === undefined) break;
    bucket.archivedById.delete(oldestId);
  }
}

function rememberObjectiveLocation(
  bucket: ObjectivesStateBucket,
  objectiveId: string,
  location: "active" | "archived" | "deleted",
): void {
  bucket.describing.delete(objectiveId);
  bucket.objectiveRecordLocations.set(objectiveId, location);
}

function createBucket(): ObjectivesStateBucket {
  return {
    boards: new Map(),
    boardsRevision: 0,
    allObjectivesCachedRev: -1,
    allObjectivesSnapshot: [],
    removedOwners: new Set(),
    prunedOwners: new Set(),
    removedOwnerObjectiveIds: new Map(),
    reveal: null,
    objectiveRecordsSnapshot: [],
    inflight: new Map(),
    fetching: new Set(),
    unknownToServer: new Set(),
    refreshAfterReconnect: new Set(),
    loadRetries: new Map(),
    degraded: null,
    retryTimer: null,
    retryAt: Number.POSITIVE_INFINITY,
    generation: 0,
    reconnectGeneration: 0,
    described: new Map(),
    describing: new Map(),
    combinedSnapshot: [],
    combinedSource: null,
    describedRevision: 0,
    objectiveRecordLocations: new Map(),
    finishedByOwner: new Map(),
    archivedById: new Map(),
    finishedInflight: new Set(),
    finishedFailed: new Set(),
    finishedDirty: new Set(),
    finishedPendingBatch: new Set(),
    finishedBatchQueued: false,
    finishedStartedReconnectGen: new Map(),
    mobileFinishedRoster: "",
    finishedRevision: 0,
    objectiveRequests: new Map(),
    views: new Map(),
    previousObjective: null,
    listedCommodores: new Set(),
    lastConnection: "live",
  };
}

function clearRetryTimer(bucket: ObjectivesStateBucket): void {
  if (bucket.retryTimer !== null) {
    clearTimeout(bucket.retryTimer);
    bucket.retryTimer = null;
  }
  bucket.retryAt = Number.POSITIVE_INFINITY;
}

function disposeBucket(bucket: ObjectivesStateBucket): void {
  bucket.generation += 1;
  bucket.reconnectGeneration += 1;
  clearRetryTimer(bucket);
  bucket.boards.clear();
  bucket.boardsRevision += 1;
  bucket.allObjectivesCachedRev = -1;
  bucket.allObjectivesSnapshot = [];
  bucket.removedOwners.clear();
  bucket.prunedOwners.clear();
  bucket.removedOwnerObjectiveIds.clear();
  bucket.reveal = null;
  bucket.objectiveRecordsSnapshot = [];
  bucket.inflight.clear();
  bucket.fetching.clear();
  bucket.unknownToServer.clear();
  bucket.refreshAfterReconnect.clear();
  bucket.loadRetries.clear();
  bucket.degraded = null;
  bucket.described.clear();
  bucket.describing.clear();
  bucket.combinedSnapshot = [];
  bucket.combinedSource = null;
  bucket.describedRevision += 1;
  bucket.objectiveRecordLocations.clear();
  bucket.finishedByOwner.clear();
  bucket.archivedById.clear();
  bucket.finishedInflight.clear();
  bucket.finishedFailed.clear();
  bucket.finishedDirty.clear();
  bucket.finishedPendingBatch.clear();
  bucket.finishedBatchQueued = false;
  bucket.finishedStartedReconnectGen.clear();
  bucket.mobileFinishedRoster = "";
  bucket.finishedRevision += 1;
  bucket.objectiveRequests.clear();
  bucket.views.clear();
  bucket.previousObjective = null;
  bucket.listedCommodores = new Set();
  bucket.lastConnection = "live";
}

const objectivesBucket = createServerBucket<ObjectivesStateBucket>({
  key: OBJECTIVES_STATE_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});

const getBucket = objectivesBucket.of;
const landing = (): ObjectivesStateBucket => getBucket(getFleetLead());

function isConnectionGoneError(error: unknown): boolean {
  return isNoActiveConnectionError(error) || isConnectionStoppedError(error);
}

function isStoreAllowedToRequest(store: ServerStore | null): boolean {
  return store === null || isServerBootAuthorized(store);
}

export const objectiveIdsForRemovedOwner = (id: string, store: ServerStore | null): ReadonlySet<string> =>
  getBucket(store).removedOwnerObjectiveIds.get(id) ?? EMPTY_ID_SET;

const listeners = new Set<() => void>();
const finishedListeners = new Set<() => void>();
const viewListeners = new Set<() => void>();

export { FRESH_SURFACE_ID };

let installed: ObjectivesClientDeps | null = null;
let installedCommodore: CommodoreClientHost | null = null;

function listedCommodoreIds(store: ServerStore | null): readonly string[] {
  return installedCommodore?.ids(store) ?? [];
}

const recordsOf = (store: ServerStore | null): readonly ConsoleObjectiveSummary[] => readObjectiveSummaries({ nested: true }, store);

const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;
const retryDelay = (failures: number) => Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);

/** 일시 거절 — 네트워크(상태 없음)·401·408·429·5xx. 나머지 4xx 는 다시 물어도 같은 답이 오는 확정 거절이다. */
function isTransient(error: unknown): boolean {
  const status = typeof error === "object" && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status !== "number" || status === 401 || status === 408 || status === 429 || status >= 500;
}

/** 미룬 조회를 마지막 실패에서 첫 간격만 지나면 다시 묻게 당긴다 — 증거·사람의 동작이 잦아도 2초에 한 번을 넘지 않는다. */
function rearm(bucket: ObjectivesStateBucket, commodoreId: string): void {
  const retry = bucket.loadRetries.get(commodoreId);
  if (retry && !retry.permanent) bucket.loadRetries.set(commodoreId, { ...retry, nextAt: Math.min(retry.nextAt, retry.failedAt + RETRY_BASE_MS) });
}

function noteTransient(bucket: ObjectivesStateBucket, store: ServerStore | null): void {
  // 기한 전에 도착한 거절은 같은 회차다 — 동시에 보낸 요청들이 한꺼번에 실패해도 간격은 한 단계만 늘어난다.
  if (bucket.degraded && Date.now() < bucket.degraded.until) return;
  const failures = (bucket.degraded?.failures ?? 0) + 1;
  bucket.degraded = { failures, until: Date.now() + retryDelay(failures) };
  scheduleRetry(bucket, store);
}

/**
 * 세션이 살아 있다는 증거 — 게이트를 내리고 곧바로 한 번 스윕한다. 게이트가 서 있던 동안 탐침에 밀려 한 번도 묻지 않은
 * Theater 는 장부에 없으므로, 장부 기한만 겨냥하는 타이머로는 깨어나지 않는다. 미룬 엔트리는 마지막 실패에서 첫 간격까지 당긴다.
 */
export function noteAlive(store: ServerStore | null): void {
  const bucket = getBucket(store);
  if (!bucket.degraded) return;
  bucket.degraded = null;
  for (const commodoreId of bucket.loadRetries.keys()) rearm(bucket, commodoreId);
  scheduleRetry(bucket, store, true);
}

/**
 * 호스트 스트림이 다시 live 가 됐다 — 서버가 돌아왔다는 증거다. 한가한 서버는 재연결 뒤 objectives 프레임을 보내지 않으므로
 * noteAlive 만 기다리면 게이트·장부 기한(최대 30s)까지 못 읽은 Theater 가 빈 채로 선다. 전이 한 번에 스윕 한 번 — 미룬 엔트리는
 * 기한과 무관하게 지금 묻는다. 단절 중에는 부르지 않으므로 끊긴 동안의 간격은 그대로 백오프가 정한다.
 * 재연결은 `/state` 가 된다는 증거가 아니다 — 기한만 풀고 실패 횟수는 남겨, 다시 실패하면 사다리가 처음이 아니라 이어서 오른다.
 * 횟수를 지우는 것은 성공 증거(noteAlive·성공 응답)뿐이다.
 */
function noteReconnected(bucket: ObjectivesStateBucket, store: ServerStore | null): void {
  const now = Date.now();
  if (bucket.degraded) bucket.degraded = { failures: bucket.degraded.failures, until: now };
  for (const [commodoreId, retry] of bucket.loadRetries) if (!retry.permanent) bucket.loadRetries.set(commodoreId, { ...retry, nextAt: now });
  scheduleRetry(bucket, store, true);
}

/**
 * 타이머는 하나다 — `sweep` 이면 곧바로, 게이트가 서 있으면 그 기한, 아니면 아직 오지 않은 가장 이른 Theater 기한에 스냅숏 경로를
 * 한 번 돌리고 다음 기한을 다시 건다. 스냅숏이 없는 한가한 Console 도 회복된다. 더 이른 예약은 덮지 않는다. 지난 기한은 겨냥하지 않는다
 * — 그 엔트리는 방금 물었거나 묻는 중이고, 끝나면 그 요청의 finally 가 다시 건다. 그래서 0ms 타이머가 되풀이되지 않는다.
 */
function scheduleRetry(bucket: ObjectivesStateBucket, store: ServerStore | null, sweep = false): void {
  // 다른 함대의 머신은 돌아왔을 때 다시 읽는다.
  if (!isStoreAllowedToRequest(store) || !isFleetMachine(store)) return;
  const now = Date.now();
  let next = sweep ? now : Number.POSITIVE_INFINITY;
  if (bucket.degraded) { if (bucket.degraded.until > now) next = Math.min(next, bucket.degraded.until); }
  else for (const retry of bucket.loadRetries.values()) if (!retry.permanent && retry.nextAt > now) next = Math.min(next, retry.nextAt);
  if (next === Number.POSITIVE_INFINITY || (bucket.retryTimer !== null && bucket.retryAt <= next)) return;
  clearRetryTimer(bucket);
  bucket.retryAt = next;
  const capturedGeneration = bucket.generation;
  bucket.retryTimer = setTimeout(() => {
    bucket.retryTimer = null;
    bucket.retryAt = Number.POSITIVE_INFINITY;
    if (!installed || capturedGeneration !== bucket.generation) return;
    if (!isStoreAllowedToRequest(store)) return;
    bucket.objectiveRecordsSnapshot = recordsOf(store);
    loadRegisteredTheaters(store);
    reconcileObjectiveRecords(store);
    scheduleRetry(bucket, store);
  }, next - now);
}

/** 확정 실패로 정착시킨 Theater 를 처음부터 다시 묻게 한다 — 다시 등록됐거나 플러그인이 새로 설치됐다. */
function unsettle(commodoreId: string, store: ServerStore | null): void {
  const bucket = getBucket(store);
  bucket.loadRetries.delete(commodoreId);
  setBoard(commodoreId, { loaded: false }, store);
}

function referencedObjectiveIds(bucket: ObjectivesStateBucket): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const state of bucket.boards.values()) {
    for (const objective of state.objectives) {
      ids.add(objective.id);
    }
  }
  return ids;
}

/** 목록에 없는데 목표가 가리키는 Objective 을 describe 로 채운다. 목록에 돌아온 id 는 캐시에서 걷는다. */
function describeMissingObjectiveRecords(store: ServerStore | null): void {
  const bucket = getBucket(store);
  const active = new Set(bucket.objectiveRecordsSnapshot.map((objectiveRecord) => objectiveRecord.id));
  const referenced = referencedObjectiveIds(bucket);
  let changed = false;
  for (const [id, entry] of [...bucket.described.entries()]) {
    const keep = !active.has(id) && (referenced.has(id) || Boolean(entry?.parentObjectiveId && referenced.has(entry.parentObjectiveId)));
    if (!keep) { bucket.described.delete(id); changed = true; }
  }
  if (changed) { bucket.describedRevision += 1; }
  // 회신 전에 목록으로 복귀하거나 참조가 사라진 ID는 예전 묶음에서 더 이상 반영하지 않는다.
  for (const id of bucket.describing.keys()) {
    if (active.has(id) || !referenced.has(id)) bucket.describing.delete(id);
  }
  if (store !== null && isServerBootAuthorized(store)) {
    const missing = [...referenced].filter((id) => !active.has(id) && !bucket.described.has(id) && !bucket.describing.has(id));
    // 다른 보드가 도착하기를 기다리지 않고 이번 스냅숏의 누락분만 묶는다.
    const batchSize = store.connection.contract.get()?.capabilities.includes(OBJECTIVE_DESCRIPTIONS_CAPABILITY)
      ? OBJECTIVE_DESCRIPTIONS_LIMIT : 1;
    for (let i = 0; i < missing.length; i += batchSize) {
      void loadDescriptions(store, bucket, missing.slice(i, i + batchSize));
    }
  }
  if (changed) notify();
}

async function loadDescriptions(store: ServerStore, bucket: ObjectivesStateBucket, ids: readonly string[]): Promise<void> {
  const generation = bucket.generation;
  const current = () => generation === bucket.generation && isServerBootAuthorized(store);
  for (const id of ids) bucket.describing.set(id, ids);
  try {
    const descriptions = await describeObjectives(ids, store);
    if (!current()) return;
    descriptions.forEach((description, index) => {
      const id = ids[index]!;
      if (bucket.describing.get(id) !== ids || (description && bucket.removedOwners.has(description.objectiveRecord.commodoreId))) return;
      bucket.described.set(id, description === null ? null : {
        id: description.objectiveRecord.id,
        commodoreId: description.objectiveRecord.commodoreId, theaterId: description.objectiveRecord.theaterId,
        type: "agent",
        ...(description.executionMode ? { executionMode: description.executionMode } : {}),
        title: description.objectiveRecord.title,
        // 보관된 Objective 은 실행이 멈춘 상태다 — 지금의 휴면 줄과 같은 모양으로 선다.
        activity: "ended",
        ownActivity: "ended",
      });
      if (description) for (const child of description.objectiveRecord.sessions ?? []) {
        bucket.described.set(child.id, { id: child.id, commodoreId: description.objectiveRecord.commodoreId, theaterId: description.objectiveRecord.theaterId, type: "agent",
          title: readObjectiveLaunch(child).sessionName ?? child.id.slice(0, 8),
          parentObjectiveId: description.objectiveRecord.id, activity: "ended", ownActivity: "ended" });
      }
    });
  } catch (error) {
    // 접속 중 서버 교체로 경로가 사라졌거나 URL이 너무 길 때만 기존 단건 조회로 복구한다. 권한 거부는 재시도하지 않는다.
    if (ids.length > 1 && current() && error instanceof ApiError && (error.status === 404 || error.status === 414)) {
      for (const id of ids) {
        if (bucket.describing.get(id) === ids) void loadDescriptions(store, bucket, [id]);
      }
    }
  } finally {
    let finished = false;
    for (const id of ids) {
      if (bucket.describing.get(id) !== ids) continue;
      bucket.describing.delete(id);
      finished = true;
    }
    if (finished && current()) {
      bucket.describedRevision += 1;
      notify();
    }
  }
}

/** 구성원 Objective — 임무가 아직 없어도 목표가 아니며 명단에서 제외되어야 한다. */
function memberIds(objectives: readonly Objective[]): ReadonlySet<string> {
  return new Set(objectives.flatMap((objective) => objective.members.filter((member) => member.sessionName !== null).map((member) => member.id)));
}

function indexObjectiveRecords(records: readonly ConsoleObjectiveSummary[]) {
  const titles = new Map<string, string>();
  const rootsByOwner = new Map<string, ConsoleObjectiveSummary[]>();
  for (const record of records) {
    titles.set(record.id, record.title);
    // 구성원은 제목과 목록에는 남지만 새 목표를 조회할 후보가 아니다.
    if (record.type !== "agent" || record.parentObjectiveId) continue;
    const { commodoreId } = record;
    const roots = rootsByOwner.get(commodoreId);
    if (roots) roots.push(record);
    else rootsByOwner.set(commodoreId, [record]);
  }
  return { records, titles, rootsByOwner };
}

/**
 * Objective 목록과 목표를 맞춘다 — 읽어 둔 Theater 에 처음 보는 에이전트 Objective 이 있으면 그 목표를 받아 온다.
 * 기동 전 목표는 Objective이 없으므로 일반 목록의 부재만으로 빼지 않는다. 보관은 위치 DTO·archived 사건으로
 * 활성 캐시에서 거두고, 복원은 같은 ID의 upsert로 돌아온다. 영구 삭제는 purged·서버 remove 사건이 맡는다.
 * 기록이 없는 항목(`recorded === false`, 따로 만든 에이전트 Objective 이 「미분류」에 선 것)은 Objective 그 자체라
 * 목록에서 빠지면(보관·삭제) 곧바로 거둔다 — 서버의 목록도 같은 규칙으로 그 항목을 뺀다. 복원되면 처음 보는
 * Objective 으로 다시 받아 온다.
 */
function reconcileObjectiveRecords(store: ServerStore | null): void {
  const bucket = getBucket(store);
  if (bucket.boards.size === 0) return;
  let index = indexObjectiveRecords(bucket.objectiveRecordsSnapshot);
  const listedAtStart = index.titles;
  // setBoard 가 구독자에게 알리는 동안 새 목록이 들어오면 그때만 다시 묶는다.
  const currentIndex = () => {
    if (index.records !== bucket.objectiveRecordsSnapshot) index = indexObjectiveRecords(bucket.objectiveRecordsSnapshot);
    return index;
  };
  // 세션이 일시 거절 중이거나 서버가 닫힌 상태면 목표를 묻지 않는다 — 게이트가 내려가거나 기한이 지난 뒤의 스냅숏·타이머가 다시 맞춘다.
  const holding = !isStoreAllowedToRequest(store) || (bucket.degraded !== null && Date.now() < bucket.degraded.until);
  for (const [commodoreId, state] of bucket.boards) {
    if (!state.loaded) continue;
    if (state.objectives.some((objective) => objective.recorded === false && !listedAtStart.has(objective.id))) {
      setBoard(commodoreId, { objectives: state.objectives.filter((objective) => objective.recorded !== false || listedAtStart.has(objective.id)) }, store);
    }
    // 제목은 Objective 의 것이다 — 자동 작명처럼 사건 없이 바뀐 제목도 Objective 목록에서 따라간다.
    const { titles } = currentIndex();
    const stale = (bucket.boards.get(commodoreId) ?? state).objectives;
    if (stale.some((objective) => titles.has(objective.id) && titles.get(objective.id) !== objective.title)) {
      setBoard(commodoreId, { objectives: stale.map((objective) => (titles.has(objective.id) && titles.get(objective.id) !== objective.title ? { ...objective, title: titles.get(objective.id)! } : objective)) }, store);
    }
    const known = new Set((bucket.boards.get(commodoreId) ?? state).objectives.map((objective) => objective.id));
    const members = memberIds(state.objectives);
    for (const objectiveRecord of currentIndex().rootsByOwner.get(commodoreId) ?? []) {
      if (known.has(objectiveRecord.id) || members.has(objectiveRecord.id) || bucket.fetching.has(objectiveRecord.id) || bucket.unknownToServer.has(objectiveRecord.id)) continue;
      if (holding) continue;
      const capturedGeneration = bucket.generation;
      bucket.fetching.add(objectiveRecord.id);
      void post<{ objective: Objective }>(store, "/objective/get", { objectiveId: objectiveRecord.id })
        .then(({ objective }) => {
          if (capturedGeneration !== bucket.generation) return;
          const latest = bucket.boards.get(objective.commodoreId) ?? EMPTY;
          // 응답을 기다리는 사이 담당으로 연결됐으면 목표가 아니다.
          if (!objective.archived && !isClosedObjective(bucket, objective.id) && !latest.objectives.some((candidate) => candidate.id === objective.id) && !memberIds(latest.objectives).has(objective.id)) {
            setBoard(objective.commodoreId, { objectives: [objective, ...latest.objectives] }, store);
          }
        })
        .catch((error: unknown) => {
          if (capturedGeneration !== bucket.generation || isConnectionGoneError(error)) return;
          // 목표가 없다는 확정 답(404 unknown_objective)만 기억한다 — 401 같은 일시 거절은 세션이 돌아오면 다시 묻는다.
          if (error instanceof Error && error.message === "unknown_objective") bucket.unknownToServer.add(objectiveRecord.id);
          else if (isTransient(error)) noteTransient(bucket, store);
        })
        .finally(() => {
          if (capturedGeneration === bucket.generation) bucket.fetching.delete(objectiveRecord.id);
        });
    }
  }
}

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function noteFinished(): void {
  for (const listener of [...finishedListeners]) listener();
}

function notifyViews(): void {
  for (const listener of [...viewListeners]) listener();
}

function setBoard(commodoreId: string, next: Partial<OwnerState>, store: ServerStore | null): void {
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(commodoreId)) return;
  bucket.boards.set(commodoreId, { ...(bucket.boards.get(commodoreId) ?? EMPTY), ...next });
  bucket.boardsRevision += 1;
  notify();
  describeMissingObjectiveRecords(store);
}

/** 갱신된 사령관 목록에서 사라진 소유자의 보드·완료 목표를 해당 서버 버킷에서만 거둔다. */
function pruneMissingOwnersInBucket(bucket: ObjectivesStateBucket, liveIds: ReadonlySet<string>): void {
  for (const id of liveIds) bucket.prunedOwners.delete(id);
  let boardsChanged = false;
  let finishedChanged = false;
  let viewsChanged = false;
  for (const commodoreId of [...bucket.boards.keys()]) {
    if (liveIds.has(commodoreId)) continue;
    bucket.boards.delete(commodoreId);
    bucket.inflight.delete(commodoreId);
    bucket.prunedOwners.add(commodoreId);
    boardsChanged = true;
  }
  for (const commodoreId of [...bucket.loadRetries.keys()]) {
    if (!liveIds.has(commodoreId)) {
      bucket.loadRetries.delete(commodoreId);
      bucket.prunedOwners.add(commodoreId);
    }
  }
  for (const commodoreId of [...bucket.refreshAfterReconnect]) {
    if (!liveIds.has(commodoreId)) {
      bucket.refreshAfterReconnect.delete(commodoreId);
      bucket.prunedOwners.add(commodoreId);
    }
  }
  for (const commodoreId of [...bucket.finishedByOwner.keys()]) {
    if (liveIds.has(commodoreId)) continue;
    bucket.finishedByOwner.delete(commodoreId);
    bucket.finishedStartedReconnectGen.delete(commodoreId);
    bucket.prunedOwners.add(commodoreId);
    finishedChanged = true;
  }
  for (const [id, objective] of [...bucket.archivedById]) {
    if (liveIds.has(objective.commodoreId)) continue;
    bucket.archivedById.delete(id);
    bucket.prunedOwners.add(objective.commodoreId);
    finishedChanged = true;
  }
  for (const commodoreId of [...bucket.finishedInflight]) {
    if (!liveIds.has(commodoreId)) {
      bucket.finishedInflight.delete(commodoreId);
      bucket.finishedStartedReconnectGen.delete(commodoreId);
      bucket.prunedOwners.add(commodoreId);
    }
  }
  for (const commodoreId of [...bucket.finishedFailed]) {
    if (!liveIds.has(commodoreId)) {
      bucket.finishedFailed.delete(commodoreId);
      bucket.prunedOwners.add(commodoreId);
    }
  }
  for (const commodoreId of [...bucket.finishedDirty]) {
    if (!liveIds.has(commodoreId)) {
      bucket.finishedDirty.delete(commodoreId);
      bucket.prunedOwners.add(commodoreId);
    }
  }
  for (const commodoreId of [...bucket.views.keys()]) {
    if (liveIds.has(commodoreId)) continue;
    bucket.views.delete(commodoreId);
    bucket.prunedOwners.add(commodoreId);
    viewsChanged = true;
  }
  if (boardsChanged) {
    bucket.boardsRevision += 1;
    notify();
  }
  if (finishedChanged) {
    bucket.finishedRevision += 1;
    noteFinished();
  }
  if (viewsChanged) notifyViews();
}

/** 사령관 UUID 목록으로 보드를 읽고, 관측 기록(Objective 의 소유 사령관)은 보완한다. Theater 에서 주인을 찾지 않는다. */
function loadRegisteredTheaters(store: ServerStore | null, allowedOwners?: ReadonlySet<string>): void {
  if (!isStoreAllowedToRequest(store)) return;
  const bucket = getBucket(store);
  const listed = listedCommodoreIds(store);
  for (const id of listed) bucket.prunedOwners.delete(id);
  const ids = [...new Set([...listed, ...bucket.objectiveRecordsSnapshot.map((node) => node.commodoreId)])]
    .filter((id) => Boolean(id) && !bucket.prunedOwners.has(id) && (!allowedOwners || allowedOwners.has(id)));
  if (bucket.degraded) {
    if (Date.now() < bucket.degraded.until || bucket.inflight.size > 0) return;
    const probe = ids.find((id) => !bucket.boards.get(id)?.loaded || bucket.refreshAfterReconnect.has(id));
    if (probe) void loadBoard(probe, store, true);
    return;
  }
  if (ids.length === 0) return;
  void loadBoardsBatch(ids, store, bucket.refreshAfterReconnect);
}

export function installObjectiveState(ctx: ObjectivesClientDeps, commodore?: CommodoreClientHost): () => void {
  installed = ctx;
  installedCommodore = commodore ?? null;
  const offOwnerRemoved = subscribeLiveConsoleChannel("commodore", (payload, server) => {
    const event = payload as { op?: string; commodoreId?: string } | null;
    if (event?.op === "removed" && typeof event.commodoreId === "string") forgetObjectiveOwner(event.commodoreId, server);
  });
  const offItem = subscribeLiveConsoleChannel("objectives:objective", (payload, server) => {
    const bucket = getBucket(server);
    // 스트림 프레임은 살아 있는 세션에서만 온다.
    noteAlive(server);
    const event = payload as ObjectiveEvent | null;
    if (!event || typeof event.objectiveId !== "string" || typeof event.commodoreId !== "string") return;
    referenceModes(server).update(event.objectiveId, event.op === "remove" ? null : event.objective?.executionMode ?? null);
    bucket.unknownToServer.delete(event.objectiveId);
    invalidateFinishedFor(event.commodoreId, event.objectiveId, event.objective ?? null, server);
    const current = bucket.boards.get(event.commodoreId) ?? EMPTY;
    if (event.op === "remove") {
      rememberObjectiveLocation(bucket, event.objectiveId, "deleted");
      forgetObjectiveFollowups(event.objectiveId, server);
      const removedArchived = forgetArchivedObjectiveInBucket(bucket, event.objectiveId);
      setBoard(event.commodoreId, { objectives: current.objectives.filter((objective) => objective.id !== event.objectiveId) }, server);
      if (removedArchived) { bucket.finishedRevision += 1; noteFinished(); }
      return;
    }
    if (!event.objective) return;
    if (event.objective.archived) {
      let archivedUpdated = false;
      if (bucket.archivedById.has(event.objectiveId)) {
        rememberArchivedObjective(bucket, event.objective);
        archivedUpdated = true;
      }
      const finished = bucket.finishedByOwner.get(event.commodoreId);
      if (finished?.some((row) => row.id === event.objectiveId)) {
        bucket.finishedByOwner.set(
          event.commodoreId,
          finished.map((row) => (row.id === event.objectiveId ? event.objective! : row)),
        );
        archivedUpdated = true;
      }
      if (archivedUpdated) {
        bucket.finishedRevision += 1;
        noteFinished();
      }
    }
    upsertObjectiveLocally(event.objective, server, event.order);
  });
  const offArchived = subscribeLiveConsoleChannel("objective:archived", (payload, server) => {
    const objectiveId = (payload as { objectiveId?: unknown } | null)?.objectiveId;
    if (typeof objectiveId !== "string") return;
    rememberObjectiveLocation(getBucket(server), objectiveId, "archived");
    forgetObjectiveFollowups(objectiveId, server);
    removeObjectiveLocally(objectiveId, server);
  });
  const offRestored = subscribeLiveConsoleChannel("objective:restored", (payload, server) => {
    const objectiveId = (payload as { objectiveId?: unknown } | null)?.objectiveId;
    if (typeof objectiveId !== "string") return;
    const bucket = getBucket(server);
    rememberObjectiveLocation(bucket, objectiveId, "active");
    bucket.unknownToServer.delete(objectiveId);
    if (bucket.archivedById.delete(objectiveId)) { bucket.finishedRevision += 1; noteFinished(); }
    if (!isStoreAllowedToRequest(server)) return;
    const capturedGeneration = bucket.generation;
    // 부모의 upsert와 자식 복원은 같은 사건열이다. 명시 복원 뒤에만 메타데이터를 다시 읽는다.
    void post<{ objective: Objective }>(server, "/objective/get", { objectiveId })
      .then(({ objective }) => {
        if (capturedGeneration !== bucket.generation) return;
        upsertObjectiveLocally(objective, server);
      })
      .catch(() => {});
  });
  // 영구 삭제된 Objective 의 목표는 되살아날 수 없다 — 서버도 같은 때 remove 를 보내지만, 받는 순서와 무관하게 거둔다.
  const offPurged = subscribeLiveConsoleChannel(OBJECTIVE_PURGED_EVENT, (payload, server) => {
    const objectiveId = (payload as { objectiveId?: unknown } | null)?.objectiveId;
    if (typeof objectiveId !== "string") return;
    const bucket = getBucket(server);
    bucket.unknownToServer.delete(objectiveId);
    rememberObjectiveLocation(bucket, objectiveId, "deleted");
    forgetObjectiveFollowups(objectiveId, server);
    if (referencedObjectiveIds(bucket).has(objectiveId)) {
      bucket.described.set(objectiveId, null);
      bucket.describedRevision += 1;
    } else if (bucket.described.delete(objectiveId)) {
      bucket.describedRevision += 1;
    }
    if (forgetArchivedObjectiveInBucket(bucket, objectiveId)) {
      bucket.finishedRevision += 1;
      noteFinished();
    }
    removeObjectiveLocally(objectiveId, server);
  });
  /**
   * 스트림이 다시 붙었다 — 단절 중의 목표·그룹 사건은 다시 오지 않는다. 이미 읽은 Theater 를 표시해 스냅숏 경로에 맡긴다.
   * 같은 순간의 live 전이 스윕(noteReconnected)은 아직 못 읽은 Theater 를, 이 표시는 이미 읽은 Theater 를 맡으므로 서로 겹치지 않고,
   * 같은 Theater 를 두 길이 함께 부르면 진행 중인 요청 하나를 나눠 쓴다. 확정 실패로 정착시킨 Theater 는 다시 묻지 않는다.
   */
  const offReconnect = subscribeLiveConsoleReconnect((server) => {
    if (!isStoreAllowedToRequest(server)) return;
    const bucket = getBucket(server);
    const capturedGeneration = bucket.generation;
    referenceModes(server).refresh();
    const reconnectGen = ++bucket.reconnectGeneration;
    const cachedBoardIds = new Set<string>();
    for (const [commodoreId, state] of bucket.boards) {
      if (state.loaded && !bucket.loadRetries.get(commodoreId)?.permanent) cachedBoardIds.add(commodoreId);
    }
    const cachedFinishedIds = new Set<string>(bucket.finishedByOwner.keys());
    const reconnectArchivedIds = new Set<string>();
    const { selectedObjectiveId, activeObjectiveId } = getServerConsoleState(server);
    for (const activeId of [selectedObjectiveId, activeObjectiveId]) {
      if (activeId !== null && bucket.archivedById.has(activeId)) {
        reconnectArchivedIds.add(activeId);
      }
    }
    const recentArchivedIds = [...bucket.archivedById.keys()];
    for (let i = recentArchivedIds.length - 1; i >= 0 && reconnectArchivedIds.size < MAX_RECONNECT_ARCHIVED_REVALIDATIONS; i -= 1) {
      reconnectArchivedIds.add(recentArchivedIds[i]!);
    }
    const cachedArchivedEntries = [...reconnectArchivedIds].map((id) => [id, bucket.archivedById.get(id)!] as const);
    // 다른 함대를 보던 중 삭제된 사령관 id로 /objectives/state·/finished를 보내지 않게 진행 중인 사령관 목록 갱신을 먼저 기다린다.
    void (installedCommodore?.waitForListRefresh?.(server) ?? Promise.resolve(false)).then((listRefreshed) => {
      if (
        // 다른 함대에 다녀오면 화면이 새로 서며 다시 설치된다. 결과는 서버별로 적으므로 새 설치에서도 그대로 쓴다.
        installed === null
        || capturedGeneration !== bucket.generation
        || reconnectGen !== bucket.reconnectGeneration
        || !isStoreAllowedToRequest(server)
      ) return;
      bucket.objectiveRecordLocations.clear();
      let liveIds: ReadonlySet<string> | null = null;
      if (listRefreshed) {
        liveIds = new Set(listedCommodoreIds(server));
        pruneMissingOwnersInBucket(bucket, liveIds);
      }
      for (const commodoreId of cachedBoardIds) {
        if (liveIds && !liveIds.has(commodoreId)) continue;
        if (bucket.boards.get(commodoreId)?.loaded && !bucket.loadRetries.get(commodoreId)?.permanent) {
          bucket.refreshAfterReconnect.add(commodoreId);
        }
      }
      loadRegisteredTheaters(server, liveIds ?? undefined);
      // 이미 펼쳐 둔 끝난 목표 목록도 단절 중 변경을 놓치지 않게 함께 다시 읽는다.
      const reconnectFinishedIds: string[] = [];
      for (const commodoreId of cachedFinishedIds) {
        if (liveIds && !liveIds.has(commodoreId)) continue;
        if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId) || !bucket.finishedByOwner.has(commodoreId)) continue;
        if (bucket.finishedStartedReconnectGen.get(commodoreId) === reconnectGen) continue;
        if (bucket.finishedInflight.has(commodoreId)) bucket.finishedDirty.add(commodoreId);
        else reconnectFinishedIds.push(commodoreId);
      }
      if (reconnectFinishedIds.length > 0) loadFinishedObjectivesBatch(reconnectFinishedIds, server);
      // 단건 조회해 둔 보관 목표도 단절 중 영구 삭제·복원 여부를 다시 맞춘다.
      for (const [objectiveId, cached] of cachedArchivedEntries) {
        if (liveIds && !liveIds.has(cached.commodoreId)) continue;
        if (bucket.removedOwners.has(cached.commodoreId) || bucket.prunedOwners.has(cached.commodoreId) || !bucket.archivedById.has(objectiveId)) continue;
        void loadObjective(objectiveId, server).catch(() => undefined);
      }
    });
  });
  const offMachines = onEveryMachine(followMachine);
  return () => {
    offOwnerRemoved(); offItem(); offArchived(); offRestored(); offPurged(); offReconnect(); offMachines();
    if (installed === ctx) {
      installed = null;
      installedCommodore = null;
    }
  };
}

/** 머신 하나의 Objective 목록과 사령관 목록을 따라 그 머신의 보드를 읽는다. 표면이 닫혀 있어도 캡션 칩과 사이드바 줄이 선다. */
function followMachine(server: ServerStore): () => void {
  const bucket = getBucket(server);
  const { connection } = getServerConsoleState(server);
  // 실패 장부는 새 설치에서 처음부터다 — 확정 실패로 정착시킨 Theater 도 다시 묻는다.
  for (const [commodoreId, retry] of [...bucket.loadRetries]) if (retry.permanent) unsettle(commodoreId, server);
  bucket.loadRetries.clear();
  bucket.refreshAfterReconnect.clear();
  bucket.degraded = null;
  clearRetryTimer(bucket);
  bucket.objectiveRecordLocations.clear();
  bucket.previousObjective = chosenObjective(server);
  bucket.listedCommodores = new Set(listedCommodoreIds(server));
  bucket.lastConnection = connection;
  bucket.objectiveRecordsSnapshot = recordsOf(server);
  loadRegisteredTheaters(server);
  const offState = subscribeServerConsoleState(server, () => {
    const { connection: next } = getServerConsoleState(server);
    // live 동안의 잦은 통지가 아니라 non-live→live 전이에서만 스윕한다.
    if (next === "live" && bucket.lastConnection !== "live") noteReconnected(bucket, server);
    bucket.lastConnection = next;
    // 다른 대화를 고르면 아직 소비하지 않은 이전 착지 예약을 취소한다.
    const objective = chosenObjective(server);
    if (objective !== bucket.previousObjective) {
      bucket.previousObjective = objective;
      if (objective) landing().reveal = null;
    }
    bucket.objectiveRecordsSnapshot = recordsOf(server);
    loadRegisteredTheaters(server);
    reconcileObjectiveRecords(server);
    notify();
    describeMissingObjectiveRecords(server);
  });
  const offOwners = installedCommodore?.subscribe(() => {
    // 목록에 다시 나타난 사령관은 확정 실패를 풀고 처음부터 묻는다.
    const listed = new Set(listedCommodoreIds(server));
    for (const [commodoreId, retry] of [...bucket.loadRetries]) if (retry.permanent && listed.has(commodoreId) && !bucket.listedCommodores.has(commodoreId)) unsettle(commodoreId, server);
    bucket.listedCommodores = listed;
    loadRegisteredTheaters(server);
    notify();
  }, server);
  return () => { offState(); offOwners?.(); clearRetryTimer(bucket); };
}

/** 그 머신에서 사람이 고르거나 연 목표. */
function chosenObjective(server: ServerStore): string | null {
  const { selectedObjectiveId, activeObjectiveId } = getServerConsoleState(server);
  return selectedObjectiveId ?? activeObjectiveId;
}

const isClosedObjective = (bucket: ObjectivesStateBucket, id: string): boolean => {
  const loc = bucket.objectiveRecordLocations.get(id);
  return loc === "archived" || loc === "deleted";
};

/** 목표 사건과 응답은 같은 활성 위치 규칙으로 반영한다. 레코드 삭제와 보관은 서버가 구별한다. */
export function upsertObjectiveLocally(objective: Objective, store: ServerStore | null, order?: readonly string[]): void {
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(objective.commodoreId)) return;
  bucket.unknownToServer.delete(objective.id);
  const location = bucket.objectiveRecordLocations.get(objective.id);
  // 복원 후 도착한 옛 보관 DTO도, 보관 후 도착한 옛 활성 DTO도 최신 위치 사건을 뒤집지 못한다.
  if (location === "active" && objective.archived) return;
  if (objective.archived || isClosedObjective(bucket, objective.id)) { removeObjectiveLocally(objective.id, store); return; }
  if (bucket.archivedById.delete(objective.id)) { bucket.finishedRevision += 1; noteFinished(); }
  const current = bucket.boards.get(objective.commodoreId) ?? EMPTY;
  const exists = current.objectives.some((candidate) => candidate.id === objective.id);
  const merged = exists ? current.objectives.map((candidate) => (candidate.id === objective.id ? objective : candidate)) : [objective, ...current.objectives];
  // 위임 직후 담당 Objective 을 목표로 먼저 받아 왔을 수 있다 — 어느 목표의 담당이 된 Objective 은 목록에서 뺀다.
  const members = memberIds(merged);
  const objectives = members.size ? merged.filter((candidate) => !members.has(candidate.id)) : merged;
  // 순서가 함께 오면 서버의 줄을 따른다 — 목록에 없는 id 는 건너뛰고, 순서에 없는 항목은 뒤에 그대로 둔다.
  if (order) {
    const rank = new Map(order.map((id, index) => [id, index]));
    setBoard(objective.commodoreId, { objectives: [...objectives].sort((a, b) => (rank.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.id) ?? Number.MAX_SAFE_INTEGER)) }, store);
    return;
  }
  setBoard(objective.commodoreId, { objectives }, store);
}

/** 목표 하나를 이 화면에서 거둔다 — 영구 삭제 사건과, 휴지통처럼 사람이 지운 직후에 쓴다(서버의 remove 는 유예가 끝난 뒤에 온다). */
export function removeObjectiveLocally(objectiveId: string, store: ServerStore | null): void {
  const bucket = getBucket(store);
  for (const [commodoreId, state] of bucket.boards) {
    if (state.objectives.some((objective) => objective.id === objectiveId)) {
      setBoard(commodoreId, { objectives: state.objectives.filter((objective) => objective.id !== objectiveId) }, store);
    }
  }
}

export function objectivesApi(store: ServerStore | null): ClientApiCapability | null {
  return installed && store && apiOfServer(store);
}

/**
 * 사령관에게 돌려주기 — 사령관이 사람에게 넘긴 항목을 사람이 되돌린다. 사령관이 깨어나 그 항목을 다시 맡는다. 결과 목표로 화면을
 * 바로 고치고, 실패(넘김이 이미 끝났으면 `not_held`)는 코드를 던진다.
 */
export async function returnPersonHold(objectiveId: string, target: PersonHoldTarget, annotation: string, store: ServerStore | null): Promise<void> {
  await writeObjective("/person-hold/return", { objectiveId, target, ...(annotation.trim() ? { annotation } : {}) }, store);
}

/** 목표를 고치는 요청을 그 목표가 사는 서버로 보내고, 응답의 목표로 그 서버의 화면만 바로 고친다. 실패는 서버 코드를 던진다. */
export async function writeObjective<R extends { readonly objective?: Objective }>(path: string, body: Record<string, unknown>, store: ServerStore | null): Promise<R> {
  if (!objectivesApi(store)) throw new Error("objectives_unavailable");
  const result = await post<R>(store, path, body);
  if (result?.objective) applyObjectiveResponse(result.objective, store);
  return result;
}

/** 다른 곳에서 먼저 끝난 넘김 — 처리는 이미 됐으므로 실패가 아니라 끝났음을 알린다. */
export const ENDED_HOLD_CODE = "decision_ended";

/**
 * 넘긴 항목에 대한 사람의 처리가 거절됐을 때, 그 넘김이 이미 끝났는지 서버에 한 번 다시 묻는다. 끝났으면 화면도 그 상태로 맞춘다.
 */
export async function personHoldEnded(objectiveId: string, target: PersonHoldTarget, store: ServerStore | null): Promise<boolean> {
  try {
    const { objective } = await writeObjective<{ objective: Objective }>("/objective/get", { objectiveId }, store);
    return Boolean(objective.removed) || !livePersonHold(objective, target);
  } catch {
    return false;
  }
}

/**
 * 검토 대기(또는 완료)한 목표를 한마디와 함께 넓힌다 — 사람이 넘겨받은 검토 항목이면 서버가 그 넘김을 「사람이 답함」으로 끝내고
 * 새 계획 회차를 연다. 응답의 목표(정산 뒤)로 화면을 바로 고치고, 실패는 서버 코드를 던진다.
 */
export async function extendObjective(objectiveId: string, language: string, context: string, store: ServerStore | null): Promise<void> {
  await writeObjective("/objective/extend", { objectiveId, language, context }, store);
}

/** 그 머신의 목표 라우트로 보낸다. */
export async function post<T>(store: ServerStore | null, path: string, body: unknown, clientSendId?: string): Promise<T> {
  if (!store) throw new NoActiveConnectionError();
  let response: Response;
  try {
    // 구형 서버가 엄격히 검사하는 본문은 바꾸지 않는다.
    const headers = { "Content-Type": "application/json", ...(clientSendId ? { "x-fleet-client-send": clientSendId } : {}) };
    response = await apiOfServer(store).fetch(`/objectives${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (error) {
    // 호스트가 !ok 응답을 먼저 ApiError 로 끊어 post 의 코드 추출에 닿지 않는다 —
    // body 의 구조화 코드만 살려 띠·토스트가 사람의 말을 고르게 한다. 코드가 아니면 원본을 그대로 던진다.
    // 상태는 함께 싣는다 — 부르는 쪽이 일시 거절(401·5xx)과 확정 거절을 가른다. 코드 비교(message)는 그대로다.
    const code = apiErrorCode(error);
    const failure = code === null ? error : Object.assign(new Error(code), { status: (error as { status: number }).status });
    // 확정 거절도 서버가 인가한 뒤의 답이다 — 세션은 살아 있다. 게이트가 확정 실패한 탐침 뒤에 서 있지 않게 한다.
    if (!isConnectionGoneError(error) && !isTransient(failure)) {
      noteAlive(store);
    }
    throw failure;
  }
  const payload = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok) throw Object.assign(new Error(payload?.error ?? `http_${response.status}`), { status: response.status });
  noteAlive(store);
  return payload as T;
}

/**
 * ApiError 의 구조화 코드 판독 — 호스트와 플러그인 번들이 모듈을 따로 들고 있어도 되게
 * instanceof 가 아니라 모양으로 본다. 원시 본문·내부 메시지는 꺼내지 않고 안전 코드 패턴만 받는다.
 */
function apiErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const record = error as Record<string, unknown>;
  if (record.name !== "ApiError" || typeof record.status !== "number") return null;
  const body = record.body;
  if (typeof body !== "object" || body === null) return null;
  const code = (body as Record<string, unknown>).error;
  return typeof code === "string" && /^[a-z_]{1,64}$/.test(code) ? code : null;
}

const OBJECTIVES_BATCH_LIMIT = 200;

function isUnsupportedBatchRoute(error: unknown): boolean {
  const status = typeof error === "object" && error !== null ? (error as { readonly status?: unknown }).status : undefined;
  return status === 404 || status === 405 || status === 501;
}

/** 여러 사령관의 보드를 한 요청(`/objectives/states`)으로 묶어 읽는다. 옛 코어(404)에서는 단건 `/state`로 자동 폴백한다. */
export function loadBoardsBatch(
  commodoreIds: readonly string[],
  store: ServerStore | null,
  forceIds?: ReadonlySet<string>,
): Promise<void> {
  if (!isStoreAllowedToRequest(store)) return Promise.resolve();
  const bucket = getBucket(store);
  const now = Date.now();
  const targets: string[] = [];
  const seen = new Set<string>();
  const joined: Promise<void>[] = [];
  for (const commodoreId of commodoreIds) {
    if (!commodoreId || seen.has(commodoreId) || bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) continue;
    seen.add(commodoreId);
    const force = forceIds?.has(commodoreId) === true;
    const current = bucket.boards.get(commodoreId);
    if (current?.loaded && !force) continue;
    const pending = bucket.inflight.get(commodoreId);
    if (pending) { joined.push(pending); continue; }
    const retry = bucket.loadRetries.get(commodoreId);
    if (retry && !force && now < retry.nextAt) continue;
    targets.push(commodoreId);
  }
  if (targets.length === 0) return joined.length ? Promise.all(joined).then(() => undefined) : Promise.resolve();
  if (targets.length === 1) {
    const single = loadBoard(targets[0]!, store, forceIds?.has(targets[0]!) ?? false);
    return joined.length ? Promise.all([...joined, single]).then(() => undefined) : single;
  }

  const capturedGeneration = bucket.generation;
  const isCurrent = () => capturedGeneration === bucket.generation;
  const chunks: Promise<void>[] = [];
  for (let i = 0; i < targets.length; i += OBJECTIVES_BATCH_LIMIT) {
    const chunk = targets.slice(i, i + OBJECTIVES_BATCH_LIMIT);
    const failChunk = (permanent: boolean) => {
      if (!permanent) noteTransient(bucket, store);
      let anyUpdated = false;
      const failedAt = Date.now();
      for (const commodoreId of chunk) {
        if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) continue;
        if (permanent) bucket.refreshAfterReconnect.delete(commodoreId);
        if (bucket.boards.get(commodoreId)?.loaded) continue;
        if (permanent) {
          bucket.loadRetries.set(commodoreId, { permanent: true, failures: 0, failedAt, nextAt: Number.POSITIVE_INFINITY });
          bucket.boards.set(commodoreId, { ...(bucket.boards.get(commodoreId) ?? EMPTY), loaded: true });
          anyUpdated = true;
        } else {
          const previous = bucket.loadRetries.get(commodoreId);
          const failures = (previous?.failures ?? 0) + 1;
          bucket.loadRetries.set(commodoreId, { permanent: false, failures, failedAt, nextAt: failedAt + retryDelay(failures) });
          anyUpdated = true;
        }
      }
      if (anyUpdated) {
        bucket.boardsRevision += 1;
        notify();
      }
    };
    let resolveTask!: () => void;
    const task = new Promise<void>((resolve) => { resolveTask = resolve; });
    for (const id of chunk) bucket.inflight.set(id, task);
    void (async () => {
      let fallbackToSingle = false;
      try {
        const state = await post<{ boards: Readonly<Record<string, Objective[]>>; launch: { available: boolean } }>(
          store,
          "/states",
          { commodoreIds: chunk },
        );
        if (!isCurrent()) return;
        if (typeof state?.boards !== "object" || state.boards === null || Array.isArray(state.boards)
          || typeof state.launch !== "object" || state.launch === null) {
          failChunk(true);
          return;
        }
        let changed = false;
        for (const commodoreId of chunk) {
          if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) continue;
          const raw = state.boards[commodoreId];
          const objectives = Array.isArray(raw)
            ? raw.filter((objective) => !objective.archived && !isClosedObjective(bucket, objective.id))
            : [];
          bucket.loadRetries.delete(commodoreId);
          bucket.refreshAfterReconnect.delete(commodoreId);
          bucket.boards.set(commodoreId, {
            ...(bucket.boards.get(commodoreId) ?? EMPTY),
            objectives,
            loaded: true,
            launchAvailable: state.launch.available,
          });
          changed = true;
        }
        if (changed) {
          bucket.boardsRevision += 1;
          notify();
          describeMissingObjectiveRecords(store);
          if (installed) {
            bucket.objectiveRecordsSnapshot = recordsOf(store);
            reconcileObjectiveRecords(store);
          }
        }
      } catch (error: unknown) {
        if (!isCurrent() || isConnectionGoneError(error)) return;
        if (isUnsupportedBatchRoute(error)) {
          fallbackToSingle = true;
        } else {
          failChunk(!isTransient(error));
        }
      } finally {
        if (capturedGeneration === bucket.generation) {
          for (const id of chunk) {
            if (bucket.inflight.get(id) === task) bucket.inflight.delete(id);
          }
          if (fallbackToSingle) {
            const [first, ...rest] = chunk;
            if (first) {
              await loadBoard(first, store, forceIds?.has(first) ?? false);
              if (installed !== null && isCurrent() && !bucket.degraded) {
                await Promise.all(rest.map((id) => loadBoard(id, store, forceIds?.has(id) ?? false)));
              }
            }
          } else if (installed) {
            scheduleRetry(bucket, store);
          }
        }
        resolveTask();
      }
    })();
    chunks.push(task);
  }
  return Promise.all([...joined, ...chunks]).then(() => undefined);
}

/** `force` 는 읽은 여부와 일시 실패 기한을 무시하고 지금 묻는다 — 게이트의 탐침과 재연결 뒤 다시 읽기가 쓴다. */
export function loadBoard(commodoreId: string, store: ServerStore | null, force = false): Promise<void> {
  if (!isStoreAllowedToRequest(store)) return Promise.resolve();
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) return Promise.resolve();
  const current = bucket.boards.get(commodoreId);
  if (current?.loaded && !force) return Promise.resolve();
  const pending = bucket.inflight.get(commodoreId);
  if (pending) return pending;
  // 일시 실패로 미룬 Theater 는 기한 전에 다시 묻지 않는다 — 스냅숏마다 부르는 길이 /state 를 두드리지 않게.
  const retry = bucket.loadRetries.get(commodoreId);
  if (retry && !force && Date.now() < retry.nextAt) return Promise.resolve();
  const fail = (permanent: boolean) => {
    if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) return;
    if (!permanent) noteTransient(bucket, store);
    // 확정 실패는 다시 물어도 같은 답이다 — 재연결 표시도 거둔다. 일시 실패는 게이트가 내려간 뒤 다시 묻도록 남긴다.
    else bucket.refreshAfterReconnect.delete(commodoreId);
    // 이미 읽은 Theater 의 재조회 실패는 기존 목록을 그대로 둔다.
    if (bucket.boards.get(commodoreId)?.loaded) return;
    const now = Date.now();
    if (permanent) {
      bucket.loadRetries.set(commodoreId, { permanent: true, failures: 0, failedAt: now, nextAt: Number.POSITIVE_INFINITY });
      setBoard(commodoreId, { loaded: true }, store);
      return;
    }
    const previous = bucket.loadRetries.get(commodoreId);
    const failures = (previous?.failures ?? 0) + 1;
    bucket.loadRetries.set(commodoreId, { permanent: false, failures, failedAt: now, nextAt: now + retryDelay(failures) });
    // 첫 방문 판정 대기가 일시 실패 뒤 고착되지 않게 구독자에게 알린다.
    notify();
  };
  const capturedGeneration = bucket.generation;
  const isCurrent = () => capturedGeneration === bucket.generation;
  const task = post<{ objectives: Objective[]; launch: { available: boolean } }>(store, "/state", { commodoreId })
    .then((state) => {
      if (!isCurrent() || bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) return;
      // 200 인데 모양이 다르면 확정 실패다 — 다시 물어도 같은 답이 온다.
      if (!Array.isArray(state?.objectives) || typeof state.launch !== "object" || state.launch === null) { fail(true); return; }
      bucket.loadRetries.delete(commodoreId);
      bucket.refreshAfterReconnect.delete(commodoreId);
      setBoard(commodoreId, { objectives: state.objectives.filter((objective) => !objective.archived && !isClosedObjective(bucket, objective.id)), loaded: true, launchAvailable: state.launch.available }, store);
      // 읽는 사이 생긴 Objective 도 목표로 — 스냅숏 기준으로 한 번 맞춘다.
      if (installed) {
        bucket.objectiveRecordsSnapshot = recordsOf(store);
        reconcileObjectiveRecords(store);
      }
    }, (error: unknown) => {
      if (!isCurrent() || isConnectionGoneError(error)) return;
      fail(!isTransient(error));
    })
    // 응답을 적용하다 던진 것은 요청 실패가 아니다 — 같은 답이 다시 올 테니 확정으로 정착시킨다.
    .catch(() => { if (isCurrent()) fail(true); })
    .finally(() => {
      if (capturedGeneration !== bucket.generation) return;
      if (bucket.inflight.get(commodoreId) === task) bucket.inflight.delete(commodoreId);
      // 아직 미룬 Theater 가 남았으면 그 기한에 다시 깨운다 — 더 이른 예약(게이트가 내려간 스윕 등)은 그대로 둔다.
      if (installed) scheduleRetry(bucket, store);
    });
  bucket.inflight.set(commodoreId, task);
  return task;
}

export function subscribeObjective(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function readAllTheaters(store: ServerStore | null): readonly OwnerState[] {
  return [...getBucket(store).boards.values()];
}

// ── 끝난 목표(보관) ──

/**
 * 목표 사건(`objectives:objective`)이 읽어 둔 끝난 목표를 낡게 하면 그 Theater 의 목록을 그 자리에서 다시 읽는다 — 캐시에 있던 목표가
 * 바뀌었거나(확장으로 복원), 완료로 보관된 목표가 왔다(다시 완료). 캐시는 지우지 않는다: 다시 읽는 동안 지금 보고 있는 완료 화면은 기존
 * 레코드로 서 있고, 새 목록이 오면 바뀐다. 보관·복원 Objective 사건은 브라우저로 나오지 않으므로 이 사건이 수명주기를 말한다.
 */
function invalidateFinishedFor(commodoreId: string, objectiveId: string, objective: Objective | null, store: ServerStore | null): void {
  const bucket = getBucket(store);
  const list = bucket.finishedByOwner.get(commodoreId);
  if (!list) return;
  if (!list.some((entry) => entry.id === objectiveId) && !(objective?.done && objective.archived)) return;
  if (bucket.finishedInflight.has(commodoreId)) bucket.finishedDirty.add(commodoreId);
  else loadFinishedObjectives(commodoreId, store);
}

/** 여러 사령관의 끝난 목표를 한 요청(`/objectives/finished-batch`)으로 묶어 읽는다. 옛 코어(404)에서는 단건 `/finished`로 자동 폴백한다. */
export function loadFinishedObjectivesBatch(commodoreIds: readonly string[], store: ServerStore | null): void {
  if (!installed || !isStoreAllowedToRequest(store)) return;
  const bucket = getBucket(store);
  const targets: string[] = [];
  const seen = new Set<string>();
  for (const commodoreId of commodoreIds) {
    if (!commodoreId || seen.has(commodoreId)) continue;
    seen.add(commodoreId);
    if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId) || bucket.finishedInflight.has(commodoreId)) continue;
    targets.push(commodoreId);
  }
  if (targets.length === 0) return;
  if (targets.length === 1) {
    loadFinishedObjectivesDirect(targets[0]!, store);
    return;
  }
  const capturedGeneration = bucket.generation;
  const isCurrent = () => capturedGeneration === bucket.generation;
  for (let i = 0; i < targets.length; i += OBJECTIVES_BATCH_LIMIT) {
    const chunk = targets.slice(i, i + OBJECTIVES_BATCH_LIMIT);
    for (const id of chunk) {
      bucket.finishedInflight.add(id);
      bucket.finishedStartedReconnectGen.set(id, bucket.reconnectGeneration);
      bucket.finishedFailed.delete(id);
    }
    noteFinished();
    let fallbackToSingle = false;
    void post<{ finishedByOwner: Readonly<Record<string, Objective[]>> }>(store, "/finished-batch", { commodoreIds: chunk })
      .then((result) => {
        if (!isCurrent()) return;
        const map = result?.finishedByOwner;
        if (typeof map !== "object" || map === null || Array.isArray(map)) throw new Error("finished_unreadable");
        let changed = false;
        for (const id of chunk) {
          if (bucket.removedOwners.has(id) || bucket.prunedOwners.has(id)) continue;
          const list = map[id];
          bucket.finishedByOwner.set(id, Array.isArray(list) ? list : []);
          changed = true;
        }
        if (changed) bucket.finishedRevision += 1;
      })
      .catch((error: unknown) => {
        if (!isCurrent() || isConnectionGoneError(error)) return;
        if (isUnsupportedBatchRoute(error)) {
          fallbackToSingle = true;
          return;
        }
        for (const id of chunk) {
          if (!bucket.removedOwners.has(id) && !bucket.prunedOwners.has(id)) {
            bucket.finishedFailed.add(id);
          }
        }
      })
      .finally(() => {
        if (!isCurrent()) return;
        const dirty: string[] = [];
        for (const id of chunk) {
          bucket.finishedInflight.delete(id);
          if (bucket.finishedDirty.delete(id)) dirty.push(id);
        }
        noteFinished();
        if (fallbackToSingle) {
          for (const id of chunk) loadFinishedObjectivesDirect(id, store);
        } else if (dirty.length > 0) {
          loadFinishedObjectivesBatch(dirty, store);
        }
      });
  }
}

/** 단건 `/finished` 요청을 즉시 보낸다(1건 배치 또는 구 코어 404 폴백 전용). */
function loadFinishedObjectivesDirect(commodoreId: string, store: ServerStore | null): void {
  if (!installed || !commodoreId || !isStoreAllowedToRequest(store)) return;
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId) || bucket.finishedInflight.has(commodoreId)) return;
  bucket.finishedInflight.add(commodoreId);
  bucket.finishedStartedReconnectGen.set(commodoreId, bucket.reconnectGeneration);
  bucket.finishedFailed.delete(commodoreId);
  noteFinished();
  const capturedGeneration = bucket.generation;
  const isCurrent = () => capturedGeneration === bucket.generation;
  void post<{ objectives: Objective[] }>(store, "/finished", { commodoreId })
    .then((result) => {
      if (!isCurrent() || bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) return;
      if (!Array.isArray(result?.objectives)) throw new Error("finished_unreadable");
      bucket.finishedByOwner.set(commodoreId, result.objectives);
      bucket.finishedRevision += 1;
    })
    .catch((error: unknown) => {
      if (isCurrent() && !isConnectionGoneError(error) && !bucket.removedOwners.has(commodoreId) && !bucket.prunedOwners.has(commodoreId)) {
        bucket.finishedFailed.add(commodoreId);
      }
    })
    .finally(() => {
      if (capturedGeneration !== bucket.generation) return;
      bucket.finishedInflight.delete(commodoreId);
      noteFinished();
      if (bucket.finishedDirty.delete(commodoreId)) loadFinishedObjectivesDirect(commodoreId, store);
    });
}

/** 그 Theater 의 끝난 목표를 (다시) 읽는다. 같은 틱의 여러 호출은 한 배치(`/finished-batch`)로 합친다. */
export function loadFinishedObjectives(commodoreId: string, store: ServerStore | null): void {
  if (!installed || !commodoreId || !isStoreAllowedToRequest(store)) return;
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId) || bucket.finishedInflight.has(commodoreId)) return;
  bucket.finishedPendingBatch.add(commodoreId);
  if (bucket.finishedBatchQueued) return;
  bucket.finishedBatchQueued = true;
  const capturedGeneration = bucket.generation;
  queueMicrotask(() => {
    bucket.finishedBatchQueued = false;
    if (capturedGeneration !== bucket.generation || bucket.finishedPendingBatch.size === 0) {
      bucket.finishedPendingBatch.clear();
      return;
    }
    const ids = [...bucket.finishedPendingBatch];
    bucket.finishedPendingBatch.clear();
    loadFinishedObjectivesBatch(ids, store);
  });
}

/** 아직 읽지 않은 Theater 면 읽는다. 같은 틱에 여러 사령관이 요청되면 한 배치(`/finished-batch`)로 묶는다. */
export function ensureFinishedObjectives(commodoreId: string | null, store: ServerStore | null): void {
  if (commodoreId && !getBucket(store).finishedByOwner.has(commodoreId)) loadFinishedObjectives(commodoreId, store);
}

/** 그 Theater 의 끝난 목표를 지금 읽는 중이다. */
export function finishedObjectivesLoading(commodoreId: string, store: ServerStore | null): boolean {
  const bucket = getBucket(store);
  return bucket.finishedInflight.has(commodoreId) || bucket.finishedPendingBatch.has(commodoreId);
}

/** 그 Theater 의 끝난 목표를 한 번이라도 읽었다. */
export function finishedObjectivesLoaded(commodoreId: string, store: ServerStore | null): boolean {
  return getBucket(store).finishedByOwner.has(commodoreId);
}

export function finishedObjectives(commodoreId: string, store: ServerStore | null): readonly Objective[] {
  return getBucket(store).finishedByOwner.get(commodoreId) ?? [];
}

/** 읽어 둔 끝난 목표 하나 — 어느 Theater 든. 없으면 null. */
export function findFinishedObjective(objectiveId: string, store: ServerStore | null): Objective | null {
  for (const list of getBucket(store).finishedByOwner.values()) {
    const found = list.find((objective) => objective.id === objectiveId);
    if (found) return found;
  }
  return null;
}

/** 끝난 목표를 다시 읽을 때마다 오르는 판 — 묶음 캐시의 입력이다. */
export function finishedObjectivesRevision(store: ServerStore | null): number {
  return getBucket(store).finishedRevision;
}

export function subscribeFinishedObjectivesStore(listener: () => void): () => void {
  finishedListeners.add(listener);
  return () => { finishedListeners.delete(listener); };
}

function forgetArchivedObjectiveInBucket(bucket: ObjectivesStateBucket, objectiveId: string): boolean {
  let changed = bucket.archivedById.delete(objectiveId);
  for (const [commodoreId, list] of bucket.finishedByOwner) {
    if (!list.some((row) => row.id === objectiveId)) continue;
    bucket.finishedByOwner.set(commodoreId, list.filter((row) => row.id !== objectiveId));
    changed = true;
  }
  return changed;
}

/** 살아 있는 목록에서, 없으면 단건 조회해 둔 보관 목표와 읽어 둔 끝난 목표에서 찾는다. */
export function findAnyObjective(objectiveId: string, store: ServerStore | null): Objective | null {
  const bucket = getBucket(store);
  for (const state of bucket.boards.values()) {
    const found = state.objectives.find((objective) => objective.id === objectiveId);
    if (found) return found;
  }
  return bucket.archivedById.get(objectiveId) ?? findFinishedObjective(objectiveId, store);
}

/** 이 목표(구성원 포함)를 읽어 둔 머신. 시작 전이거나 보관된 목표도 찾는다. */
export function serverOfObjective(objectiveId: string): ServerStore | null {
  return machineOfObjective(objectiveId) ?? getFleetMachines().find((server) => findAnyObjective(objectiveId, server) !== null) ?? null;
}

/** 이미 존재하는 목표는 id로 수화한다. 화면 Theater로 소유자를 다시 추론하지 않는다. */
export function loadObjective(objectiveId: string, store: ServerStore | null): Promise<Objective> {
  const bucket = getBucket(store);
  const pending = bucket.objectiveRequests.get(objectiveId);
  if (pending) return pending;
  if (!installed) return Promise.reject(new Error("console_unavailable"));
  const capturedGeneration = bucket.generation;
  const task = post<{ objective: Objective }>(store, "/objective/get", { objectiveId }).then(({ objective }) => {
    if (capturedGeneration !== bucket.generation) return objective;
    if (bucket.removedOwners.has(objective.commodoreId)) throw new Error("unknown_objective");
    if (objective.removed) {
      if (forgetArchivedObjectiveInBucket(bucket, objective.id)) {
        bucket.finishedRevision += 1; noteFinished();
      }
    } else if (objective.archived) {
      rememberArchivedObjective(bucket, objective);
      if (objective.done && bucket.finishedByOwner.has(objective.commodoreId)) {
        const previous = bucket.finishedByOwner.get(objective.commodoreId)!;
        bucket.finishedByOwner.set(objective.commodoreId, [...previous.filter((row) => row.id !== objective.id), objective]);
      }
      bucket.finishedRevision += 1; noteFinished();
    } else {
      // 패킷을 여는 동안 채택 결과가 먼저 도착하면 조회 전의 후보로 되돌리지 않는다.
      const current = findAnyObjective(objectiveId, store);
      if (current?.followupBatches?.length && !current.archived && isStaleObjectiveResponse(current, objective)) return current;
      upsertObjectiveLocally(objective, store);
    }
    return objective;
  }).catch((error: unknown) => {
    if (
      capturedGeneration === bucket.generation
     
      && error instanceof Error
      && (error.message === "unknown_objective" || error.message === "objective_removed")
    ) {
      if (forgetArchivedObjectiveInBucket(bucket, objectiveId)) {
        bucket.finishedRevision += 1; noteFinished();
      }
    }
    throw error;
  }).finally(() => {
    if (capturedGeneration === bucket.generation && bucket.objectiveRequests.get(objectiveId) === task) {
      bucket.objectiveRequests.delete(objectiveId);
    }
  });
  bucket.objectiveRequests.set(objectiveId, task);
  return task;
}

function totalObjectiveActionCount(objective: Objective): number {
  if (objective.actionCounts) {
    let total = 0;
    for (const count of Object.values(objective.actionCounts)) {
      if (typeof count === "number" && Number.isFinite(count) && count > 0) total += count;
    }
    return total;
  }
  return objective.actions?.length ?? 0;
}

/**
 * HTTP 쓰기 응답은 같은 변경 직후 방송되는 SSE(`objectives:objective`) 정산 이벤트보다 늦게 도착할 수 있다.
 * 특히 후속 채택·재시도는 HTTP 응답이 `creating`인 사이 서버가 수 ms 만에 `created`/`failed`(attempts+1)를
 * SSE로 먼저 보내므로, 이미 더 앞선 상태를 들고 있으면 낡은 응답으로 되돌리지 않는다.
 */
function isStaleObjectiveResponse(current: Objective, incoming: Objective): boolean {
  if (
    typeof current.boardUpdatedAt === "number"
    && typeof incoming.boardUpdatedAt === "number"
    && incoming.boardUpdatedAt < current.boardUpdatedAt
  ) {
    return true;
  }
  if (totalObjectiveActionCount(incoming) < totalObjectiveActionCount(current)) return true;

  const currentHistoryBatches = current.followupHistory?.batches ?? 0;
  const incomingHistoryBatches = incoming.followupHistory?.batches ?? 0;
  if (incomingHistoryBatches < currentHistoryBatches) return true;

  const currentBatches = current.followupBatches ?? [];
  const incomingBatches = incoming.followupBatches ?? [];
  if (currentBatches.length > 0) {
    const incomingByBatch = new Map(incomingBatches.map((batch) => [batch.id, batch]));
    for (const currentBatch of currentBatches) {
      const incomingBatch = incomingByBatch.get(currentBatch.id);
      if (!incomingBatch) {
        if (incomingHistoryBatches <= currentHistoryBatches) return true;
        continue;
      }
      const incomingItems = new Map(incomingBatch.items.map((item) => [item.candidateId, item]));
      for (const currentItem of currentBatch.items) {
        const incomingItem = incomingItems.get(currentItem.candidateId);
        if (!incomingItem) return true;
        if (incomingItem.attempts < currentItem.attempts) return true;
        if (incomingItem.attempts === currentItem.attempts) {
          if (
            incomingItem.state === "creating"
            && (currentItem.state === "created" || currentItem.state === "deleted" || currentItem.state === "abandoned")
          ) {
            return true;
          }
          if (currentItem.state === "abandoned" && incomingItem.state === "failed") {
            return true;
          }
        }
      }
    }
  }
  return false;
}

/**
 * 쓰기 응답의 목표를 화면에 반영한다 — 살아 있는 목표는 보드에, 완료로 보관된 목표는 읽어 둔 끝난 목표 목록의 그 줄에.
 * 끝난 목표를 아직 읽지 않은 Theater 는 건드리지 않는다(한 줄짜리 목록이 「읽음」으로 서지 않게).
 */
export function applyObjectiveResponse(objective: Objective, store: ServerStore | null): void {
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(objective.commodoreId)) return;
  const current = findAnyObjective(objective.id, store);
  if (current && isStaleObjectiveResponse(current, objective)) return;
  let archivedUpdated = false;
  if (objective.archived && bucket.archivedById.has(objective.id)) {
    rememberArchivedObjective(bucket, objective);
    archivedUpdated = true;
  }
  const finished = objective.archived ? bucket.finishedByOwner.get(objective.commodoreId) : undefined;
  if (finished?.some((row) => row.id === objective.id)) {
    bucket.finishedByOwner.set(objective.commodoreId, finished.map((row) => (row.id === objective.id ? objective : row)));
    archivedUpdated = true;
  }
  if (archivedUpdated) {
    bucket.finishedRevision += 1; noteFinished();
  }
  upsertObjectiveLocally(objective, store);
}

/** 목표 상태나 끝난 목표가 바뀌면 깨운다. */
export function subscribeObjectiveOrFinished(listener: () => void): () => void {
  const off = subscribeObjective(listener);
  finishedListeners.add(listener);
  return () => { off(); finishedListeners.delete(listener); };
}

export function forgetObjectiveOwner(commodoreId: string, store: ServerStore | null): void {
  const bucket = getBucket(store);
  bucket.removedOwners.add(commodoreId);
  const archivedOwned = [...bucket.archivedById.values()].filter((objective) => objective.commodoreId === commodoreId);
  const ids = new Set([
    ...(bucket.removedOwnerObjectiveIds.get(commodoreId) ?? []),
    ...[...(bucket.boards.get(commodoreId)?.objectives ?? []), ...(bucket.finishedByOwner.get(commodoreId) ?? []), ...archivedOwned].flatMap((objective) => [objective.id, ...objective.members.map((member) => member.id)]),
    ...bucket.objectiveRecordsSnapshot.filter((row) => row.commodoreId === commodoreId).map((row) => row.id),
  ]);
  bucket.boards.delete(commodoreId); bucket.boardsRevision += 1; bucket.inflight.delete(commodoreId); bucket.loadRetries.delete(commodoreId); bucket.refreshAfterReconnect.delete(commodoreId);
  bucket.finishedByOwner.delete(commodoreId); bucket.finishedInflight.delete(commodoreId); bucket.finishedFailed.delete(commodoreId); bucket.finishedDirty.delete(commodoreId); bucket.views.delete(commodoreId);
  for (const objective of archivedOwned) bucket.archivedById.delete(objective.id);
  for (const [id, row] of bucket.described) if (row?.commodoreId === commodoreId) { bucket.described.delete(id); ids.add(id); }
  for (const id of ids) {
    bucket.objectiveRequests.delete(id);
    bucket.fetching.delete(id);
    bucket.describing.delete(id);
    bucket.unknownToServer.delete(id);
    bucket.described.delete(id);
    forgetObjectiveFollowups(id, store);
    rememberObjectiveLocation(bucket, id, "deleted");
  }
  bucket.removedOwnerObjectiveIds.set(commodoreId, ids);
  bucket.objectiveRecordsSnapshot = bucket.objectiveRecordsSnapshot.filter((row) => row.commodoreId !== commodoreId);
  const pending = landing();
  if (pending.reveal && ids.has(pending.reveal.objectiveId)) pending.reveal = null;
  bucket.finishedRevision += 1; bucket.describedRevision += 1; noteFinished(); notify(); notifyViews();
}

export function readBoard(commodoreId: string | null, store: ServerStore | null): OwnerState {
  return commodoreId ? getBucket(store).boards.get(commodoreId) ?? EMPTY : EMPTY;
}

/**
 * 이 소유자(`commodoreId`)의 보드 스냅숏을 판정할 수 있는가.
 * objectives 기능이 설치되지 않았거나 소유자가 비었거나 제거·정리된 경우, 또는 보드를 이미 읽었거나
 * 일시 실패·저하 상태면 `true`(확정), 첫 방문 직후 첫 `/objectives/state` 응답을 기다리는 동안에만 `false`(`unknown`)다.
 */
export function isObjectiveBoardSettled(commodoreId: string | null | undefined, store: ServerStore | null): boolean {
  if (!commodoreId || installed === null) return true;
  const bucket = getBucket(store);
  if (bucket.removedOwners.has(commodoreId) || bucket.prunedOwners.has(commodoreId)) return true;
  if (bucket.boards.get(commodoreId)?.loaded) return true;
  if (bucket.loadRetries.has(commodoreId) || bucket.degraded !== null) return true;
  return false;
}

export function useObjectiveBoard(commodoreId: string | null): OwnerState {
  const machine = useMachine();
  return useSyncExternalStore(
    subscribeObjective,
    () => readBoard(commodoreId, machine),
    () => readBoard(commodoreId, machine),
  );
}

/** 모든 사령관의 살아 있는(미보관·미제거) 목표 목록 — 지휘판이 단일 원천으로 구독한다. */
export function readAllObjectives(store: ServerStore | null): readonly Objective[] {
  const bucket = getBucket(store);
  if (bucket.allObjectivesCachedRev === bucket.boardsRevision) return bucket.allObjectivesSnapshot;
  const out: Objective[] = [];
  for (const state of bucket.boards.values()) {
    for (const objective of state.objectives) {
      if (!objective.archived && !objective.removed) out.push(objective);
    }
  }
  bucket.allObjectivesSnapshot = out;
  bucket.allObjectivesCachedRev = bucket.boardsRevision;
  return out;
}

export function useAllObjectives(): readonly Objective[] {
  const machine = useMachine();
  return useSyncExternalStore(
    subscribeObjective,
    () => readAllObjectives(machine),
    () => readAllObjectives(machine),
  );
}

/** 일반 목록의 Objective 과, 목표가 가리키는 보관 Objective 의 describe 요약. 참조는 바뀔 때만 새로 만든다. */
export function objectiveRecordSummaries(store: ServerStore | null): readonly ConsoleObjectiveSummary[] {
  const bucket = getBucket(store);
  if (bucket.combinedSource?.active === bucket.objectiveRecordsSnapshot && bucket.combinedSource.revision === bucket.describedRevision) {
    return bucket.combinedSnapshot;
  }
  const archived = [...bucket.described.values()].filter((summary): summary is ConsoleObjectiveSummary => summary !== null);
  bucket.combinedSnapshot = archived.length === 0 ? bucket.objectiveRecordsSnapshot : [...bucket.objectiveRecordsSnapshot, ...archived];
  bucket.combinedSource = { active: bucket.objectiveRecordsSnapshot, revision: bucket.describedRevision };
  return bucket.combinedSnapshot;
}

/**
 * 일반 목록의 Objective 만 — 보관 describe 요약을 뺀다. 보드의 정체 관측은 이것만 본다: 서버는 보관된 Objective 의 관측 세션을
 * 지워 관측 없음(null)으로 판정하므로, 화면용 「ended」 고정값을 휴면 관측으로 세면 클라이언트에만 거짓 정체가 선다.
 */
export function listedObjectiveSummaries(store: ServerStore | null): readonly ConsoleObjectiveSummary[] {
  return getBucket(store).objectiveRecordsSnapshot;
}

/** `server`를 주면 감싼 머신 대신 그 머신에서 읽는다. */
export function useObjectiveSummaries(server?: ServerStore | null): readonly ConsoleObjectiveSummary[] {
  const scoped = useMachine();
  const machine = server ?? scoped;
  return useSyncExternalStore(
    subscribeObjective,
    () => objectiveRecordSummaries(machine),
    () => objectiveRecordSummaries(machine),
  );
}

/** 지금 화면이 가리키는 사령관 — 호스트의 공용 규칙(`getViewedCommodoreId`)이다. Theater 에서 주인을 찾지 않는다. 없으면 null. */
export function viewedCommodoreId(): string | null {
  return installed?.consoleState.getViewedCommodoreId?.() ?? null;
}

export function activeObjectiveId(): string | null {
  return installed?.consoleState.getActiveObjectiveId() ?? null;
}

/** 런타임 축의 신뢰도 — `ready` 가 아니면 요약 활동은 관측이 아니라 폴백이다. */
export function runtimeHydration(store: ServerStore | null): ObjectiveRuntimeHydration {
  return getServerConsoleState(store).objectiveRecordRuntimeHydration;
}

/** 목표 상세 화면이 열릴 때 집는 착지 대상. */
export function revealObjective(target: { objectiveId: string }, store: ServerStore | null): void {
  landing().reveal = { ...target, server: store, at: Date.now() };
  notify();
}
export function takeReveal(): RevealTarget | null {
  const bucket = landing();
  const current = bucket.reveal;
  bucket.reveal = null;
  return current;
}
export function useReveal(): RevealTarget | null {
  const read = () => landing().reveal;
  return useSyncExternalStore(subscribeObjective, read, read);
}

export function readOwnerView(commodoreId: string | null, store: ServerStore | null): ObjectiveViewState {
  return (commodoreId ? getBucket(store).views.get(commodoreId) : undefined) ?? VIEW_DEFAULT;
}
export function patchOwnerView(
  commodoreId: string | null,
  patch: (current: ObjectiveViewState) => Partial<ObjectiveViewState>,
  store: ServerStore | null,
): void {
  const bucket = getBucket(store);
  if (!commodoreId || bucket.removedOwners.has(commodoreId)) return;
  const current = readOwnerView(commodoreId, store);
  const next = { ...current, ...patch(current) };
  if (next.detailTab === current.detailTab) return;
  bucket.views.set(commodoreId, next);
  notifyViews();
}
export function subscribeObjectiveView(listener: () => void): () => void {
  viewListeners.add(listener);
  return () => { viewListeners.delete(listener); };
}
export function useOwnerView(commodoreId: string | null): ObjectiveViewState {
  const machine = useMachine();
  return useSyncExternalStore(
    subscribeObjectiveView,
    () => readOwnerView(commodoreId, machine),
    () => readOwnerView(commodoreId, machine),
  );
}

const ACCESS_ARRIVAL_TIMEOUT_MS = 5_000;

/** `store`는 그 목표가 사는 머신이다. */
export function focusObjective(objectiveId: string, store: ServerStore | null): void {
  // 착지는 Snap 전체다 — 스냅할 수 없는 모드·화면에서는 호스트가 같은 일반 이동으로 폴백한다.
  // 확장 표면은 코어 이동이 그때 정리한다. 여기서 자기 표면만 닫으면 옆 페인이 무대를 덮은 채 남는다.
  // 보관 세션은 복원이 끝난 뒤의 focus 가 그 정리를 하므로, 기다리는 동안 표면이 열려 있는 것은 그대로 둔다.
  const host = installed;
  if (!host) return;
  const present = () => recordsOf(store).some((objectiveRecord) => objectiveRecord.id === objectiveId);
  if (present() || getBucket(store).described.get(objectiveId) === null) {
    host.objectiveRecords.focus(objectiveId, { snap: "full" });
    return;
  }
  // 보관된 세션이다 — 여는 것 자체가 다시 쓰겠다는 뜻이므로 Core 가 그 Cluster 를 조용히 휴면으로 되돌린 뒤 연다.
  // 표시는 없다. 복원된 노드는 사건으로 일반 목록에 도착하므로, 도착을 기다렸다가 옮겨 간다.
  void accessObjective(objectiveId, "open", undefined, store)
    .then(() => new Promise<void>((resolve) => {
      if (present()) { resolve(); return; }
      const timer = setTimeout(() => { off(); resolve(); }, ACCESS_ARRIVAL_TIMEOUT_MS);
      const off = subscribeServerConsoleState(store, () => {
        if (!isFleetMachine(store) || present()) {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    }))
    .then(() => { if (isFleetMachine(store) && present()) host.objectiveRecords.focus(objectiveId, { snap: "full" }); })
    .catch(() => { /* 복원하지 못하면 그 자리에 머문다 — 줄은 그대로 휴면으로 남는다 */ });
}

/** 목표 대화로만 이동한다 — 우측 사이드바를 열거나 바꾸지 않는다. */
export function openObjectiveFromCluster(theaterId: string | undefined, objectiveId: string | undefined, store: ServerStore | null): void {
  if (!objectiveId) return;
  const objective = findAnyObjective(objectiveId, store);
  if (installed && !installed.conversation?.isActive()) {
    openObjectiveOnPhone(objectiveId, theaterId ?? objective?.theaterId, store);
    return;
  }
  showObjectiveConversation(objectiveId, theaterId ?? objective?.theaterId ?? "", store);
}

/** 지금 화면이 가리키는 사령관의 살아 있는 명단이 바뀌었으면 폰 「보관한 완료 N」을 다시 읽는다. */
export function followMobileFinishedObjectives(): void {
  const commodoreId = viewedCommodoreId();
  if (!commodoreId) return;
  const store = serverOfCommodore(commodoreId);
  const bucket = getBucket(store);
  const state = bucket.boards.get(commodoreId);
  if (!state?.loaded) return;
  const roster = `${commodoreId}|${state.objectives.map((objective) => objective.id).join(",")}`;
  if (roster === bucket.mobileFinishedRoster) return;
  bucket.mobileFinishedRoster = roster;
  loadFinishedObjectives(commodoreId, store);
}

/**
 * 폰의 목표 착지 — 모바일 전용 입구(「확인 필요」 행·사령관 질문 카드·사령관 「목표」 탭)만 부른다. 지휘관 Objective 이 있으면 그 대화의
 * 정보 화면 「목표」 탭(호스트가 `mobile.conversationPane` 으로 `rail.open(id, { objectiveId })` 를 받는다), 없으면 목표 화면(칩 없는 목적지)이
 * 그 목표를 연다. reveal 은 두 착지가 같이 집는다 — 탭이 서지 못해 호스트가 목표 화면으로 돌려도 같은 목표가 선다.
 */
export function openObjectiveOnPhone(objectiveId: string, theaterId: string | undefined, store: ServerStore | null): void {
  const host = installed;
  if (!host) return;
  const objective = findAnyObjective(objectiveId, store);
  // 이미 아는 목표는 사령관/홈 문맥을 덮어쓰지 않고 바로 목표 화면을 연다.
  if (theaterId && objective === null) host.consoleState.viewTheater?.(theaterId);
  revealObjective({ objectiveId }, store);
  host.rail.open("objectives", { objectiveId });
}

function showObjectiveConversation(objectiveId: string, theaterId: string, store: ServerStore | null): boolean {
  const host = installed;
  const conversation = host?.conversation;
  if (!host || !conversation?.isActive()) return false;
  const objective = findAnyObjective(objectiveId, store);
  const summary = listedObjectiveSummaries(store).find((item) => item.id === objectiveId);
  const hasLiveRecord = recordsOf(store).some((objectiveRecord) => objectiveRecord.id === objectiveId);
  if (hasLiveRecord && (!objective || objective.done !== null || isObjectiveStarted(objective, summary?.ownActivity ?? summary?.activity))) {
    host.objectiveRecords.focus(objectiveId, { snap: "full" });
    return true;
  }
  if (!objective || (!objective.archived && objective.commander.started && !objective.done)) return false;
  // 목표의 theaterId 는 등록 Theater 가 아니다 — 호스트가 오른쪽 패널·도구모음의 Theater 를 사령관으로 고르게 함께 싣는다.
  return conversation.open(FRESH_SURFACE_ID, { objectiveId, theaterId, commodoreId: objective.commodoreId }, store);
}
