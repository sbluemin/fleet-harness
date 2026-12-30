import type { CommodoreClientDeps, CommodoreMobileActions, CommodoreMobileSessions, CommodoreTasksList } from "./deps.js";
import { useCallback, useEffect, useRef, useSyncExternalStore, type ComponentType } from "react";
import { uploadComposerAttachment, discardComposerAttachment } from "../../execution/client/composer-primitives/attachments.js";
import { createAskDraft, type AskDraft } from "./ask-draft.js";
import { createConversationStream } from "../../execution/shared/conversation/stream.js";
import { apiOfServer } from "../../../core/client/src/integration/http-capabilities.js";
import { subscribe as subscribeConsoleStore } from "../../../core/client/src/integration/store.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import type { SendReceipt } from "@fleet-console/protocol/features/execution/shared/send-receipt";
import type { MessageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { useOtherServer, useOtherServerValue } from "../../../core/client/src/runtime/other-server.js";
import { isServerLive } from "../../../core/client/src/runtime/server-watch.js";
import { getGlobalSettingsStoreState, loadGlobalSettings, subscribe as subscribeGlobalSettings } from "../../settings/client/global-settings-store.js";

import type { CommodoreFileTarget, AgentConversationProps, AgentDecisionCardProps } from "../../execution/shared/chat-renderer.js";
import type { ModelRoster, ModelRosterTarget } from "@fleet-console/protocol/features/models/shared/models";
import type { ClientApiCapability } from "@fleet-console/protocol/foundation/infra/src/http/client-ports";
import { fetchModelRoster } from "../../models/client/model-roster-store.js";
import { useModelRoster } from "../../models/client/use-model-roster.js";

import type { MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import type { CommodoreStateView } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { CommodoreAsk, CommodoreEvent, CommodoreLiveEvent, CommodoreMessageReferenceInput, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { appendAdmiralLine, joinAdmiralLines, type CommodoreAdmiralLine } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import { chatCliGateStatus, type ChatCliGateStatus } from "@fleet-console/protocol/features/commodore/shared/contracts/cli-status";
import { post } from "./request.js";
import { noteSentBubbleEcho } from "../../execution/client/composer-primitives/sent-bubble.js";
import { publishCommodoreLifecycle, wasCommodoreRemoved } from "./commodore-delete-events.js";
import { readCommodoreList, refreshCommodoreList, subscribeCommodoreList, waitForInflightCommodoreListRefresh } from "./commodore-list.js";
import { clampCommodoreAlias } from "@fleet-console/protocol/features/commodore/shared/alias";
import type { getT } from "./i18n/index.js";
export { askObjectiveTitle } from "../shared/contracts/client-helpers.js";

/**
 * 사령관(Commodore)의 브라우저 쪽 상태 — 소유 UUID마다 서버의 `commodore/state` 한 건과 「사령관 기록」 한 쪽.
 *
 * 사령관은 UUID 로만 가리킨다 — Theater 에서 주인을 찾지 않는다. 진실은 서버다: 화면은 응답이 아니라 `commodore` 사건으로
 * 갱신되고, 스트림이 다시 붙으면 읽어 둔 사령관을 다시 읽는다. 실험 기능 「자율 운영」이 꺼져 있으면
 * 머리 글리프·메뉴·서랍이 서지 않으므로 아무것도 읽지 않는다.
 */

export const COMMODORE_CHANNEL = "commodore";
export const COMMODORE_STATE_RETAIN_KEY = "commodore:state";

export type CommodoreTab = "conversation" | "routines" | "info" | "settings";
export type CommodoreMobileTab = "sessions" | "log" | "routines" | "info" | "settings";
/** 옛 「지시」·「기억」 칸 주소는 둘을 합친 「정보」 칸으로 연다 — 저장된 링크와 다른 표면의 요청이 그대로 닿는다. */
export function commodoreTabOf(page: string | undefined): CommodoreTab | null {
  if (page === "directive" || page === "memory" || page === "info") return "info";
  return page === "conversation" || page === "routines" || page === "settings" ? page : null;
}

interface TheaterCommodore {
  readonly view: CommodoreStateView | null;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly hasMore: boolean;
  /** 기록을 한 번이라도 읽었는가 — 서랍이 처음 열릴 때만 읽는다. 실패해도 true가 되어 로딩을 끝낸다. */
  readonly transcriptLoaded: boolean;
  /** 기록 읽기 실패 코드. 없으면 null. */
  readonly transcriptError: string | null;
  /** 제독과 주고받은 줄. 사람의 기록(`entries`)과 섞지 않으므로 읽음·미읽음·쪽 계산은 이 줄을 모른다. */
  readonly admiral: readonly CommodoreAdmiralLine[];
  readonly clearedThrough: number;
  readonly clearedAt: number | null;
  /** 마지막 확정 줄 뒤의 라이브 사건(글자 흐름·진행 중 도구) — 저장되지 않고, 확정 줄이 오면 그 몫을 걷는다. */
  readonly live: readonly CommodoreLiveEvent[];
  /** 턴 중 보고 글(`blockId`)별 첫 수신 시각 — 복수 보고가 이어져도 앞 블록의 진입 시각을 덮어쓰지 않는다. 저장 이력에는 새 시각을 찍지 않는다. */
  readonly reportStarts?: Readonly<Record<string, number>> | undefined;
}

const EMPTY: TheaterCommodore = { view: null, entries: [], admiral: [], hasMore: false, transcriptLoaded: false, transcriptError: null, clearedThrough: 0, clearedAt: null, live: [] };
/** 라이브 글자는 한 덩어리로 잇는다 — 확정 줄이 늦어도 사건 배열이 델타 수만큼 자라지 않게. */
const MAX_LIVE_TEXT = 60_000;
const MAX_TRACKED_REPORT_STARTS = 32;

function rememberReportStart(
  current: Readonly<Record<string, number>> | undefined,
  blockId: string,
  receivedAt: number,
): Readonly<Record<string, number>> {
  if (current && current[blockId] !== undefined) return current;
  const entries = current ? Object.entries(current) : [];
  const trimmed = entries.length >= MAX_TRACKED_REPORT_STARTS
    ? entries.slice(entries.length - MAX_TRACKED_REPORT_STARTS + 1)
    : entries;
  return Object.fromEntries([...trimmed, [blockId, receivedAt]]);
}

function forgetReportStart(
  current: Readonly<Record<string, number>> | undefined,
  blockId: string,
): Readonly<Record<string, number>> | undefined {
  if (!current || current[blockId] === undefined) return current;
  const { [blockId]: _dropped, ...rest } = current;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/** 확정 줄이 도착하면 그 줄이 대신하는 라이브 몫을 걷는다 — 글은 같은 스트림 키의 글자 흐름을, 도구는 같은 이름의 첫 진행 줄을, 그 밖의 줄은 전부. */
function settleLive(live: readonly CommodoreLiveEvent[], entry: CommodoreTranscriptEntry): readonly CommodoreLiveEvent[] {
  if (live.length === 0) return live;
  if (entry.kind === "text") {
    const blockId = entry.report?.blockId;
    if (blockId !== undefined) {
      return live.filter((event) => event.kind !== "text-delta" || event.report?.blockId !== blockId);
    }
    const key = textStreamKey(entry);
    const hasMeta = entry.turnId !== undefined || entry.source !== undefined || entry.threadObjectiveId !== undefined;
    return live.filter((event) => {
      if (event.kind !== "text-delta") return true;
      if (event.report?.blockId !== undefined) return true;
      if (!hasMeta) return false;
      return textStreamKey(event) !== key;
    });
  }
  if (entry.kind === "thinking") return live;
  if (entry.kind === "tool") {
    const index = live.findIndex((event) => event.kind === "tool-start" && event.name === entry.name);
    return index < 0 ? live : [...live.slice(0, index), ...live.slice(index + 1)];
  }
  // 사람의 말과 그 말의 행방(도는 턴이 집음·다시 실음)은 흐르는 답을 대신하지 않는다 — 턴 중에 와도 글자 흐름은 그대로다.
  if (entry.kind === "message" || entry.kind === "delivered" || entry.kind === "requeued") return live;
  return [];
}

type TextDelta = Extract<CommodoreLiveEvent, { kind: "text-delta" }>;

/** 화면 프레임 합치기·라이브 누적·정산에 같은 글 경계를 쓴다. */
function textStreamKey(delta: Pick<TextDelta, "turnId" | "source" | "threadObjectiveId" | "report">): string {
  return [delta.turnId, delta.source, delta.threadObjectiveId, delta.report?.blockId].join("\0");
}

function appendLive(live: readonly CommodoreLiveEvent[], event: CommodoreLiveEvent): readonly CommodoreLiveEvent[] {
  const last = live.at(-1);
  if (event.kind === "text-delta" && last?.kind === "text-delta" && textStreamKey(last) === textStreamKey(event)) {
    return [...live.slice(0, -1), { ...last, text: (last.text + event.text).slice(0, MAX_LIVE_TEXT) }];
  }
  return [...live, event];
}
const TRANSCRIPT_PAGE = 200;
/** 기록은 화면에 보이는 만큼만 붙들고 있다 — 오래 켜 둔 서랍이 끝없이 자라지 않게. */
const MAX_HELD_ENTRIES = 2_000;
/** 기록 본문(`entries`·`live`)을 동시에 메모리에 유지할 사령관 LRU 상한 — 초과 시 `view`(사이드바 배지·알림·질문)는 남기고 기록 본문만 비운다. */
const MAX_CACHED_TRANSCRIPTS = 8;

interface CommodoreStateBucket {
  /** 소유 UUID → 그 사령관의 화면 상태. */
  readonly theaters: Map<string, TheaterCommodore>;
  readonly recovery: Map<string, "retry" | "skip">;
  readonly loading: Map<string, Promise<void>>;
  /** 비행 중 force(사건·재연결) 요청을 겹쳐 쏘지 않고 끝난 뒤 1회만 다시 읽기 위한 대기 집합. */
  readonly reloadPending: Set<string>;
  /** 같은 전환 세대 안에서 이미 시작·완료된 사령관 상태 조회 세대 — 첫 페인트 뒤 재연결 알림의 중복 조회를 막는다. */
  readonly loadedSwitchEpoch: Map<string, number>;
  readonly loadedTranscriptLru: string[];
  readonly memories: Map<string, CommodoreMemoryView>;
  readonly memoryRequests: Map<string, number>;
  readonly askDrafts: Map<string, Map<string, AskDraft>>;
  readonly openAskMemo: Map<string, { readonly source: readonly CommodoreAsk[] | undefined; readonly open: readonly CommodoreAsk[] }>;
  enabledSnapshot: boolean;
  /** 전역 설정을 한 번이라도 읽었는가 — 읽기 전에는 실험 기능 켜짐을 모른다. */
  experimentsKnown: boolean;
  language: "en" | "ko" | null;
  /** 사람이 글리프에 머무는 사령관 — 그동안 사이드바의 사령관 표식이 함께 밝아진다. */
  peekCommodore: string | null;
  mobileTab: CommodoreMobileTab;
  mobilePanelSequence: number;
  mobilePanelRequest: string | null;
  reconnectGeneration: number;
  reconnectedSwitchEpoch: number;
  lastRegisteredIds: string;
  lastNamesKey: string;
  readonly listeners: Set<() => void>;
  disposed: boolean;
}

function createCommodoreStateBucket(): CommodoreStateBucket {
  return {
    theaters: new Map(),
    recovery: new Map(),
    loading: new Map(),
    reloadPending: new Set(),
    loadedSwitchEpoch: new Map(),
    loadedTranscriptLru: [],
    memories: new Map(),
    memoryRequests: new Map(),
    askDrafts: new Map(),
    openAskMemo: new Map(),
    enabledSnapshot: false,
    experimentsKnown: false,
    language: null,
    peekCommodore: null,
    mobileTab: "sessions",
    mobilePanelSequence: 0,
    mobilePanelRequest: null,
    reconnectGeneration: 0,
    reconnectedSwitchEpoch: -1,
    lastRegisteredIds: "",
    lastNamesKey: "",
    listeners: new Set(),
    disposed: false,
  };
}

function clearBucketData(bucket: CommodoreStateBucket): void {
  bucket.theaters.clear();
  bucket.loading.clear();
  bucket.reloadPending.clear();
  bucket.loadedSwitchEpoch.clear();
  bucket.memories.clear();
  bucket.memoryRequests.clear();
  for (const id of bucket.askDrafts.keys()) dropAskDrafts(bucket, id);
  bucket.openAskMemo.clear();
  bucket.loadedTranscriptLru.length = 0;
  bucket.peekCommodore = null;
  bucket.mobilePanelRequest = null;
  bucket.reconnectGeneration += 1;
  bucket.reconnectedSwitchEpoch = -1;
  bucket.lastRegisteredIds = "";
  bucket.lastNamesKey = "";
}

function disposeCommodoreStateBucket(bucket: CommodoreStateBucket): void {
  bucket.disposed = true;
  bucket.recovery.clear();
  clearBucketData(bucket);
  bucket.enabledSnapshot = false;
  bucket.experimentsKnown = false;
  bucket.language = null;
  bucket.mobileTab = "sessions";
  bucket.listeners.clear();
}

/** 호스트 앱(`App`) 설치 수명 동안 공유되는 능력 객체 — M1-다 전환에서도 앱이 유지되므로 모듈 단위로 보관한다. */
let installed: CommodoreClientDeps | null = null;
/**
 * 사람이 읽는 Console 언어의 마지막 관측값 — 아직 버킷에 기록되지 않은 초기 서버가 참고한다.
 */
let lastKnownLanguage: "en" | "ko" | null = null;
let globalRevision = 0;
let liveRevision = 0;

const activeListeners = new Set<() => void>();
/** 흘러나오는 글(`live`)까지 듣는 구독자. 나머지는 글자마다 깨우지 않는다. */
const activeLiveListeners = new Set<() => void>();
const buckets = createServerBucket<CommodoreStateBucket>({
  key: COMMODORE_STATE_RETAIN_KEY,
  create: () => createCommodoreStateBucket(),
  dispose: disposeCommodoreStateBucket,
});
let lastNotifiedServer: ServerStore | null | undefined = undefined;
let consoleWatcherInstalled = false;
let stateSwitchEpoch = 0;

function ensureConsoleSwitchWatcher(): void {
  if (consoleWatcherInstalled) return;
  consoleWatcherInstalled = true;
  try {
    subscribeConsoleStore(() => {
      const active = getActiveServer();
      if (active !== lastNotifiedServer) {
        notifyCommodoreStateActiveServerChanged();
      }
    });
  } catch {
    /* partial mock of integration/store in isolated tests */
  }
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: CommodoreStateBucket; readonly server: ServerStore | null } {
  ensureConsoleSwitchWatcher();
  return buckets.resolve(target);
}

function emitBucket(bucket: CommodoreStateBucket, server: ServerStore | null, liveOnly = false): void {
  if (bucket.disposed) return;
  liveRevision += 1;
  if (!liveOnly) globalRevision += 1;
  const isActive = server === getActiveServer();
  if (isActive) lastNotifiedServer = server;
  const notified = new Set<() => void>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (isActive) {
    for (const listener of liveOnly ? [...activeLiveListeners] : [...activeListeners, ...activeLiveListeners]) {
      if (!notified.has(listener)) listener();
    }
  }
}

function canFetchForServer(server: ServerStore | null): boolean {
  if (server === null) return true;
  return server.connection.status.get() === "open" && isServerLive(server);
}

function syncActiveServerBucketMetadata(loadMissing: boolean): void {
  const { bucket, server } = resolveBucket();
  if (bucket.disposed || !installed) return;
  bucket.enabledSnapshot = readEnabled();
  bucket.experimentsKnown = readExperimentsKnown();
  const list = readCommodoreList();
  bucket.lastRegisteredIds = list.map((row) => row.commodoreId).join("\0");
  bucket.lastNamesKey = commodoreNamesKey();
  if (loadMissing && bucket.enabledSnapshot && canFetchForServer(server)) {
    for (const row of list) void loadCommodore(row.commodoreId);
  }
}

/**
 * 활성 서버 전환 시 사령관 상태·질문 배지·보드 구독자를 깨워 새 서버의 보존 상태를 즉시 읽게 한다.
 * 전환 알림 중에는 서버 HTTP 호출을 일으키지 않는다(새 서버의 목록·설정 수화가 뒤이어 읽는다).
 */
export function notifyCommodoreStateActiveServerChanged(): void {
  lastNotifiedServer = getActiveServer();
  syncActiveServerBucketMetadata(false);
  liveRevision += 1;
  globalRevision += 1;
  for (const listener of [...activeListeners, ...activeLiveListeners]) listener();
}

function removeFromTranscriptLru(bucket: CommodoreStateBucket, commodoreId: string): void {
  const index = bucket.loadedTranscriptLru.indexOf(commodoreId);
  if (index >= 0) bucket.loadedTranscriptLru.splice(index, 1);
}

function touchCommodoreTranscript(bucket: CommodoreStateBucket, commodoreId: string): void {
  removeFromTranscriptLru(bucket, commodoreId);
  bucket.loadedTranscriptLru.push(commodoreId);
  while (bucket.loadedTranscriptLru.length > MAX_CACHED_TRANSCRIPTS) {
    const oldest = bucket.loadedTranscriptLru.shift();
    if (!oldest || oldest === commodoreId) continue;
    const current = bucket.theaters.get(oldest);
    if (!current || (!current.transcriptLoaded && current.entries.length === 0 && current.live.length === 0)) continue;
    // 사이드바 배지·알림·질문이 읽는 `view`·`clearedThrough`·`clearedAt`는 그대로 두고 무거운 기록 본문만 회수한다.
    bucket.theaters.set(oldest, { ...current, entries: [], admiral: [], live: [], reportStarts: undefined, hasMore: false, transcriptLoaded: false, transcriptError: null });
  }
}

export function noteCommodoreLanguage(next: "en" | "ko"): void {
  lastKnownLanguage = next;
  resolveBucket().bucket.language = next;
}

/** 마지막으로 알려진 사람의 언어 — 리액트 밖에서 읽히는 새 세션 '@' 행이 문구를 고른다. */
export function commodoreLanguage(): "en" | "ko" | undefined {
  return resolveBucket().bucket.language ?? lastKnownLanguage ?? undefined;
}

function withBucketLanguage<B extends Record<string, unknown>>(bucket: CommodoreStateBucket, body: B): B & { language?: "en" | "ko" } {
  const lang = bucket.language ?? lastKnownLanguage;
  return lang ? { ...body, language: lang } : body;
}

/** 흘러나오는 글(`live`) 말고 무엇이든 바뀔 때마다 오르는 수 — 사이드바 줄 계산과 `commodore.host.read` 캐시가 입력 비교에 쓴다. */
export function commodoreRevision(): number {
  return globalRevision;
}

/** `subscribeCommodoreLive`와 짝을 이룬다. */
export function commodoreLiveRevision(): number {
  return liveRevision;
}

/**
 * 사이드바 줄이 읽는 사령관의 지금 — 자율 운영이 실제로 돌고 있는가(실험 기능 + 글리프), 그리고 감독자가 정체로 본 목표.
 * 읽지 않은 사령관은 자동 운영하지 않는 것으로 다룬다. `enabled` 는 사령관 표면의 가용 여부이고,
 * `peek` 는 사람이 이 사령관 머리의 글리프에 머무는 중이다.
 */
export function commodoreBoardOf(commodoreId: string, server?: ServerStore | null): { readonly active: boolean; readonly stalled: readonly string[]; readonly enabled: boolean; readonly peek: boolean } {
  const { bucket } = resolveBucket(server);
  if (!bucket.enabledSnapshot) return DISABLED_BOARD;
  const view = bucket.theaters.get(commodoreId)?.view;
  const peek = bucket.peekCommodore === commodoreId;
  if (!view?.active) return { active: false, stalled: [], enabled: true, peek };
  return { active: true, stalled: view.run.stalled ?? [], enabled: true, peek };
}
const DISABLED_BOARD = { active: false, stalled: [] as readonly string[], enabled: false, peek: false };

export function setCommodorePeek(commodoreId: string | null): void {
  const { bucket, server } = resolveBucket();
  if (bucket.peekCommodore === commodoreId) return;
  bucket.peekCommodore = commodoreId;
  emitBucket(bucket, server);
}

function maxTimestamp(a: number | null | undefined, b: number | null | undefined): number | null {
  if (a === undefined || a === null) return b ?? null;
  if (b === undefined || b === null) return a;
  return Math.max(a, b);
}

function setTheaterInBucket(
  bucket: CommodoreStateBucket,
  server: ServerStore | null,
  theaterId: string,
  patch: Partial<TheaterCommodore>,
  announce = true,
): void {
  if (bucket.disposed || wasCommodoreRemoved(theaterId)) return;
  const current = bucket.theaters.get(theaterId) ?? EMPTY;
  if (patch.view && (patch.view.state.transcriptClearedThrough ?? 0) < current.clearedThrough) return;
  // 끝난 질문은 같은 ID로 다시 열리지 않는다. 이를 되돌리는 응답이나 사건은 이미 반영한 상태보다 오래됐다.
  const previousAsks = current.view?.state.asks;
  const incomingAsks = patch.view?.state.asks;
  if (incomingAsks !== previousAsks && incomingAsks?.some(ask =>
    !ask.settled && previousAsks?.some(previous => previous.id === ask.id && previous.settled)
  )) return;
  const clearedThrough = Math.max(current.clearedThrough, patch.clearedThrough ?? 0, patch.view?.state.transcriptClearedThrough ?? 0);
  const clearedAt = maxTimestamp(current.clearedAt, maxTimestamp(patch.clearedAt, patch.view?.state.transcriptClearedAt));
  const cleared = clearedThrough > current.clearedThrough;
  const next = { ...current, ...patch, clearedThrough, clearedAt };
  if (cleared) { next.entries = []; next.admiral = []; next.live = []; next.reportStarts = undefined; next.hasMore = false; }
  if (patch.entries || cleared) next.entries = (patch.entries ?? next.entries).filter((entry) => entry.seq > clearedThrough);
  const drafts = bucket.askDrafts.get(theaterId);
  if (drafts && patch.view && patch.view.state.asks !== current.view?.state.asks) {
    const open = new Set(patch.view.state.asks?.filter((ask) => !ask.settled).map((ask) => ask.id));
    for (const id of drafts.keys()) if (!open.has(id)) dropAskDrafts(bucket, theaterId, id);
  }
  bucket.theaters.set(theaterId, next);
  if (announce) emitBucket(bucket, server);
}

/** 보고 있지 않은 서버의 켜짐은 그 서버의 설정에서 읽는다. */
function readExperiments(server: ServerStore | null) {
  return server === getActiveServer() ? installed?.experiments.read() ?? null : getGlobalSettingsStoreState(server).state?.experiments ?? null;
}

function readEnabled(server: ServerStore | null = getActiveServer()): boolean {
  return readExperiments(server)?.commodore === true;
}

function readExperimentsKnown(server: ServerStore | null = getActiveServer()): boolean {
  return readExperiments(server) !== null;
}

/** 흘러나오는 글(`live`) 말고 무엇이든 바뀌면 부른다. 글까지 읽으면 `subscribeCommodoreLive`를 쓴다. */
export function subscribeCommodore(listener: () => void): () => void {
  ensureConsoleSwitchWatcher();
  activeListeners.add(listener);
  return () => { activeListeners.delete(listener); };
}

/** `targetServer`를 주면 화면의 서버가 무엇이든 그 서버의 사령관이 바뀔 때 부른다. */
export function subscribeCommodoreLive(listener: () => void, targetServer?: ServerStore): () => void {
  ensureConsoleSwitchWatcher();
  const target = targetServer ? resolveBucket(targetServer).bucket.listeners : activeLiveListeners;
  target.add(listener);
  return () => { target.delete(listener); };
}

function subscribeServerBucket(contextServer: ServerStore | null, listener: () => void): () => void {
  ensureConsoleSwitchWatcher();
  activeLiveListeners.add(listener);
  const bucket = contextServer ? resolveBucket(contextServer).bucket : null;
  bucket?.listeners.add(listener);
  return () => {
    activeLiveListeners.delete(listener);
    bucket?.listeners.delete(listener);
  };
}

function useCommodoreSelector<T>(select: (bucket: CommodoreStateBucket, server: ServerStore | null) => T): T {
  const contextServer = useOptionalActiveServerStore();
  const subscribe = useCallback((listener: () => void) => subscribeServerBucket(contextServer, listener), [contextServer]);
  const getSnapshot = useCallback(() => {
    const { bucket, server } = resolveBucket(contextServer ?? undefined);
    return select(bucket, server);
  }, [contextServer, select]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** 사령관 목록 중 행선지 이름이 기대는 몫(id·이름·별칭)의 서명 — 바뀐 때만 덱을 다시 읽게 한다. */
function commodoreNamesKey(server?: ServerStore | null): string {
  return readCommodoreList(server).map((row) => `${row.commodoreId}\u0000${row.label}\u0000${row.alias ?? ""}`).join("\u0001");
}

/**
 * 모든 사령관이 같은 행선지 목록을 공유한다. 사령관 목록의 추가·제거·별칭 지정·해제는 설치가 목록을 듣다가
 * 사령관 구독자에게 알리므로(`installCommodoreState`), 호스트가 플러그인 설치보다 먼저 구독해도 놓치지 않는다.
 */
export function subscribeCommodoreMentions(listener: () => void): () => void { return subscribeCommodore(listener); }

interface TaggedCommodoreEvent {
  readonly server: ServerStore | null;
  readonly event: CommodoreEvent;
}

export function installCommodoreState(ctx: CommodoreClientDeps): () => void {
  installed = ctx;
  syncActiveServerBucketMetadata(true);
  const offSwitch = subscribeActiveServer((_store, reason) => {
    if (reason === "switch") stateSwitchEpoch += 1;
  }, { immediate: false });
  const followList = (target?: ServerStore) => {
    const { bucket, server } = resolveBucket(target);
    if (bucket.disposed) return;
    const nextNames = commodoreNamesKey(server);
    if (nextNames === bucket.lastNamesKey) return;
    bucket.lastNamesKey = nextNames;
    const ids = readCommodoreList(server).map((row) => row.commodoreId);
    const nextRegistered = ids.join("\0");
    if (nextRegistered !== bucket.lastRegisteredIds) {
      bucket.lastRegisteredIds = nextRegistered;
      if (bucket.enabledSnapshot && canFetchForServer(server)) {
        for (const commodoreId of ids) void loadCommodore(commodoreId, false, server);
      }
    }
    emitBucket(bucket, server);
  };
  const offConsole = subscribeCommodoreList(() => { followList(); });
  /** 지켜보는 머신은 켜짐을 그 머신의 설정에서 읽고, 목록이 닿는 대로 사령관을 읽는다. */
  const followed = new Map<ServerStore, () => void>();
  const follow = (server: ServerStore) => {
    if (followed.has(server)) return;
    const readSettings = () => {
      const { bucket } = resolveBucket(server);
      if (server === getActiveServer() || bucket.disposed || !readExperimentsKnown(server)) return;
      const enabled = readEnabled(server);
      if (bucket.experimentsKnown && bucket.enabledSnapshot === enabled) return;
      bucket.experimentsKnown = true;
      bucket.enabledSnapshot = enabled;
      if (enabled && canFetchForServer(server)) for (const row of readCommodoreList(server)) void loadCommodore(row.commodoreId, false, server);
      emitBucket(bucket, server);
    };
    const offSettings = subscribeGlobalSettings(readSettings, server);
    const offList = subscribeCommodoreList(() => { if (server !== getActiveServer()) followList(server); }, server);
    followed.set(server, () => { offSettings(); offList(); });
    readSettings();
    if (!readExperimentsKnown(server)) void loadGlobalSettings(undefined, server).catch(() => undefined);
  };
  const applyEvent = (bucket: CommodoreStateBucket, server: ServerStore | null, event: CommodoreEvent) => {
    if (bucket.disposed) return;
    const commodoreId = event.commodoreId;
    if (event.op === "removed") {
      // 삭제 알림은 화면 전체의 것이다. 보고 있지 않은 머신의 것은 그 머신의 상태만 거둔다.
      if (server === getActiveServer()) forgetCommodoreInBucket(bucket, server, commodoreId, event.theaterIds);
      else pruneMissingCommodoreInBucket(bucket, server, commodoreId);
      return;
    }
    if (wasCommodoreRemoved(commodoreId)) return;
    if (event.op === "state" && event.change === "alias" && server === getActiveServer()) publishCommodoreLifecycle(event);
    if (event.op === "memory") {
      if (bucket.memories.has(commodoreId) && canFetchForServer(server)) void loadCommodoreMemory(commodoreId, server);
      return;
    }
    if (event.op === "state" && event.change === "clear") {
      setTheaterInBucket(bucket, server, commodoreId, { clearedThrough: event.state.transcriptClearedThrough ?? 0, clearedAt: event.state.transcriptClearedAt ?? null }, false);
    }
    const current = bucket.theaters.get(commodoreId);
    if (event.op === "transcript") {
      // 아직 서랍을 연 적 없는 Theater 의 기록은 붙들지 않는다 — 열 때 한 쪽을 읽는다.
      if (!current?.transcriptLoaded) return;
      if (current.entries.some((entry) => entry.seq === event.entry.seq)) return;
      const { entry } = event;
      if (entry.kind === "message") noteSentBubbleEcho(event.clientSendId, `c${entry.seq}`);
      const receivedAt = entry.kind === "text" && entry.report ? current.reportStarts?.[entry.report.blockId] : undefined;
      const confirmed = entry.kind === "text" && entry.report && receivedAt !== undefined
        ? { ...entry, report: { ...entry.report, receivedAt } }
        : entry;
      const nextReportStarts = entry.kind === "text" && entry.report
        ? forgetReportStart(current.reportStarts, entry.report.blockId)
        : entry.kind === "result" || entry.kind === "session" || entry.kind === "error"
          ? undefined
          : current.reportStarts;
      setTheaterInBucket(bucket, server, commodoreId, { entries: [...current.entries, confirmed].slice(-MAX_HELD_ENTRIES), live: settleLive(current.live, entry), reportStarts: nextReportStarts }, false);
      return;
    }
    if (event.op === "admiral") {
      if (!current?.transcriptLoaded || event.line.seq <= current.clearedThrough) return;
      const admiral = appendAdmiralLine(current.admiral, event.line);
      if (admiral !== current.admiral) setTheaterInBucket(bucket, server, commodoreId, { admiral: admiral.slice(-MAX_HELD_ENTRIES) }, false);
      return;
    }
    if (event.op === "live") {
      if (!current?.transcriptLoaded) return;
      const { live } = event;
      if (live.kind === "text-delta" && live.report) {
        const { blockId } = live.report;
        const receivedAt = current.reportStarts?.[blockId] ?? Date.now();
        const reportStarts = rememberReportStart(current.reportStarts, blockId, receivedAt);
        const delta = { ...live, report: { ...live.report, receivedAt } };
        setTheaterInBucket(bucket, server, commodoreId, { reportStarts, live: appendLive(current.live, delta) }, false);
        return;
      }
      setTheaterInBucket(bucket, server, commodoreId, { live: appendLive(current.live, live) }, false);
      return;
    }
    if (!current?.view) {
      // 첫 `POST /commodore/state`에 실은 `language`를 서버가 응답 직전 `state(change:"language")`로 브로드캐스트한다.
      // 같은 비행이 이미 진행 중이면 그 응답에 이미 최신 언어가 실려 오므로 force 재요청을 예약하지 않고 합류만 한다.
      if (canFetchForServer(server)) {
        const forceReload = !(event.op === "state" && event.change === "language" && bucket.loading.has(commodoreId));
        void loadCommodore(commodoreId, forceReload, server);
      }
      return;
    }
    // `boardReady`는 전체 view 읽기로만 온다 — 증분 사건은 실어 오지 않으므로 아래 분기들은 들고 있던 값을 그대로 잇는다.
    // 그래서 보드가 서기 전에 읽은 view(`boardReady:false`)는 잠정값이고, 사건이 왔다는 건 서버가 살아 있다는 뜻이다. 다시 읽는다.
    const boardProvisional = !current.view.boardReady;
    if (event.op === "state") {
      const asks = { ...current.view.asks, open: event.state.asks?.filter(ask => !ask.settled).length ?? 0 };
      setTheaterInBucket(bucket, server, commodoreId, { view: { ...current.view, state: event.state, asks, active: current.view.boardReady && current.view.enabled } }, false);
      if (boardProvisional && canFetchForServer(server)) void loadCommodore(commodoreId, true, server);
      return;
    }
    if (event.op === "run") {
      setTheaterInBucket(bucket, server, commodoreId, { view: { ...current.view, run: event.run, active: current.view.boardReady && current.view.enabled } }, false);
      if (((event.run.phase === "off" && current.view.active) || boardProvisional) && canFetchForServer(server)) {
        void loadCommodore(commodoreId, true, server);
      }
    }
  };
  const stream = createConversationStream<TaggedCommodoreEvent>({
    delta: (item) => item.event.op === "live" && item.event.live.kind === "text-delta"
      ? { key: `${item.server?.id ?? ""}\0${item.event.commodoreId}\0${textStreamKey(item.event.live)}`, text: item.event.live.text }
      : null,
    withText: (item, text) => item.event.op === "live" && item.event.live.kind === "text-delta"
      ? { ...item, event: { ...item.event, live: { ...item.event.live, text } } }
      : item,
    apply: (items) => {
      const dirtyBuckets = new Map<CommodoreStateBucket, { readonly server: ServerStore | null; readonly liveOnly: boolean }>();
      for (const item of items) {
        const { bucket, server } = resolveBucket(item.server);
        if (bucket.disposed) continue;
        const before = bucket.theaters.get(item.event.commodoreId);
        applyEvent(bucket, server, item.event);
        if (before !== bucket.theaters.get(item.event.commodoreId)) {
          const liveOnly = item.event.op === "live" && dirtyBuckets.get(bucket)?.liveOnly !== false;
          dirtyBuckets.set(bucket, { server, liveOnly });
        }
      }
      for (const [bucket, { server, liveOnly }] of dirtyBuckets) emitBucket(bucket, server, liveOnly);
    },
  });
  const offEvents = ctx.consoleEvents.subscribe(COMMODORE_CHANNEL, (payload, origin) => {
    const event = payload as CommodoreEvent | null;
    if (!event || typeof event.commodoreId !== "string" || !Array.isArray(event.theaterIds)) return;
    // 목표 제거는 다른 채널에서 즉시 온다. 프레임 배치로 미루면 그 사이 기본 선택이 다른 수신자를 연다.
    const { bucket, server } = resolveBucket(origin);
    if (event.op === "removing") { if (server === getActiveServer()) publishCommodoreLifecycle(event); return; }
    if (bucket.disposed) return;
    if (event.op === "live" && !bucket.theaters.get(event.commodoreId)?.transcriptLoaded) return;
    stream.push({ server, event });
  }, { watched: true });
  // 단절 중의 사건은 다시 오지 않는다 — 목록 갱신이 진행 중이면 먼저 끝난 뒤 살아 있는 사령관만 다시 읽는다.
  const offReconnect = ctx.consoleEvents.onReconnect?.((origin) => {
    stream.flush();
    const { bucket, server } = resolveBucket(origin);
    if (server !== null && server !== getActiveServer()) follow(server);
    if (bucket.disposed || !canFetchForServer(server)) return;
    const gen = ++bucket.reconnectGeneration;
    const reconnectSwitchEpoch = stateSwitchEpoch;
    const isFirstReconnectInSwitch = reconnectSwitchEpoch > 0 && bucket.reconnectedSwitchEpoch !== reconnectSwitchEpoch;
    bucket.reconnectedSwitchEpoch = reconnectSwitchEpoch;
    const cachedViewIds = new Set<string>();
    const cachedTranscriptIds = new Set<string>();
    for (const [theaterId, current] of bucket.theaters) {
      if (current.view) cachedViewIds.add(theaterId);
      if (current.transcriptLoaded) cachedTranscriptIds.add(theaterId);
    }
    const cachedMemoryIds = new Set<string>(bucket.memories.keys());
    void waitForInflightCommodoreListRefresh(server).then((listRefreshed) => {
      if (bucket.disposed || gen !== bucket.reconnectGeneration || !canFetchForServer(server)) return;
      let liveIds: ReadonlySet<string> | null = null;
      if (listRefreshed) {
        liveIds = new Set(readCommodoreList(server).map((row) => row.commodoreId));
        let pruned = false;
        for (const theaterId of [...bucket.theaters.keys()]) {
          if (!liveIds.has(theaterId)) {
            pruneMissingCommodoreInBucket(bucket, server, theaterId, false);
            pruned = true;
          }
        }
        for (const theaterId of [...bucket.memories.keys()]) {
          if (!liveIds.has(theaterId)) {
            pruneMissingCommodoreInBucket(bucket, server, theaterId, false);
            pruned = true;
          }
        }
        if (pruned) emitBucket(bucket, server);
      }
      for (const theaterId of cachedViewIds) {
        if (liveIds && !liveIds.has(theaterId)) continue;
        if (isFirstReconnectInSwitch && bucket.loadedSwitchEpoch.get(theaterId) === reconnectSwitchEpoch) continue;
        if (bucket.theaters.get(theaterId)?.view) void loadCommodore(theaterId, true, server);
      }
      for (const theaterId of cachedTranscriptIds) {
        if (liveIds && !liveIds.has(theaterId)) continue;
        if (bucket.theaters.get(theaterId)?.transcriptLoaded) void loadTranscript(theaterId, { reset: true, server });
      }
      for (const theaterId of cachedMemoryIds) {
        if (liveIds && !liveIds.has(theaterId)) continue;
        if (bucket.memories.has(theaterId)) void loadCommodoreMemory(theaterId, server);
      }
    });
  }, { watched: true });
  const offExperiments = ctx.experiments.subscribe(() => {
    const { bucket, server } = resolveBucket();
    if (bucket.disposed) return;
    const next = readEnabled();
    const known = readExperimentsKnown();
    if (next === bucket.enabledSnapshot && known === bucket.experimentsKnown) return;
    bucket.experimentsKnown = known;
    if (next === bucket.enabledSnapshot) { emitBucket(bucket, server); return; }
    bucket.enabledSnapshot = next;
    // 켜고 끈 결과는 서버의 view(enabled·active)에도 실린다 — 읽어 둔 Theater 를 다시 읽는다.
    if (canFetchForServer(server)) {
      for (const [theaterId, current] of bucket.theaters) if (current.view) void loadCommodore(theaterId, true);
      if (next) {
        for (const row of readCommodoreList()) void loadCommodore(row.commodoreId);
      }
    }
    emitBucket(bucket, server);
  });
  return () => {
    offSwitch();
    offConsole();
    offEvents();
    stream.dispose();
    offReconnect?.();
    offExperiments();
    for (const off of followed.values()) off();
    if (installed === ctx) installed = null;
    // 서버별 보존(`ServerStore.retain`) — 바인딩된 서버 버킷은 `ServerStore.dispose()`까지 유지하고,
    // 단독 시험용 미바인딩 버킷만 언마운트 시 정리한다.
    clearBucketData(buckets.unbound);
    buckets.unbound.enabledSnapshot = false;
    buckets.unbound.experimentsKnown = false;
  };
}

/**
 * 현재 활성 버킷의 사령관 상태·LRU 캐시·미리보기 포커스 상태를 동기적으로 비운다.
 * (`ServerStore.retain("commodore:state")`로 분리되어 일반 서버 전환에서는 호출하지 않는다.)
 */
export function resetCommodoreState(): void {
  const { bucket, server } = resolveBucket();
  clearBucketData(bucket);
  emitBucket(bucket, server);
}

function isMissingCommodoreError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as { readonly status?: unknown }).status;
  return status === 404 || error.message === "unknown_commodore";
}

/** 서버별 버킷에서만 사라진 사령관을 정리한다 — 전역 `removed`를 오염시키지 않아 복제 서버의 동일 UUID에 영향이 없다. */
const commodorePrunedListeners = new Set<(commodoreId: string, server: ServerStore | null) => void>();

/** 사령관이 제거되거나 재연결 목록에서 사라질 때 초안·첨부 등 연관 자원을 함께 정리할 수 있도록 알린다. */
export function subscribeCommodorePruned(
  listener: (commodoreId: string, server: ServerStore | null) => void,
): () => void {
  commodorePrunedListeners.add(listener);
  return () => { commodorePrunedListeners.delete(listener); };
}

function pruneMissingCommodoreInBucket(
  bucket: CommodoreStateBucket,
  server: ServerStore | null,
  commodoreId: string,
  emit = true,
): void {
  bucket.theaters.delete(commodoreId);
  bucket.loading.delete(commodoreId);
  bucket.reloadPending.delete(commodoreId);
  bucket.loadedSwitchEpoch.delete(commodoreId);
  bucket.memories.delete(commodoreId);
  bucket.memoryRequests.delete(commodoreId);
  dropAskDrafts(bucket, commodoreId);
  bucket.openAskMemo.delete(commodoreId);
  removeFromTranscriptLru(bucket, commodoreId);
  if (bucket.peekCommodore === commodoreId) bucket.peekCommodore = null;
  for (const listener of [...commodorePrunedListeners]) listener(commodoreId, server);
  if (emit) emitBucket(bucket, server);
}

function forgetCommodoreInBucket(
  bucket: CommodoreStateBucket,
  server: ServerStore | null,
  commodoreId: string,
  theaterIds: readonly string[] = [],
): void {
  pruneMissingCommodoreInBucket(bucket, server, commodoreId, false);
  if (!wasCommodoreRemoved(commodoreId)) publishCommodoreLifecycle({ op: "removed", commodoreId, theaterIds });
  emitBucket(bucket, server);
}

export function forgetCommodoreClient(commodoreId: string, theaterIds: readonly string[] = [], targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (server === getActiveServer()) forgetCommodoreInBucket(bucket, server, commodoreId, theaterIds);
  else pruneMissingCommodoreInBucket(bucket, server, commodoreId);
}

/** 그 서버로 보내는 요청. 응답을 기다리는 사이 화면이 옮겨 갈 수 있으니, 보내기 직전에 부른다. */
function api(server: ServerStore | null = getActiveServer()): ClientApiCapability | null {
  if (!installed) return null;
  return server === null || server === getActiveServer() ? installed.api : apiOfServer(server);
}

export function loadCommodore(commodoreId: string, force = false, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (!installed || !commodoreId || bucket.disposed || wasCommodoreRemoved(commodoreId) || !bucket.enabledSnapshot) return Promise.resolve();
  if (!canFetchForServer(server)) return Promise.resolve();
  if (!force && bucket.theaters.get(commodoreId)?.view) return Promise.resolve();
  const inflight = bucket.loading.get(commodoreId);
  if (inflight) {
    // 비행 중 force(사건·재연결)가 여럿 와도 겹쳐 쏘지 않고 끝난 뒤 1회만 다시 읽는다.
    if (force) bucket.reloadPending.add(commodoreId);
    return inflight;
  }
  let resolveFlight!: () => void;
  const request = new Promise<void>((resolve) => { resolveFlight = resolve; });
  // 동기/즉시 브로드캐스트 메아리(`change:"language"`)가 HTTP 호출 도중에 들어와도 비행 중임을 즉시 알 수 있게 먼저 등록한다.
  bucket.loading.set(commodoreId, request);
  void (async (): Promise<void> => {
    let nextForce = force;
    for (;;) {
      bucket.reloadPending.delete(commodoreId);
      if (bucket.disposed || wasCommodoreRemoved(commodoreId) || !bucket.enabledSnapshot || !canFetchForServer(server)) return;
      if (!nextForce && bucket.theaters.get(commodoreId)?.view) return;
      try {
        const startedSwitchEpoch = stateSwitchEpoch;
        const client = api(server);
        if (!client) return;
        const view = await post<CommodoreStateView>(client, "/commodore/state", withBucketLanguage(bucket, { commodoreId }));
        if (bucket.disposed || wasCommodoreRemoved(commodoreId)) return;
        bucket.loadedSwitchEpoch.set(commodoreId, startedSwitchEpoch);
        setTheaterInBucket(bucket, server, commodoreId, { view });
      } catch (error) {
        if (!bucket.disposed && isMissingCommodoreError(error)) {
          pruneMissingCommodoreInBucket(bucket, server, commodoreId, true);
        }
        return;
      }
      if (!bucket.reloadPending.has(commodoreId)) return;
      nextForce = true;
    }
  })().finally(() => {
    if (bucket.loading.get(commodoreId) === request) bucket.loading.delete(commodoreId);
    bucket.reloadPending.delete(commodoreId);
    resolveFlight();
  });
  return request;
}

export async function loadTranscript(commodoreId: string, options: { readonly older?: boolean; readonly reset?: boolean; readonly server?: ServerStore | null } = {}): Promise<void> {
  const { bucket, server } = resolveBucket(options.server);
  const client = api(server);
  if (!client || !commodoreId || bucket.disposed || wasCommodoreRemoved(commodoreId)) return;
  const current = bucket.theaters.get(commodoreId) ?? EMPTY;
  const before = options.older && !options.reset ? current.entries[0]?.seq : undefined;
  type Page = { readonly entries: readonly CommodoreTranscriptEntry[]; readonly admiral?: readonly CommodoreAdmiralLine[]; readonly hasMore: boolean; readonly clearedThrough: number };
  let page: Page;
  try {
    page = await post<Page>(
      client,
      "/commodore/transcript",
      withBucketLanguage(bucket, { commodoreId, limit: TRANSCRIPT_PAGE, ...(before !== undefined ? { before } : {}) }),
    );
  } catch (error) {
    if (bucket.disposed || isConnectionSwitchedError(error)) return;
    if (isMissingCommodoreError(error)) {
      pruneMissingCommodoreInBucket(bucket, server, commodoreId, true);
      return;
    }
    const code = error instanceof Error && /^[a-z0-9_]{1,64}$/.test(error.message) ? error.message : "failed";
    setTheaterInBucket(bucket, server, commodoreId, { transcriptLoaded: true, transcriptError: code });
    return;
  }
  if (bucket.disposed) return;
  if (page.clearedThrough < (bucket.theaters.get(commodoreId)?.clearedThrough ?? 0)) return;
  setTheaterInBucket(bucket, server, commodoreId, { clearedThrough: page.clearedThrough });
  const latest = bucket.theaters.get(commodoreId) ?? EMPTY;
  if (options.older && !options.reset) {
    const known = new Set(latest.entries.map((entry) => entry.seq));
    touchCommodoreTranscript(bucket, commodoreId);
    setTheaterInBucket(bucket, server, commodoreId, { entries: [...page.entries.filter((entry) => !known.has(entry.seq)), ...latest.entries], admiral: joinAdmiralLines(page.admiral ?? [], latest.admiral), hasMore: page.hasMore, transcriptLoaded: true, transcriptError: null });
    return;
  }
  const tail = latest.transcriptLoaded ? latest.entries.filter((entry) => entry.seq > (page.entries.at(-1)?.seq ?? -1)) : [];
  touchCommodoreTranscript(bucket, commodoreId);
  setTheaterInBucket(bucket, server, commodoreId, { entries: [...page.entries, ...tail], admiral: joinAdmiralLines(page.admiral ?? [], latest.transcriptLoaded ? latest.admiral.filter((line) => !(line.kind === "request" && line.earlier)) : []), hasMore: page.hasMore, transcriptLoaded: true, transcriptError: null, ...(options.reset ? { live: [] } : {}) });
}


/** 대화 중심 화면의 대화 렌더러 — Objective 대화와 같은 말풍선 화면(호스트 `ctx.chat.Conversation`). */
export function commodoreConversationRenderer(): ComponentType<AgentConversationProps> | null {
  return installed?.chat.Conversation ?? null;
}

// 발화자가 소유한 작전 구역만 클릭 시점에 다시 읽는다. 다른 서버로 전환됐으면 열지 않는다.
export function commodoreFileTarget(commodoreId: string): CommodoreFileTarget | undefined {
  const server = getActiveServer();
  if (!installed?.navigate || !server) return undefined;
  return {
    commodoreId,
    navigate: installed.navigate,
    theaters: () => getActiveServer() === server
      ? readCommodoreList(server).find(row => row.commodoreId === commodoreId)?.theaters ?? [] : [],
  };
}

/** 사령관의 말에 붙는 것. 콘솔의 사령관 대화와 사령관 퀵 입력이 함께 쓴다. */
export function commodoreMessageContent(commodoreId: string): NonNullable<AgentConversationProps["messageContent"]> {
  return ({ speaker }) => speaker.kind === "commodore" && speaker.commodoreId === commodoreId ? { fileTarget: commodoreFileTarget(commodoreId) } : undefined;
}

/** 사령관의 질문 카드 — 지휘관·구성원 그룹 대화의 결정 카드와 같은 컴포넌트(호스트 `ctx.chat.DecisionCard`). 설치 전이면 null. */
export function commodoreDecisionCardRenderer(): ComponentType<AgentDecisionCardProps> | null {
  return installed?.chat.DecisionCard ?? null;
}

/** 작업 탭 「목표」 섹션의 목록 렌더러(조립 `tasksList`). 없으면 목표 섹션이 서지 않는다. */
export function commodoreTasksList(): CommodoreTasksList | null {
  return installed?.tasksList ?? null;
}

/** 폰 「지휘관 세션」 탭의 본문과 확인 필요 수(호스트 `mobileSessions`). */
export function commodoreMobileSessions(): CommodoreMobileSessions | null {
  return installed?.mobileSessions ?? null;
}

/** 폰 사령관 세부의 호스트 동작(호스트 `mobileActions`). */
export function commodoreMobileActions(): CommodoreMobileActions | null {
  return installed?.mobileActions ?? null;
}

const EMPTY_VIEW_SNAPSHOT: TheaterCommodore = EMPTY;

export function readCommodore(commodoreId: string | null, server?: ServerStore | null): TheaterCommodore {
  if (!commodoreId) return EMPTY_VIEW_SNAPSHOT;
  return resolveBucket(server).bucket.theaters.get(commodoreId) ?? EMPTY_VIEW_SNAPSHOT;
}

/** 기록을 아직 못 받았거나 지난 시도가 실패했으면 다시 불러온다. 실패는 로딩을 끝내되 다음 열기에서 재시도한다. */
export function transcriptNeeded(commodoreId: string, server?: ServerStore | null): boolean {
  const current = readCommodore(commodoreId, server);
  return !current.transcriptLoaded || current.transcriptError !== null;
}

export function useCommodore(commodoreId: string | null): TheaterCommodore {
  const select = useCallback(
    (bucket: CommodoreStateBucket) => (commodoreId ? bucket.theaters.get(commodoreId) ?? EMPTY_VIEW_SNAPSHOT : EMPTY_VIEW_SNAPSHOT),
    [commodoreId],
  );
  return useCommodoreSelector(select);
}

/** 사령관의 상태만 읽는다. 대화 기록이나 흘러나오는 글이 바뀌어도 다시 그리지 않는다. */
export function useCommodoreView(commodoreId: string | null): TheaterCommodore["view"] {
  const select = useCallback(
    (bucket: CommodoreStateBucket) => (commodoreId ? bucket.theaters.get(commodoreId)?.view : undefined) ?? EMPTY_VIEW_SNAPSHOT.view,
    [commodoreId],
  );
  return useCommodoreSelector(select);
}

const RECORD_KEYS = ["view", "entries", "hasMore", "transcriptLoaded", "transcriptError", "clearedThrough", "clearedAt"] as const;

/** 상태와 확정된 기록을 읽는다. 흘러나오는 글로는 다시 그리지 않는다. */
export function useCommodoreRecord(commodoreId: string | null): Pick<TheaterCommodore, (typeof RECORD_KEYS)[number]> {
  const last = useRef(EMPTY_VIEW_SNAPSHOT);
  const select = useCallback((bucket: CommodoreStateBucket) => {
    const current = (commodoreId ? bucket.theaters.get(commodoreId) : undefined) ?? EMPTY_VIEW_SNAPSHOT;
    if (RECORD_KEYS.some((key) => current[key] !== last.current[key])) last.current = current;
    return last.current;
  }, [commodoreId]);
  return useCommodoreSelector(select);
}

/** 도는 턴의 계열. 턴이 아니면 null이다. */
export function useCommodoreStep(commodoreId: string | null): NonNullable<TheaterCommodore["view"]>["run"]["step"] | null {
  const select = useCallback((bucket: CommodoreStateBucket) => {
    const run = commodoreId ? bucket.theaters.get(commodoreId)?.view?.run : undefined;
    return run?.phase === "turn" ? run.step ?? null : null;
  }, [commodoreId]);
  return useCommodoreSelector(select);
}

/**
 * fleet-memory — 사령관만 쓰고 사람은 읽기만 하는 기억. 칸을 처음 열 때 읽고, 그 뒤로는 `memory` 사건과 재연결 때 다시 읽는다.
 * 읽는 중 사건이 또 오면 늦게 시작한 읽기만 반영한다.
 */
export interface CommodoreMemoryView {
  readonly entries: readonly MemoryEntry[];
  readonly loaded: boolean;
  readonly failed: boolean;
}

export type CommodoreMemoryConsolidationStatus =
  | "started"
  | "queued"
  | "already_running"
  | "no_candidates"
  | "unavailable";

export interface CommodoreMemoryConsolidationResult {
  readonly commodoreId: string;
  readonly status: CommodoreMemoryConsolidationStatus;
  readonly runId?: string | undefined;
  readonly reason?: string | undefined;
}

const EMPTY_MEMORY: CommodoreMemoryView = { entries: [], loaded: false, failed: false };
const EMPTY_MEMORY_MAP: Readonly<Record<string, CommodoreMemoryView>> = {};

export function loadCommodoreMemory(commodoreId: string, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  const client = api(server);
  if (!client || !commodoreId || bucket.disposed || wasCommodoreRemoved(commodoreId)) return Promise.resolve();
  if (!canFetchForServer(server)) return Promise.resolve();
  if (!bucket.memories.has(commodoreId)) bucket.memories.set(commodoreId, EMPTY_MEMORY);
  const ticket = (bucket.memoryRequests.get(commodoreId) ?? 0) + 1;
  bucket.memoryRequests.set(commodoreId, ticket);
  return post<{ readonly entries: readonly MemoryEntry[] }>(client, "/commodore/memory", withBucketLanguage(bucket, { commodoreId, dynamicBranches: true }))
    .then((page) => ({ entries: page.entries, loaded: true, failed: false }) as CommodoreMemoryView | null)
    .catch((error) => {
      if (bucket.disposed || isConnectionSwitchedError(error)) return null;
      if (isMissingCommodoreError(error)) {
        pruneMissingCommodoreInBucket(bucket, server, commodoreId, true);
        return null;
      }
      return { ...(bucket.memories.get(commodoreId) ?? EMPTY_MEMORY), loaded: true, failed: true };
    })
    .then((next) => {
      if (next === null || bucket.disposed || bucket.memoryRequests.get(commodoreId) !== ticket || !bucket.memories.has(commodoreId)) return;
      bucket.memories.set(commodoreId, next);
      emitBucket(bucket, server);
    });
}

const VALID_CONSOLIDATION_STATUSES = new Set<CommodoreMemoryConsolidationStatus>([
  "started",
  "queued",
  "already_running",
  "no_candidates",
  "unavailable",
]);

/** 기존 `POST /api/v1/commodore/memory/consolidate` 호출 — 유휴 시 1회 정리 요청, 미지원·후보 없으면 모델 호출 없이 응답을 반환한다. */
export async function consolidateCommodoreMemory(commodoreId: string, targetServer?: ServerStore | null): Promise<CommodoreMemoryConsolidationResult> {
  const { bucket, server } = resolveBucket(targetServer);
  const client = api(server);
  if (!client || !commodoreId || bucket.disposed || wasCommodoreRemoved(commodoreId) || !canFetchForServer(server)) {
    return { commodoreId, status: "unavailable", reason: "commodore_unavailable" };
  }
  try {
    const response = await post<{
      readonly commodoreId?: string;
      readonly status?: string;
      readonly runId?: string;
      readonly reason?: string;
    }>(client, "/commodore/memory/consolidate", withBucketLanguage(bucket, { commodoreId }));
    const rawStatus = response?.status as CommodoreMemoryConsolidationStatus | undefined;
    const status: CommodoreMemoryConsolidationStatus = rawStatus && VALID_CONSOLIDATION_STATUSES.has(rawStatus)
      ? rawStatus
      : "unavailable";
    if (status === "started") {
      void loadCommodoreMemory(commodoreId, server);
    }
    return {
      commodoreId: response?.commodoreId || commodoreId,
      status,
      ...(typeof response?.runId === "string" && response.runId ? { runId: response.runId } : {}),
      ...(typeof response?.reason === "string" && response.reason ? { reason: response.reason } : {}),
    };
  } catch (error) {
    if (isMissingCommodoreError(error)) {
      pruneMissingCommodoreInBucket(bucket, server, commodoreId, true);
    }
    const reason = error instanceof Error && error.message ? error.message : "memory_consolidation_unavailable";
    return { commodoreId, status: "unavailable", reason };
  }
}

export function readCommodoreMemory(commodoreId: string | null, server?: ServerStore | null): CommodoreMemoryView {
  if (!commodoreId) return EMPTY_MEMORY;
  return resolveBucket(server).bucket.memories.get(commodoreId) ?? EMPTY_MEMORY;
}

/** 기억 칸이 서는 동안 — 처음 서면 읽기를 건다. */
export function useCommodoreMemory(commodoreId: string | null): CommodoreMemoryView {
  const contextServer = useOptionalActiveServerStore();
  const serverKey = contextServer?.id ?? getActiveServer()?.id ?? "";
  useEffect(() => {
    if (!commodoreId) return;
    const { bucket } = resolveBucket(contextServer ?? undefined);
    if (!bucket.memories.get(commodoreId)?.loaded) void loadCommodoreMemory(commodoreId);
  }, [commodoreId, contextServer, serverKey]);
  const select = useCallback(
    (bucket: CommodoreStateBucket) => (commodoreId ? bucket.memories.get(commodoreId) ?? EMPTY_MEMORY : EMPTY_MEMORY),
    [commodoreId],
  );
  return useCommodoreSelector(select);
}

/** 여러 사령관의 `fleet-memory`를 통합 구독한다. `enabled`일 때 미로드 사령관만 읽기를 건다. */
export function useAllCommodoreMemories(
  commodoreIds: readonly string[],
  enabled = true,
): Readonly<Record<string, CommodoreMemoryView>> {
  const contextServer = useOptionalActiveServerStore();
  const serverKey = contextServer?.id ?? getActiveServer()?.id ?? "";
  const idsKey = commodoreIds.join("\0");
  const cacheRef = useRef<{
    readonly key: string;
    readonly value: Readonly<Record<string, CommodoreMemoryView>>;
  }>({ key: "", value: EMPTY_MEMORY_MAP });

  useEffect(() => {
    if (!enabled || commodoreIds.length === 0) return;
    const { bucket } = resolveBucket(contextServer ?? undefined);
    for (const id of commodoreIds) {
      if (!id) continue;
      if (!bucket.memories.get(id)?.loaded) void loadCommodoreMemory(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey가 commodoreIds 순서·구성을 대표한다.
  }, [enabled, idsKey, contextServer, serverKey]);

  const select = useCallback(
    (bucket: CommodoreStateBucket): Readonly<Record<string, CommodoreMemoryView>> => {
      if (commodoreIds.length === 0) return EMPTY_MEMORY_MAP;
      const prev = cacheRef.current;
      if (prev.key === idsKey) {
        let same = true;
        for (const id of commodoreIds) {
          const currentView = bucket.memories.get(id) ?? EMPTY_MEMORY;
          if (prev.value[id] !== currentView) {
            same = false;
            break;
          }
        }
        if (same) return prev.value;
      }
      const next: Record<string, CommodoreMemoryView> = {};
      for (const id of commodoreIds) {
        if (!id) continue;
        next[id] = bucket.memories.get(id) ?? EMPTY_MEMORY;
      }
      cacheRef.current = { key: idsKey, value: next };
      return next;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey가 commodoreIds 순서·구성을 대표한다.
    [idsKey],
  );
  return useCommodoreSelector(select);
}

/** 실험 기능 「자율 운영」을 읽었는가와 켜져 있는가 — Theater Inbox 섹션이 리액트 밖에서 읽는다(부수효과 없음). */
const EXPERIMENT_STATES = {
  unknown: { known: false, enabled: false },
  off: { known: true, enabled: false },
  on: { known: true, enabled: true },
} as const;
export function readCommodoreExperiment(): { readonly known: boolean; readonly enabled: boolean } {
  const { bucket } = resolveBucket();
  return !bucket.experimentsKnown ? EXPERIMENT_STATES.unknown : bucket.enabledSnapshot ? EXPERIMENT_STATES.on : EXPERIMENT_STATES.off;
}

const selectEnabledSnapshot = (bucket: CommodoreStateBucket): boolean => bucket.enabledSnapshot;
const selectExperimentsKnown = (bucket: CommodoreStateBucket): boolean => bucket.experimentsKnown;
const selectMobileTab = (bucket: CommodoreStateBucket): CommodoreMobileTab => bucket.mobileTab;

/** 실험 기능 「자율 운영」 — 꺼져 있으면 머리 글리프·메뉴가 서지 않고, Theater Inbox 의 사령관 섹션은 안내 한 줄만 남는다. */
export function useCommodoreEnabled(): boolean {
  return useCommodoreSelector(selectEnabledSnapshot);
}

export const commodoreDestinationShown = {
  subscribe: (listener: () => void) => subscribeCommodore(listener),
  get: (_commodoreId: string | null): boolean => {
    const { bucket } = resolveBucket();
    return !bucket.experimentsKnown || bucket.enabledSnapshot;
  },
};

/** 지도(캔버스) 영역의 가로 인셋 — 서랍이 지도를 넘지 않게 폭을 정한다. 모르는 호스트면 창 전체가 지도다. */
export function commodoreMapInsets(): { readonly left: number; readonly right: number } {
  return installed?.consoleState.getMapInsets?.() ?? { left: 0, right: 0 };
}

export function subscribeCommodoreMapInsets(listener: () => void): () => void {
  return installed?.consoleState.subscribeMapInsets?.(listener) ?? (() => undefined);
}

/** 별칭은 UUID 소유 상태다 — 없거나 지웠으면 null. 아직 상태를 읽지 않았으면 사령관 목록의 같은 UUID 행을 쓴다. */
export function commodoreOwnerAlias(commodoreId: string, server?: ServerStore | null): string | null {
  const view = resolveBucket(server).bucket.theaters.get(commodoreId)?.view;
  return view ? view.state.alias ?? null : readCommodoreList().find((row) => row.commodoreId === commodoreId)?.alias ?? null;
}

/** 사령관(UUID)의 이름 — 별칭, 없으면 「사령관」. Theater 에서 찾지 않는다. */
export function commodoreName(commodoreId: string, t: ReturnType<typeof getT>): string {
  return commodoreOwnerAlias(commodoreId) ?? t("commodore.name");
}

/** 이름만 바뀌어도 대화 상태 객체와 무관하게 표시를 갱신한다. */
export function useCommodoreName(commodoreId: string, t: ReturnType<typeof getT>): string {
  const select = useCallback(
    (bucket: CommodoreStateBucket) => {
      const view = bucket.theaters.get(commodoreId)?.view;
      const alias = view ? view.state.alias ?? null : readCommodoreList().find((row) => row.commodoreId === commodoreId)?.alias ?? null;
      return alias ?? t("commodore.name");
    },
    [commodoreId, t],
  );
  return useCommodoreSelector(select);
}

/* ── 폰 사령관 화면 ──────────────────────────────────────────────────── */

export const COMMODORE_ENTRY_ID = "commodore";

/** Theater Inbox 의 사령관 섹션 id(플러그인 로컬) — 정준 id 의 접두는 호스트가 붙인다. 섹션과 사이드바 줄이 같이 쓴다. */
export const COMMODORE_INBOX_SECTION_ID = "commodore";

export function setCommodoreMobileTab(tab: CommodoreMobileTab): void {
  const { bucket, server } = resolveBucket();
  if (bucket.mobileTab === tab) return;
  bucket.mobileTab = tab;
  emitBucket(bucket, server);
}

export function useCommodoreMobileTab(): CommodoreMobileTab {
  return useCommodoreSelector(selectMobileTab);
}

export function useCommodoreMobilePanelRequest(request: string | undefined, onOpen: () => void): void {
  useEffect(() => {
    const { bucket } = resolveBucket();
    if (!request || request !== bucket.mobilePanelRequest) return;
    bucket.mobilePanelRequest = null;
    onOpen();
  }, [request, onOpen]);
}

export function openCommodoreMobile(tab: CommodoreMobileTab, commodoreId: string | null, panel = false): void {
  setCommodoreMobileTab(tab);
  const { bucket } = resolveBucket();
  bucket.mobilePanelRequest = panel ? String(++bucket.mobilePanelSequence) : null;
  const target: Record<string, string> = commodoreId ? { commodoreId } : {};
  installed?.rail.open(COMMODORE_ENTRY_ID, {
    ...target,
    ...(bucket.mobilePanelRequest ? { commodorePanel: bucket.mobilePanelRequest } : {}),
  });
}

/* ── 사람의 행위 ─────────────────────────────────────────────────────── */

/**
 * 사령관 채팅이 답할 수 있는가 — 호스트가 사령관 세션과 같은 리졸버·실행 환경으로 읽기 전용 판정한다.
 * 「다시 확인」은 이 경로를 다시 부른다. 판정을 읽지 못하면 보내기를 막지 않는다(`ready`).
 */
export async function readCommodoreCliStatus(commodoreId: string, signal?: AbortSignal): Promise<ChatCliGateStatus> {
  const client = api();
  if (!client || !commodoreId) throw new Error("not_installed");
  const result = await post<{ readonly status?: unknown }>(client, "/commodore/cli-status", { commodoreId }, signal);
  return chatCliGateStatus(result);
}

async function writeView(commodoreId: string, path: string, body: Record<string, unknown>, targetServer?: ServerStore | null): Promise<CommodoreStateView & { readonly repeated?: boolean }> {
  const { bucket, server } = resolveBucket(targetServer);
  const client = api(server);
  if (!client || !commodoreId) throw new Error("not_installed");
  const view = await post<CommodoreStateView & { readonly repeated?: boolean }>(client, path, withBucketLanguage(bucket, { commodoreId, ...body }));
  if (bucket.disposed) return view;
  if (view && typeof view === "object" && "state" in view) setTheaterInBucket(bucket, server, commodoreId, { view });
  return view;
}

async function write(commodoreId: string, path: string, body: Record<string, unknown>, targetServer?: ServerStore | null): Promise<void> {
  await writeView(commodoreId, path, body, targetServer);
}

/**
 * 사령관 이름(UUID 소유 별칭)을 고친다 — 사이드바 별칭 편집과 같은 `/commodore/alias` 경로다. 응답 상태로 머리를 곧바로 고치고,
 * 사령관 목록(사이드바 줄)도 다시 읽는다. 길이는 별칭 한도로 자르고, 서버가 거부하면 이름은 그대로 남는다.
 */
export async function renameCommodore(commodoreId: string, alias: string): Promise<void> {
  const { server } = resolveBucket();
  await write(commodoreId, "/commodore/alias", { alias: clampCommodoreAlias(alias) });
  if (server === null || getActiveServer() === server) {
    await refreshCommodoreList(server).catch(() => undefined);
  }
}

/** 마켓플레이스 등록부·카탈로그 라우트 — 사령관 하나에 묶이지 않는 Console 전역 요청이다. */
export async function postCommodorePlugins<T>(path: string, body: Record<string, unknown>, server?: ServerStore | null): Promise<T> {
  const client = api(server);
  if (!client) throw new Error("not_installed");
  return post<T>(client, path, body);
}

export const saveCommodoreDescription = (commodoreId: string, text: string) => write(commodoreId, "/commodore/description", { text });
export const setCommodoreCoordinates = (theaterId: string, coordinates: { readonly model: string; readonly effort: string; readonly speed?: "standard" | "fast" | "ultrafast" } | null, server?: ServerStore | null) =>
  write(theaterId, "/commodore/coordinates", coordinates ? { model: coordinates.model, effort: coordinates.effort, ...(coordinates.speed !== undefined ? { speed: coordinates.speed } : {}) } : { model: null, effort: null }, server);
/** 사령관이 만드는 목표의 지휘관 — 모델·강도(·속도), 또는 null(「라우팅」). */
export const setCommodoreCommander = (theaterId: string, commander: { readonly model: string; readonly effort?: string; readonly speed?: "standard" | "fast" | "ultrafast" } | null) =>
  write(theaterId, "/commodore/commander", commander ? { model: commander.model, effort: commander.effort ?? null, ...(commander.speed !== undefined ? { speed: commander.speed } : {}) } : { model: null });
export const toggleCommodoreRoutine = (commodoreId: string, routineId: string, enabled: boolean, server?: ServerStore | null) => write(commodoreId, "/commodore/routine-toggle", { routineId, enabled }, server);
export const removeCommodoreRoutine = (commodoreId: string, routineId: string, server?: ServerStore | null) => write(commodoreId, "/commodore/routine-remove", { routineId }, server);
export function useCommodoreRecovery(id: string) {
  return useCommodoreSelector(bucket => bucket.recovery.get(id));
}

export function useCommodoreNeedsRetry(id: string | null): boolean {
  return useCommodoreSelector(bucket => {
    if (!id || bucket.recovery.has(id)) return false;
    const run = bucket.theaters.get(id)?.view?.run;
    return (run?.phase === "error" || run?.phase === "retrying") && !!run.failedMessage;
  });
}

// 같은 서버·사령관의 모든 화면에서 재시도와 건너뛰기를 한 번에 하나만 보낸다.
async function recoverCommodore(id: string, action: "retry" | "retry-new-session" | "skip-failed"): Promise<void> {
  const { bucket, server } = resolveBucket();
  if (bucket.recovery.has(id)) return;
  bucket.recovery.set(id, action === "skip-failed" ? "skip" : "retry");
  try {
    const request = write(id, `/commodore/${action}`, {});
    emitBucket(bucket, server);
    await request;
  } finally {
    bucket.recovery.delete(id);
    emitBucket(bucket, server);
  }
}

export const retryCommodore = (theaterId: string) => recoverCommodore(theaterId, "retry");
/** 막힌 세션만 새 세션으로 바꿔 지금 재시도한다 — 대화 전체(기록·설정)를 지우지 않는다. */
export const retryCommodoreNewSession = (theaterId: string) => recoverCommodore(theaterId, "retry-new-session");
/** 재시도를 기다리는 실패 메시지 한 건을 건너뛴다 — 기록에 사유를 남기고 뒤의 대기 메시지로 이어 간다. */
export const skipCommodoreFailed = (theaterId: string) => recoverCommodore(theaterId, "skip-failed");
export const stopCommodore = (commodoreId: string, server?: ServerStore | null) => write(commodoreId, "/commodore/stop", {}, server);
export const clearCommodore = (theaterId: string) => write(theaterId, "/commodore/clear", { confirm: true });

function dropAskDrafts(bucket: CommodoreStateBucket, commodoreId: string, askId?: string) {
  const drafts = bucket.askDrafts.get(commodoreId);
  if (!drafts) return;
  for (const [id, draft] of drafts) {
    if (askId !== undefined && askId !== id) continue;
    draft.dispose(askId !== undefined);
    drafts.delete(id);
  }
  if (!drafts.size) bucket.askDrafts.delete(commodoreId);
}

/** 같은 연결·사령관 안에서도 질문마다 따로 보관한다. 접힌 채 끝난 질문도 상태 수신 시 정리한다. */
export function commodoreAskDraft(commodoreId: string, ask: CommodoreAsk, targetServer?: ServerStore | null): AskDraft {
  const { bucket, server } = resolveBucket(targetServer);
  const askId = ask.id;
  let drafts = bucket.askDrafts.get(commodoreId);
  if (!drafts) {
    drafts = new Map();
    bucket.askDrafts.set(commodoreId, drafts);
  }
  let draft = drafts.get(askId);
  if (!draft) {
    draft = createAskDraft(server?.id, commodoreId, ask);
    drafts.set(askId, draft);
  }
  return draft;
}

/** 이미 끝났거나 사라진 질문의 거절 — 화면이 낡았다는 뜻이라 상태를 한 번 다시 읽는다. */
const STALE_ASK_CODES: ReadonlySet<string> = new Set(["ask_withdrawn", "ask_already_answered", "unknown_ask"]);

/**
 * 사령관의 질문에 답한다 — 모든 질문의 답을 한 번에. 결과 상태로 화면을 바로 고치고(질문이 끝나 카드가 내려간다), 거절은 코드를 던진다.
 * 질문이 이미 끝났다는 거절이면 그 보내기 한 번에 상태를 한 번 다시 읽어 카드·줄을 걷는다(다시 읽기는 거절을 되풀이하지 않는다).
 * 다른 곳에서 먼저 같은 답을 보냈으면 서버는 되풀이(`repeated`)로 받는다 — 늦은 쪽도 이미 처리됐음을 알도록 같은 코드를 던진다.
 */
export async function answerCommodoreAsk(theaterId: string, askId: string, answers: readonly { readonly questionId: string; readonly selectedOptionIds: readonly string[]; readonly text: string }[], targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  let repeated = false;
  try {
    repeated = (await writeView(theaterId, "/commodore/ask/answer", { askId, answers }, server))?.repeated === true;
  } catch (error) {
    if (error instanceof Error && STALE_ASK_CODES.has(error.message)) {
      dropAskDrafts(bucket, theaterId, askId);
      if (isServerLive(server)) void loadCommodore(theaterId, true, server).catch(() => undefined);
    }
    throw error;
  }
  dropAskDrafts(bucket, theaterId, askId);
  if (repeated) throw new Error("ask_already_answered");
}

export function uploadCommodoreAttachment(file: Blob): Promise<{ readonly id: string }> {
  if (!installed) return Promise.reject(new Error("not_installed"));
  return uploadComposerAttachment(file, (path, init) => installed!.api.fetch(path, init));
}
export function discardCommodoreAttachment(id: string): Promise<void> {
  if (!installed) return Promise.reject(new Error("not_installed"));
  return discardComposerAttachment(id, (path, init) => installed!.api.fetch(path, init));
}

export interface CommodoreMessageReceipt {
  readonly entryId: string;
  readonly at: number;
}

/** 태스크포스는 설치 플러그인의 표시 이름도 사용한다. 사령관·제독 요청은 프로토콜 좌표만 보낸다. */
export type CommodoreOutgoingReference = string | (Exclude<CommodoreMessageReferenceInput, string> & { readonly label?: string });

/** 송신용 참조에서 표시 전용 필드(`label` 등)를 떼고 엄격한 프로토콜 좌표만 남긴다. */
export function toWireCommodoreReferences(
  references?: readonly CommodoreOutgoingReference[],
): readonly CommodoreMessageReferenceInput[] | undefined {
  if (!references || references.length === 0) return undefined;
  return references.map((reference): CommodoreMessageReferenceInput => {
    if (typeof reference === "string") return reference;
    if (reference.kind === "peerObjective") return { kind: reference.kind, id: reference.id, commodoreId: reference.commodoreId };
    if (reference.kind === "tool") return { kind: "tool", id: reference.id };
    if (reference.kind === "tab" && reference.sourceDocumentId) {
      return { kind: "tab", id: reference.id, sourceDocumentId: reference.sourceDocumentId };
    }
    return { kind: reference.kind, id: reference.id };
  });
}

/** 본문의 표식 순서를 지킨다. 서버가 소속·실재·도구 가용성을 전송 시 검증한다. */
export async function messageCommodore(
  commodoreId: string,
  text: string,
  attachmentIds?: readonly string[],
  references?: readonly CommodoreOutgoingReference[],
  options?: { readonly threadObjectiveId?: string; readonly clientSendId?: string; readonly delivery?: MessageDelivery | undefined; readonly server?: ServerStore | null },
): Promise<CommodoreMessageReceipt | undefined> {
  const { bucket, server } = resolveBucket(options?.server);
  const client = api(server);
  if (!client || !commodoreId) throw new Error("not_installed");
  const wireReferences = toWireCommodoreReferences(references);
  const body = withBucketLanguage(bucket, {
    commodoreId,
    text,
    ...(attachmentIds?.length ? { attachmentIds } : {}),
    ...(wireReferences?.length ? { references: wireReferences } : {}),
    ...(options?.threadObjectiveId ? { threadObjectiveId: options.threadObjectiveId } : {}),
  });
  type Response = { readonly commodoreId?: string; readonly entry?: CommodoreTranscriptEntry } & NonNullable<SendReceipt["result"]>;
  const result = options?.delivery
    ? await options.delivery.post<Response>("/commodore/message", body, options.clientSendId)
    : await post<Response>(client, "/commodore/message", body, undefined, options?.clientSendId);
  if (bucket.disposed) return;
  if (result?.position) {
    const { seq, at } = result.position;
    if (Number.isSafeInteger(seq) && seq > 0 && Number.isSafeInteger(at) && at >= 0) return { entryId: `c${seq}`, at };
  }
  if (result?.commodoreId !== commodoreId) return;
  const entry = result.entry;
  if (entry?.kind !== "message" || !Number.isSafeInteger(entry.seq) || entry.seq <= 0 || !Number.isSafeInteger(entry.at) || entry.at < 0) return;
  const current = bucket.theaters.get(commodoreId);
  if (current?.transcriptLoaded && !current.entries.some((candidate) => candidate.seq === entry.seq)) {
    noteSentBubbleEcho(options?.clientSendId, `c${entry.seq}`);
    setTheaterInBucket(bucket, server, commodoreId, { entries: [...current.entries, entry].slice(-MAX_HELD_ENTRIES) });
  }
  // 스트림이 먼저 도착했거나 대화를 아직 열지 않았어도 이 요청의 접수 결과만 돌려준다.
  return { entryId: `c${entry.seq}`, at: entry.at };
}

/* ── 보드에서 세는 것 ────────────────────────────────────────────────── */

const NO_ASKS: readonly CommodoreAsk[] = [];
/**
 * 사령관이 사람에게 물어 아직 답을 기다리는 질문 — 물은 순서. 「내 결정」 줄·레일 배지·확인 필요·사령관 얼굴 배지·폰 칩 배지·질문 카드가
 * 모두 이 하나를 읽는다. 읽지 않은 Theater 는 없다. 같은 상태면 같은 배열을 돌려준다(스냅샷).
 */
export function openAsks(commodoreId: string | null, server?: ServerStore | null): readonly CommodoreAsk[] {
  if (!commodoreId) return NO_ASKS;
  const { bucket } = resolveBucket(server);
  const source = bucket.theaters.get(commodoreId)?.view?.state.asks;
  const hit = bucket.openAskMemo.get(commodoreId);
  if (hit && hit.source === source) return hit.open;
  const open = source?.some((ask) => !ask.settled) ? source.filter((ask) => !ask.settled) : NO_ASKS;
  bucket.openAskMemo.set(commodoreId, { source, open });
  return open;
}

/* ── 폰 화면이 읽는 콘솔 사실 ───────────────────────────────────────── */

/** 실험 기능 켜짐을 아는가 — 전역 설정을 읽기 전이면 「꺼짐」 화면 대신 불러오는 중으로 둔다. */
export function useCommodoreExperimentKnown(): boolean {
  return useCommodoreSelector(selectExperimentsKnown);
}

function readOnline(): boolean {
  return (installed?.consoleState.getConnection?.() ?? "live") === "live";
}

/** 콘솔 이벤트 스트림이 살아 있는가 — 끊기면 폰 사령관 화면의 입력·토글·저장을 잠근다(채팅과 같음). */
export function useCommodoreOnline(): boolean {
  return useSyncExternalStore((listener) => installed?.consoleState.subscribe(listener) ?? (() => undefined), readOnline, readOnline);
}

/**
 * 사령관·지휘관 좌표의 선택지 — Console의 모델 로스터. 사령관 세션은 `agent`(Agent SDK), 사령관이 만드는
 * 목표의 지휘관은 `launch`(Agent CLI) 대상이다. Settings › Model catalog에서 모델을 켜고 끄면(다른 탭·기기 포함) 다시 그린다.
 * 마운트가 로스터 읽기를 시작하고(렌더 밖), 아직이면 null이다.
 */
const fetchRoster = {
  agent: (server: ServerStore) => fetchModelRoster("agent", server),
  launch: (server: ServerStore) => fetchModelRoster("launch", server),
};
export function useCommodoreRoster(target: ModelRosterTarget): ModelRoster | null {
  const other = useOtherServer();
  const own = useModelRoster(installed?.models, target);
  const theirs = useOtherServerValue(other, fetchRoster[target]);
  return other ? theirs : own;
}

