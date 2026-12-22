import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  sanitizeAdmiralStyle,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralStyleResponse,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  DEFAULT_AVATAR_FUZZ,
  sanitizeAvatarFuzz,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";
import { parseConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";

import type { SocketLike } from "../../../slots/index.js";

import {
  applyWorldAdmiralEvent,
  projectWorldAdmiralActor,
  readWorldAdmiralSnapshot,
  type WorldAdmiralChanges,
  type WorldAdmiralSnapshot,
} from "../../the-world/shared/world-admiral-actor.js";
import { getCompanionT } from "./i18n.js";
import {
  COMPANION_ADMIRAL_ACTOR_ID,
  type CompanionActorSpec,
  type CompanionConnectionDescriptor,
  type CompanionConnectionKind,
  type CompanionHostTransport,
} from "../shared/companion-types.js";

/**
 * 데스크톱 컴패니언 오버레이의 제독 상태와 솜결을 읽는 데이터 소스.
 *
 * - 호스트가 주입한 `CompanionHostTransport` 포트로 계약 경로와 통합 실시간 이벤트 WebSocket(`"events"`)만 소비한다.
 * - 연결(Home + Remote + WSL)마다 소켓과 재연결을 하나씩 소유한다. `connections`를 생략하면
 *   `homeConnectionId` 1건으로 폴백한다.
 */

const GLOBAL_SETTINGS_API_PATH = "/api/v1/settings/global";
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
export const RELAY_ERROR_HEADER = "x-fleet-relay-error";

/** 같은 연결 수명을 나눠 쓰는 다른 소스의 이음새. */
export interface CompanionConnectionPeer {
  connections(ordered: readonly CompanionConnectionDescriptor[]): void;
  attached(connectionId: string): void;
  opened(connectionId: string): void;
  refresh(connectionId: string): void;
  hidden(connectionId: string): void;
  detached(connectionId: string): void;
  event(connectionId: string, name: string, data: string): void;
}

export interface CompanionAdmiralSourceOptions {
  readonly homeConnectionId: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly transport: CompanionHostTransport;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly peer?: CompanionConnectionPeer | undefined;
  readonly onActorsChanged?: ((actors: readonly CompanionActorSpec[]) => void) | undefined;
  readonly onAvatarFuzzChanged?: ((fuzz: number) => void) | undefined;
}

export interface CompanionAdmiralSource {
  getActors(): readonly CompanionActorSpec[];
  getSnapshot(connectionId: string): WorldAdmiralSnapshot | null;
  /** 설정을 기다리는 동안은 undefined, 활성 제독이 없으면 null. */
  getSummonAdmiral(waitForSettings?: boolean): CompanionActorSpec | null | undefined;
  getAvatarFuzz(): number;
  setHomeConnectionId(connectionId: string | null): void;
  setConnections(connections: readonly CompanionConnectionDescriptor[] | undefined): void;
  setLocale(locale: string): void;
  setVisible(visible: boolean): void;
  /** 솜결(`avatarFuzz`)이 저장됐을 때 홈 설정만 다시 읽는다. */
  invalidateAppearance(kind: CompanionAppearanceInvalidationKind): void;
  refreshNow(): Promise<void>;
  dispose(): void;
}

interface ConnectionBucket {
  descriptor: CompanionConnectionDescriptor;
  admiral: WorldAdmiralSnapshot | null | undefined;
  admiralChanges: WorldAdmiralChanges | undefined;
  settingsFetchSeq: number;
  eventsSocket: SocketLike | null;
  eventsOpenSeq: number;
  eventsConnecting: boolean;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectAttempt: number;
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

export function createCompanionAdmiralSource(
  options: CompanionAdmiralSourceOptions,
): CompanionAdmiralSource {
  const { transport, peer } = options;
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
  const buckets = new Map<string, ConnectionBucket>();
  let connectionOrder: string[] = [];
  let currentActors: readonly CompanionActorSpec[] = [];

  const isBucketActive = (bucket: ConnectionBucket): boolean =>
    !disposed && buckets.get(bucket.descriptor.id) === bucket;

  const isHomeBucket = (bucket: ConnectionBucket): boolean =>
    bucket.descriptor.kind === "home" || bucket.descriptor.id === homeConnectionId;

  const clearReconnectTimer = (bucket: ConnectionBucket): void => {
    if (bucket.reconnectTimer === null) return;
    cancelTimer(bucket.reconnectTimer);
    bucket.reconnectTimer = null;
  };

  const stopEvents = (bucket: ConnectionBucket): void => {
    bucket.eventsOpenSeq += 1;
    bucket.eventsConnecting = false;
    clearReconnectTimer(bucket);
    if (!bucket.eventsSocket) return;
    const active = bucket.eventsSocket;
    bucket.eventsSocket = null;
    active.onmessage = null;
    active.onclose = null;
    active.onerror = null;
    try { active.close(1000, "companion_stopped"); } catch { /* ignore */ }
  };

  const disposeBucket = (bucket: ConnectionBucket): void => {
    peer?.detached(bucket.descriptor.id);
    bucket.settingsFetchSeq += 1;
    stopEvents(bucket);
  };

  const emitActors = (): void => {
    const next: CompanionActorSpec[] = [];
    for (const connectionId of connectionOrder) {
      const bucket = buckets.get(connectionId);
      if (!bucket?.admiral) continue;
      next.push({
        ...projectWorldAdmiralActor(bucket.admiral),
        id: COMPANION_ADMIRAL_ACTOR_ID,
        commodoreId: COMPANION_ADMIRAL_ACTOR_ID,
        name: getCompanionT(locale)("companion.admiral"),
        connectionId,
        connectionKind: bucket.descriptor.kind,
        connectionLabel: bucket.descriptor.label,
      });
    }
    currentActors = next;
    options.onActorsChanged?.(next);
  };

  const emitAvatarFuzz = (nextFuzz: number): void => {
    if (nextFuzz === avatarFuzz) return;
    avatarFuzz = nextFuzz;
    options.onAvatarFuzzChanged?.(avatarFuzz);
  };

  const syncAdmiral = async (bucket: ConnectionBucket, enabled: boolean): Promise<void> => {
    if (!enabled) {
      bucket.admiralChanges = undefined;
      const hadAdmiral = Boolean(bucket.admiral);
      bucket.admiral = null;
      if (hadAdmiral) emitActors();
      return;
    }
    if (!bucket.admiral) {
      bucket.admiral = readWorldAdmiralSnapshot();
      emitActors();
    }
    const changes: WorldAdmiralChanges = { questions: new Map(), fullState: false };
    bucket.admiralChanges = changes;
    const isCurrent = (): boolean =>
      isBucketActive(bucket) && changes === bucket.admiralChanges && !changes.fullState;
    try {
      const response = await transport.request(bucket.descriptor.id, ADMIRAL_API_PATHS.state, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = await response.json() as Partial<AdmiralStateView>;
      if (!isCurrent()) return;
      let styleFromEndpoint: AdmiralStyle | undefined;
      if (payload?.style === undefined && !changes.style) {
        try {
          const styleRes = await transport.request(bucket.descriptor.id, ADMIRAL_API_PATHS.style, {
            method: "GET",
            headers: { Accept: "application/json" },
          });
          if (styleRes.ok && !styleRes.headers.get(RELAY_ERROR_HEADER)) {
            const stylePayload = await styleRes.json() as Partial<AdmiralStyleResponse>;
            if (stylePayload?.style) {
              styleFromEndpoint = sanitizeAdmiralStyle(stylePayload.style);
            }
          }
        } catch {
          // 스타일 전용 엔드포인트 조회 실패 시 기본·기존 스타일을 유지한다.
        }
      }
      if (!isCurrent()) return;
      const mergedPayload = styleFromEndpoint !== undefined ? { ...payload, style: styleFromEndpoint } : payload;
      bucket.admiral = readWorldAdmiralSnapshot(mergedPayload, changes);
      emitActors();
    } catch {
      // 상태 조회에 실패해도 활성 제독은 마지막 모습으로 유지한다.
    } finally {
      if (bucket.admiralChanges === changes) bucket.admiralChanges = undefined;
    }
  };

  const fetchGlobalSettings = async (bucket: ConnectionBucket, refreshState = true): Promise<void> => {
    const seq = ++bucket.settingsFetchSeq;
    const isCurrent = (): boolean => isBucketActive(bucket) && seq === bucket.settingsFetchSeq;
    try {
      const response = await transport.request(bucket.descriptor.id, GLOBAL_SETTINGS_API_PATH, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      if (!isCurrent()) return;
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const payload = (await response.json()) as { avatarFuzz?: unknown; experiments?: { admiral?: unknown } };
      if (!isCurrent()) return;
      if (isHomeBucket(bucket)) emitAvatarFuzz(sanitizeAvatarFuzz(payload?.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ);
      const enabled = payload?.experiments?.admiral === true;
      if (refreshState || enabled !== Boolean(bucket.admiral)) await syncAdmiral(bucket, enabled);
    } catch {
      // 전역 설정 조회 실패 시 마지막 정상 값을 유지한다.
    } finally {
      if (isCurrent() && bucket.admiral === undefined) {
        bucket.admiral = null;
      }
    }
  };

  const scheduleReconnect = (bucket: ConnectionBucket): void => {
    if (!isBucketActive(bucket) || !visible) return;
    clearReconnectTimer(bucket);
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** bucket.reconnectAttempt);
    bucket.reconnectAttempt = Math.min(bucket.reconnectAttempt + 1, 6);
    bucket.reconnectTimer = scheduleTimer(() => {
      bucket.reconnectTimer = null;
      if (!isBucketActive(bucket) || !visible) return;
      startEvents(bucket);
      peer?.refresh(bucket.descriptor.id);
      void fetchGlobalSettings(bucket);
    }, delay);
  };

  const dispatchEvent = (bucket: ConnectionBucket, name: string, data: string): void => {
    if (name === "settings:experiments") {
      try {
        const event = JSON.parse(data) as { experiments?: { admiral?: unknown } };
        const enabled = event?.experiments?.admiral;
        if (typeof enabled === "boolean") {
          // 설정 요청보다 나중에 수신한 실험 토글을 우선한다.
          bucket.settingsFetchSeq += 1;
          if (enabled !== Boolean(bucket.admiral) || bucket.admiral === undefined) {
            void syncAdmiral(bucket, enabled);
          }
          return;
        }
      } catch { /* 실험 정보가 없으면 설정을 다시 조회한다. */ }
      void fetchGlobalSettings(bucket);
      return;
    }
    if (name === ADMIRAL_CHANNEL && bucket.admiral) {
      let event: unknown;
      try { event = JSON.parse(data); } catch { return; }
      const next = applyWorldAdmiralEvent(bucket.admiral, event, bucket.admiralChanges);
      if (next !== bucket.admiral) {
        bucket.admiral = next;
        emitActors();
      }
      return;
    }
    peer?.event(bucket.descriptor.id, name, data);
  };

  const startEvents = (bucket: ConnectionBucket): void => {
    stopEvents(bucket);
    if (!isBucketActive(bucket) || !visible) return;
    const openSeq = ++bucket.eventsOpenSeq;
    bucket.eventsConnecting = true;

    void transport.openEventsSocket(bucket.descriptor.id).then(
      (socket) => {
        if (!isBucketActive(bucket) || !visible || bucket.eventsOpenSeq !== openSeq) {
          try { socket.close(1000, "companion_stopped"); } catch { /* ignore */ }
          return;
        }
        bucket.eventsConnecting = false;
        bucket.eventsSocket = socket;
        peer?.opened(bucket.descriptor.id);
        bucket.reconnectAttempt = 0;

        socket.onmessage = (event) => {
          if (!isBucketActive(bucket) || bucket.eventsSocket !== socket || typeof event.data !== "string") return;
          const frame = parseConsoleEventFrame(event.data);
          if (frame) dispatchEvent(bucket, frame.event, frame.data);
        };

        const handleClose = (): void => {
          if (bucket.eventsSocket !== socket) return;
          bucket.eventsSocket = null;
          socket.onmessage = null;
          socket.onclose = null;
          socket.onerror = null;
          if (bucket.eventsOpenSeq === openSeq) scheduleReconnect(bucket);
        };

        socket.onclose = handleClose;
        socket.onerror = () => {
          if (socket.readyState >= 2) handleClose();
        };
      },
      () => {
        if (!isBucketActive(bucket) || bucket.eventsOpenSeq !== openSeq) return;
        bucket.eventsConnecting = false;
        scheduleReconnect(bucket);
      },
    );
  };

  const reconcileConnections = (): void => {
    if (disposed) return;
    const nextDescriptors = normalizeConnections(homeConnectionId, explicitConnections);
    const nextOrder = nextDescriptors.map((d) => d.id);

    let changed = connectionOrder.length !== nextOrder.length
      || connectionOrder.some((id, idx) => id !== nextOrder[idx]);
    for (const [id, bucket] of [...buckets.entries()]) {
      if (nextOrder.includes(id)) continue;
      disposeBucket(bucket);
      buckets.delete(id);
      changed = true;
    }

    const added: ConnectionBucket[] = [];
    for (const descriptor of nextDescriptors) {
      const existing = buckets.get(descriptor.id);
      if (existing) {
        if (existing.descriptor.kind !== descriptor.kind || existing.descriptor.label !== descriptor.label) {
          existing.descriptor = descriptor;
          changed = true;
        }
        continue;
      }
      const created: ConnectionBucket = {
        descriptor,
        admiral: undefined,
        admiralChanges: undefined,
        settingsFetchSeq: 0,
        eventsSocket: null,
        eventsOpenSeq: 0,
        eventsConnecting: false,
        reconnectTimer: null,
        reconnectAttempt: 0,
      };
      buckets.set(descriptor.id, created);
      added.push(created);
    }
    connectionOrder = nextOrder;
    peer?.connections(nextDescriptors);

    if (buckets.size === 0) {
      emitAvatarFuzz(DEFAULT_AVATAR_FUZZ);
      emitActors();
      return;
    }

    for (const bucket of added) {
      peer?.attached(bucket.descriptor.id);
      void fetchGlobalSettings(bucket);
      startEvents(bucket);
    }

    if (changed) emitActors();
  };

  reconcileConnections();

  return {
    getActors() {
      return currentActors;
    },

    getSnapshot(connectionId) {
      return buckets.get(connectionId)?.admiral ?? null;
    },

    getSummonAdmiral(waitForSettings = true) {
      const ordered = connectionOrder.map(id => buckets.get(id)!)
        .sort((a, b) => Number(isHomeBucket(b)) - Number(isHomeBucket(a)));
      for (const bucket of ordered) {
        // 활성 직후 기본 포즈가 먼저 표시돼도 첫 질문 스냅숏까지 기다린 뒤 열기 모드를 결정한다.
        if (waitForSettings && (bucket.admiral === undefined || bucket.admiralChanges?.fullState === false)) {
          return undefined;
        }
        if (bucket.admiral) {
          return currentActors.find(actor => actor.connectionId === bucket.descriptor.id);
        }
      }
      return null;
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
      if (disposed) return;
      for (const bucket of buckets.values()) {
        if (!visible) {
          peer?.hidden(bucket.descriptor.id);
          stopEvents(bucket);
          continue;
        }
        peer?.refresh(bucket.descriptor.id);
        void fetchGlobalSettings(bucket);
        if (!bucket.eventsSocket && !bucket.eventsConnecting) startEvents(bucket);
      }
    },

    invalidateAppearance(kind) {
      if (disposed || kind !== "avatarFuzz") return;
      for (const bucket of buckets.values()) {
        if (!isHomeBucket(bucket)) continue;
        if (visible) void fetchGlobalSettings(bucket, false);
        else bucket.settingsFetchSeq += 1;
      }
    },

    async refreshNow() {
      if (disposed) return;
      await Promise.all([...buckets.values()].map((bucket) => fetchGlobalSettings(bucket)));
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const bucket of buckets.values()) disposeBucket(bucket);
      buckets.clear();
      connectionOrder = [];
      currentActors = [];
    },
  };
}
