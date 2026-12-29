import { useEffect, useSyncExternalStore } from "react";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  ADMIRAL_DEFAULT_REPORT_LEVEL,
  ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
  ADMIRAL_TASK_RECENT_MS,
  DEFAULT_ADMIRAL_STYLE,
  MAX_ADMIRAL_TRANSCRIPT_PAGE,
  areAdmiralStylesEqual,
  isTaskVisibleByDefault,
  sanitizeAdmiralStyle,
  type AdmiralActivityItem,
  type AdmiralAnswer,
  type AdmiralAskAnswer,
  type AdmiralCommandMode,
  type AdmiralCoordinates,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralLiveEvent,
  type AdmiralPlanEdit,
  type AdmiralRecallResult,
  type AdmiralReportLevel,
  type AdmiralReportRef,
  type AdmiralStateView,
  type AdmiralStyle,
  type AdmiralStylePatch,
  type AdmiralStyleResponse,
  type AdmiralTask,
  type AdmiralTaskHistoryPage,
  type AdmiralTranscriptEntry,
  type AdmiralTranscriptPage,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { CommodoreMessageReferenceInput } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import type { ClientConsoleEventsCapability } from "../../workbench/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import { getGlobalSettingsStoreState, subscribe as subscribeGlobalSettings } from "../../settings/client/global-settings-store.js";
import { isAdmiralDrawerLayout } from "./admiral-panel-layout.js";
import { toWireCommodoreReferences, type CommodoreOutgoingReference } from "../../commodore/client/commodore-state.js";
import { DeliveryDismissed, type MessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { readAdmiralDraft } from "./admiral-draft.js";
import {
  getOptionalScreenStorage,
  subscribeScreenRuntimeHost,
} from "../../../core/client/src/runtime/screen-runtime.js";
import {
  ADMIRAL_ACTIVITY_SECTIONS_KEY,
  type SubscribableKeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";
import { followFleetLead, getFleetLead, staysInFleet } from "../../../core/client/src/runtime/fleet-lead.js";
import { subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { CHROME_DISCONNECTED_CODE } from "../../browser/client/fleet-chrome-recovery.js";

export const ADMIRAL_SURFACE_ID = "admiral" as const;

const MAX_TIMEOUT_MS = 2_147_483_647;

/** 켜둔 화면에서 완료·취소·종료 태스크가 24시간 경계를 넘는 가장 가까운 시점까지의 대기 시간(ms). */
export function nextAdmiralTaskExpiryDelayMs(tasks: readonly AdmiralTask[], now = Date.now()): number | null {
  let nearest: number | null = null;
  for (const task of tasks) {
    if (!isTaskVisibleByDefault(task, now)) continue;
    if (task.status !== "completed" && task.status !== "cancelled" && task.status !== "closed") continue;
    const settledAt = task.completedAt ?? task.updatedAt;
    const remaining = settledAt + ADMIRAL_TASK_RECENT_MS - now;
    if (remaining <= 0) continue;
    if (nearest === null || remaining < nearest) {
      nearest = remaining;
    }
  }
  if (nearest === null) return null;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1000, nearest + 250));
}

export interface AdmiralLiveStream {
  readonly text: string;
  readonly thinking: string;
  readonly turnId?: string;
  readonly planId?: string;
  readonly reportDelegationIds?: readonly string[];
  readonly answer?: AdmiralAnswer;
}

export interface AdmiralRecallNotice {
  readonly taskId: string;
  readonly at: number;
  readonly result: AdmiralRecallResult;
}

export interface AdmiralAskFocusRequest {
  readonly delegationId: string;
  readonly askId: string;
  readonly nonce: number;
}

export type AdmiralActivitySectionKey = "attention" | "active" | "recent";

export interface AdmiralActivitySectionCollapsed {
  readonly attention: boolean;
  readonly active: boolean;
  readonly recent: boolean;
}

const DEFAULT_ACTIVITY_SECTION_COLLAPSED: AdmiralActivitySectionCollapsed = Object.freeze({
  attention: false,
  active: false,
  recent: false,
});

export interface AdmiralReportFocusRequest {
  readonly seq: number;
  readonly nonce: number;
  /** 요청할 때의 `focusComposerNonce`. 그 뒤에 보고를 입력창에 연결하면 연결한 쪽이 앞선다. */
  readonly afterFocus: number;
}

export interface AdmiralClientSnapshot {
  readonly installed: boolean;
  readonly connectionEpoch: number;
  readonly state: AdmiralStateView | null;
  readonly style: AdmiralStyle;
  readonly stylePersisted: boolean;
  readonly styleLoaded: boolean;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly transcript: readonly AdmiralTranscriptEntry[];
  readonly olderReports: readonly AdmiralTranscriptEntry[] | null;
  readonly transcriptLoaded: boolean;
  readonly hasMoreTranscript: boolean;
  readonly loadingOlder: boolean;
  readonly live: AdmiralLiveStream;
  readonly sending: boolean;
  readonly error: string | null;
  /** 도킹(넓은 화면) 활동 패널 열림 여부. */
  readonly railOpen: boolean;
  /** 좁은 화면(`<900px` 또는 도킹 불가 스테이지) 드로어 열림 여부(도킹과 독립, 기본 닫힘). */
  readonly railDrawerOpen: boolean;
  /** 대화 위임 링크 등으로 활동 패널 열기를 명시 요청할 때마다 증가(더 월드 호스트 슬라이드 동기화용). */
  readonly railOpenRequestNonce: number;
  /** 위임 링크 클릭 시 활동 패널 목록에서 강제 노출·스크롤할 대상 태스크 ID. */
  readonly revealTaskId: string | null;
  /** 영속 활동 패널 섹션 접힘 상태 (`ADMIRAL_ACTIVITY_SECTIONS_KEY` 동기화). 기본 모두 펼침(`false`). */
  readonly activitySectionCollapsed: AdmiralActivitySectionCollapsed;
  readonly requestedAsk: AdmiralAskFocusRequest | null;
  readonly focusComposerNonce: number;
  /** 작전 패널에서 보러 간 보고. 대화가 닫히면 비운다. */
  readonly requestedReport: AdmiralReportFocusRequest | null;
  /** 입력창이 쓰는 자리. `plan`이면 작전 입안을 여는 첫 말이다. */
  readonly composing: "chat" | "plan";
  /** 명령 방식을 바꾸는 요청이 도는 중이다. 뒤에 고른 방식이 앞 요청의 응답에 묻히지 않게 그동안 고르지 못한다. */
  readonly commandPending: boolean;
  /** 입안에서 제독의 답을 기다리기 시작한 시각(ms). */
  readonly planWaitingSince: number | null;
  /** 갑판에 보일 오류·경고 코드(`plan_changed`, `proposal_expired` 등). */
  readonly planError: string | null;
  /** 최근 거둬들이기 결과(이미 만들어진 목표·되물리지 못한 태스크포스 말 안내용). */
  readonly lastRecall: AdmiralRecallNotice | null;
  readonly pendingDraft: { readonly text: string; readonly nonce: number } | null;
}

const EMPTY_LIVE: AdmiralLiveStream = Object.freeze({
  text: "",
  thinking: "",
});

const INITIAL_SNAPSHOT: AdmiralClientSnapshot = Object.freeze({
  installed: false,
  connectionEpoch: 0,
  state: null,
  style: DEFAULT_ADMIRAL_STYLE,
  stylePersisted: false,
  styleLoaded: false,
  loaded: false,
  loading: false,
  transcript: [],
  olderReports: null,
  transcriptLoaded: false,
  hasMoreTranscript: false,
  loadingOlder: false,
  live: EMPTY_LIVE,
  sending: false,
  error: null,
  railOpen: true,
  railDrawerOpen: false,
  railOpenRequestNonce: 0,
  revealTaskId: null,
  activitySectionCollapsed: DEFAULT_ACTIVITY_SECTION_COLLAPSED,
  requestedAsk: null,
  focusComposerNonce: 0,
  requestedReport: null,
  composing: "chat",
  commandPending: false,
  planWaitingSince: null,
  planError: null,
  lastRecall: null,
  pendingDraft: null,
});

export const MAX_ADMIRAL_TASK_HISTORY_QUERY = 200;
let styleMutationSeq = 0;
let inFlightStyleLoad: { readonly epoch: number; readonly promise: Promise<AdmiralStyle | null> } | null = null;

interface AdmiralRuntimeDeps {
  readonly api: ClientApiCapability;
  readonly consoleEvents: ClientConsoleEventsCapability;
  readonly models: ClientModelsCapability;
}

let deps: AdmiralRuntimeDeps | null = null;
let transcriptRevision = 0;
let snapshot: AdmiralClientSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();
let boundDevice: SubscribableKeyValueStore | null = null;
let activitySectionsUnsubscribe: (() => void) | null = null;

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return getOptionalScreenStorage()?.device ?? null;
}

function parseActivitySectionCollapsed(raw: string | null): AdmiralActivitySectionCollapsed {
  if (!raw) return DEFAULT_ACTIVITY_SECTION_COLLAPSED;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_ACTIVITY_SECTION_COLLAPSED;
    }
    const record = parsed as Record<string, unknown>;
    const attention = typeof record.attention === "boolean"
      ? record.attention
      : DEFAULT_ACTIVITY_SECTION_COLLAPSED.attention;
    const active = typeof record.active === "boolean"
      ? record.active
      : DEFAULT_ACTIVITY_SECTION_COLLAPSED.active;
    const recent = typeof record.recent === "boolean"
      ? record.recent
      : DEFAULT_ACTIVITY_SECTION_COLLAPSED.recent;
    if (
      attention === DEFAULT_ACTIVITY_SECTION_COLLAPSED.attention
      && active === DEFAULT_ACTIVITY_SECTION_COLLAPSED.active
      && recent === DEFAULT_ACTIVITY_SECTION_COLLAPSED.recent
    ) {
      return DEFAULT_ACTIVITY_SECTION_COLLAPSED;
    }
    return { attention, active, recent };
  } catch {
    return DEFAULT_ACTIVITY_SECTION_COLLAPSED;
  }
}

function syncActivitySectionsFromDevice(device: SubscribableKeyValueStore | null, notify: boolean): void {
  const next = device
    ? parseActivitySectionCollapsed(device.get(ADMIRAL_ACTIVITY_SECTIONS_KEY))
    : DEFAULT_ACTIVITY_SECTION_COLLAPSED;
  const current = snapshot.activitySectionCollapsed;
  if (
    current.attention === next.attention
    && current.active === next.active
    && current.recent === next.recent
  ) {
    return;
  }
  snapshot = { ...snapshot, activitySectionCollapsed: next };
  if (notify) emit();
}

function hydrateActivitySectionsIfNeeded(notify = false): void {
  const device = readDeviceStorage();
  if (device === boundDevice) return;
  activitySectionsUnsubscribe?.();
  activitySectionsUnsubscribe = null;
  boundDevice = device;
  syncActivitySectionsFromDevice(device, notify);
  if (device) {
    activitySectionsUnsubscribe = device.subscribe(ADMIRAL_ACTIVITY_SECTIONS_KEY, () => {
      if (boundDevice !== device) return;
      syncActivitySectionsFromDevice(device, true);
    });
  }
}

hydrateActivitySectionsIfNeeded(false);
subscribeScreenRuntimeHost(() => {
  hydrateActivitySectionsIfNeeded(true);
});
let autoSettleTimer: ReturnType<typeof setTimeout> | null = null;
const MAX_LIVE_RECEIVED_AT_ENTRIES = 500;
const liveEntryReceivedAt = new Map<string, number>();
const liveReportTurnReceivedAt = new Map<string, number>();

function rememberLiveTimestamp(map: Map<string, number>, key: string, at: number): void {
  if (!map.has(key) && map.size >= MAX_LIVE_RECEIVED_AT_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, at);
}

/** 실시간 SSE로 도착한 위임·자동 보고 항목의 수신 시각 — 과거 기록에는 undefined를 돌려 등장 애니메이션이 재실행되지 않게 한다. */
export function getAdmiralEntryReceivedAt(entryId: string): number | undefined {
  return liveEntryReceivedAt.get(entryId);
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 전권 위임을 끈 결과를 서버를 바꾸느라 듣지 못한 입안 선택. 그 서버의 상태를 다시 받으면 정한다. */
const unsettledPlanning = new WeakSet<ReturnType<typeof readAdmiralDraft>>();

/** 흘러나오는 글을 뺀 제독의 상태. 글이 보이기 시작했는지만 남긴다. */
export type AdmiralSettledSnapshot = Omit<AdmiralClientSnapshot, "live"> & { readonly speaking: boolean };

const speaks = ({ live }: AdmiralClientSnapshot): boolean => Boolean(live.text && !live.planId);
/** 이 시간이 지나면 글만 흐르는 동안에도 한 번 새로 준다. 활동 패널의 「N분 전」이 답이 끝날 때까지 멈추지 않게 한다. */
const SETTLED_REFRESH_MS = 10_000;
let settled: { readonly source: AdmiralClientSnapshot; readonly at: number; readonly value: AdmiralSettledSnapshot } | null = null;

export function readAdmiralSettled(): AdmiralSettledSnapshot {
  if (settled?.source === snapshot) return settled.value;
  const speaking = speaks(snapshot);
  const previous = settled;
  const now = Date.now();
  const same = previous !== null && previous.value.speaking === speaking && now - previous.at < SETTLED_REFRESH_MS
    && (Object.keys(snapshot) as (keyof AdmiralClientSnapshot)[]).every((key) => key === "live" || snapshot[key] === previous.source[key]);
  if (same) {
    settled = { ...previous, source: snapshot };
    return previous.value;
  }
  const { live: _live, ...rest } = snapshot;
  settled = { source: snapshot, at: now, value: { ...rest, speaking } };
  return settled.value;
}

/** 흘러나오는 글을 읽지 않는 화면이 쓴다. 글자마다 다시 그리지 않는다. */
export function useAdmiralSettled(): AdmiralSettledSnapshot {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralSettled, readAdmiralSettled);
}

function update(patch: Partial<AdmiralClientSnapshot>): void {
  const { state: previous, composing } = snapshot;
  snapshot = { ...snapshot, ...patch };
  // 입안을 고른 사이 다른 기기가 전권 위임을 켜면 나중에 고른 쪽을 따른다.
  if (snapshot.composing === "plan" && previous && previous.command !== "full" && snapshot.state?.command === "full") {
    snapshot = { ...snapshot, composing: "chat" };
  }
  const draft = readAdmiralDraft();
  // 끄지 못했으면 전권 위임에 그대로 머문다.
  if (patch.state && unsettledPlanning.delete(draft) && patch.state.command === "full") snapshot = { ...snapshot, composing: "chat" };
  // 서버 전환 때 초안을 복원하기 전에 설정 구독자가 로딩 상태를 먼저 알릴 수 있다.
  // 입력 모드를 정한 경우에만 그 서버에 저장해 둔 선택을 바꾼다.
  if (patch.composing !== undefined || snapshot.composing !== composing) draft.composing = snapshot.composing;
  emit();
}

function clearAutoSettle(): void {
  if (autoSettleTimer !== null) {
    clearTimeout(autoSettleTimer);
    autoSettleTimer = null;
  }
}

export function setAdmiralActivitySectionCollapsed(
  section: AdmiralActivitySectionKey,
  collapsed: boolean,
): void {
  hydrateActivitySectionsIfNeeded(false);
  if (snapshot.activitySectionCollapsed[section] === collapsed) return;
  const nextSections: AdmiralActivitySectionCollapsed = {
    ...snapshot.activitySectionCollapsed,
    [section]: collapsed,
  };
  update({ activitySectionCollapsed: nextSections });
  readDeviceStorage()?.set(ADMIRAL_ACTIVITY_SECTIONS_KEY, JSON.stringify(nextSections));
}

export function toggleAdmiralActivitySectionCollapsed(section: AdmiralActivitySectionKey): void {
  hydrateActivitySectionsIfNeeded(false);
  setAdmiralActivitySectionCollapsed(section, !snapshot.activitySectionCollapsed[section]);
}

export function hasUnacknowledgedTasks(state: AdmiralStateView): boolean {
  return state.tasks.some((task) => task.status === "completed"
    && (task.completedAt ?? task.updatedAt) > (state.lastAcknowledgedAt ?? 0));
}

// 단순 응답의 별 표시는 기존대로 정리하되, 새 완료는 사람이 확인할 때까지 남긴다.
function canSettleResponse(state: AdmiralStateView | null): boolean {
  return state?.star.state === "complete" && !hasUnacknowledgedTasks(state);
}

function scheduleAutoSettleIfComplete(state: AdmiralStateView | null): void {
  clearAutoSettle();
  if (!canSettleResponse(state)) return;
  autoSettleTimer = setTimeout(() => {
    autoSettleTimer = null;
    if (canSettleResponse(snapshot.state)) {
      void acknowledgeAdmiral();
    }
  }, 6500);
}

export function readAdmiralStyle(): AdmiralStyle {
  return snapshot.style;
}

export function useAdmiralStyle(): AdmiralStyle {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralStyle, () => DEFAULT_ADMIRAL_STYLE);
}

export function getAdmiralModelsCapability(): ClientModelsCapability | null {
  return deps?.models ?? null;
}

export function readAdmiralSnapshot(): AdmiralClientSnapshot {
  return snapshot;
}

/**
 * 대화 칸에 보이는 기록이 있는가 — 없으면 본문은 첫 화면(`AdmiralWelcomeHero`)을 세우고, 머리 칩·레일의 제독 컨텍스트 카드는 걷는다.
 * 본문의 빈 상태 판정과 같은 기준이어야 아바타가 첫 화면에서 머리로 올라가는 순간이 한 번에 맞는다.
 */
export function hasVisibleAdmiralTranscript(snap: Pick<AdmiralSettledSnapshot, "speaking" | "transcript">): boolean {
  if (snap.speaking) return true;
  return snap.transcript.some((entry) => {
    if (entry.kind === "message" || entry.kind === "delegation") return true;
    if (entry.kind === "text") return !(entry.planId && entry.reportDelegationIds?.length) && entry.text.trim().length > 0;
    if (entry.kind === "result") return entry.outcome === "error" || entry.outcome === "cancelled";
    if (entry.kind === "tool") return entry.ok === false && entry.error === CHROME_DISCONNECTED_CODE;
    return false;
  });
}

export function subscribeAdmiral(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useAdmiralSnapshot(): AdmiralClientSnapshot {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralSnapshot, () => INITIAL_SNAPSHOT);
}

function normalizeAdmiralApiPath(path: string): string {
  return path.startsWith("/api/v1/") ? path.slice("/api/v1".length) : path;
}

function readLegacyAdmiralStyleRaw(): string | null {
  try {
    const fromDevice = getOptionalScreenStorage()?.device.get(ADMIRAL_STYLE_LEGACY_STORAGE_KEY) ?? null;
    if (fromDevice !== null) return fromDevice;
  } catch {
    // ignore storage read error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(ADMIRAL_STYLE_LEGACY_STORAGE_KEY);
    }
  } catch {
    // ignore localStorage read error
  }
  return null;
}

function clearLegacyAdmiralStyle(): void {
  try {
    getOptionalScreenStorage()?.device.set(ADMIRAL_STYLE_LEGACY_STORAGE_KEY, null);
  } catch {
    // ignore storage write error
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(ADMIRAL_STYLE_LEGACY_STORAGE_KEY);
    }
  } catch {
    // ignore localStorage write error
  }
}

function applyStyleSnapshot(style: AdmiralStyle, persisted: boolean, loaded = true): void {
  const sameStyle = areAdmiralStylesEqual(snapshot.style, style);
  const nextStyle = sameStyle ? snapshot.style : style;
  const nextState = snapshot.state
    ? (snapshot.state.style && areAdmiralStylesEqual(snapshot.state.style, nextStyle) && snapshot.state.stylePersisted === persisted
      ? snapshot.state
      : { ...snapshot.state, style: nextStyle, stylePersisted: persisted })
    : null;
  if (
    nextStyle === snapshot.style
    && snapshot.stylePersisted === persisted
    && snapshot.styleLoaded === loaded
    && nextState === snapshot.state
  ) {
    return;
  }
  update({
    style: nextStyle,
    stylePersisted: persisted,
    styleLoaded: loaded,
    ...(nextState !== snapshot.state ? { state: nextState } : {}),
  });
}

async function getAdmiralJson<T>(path: string): Promise<T> {
  if (!deps) throw new Error("admiral_not_installed");
  let res: Response;
  try {
    res = await deps.api.fetch(normalizeAdmiralApiPath(path), {
      method: "GET",
    });
  } catch (err) {
    const apiBody = (err as { body?: { error?: unknown } } | null)?.body;
    if (typeof apiBody?.error === "string" && apiBody.error) {
      throw new Error(apiBody.error);
    }
    throw err;
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const data = await res.json() as { error?: string };
      if (typeof data?.error === "string" && data.error) code = data.error;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(code);
  }
  return await res.json() as T;
}

async function postAdmiralJson<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  if (!deps) throw new Error("admiral_not_installed");
  let res: Response;
  try {
    res = await deps.api.fetch(normalizeAdmiralApiPath(path), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    const apiBody = (err as { body?: { error?: unknown } } | null)?.body;
    if (typeof apiBody?.error === "string" && apiBody.error) {
      throw new Error(apiBody.error);
    }
    throw err;
  }
  if (!res.ok) {
    let code = `http_${res.status}`;
    try {
      const data = await res.json() as { error?: string };
      if (typeof data?.error === "string" && data.error) code = data.error;
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(code);
  }
  return await res.json() as T;
}

function upsertDelegation(
  list: readonly AdmiralDelegation[],
  item: AdmiralDelegation,
): readonly AdmiralDelegation[] {
  const index = list.findIndex((entry) => entry.id === item.id);
  if (index === -1) return [item, ...list];
  const next = list.slice();
  next[index] = item;
  return next;
}

function prependActivity(
  list: readonly AdmiralActivityItem[],
  item: AdmiralActivityItem,
): readonly AdmiralActivityItem[] {
  if (list.some((entry) => entry.id === item.id)) return list;
  return [item, ...list].slice(0, 200);
}

const MAX_HELD_ENTRIES = 2_000;

function appendTranscript(
  list: readonly AdmiralTranscriptEntry[],
  entry: AdmiralTranscriptEntry,
): { readonly entries: readonly AdmiralTranscriptEntry[]; readonly truncated: boolean } {
  if (entry.kind === "clear") return { entries: [], truncated: false };
  if (list.some((existing) => existing.seq === entry.seq)) return { entries: list, truncated: false };
  const last = list[list.length - 1];
  const next = !last || entry.seq > last.seq
    ? [...list, entry]
    : [...list, entry].sort((a, b) => a.seq - b.seq);
  if (next.length > MAX_HELD_ENTRIES) {
    return { entries: next.slice(-MAX_HELD_ENTRIES), truncated: true };
  }
  return { entries: next, truncated: false };
}

function applyLiveEvent(live: AdmiralLiveStream, event: AdmiralLiveEvent): AdmiralLiveStream {
  switch (event.kind) {
    case "text-delta": {
      const sameTurn = !event.turnId || !live.turnId || event.turnId === live.turnId;
      const baseText = sameTurn ? live.text : "";
      const baseThinking = sameTurn ? live.thinking : "";
      const baseReportIds = sameTurn ? live.reportDelegationIds : undefined;
      const nextIds = event.reportDelegationIds && event.reportDelegationIds.length > 0
        ? [...new Set([...(baseReportIds ?? []), ...event.reportDelegationIds])]
        : baseReportIds;
      const turnId = event.turnId ?? (sameTurn ? live.turnId : undefined);
      const planId = event.planId ?? (sameTurn ? live.planId : undefined);
      return {
        text: baseText + event.text,
        thinking: baseThinking,
        ...(turnId ? { turnId } : {}),
        ...(planId ? { planId } : {}),
        ...(nextIds && nextIds.length > 0 ? { reportDelegationIds: nextIds } : {}),
        ...(event.answer ?? (sameTurn ? live.answer : undefined) ? { answer: event.answer ?? live.answer! } : {}),
      };
    }
    case "thinking-delta": {
      const sameTurn = !event.turnId || !live.turnId || event.turnId === live.turnId;
      const turnId = event.turnId ?? (sameTurn ? live.turnId : undefined);
      return {
        text: sameTurn ? live.text : "",
        thinking: (sameTurn ? live.thinking : "") + event.text,
        ...(turnId ? { turnId } : {}),
        ...(sameTurn && live.planId ? { planId: live.planId } : {}),
        ...(sameTurn && live.reportDelegationIds?.length ? { reportDelegationIds: live.reportDelegationIds } : {}),
        ...(sameTurn && live.answer ? { answer: live.answer } : {}),
      };
    }
    case "tool-start":
    case "tool-end":
      return live;
  }
}

function shouldResetLiveForTranscript(live: AdmiralLiveStream, entry: AdmiralTranscriptEntry): boolean {
  if (entry.kind === "clear") return true;
  if (entry.kind !== "text" && entry.kind !== "result") return false;
  if (live.turnId && entry.turnId && live.turnId !== entry.turnId) return false;
  // 실패 결과 직후 같은 턴의 대체 보고가 올 수 있다. 본문이 없으면 run 종료가 정리한다.
  if (entry.kind === "result" && live.reportDelegationIds?.length) return false;
  if (entry.kind === "text" && live.text && Boolean(entry.reportDelegationIds?.length) !== Boolean(live.reportDelegationIds?.length)) {
    return false;
  }
  return true;
}

/** 서버가 알린 입안에 맞춘 상태. 들어가 있던 입안이 끝났거나 다른 입안으로 바뀌면 대화로 돌아간다. */
function planChangeFor(nextPlanId: string | null): Partial<AdmiralClientSnapshot> {
  const prevPlanId = snapshot.state?.planning?.id ?? null;
  return {
    ...(nextPlanId === null ? { planError: null, planWaitingSince: null } : {}),
    // 방금 보낸 말로 열리는 입안은 앞 입안이 없으므로 여기서 닫히지 않는다.
    ...(prevPlanId !== null && nextPlanId !== prevPlanId ? { planError: null, composing: "chat" as const } : {}),
  };
}

function handleAdmiralEvent(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const event = raw as AdmiralEvent;
  switch (event.op) {
    case "state": {
      const nextStyle = event.state.style ? sanitizeAdmiralStyle(event.state.style) : snapshot.style;
      const nextStylePersisted = event.state.stylePersisted ?? snapshot.stylePersisted;
      const shouldAdoptStyle = event.state.style !== undefined && (nextStylePersisted || !snapshot.styleLoaded);
      if (shouldAdoptStyle) {
        styleMutationSeq += 1;
        if (nextStylePersisted) {
          clearLegacyAdmiralStyle();
        }
      }
      update({
        state: event.state,
        loaded: true,
        error: null,
        ...planChangeFor(event.state.planning?.id ?? null),
        ...(shouldAdoptStyle ? { style: nextStyle, stylePersisted: nextStylePersisted } : {}),
      });
      scheduleAutoSettleIfComplete(event.state);
      break;
    }
    case "style": {
      styleMutationSeq += 1;
      if (event.persisted) {
        clearLegacyAdmiralStyle();
      }
      const nextStyle = sanitizeAdmiralStyle(event.style);
      applyStyleSnapshot(nextStyle, event.persisted, true);
      break;
    }
    case "transcript": {
      const entry = event.entry;
      const alreadyRecorded = entry.kind !== "clear" && snapshot.transcript.some((existing) => existing.seq === entry.seq);
      if (entry.kind === "clear") {
        transcriptRevision += 1;
        liveEntryReceivedAt.clear();
        liveReportTurnReceivedAt.clear();
      } else if (!alreadyRecorded) {
        const entryId = `a${entry.seq}`;
        if (entry.kind === "delegation") {
          rememberLiveTimestamp(liveEntryReceivedAt, entryId, Date.now());
        } else if (entry.kind === "text" && entry.reportDelegationIds?.length) {
          const fromLive = entry.turnId ? liveReportTurnReceivedAt.get(entry.turnId) : undefined;
          rememberLiveTimestamp(liveEntryReceivedAt, entryId, fromLive ?? Date.now());
        }
      }
      // 서버가 원장을 줄이면 대화와 별도 보고 목록에 같은 경계를 적용한다.
      const first = event.retainedFromSeq;
      if (first !== undefined) transcriptRevision += 1;
      const retained = first === undefined ? snapshot.transcript : snapshot.transcript.filter(item => item.seq >= first);
      const { entries: nextTranscript, truncated } = appendTranscript(retained, entry);
      const resetLive = shouldResetLiveForTranscript(snapshot.live, entry);
      if (resetLive) {
        liveEntryReceivedAt.delete("admiral:live:text");
      }
      update({
        transcript: nextTranscript,
        ...(first !== undefined ? {
          olderReports: snapshot.olderReports?.filter(item => item.seq >= first) ?? null,
          hasMoreTranscript: (nextTranscript[0]?.seq ?? first) > first,
          loadingOlder: false,
        } : {}),
        ...(entry.kind === "clear" ? { hasMoreTranscript: false, olderReports: [] } : truncated ? { hasMoreTranscript: true } : {}),
        ...(snapshot.state && event.lastAcknowledgedAt !== undefined
          ? { state: { ...snapshot.state, lastAcknowledgedAt: event.lastAcknowledgedAt } }
          : {}),
        ...(resetLive ? { live: EMPTY_LIVE } : {}),
      });
      if (truncated || (first !== undefined && snapshot.olderReports === null)) void loadAdmiralTranscript();
      break;
    }
    case "live": {
      const nextLive = applyLiveEvent(snapshot.live, event.event);
      if (nextLive !== snapshot.live) {
        if (nextLive.reportDelegationIds?.length) {
          const now = Date.now();
          if (nextLive.turnId) {
            const firstAt = liveReportTurnReceivedAt.get(nextLive.turnId) ?? now;
            if (!liveReportTurnReceivedAt.has(nextLive.turnId)) {
              rememberLiveTimestamp(liveReportTurnReceivedAt, nextLive.turnId, firstAt);
            }
            rememberLiveTimestamp(liveEntryReceivedAt, "admiral:live:text", firstAt);
          } else if (!liveEntryReceivedAt.has("admiral:live:text")) {
            rememberLiveTimestamp(liveEntryReceivedAt, "admiral:live:text", now);
          }
        } else {
          liveEntryReceivedAt.delete("admiral:live:text");
        }
        update({ live: nextLive });
      }
      break;
    }
    case "run": {
      const current = snapshot.state;
      const nextState: AdmiralStateView = current
        ? { ...current, run: event.run, star: event.star, updatedAt: Date.now() }
        : {
            enabled: true,
            language: "ko",
            reportLevel: ADMIRAL_DEFAULT_REPORT_LEVEL,
            coordinates: null,
            defaults: ADMIRAL_DEFAULT_COORDINATES,
            star: event.star,
            run: event.run,
            routines: [],
            tasks: [],
            historyCount: 0,
            lastAcknowledgedAt: 0,
            delegations: [],
            activity: [],
            commodores: [],
            clearedThrough: 0,
            updatedAt: Date.now(),
          };
      if (event.run.phase !== "turn") {
        liveEntryReceivedAt.delete("admiral:live:text");
      }
      update({
        state: nextState,
        ...(event.run.phase !== "turn" ? { live: EMPTY_LIVE, planWaitingSince: null } : {}),
      });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "tasks": {
      if (!snapshot.state) break;
      const taskIdByDelegationId = new Map<string, string>();
      for (const task of event.tasks) {
        for (const delegationId of task.delegationIds) {
          taskIdByDelegationId.set(delegationId, task.id);
        }
      }
      const syncedDelegations = snapshot.state.delegations
        .filter((delegation) => taskIdByDelegationId.has(delegation.id))
        .map((delegation) => {
          const nextTaskId = taskIdByDelegationId.get(delegation.id)!;
          return delegation.taskId === nextTaskId ? delegation : { ...delegation, taskId: nextTaskId };
        });
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        tasks: event.tasks,
        historyCount: event.historyCount,
        delegations: syncedDelegations,
        star: event.star,
        updatedAt: Date.now(),
      };
      update({
        state: nextState,
      });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "delegation": {
      if (!snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        delegations: upsertDelegation(snapshot.state.delegations, event.delegation),
        star: event.star,
        updatedAt: Date.now(),
      };
      update({ state: nextState });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "activity": {
      if (!snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        activity: prependActivity(snapshot.state.activity, event.item),
        star: event.star,
        updatedAt: Date.now(),
      };
      update({ state: nextState });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "plan": {
      if (!snapshot.state) break;
      const nextPlan = event.plan;
      const { planning: _prevPlanning, ...restState } = snapshot.state;
      const nextState: AdmiralStateView = {
        ...restState,
        ...(nextPlan ? { planning: nextPlan } : {}),
        updatedAt: Date.now(),
      };
      update({ state: nextState, ...planChangeFor(nextPlan?.id ?? null) });
      break;
    }
    case "approvals": {
      if (!snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...snapshot.state,
        approvals: event.approvals,
        star: event.star,
        updatedAt: Date.now(),
      };
      update({ state: nextState });
      scheduleAutoSettleIfComplete(nextState);
      break;
    }
    case "cleared": {
      transcriptRevision += 1;
      liveEntryReceivedAt.clear();
      liveReportTurnReceivedAt.clear();
      const nextState = snapshot.state
        ? { ...snapshot.state, clearedThrough: event.clearedThrough, star: event.star, updatedAt: Date.now() }
        : null;
      update({
        state: nextState,
        transcript: [],
        olderReports: [],
        hasMoreTranscript: false,
        live: EMPTY_LIVE,
      });
      clearAutoSettle();
      break;
    }
  }
}

function refreshAdmiral(): void {
  void loadAdmiralState();
  void loadAdmiralTranscript();
  void loadAdmiralStyle();
}

export function installAdmiralState(nextDeps: AdmiralRuntimeDeps): () => void {
  deps = nextDeps;
  update({ installed: true });
  const offEvents = nextDeps.consoleEvents.subscribe(ADMIRAL_CHANNEL, handleAdmiralEvent);
  // 서버 전환 중에는 이전 연결이 아직 정리 중이다. 새 서버의 설정 응답이 온 뒤에만 읽는다.
  const refreshWhenReady = () => {
    if (getGlobalSettingsStoreState(getFleetLead() ?? undefined).state) refreshAdmiral();
  };
  const loadOnce = () => {
    if (!snapshot.loaded && !snapshot.loading) refreshWhenReady();
  };
  const offActiveSettings = subscribeGlobalSettings(loadOnce);
  // SSH나 WSL 사령관을 보는 동안에는 대표의 설정이 활성 서버의 소식으로 오지 않는다.
  const offLeadSettings = followFleetLead((lead) => subscribeGlobalSettings(loadOnce, lead));
  const offReconnect = nextDeps.consoleEvents.onReconnect?.(refreshWhenReady);
  refreshWhenReady();
  return () => {
    offEvents();
    offReconnect?.();
    offActiveSettings();
    offLeadSettings();
    clearAutoSettle();
    if (deps === nextDeps) {
      deps = null;
      update({ installed: false });
    }
  };
}

export async function loadAdmiralState(language?: "en" | "ko"): Promise<AdmiralStateView | null> {
  if (!deps) return null;
  const seqBefore = styleMutationSeq;
  const epoch = snapshot.connectionEpoch;
  update({ loading: true, error: null });
  try {
    const state = await postAdmiralJson<AdmiralStateView>(
      ADMIRAL_API_PATHS.state,
      language ? { language } : {},
    );
    if (epoch !== snapshot.connectionEpoch) return null;
    if (!state?.star || !state.run || !Array.isArray(state.tasks)) throw new Error("invalid_admiral_state");
    const canAdoptStyle = seqBefore === styleMutationSeq && state.style !== undefined && (state.stylePersisted === true || !snapshot.styleLoaded);
    const nextStyle = canAdoptStyle ? sanitizeAdmiralStyle(state.style) : snapshot.style;
    const nextStylePersisted = canAdoptStyle ? (state.stylePersisted ?? snapshot.stylePersisted) : snapshot.stylePersisted;
    update({
      state,
      loaded: true,
      loading: false,
      error: null,
      ...planChangeFor(state.planning?.id ?? null),
      ...(canAdoptStyle ? { style: nextStyle, stylePersisted: nextStylePersisted } : {}),
    });
    scheduleAutoSettleIfComplete(state);
    return state;
  } catch (err) {
    if (epoch !== snapshot.connectionEpoch) return null;
    const message = err instanceof Error ? err.message : String(err);
    update({ loading: false, error: message === "admiral_disabled" ? null : message });
    return null;
  }
}

export async function loadAdmiralStyle(): Promise<AdmiralStyle | null> {
  if (!deps) return null;
  const epoch = snapshot.connectionEpoch;
  if (inFlightStyleLoad && inFlightStyleLoad.epoch === epoch) {
    return inFlightStyleLoad.promise;
  }
  const seqBefore = styleMutationSeq;
  let promise: Promise<AdmiralStyle | null> | null = null;
  promise = (async (): Promise<AdmiralStyle | null> => {
    try {
      const res = await getAdmiralJson<AdmiralStyleResponse>(ADMIRAL_API_PATHS.style);
      if (epoch !== snapshot.connectionEpoch) return null;
      const serverStyle = sanitizeAdmiralStyle(res.style);
      const legacyRaw = readLegacyAdmiralStyleRaw();

      if (res.persisted) {
        if (legacyRaw !== null) {
          clearLegacyAdmiralStyle();
        }
        if (seqBefore !== styleMutationSeq) return snapshot.style;
        applyStyleSnapshot(serverStyle, true, true);
        return serverStyle;
      }

      if (legacyRaw !== null) {
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(legacyRaw);
        } catch {
          parsed = null;
        }
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const migrated = sanitizeAdmiralStyle(parsed);
          if (seqBefore !== styleMutationSeq) {
            clearLegacyAdmiralStyle();
            return snapshot.style;
          }
          try {
            const saved = await postAdmiralJson<AdmiralStyleResponse>(ADMIRAL_API_PATHS.style, {
              ...migrated,
              ifUnset: true,
            });
            if (epoch !== snapshot.connectionEpoch) return null;
            clearLegacyAdmiralStyle();
            if (seqBefore !== styleMutationSeq) return snapshot.style;
            const finalStyle = sanitizeAdmiralStyle(saved.style);
            applyStyleSnapshot(finalStyle, saved.persisted, true);
            return finalStyle;
          } catch {
            if (epoch !== snapshot.connectionEpoch || seqBefore !== styleMutationSeq) return null;
            applyStyleSnapshot(migrated, false, true);
            return migrated;
          }
        } else {
          clearLegacyAdmiralStyle();
        }
      }

      if (seqBefore !== styleMutationSeq) return snapshot.style;
      applyStyleSnapshot(serverStyle, false, true);
      return serverStyle;
    } catch {
      return null;
    } finally {
      if (inFlightStyleLoad?.promise === promise) {
        inFlightStyleLoad = null;
      }
    }
  })();
  inFlightStyleLoad = { epoch, promise };
  return promise;
}

export async function updateAdmiralStyle(patch: AdmiralStylePatch, options?: { waitForSave: boolean }): Promise<AdmiralStyle> {
  const current = snapshot.style;
  const next = sanitizeAdmiralStyle(
    {
      tone: patch.tone ?? current.tone,
      hat: patch.hat ?? current.hat,
      cape: patch.cape ?? current.cape,
      trail: patch.trail ?? current.trail,
    },
    current,
  );
  if (areAdmiralStylesEqual(current, next)) {
    return current;
  }
  if (!options?.waitForSave) applyStyleSnapshot(next, snapshot.stylePersisted, snapshot.styleLoaded);
  if (!deps) {
    if (options?.waitForSave) throw new Error("admiral_unavailable");
    return next;
  }
  const seq = ++styleMutationSeq;
  const epoch = snapshot.connectionEpoch;
  const wirePatch: Record<string, unknown> = {};
  if (patch.tone !== undefined) wirePatch.tone = next.tone;
  if (patch.hat !== undefined) wirePatch.hat = next.hat;
  if (patch.cape !== undefined) wirePatch.cape = next.cape;
  if (patch.trail !== undefined) wirePatch.trail = next.trail;
  if (Object.keys(wirePatch).length === 0) {
    return next;
  }
  try {
    const saved = await postAdmiralJson<AdmiralStyleResponse>(ADMIRAL_API_PATHS.style, wirePatch);
    if (epoch === snapshot.connectionEpoch && seq === styleMutationSeq) {
      const finalStyle = sanitizeAdmiralStyle(saved.style);
      applyStyleSnapshot(finalStyle, saved.persisted, true);
      return finalStyle;
    }
    return snapshot.style;
  } catch (error) {
    if (options?.waitForSave) throw error;
    return next;
  }
}

export async function loadAdmiralTranscript(limit = 50): Promise<void> {
  if (!deps) return;
  const revision = ++transcriptRevision;
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(ADMIRAL_API_PATHS.transcript, { limit });
    if (revision !== transcriptRevision) return;
    const latestFetchedSeq = page.entries[page.entries.length - 1]?.seq ?? page.clearedThrough;
    const minSeq = Math.max(page.clearedThrough, latestFetchedSeq);
    const seen = new Set(page.entries.map((entry) => entry.seq));
    const newerLive = snapshot.transcript.filter((entry) => entry.kind !== "clear" && entry.seq > minSeq && !seen.has(entry.seq));
    const combined = newerLive.length > 0 ? [...page.entries, ...newerLive] : page.entries;
    const truncated = combined.length > MAX_HELD_ENTRIES;
    update({
      transcript: truncated ? combined.slice(-MAX_HELD_ENTRIES) : combined,
      transcriptLoaded: true,
      hasMoreTranscript: page.hasMore || truncated,
      olderReports: page.hasMore ? null : [],
    });

    // 대화의 페이지 경계는 유지하고, 그 이전의 보고만 끝까지 읽은 뒤 건수를 공개한다.
    const older: AdmiralTranscriptEntry[] = [];
    let before = page.entries[0]?.seq;
    while (page.hasMore && before !== undefined) {
      const reports = await postAdmiralJson<AdmiralTranscriptPage>(ADMIRAL_API_PATHS.transcript, {
        reportsOnly: true, before, limit: MAX_ADMIRAL_TRANSCRIPT_PAGE,
      });
      if (revision !== transcriptRevision || reports.clearedThrough !== page.clearedThrough) return;
      older.unshift(...reports.entries);
      if (!reports.hasMore) {
        update({ olderReports: older });
        break;
      }
      before = reports.entries[0]?.seq;
    }
  } catch (err) {
    if (revision !== transcriptRevision) return;
    const message = err instanceof Error ? err.message : String(err);
    update({ transcriptLoaded: true, error: message === "admiral_disabled" ? null : message });
  }
}

export async function loadOlderAdmiralTranscript(limit = 50): Promise<void> {
  if (!deps || snapshot.loadingOlder || !snapshot.hasMoreTranscript) return;
  const earliest = snapshot.transcript[0]?.seq;
  if (earliest === undefined) return;
  const revision = transcriptRevision;
  update({ loadingOlder: true });
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(ADMIRAL_API_PATHS.transcript, {
      limit,
      before: earliest,
    });
    if (revision !== transcriptRevision) return;
    const existingSeqs = new Set(snapshot.transcript.map((e) => e.seq));
    const merged = [
      ...page.entries.filter((e) => !existingSeqs.has(e.seq)),
      ...snapshot.transcript,
    ];
    const trimmed = merged.length > MAX_HELD_ENTRIES
      ? merged.slice(-MAX_HELD_ENTRIES)
      : merged;
    update({
      transcript: trimmed,
      hasMoreTranscript: page.hasMore,
    });
  } catch {
    // 다음 요청에서 다시 시도한다.
  } finally {
    update({ loadingOlder: false });
  }
}

/** 서버가 말을 받았으면 참이다. 그사이 다른 서버로 바꿨어도 보낸 초안은 비워야 하므로 참을 돌려준다. */
export async function sendAdmiralMessage(
  rawText: string,
  language?: "en" | "ko",
  options?: {
    readonly attachmentIds?: readonly string[];
    readonly references?: readonly CommodoreOutgoingReference[];
    readonly reportRef?: AdmiralReportRef;
    readonly onAccepted?: (seq: number) => void;
    readonly plan?: boolean;
    /** 입안 중에 이 사령관에게 직접 말한다. 첨부와 참조는 제독만 받으므로, 있으면 제독에게 보낸다. */
    readonly planTo?: string;
    readonly delivery?: MessageDelivery | undefined;
  },
): Promise<boolean> {
  const trimmed = rawText.trim();
  const draft = readAdmiralDraft();
  if (!trimmed || snapshot.sending || draft.read().sending || !deps) return false;
  const epoch = snapshot.connectionEpoch;
  const wireReferences = toWireCommodoreReferences(options?.references)
    ?.filter((item): item is Exclude<CommodoreMessageReferenceInput, string> => typeof item !== "string");
  clearAutoSettle();
  const isPlanMessage = options?.plan === true;
  const startingFreshPlan = isPlanMessage && !snapshot.state?.planning;
  const planId = snapshot.state?.planning?.id;
  const planTo = planId && !options?.attachmentIds?.length && !wireReferences?.length ? options?.planTo : undefined;
  draft.setSending(true);
  update({
    sending: true,
    error: null,
    ...(isPlanMessage
      ? {
          planError: null,
          planWaitingSince: Date.now(),
        }
      : {}),
  });
  const deliver = <T>(path: string, body: Record<string, unknown>) => options?.delivery
    ? options.delivery.post<T>(normalizeAdmiralApiPath(path), body)
    : postAdmiralJson<T>(path, body);
  try {
    if (planTo) {
      await deliver(ADMIRAL_API_PATHS.planSay, { planId, commodoreId: planTo, text: trimmed, ...(language ? { language } : {}) });
      // 제독이 아니라 사령관이 답한다.
      if (epoch === snapshot.connectionEpoch) update({ sending: false, planWaitingSince: null });
      return true;
    }
    const result = await deliver<{ entry?: { seq: number }; position?: { seq: number } }>(ADMIRAL_API_PATHS.message, {
      text: trimmed,
      ...(options?.attachmentIds?.length ? { attachmentIds: options.attachmentIds } : {}),
      ...(language ? { language } : {}),
      ...(wireReferences && wireReferences.length > 0 ? { references: wireReferences } : {}),
      ...(options?.reportRef ? { reportRef: options.reportRef } : {}),
      ...(isPlanMessage ? { plan: true } : {}),
    });
    if (epoch === snapshot.connectionEpoch) {
      update({ sending: false });
      const seq = result?.entry?.seq ?? result?.position?.seq;
      if (seq !== undefined) options?.onAccepted?.(seq);
    }
    return true;
  } catch (err) {
    if (err instanceof DeliveryDismissed) {
      if (epoch === snapshot.connectionEpoch) update({ sending: false, planWaitingSince: null });
      throw err;
    }
    const expired = Boolean(options?.attachmentIds?.length) && draft.attachments.noteSendFailure(err, options!.attachmentIds!) === "expired";
    if (epoch !== snapshot.connectionEpoch) return false;
    const planUnopened = startingFreshPlan && !snapshot.state?.planning;
    if (expired) {
      update({ sending: false, ...(isPlanMessage ? { planWaitingSince: null } : {}) });
      return false;
    }
    const message = err instanceof Error ? err.message : String(err);
    update({
      sending: false,
      ...(isPlanMessage ? { planWaitingSince: null } : {}),
      // 입안이 열리지 않았으면 갑판이 서지 않는다. 보통 말의 실패처럼 입력창 위에 보인다.
      ...(isPlanMessage && !planUnopened ? { planError: message } : { error: message }),
    });
    return false;
  } finally {
    draft.setSending(false);
  }
}

/** 요청하는 사이 서버를 바꿨다. 화면은 이 코드를 오류로 보이지 않는다. */
export const ADMIRAL_CONNECTION_CHANGED = "admiral_connection_changed";

/**
 * 제독의 상태를 바꾸는 요청. 서버를 바꾼 뒤 도착한 응답과 오류는 버린다.
 * 그러지 않으면 앞 서버의 작전과 승인이 지금 서버의 것처럼 보인다.
 */
async function mutateAdmiral<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<{ readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string }> {
  if (!deps) return { ok: false, error: "admiral_disabled" };
  const epoch = snapshot.connectionEpoch;
  let result: { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string };
  try { result = { ok: true, data: await postAdmiralJson<T>(path, body) }; }
  catch (err) { result = { ok: false, error: err instanceof Error ? err.message : String(err) }; }
  return epoch === snapshot.connectionEpoch ? result : { ok: false, error: ADMIRAL_CONNECTION_CHANGED };
}

export async function setAdmiralCommandMode(mode: AdmiralCommandMode): Promise<boolean> {
  update({ commandPending: true });
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.command, { mode });
  if (res.ok) update({ state: res.data, error: null, commandPending: false });
  else if (res.error !== ADMIRAL_CONNECTION_CHANGED) {
    update({ commandPending: false, ...(res.error === "admiral_disabled" ? {} : { error: res.error }) });
  }
  return res.ok;
}

type AdmiralMutationOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

export async function decideAdmiralApproval(id: string, approve: boolean): Promise<AdmiralMutationOutcome & { readonly repeated?: boolean }> {
  clearAutoSettle();
  const before = snapshot.state;
  const res = await mutateAdmiral<AdmiralStateView & { readonly repeated?: boolean }>(ADMIRAL_API_PATHS.approval, { id, approve });
  if (!res.ok) {
    if (res.error === "unknown_approval") void loadAdmiralState();
    return res;
  }
  // 중지·실패로 카드가 이미 돌아왔을 수 있다. 늦은 접수 응답으로 새 상태를 덮지 않는다.
  const { repeated, ...state } = res.data;
  const outcome = { ok: true, ...(repeated ? { repeated } : {}) } as const;
  if (snapshot.state !== before) return outcome;
  update({ state, error: null });
  scheduleAutoSettleIfComplete(state);
  return outcome;
}

/** 답을 받지 못한 질문을 다시 묻는다. 새 질문 줄은 대화 기록으로 온다. */
export async function retryAdmiralQuestion(questionId: string): Promise<AdmiralMutationOutcome> {
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.retryQuestion, { questionId });
  if (res.ok) update({ state: res.data, error: null });
  return res;
}

/** 갑판에 보일 오류. 서버를 바꿔 버린 요청은 지금 갑판의 오류가 아니다. */
function failPlan(error: string, reload: readonly string[], patch: Partial<AdmiralClientSnapshot> = {}): AdmiralMutationOutcome {
  if (reload.includes(error)) void loadAdmiralState();
  if (error !== ADMIRAL_CONNECTION_CHANGED && error !== "admiral_disabled") update({ planError: error, ...patch });
  return { ok: false, error };
}

export async function editAdmiralPlan(planId: string, rev: number, edit: AdmiralPlanEdit): Promise<AdmiralMutationOutcome> {
  const isOption = edit.op === "option";
  update({ planError: null, ...(isOption ? { planWaitingSince: Date.now() } : {}) });
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planEdit, { planId, rev, edit });
  if (!res.ok) return failPlan(res.error, ["proposal_expired", "plan_changed", "unknown_plan"], isOption ? { planWaitingSince: null } : {});
  update({ state: res.data, error: null, planError: null });
  return { ok: true };
}

export async function undoAdmiralPlan(planId: string, moveId?: string): Promise<AdmiralMutationOutcome> {
  update({ planError: null });
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planUndo, { planId, ...(moveId ? { moveId } : {}) });
  if (!res.ok) return failPlan(res.error, []);
  update({ state: res.data, error: null, planError: null });
  return { ok: true };
}

/** 입안이 끝났을 때의 상태. */
const PLAN_DONE = { error: null, planError: null, planWaitingSince: null, composing: "chat" } as const;

export async function launchAdmiralPlan(
  planId: string,
  rev: number,
): Promise<{ readonly ok: true; readonly taskId: string } | { readonly ok: false; readonly error: string }> {
  update({ planError: null });
  const res = await mutateAdmiral<{ readonly taskId: string; readonly state?: AdmiralStateView }>(ADMIRAL_API_PATHS.planLaunch, { planId, rev });
  if (!res.ok) {
    failPlan(res.error, ["plan_changed", "plan_empty", "unknown_plan"]);
    return res;
  }
  const { state, taskId } = res.data;
  update({ ...(state ? { state } : {}), ...PLAN_DONE });
  if (state) scheduleAutoSettleIfComplete(state);
  return { ok: true, taskId };
}

export async function closeAdmiralPlan(planId: string): Promise<boolean> {
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planClose, { planId });
  if (res.ok) {
    update({ state: res.data, ...PLAN_DONE });
    return true;
  }
  if (res.error === "unknown_plan") {
    void loadAdmiralState();
    return true;
  }
  return failPlan(res.error, []).ok;
}

export async function advanceAdmiralOperation(taskId: string): Promise<AdmiralMutationOutcome> {
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.advance, { taskId });
  if (!res.ok) {
    if (res.error === "operation_not_held" || res.error === "unknown_task") void loadAdmiralState();
    return res;
  }
  update({ state: res.data, error: null });
  scheduleAutoSettleIfComplete(res.data);
  return { ok: true };
}

export async function recallAdmiralOperation(taskId: string): Promise<AdmiralMutationOutcome> {
  const res = await mutateAdmiral<AdmiralRecallResult>(ADMIRAL_API_PATHS.recall, { taskId });
  if (!res.ok) return res;
  update({ lastRecall: { taskId, at: Date.now(), result: res.data }, error: null });
  void loadAdmiralState();
  return { ok: true };
}

export function clearAdmiralLastRecall(): void {
  if (snapshot.lastRecall !== null) update({ lastRecall: null });
}

export function setAdmiralComposing(composing: "chat" | "plan"): void {
  if (snapshot.composing === composing) return;
  update({ composing });
}

/**
 * 작전 입안을 고른다. 입력창이 첫 줄을 기다리고, 하던 입안이 있으면 부른 쪽이 갑판을 연다.
 * 전권 위임은 여기서 꺼지고, 입안이 끝나도 저절로 다시 켜지지 않는다. 끄지 못하면 전권 위임에 그대로 머문다.
 */
export async function enterAdmiralPlanning(): Promise<boolean> {
  const epoch = snapshot.connectionEpoch;
  const draft = readAdmiralDraft();
  update({ composing: "plan" });
  const state = snapshot.state ?? await loadAdmiralState();
  const allowed = state !== null && (state.command !== "full" || await setAdmiralCommandMode("ask"));
  // 기다리는 사이 서버를 바꿨으면 지금 보는 서버의 선택은 건드리지 않는다.
  if (epoch !== snapshot.connectionEpoch) {
    unsettledPlanning.add(draft);
    // 답이 오기 전에 이미 돌아와 있으면 그때 읽은 상태는 끄기 전 것일 수 있다.
    if (draft === readAdmiralDraft()) void loadAdmiralState();
    return false;
  }
  // 기다리는 사이 다른 모드를 골랐으면 그 선택을 따른다.
  if (snapshot.composing !== "plan") return false;
  if (!allowed) {
    update({ composing: "chat" });
    return false;
  }
  update({ focusComposerNonce: snapshot.focusComposerNonce + 1 });
  return true;
}

export function clearAdmiralPlanError(): void {
  if (snapshot.planError !== null) update({ planError: null });
}

const STALE_ASK_ERRORS: ReadonlySet<string> = new Set([
  "ask_withdrawn",
  "ask_already_answered",
  "unknown_ask",
  "unknown_delegation",
]);

export async function answerAdmiralAsk(payload: AdmiralAskAnswer): Promise<AdmiralStateView> {
  if (!deps) throw new Error("admiral_disabled");
  clearAutoSettle();
  try {
    const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.answerAsk, {
      delegationId: payload.delegationId,
      askId: payload.askId,
      answers: payload.answers,
    });
    update({ state, error: null });
    scheduleAutoSettleIfComplete(state);
    return state;
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    if (STALE_ASK_ERRORS.has(code)) {
      void loadAdmiralState();
    }
    throw err;
  }
}

export async function setAdmiralReportLevel(reportLevel: AdmiralReportLevel): Promise<void> {
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.reportLevel, { reportLevel });
  update({ state, error: null });
}

export async function setAdmiralCoordinates(coordinates: AdmiralCoordinates | null): Promise<boolean> {
  if (!deps) return false;
  try {
    const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.coordinates, {
      model: coordinates ? coordinates.model : null,
      effort: coordinates ? coordinates.effort : null,
      ...(coordinates?.speed ? { speed: coordinates.speed } : {}),
    });
    update({ state, error: null });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
    return false;
  }
}

export async function stopAdmiralTurn(): Promise<void> {
  if (!deps) return;
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.stop, {});
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
  }
}

export async function clearAdmiralTranscript(): Promise<void> {
  if (!deps) return;
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.clear, {});
    transcriptRevision += 1;
    update({
      olderReports: [],
      transcript: [],
      hasMoreTranscript: false,
      live: EMPTY_LIVE,
      error: null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
  }
}

export async function fetchAdmiralTaskHistory(
  params: { readonly query: string; readonly offset?: number },
): Promise<AdmiralTaskHistoryPage | null> {
  if (!deps) return null;
  const body = {
    query: params.query.trim().slice(0, MAX_ADMIRAL_TASK_HISTORY_QUERY),
    ...(params.offset !== undefined && params.offset > 0 ? { offset: params.offset } : {}),
  };
  return await postAdmiralJson<AdmiralTaskHistoryPage>(ADMIRAL_API_PATHS.taskHistory, body);
}

export async function acknowledgeAdmiral(): Promise<void> {
  if (!deps) return;
  clearAutoSettle();
  try {
    const epoch = snapshot.connectionEpoch;
    const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.acknowledge, {});
    if (epoch !== snapshot.connectionEpoch) return;
    update({ state });
  } catch {
    // ignore transient acknowledge error
  }
}

export async function toggleAdmiralRoutine(routineId: string, enabled: boolean): Promise<void> {
  if (!deps) return;
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.routineToggle, {
    routineId,
    enabled,
  });
  update({ state, error: null });
}

export async function removeAdmiralRoutine(routineId: string): Promise<void> {
  if (!deps) return;
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.routineRemove, {
    routineId,
  });
  update({ state, error: null });
}

export function fillAdmiralComposerDraft(text: string): void {
  update({
    pendingDraft: { text, nonce: (snapshot.pendingDraft?.nonce ?? 0) + 1 },
    focusComposerNonce: snapshot.focusComposerNonce + 1,
  });
}

export function clearAdmiralPendingDraft(nonce: number): void {
  if (snapshot.pendingDraft?.nonce === nonce) {
    update({ pendingDraft: null });
  }
}

/** 현재 뷰포트 모드(도킹 vs 드로어)에서 제독 활동 패널이 보여야 하는지 판정한다. */
export function isAdmiralRailVisible(
  snap: Pick<AdmiralClientSnapshot, "railOpen" | "railDrawerOpen">,
  isDrawerViewport: boolean,
): boolean {
  return isDrawerViewport ? snap.railDrawerOpen : snap.railOpen;
}

export function setAdmiralRailOpen(
  open: boolean,
  isDrawerViewport = isAdmiralDrawerLayout(),
): void {
  if (isDrawerViewport) {
    if (snapshot.railDrawerOpen === open) return;
    update({ railDrawerOpen: open });
    return;
  }
  if (snapshot.railOpen === open) return;
  update({ railOpen: open });
}

export function closeAdmiralRailDrawer(): void {
  if (!snapshot.railDrawerOpen) return;
  update({ railDrawerOpen: false });
}

export function toggleAdmiralRail(
  isDrawerViewport = isAdmiralDrawerLayout(),
): void {
  if (canSettleResponse(snapshot.state)) {
    void acknowledgeAdmiral();
  }
  const visible = isAdmiralRailVisible(snapshot, isDrawerViewport);
  update(isDrawerViewport ? { railDrawerOpen: !visible } : { railOpen: !visible });
}

export function openAdmiralRailOverview(
  isDrawerViewport = isAdmiralDrawerLayout(),
  expandTaskId?: string,
): void {
  if (canSettleResponse(snapshot.state)) {
    void acknowledgeAdmiral();
  }
  update({
    ...(isDrawerViewport ? { railDrawerOpen: true } : { railOpen: true }),
    railOpenRequestNonce: snapshot.railOpenRequestNonce + 1,
    revealTaskId: expandTaskId ?? null,
  });
}

export function openAdmiralDelegationInRail(
  delegationId: string,
  isDrawerViewport = isAdmiralDrawerLayout(),
): void {
  const state = snapshot.state;
  const owningTask = state?.tasks.find((task) => task.delegationIds.includes(delegationId))
    ?? (() => {
      const delegation = state?.delegations.find((item) => item.id === delegationId);
      return delegation?.taskId ? state?.tasks.find((task) => task.id === delegation.taskId) : undefined;
    })();
  openAdmiralRailOverview(isDrawerViewport, owningTask?.id);
}

export function focusAdmiralAsk(delegationId: string, askId: string): void {
  update({
    requestedAsk: {
      delegationId,
      askId,
      nonce: (snapshot.requestedAsk?.nonce ?? 0) + 1,
    },
  });
}

export function setAdmiralError(error: string | null): void {
  update({ error });
}

export function focusAdmiralComposer(): void {
  update({ focusComposerNonce: snapshot.focusComposerNonce + 1 });
}

/** 대화를 그 보고 자리로 옮긴다. 입력창의 보고 연결과 초점은 건드리지 않는다. */
export function focusAdmiralReport(seq: number): void {
  update({ requestedReport: { seq, nonce: (snapshot.requestedReport?.nonce ?? 0) + 1, afterFocus: snapshot.focusComposerNonce } });
}

export function clearAdmiralReportFocus(): void {
  if (snapshot.requestedReport) update({ requestedReport: null });
}

/** 제독 대화창에서 바로 보일 것. 비우면 입력창에 바로 말을 걸 수 있게 연다. */
export interface AdmiralChatRequest {
  /** `plan`은 작전 입안을 고른 채 퀵 입력을 연다. `deck`은 하던 입안이나 방금 시작한 입안을 잇는다. */
  readonly openMode?: "chat" | "ask" | "plan" | "deck";
  readonly notice?: { readonly kind: "approval" | "ask" | "review"; readonly id: string };
}

let openChat: ((request: AdmiralChatRequest) => void) | null = null;

/** 공용 대화 화면이 제독에게 돌아가는 길을 맡긴다. */
export function bindAdmiralChat(open: (request: AdmiralChatRequest) => void): () => void {
  openChat = open;
  return () => { if (openChat === open) openChat = null; };
}

/** 제독 대화창을 연다. 이미 열려 있으면 요청한 것만 보인다. */
export function openAdmiralConversation(request: AdmiralChatRequest = {}): boolean {
  if (!openChat) return false;
  openChat(request);
  return true;
}

/** 하던 입안이나 방금 첫 줄을 보낸 입안을 제독이 선 자리에서 잇는다. 콘솔과 더 월드가 함께 쓴다. */
export function openAdmiralPlanning(): boolean {
  return openAdmiralConversation({ openMode: "deck" });
}

/** 함대를 떠날 때의 마지막 모습. 돌아오면 다시 받기 전에 먼저 보인다. */
const lastSeen = new WeakMap<ServerStore, AdmiralClientSnapshot>();
/** 보고 있지 않은 서버의 제독 외형. 함대 이름줄의 얼굴이 쓴다. */
const seenStyles = new WeakMap<ServerStore, AdmiralStyle>();
const styleRequests = new WeakSet<ServerStore>();
let owner: ServerStore | null = null;

export function useServerAdmiralStyle(server: ServerStore): AdmiralStyle {
  const read = () => server === owner ? snapshot.style : seenStyles.get(server) ?? DEFAULT_ADMIRAL_STYLE;
  const style = useSyncExternalStore(subscribeAdmiral, read, read);
  useEffect(() => {
    const load = () => {
      if (server === owner || seenStyles.has(server) || styleRequests.has(server) || server.connection.status.get() !== "open") return;
      styleRequests.add(server);
      void server.request(ADMIRAL_API_PATHS.style, { method: "GET" })
        .then(async (response) => {
          if (!response.ok || seenStyles.has(server)) return;
          seenStyles.set(server, sanitizeAdmiralStyle((await response.json() as AdmiralStyleResponse).style));
          emit();
        })
        .catch(() => undefined)
        .finally(() => { styleRequests.delete(server); });
    };
    load();
    return server.connection.status.subscribe(load);
  }, [server]);
  return style;
}

// 글과 함께 남긴 '작전 입안' 선택을 되살린다. 제독은 함대에 하나라 어느 머신을 보든 대표의 것을 쓴다.
subscribeActiveServer(() => {
  const server = getFleetLead();
  owner = server;
  const kept = server ? lastSeen.get(server) : undefined;
  if (server && kept) {
    lastSeen.delete(server);
    // 권한을 잃은 서버의 대화는 되살리지 않는다.
    if (server.connection.status.get() !== "unauthorized") {
      snapshot = {
        ...kept,
        installed: snapshot.installed,
        connectionEpoch: snapshot.connectionEpoch,
        activitySectionCollapsed: snapshot.activitySectionCollapsed,
      };
      emit();
    }
  } else if (server && !snapshot.styleLoaded && seenStyles.has(server)) {
    // 처음 건너가는 함대도 이름줄에서 이미 본 얼굴로 시작한다.
    snapshot = { ...snapshot, style: seenStyles.get(server)! };
    emit();
  }
  if (server?.isOpen() && snapshot.composing !== readAdmiralDraft().composing) update({ composing: readAdmiralDraft().composing });
});

registerConnectionSwitchReset("admiral:state", () => {
  if (staysInFleet()) return;
  transcriptRevision += 1;
  clearAutoSettle();
  liveEntryReceivedAt.clear();
  liveReportTurnReceivedAt.clear();
  styleMutationSeq += 1;
  inFlightStyleLoad = null;
  hydrateActivitySectionsIfNeeded(false);
  if (owner && snapshot.styleLoaded) seenStyles.set(owner, snapshot.style);
  if (owner && snapshot.loaded) {
    // 흐르던 글과 도는 요청의 표시는 이 화면의 것이라 남기지 않는다.
    lastSeen.set(owner, {
      ...snapshot,
      loading: false, loadingOlder: false, live: EMPTY_LIVE, sending: false, commandPending: false, error: null,
      requestedAsk: null, requestedReport: null, revealTaskId: null, lastRecall: null, pendingDraft: null,
      focusComposerNonce: 0, railOpenRequestNonce: 0,
    });
  }
  owner = null;
  snapshot = {
    ...INITIAL_SNAPSHOT,
    installed: deps !== null,
    connectionEpoch: snapshot.connectionEpoch + 1,
    activitySectionCollapsed: snapshot.activitySectionCollapsed,
  };
  emit();
});
