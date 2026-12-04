import {
  COMMODORE_ROUTES,
  type CommodoreListResponse,
  type ConsoleCommodoreSummary,
} from "@fleet-console/protocol/features/commodore/shared/contracts/theaters";
import {
  COMMODORE_CHANNEL,
  type CommodoreEvent,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import {
  AVATARS_API_PATH,
  commodoreAvatarKey,
  fallbackMongleBase,
  mongleBase,
  sanitizeAvatarBook,
  type AvatarBook,
  type MongleActivity,
  type MongleState,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import type { CompanionActorSpec } from "../shared/companion-types.js";

/**
 * 데스크톱 컴패니언 오버레이용 실제 사령관·아바타 데이터 소스.
 *
 * - 기존 `persist:fleet-desktop-screen` 세션의 `/s/<homeConnectionId>/api/v1/...` 홈 릴레이를 직접 소비한다.
 * - `POST /api/v1/commodore/list`, `GET /api/v1/avatars`, SSE `GET /api/v1/objectives/events`(`commodore` 채널)를
 *   단일 연결로 구독해 실제 사령관 목록·외형·실행 상태 변화를 즉시 `CompanionActorSpec[]`로 투영한다.
 * - 가짜/목업 사령관이나 2D 대체 캐릭터는 생성하지 않는다.
 */

const OBJECTIVES_EVENTS_PATH = "/api/v1/objectives/events";
const AVATAR_STALE_MS = 60_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const RELAY_ERROR_HEADER = "x-fleet-relay-error";

export interface CompanionCommodoreSourceOptions {
  readonly homeConnectionId: string | null;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly onActorsChanged?: ((actors: readonly CompanionActorSpec[]) => void) | undefined;
}

export interface CompanionCommodoreSource {
  getActors(): readonly CompanionActorSpec[];
  setHomeConnectionId(connectionId: string | null): void;
  setLocale(locale: string): void;
  setVisible(visible: boolean): void;
  refreshNow(): Promise<void>;
  dispose(): void;
}

export function buildHomeRelayUrl(connectionId: string, contractPath: string): string {
  const normalizedPath = contractPath.startsWith("/") ? contractPath : `/${contractPath}`;
  return `/s/${encodeURIComponent(connectionId)}${normalizedPath}`;
}

export function projectCommodoresToCompanionActors(
  connectionId: string,
  commodores: readonly ConsoleCommodoreSummary[],
  avatarBook: AvatarBook | null,
  openAsksByCommodoreId: ReadonlyMap<string, number>,
  locale: string,
): readonly CompanionActorSpec[] {
  const isEn = locale.toLowerCase().startsWith("en");
  const actors: CompanionActorSpec[] = [];
  for (let i = 0; i < commodores.length; i += 1) {
    const row = commodores[i]!;
    const key = commodoreAvatarKey(row.commodoreId);
    const storedLook = avatarBook?.[key];
    const baseId = storedLook ? storedLook.base : fallbackMongleBase(key);
    const spec = mongleBase(baseId);
    const tone = spec.quaker ? spec.tone : (storedLook?.tone ?? spec.tone);
    const defaultName = isEn ? spec.name.en : spec.name.ko;
    const displayName = (row.alias && row.alias.trim().length > 0 ? row.alias.trim() : null)
      ?? (row.label && row.label.trim().length > 0 ? row.label.trim() : null)
      ?? defaultName;

    const openAsks = openAsksByCommodoreId.get(row.commodoreId) ?? 0;
    const isRunning = row.run.phase === "turn";
    const isError = row.run.phase === "error";
    const needsAttention = openAsks > 0;
    const state: MongleState = needsAttention
      ? "decision"
      : isRunning
        ? "running"
        : isError
          ? "error"
          : "idle";
    const activity: MongleActivity | null = isRunning ? (row.run.step ?? "delegate") : null;

    actors.push({
      id: `commodore:${row.commodoreId}`,
      connectionId,
      commodoreId: row.commodoreId,
      name: displayName,
      baseId: spec.id,
      shape: spec.shape,
      tone,
      quaker: spec.quaker ?? null,
      state,
      activity,
      needsAttention,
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

export function createCompanionCommodoreSource(
  options: CompanionCommodoreSourceOptions,
): CompanionCommodoreSource {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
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
  const openAsksByCommodoreId = new Map<string, number>();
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

  const emitActors = (): void => {
    const next = connectionId
      ? projectCommodoresToCompanionActors(connectionId, commodores, avatarBook, openAsksByCommodoreId, locale)
      : [];
    currentActors = next;
    options.onActorsChanged?.(next);
  };

  const fetchAvatars = async (connId: string, gen: number): Promise<void> => {
    try {
      const response = await fetchImpl(buildHomeRelayUrl(connId, AVATARS_API_PATH), {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (disposed || gen !== generation || connId !== connectionId) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { readonly avatars?: unknown };
      if (disposed || gen !== generation || connId !== connectionId) return;
      avatarBook = sanitizeAvatarBook(payload?.avatars);
      avatarLoadedAt = Date.now();
      emitActors();
    } catch {
      // 아바타 책 조회 실패 시 키 기반 결정론적 베이스(fallbackMongleBase)로 3D 렌더링을 유지한다.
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
          const response = await fetchImpl(buildHomeRelayUrl(connId, COMMODORE_ROUTES.list), {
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
          emitActors();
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
      if (ev.change === "asks") {
        const asks = Array.isArray(ev.state?.asks) ? ev.state.asks : [];
        const openCount = asks.filter((ask) => ask && !ask.settled).length;
        const prev = openAsksByCommodoreId.get(ev.commodoreId) ?? 0;
        if (prev !== openCount) {
          openAsksByCommodoreId.set(ev.commodoreId, openCount);
          emitActors();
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
        const response = await fetchImpl(buildHomeRelayUrl(connId, OBJECTIVES_EVENTS_PATH), {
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
    openAsksByCommodoreId.clear();

    if (!connId) {
      emitActors();
      return;
    }

    void fetchCommodoreListNow(connId, gen);
    void fetchAvatars(connId, gen);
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
      if (!sseController || sseController.signal.aborted) {
        startSse(connectionId, gen);
      }
    },

    async refreshNow() {
      if (disposed || !connectionId) return;
      const gen = generation;
      await Promise.all([
        fetchCommodoreListNow(connectionId, gen),
        fetchAvatars(connectionId, gen),
      ]);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      generation += 1;
      stopSse();
      commodores = [];
      avatarBook = null;
      openAsksByCommodoreId.clear();
      currentActors = [];
    },
  };
}
