import { useSyncExternalStore } from "react";
import {
  ADMIRAL_API_PATHS,
  ADMIRAL_CHANNEL,
  ADMIRAL_DEFAULT_COORDINATES,
  ADMIRAL_DEFAULT_REPORT_LEVEL,
  ADMIRAL_STYLE_LEGACY_STORAGE_KEY,
  ADMIRAL_TASK_RECENT_MS,
  DEFAULT_ADMIRAL_STYLE,
  EMPTY_ADMIRAL_RUN_TOTALS,
  MAX_ADMIRAL_TRANSCRIPT_PAGE,
  areAdmiralStylesEqual,
  isTaskVisibleByDefault,
  sanitizeAdmiralStyle,
  type AdmiralActivityItem,
  type AdmiralAskAnswer,
  type AdmiralCommandMode,
  type AdmiralCoordinates,
  type AdmiralDelegation,
  type AdmiralEvent,
  type AdmiralLiveEvent,
  type AdmiralPlanEdit,
  type AdmiralRecallResult,
  type AdmiralReportLevel,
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
import type { ClientConsoleEventsCapability } from "../../workspace/shared/navigation-ports.js";
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import { getGlobalSettingsStoreState, subscribe as subscribeGlobalSettings } from "../../settings/client/global-settings-store.js";
import { openConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { isCurrentObjectivePanelDrawerLayout } from "../../commodore/client/commodore-objective-panel-store.js";
import { toWireCommodoreReferences, type CommodoreOutgoingReference } from "../../commodore/client/commodore-state.js";
import type { CommodoreReferenceInputProps, CommodoreReferenceValue } from "../../commodore/client/commodore-reference-input.js";
import { createComposerAttachments } from "../../execution/client/composer-primitives/attachment-store.js";
import { discardComposerAttachment, uploadComposerAttachment } from "../../execution/client/composer-primitives/attachments.js";
import {
  getOptionalScreenStorage,
  subscribeScreenRuntimeHost,
} from "../../../core/client/src/runtime/screen-runtime.js";
import {
  ADMIRAL_ACTIVITY_SECTIONS_KEY,
  type SubscribableKeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";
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
  /** 태스크별 사용자 접기/펼치기 재정의(`true` 펼침, `false` 접힘). 미등록 태스크는 기본 규칙을 따른다. */
  readonly taskFoldOverrides: ReadonlyMap<string, boolean>;
  readonly requestedAsk: AdmiralAskFocusRequest | null;
  readonly focusComposerNonce: number;
  /** 입력창이 쓰는 자리. `plan`이면 작전 입안을 여는 첫 말이거나 입안 무대의 말이다. */
  readonly composing: "chat" | "plan";
  /** 명령 방식을 바꾸는 요청이 도는 중이다. 뒤에 고른 방식이 앞 요청의 응답에 묻히지 않게 그동안 고르지 못한다. */
  readonly commandPending: boolean;
  /** 입안 중 무대를 잠시 접고 대화로 나갔을 때 그 입안 ID. 서버 입안은 유지된다. */
  readonly planStageDismissedId: string | null;
  /** 무대 입장 연출 방식 — 첫 입안은 밀물·등장 연출(`fresh`), 복귀·새로 고침은 즉시(`resume`). */
  readonly planEntryMode: "fresh" | "resume";
  /** 입안 무대에서 응답을 기다리기 시작한 시각(ms). 1분 초과 시 지연 안내로 전환한다. */
  readonly planWaitingSince: number | null;
  /** 입안 무대 전용 오류·경고 코드(`plan_changed`, `proposal_expired` 등). */
  readonly planStageError: string | null;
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
  taskFoldOverrides: new Map<string, boolean>(),
  requestedAsk: null,
  focusComposerNonce: 0,
  composing: "chat",
  commandPending: false,
  planStageDismissedId: null,
  planEntryMode: "resume",
  planWaitingSince: null,
  planStageError: null,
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
  readonly conversation?: ClientConversationCapability;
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

function update(patch: Partial<AdmiralClientSnapshot>): void {
  const previous = snapshot.state;
  snapshot = { ...snapshot, ...patch };
  // 입안을 고른 사이 다른 기기가 전권 위임을 켜면 나중에 고른 쪽을 따른다.
  if (snapshot.composing === "plan" && previous && previous.command !== "full" && snapshot.state?.command === "full") {
    snapshot = { ...snapshot, composing: "chat" };
  }
  emit();
}

// 화면을 닫아도 초안은 연결에 남는다. 타이핑할 때 대화 전체의 구독자를 깨우지 않는다.
function createAdmiralDraft() {
  let value: CommodoreReferenceValue = { text: "", references: [] };
  const selectionMemory: NonNullable<CommodoreReferenceInputProps["selectionMemory"]> = { current: null };
  const subscribers = new Set<() => void>();
  const request = (path: string, init: RequestInit) => {
    if (!deps) throw new Error("admiral_not_installed");
    return deps.api.fetch(path, init);
  };
  return {
    selectionMemory,
    attachments: createComposerAttachments({
      upload: (file) => uploadComposerAttachment(file, request),
      discard: (id) => discardComposerAttachment(id, request),
    }),
    read: () => value,
    subscribe(listener: () => void) {
      subscribers.add(listener);
      return () => { subscribers.delete(listener); };
    },
    set(next: CommodoreReferenceValue) {
      value = next;
      selectionMemory.current = null;
      for (const listener of subscribers) listener();
    },
  };
}

let draft = createAdmiralDraft();

/** 지금 연결의 초안. 서버를 바꾸면 다른 객체가 된다. 창 사이로 넘길 때만 직접 읽는다. */
export function readAdmiralDraft() {
  return draft;
}

export function useAdmiralDraft() {
  const value = useSyncExternalStore(draft.subscribe, draft.read, draft.read);
  return { draft, value };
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

export function setAdmiralTaskExpanded(taskId: string, expanded: boolean): void {
  const taskFoldOverrides = new Map(snapshot.taskFoldOverrides);
  taskFoldOverrides.set(taskId, expanded);
  update({ taskFoldOverrides });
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

export function isAdmiralExperimentEnabled(): boolean {
  return getGlobalSettingsStoreState().state?.experiments.admiral === true;
}

export function isAdmiralStyleSyncEnabled(): boolean {
  const experiments = getGlobalSettingsStoreState().state?.experiments;
  return experiments?.admiral === true || experiments?.theWorld === true;
}

export function useAdmiralExperimentEnabled(): boolean {
  return useSyncExternalStore(
    subscribeGlobalSettings,
    isAdmiralExperimentEnabled,
    () => false,
  );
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
export function hasVisibleAdmiralTranscript(snap: AdmiralClientSnapshot): boolean {
  if (snap.live.text && !snap.live.reportDelegationIds?.length && !snap.live.planId) return true;
  return snap.transcript.some((entry) => {
    if (entry.kind === "message" || entry.kind === "delegation") return true;
    if (entry.kind === "text") return !entry.reportDelegationIds?.length && entry.text.trim().length > 0;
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

function pruneTaskFoldOverrides(
  overrides: ReadonlyMap<string, boolean>,
  tasks: readonly AdmiralTask[],
): ReadonlyMap<string, boolean> {
  if (overrides.size === 0) return overrides;
  const liveIds = new Set(tasks.map((task) => task.id));
  let hasStale = false;
  for (const taskId of overrides.keys()) {
    if (!liveIds.has(taskId)) {
      hasStale = true;
      break;
    }
  }
  if (!hasStale) return overrides;
  const next = new Map<string, boolean>();
  for (const [taskId, expanded] of overrides) {
    if (liveIds.has(taskId)) next.set(taskId, expanded);
  }
  return next;
}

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
      const nextPlanId = event.state.planning?.id ?? null;
      update({
        state: event.state,
        loaded: true,
        error: null,
        taskFoldOverrides: pruneTaskFoldOverrides(snapshot.taskFoldOverrides, event.state.tasks),
        ...(nextPlanId === null
          ? { planStageDismissedId: null, planStageError: null, planWaitingSince: null }
          : snapshot.planStageDismissedId && snapshot.planStageDismissedId !== nextPlanId
            ? { planStageDismissedId: null, planStageError: null }
            : {}),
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
        taskFoldOverrides: pruneTaskFoldOverrides(snapshot.taskFoldOverrides, event.tasks),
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
      const prevPlanId = snapshot.state.planning?.id ?? null;
      const nextPlan = event.plan;
      const { planning: _prevPlanning, ...restState } = snapshot.state;
      const nextState: AdmiralStateView = {
        ...restState,
        ...(nextPlan ? { planning: nextPlan } : {}),
        updatedAt: Date.now(),
      };
      const samePlan = nextPlan !== null && nextPlan.id === prevPlanId;
      update({
        state: nextState,
        ...(nextPlan
          ? (samePlan ? {} : { planStageDismissedId: null, planStageError: null })
          : {
              planStageDismissedId: null,
              planStageError: null,
              planWaitingSince: null,
              ...(snapshot.composing === "plan" ? { composing: "chat" } : {}),
            }),
      });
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

export function installAdmiralState(nextDeps: AdmiralRuntimeDeps): () => void {
  deps = nextDeps;
  update({ installed: true });
  const offEvents = nextDeps.consoleEvents.subscribe(ADMIRAL_CHANNEL, handleAdmiralEvent);
  const offReconnect = nextDeps.consoleEvents.onReconnect?.(() => {
    if (isAdmiralExperimentEnabled()) {
      void loadAdmiralState();
      void loadAdmiralTranscript();
    }
    if (isAdmiralStyleSyncEnabled()) {
      void loadAdmiralStyle();
    }
  });
  const offSettings = subscribeGlobalSettings(() => {
    if (isAdmiralExperimentEnabled()) {
      if (!snapshot.loaded && !snapshot.loading) {
        void loadAdmiralState();
      }
      if (!snapshot.transcriptLoaded) {
        void loadAdmiralTranscript();
      }
    } else {
      clearAutoSettle();
    }
    if (isAdmiralStyleSyncEnabled()) {
      if (!snapshot.styleLoaded && !inFlightStyleLoad) {
        void loadAdmiralStyle();
      }
    }
  });
  if (isAdmiralExperimentEnabled()) {
    void loadAdmiralState();
    if (!snapshot.transcriptLoaded) {
      void loadAdmiralTranscript();
    }
  }
  if (isAdmiralStyleSyncEnabled()) {
    void loadAdmiralStyle();
  }
  return () => {
    offEvents();
    offReconnect?.();
    offSettings();
    clearAutoSettle();
    if (deps === nextDeps) {
      deps = null;
      update({ installed: false });
    }
  };
}

export async function loadAdmiralState(language?: "en" | "ko"): Promise<AdmiralStateView | null> {
  if (!deps || !isAdmiralExperimentEnabled()) return null;
  const seqBefore = styleMutationSeq;
  const epoch = snapshot.connectionEpoch;
  update({ loading: true, error: null });
  try {
    const state = await postAdmiralJson<AdmiralStateView>(
      ADMIRAL_API_PATHS.state,
      language ? { language } : {},
    );
    if (epoch !== snapshot.connectionEpoch) return null;
    const canAdoptStyle = seqBefore === styleMutationSeq && state.style !== undefined && (state.stylePersisted === true || !snapshot.styleLoaded);
    const nextStyle = canAdoptStyle ? sanitizeAdmiralStyle(state.style) : snapshot.style;
    const nextStylePersisted = canAdoptStyle ? (state.stylePersisted ?? snapshot.stylePersisted) : snapshot.stylePersisted;
    const nextPlanId = state.planning?.id ?? null;
    update({
      state,
      loaded: true,
      loading: false,
      error: null,
      taskFoldOverrides: pruneTaskFoldOverrides(snapshot.taskFoldOverrides, state.tasks),
      ...(nextPlanId === null
        ? { planStageDismissedId: null, planStageError: null, planWaitingSince: null }
        : snapshot.planStageDismissedId && snapshot.planStageDismissedId !== nextPlanId
          ? { planStageDismissedId: null, planStageError: null }
          : {}),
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
  if (!deps || !isAdmiralStyleSyncEnabled()) return null;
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

export async function updateAdmiralStyle(patch: AdmiralStylePatch): Promise<AdmiralStyle> {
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
  applyStyleSnapshot(next, snapshot.stylePersisted, snapshot.styleLoaded);
  if (!deps || !isAdmiralStyleSyncEnabled()) {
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
  } catch {
    return next;
  }
}

export async function loadAdmiralTranscript(limit = 50): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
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

export async function sendAdmiralMessage(
  rawText: string,
  language?: "en" | "ko",
  options?: {
    readonly attachmentIds?: readonly string[];
    readonly references?: readonly CommodoreOutgoingReference[];
    readonly plan?: boolean;
  },
): Promise<boolean> {
  const trimmed = rawText.trim();
  if (!trimmed || snapshot.sending || !deps || !isAdmiralExperimentEnabled()) return false;
  const epoch = snapshot.connectionEpoch;
  const wireReferences = toWireCommodoreReferences(options?.references)
    ?.filter((item): item is Exclude<CommodoreMessageReferenceInput, string> => typeof item !== "string");
  clearAutoSettle();
  const isPlanMessage = options?.plan === true;
  const startingFreshPlan = isPlanMessage && !snapshot.state?.planning;
  update({
    sending: true,
    error: null,
    ...(isPlanMessage
      ? {
          planStageDismissedId: null,
          planStageError: null,
          planWaitingSince: Date.now(),
          ...(startingFreshPlan ? { planEntryMode: "fresh" } : {}),
        }
      : {}),
  });
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.message, {
      text: trimmed,
      ...(options?.attachmentIds?.length ? { attachmentIds: options.attachmentIds } : {}),
      ...(language ? { language } : {}),
      ...(wireReferences && wireReferences.length > 0 ? { references: wireReferences } : {}),
      ...(isPlanMessage ? { plan: true } : {}),
    });
    if (epoch !== snapshot.connectionEpoch) return false;
    update({ sending: false });
    return true;
  } catch (err) {
    if (epoch !== snapshot.connectionEpoch) return false;
    if (options?.attachmentIds?.length && draft.attachments.noteSendFailure(err, options.attachmentIds) === "expired") {
      update({ sending: false, ...(isPlanMessage ? { planWaitingSince: null } : {}) });
      return false;
    }
    const message = err instanceof Error ? err.message : String(err);
    update({
      sending: false,
      ...(isPlanMessage ? { planWaitingSince: null, planStageError: message } : { error: message }),
    });
    return false;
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
  if (!deps || !isAdmiralExperimentEnabled()) return { ok: false, error: "admiral_disabled" };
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

export async function decideAdmiralApproval(id: string, approve: boolean): Promise<AdmiralMutationOutcome> {
  clearAutoSettle();
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.approval, { id, approve });
  if (!res.ok) {
    if (res.error === "unknown_approval") void loadAdmiralState();
    return res;
  }
  update({ state: res.data, error: null });
  scheduleAutoSettleIfComplete(res.data);
  return { ok: true };
}

/** 무대에 보일 오류. 서버를 바꿔 버린 요청은 지금 무대의 오류가 아니다. */
function failPlanStage(error: string, reload: readonly string[], patch: Partial<AdmiralClientSnapshot> = {}): AdmiralMutationOutcome {
  if (reload.includes(error)) void loadAdmiralState();
  if (error !== ADMIRAL_CONNECTION_CHANGED && error !== "admiral_disabled") update({ planStageError: error, ...patch });
  return { ok: false, error };
}

export async function editAdmiralPlan(planId: string, rev: number, edit: AdmiralPlanEdit): Promise<AdmiralMutationOutcome> {
  const isOption = edit.op === "option";
  update({ planStageError: null, ...(isOption ? { planWaitingSince: Date.now() } : {}) });
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planEdit, { planId, rev, edit });
  if (!res.ok) return failPlanStage(res.error, ["proposal_expired", "plan_changed", "unknown_plan"], isOption ? { planWaitingSince: null } : {});
  update({ state: res.data, error: null, planStageError: null });
  return { ok: true };
}

export async function undoAdmiralPlan(planId: string, moveId?: string): Promise<AdmiralMutationOutcome> {
  update({ planStageError: null });
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planUndo, { planId, ...(moveId ? { moveId } : {}) });
  if (!res.ok) return failPlanStage(res.error, []);
  update({ state: res.data, error: null, planStageError: null });
  return { ok: true };
}

/** 입안이 끝나 무대에서 대화로 돌아갈 때의 상태. */
const PLAN_STAGE_DONE = { error: null, planStageError: null, planWaitingSince: null, planStageDismissedId: null, composing: "chat" } as const;

export async function launchAdmiralPlan(
  planId: string,
  rev: number,
): Promise<{ readonly ok: true; readonly taskId: string } | { readonly ok: false; readonly error: string }> {
  update({ planStageError: null });
  const res = await mutateAdmiral<{ readonly taskId: string; readonly state?: AdmiralStateView }>(ADMIRAL_API_PATHS.planLaunch, { planId, rev });
  if (!res.ok) {
    failPlanStage(res.error, ["plan_changed", "plan_empty", "unknown_plan"]);
    return res;
  }
  const { state, taskId } = res.data;
  update({ ...(state ? { state } : {}), ...PLAN_STAGE_DONE });
  if (state) scheduleAutoSettleIfComplete(state);
  return { ok: true, taskId };
}

export async function closeAdmiralPlan(planId: string): Promise<boolean> {
  const res = await mutateAdmiral<AdmiralStateView>(ADMIRAL_API_PATHS.planClose, { planId });
  if (res.ok) {
    update({ state: res.data, ...PLAN_STAGE_DONE });
    return true;
  }
  if (res.error === "unknown_plan") {
    void loadAdmiralState();
    return true;
  }
  return failPlanStage(res.error, []).ok;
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

/** 입안 무대를 잠시 접고 대화 화면으로 돌아간다. 서버의 입안은 닫지 않는다. */
export function dismissAdmiralPlanStage(): void {
  const planId = snapshot.state?.planning?.id ?? null;
  update({
    planStageDismissedId: planId,
    composing: "chat",
  });
}

/**
 * 작전 입안을 고른다. 입안 중이면 그 무대를 다시 연다.
 * 전권 위임은 여기서 꺼지고, 입안이 끝나도 저절로 다시 켜지지 않는다. 끄지 못하면 전권 위임에 그대로 머문다.
 */
export async function enterAdmiralPlanning(): Promise<boolean> {
  update({ composing: "plan" });
  const state = snapshot.state ?? await loadAdmiralState();
  const allowed = state !== null && (state.command !== "full" || await setAdmiralCommandMode("ask"));
  // 기다리는 사이 다른 모드를 골랐으면 그 선택을 따른다.
  if (snapshot.composing !== "plan") return false;
  if (!allowed) {
    update({ composing: "chat" });
    return false;
  }
  update({
    planStageDismissedId: null,
    planEntryMode: "resume",
    focusComposerNonce: snapshot.focusComposerNonce + 1,
  });
  return true;
}

export function clearAdmiralPlanStageError(): void {
  if (snapshot.planStageError !== null) update({ planStageError: null });
}

const STALE_ASK_ERRORS: ReadonlySet<string> = new Set([
  "ask_withdrawn",
  "ask_already_answered",
  "unknown_ask",
  "unknown_delegation",
]);

export async function answerAdmiralAsk(payload: AdmiralAskAnswer): Promise<AdmiralStateView> {
  if (!deps || !isAdmiralExperimentEnabled()) throw new Error("admiral_disabled");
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
  if (!deps || !isAdmiralExperimentEnabled()) return false;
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
  if (!deps || !isAdmiralExperimentEnabled()) return;
  try {
    await postAdmiralJson(ADMIRAL_API_PATHS.stop, {});
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update({ error: message });
  }
}

export async function clearAdmiralTranscript(): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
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
  if (!deps || !isAdmiralExperimentEnabled()) return null;
  const body = {
    query: params.query.trim().slice(0, MAX_ADMIRAL_TASK_HISTORY_QUERY),
    ...(params.offset !== undefined && params.offset > 0 ? { offset: params.offset } : {}),
  };
  return await postAdmiralJson<AdmiralTaskHistoryPage>(ADMIRAL_API_PATHS.taskHistory, body);
}

export async function acknowledgeAdmiral(): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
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
  if (!deps || !isAdmiralExperimentEnabled()) return;
  const state = await postAdmiralJson<AdmiralStateView>(ADMIRAL_API_PATHS.routineToggle, {
    routineId,
    enabled,
  });
  update({ state, error: null });
}

export async function removeAdmiralRoutine(routineId: string): Promise<void> {
  if (!deps || !isAdmiralExperimentEnabled()) return;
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
  isDrawerViewport = isCurrentObjectivePanelDrawerLayout(),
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
  isDrawerViewport = isCurrentObjectivePanelDrawerLayout(),
): void {
  if (canSettleResponse(snapshot.state)) {
    void acknowledgeAdmiral();
  }
  const visible = isAdmiralRailVisible(snapshot, isDrawerViewport);
  update(isDrawerViewport ? { railDrawerOpen: !visible } : { railOpen: !visible });
}

export function openAdmiralRailOverview(
  isDrawerViewport = isCurrentObjectivePanelDrawerLayout(),
  expandTaskId?: string,
): void {
  if (canSettleResponse(snapshot.state)) {
    void acknowledgeAdmiral();
  }
  let taskFoldOverrides = snapshot.taskFoldOverrides;
  if (expandTaskId) {
    const next = new Map(taskFoldOverrides);
    next.set(expandTaskId, true);
    taskFoldOverrides = next;
  }
  update({
    ...(isDrawerViewport ? { railDrawerOpen: true } : { railOpen: true }),
    railOpenRequestNonce: snapshot.railOpenRequestNonce + 1,
    revealTaskId: expandTaskId ?? null,
    taskFoldOverrides,
  });
}

export function openAdmiralDelegationInRail(
  delegationId: string,
  isDrawerViewport = isCurrentObjectivePanelDrawerLayout(),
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

export function openAdmiralConversation(options?: { readonly focusComposer?: boolean }): boolean {
  const opened = deps?.conversation
    ? deps.conversation.open(ADMIRAL_SURFACE_ID, {})
    : openConversationSurface(ADMIRAL_SURFACE_ID, {});
  if (opened && options?.focusComposer) {
    update({ focusComposerNonce: snapshot.focusComposerNonce + 1 });
  }
  return opened;
}

/** 콘솔 본 창에서 작전 입안을 연다. 쓰던 글과 첨부는 그대로 두고 보내지 않는다. 더 월드와 컴패니언도 이 길로 온다. */
export function openAdmiralPlanning(): boolean {
  void enterAdmiralPlanning();
  return openAdmiralConversation({ focusComposer: true });
}

export function getFallbackAdmiralRun() {
  return { phase: "idle" as const, totals: EMPTY_ADMIRAL_RUN_TOTALS };
}

registerConnectionSwitchReset("admiral:state", () => {
  transcriptRevision += 1;
  draft.attachments.dispose({ remoteDiscard: false });
  draft = createAdmiralDraft();
  clearAutoSettle();
  liveEntryReceivedAt.clear();
  liveReportTurnReceivedAt.clear();
  styleMutationSeq += 1;
  inFlightStyleLoad = null;
  hydrateActivitySectionsIfNeeded(false);
  snapshot = {
    ...INITIAL_SNAPSHOT,
    installed: deps !== null,
    connectionEpoch: snapshot.connectionEpoch + 1,
    activitySectionCollapsed: snapshot.activitySectionCollapsed,
  };
  emit();
  if (deps !== null && isAdmiralStyleSyncEnabled()) {
    void loadAdmiralStyle();
  }
});
