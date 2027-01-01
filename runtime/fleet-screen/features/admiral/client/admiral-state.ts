import { useEffect, useSyncExternalStore } from "react";
import { currentActor } from "../../../connection/actor.js";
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
import type { ClientModelsCapability } from "../../models/shared/model-ports.js";
import { getGlobalSettingsStoreState, subscribe as subscribeGlobalSettings } from "../../settings/client/global-settings-store.js";
import { isAdmiralDrawerLayout } from "./admiral-panel-layout.js";
import { toWireCommodoreReferences, type CommodoreOutgoingReference } from "../../commodore/client/commodore-state.js";
import { DeliveryDismissed, type MessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { admiralDraftOf } from "./admiral-draft.js";
import {
  getOptionalScreenStorage,
  subscribeScreenRuntimeHost,
} from "../../../core/client/src/runtime/screen-runtime.js";
import {
  ADMIRAL_ACTIVITY_PANEL_OPEN_KEY,
  ADMIRAL_ACTIVITY_SECTIONS_KEY,
  type SubscribableKeyValueStore,
} from "../../../core/client/src/runtime/screen-storage.js";
import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import { subscribeServerConsoleChannel, subscribeServerConsoleReconnect } from "../../../core/client/src/integration/objective-records-sse.js";
import { followFleetLead, getFleetLead, subscribeFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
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

/** 제독은 함대에 하나라 대표마다 하나씩 둔다. 답은 요청을 시작한 대표의 것에 적는다. */
interface AdmiralBucket {
  readonly server: ServerStore | null;
  snapshot: AdmiralClientSnapshot;
  settled: { readonly source: AdmiralClientSnapshot; readonly at: number; readonly value: AdmiralSettledSnapshot } | null;
  transcriptRevision: number;
  styleMutationSeq: number;
  styleLoad: Promise<AdmiralStyle | null> | null;
  /** 다른 함대의 외형만 읽는 중이거나 읽었다. */
  stylePeek: "loading" | "done" | null;
  autoSettleTimer: ReturnType<typeof setTimeout> | null;
  readonly entryReceivedAt: Map<string, number>;
  readonly reportTurnReceivedAt: Map<string, number>;
}

let models: ClientModelsCapability | null = null;
const listeners = new Set<() => void>();
let boundDevice: SubscribableKeyValueStore | null = null;
let devicePrefUnsubscribes: (() => void)[] = [];
/** 접은 섹션과 도킹 패널 열림 여부는 이 기기의 것이라 어느 함대에서나 같다. */
let collapsedSections = DEFAULT_ACTIVITY_SECTION_COLLAPSED;
let dockedRailOpen = true;

const admirals = createServerBucket<AdmiralBucket>({
  key: "admiral:state",
  create: (server) => ({
    server,
    snapshot: {
      ...INITIAL_SNAPSHOT,
      railOpen: boundDevice ? dockedRailOpen : INITIAL_SNAPSHOT.railOpen,
      activitySectionCollapsed: boundDevice ? collapsedSections : DEFAULT_ACTIVITY_SECTION_COLLAPSED,
    },
    settled: null,
    transcriptRevision: 0,
    styleMutationSeq: 0,
    styleLoad: null,
    stylePeek: null,
    autoSettleTimer: null,
    entryReceivedAt: new Map(),
    reportTurnReceivedAt: new Map(),
  }),
  dispose: (admiral) => {
    clearAutoSettle(admiral);
    admiral.transcriptRevision += 1;
    admiral.snapshot = {
      ...INITIAL_SNAPSHOT,
      railOpen: boundDevice ? dockedRailOpen : INITIAL_SNAPSHOT.railOpen,
      activitySectionCollapsed: boundDevice ? collapsedSections : DEFAULT_ACTIVITY_SECTION_COLLAPSED,
    };
  },
});
/** 지금 보는 함대의 제독. */
const leadAdmiral = (): AdmiralBucket => admirals.of(getFleetLead());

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

function parseDockedRailOpen(raw: string | null): boolean {
  return raw === "0" ? false : true;
}

function syncDevicePrefsFromDevice(device: SubscribableKeyValueStore | null, notify: boolean): void {
  const nextSections = device
    ? parseActivitySectionCollapsed(device.get(ADMIRAL_ACTIVITY_SECTIONS_KEY))
    : DEFAULT_ACTIVITY_SECTION_COLLAPSED;
  const nextRailOpen = device
    ? parseDockedRailOpen(device.get(ADMIRAL_ACTIVITY_PANEL_OPEN_KEY))
    : INITIAL_SNAPSHOT.railOpen;
  collapsedSections = nextSections;
  dockedRailOpen = nextRailOpen;
  const admiral = leadAdmiral();
  const current = admiral.snapshot.activitySectionCollapsed;
  const sectionsSame = current.attention === nextSections.attention
    && current.active === nextSections.active
    && current.recent === nextSections.recent;
  const railSame = admiral.snapshot.railOpen === nextRailOpen;
  if (sectionsSame && railSame) return;
  admiral.snapshot = {
    ...admiral.snapshot,
    activitySectionCollapsed: nextSections,
    railOpen: nextRailOpen,
  };
  if (notify) emit();
}

function hydrateDevicePrefsIfNeeded(notify = false): void {
  const device = readDeviceStorage();
  if (device === boundDevice) return;
  while (devicePrefUnsubscribes.length > 0) devicePrefUnsubscribes.pop()?.();
  boundDevice = device;
  syncDevicePrefsFromDevice(device, notify);
  if (device) {
    const onDeviceChange = () => {
      if (boundDevice !== device) return;
      syncDevicePrefsFromDevice(device, true);
    };
    devicePrefUnsubscribes = [
      device.subscribe(ADMIRAL_ACTIVITY_SECTIONS_KEY, onDeviceChange),
      device.subscribe(ADMIRAL_ACTIVITY_PANEL_OPEN_KEY, onDeviceChange),
    ];
  }
}

function writeDockedRailOpen(open: boolean): void {
  const device = readDeviceStorage();
  if (!device) return;
  dockedRailOpen = open;
  device.set(ADMIRAL_ACTIVITY_PANEL_OPEN_KEY, open ? "1" : "0");
}

const MAX_LIVE_RECEIVED_AT_ENTRIES = 500;

function rememberLiveTimestamp(map: Map<string, number>, key: string, at: number): void {
  if (!map.has(key) && map.size >= MAX_LIVE_RECEIVED_AT_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, at);
}

/** 실시간 SSE로 도착한 위임·자동 보고 항목의 수신 시각 — 과거 기록에는 undefined를 돌려 등장 애니메이션이 재실행되지 않게 한다. */
export function getAdmiralEntryReceivedAt(entryId: string): number | undefined {
  return leadAdmiral().entryReceivedAt.get(entryId);
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

/** 흘러나오는 글을 뺀 제독의 상태. 글이 보이기 시작했는지만 남긴다. */
export type AdmiralSettledSnapshot = Omit<AdmiralClientSnapshot, "live"> & { readonly speaking: boolean };

const speaks = ({ live }: AdmiralClientSnapshot): boolean => Boolean(live.text && !live.planId);
/** 이 시간이 지나면 글만 흐르는 동안에도 한 번 새로 준다. 활동 패널의 「N분 전」이 답이 끝날 때까지 멈추지 않게 한다. */
const SETTLED_REFRESH_MS = 10_000;

export function readAdmiralSettled(): AdmiralSettledSnapshot {
  const admiral = leadAdmiral();
  const { snapshot, settled: previous } = admiral;
  if (previous?.source === snapshot) return previous.value;
  const speaking = speaks(snapshot);
  const now = Date.now();
  const same = previous !== null && previous.value.speaking === speaking && now - previous.at < SETTLED_REFRESH_MS
    && (Object.keys(snapshot) as (keyof AdmiralClientSnapshot)[]).every((key) => key === "live" || snapshot[key] === previous.source[key]);
  if (same) {
    admiral.settled = { ...previous, source: snapshot };
    return previous.value;
  }
  const { live: _live, ...rest } = snapshot;
  const value = { ...rest, speaking };
  admiral.settled = { source: snapshot, at: now, value };
  return value;
}

/** 흘러나오는 글을 읽지 않는 화면이 쓴다. 글자마다 다시 그리지 않는다. */
export function useAdmiralSettled(): AdmiralSettledSnapshot {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralSettled, readAdmiralSettled);
}

function update(admiral: AdmiralBucket, patch: Partial<AdmiralClientSnapshot>): void {
  const { state: previous, composing } = admiral.snapshot;
  admiral.snapshot = { ...admiral.snapshot, ...patch };
  // 입안을 고른 사이 다른 기기가 전권 위임을 켜면 나중에 고른 쪽을 따른다.
  if (admiral.snapshot.composing === "plan" && previous && previous.command !== "full" && admiral.snapshot.state?.command === "full") {
    admiral.snapshot = { ...admiral.snapshot, composing: "chat" };
  }
  // 입력 모드를 정한 경우에만 글과 함께 남겨 둔 선택을 바꾼다.
  if (patch.composing !== undefined || admiral.snapshot.composing !== composing) admiralDraftOf(admiral.server).composing = admiral.snapshot.composing;
  emit();
}

function clearAutoSettle(admiral: AdmiralBucket): void {
  if (admiral.autoSettleTimer !== null) {
    clearTimeout(admiral.autoSettleTimer);
    admiral.autoSettleTimer = null;
  }
}

export function setAdmiralActivitySectionCollapsed(
  section: AdmiralActivitySectionKey,
  collapsed: boolean,
): void {
  const admiral = leadAdmiral();
  hydrateDevicePrefsIfNeeded(false);
  if (admiral.snapshot.activitySectionCollapsed[section] === collapsed) return;
  const nextSections: AdmiralActivitySectionCollapsed = {
    ...admiral.snapshot.activitySectionCollapsed,
    [section]: collapsed,
  };
  collapsedSections = nextSections;
  update(admiral, { activitySectionCollapsed: nextSections });
  readDeviceStorage()?.set(ADMIRAL_ACTIVITY_SECTIONS_KEY, JSON.stringify(nextSections));
}

export function toggleAdmiralActivitySectionCollapsed(section: AdmiralActivitySectionKey): void {
  const admiral = leadAdmiral();
  hydrateDevicePrefsIfNeeded(false);
  setAdmiralActivitySectionCollapsed(section, !admiral.snapshot.activitySectionCollapsed[section]);
}

export function hasUnacknowledgedTasks(state: AdmiralStateView): boolean {
  return state.tasks.some((task) => task.status === "completed"
    && (task.completedAt ?? task.updatedAt) > (state.lastAcknowledgedAt ?? 0));
}

// 단순 응답의 별 표시는 기존대로 정리하되, 새 완료는 사람이 확인할 때까지 남긴다.
function canSettleResponse(state: AdmiralStateView | null): boolean {
  return state?.star.state === "complete" && !hasUnacknowledgedTasks(state);
}

function scheduleAutoSettleIfComplete(admiral: AdmiralBucket, state: AdmiralStateView | null): void {
  clearAutoSettle(admiral);
  if (!canSettleResponse(state)) return;
  admiral.autoSettleTimer = setTimeout(() => {
    admiral.autoSettleTimer = null;
    if (canSettleResponse(admiral.snapshot.state)) {
      // 에이전트가 연 화면은 사람이 본 것이 아니다.
      if (currentActor() === "person") void acknowledge(admiral);
    }
  }, 6500);
}

export function readAdmiralStyle(): AdmiralStyle {
  const admiral = leadAdmiral();
  return admiral.snapshot.style;
}

export function useAdmiralStyle(): AdmiralStyle {
  return useSyncExternalStore(subscribeAdmiral, readAdmiralStyle, () => DEFAULT_ADMIRAL_STYLE);
}

export function getAdmiralModelsCapability(): ClientModelsCapability | null {
  return models;
}

export function readAdmiralSnapshot(): AdmiralClientSnapshot {
  const admiral = leadAdmiral();
  return admiral.snapshot;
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

function applyStyleSnapshot(admiral: AdmiralBucket, style: AdmiralStyle, persisted: boolean, loaded = true): void {
  const sameStyle = areAdmiralStylesEqual(admiral.snapshot.style, style);
  const nextStyle = sameStyle ? admiral.snapshot.style : style;
  const nextState = admiral.snapshot.state
    ? (admiral.snapshot.state.style && areAdmiralStylesEqual(admiral.snapshot.state.style, nextStyle) && admiral.snapshot.state.stylePersisted === persisted
      ? admiral.snapshot.state
      : { ...admiral.snapshot.state, style: nextStyle, stylePersisted: persisted })
    : null;
  if (
    nextStyle === admiral.snapshot.style
    && admiral.snapshot.stylePersisted === persisted
    && admiral.snapshot.styleLoaded === loaded
    && nextState === admiral.snapshot.state
  ) {
    return;
  }
  update(admiral, {
    style: nextStyle,
    stylePersisted: persisted,
    styleLoaded: loaded,
    ...(nextState !== admiral.snapshot.state ? { state: nextState } : {}),
  });
}

async function getAdmiralJson<T>(admiral: AdmiralBucket, path: string): Promise<T> {
  if (!admiral.server) throw new Error("admiral_not_installed");
  let res: Response;
  try {
    res = await apiOfServer(admiral.server).fetch(normalizeAdmiralApiPath(path), {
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

async function postAdmiralJson<T>(admiral: AdmiralBucket, path: string, body: Record<string, unknown> = {}): Promise<T> {
  if (!admiral.server) throw new Error("admiral_not_installed");
  let res: Response;
  try {
    res = await apiOfServer(admiral.server).fetch(normalizeAdmiralApiPath(path), {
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
function planChangeFor(admiral: AdmiralBucket, nextPlanId: string | null): Partial<AdmiralClientSnapshot> {
  const prevPlanId = admiral.snapshot.state?.planning?.id ?? null;
  return {
    ...(nextPlanId === null ? { planError: null, planWaitingSince: null } : {}),
    // 방금 보낸 말로 열리는 입안은 앞 입안이 없으므로 여기서 닫히지 않는다.
    ...(prevPlanId !== null && nextPlanId !== prevPlanId ? { planError: null, composing: "chat" as const } : {}),
  };
}

function handleAdmiralEvent(admiral: AdmiralBucket, raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  const event = raw as AdmiralEvent;
  switch (event.op) {
    case "state": {
      const nextStyle = event.state.style ? sanitizeAdmiralStyle(event.state.style) : admiral.snapshot.style;
      const nextStylePersisted = event.state.stylePersisted ?? admiral.snapshot.stylePersisted;
      const shouldAdoptStyle = event.state.style !== undefined && (nextStylePersisted || !admiral.snapshot.styleLoaded);
      if (shouldAdoptStyle) {
        admiral.styleMutationSeq += 1;
        if (nextStylePersisted) {
          clearLegacyAdmiralStyle();
        }
      }
      update(admiral, {
        state: event.state,
        loaded: true,
        error: null,
        ...planChangeFor(admiral, event.state.planning?.id ?? null),
        ...(shouldAdoptStyle ? { style: nextStyle, stylePersisted: nextStylePersisted } : {}),
      });
      scheduleAutoSettleIfComplete(admiral, event.state);
      break;
    }
    case "style": {
      admiral.styleMutationSeq += 1;
      if (event.persisted) {
        clearLegacyAdmiralStyle();
      }
      const nextStyle = sanitizeAdmiralStyle(event.style);
      applyStyleSnapshot(admiral, nextStyle, event.persisted, true);
      break;
    }
    case "transcript": {
      const entry = event.entry;
      const alreadyRecorded = entry.kind !== "clear" && admiral.snapshot.transcript.some((existing) => existing.seq === entry.seq);
      if (entry.kind === "clear") {
        admiral.transcriptRevision += 1;
        admiral.entryReceivedAt.clear();
        admiral.reportTurnReceivedAt.clear();
      } else if (!alreadyRecorded) {
        const entryId = `a${entry.seq}`;
        if (entry.kind === "delegation") {
          rememberLiveTimestamp(admiral.entryReceivedAt, entryId, Date.now());
        } else if (entry.kind === "text" && entry.reportDelegationIds?.length) {
          const fromLive = entry.turnId ? admiral.reportTurnReceivedAt.get(entry.turnId) : undefined;
          rememberLiveTimestamp(admiral.entryReceivedAt, entryId, fromLive ?? Date.now());
        }
      }
      // 서버가 원장을 줄이면 대화와 별도 보고 목록에 같은 경계를 적용한다.
      const first = event.retainedFromSeq;
      if (first !== undefined) admiral.transcriptRevision += 1;
      const retained = first === undefined ? admiral.snapshot.transcript : admiral.snapshot.transcript.filter(item => item.seq >= first);
      const { entries: nextTranscript, truncated } = appendTranscript(retained, entry);
      const resetLive = shouldResetLiveForTranscript(admiral.snapshot.live, entry);
      if (resetLive) {
        admiral.entryReceivedAt.delete("admiral:live:text");
      }
      update(admiral, {
        transcript: nextTranscript,
        ...(first !== undefined ? {
          olderReports: admiral.snapshot.olderReports?.filter(item => item.seq >= first) ?? null,
          hasMoreTranscript: (nextTranscript[0]?.seq ?? first) > first,
          loadingOlder: false,
        } : {}),
        ...(entry.kind === "clear" ? { hasMoreTranscript: false, olderReports: [] } : truncated ? { hasMoreTranscript: true } : {}),
        ...(admiral.snapshot.state && event.lastAcknowledgedAt !== undefined
          ? { state: { ...admiral.snapshot.state, lastAcknowledgedAt: event.lastAcknowledgedAt } }
          : {}),
        ...(resetLive ? { live: EMPTY_LIVE } : {}),
      });
      if (truncated || (first !== undefined && admiral.snapshot.olderReports === null)) void loadTranscript(admiral);
      break;
    }
    case "live": {
      const nextLive = applyLiveEvent(admiral.snapshot.live, event.event);
      if (nextLive !== admiral.snapshot.live) {
        if (nextLive.reportDelegationIds?.length) {
          const now = Date.now();
          if (nextLive.turnId) {
            const firstAt = admiral.reportTurnReceivedAt.get(nextLive.turnId) ?? now;
            if (!admiral.reportTurnReceivedAt.has(nextLive.turnId)) {
              rememberLiveTimestamp(admiral.reportTurnReceivedAt, nextLive.turnId, firstAt);
            }
            rememberLiveTimestamp(admiral.entryReceivedAt, "admiral:live:text", firstAt);
          } else if (!admiral.entryReceivedAt.has("admiral:live:text")) {
            rememberLiveTimestamp(admiral.entryReceivedAt, "admiral:live:text", now);
          }
        } else {
          admiral.entryReceivedAt.delete("admiral:live:text");
        }
        update(admiral, { live: nextLive });
      }
      break;
    }
    case "run": {
      const current = admiral.snapshot.state;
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
        admiral.entryReceivedAt.delete("admiral:live:text");
      }
      update(admiral, {
        state: nextState,
        ...(event.run.phase !== "turn" ? { live: EMPTY_LIVE, planWaitingSince: null } : {}),
      });
      scheduleAutoSettleIfComplete(admiral, nextState);
      break;
    }
    case "tasks": {
      if (!admiral.snapshot.state) break;
      const taskIdByDelegationId = new Map<string, string>();
      for (const task of event.tasks) {
        for (const delegationId of task.delegationIds) {
          taskIdByDelegationId.set(delegationId, task.id);
        }
      }
      const syncedDelegations = admiral.snapshot.state.delegations
        .filter((delegation) => taskIdByDelegationId.has(delegation.id))
        .map((delegation) => {
          const nextTaskId = taskIdByDelegationId.get(delegation.id)!;
          return delegation.taskId === nextTaskId ? delegation : { ...delegation, taskId: nextTaskId };
        });
      const nextState: AdmiralStateView = {
        ...admiral.snapshot.state,
        tasks: event.tasks,
        historyCount: event.historyCount,
        delegations: syncedDelegations,
        star: event.star,
        updatedAt: Date.now(),
      };
      update(admiral, {
        state: nextState,
      });
      scheduleAutoSettleIfComplete(admiral, nextState);
      break;
    }
    case "delegation": {
      if (!admiral.snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...admiral.snapshot.state,
        delegations: upsertDelegation(admiral.snapshot.state.delegations, event.delegation),
        star: event.star,
        updatedAt: Date.now(),
      };
      update(admiral, { state: nextState });
      scheduleAutoSettleIfComplete(admiral, nextState);
      break;
    }
    case "activity": {
      if (!admiral.snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...admiral.snapshot.state,
        activity: prependActivity(admiral.snapshot.state.activity, event.item),
        star: event.star,
        updatedAt: Date.now(),
      };
      update(admiral, { state: nextState });
      scheduleAutoSettleIfComplete(admiral, nextState);
      break;
    }
    case "plan": {
      if (!admiral.snapshot.state) break;
      const nextPlan = event.plan;
      const { planning: _prevPlanning, ...restState } = admiral.snapshot.state;
      const nextState: AdmiralStateView = {
        ...restState,
        ...(nextPlan ? { planning: nextPlan } : {}),
        updatedAt: Date.now(),
      };
      update(admiral, { state: nextState, ...planChangeFor(admiral, nextPlan?.id ?? null) });
      break;
    }
    case "approvals": {
      if (!admiral.snapshot.state) break;
      const nextState: AdmiralStateView = {
        ...admiral.snapshot.state,
        approvals: event.approvals,
        star: event.star,
        updatedAt: Date.now(),
      };
      update(admiral, { state: nextState });
      scheduleAutoSettleIfComplete(admiral, nextState);
      break;
    }
    case "cleared": {
      admiral.transcriptRevision += 1;
      admiral.entryReceivedAt.clear();
      admiral.reportTurnReceivedAt.clear();
      const nextState = admiral.snapshot.state
        ? { ...admiral.snapshot.state, clearedThrough: event.clearedThrough, star: event.star, updatedAt: Date.now() }
        : null;
      update(admiral, {
        state: nextState,
        transcript: [],
        olderReports: [],
        hasMoreTranscript: false,
        live: EMPTY_LIVE,
      });
      clearAutoSettle(admiral);
      break;
    }
  }
}

function refreshAdmiral(admiral: AdmiralBucket): void {
  void loadState(admiral);
  void loadTranscript(admiral);
  void loadStyle(admiral);
}

/** 지금 보는 함대의 대표에게서 제독의 소식을 받는다. */
export function installAdmiralState(deps: { readonly models: ClientModelsCapability }): () => void {
  models = deps.models;
  const stop = followFleetLead(followAdmiral);
  return () => {
    if (models === deps.models) models = null;
    stop();
  };
}

function followAdmiral(server: ServerStore): () => void {
  const admiral = admirals.of(server);
  // 권한을 잃은 서버의 대화는 되살리지 않는다.
  if (server.connection.status.get() === "unauthorized") admiral.snapshot = { ...INITIAL_SNAPSHOT, style: admiral.snapshot.style };
  update(admiral, { installed: true, activitySectionCollapsed: collapsedSections });
  // 글과 함께 남긴 '작전 입안' 선택을 되살린다.
  const adoptComposing = (): void => {
    const { composing } = admiralDraftOf(server);
    if (server.isOpen() && admiral.snapshot.composing !== composing) update(admiral, { composing });
  };
  adoptComposing();
  // 설정을 읽은 뒤에만 부른다. 그 전에는 제독을 쓰는 서버인지 모른다.
  const refreshWhenReady = (): void => {
    if (getGlobalSettingsStoreState(server).state) refreshAdmiral(admiral);
  };
  const offs = [
    subscribeServerConsoleChannel(server, ADMIRAL_CHANNEL, (event) => handleAdmiralEvent(admiral, event)),
    subscribeServerConsoleReconnect(server, refreshWhenReady),
    subscribeGlobalSettings(() => { if (!admiral.snapshot.loaded && !admiral.snapshot.loading) refreshWhenReady(); }, server),
    server.subscribeStatus(adoptComposing),
  ];
  refreshWhenReady();
  return () => {
    for (const off of offs) off();
    clearAutoSettle(admiral);
    update(admiral, { installed: false });
  };
}

export const loadAdmiralState = (language?: "en" | "ko"): Promise<AdmiralStateView | null> => loadState(leadAdmiral(), language);

async function loadState(admiral: AdmiralBucket, language?: "en" | "ko"): Promise<AdmiralStateView | null> {
  if (!admiral.snapshot.installed) return null;
  const seqBefore = admiral.styleMutationSeq;
  update(admiral, { loading: true, error: null });
  try {
    const state = await postAdmiralJson<AdmiralStateView>(admiral,
      ADMIRAL_API_PATHS.state,
      language ? { language } : {},
    );
    if (!state?.star || !state.run || !Array.isArray(state.tasks)) throw new Error("invalid_admiral_state");
    const canAdoptStyle = seqBefore === admiral.styleMutationSeq && state.style !== undefined && (state.stylePersisted === true || !admiral.snapshot.styleLoaded);
    const nextStyle = canAdoptStyle ? sanitizeAdmiralStyle(state.style) : admiral.snapshot.style;
    const nextStylePersisted = canAdoptStyle ? (state.stylePersisted ?? admiral.snapshot.stylePersisted) : admiral.snapshot.stylePersisted;
    update(admiral, {
      state,
      loaded: true,
      loading: false,
      error: null,
      ...planChangeFor(admiral, state.planning?.id ?? null),
      ...(canAdoptStyle ? { style: nextStyle, stylePersisted: nextStylePersisted } : {}),
    });
    scheduleAutoSettleIfComplete(admiral, state);
    return state;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, { loading: false, error: message === "admiral_disabled" ? null : message });
    return null;
  }
}

export const loadAdmiralStyle = (): Promise<AdmiralStyle | null> => loadStyle(leadAdmiral());

async function loadStyle(admiral: AdmiralBucket): Promise<AdmiralStyle | null> {
  if (!admiral.snapshot.installed) return null;
  if (admiral.styleLoad) return admiral.styleLoad;
  const seqBefore = admiral.styleMutationSeq;
  admiral.styleLoad = (async (): Promise<AdmiralStyle | null> => {
    try {
      const res = await getAdmiralJson<AdmiralStyleResponse>(admiral, ADMIRAL_API_PATHS.style);
      const serverStyle = sanitizeAdmiralStyle(res.style);
      const legacyRaw = readLegacyAdmiralStyleRaw();

      if (res.persisted) {
        if (legacyRaw !== null) {
          clearLegacyAdmiralStyle();
        }
        if (seqBefore !== admiral.styleMutationSeq) return admiral.snapshot.style;
        applyStyleSnapshot(admiral, serverStyle, true, true);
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
          if (seqBefore !== admiral.styleMutationSeq) {
            clearLegacyAdmiralStyle();
            return admiral.snapshot.style;
          }
          try {
            const saved = await postAdmiralJson<AdmiralStyleResponse>(admiral, ADMIRAL_API_PATHS.style, {
              ...migrated,
              ifUnset: true,
            });
            clearLegacyAdmiralStyle();
            if (seqBefore !== admiral.styleMutationSeq) return admiral.snapshot.style;
            const finalStyle = sanitizeAdmiralStyle(saved.style);
            applyStyleSnapshot(admiral, finalStyle, saved.persisted, true);
            return finalStyle;
          } catch {
            if (seqBefore !== admiral.styleMutationSeq) return null;
            applyStyleSnapshot(admiral, migrated, false, true);
            return migrated;
          }
        } else {
          clearLegacyAdmiralStyle();
        }
      }

      if (seqBefore !== admiral.styleMutationSeq) return admiral.snapshot.style;
      applyStyleSnapshot(admiral, serverStyle, false, true);
      return serverStyle;
    } catch {
      return null;
    } finally {
      admiral.styleLoad = null;
    }
  })();
  return admiral.styleLoad;
}

export async function updateAdmiralStyle(patch: AdmiralStylePatch, options?: { waitForSave: boolean }): Promise<AdmiralStyle> {
  const admiral = leadAdmiral();
  const current = admiral.snapshot.style;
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
  if (!options?.waitForSave) applyStyleSnapshot(admiral, next, admiral.snapshot.stylePersisted, admiral.snapshot.styleLoaded);
  if (!admiral.snapshot.installed) {
    if (options?.waitForSave) throw new Error("admiral_unavailable");
    return next;
  }
  const seq = ++admiral.styleMutationSeq;
  const wirePatch: Record<string, unknown> = {};
  if (patch.tone !== undefined) wirePatch.tone = next.tone;
  if (patch.hat !== undefined) wirePatch.hat = next.hat;
  if (patch.cape !== undefined) wirePatch.cape = next.cape;
  if (patch.trail !== undefined) wirePatch.trail = next.trail;
  if (Object.keys(wirePatch).length === 0) {
    return next;
  }
  try {
    const saved = await postAdmiralJson<AdmiralStyleResponse>(admiral, ADMIRAL_API_PATHS.style, wirePatch);
    if (seq === admiral.styleMutationSeq) {
      const finalStyle = sanitizeAdmiralStyle(saved.style);
      applyStyleSnapshot(admiral, finalStyle, saved.persisted, true);
      return finalStyle;
    }
    return admiral.snapshot.style;
  } catch (error) {
    if (options?.waitForSave) throw error;
    return next;
  }
}

export const loadAdmiralTranscript = (): Promise<void> => loadTranscript(leadAdmiral());

async function loadTranscript(admiral: AdmiralBucket, limit = 50): Promise<void> {
  if (!admiral.snapshot.installed) return;
  const revision = ++admiral.transcriptRevision;
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(admiral, ADMIRAL_API_PATHS.transcript, { limit });
    if (revision !== admiral.transcriptRevision) return;
    const latestFetchedSeq = page.entries[page.entries.length - 1]?.seq ?? page.clearedThrough;
    const minSeq = Math.max(page.clearedThrough, latestFetchedSeq);
    const seen = new Set(page.entries.map((entry) => entry.seq));
    const newerLive = admiral.snapshot.transcript.filter((entry) => entry.kind !== "clear" && entry.seq > minSeq && !seen.has(entry.seq));
    const combined = newerLive.length > 0 ? [...page.entries, ...newerLive] : page.entries;
    const truncated = combined.length > MAX_HELD_ENTRIES;
    update(admiral, {
      transcript: truncated ? combined.slice(-MAX_HELD_ENTRIES) : combined,
      transcriptLoaded: true,
      hasMoreTranscript: page.hasMore || truncated,
      olderReports: page.hasMore ? null : [],
    });

    // 대화의 페이지 경계는 유지하고, 그 이전의 보고만 끝까지 읽은 뒤 건수를 공개한다.
    const older: AdmiralTranscriptEntry[] = [];
    let before = page.entries[0]?.seq;
    while (page.hasMore && before !== undefined) {
      const reports = await postAdmiralJson<AdmiralTranscriptPage>(admiral, ADMIRAL_API_PATHS.transcript, {
        reportsOnly: true, before, limit: MAX_ADMIRAL_TRANSCRIPT_PAGE,
      });
      if (revision !== admiral.transcriptRevision || reports.clearedThrough !== page.clearedThrough) return;
      older.unshift(...reports.entries);
      if (!reports.hasMore) {
        update(admiral, { olderReports: older });
        break;
      }
      before = reports.entries[0]?.seq;
    }
  } catch (err) {
    if (revision !== admiral.transcriptRevision) return;
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, { transcriptLoaded: true, error: message === "admiral_disabled" ? null : message });
  }
}

export async function loadOlderAdmiralTranscript(limit = 50): Promise<void> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed || admiral.snapshot.loadingOlder || !admiral.snapshot.hasMoreTranscript) return;
  const earliest = admiral.snapshot.transcript[0]?.seq;
  if (earliest === undefined) return;
  const revision = admiral.transcriptRevision;
  update(admiral, { loadingOlder: true });
  try {
    const page = await postAdmiralJson<AdmiralTranscriptPage>(admiral, ADMIRAL_API_PATHS.transcript, {
      limit,
      before: earliest,
    });
    if (revision !== admiral.transcriptRevision) return;
    const existingSeqs = new Set(admiral.snapshot.transcript.map((e) => e.seq));
    const merged = [
      ...page.entries.filter((e) => !existingSeqs.has(e.seq)),
      ...admiral.snapshot.transcript,
    ];
    const trimmed = merged.length > MAX_HELD_ENTRIES
      ? merged.slice(-MAX_HELD_ENTRIES)
      : merged;
    update(admiral, {
      transcript: trimmed,
      hasMoreTranscript: page.hasMore,
    });
  } catch {
    // 다음 요청에서 다시 시도한다.
  } finally {
    update(admiral, { loadingOlder: false });
  }
}

/** 서버가 말을 받았으면 참이다. */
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
  const admiral = leadAdmiral();
  const trimmed = rawText.trim();
  const draft = admiralDraftOf(admiral.server);
  if (!trimmed || admiral.snapshot.sending || draft.read().sending || !admiral.snapshot.installed) return false;
  const wireReferences = toWireCommodoreReferences(options?.references)
    ?.filter((item): item is Exclude<CommodoreMessageReferenceInput, string> => typeof item !== "string");
  clearAutoSettle(admiral);
  const isPlanMessage = options?.plan === true;
  const startingFreshPlan = isPlanMessage && !admiral.snapshot.state?.planning;
  const planId = admiral.snapshot.state?.planning?.id;
  const planTo = planId && !options?.attachmentIds?.length && !wireReferences?.length ? options?.planTo : undefined;
  draft.setSending(true);
  update(admiral, {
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
    : postAdmiralJson<T>(admiral, path, body);
  try {
    if (planTo) {
      await deliver(ADMIRAL_API_PATHS.planSay, { planId, commodoreId: planTo, text: trimmed, ...(language ? { language } : {}) });
      // 제독이 아니라 사령관이 답한다.
      update(admiral, { sending: false, planWaitingSince: null });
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
    update(admiral, { sending: false });
    const seq = result?.entry?.seq ?? result?.position?.seq;
    if (seq !== undefined) options?.onAccepted?.(seq);
    return true;
  } catch (err) {
    if (err instanceof DeliveryDismissed) {
      update(admiral, { sending: false, planWaitingSince: null });
      throw err;
    }
    const expired = Boolean(options?.attachmentIds?.length) && draft.attachments.noteSendFailure(err, options!.attachmentIds!) === "expired";
    const planUnopened = startingFreshPlan && !admiral.snapshot.state?.planning;
    if (expired) {
      update(admiral, { sending: false, ...(isPlanMessage ? { planWaitingSince: null } : {}) });
      return false;
    }
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, {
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

/** 제독의 상태를 바꾸는 요청. */
async function mutateAdmiral<T>(
  admiral: AdmiralBucket,
  path: string,
  body: Record<string, unknown>,
): Promise<{ readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string }> {
  if (!admiral.snapshot.installed) return { ok: false, error: "admiral_disabled" };
  try { return { ok: true, data: await postAdmiralJson<T>(admiral, path, body) }; }
  catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
}

export const setAdmiralCommandMode = (mode: AdmiralCommandMode): Promise<boolean> => setCommandMode(leadAdmiral(), mode);

async function setCommandMode(admiral: AdmiralBucket, mode: AdmiralCommandMode): Promise<boolean> {
  update(admiral, { commandPending: true });
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.command, { mode });
  if (res.ok) update(admiral, { state: res.data, error: null, commandPending: false });
  else update(admiral, { commandPending: false, ...(res.error === "admiral_disabled" ? {} : { error: res.error }) });
  return res.ok;
}

type AdmiralMutationOutcome = { readonly ok: true } | { readonly ok: false; readonly error: string };

export async function decideAdmiralApproval(id: string, approve: boolean): Promise<AdmiralMutationOutcome & { readonly repeated?: boolean }> {
  const admiral = leadAdmiral();
  clearAutoSettle(admiral);
  const before = admiral.snapshot.state;
  const res = await mutateAdmiral<AdmiralStateView & { readonly repeated?: boolean }>(admiral, ADMIRAL_API_PATHS.approval, { id, approve });
  if (!res.ok) {
    if (res.error === "unknown_approval") void loadState(admiral);
    return res;
  }
  // 중지·실패로 카드가 이미 돌아왔을 수 있다. 늦은 접수 응답으로 새 상태를 덮지 않는다.
  const { repeated, ...state } = res.data;
  const outcome = { ok: true, ...(repeated ? { repeated } : {}) } as const;
  if (admiral.snapshot.state !== before) return outcome;
  update(admiral, { state, error: null });
  scheduleAutoSettleIfComplete(admiral, state);
  return outcome;
}

/** 답을 받지 못한 질문을 다시 묻는다. 새 질문 줄은 대화 기록으로 온다. */
export async function retryAdmiralQuestion(questionId: string): Promise<AdmiralMutationOutcome> {
  const admiral = leadAdmiral();
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.retryQuestion, { questionId });
  if (res.ok) update(admiral, { state: res.data, error: null });
  return res;
}

/** 갑판에 보일 오류. */
function failPlan(admiral: AdmiralBucket, error: string, reload: readonly string[], patch: Partial<AdmiralClientSnapshot> = {}): AdmiralMutationOutcome {
  if (reload.includes(error)) void loadState(admiral);
  if (error !== "admiral_disabled") update(admiral, { planError: error, ...patch });
  return { ok: false, error };
}

export async function editAdmiralPlan(planId: string, rev: number, edit: AdmiralPlanEdit): Promise<AdmiralMutationOutcome> {
  const admiral = leadAdmiral();
  const isOption = edit.op === "option";
  update(admiral, { planError: null, ...(isOption ? { planWaitingSince: Date.now() } : {}) });
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.planEdit, { planId, rev, edit });
  if (!res.ok) return failPlan(admiral, res.error, ["proposal_expired", "plan_changed", "unknown_plan"], isOption ? { planWaitingSince: null } : {});
  update(admiral, { state: res.data, error: null, planError: null });
  return { ok: true };
}

export async function undoAdmiralPlan(planId: string, moveId?: string): Promise<AdmiralMutationOutcome> {
  const admiral = leadAdmiral();
  update(admiral, { planError: null });
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.planUndo, { planId, ...(moveId ? { moveId } : {}) });
  if (!res.ok) return failPlan(admiral, res.error, []);
  update(admiral, { state: res.data, error: null, planError: null });
  return { ok: true };
}

/** 입안이 끝났을 때의 상태. */
const PLAN_DONE = { error: null, planError: null, planWaitingSince: null, composing: "chat" } as const;

export async function launchAdmiralPlan(
  planId: string,
  rev: number,
): Promise<{ readonly ok: true; readonly taskId: string } | { readonly ok: false; readonly error: string }> {
  const admiral = leadAdmiral();
  update(admiral, { planError: null });
  const res = await mutateAdmiral<{ readonly taskId: string; readonly state?: AdmiralStateView }>(admiral, ADMIRAL_API_PATHS.planLaunch, { planId, rev });
  if (!res.ok) {
    failPlan(admiral, res.error, ["plan_changed", "plan_empty", "unknown_plan"]);
    return res;
  }
  const { state, taskId } = res.data;
  update(admiral, { ...(state ? { state } : {}), ...PLAN_DONE });
  if (state) scheduleAutoSettleIfComplete(admiral, state);
  return { ok: true, taskId };
}

export async function closeAdmiralPlan(planId: string): Promise<boolean> {
  const admiral = leadAdmiral();
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.planClose, { planId });
  if (res.ok) {
    update(admiral, { state: res.data, ...PLAN_DONE });
    return true;
  }
  if (res.error === "unknown_plan") {
    void loadState(admiral);
    return true;
  }
  return failPlan(admiral, res.error, []).ok;
}

export async function advanceAdmiralOperation(taskId: string): Promise<AdmiralMutationOutcome> {
  const admiral = leadAdmiral();
  const res = await mutateAdmiral<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.advance, { taskId });
  if (!res.ok) {
    if (res.error === "operation_not_held" || res.error === "unknown_task") void loadState(admiral);
    return res;
  }
  update(admiral, { state: res.data, error: null });
  scheduleAutoSettleIfComplete(admiral, res.data);
  return { ok: true };
}

export async function recallAdmiralOperation(taskId: string): Promise<AdmiralMutationOutcome> {
  const admiral = leadAdmiral();
  const res = await mutateAdmiral<AdmiralRecallResult>(admiral, ADMIRAL_API_PATHS.recall, { taskId });
  if (!res.ok) return res;
  update(admiral, { lastRecall: { taskId, at: Date.now(), result: res.data }, error: null });
  void loadState(admiral);
  return { ok: true };
}

export function clearAdmiralLastRecall(): void {
  const admiral = leadAdmiral();
  if (admiral.snapshot.lastRecall !== null) update(admiral, { lastRecall: null });
}

export function setAdmiralComposing(composing: "chat" | "plan"): void {
  const admiral = leadAdmiral();
  if (admiral.snapshot.composing === composing) return;
  update(admiral, { composing });
}

/**
 * 작전 입안을 고른다. 입력창이 첫 줄을 기다리고, 하던 입안이 있으면 부른 쪽이 갑판을 연다.
 * 전권 위임은 여기서 꺼지고, 입안이 끝나도 저절로 다시 켜지지 않는다. 끄지 못하면 전권 위임에 그대로 머문다.
 */
export async function enterAdmiralPlanning(): Promise<boolean> {
  const admiral = leadAdmiral();
  update(admiral, { composing: "plan" });
  const state = admiral.snapshot.state ?? await loadState(admiral);
  const allowed = state !== null && (state.command !== "full" || await setCommandMode(admiral, "ask"));
  // 기다리는 사이 다른 모드를 골랐으면 그 선택을 따른다.
  if (admiral.snapshot.composing !== "plan") return false;
  if (!allowed) {
    update(admiral, { composing: "chat" });
    return false;
  }
  update(admiral, { focusComposerNonce: admiral.snapshot.focusComposerNonce + 1 });
  return true;
}

export function clearAdmiralPlanError(): void {
  const admiral = leadAdmiral();
  if (admiral.snapshot.planError !== null) update(admiral, { planError: null });
}

const STALE_ASK_ERRORS: ReadonlySet<string> = new Set([
  "ask_withdrawn",
  "ask_already_answered",
  "unknown_ask",
  "unknown_delegation",
]);

export async function answerAdmiralAsk(payload: AdmiralAskAnswer): Promise<AdmiralStateView> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) throw new Error("admiral_disabled");
  clearAutoSettle(admiral);
  try {
    const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.answerAsk, {
      delegationId: payload.delegationId,
      askId: payload.askId,
      answers: payload.answers,
    });
    update(admiral, { state, error: null });
    scheduleAutoSettleIfComplete(admiral, state);
    return state;
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    if (STALE_ASK_ERRORS.has(code)) {
      void loadState(admiral);
    }
    throw err;
  }
}

export async function setAdmiralReportLevel(reportLevel: AdmiralReportLevel): Promise<void> {
  const admiral = leadAdmiral();
  const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.reportLevel, { reportLevel });
  update(admiral, { state, error: null });
}

export async function setAdmiralCoordinates(coordinates: AdmiralCoordinates | null): Promise<boolean> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return false;
  try {
    const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.coordinates, {
      model: coordinates ? coordinates.model : null,
      effort: coordinates ? coordinates.effort : null,
      ...(coordinates?.speed ? { speed: coordinates.speed } : {}),
    });
    update(admiral, { state, error: null });
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, { error: message });
    return false;
  }
}

export async function stopAdmiralTurn(): Promise<void> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return;
  try {
    await postAdmiralJson(admiral, ADMIRAL_API_PATHS.stop, {});
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, { error: message });
  }
}

export async function clearAdmiralTranscript(): Promise<void> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return;
  try {
    await postAdmiralJson(admiral, ADMIRAL_API_PATHS.clear, {});
    admiral.transcriptRevision += 1;
    update(admiral, {
      olderReports: [],
      transcript: [],
      hasMoreTranscript: false,
      live: EMPTY_LIVE,
      error: null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    update(admiral, { error: message });
  }
}

export async function fetchAdmiralTaskHistory(
  params: { readonly query: string; readonly offset?: number },
): Promise<AdmiralTaskHistoryPage | null> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return null;
  const body = {
    query: params.query.trim().slice(0, MAX_ADMIRAL_TASK_HISTORY_QUERY),
    ...(params.offset !== undefined && params.offset > 0 ? { offset: params.offset } : {}),
  };
  return await postAdmiralJson<AdmiralTaskHistoryPage>(admiral, ADMIRAL_API_PATHS.taskHistory, body);
}

export const acknowledgeAdmiral = (): Promise<void> => acknowledge(leadAdmiral());

async function acknowledge(admiral: AdmiralBucket): Promise<void> {
  if (!admiral.snapshot.installed) return;
  clearAutoSettle(admiral);
  try {
    const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.acknowledge, {});
    update(admiral, { state });
  } catch {
    // ignore transient acknowledge error
  }
}

export async function toggleAdmiralRoutine(routineId: string, enabled: boolean): Promise<void> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return;
  const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.routineToggle, {
    routineId,
    enabled,
  });
  update(admiral, { state, error: null });
}

export async function removeAdmiralRoutine(routineId: string): Promise<void> {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.installed) return;
  const state = await postAdmiralJson<AdmiralStateView>(admiral, ADMIRAL_API_PATHS.routineRemove, {
    routineId,
  });
  update(admiral, { state, error: null });
}

export function fillAdmiralComposerDraft(text: string): void {
  const admiral = leadAdmiral();
  update(admiral, {
    pendingDraft: { text, nonce: (admiral.snapshot.pendingDraft?.nonce ?? 0) + 1 },
    focusComposerNonce: admiral.snapshot.focusComposerNonce + 1,
  });
}

export function clearAdmiralPendingDraft(nonce: number): void {
  const admiral = leadAdmiral();
  if (admiral.snapshot.pendingDraft?.nonce === nonce) {
    update(admiral, { pendingDraft: null });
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
  const admiral = leadAdmiral();
  if (isDrawerViewport) {
    if (admiral.snapshot.railDrawerOpen === open) return;
    update(admiral, { railDrawerOpen: open });
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  if (admiral.snapshot.railOpen === open) return;
  update(admiral, { railOpen: open });
  writeDockedRailOpen(open);
}

export function closeAdmiralRailDrawer(): void {
  const admiral = leadAdmiral();
  if (!admiral.snapshot.railDrawerOpen) return;
  update(admiral, { railDrawerOpen: false });
}

export function toggleAdmiralRail(
  isDrawerViewport = isAdmiralDrawerLayout(),
): void {
  const admiral = leadAdmiral();
  if (canSettleResponse(admiral.snapshot.state)) {
    void acknowledge(admiral);
  }
  if (isDrawerViewport) {
    update(admiral, { railDrawerOpen: !admiral.snapshot.railDrawerOpen });
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  const nextOpen = !admiral.snapshot.railOpen;
  update(admiral, { railOpen: nextOpen });
  writeDockedRailOpen(nextOpen);
}

export function openAdmiralRailOverview(
  isDrawerViewport = isAdmiralDrawerLayout(),
  expandTaskId?: string,
): void {
  const admiral = leadAdmiral();
  if (canSettleResponse(admiral.snapshot.state)) {
    void acknowledge(admiral);
  }
  if (isDrawerViewport) {
    update(admiral, {
      railDrawerOpen: true,
      railOpenRequestNonce: admiral.snapshot.railOpenRequestNonce + 1,
      revealTaskId: expandTaskId ?? null,
    });
    return;
  }
  hydrateDevicePrefsIfNeeded(false);
  update(admiral, {
    railOpen: true,
    railOpenRequestNonce: admiral.snapshot.railOpenRequestNonce + 1,
    revealTaskId: expandTaskId ?? null,
  });
  writeDockedRailOpen(true);
}

export function openAdmiralDelegationInRail(
  delegationId: string,
  isDrawerViewport = isAdmiralDrawerLayout(),
): void {
  const admiral = leadAdmiral();
  const state = admiral.snapshot.state;
  const owningTask = state?.tasks.find((task) => task.delegationIds.includes(delegationId))
    ?? (() => {
      const delegation = state?.delegations.find((item) => item.id === delegationId);
      return delegation?.taskId ? state?.tasks.find((task) => task.id === delegation.taskId) : undefined;
    })();
  openAdmiralRailOverview(isDrawerViewport, owningTask?.id);
}

export function focusAdmiralAsk(delegationId: string, askId: string): void {
  const admiral = leadAdmiral();
  update(admiral, {
    requestedAsk: {
      delegationId,
      askId,
      nonce: (admiral.snapshot.requestedAsk?.nonce ?? 0) + 1,
    },
  });
}

export function setAdmiralError(error: string | null): void {
  const admiral = leadAdmiral();
  update(admiral, { error });
}

export function focusAdmiralComposer(): void {
  const admiral = leadAdmiral();
  update(admiral, { focusComposerNonce: admiral.snapshot.focusComposerNonce + 1 });
}

/** 대화를 그 보고 자리로 옮긴다. 입력창의 보고 연결과 초점은 건드리지 않는다. */
export function focusAdmiralReport(seq: number): void {
  const admiral = leadAdmiral();
  update(admiral, { requestedReport: { seq, nonce: (admiral.snapshot.requestedReport?.nonce ?? 0) + 1, afterFocus: admiral.snapshot.focusComposerNonce } });
}

export function clearAdmiralReportFocus(): void {
  const admiral = leadAdmiral();
  if (admiral.snapshot.requestedReport) update(admiral, { requestedReport: null });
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

/** 그 함대의 제독 외형. 함대 이름줄의 얼굴이 쓴다. */
export function useServerAdmiralStyle(server: ServerStore): AdmiralStyle {
  const read = () => admirals.of(server).snapshot.style;
  const style = useSyncExternalStore(subscribeAdmiral, read, read);
  useEffect(() => {
    const load = () => {
      const admiral = admirals.of(server);
      if (admiral.snapshot.installed || admiral.snapshot.styleLoaded || admiral.stylePeek || server.connection.status.get() !== "open") return;
      admiral.stylePeek = "loading";
      void getAdmiralJson<AdmiralStyleResponse>(admiral, ADMIRAL_API_PATHS.style).then((response) => {
        admiral.stylePeek = "done";
        if (!admiral.snapshot.styleLoaded) update(admiral, { style: sanitizeAdmiralStyle(response.style) });
      }, () => { admiral.stylePeek = null; });
    };
    load();
    return server.connection.status.subscribe(load);
  }, [server]);
  return style;
}

hydrateDevicePrefsIfNeeded(false);
subscribeScreenRuntimeHost(() => hydrateDevicePrefsIfNeeded(true));
// 다른 함대로 가면 그 함대의 제독을 읽는다. 돌아오면 마지막 모습부터 보이므로 흐르던 글과 화면이 부른 것은 남기지 않는다.
subscribeFleetLead((lead, previous) => {
  if (previous) update(admirals.of(previous), {
    live: EMPTY_LIVE, error: null, requestedAsk: null, requestedReport: null, revealTaskId: null, lastRecall: null, pendingDraft: null,
    focusComposerNonce: 0, railOpenRequestNonce: 0,
  });
  if (lead && boundDevice) syncDevicePrefsFromDevice(boundDevice, false);
  emit();
});
