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
  areWorldCommodoreGiftsEqual,
  projectWorldCommodoreActor,
  sanitizeWorldCommodoreGifts,
  type WorldCommodoreGifts,
} from "../../the-world/shared/world-actor-identity.js";
import type {
  CompanionActorSpec,
  CompanionHostTransport,
} from "../shared/companion-types.js";

/**
 * 데스크톱 컴패니언 오버레이용 실제 사령관·아바타 데이터 소스.
 *
 * - 호스트가 주입한 `CompanionHostTransport` 포트로 계약 경로(`/api/v1/commodore/list`,
 *   `/api/v1/avatars`, SSE `/api/v1/objectives/events`의 `commodore` 채널)만 소비한다.
 * - 공용 화면은 전역 네트워크 호출이나 특정 셸의 릴레이 URL 조합을 수행하지 않는다.
 * - 가짜/목업 사령관이나 2D 대체 캐릭터는 생성하지 않는다.
 */

const OBJECTIVES_EVENTS_PATH = "/api/v1/objectives/events";
const OBJECTIVES_STATE_API_PATH = "/api/v1/objectives/state";
const COMMODORE_STATE_API_PATH = "/api/v1/commodore/state";
const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";
const AVATAR_STALE_MS = 60_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const RELAY_ERROR_HEADER = "x-fleet-relay-error";

export interface CompanionCommodoreSourceOptions {
  readonly homeConnectionId: string | null;
  readonly transport: CompanionHostTransport;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly commodoreGifts?: WorldCommodoreGifts | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly onActorsChanged?: ((actors: readonly CompanionActorSpec[]) => void) | undefined;
  readonly onAvatarFuzzChanged?: ((fuzz: number) => void) | undefined;
}

export interface CompanionCommodoreSource {
  getActors(): readonly CompanionActorSpec[];
  getAvatarFuzz(): number;
  setHomeConnectionId(connectionId: string | null): void;
  setLocale(locale: string): void;
  setVisible(visible: boolean): void;
  setCommodoreGifts(gifts: WorldCommodoreGifts | null | undefined): void;
  /** 홈 연결에서 해당 외형 원천(`avatarFuzz` 또는 `avatars`)이 성공 저장됐을 때 그 원천만 다시 읽는다. */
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
    if (hasHold || hasCriteriaProposals || (!obj.done && (obj.awaitingReview || obj.awaitingHandoff))) {
      hasObjectiveAttention = true;
    }
    // `the-world`의 `world-projection.ts`와 정합되도록 `commenced: true` 진행 목표(턴 사이 `started: false` 포함)를
    // 활성 목표로 투영한다.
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
): readonly CompanionActorSpec[] {
  const actors: CompanionActorSpec[] = [];
  for (let i = 0; i < commodores.length; i += 1) {
    const row = commodores[i]!;
    const signal = objectiveSignalsByCommodoreId?.get(row.commodoreId);
    const shared = projectWorldCommodoreActor({
      commodore: row,
      avatarBook,
      openAsksCount: openAsksByCommodoreId.get(row.commodoreId) ?? 0,
      locale,
      commodoreGifts,
      hasActiveObjective: signal?.hasActiveObjective,
      hasObjectiveAttention: signal?.hasObjectiveAttention,
      objectiveWorkStep: signal?.objectiveWorkStep,
    });
    actors.push({
      ...shared,
      connectionId,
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

export function createCompanionCommodoreSource(
  options: CompanionCommodoreSourceOptions,
): CompanionCommodoreSource {
  const transport = options.transport;
  const scheduleTimer = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
  const cancelTimer = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);

  let connectionId: string | null = options.homeConnectionId;
  let locale = options.locale ?? "ko";
  let visible = options.visible ?? true;
  let disposed = false;
  let generation = 0;

  let commodores: ConsoleCommodoreSummary[] = [];
  let avatarBook: AvatarBook | null = null;
  let avatarLoadedAt = 0;
  let avatarFetchSeq = 0;
  let avatarFuzz: number = DEFAULT_AVATAR_FUZZ;
  let settingsLoadedAt = 0;
  let settingsFetchSeq = 0;
  let commodoreGifts: WorldCommodoreGifts = sanitizeWorldCommodoreGifts(options.commodoreGifts);
  const openAsksByCommodoreId = new Map<string, number>();
  const asksSseVersionByCommodoreId = new Map<string, number>();
  const objectivesByCommodoreId = new Map<string, Map<string, Objective>>();
  const objectiveSignalsByCommodoreId = new Map<string, CompanionObjectiveSignal>();
  const objectivesSseVersionByCommodoreId = new Map<string, number>();
  let currentActors: readonly CompanionActorSpec[] = [];

  let listRefreshInFlight: Promise<void> | null = null;
  let listRefreshAgain = false;
  let sseController: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      cancelTimer(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const stopSse = (): void => {
    clearReconnectTimer();
    if (sseController) {
      sseController.abort();
      sseController = null;
    }
  };

  const recomputeObjectiveSignal = (commodoreId: string): boolean => {
    const map = objectivesByCommodoreId.get(commodoreId);
    const next = map && map.size > 0 ? deriveObjectiveSignal(map.values()) : EMPTY_OBJECTIVE_SIGNAL;
    const prev = objectiveSignalsByCommodoreId.get(commodoreId) ?? EMPTY_OBJECTIVE_SIGNAL;
    if (objectiveSignalsEqual(prev, next)) return false;
    if (next === EMPTY_OBJECTIVE_SIGNAL) {
      objectiveSignalsByCommodoreId.delete(commodoreId);
    } else {
      objectiveSignalsByCommodoreId.set(commodoreId, next);
    }
    return true;
  };

  const emitActors = (): void => {
    const next = connectionId
      ? projectCommodoresToCompanionActors(
        connectionId,
        commodores,
        avatarBook,
        openAsksByCommodoreId,
        locale,
        commodoreGifts,
        objectiveSignalsByCommodoreId,
      )
      : [];
    currentActors = next;
    options.onActorsChanged?.(next);
  };

  const emitAvatarFuzz = (nextFuzz: number): void => {
    if (nextFuzz === avatarFuzz) return;
    avatarFuzz = nextFuzz;
    options.onAvatarFuzzChanged?.(avatarFuzz);
  };

  const fetchAvatars = async (connId: string, gen: number): Promise<void> => {
    const seq = ++avatarFetchSeq;
    try {
      const response = await transport.request(connId, AVATARS_API_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (disposed || gen !== generation || connId !== connectionId || seq !== avatarFetchSeq) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly avatars?: unknown };
      if (disposed || gen !== generation || connId !== connectionId || seq !== avatarFetchSeq) return;
      avatarBook = sanitizeAvatarBook(payload?.avatars);
      avatarLoadedAt = Date.now();
      emitActors();
    } catch {
      // 아바타 책 조회 실패 시 키 기반 결정론적 베이스(fallbackMongleBase)로 3D 렌더링을 유지한다.
    }
  };

  const fetchGlobalSettings = async (connId: string, gen: number): Promise<void> => {
    const seq = ++settingsFetchSeq;
    try {
      const response = await transport.request(connId, GLOBAL_SETTINGS_API_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (disposed || gen !== generation || connId !== connectionId || seq !== settingsFetchSeq) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly avatarFuzz?: unknown };
      if (disposed || gen !== generation || connId !== connectionId || seq !== settingsFetchSeq) return;
      settingsLoadedAt = Date.now();
      emitAvatarFuzz(sanitizeAvatarFuzz(payload?.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ);
    } catch {
      // 전역 설정 조회 실패 시 마지막 정상 솜결 값(기본 DEFAULT_AVATAR_FUZZ)을 유지한다.
    }
  };

  const hydrateOpenAsksForCommodores = async (
    connId: string,
    gen: number,
    list: readonly ConsoleCommodoreSummary[],
  ): Promise<void> => {
    if (list.length === 0) return;
    let changed = false;
    await Promise.all(
      list.map(async (row) => {
        const startVersion = asksSseVersionByCommodoreId.get(row.commodoreId) ?? 0;
        try {
          const response = await transport.request(connId, COMMODORE_STATE_API_PATH, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            // language 생략: 서버가 상태 브로드캐스트·쓰기를 일으키지 않는 순수 읽기 요청.
            body: JSON.stringify({ commodoreId: row.commodoreId }),
          });
          if (disposed || gen !== generation || connId !== connectionId) return;
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
          const payload: unknown = await response.json();
          if (disposed || gen !== generation || connId !== connectionId) return;
          // 조회 중 SSE asks 이벤트가 먼저 도착했다면 최신 SSE 값을 덮어쓰지 않는다.
          if ((asksSseVersionByCommodoreId.get(row.commodoreId) ?? 0) !== startVersion) return;
          const openCount = extractOpenAsksCountFromStateView(payload);
          if (openCount === null) return;
          const prev = openAsksByCommodoreId.get(row.commodoreId) ?? 0;
          if (prev !== openCount) {
            openAsksByCommodoreId.set(row.commodoreId, openCount);
            changed = true;
          }
        } catch {
          // 개별 사령관 상태 조회 실패 시 기존 openAsks 값을 유지한다.
        }
      }),
    );
    if (changed && !disposed && gen === generation && connId === connectionId) {
      emitActors();
    }
  };

  const hydrateObjectivesForCommodores = async (
    connId: string,
    gen: number,
    list: readonly ConsoleCommodoreSummary[],
  ): Promise<void> => {
    if (list.length === 0) return;
    let changed = false;
    await Promise.all(
      list.map(async (row) => {
        const startVersion = objectivesSseVersionByCommodoreId.get(row.commodoreId) ?? 0;
        try {
          const response = await transport.request(connId, OBJECTIVES_STATE_API_PATH, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({ commodoreId: row.commodoreId }),
          });
          if (disposed || gen !== generation || connId !== connectionId) return;
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
          const payload = (await response.json()) as { readonly objectives?: unknown };
          if (disposed || gen !== generation || connId !== connectionId) return;
          if ((objectivesSseVersionByCommodoreId.get(row.commodoreId) ?? 0) !== startVersion) return;
          if (!Array.isArray(payload?.objectives)) return;
          const map = new Map<string, Objective>();
          for (const candidate of payload.objectives) {
            if (isObjectiveLike(candidate) && !candidate.archived && !candidate.removed) {
              map.set(candidate.id, candidate);
            }
          }
          if (map.size > 0) {
            objectivesByCommodoreId.set(row.commodoreId, map);
          } else {
            objectivesByCommodoreId.delete(row.commodoreId);
          }
          if (recomputeObjectiveSignal(row.commodoreId)) {
            changed = true;
          }
        } catch {
          // 개별 사령관 목표 상태 조회 실패 시 기존 목표 투영 값을 유지한다.
        }
      }),
    );
    if (changed && !disposed && gen === generation && connId === connectionId) {
      emitActors();
    }
  };

  const fetchCommodoreListNow = (connId: string, gen: number): Promise<void> => {
    if (listRefreshInFlight) {
      listRefreshAgain = true;
      return listRefreshInFlight;
    }
    const task = (async () => {
      do {
        listRefreshAgain = false;
        if (disposed || gen !== generation || connId !== connectionId) return;
        try {
          const response = await transport.request(connId, COMMODORE_ROUTES.list, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: "{}",
          });
          if (disposed || gen !== generation || connId !== connectionId) return;
          if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
          const payload = (await response.json()) as Partial<CommodoreListResponse>;
          if (disposed || gen !== generation || connId !== connectionId) return;
          const rawList = Array.isArray(payload?.commodores) ? payload.commodores : [];
          commodores = rawList.filter(isCommodoreSummaryLike);
          const validIds = new Set(commodores.map((row) => row.commodoreId));
          for (const key of [...openAsksByCommodoreId.keys()]) {
            if (!validIds.has(key)) {
              openAsksByCommodoreId.delete(key);
              asksSseVersionByCommodoreId.delete(key);
            }
          }
          for (const key of [...objectivesByCommodoreId.keys()]) {
            if (!validIds.has(key)) {
              objectivesByCommodoreId.delete(key);
              objectiveSignalsByCommodoreId.delete(key);
              objectivesSseVersionByCommodoreId.delete(key);
            }
          }
          emitActors();
          await Promise.all([
            hydrateOpenAsksForCommodores(connId, gen, commodores),
            hydrateObjectivesForCommodores(connId, gen, commodores),
          ]);
        } catch {
          // 일시적 연결 오류 시 마지막 정상 목록을 유지하고 SSE 재연결 시 재조회한다.
        }
      } while (listRefreshAgain && !disposed && gen === generation && connId === connectionId);
    })().finally(() => {
      if (listRefreshInFlight === task) {
        listRefreshInFlight = null;
      }
    });
    listRefreshInFlight = task;
    return task;
  };

  const handleCommodoreEvent = (ev: CommodoreEvent, connId: string, gen: number): void => {
    if (disposed || gen !== generation || connId !== connectionId) return;
    if (ev.op === "removing" || ev.op === "removed") {
      const prevLen = commodores.length;
      commodores = commodores.filter((row) => row.commodoreId !== ev.commodoreId);
      openAsksByCommodoreId.delete(ev.commodoreId);
      asksSseVersionByCommodoreId.delete(ev.commodoreId);
      objectivesByCommodoreId.delete(ev.commodoreId);
      objectiveSignalsByCommodoreId.delete(ev.commodoreId);
      objectivesSseVersionByCommodoreId.delete(ev.commodoreId);
      if (commodores.length !== prevLen) emitActors();
      return;
    }
    if (ev.op === "run") {
      let matched = false;
      commodores = commodores.map((row) => {
        if (row.commodoreId !== ev.commodoreId) return row;
        matched = true;
        return { ...row, run: ev.run };
      });
      if (matched) {
        emitActors();
      } else {
        void fetchCommodoreListNow(connId, gen);
      }
      return;
    }
    if (ev.op === "state") {
      if (ev.change === "asks" || ev.change === "clear") {
        asksSseVersionByCommodoreId.set(
          ev.commodoreId,
          (asksSseVersionByCommodoreId.get(ev.commodoreId) ?? 0) + 1,
        );
        const asks = Array.isArray(ev.state?.asks) ? ev.state.asks : [];
        const openCount = asks.filter((ask) => ask && !ask.settled).length;
        const prev = openAsksByCommodoreId.get(ev.commodoreId) ?? 0;
        const hasCommodore = commodores.some((row) => row.commodoreId === ev.commodoreId);
        if (prev !== openCount) {
          openAsksByCommodoreId.set(ev.commodoreId, openCount);
          if (hasCommodore) emitActors();
        }
        if (!hasCommodore) {
          void fetchCommodoreListNow(connId, gen);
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
        void fetchCommodoreListNow(connId, gen);
      }
    }
  };

  const handleObjectiveEvent = (ev: ObjectiveEvent, connId: string, gen: number): void => {
    if (disposed || gen !== generation || connId !== connectionId) return;
    objectivesSseVersionByCommodoreId.set(
      ev.commodoreId,
      (objectivesSseVersionByCommodoreId.get(ev.commodoreId) ?? 0) + 1,
    );
    let map = objectivesByCommodoreId.get(ev.commodoreId);
    if (ev.op === "remove" || ev.objective?.removed || ev.objective?.archived) {
      map?.delete(ev.objectiveId);
      if (map && map.size === 0) objectivesByCommodoreId.delete(ev.commodoreId);
    } else if (ev.objective && isObjectiveLike(ev.objective)) {
      if (!map) {
        map = new Map<string, Objective>();
        objectivesByCommodoreId.set(ev.commodoreId, map);
      }
      map.set(ev.objective.id, ev.objective);
    } else {
      return;
    }
    if (recomputeObjectiveSignal(ev.commodoreId) && commodores.some((row) => row.commodoreId === ev.commodoreId)) {
      emitActors();
    }
  };

  const handleObjectiveRemovedById = (objectiveId: string, connId: string, gen: number): void => {
    if (disposed || gen !== generation || connId !== connectionId) return;
    let changed = false;
    for (const [commodoreId, map] of [...objectivesByCommodoreId.entries()]) {
      if (!map.delete(objectiveId)) continue;
      objectivesSseVersionByCommodoreId.set(
        commodoreId,
        (objectivesSseVersionByCommodoreId.get(commodoreId) ?? 0) + 1,
      );
      if (map.size === 0) objectivesByCommodoreId.delete(commodoreId);
      if (recomputeObjectiveSignal(commodoreId)) changed = true;
    }
    if (changed) emitActors();
  };

  const scheduleSseReconnect = (connId: string, gen: number): void => {
    if (disposed || gen !== generation || connId !== connectionId || !visible) return;
    clearReconnectTimer();
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 6);
    reconnectTimer = scheduleTimer(() => {
      reconnectTimer = null;
      if (disposed || gen !== generation || connId !== connectionId || !visible) return;
      startSse(connId, gen);
      void fetchCommodoreListNow(connId, gen);
      if (Date.now() - avatarLoadedAt > AVATAR_STALE_MS) {
        void fetchAvatars(connId, gen);
      }
      if (Date.now() - settingsLoadedAt > AVATAR_STALE_MS) {
        void fetchGlobalSettings(connId, gen);
      }
    }, delay);
  };

  const startSse = (connId: string, gen: number): void => {
    stopSse();
    if (disposed || gen !== generation || connId !== connectionId) return;
    const controller = new AbortController();
    sseController = controller;

    void (async () => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        const response = await transport.request(connId, OBJECTIVES_EVENTS_PATH, {
          method: "GET",
          headers: { Accept: "text/event-stream" },
          signal: controller.signal,
        });
        if (disposed || gen !== generation || controller.signal.aborted) return;
        if (!response.ok || response.headers.get(RELAY_ERROR_HEADER) || !response.body) {
          if (sseController === controller) sseController = null;
          scheduleSseReconnect(connId, gen);
          return;
        }

        reconnectAttempt = 0;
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
          if (disposed || gen !== generation || controller.signal.aborted) return;
          if (name === COMMODORE_CHANNEL) {
            const parsed = parseCommodoreEvent(payload);
            if (parsed) handleCommodoreEvent(parsed, connId, gen);
          } else if (name === OBJECTIVE_CHANNEL) {
            const parsed = parseObjectiveEvent(payload);
            if (parsed) handleObjectiveEvent(parsed, connId, gen);
          } else if (name === "objective:archived" || name === OBJECTIVE_PURGED_EVENT) {
            const objectiveId = parseObjectiveIdPayload(payload);
            if (objectiveId) handleObjectiveRemovedById(objectiveId, connId, gen);
          } else if (name === "objective:restored") {
            if (commodores.length > 0) {
              void hydrateObjectivesForCommodores(connId, gen, commodores);
            }
          }
        };

        for (;;) {
          const { value, done } = await reader.read();
          if (disposed || gen !== generation || controller.signal.aborted) break;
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
        if (!disposed && gen === generation && !controller.signal.aborted) {
          if (sseController === controller) sseController = null;
          scheduleSseReconnect(connId, gen);
        }
      } catch {
        if (!disposed && gen === generation && !controller.signal.aborted) {
          if (sseController === controller) sseController = null;
          scheduleSseReconnect(connId, gen);
        }
      } finally {
        if (sseController === controller) {
          sseController = null;
        }
        if (reader) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
      }
    })();
  };

  const bootConnection = (connId: string | null): void => {
    generation += 1;
    const gen = generation;
    stopSse();
    listRefreshInFlight = null;
    listRefreshAgain = false;
    reconnectAttempt = 0;
    commodores = [];
    avatarBook = null;
    avatarLoadedAt = 0;
    avatarFetchSeq += 1;
    settingsLoadedAt = 0;
    settingsFetchSeq += 1;
    openAsksByCommodoreId.clear();
    asksSseVersionByCommodoreId.clear();
    objectivesByCommodoreId.clear();
    objectiveSignalsByCommodoreId.clear();
    objectivesSseVersionByCommodoreId.clear();

    if (!connId) {
      emitAvatarFuzz(DEFAULT_AVATAR_FUZZ);
      emitActors();
      return;
    }

    void fetchCommodoreListNow(connId, gen);
    void fetchAvatars(connId, gen);
    void fetchGlobalSettings(connId, gen);
    if (visible) {
      startSse(connId, gen);
    }
  };

  if (connectionId) {
    bootConnection(connectionId);
  }

  return {
    getActors() {
      return currentActors;
    },

    getAvatarFuzz() {
      return avatarFuzz;
    },

    setHomeConnectionId(nextId) {
      const normalized = typeof nextId === "string" && nextId.trim().length > 0 ? nextId.trim() : null;
      if (normalized === connectionId) return;
      connectionId = normalized;
      bootConnection(connectionId);
    },

    setLocale(nextLocale) {
      if (!nextLocale || nextLocale === locale) return;
      locale = nextLocale;
      if (commodores.length > 0) emitActors();
    },

    setVisible(nextVisible) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (!connectionId || disposed) return;
      if (!visible) {
        // 숨김 시 불필요한 재연결 타이머를 중단한다.
        clearReconnectTimer();
        return;
      }
      const gen = generation;
      void fetchCommodoreListNow(connectionId, gen);
      if (Date.now() - avatarLoadedAt > AVATAR_STALE_MS) {
        void fetchAvatars(connectionId, gen);
      }
      if (Date.now() - settingsLoadedAt > AVATAR_STALE_MS) {
        void fetchGlobalSettings(connectionId, gen);
      }
      if (!sseController || sseController.signal.aborted) {
        startSse(connectionId, gen);
      }
    },

    setCommodoreGifts(nextGifts) {
      const sanitized = sanitizeWorldCommodoreGifts(nextGifts);
      if (areWorldCommodoreGiftsEqual(commodoreGifts, sanitized)) return;
      commodoreGifts = sanitized;
      if (commodores.length > 0) emitActors();
    },

    invalidateAppearance(kind) {
      if (disposed || !connectionId) return;
      if (!visible) {
        if (kind === "avatarFuzz") {
          settingsFetchSeq += 1;
          settingsLoadedAt = 0;
        } else if (kind === "avatars") {
          avatarFetchSeq += 1;
          avatarLoadedAt = 0;
        }
        return;
      }
      const gen = generation;
      if (kind === "avatarFuzz") {
        void fetchGlobalSettings(connectionId, gen);
      } else if (kind === "avatars") {
        void fetchAvatars(connectionId, gen);
      }
    },

    async refreshNow() {
      if (disposed || !connectionId) return;
      const gen = generation;
      await Promise.all([
        fetchCommodoreListNow(connectionId, gen),
        fetchAvatars(connectionId, gen),
        fetchGlobalSettings(connectionId, gen),
      ]);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      generation += 1;
      avatarFetchSeq += 1;
      settingsFetchSeq += 1;
      stopSse();
      commodores = [];
      avatarBook = null;
      openAsksByCommodoreId.clear();
      asksSseVersionByCommodoreId.clear();
      objectivesByCommodoreId.clear();
      objectiveSignalsByCommodoreId.clear();
      objectivesSseVersionByCommodoreId.clear();
      currentActors = [];
    },
  };
}
