import { renderOutfit } from "../../character/props/prop-outfit.js";
import {
  THE_WORLD_CHANNEL, THE_WORLD_STATE_PATH, sanitizeWorldWardrobe, type TheWorldPersistedState, type WorldOutfit,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  delegationHeadline,
  sanitizeAdmiralStyle,
  type AdmiralPlan,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralStyleResponse,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  DEFAULT_AVATAR_FUZZ,
  sanitizeAvatarFuzz,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import { readConsoleMotionLevel, type ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import { COMMODORE_CHANNEL } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { OBJECTIVE_CHANNEL } from "@fleet-console/protocol/features/objectives/shared/types";
import { APPROVAL_CHANNEL } from "@fleet-console/protocol/foundation/approval/contract";
import { parseConsoleEventFrame } from "@fleet-console/protocol/foundation/events/contract";

import type { SocketLike } from "../../../slots/index.js";

import {
  applyWorldAdmiralEvent,
  projectWorldAdmiralActor,
  readWorldAdmiralSnapshot,
  type WorldAdmiralChanges,
  type WorldAdmiralSnapshot,
} from "../../admiral/shared/admiral-actor.js";
import { compareCompanionNotices, createCompanionNoticeCollector, type CompanionNoticeCollector } from "./companion-notices.js";
import type { CompanionWorkKind } from "./companion-work.js";
import { createAdmiralSpeechReader, type AdmiralSpeech } from "./admiral-speech.js";
import { admiralSummaryLine } from "../../admiral/client/admiral-summary-line.js";
import { getCompanionT, resolveCompanionLocale } from "./i18n.js";
import {
  type CompanionActorSpec,
  type CompanionAdmiralSpec,
  type CompanionConnectionDescriptor,
  type CompanionConnectionKind,
  type CompanionFinishedWork,
  type CompanionHostTransport,
  type CompanionNotice,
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
const RELAY_ERROR_HEADER = "x-fleet-relay-error";
const NOTICE_EVENTS: ReadonlySet<string> = new Set([
  ADMIRAL_CHANNEL, APPROVAL_CHANNEL, COMMODORE_CHANNEL, OBJECTIVE_CHANNEL,
  "objective:archived", "objective:purged", "objective:restored",
]);
/** 이 소스가 따르는 실시간 소식. 이미 열린 흐름을 나눠 쓰는 호스트가 골라 건넨다. */
export const COMPANION_SOURCE_EVENTS: readonly string[] = ["settings:experiments", "settings:motion", THE_WORLD_CHANNEL, ...NOTICE_EVENTS];

export interface CompanionAdmiralSourceOptions {
  readonly homeConnectionId: string | null;
  /** 바탕화면에 제독을 세울 서버. 없으면 집 서버다. */
  readonly serverConnectionId?: string | null | undefined;
  readonly connections?: readonly CompanionConnectionDescriptor[] | undefined;
  readonly transport: CompanionHostTransport;
  readonly locale?: string | undefined;
  readonly visible?: boolean | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly onAdmiralChanged?: ((admiral: CompanionAdmiralSpec | null) => void) | undefined;
  /** 제독이 켜진 모든 서버의 소식. 급한 순서다. */
  readonly onNoticesChanged?: ((notices: readonly CompanionNotice[]) => void) | undefined;
  /** 발밑 칩에 설 일의 종류가 바뀌었다. */
  readonly onWorkChanged?: ((kinds: readonly CompanionWorkKind[]) => void) | undefined;
  /** 바탕화면에 선 제독이 맡긴 일이 하나 끝날 때마다. `live`가 아니면 보지 못한 사이에 끝났다. */
  readonly onWorkFinished?: ((work: CompanionFinishedWork, live: boolean) => void) | undefined;
  /** 채팅을 읽는 동안에는 위임별 결과 대신 완료된 작전의 이름만 알린다. */
  readonly onTaskCompleted?: ((work: CompanionFinishedWork) => void) | undefined;
  /** 화면에 선 제독과 사람이 주고받은 말. */
  readonly onSpeech?: ((speech: AdmiralSpeech) => void) | undefined;
  /** 화면에 선 제독이 하던 입안이 바뀌었다. 없으면 `null`이다. */
  readonly onPlanChanged?: ((plan: AdmiralPlan | null, working: boolean, failed?: boolean) => void) | undefined;
  readonly onAvatarFuzzChanged?: ((fuzz: number) => void) | undefined;
  readonly onMotionChanged?: ((motion: ConsoleMotionLevel) => void) | undefined;
}

export interface CompanionAdmiralSource {
  /** 바탕화면에 두는 제독. 시작 서버의 것이다. 꺼져 있거나 아직 모르면 null. */
  getAdmiral(): CompanionActorSpec | null;
  /** 제독을 보일 서버의 설정과 첫 질문 스냅숏을 모두 받아 제독이 있는지, 질문이 있는지 확정됐는가. */
  isSettled(): boolean;
  getNotices(): readonly CompanionNotice[];
  getAvatarFuzz(): number;
  setHomeConnectionId(connectionId: string | null): void;
  setServerConnectionId(connectionId: string | null): void;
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
  readonly notices: CompanionNoticeCollector;
  readonly readSpeech: ReturnType<typeof createAdmiralSpeechReader>;
  plan: AdmiralPlan | null;
  /** 제독이 말하거나 일하는 중이다. */
  working: boolean;
  /** 제독의 최근 턴이 오류로 끝났다. */
  planFailed: boolean;
  outfit: WorldOutfit | undefined;
  outfitSeq: number;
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
  const { transport } = options;
  const scheduleTimer = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
  const cancelTimer = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);

  let homeConnectionId: string | null =
    typeof options.homeConnectionId === "string" && options.homeConnectionId.trim().length > 0
      ? options.homeConnectionId.trim()
      : null;
  let serverConnectionId = options.serverConnectionId ?? null;
  let explicitConnections: readonly CompanionConnectionDescriptor[] | undefined = options.connections;
  let locale = options.locale ?? "ko";
  let visible = options.visible ?? true;
  let disposed = false;

  let avatarFuzz: number = DEFAULT_AVATAR_FUZZ;
  const buckets = new Map<string, ConnectionBucket>();
  let connectionOrder: string[] = [];
  let currentAdmiral: CompanionAdmiralSpec | null = null;
  let currentNotices: readonly CompanionNotice[] = [];
  let noticesKey = "[]";

  const isBucketActive = (bucket: ConnectionBucket): boolean =>
    !disposed && buckets.get(bucket.descriptor.id) === bucket;

  const homeBucket = (): ConnectionBucket | undefined => {
    const ordered = connectionOrder.map((id) => buckets.get(id)!);
    return ordered.find((bucket) => bucket.descriptor.id === homeConnectionId)
      ?? ordered.find((bucket) => bucket.descriptor.kind === "home");
  };

  /** 제독을 보일 서버. 솜결은 이 기기의 표시 설정이라 늘 집 서버에서 읽는다. */
  const mainBucket = (): ConnectionBucket | undefined =>
    serverConnectionId === null ? homeBucket() : buckets.get(serverConnectionId) ?? undefined;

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
    bucket.notices.invalidate();
    active.onmessage = null;
    active.onclose = null;
    active.onerror = null;
    try { active.close(1000, "companion_stopped"); } catch { /* ignore */ }
  };

  const disposeBucket = (bucket: ConnectionBucket): void => {
    bucket.settingsFetchSeq += 1;
    stopEvents(bucket);
  };

  const emitAdmiral = (): void => {
    const main = mainBucket();
    currentAdmiral = main?.admiral
      ? {
          ...projectWorldAdmiralActor(main.admiral, main.outfit),
          name: getCompanionT(locale)("companion.admiral"),
          connectionId: main.descriptor.id,
        }
      : null;
    options.onAdmiralChanged?.(currentAdmiral);
    emitNotices();
  };

  let workKey = "";
  const emitWork = (): void => {
    const main = mainBucket();
    const kinds = main?.admiral ? main.notices.readWork() : [];
    const key = kinds.join();
    if (key === workKey) return;
    workKey = key;
    options.onWorkChanged?.(kinds);
  };

  const emitNotices = (): void => {
    emitWork();
    const t = getCompanionT(locale);
    const next: CompanionNotice[] = [];
    for (const id of connectionOrder) {
      const bucket = buckets.get(id);
      if (!bucket?.admiral) continue;
      const own = {
        connectionId: id,
        server: bucket === mainBucket() ? null : bucket.descriptor.label || id,
      };
      const items = bucket.notices.read();
      for (const { subject, detail, ...item } of items) {
        const label = subject === "ask" || subject === "review" ? "" : t(`companion.notice.${subject}`);
        next.push({ ...item, ...own, title: [label, detail].filter(Boolean).join(" · ") || t(`companion.notice.kind.${item.kind}`) });
      }
      // 제독 자신의 오류처럼 목록에 없는 이유로 주의를 끌 때도 눌러서 볼 것이 있어야 한다.
      if (items.length === 0 && bucket.admiral.star === "attention" && bucket.notices.isHydrated()) {
        next.push({ ...own, kind: "review", tone: "error", id: "admiral", at: 0, title: t("companion.notice.admiral") });
      }
    }
    next.sort(compareCompanionNotices);
    const key = JSON.stringify(next);
    if (key === noticesKey) return;
    noticesKey = key;
    currentNotices = next;
    options.onNoticesChanged?.(next);
  };

  const emitAvatarFuzz = (nextFuzz: number): void => {
    if (nextFuzz === avatarFuzz) return;
    avatarFuzz = nextFuzz;
    options.onAvatarFuzzChanged?.(avatarFuzz);
  };

  const notePlan = (bucket: ConnectionBucket, plan: AdmiralPlan | null, working: boolean, failed: boolean): void => {
    if (bucket.plan === plan && bucket.working === working && bucket.planFailed === failed) return;
    bucket.plan = plan;
    bucket.working = working;
    bucket.planFailed = failed;
    if (bucket === mainBucket()) options.onPlanChanged?.(plan, working, failed);
  };
  const readPlanEvent = (bucket: ConnectionBucket, raw: unknown): void => {
    const event = raw as { readonly op?: string; readonly state?: AdmiralStateView; readonly plan?: AdmiralPlan | null; readonly run?: { readonly phase?: string } } | null;
    if (event?.op === "plan") notePlan(bucket, event.plan ?? null, bucket.working, bucket.planFailed);
    else if (event?.op === "state" && event.state) notePlan(bucket, event.state.planning ?? null, event.state.run.phase === "turn", event.state.run.phase === "error");
    else if (event?.op === "run" && event.run) notePlan(bucket, bucket.plan, event.run.phase === "turn", event.run.phase === "error");
  };

  const applyOutfit = (bucket: ConnectionBucket, data: unknown): void => {
    if (!data || typeof data !== "object" || !("state" in data)) return;
    const state = data.state;
    if (!state || typeof state !== "object" || !("wardrobe" in state)) return;
    const outfit = renderOutfit(sanitizeWorldWardrobe(state.wardrobe).outfits.admiral,
      (state as Partial<TheWorldPersistedState>).collection);
    if (JSON.stringify(bucket.outfit) === JSON.stringify(outfit)) return;
    bucket.outfit = outfit;
    if (bucket === mainBucket()) emitAdmiral();
  };

  const refreshOutfit = async (bucket: ConnectionBucket): Promise<void> => {
    if (bucket !== mainBucket()) return;
    const seq = ++bucket.outfitSeq;
    try {
      const response = await transport.request(bucket.descriptor.id, THE_WORLD_STATE_PATH, { method: "GET" });
      if (!response.ok || response.headers.get(RELAY_ERROR_HEADER)) return;
      const data: unknown = await response.json();
      if (isBucketActive(bucket) && bucket.outfitSeq === seq) applyOutfit(bucket, data);
    } catch { /* 구 호스트와 연결 복구 중에는 마지막으로 본 복장을 유지한다. */ }
  };

  const syncAdmiral = async (bucket: ConnectionBucket, enabled: boolean): Promise<void> => {
    if (!enabled) {
      bucket.admiralChanges = undefined;
      const hadAdmiral = Boolean(bucket.admiral);
      bucket.admiral = null;
      notePlan(bucket, null, false, false);
      if (hadAdmiral) emitAdmiral();
      return;
    }
    void refreshOutfit(bucket);
    if (!bucket.admiral) {
      bucket.admiral = readWorldAdmiralSnapshot();
      emitAdmiral();
    }
    const changes: WorldAdmiralChanges = { questions: new Map(), fullState: false };
    bucket.admiralChanges = changes;
    const finishNotices = bucket.notices.beginAdmiralState();
    void bucket.notices.hydrate().then(() => { if (isBucketActive(bucket)) emitNotices(); });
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
      finishNotices(payload);
      notePlan(bucket, payload.planning ?? null, payload.run?.phase === "turn", payload.run?.phase === "error");
      emitAdmiral();
    } catch {
      // 상태 조회에 실패해도 활성 제독은 마지막 모습으로 유지한다.
    } finally {
      // 조회가 실패했거나 소켓으로 전체 상태가 먼저 왔으면 더는 이벤트를 모으지 않는다.
      finishNotices();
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
      const payload = (await response.json()) as {
        avatarFuzz?: unknown;
        motion?: unknown;
        lightMotion?: unknown;
        lowerUnfocusedFrameRate?: unknown;
        reduceMotion?: unknown;
        calmAvatars?: unknown;
        experiments?: { admiral?: unknown };
      };
      if (!isCurrent()) return;
      if (bucket === homeBucket()) {
        emitAvatarFuzz(sanitizeAvatarFuzz(payload?.avatarFuzz) ?? DEFAULT_AVATAR_FUZZ);
        options.onMotionChanged?.(readConsoleMotionLevel(payload ?? {}));
      }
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
      void fetchGlobalSettings(bucket);
    }, delay);
  };

  const dispatchEvent = (bucket: ConnectionBucket, name: string, data: string): void => {
    if (name === THE_WORLD_CHANNEL) {
      if (bucket !== mainBucket()) return;
      try {
        const payload: unknown = JSON.parse(data);
        bucket.outfitSeq++;
        applyOutfit(bucket, payload);
      } catch { /* 잘못된 이벤트는 무시한다. */ }
      return;
    }
    if (name === "settings:motion") {
      if (bucket !== homeBucket()) return;
      try {
        const event = JSON.parse(data) as {
          motion?: unknown;
          lightMotion?: unknown;
          lowerUnfocusedFrameRate?: unknown;
        };
        if (event && typeof event === "object") {
          options.onMotionChanged?.(readConsoleMotionLevel(event));
        }
      } catch { /* 잘못된 이벤트는 무시한다. */ }
      return;
    }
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
    if (!NOTICE_EVENTS.has(name)) return;
    let event: unknown;
    try { event = JSON.parse(data); } catch { return; }
    if (name === "objective:restored") {
      bucket.notices.invalidate();
      if (bucket.admiral) void bucket.notices.hydrate().then(() => { if (isBucketActive(bucket)) emitNotices(); });
      return;
    }
    if (bucket.notices.handleEvent(name, event)) emitNotices();
    if (name === ADMIRAL_CHANNEL && bucket.admiral) {
      const speech = bucket.readSpeech(event);
      if (speech && bucket === mainBucket()) options.onSpeech?.(speech);
      readPlanEvent(bucket, event);
      const next = applyWorldAdmiralEvent(bucket.admiral, event, bucket.admiralChanges);
      if (next !== bucket.admiral) {
        bucket.admiral = next;
        emitAdmiral();
      }
    }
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
        bucket.reconnectAttempt = 0;

        socket.onmessage = (event) => {
          if (!isBucketActive(bucket) || bucket.eventsSocket !== socket || typeof event.data !== "string") return;
          const frame = parseConsoleEventFrame(event.data);
          if (frame) dispatchEvent(bucket, frame.event, frame.data);
        };

        const handleClose = (): void => {
          if (bucket.eventsSocket !== socket) return;
          bucket.eventsSocket = null;
          bucket.notices.invalidate();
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

  const requestJson = async (connectionId: string, path: string, body: unknown): Promise<unknown> => {
    try {
      const response = await transport.request(connectionId, path, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      return response.ok && !response.headers.get(RELAY_ERROR_HEADER) ? await response.json() : null;
    } catch {
      return null;
    }
  };

  const reconcileConnections = (): void => {
    if (disposed) return;
    const prev = mainBucket();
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
        notices: createCompanionNoticeCollector(
          (path, body) => requestJson(descriptor.id, path, body),
          (item, taskTitle, live) => {
            if (descriptor.id !== mainBucket()?.descriptor.id) return;
            const language = resolveCompanionLocale(locale);
            const line = (text: string | undefined) => admiralSummaryLine(text, language);
            const failed = item.status === "failed";
            options.onWorkFinished?.({
              connectionId: descriptor.id,
              id: item.id,
              failed,
              at: item.completedAt ?? item.updatedAt,
              executionMode: line(item.objectiveTitle) ? item.objectiveExecutionMode : undefined,
              title: line(item.objectiveTitle) || taskTitle || line(delegationHeadline(item.request, item.fields)) || item.commodoreAlias,
              result: (failed && line(item.attentionReason)) || line(item.summary) || line(item.latestReply),
            }, live);
          },
          (task, delegationId) => {
            if (descriptor.id !== mainBucket()?.descriptor.id) return;
            options.onTaskCompleted?.({
              connectionId: descriptor.id,
              id: delegationId,
              failed: false,
              at: task.completedAt ?? task.updatedAt,
              title: task.title,
              result: "",
            });
          },
        ),
        readSpeech: createAdmiralSpeechReader(),
        plan: null,
        working: false,
        planFailed: false,
        outfit: undefined,
        outfitSeq: 0,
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

    if (buckets.size === 0) {
      emitAvatarFuzz(DEFAULT_AVATAR_FUZZ);
      emitAdmiral();
      return;
    }

    for (const bucket of added) {
      void fetchGlobalSettings(bucket);
      startEvents(bucket);
    }

    const main = mainBucket();
    if (main !== prev && main?.admiral) void refreshOutfit(main);
    if (changed || main !== prev) emitAdmiral();
  };

  reconcileConnections();

  return {
    getAdmiral() {
      return currentAdmiral;
    },

    isSettled() {
      const main = mainBucket();
      // 활성 직후 기본 포즈가 먼저 보여도 첫 질문 스냅숏까지 기다린 뒤 여는 방식을 정한다.
      return main === undefined || (main.admiral !== undefined && main.admiralChanges?.fullState !== false);
    },

    getNotices() {
      return currentNotices;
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

    setServerConnectionId(nextId) {
      if (nextId === serverConnectionId) return;
      serverConnectionId = nextId;
      const main = mainBucket();
      if (main?.admiral) void refreshOutfit(main);
      options.onPlanChanged?.(main?.plan ?? null, main?.working === true, main?.planFailed === true);
      emitAdmiral();
    },

    setConnections(nextConnections) {
      explicitConnections = nextConnections;
      reconcileConnections();
    },

    setLocale(nextLocale) {
      if (!nextLocale || nextLocale === locale) return;
      locale = nextLocale;
      emitAdmiral();
    },

    setVisible(nextVisible) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (disposed) return;
      for (const bucket of buckets.values()) {
        if (!visible) {
          stopEvents(bucket);
          continue;
        }
        void fetchGlobalSettings(bucket);
        if (!bucket.eventsSocket && !bucket.eventsConnecting) startEvents(bucket);
      }
    },

    invalidateAppearance(kind) {
      if (disposed || kind !== "avatarFuzz") return;
      const home = homeBucket();
      if (!home) return;
      if (visible) void fetchGlobalSettings(home, false);
      else home.settingsFetchSeq += 1;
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
      currentAdmiral = null;
    },
  };
}
