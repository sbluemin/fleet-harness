import type { ExecutionClientDeps } from "../../deps.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createConversationStream } from "../../../shared/conversation/stream.js";
import { type ConversationParticipant, type ConversationPreview, type ConversationSpeaker, type GroupTimelineEntry, type GroupTimelineSnapshot, type ObjectiveClusterConversation } from "../../../shared/conversation/types.js";
import type { ObjectiveClusterSource } from "../../../../objectives/shared/objective-clusters.js";
import { isObjectiveBoardSettled, subscribeObjective } from "../../../../objectives/client/objectives-state.js";
import type { ObjectiveRecord } from "../../../../../core/client/src/integration/types.js";
import { subscribeLiveConsoleReconnect } from "../../../../../core/client/src/integration/objective-records-sse.js";
import { isServerLive, isServerWatched, liveServers } from "../../../../../core/client/src/runtime/server-watch.js";
import { getServerConsoleState, getState, ownObjectiveRuntime, subscribe as subscribeConsole, subscribeServerConsoleState } from "../../../../../core/client/src/integration/store.js";
import { useConsoleState } from "../../../../../core/client/src/hooks/use-store.js";
import { useT } from "../../../../../core/client/src/i18n/index.js";
import { isServerBootAuthorized } from "../../../../../core/client/src/runtime/server-boot.js";
import { useOptionalActiveServerStore } from "../../../../../core/client/src/runtime/screen-context.js";
import { getActiveServer, requestServer, subscribeActiveServer } from "../../../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, isNoActiveConnectionError, type ServerStore } from "../../../../../core/client/src/runtime/server-store.js";
import { registerConnectionSwitchReset } from "../../../../../core/client/src/runtime/store-classification.js";
import { getAgentState, subscribe as subscribeAgent } from "../store.js";
import { readChatJournalEvent, type AgentChatContext } from "./chat-events.js";
import { createChatSocketSession, readLiveChatJournalEvent } from "./chat-store.js";
import { composeGroupTimeline, EMPTY_CONVERSATION_JOURNAL, reduceConversationJournal, type ConversationJournal } from "./group-timeline.js";
import { commodoreDisplayName } from "./group/speaker-mark.js";

const EMPTY_CLUSTERS: ReturnType<ObjectiveClusterSource["get"]> = [];
const emptyClusterSource: ObjectiveClusterSource = { get: () => EMPTY_CLUSTERS, subscribe: () => () => {} };
const GroupClusterContext = createContext<ObjectiveClusterSource>(emptyClusterSource);
/** 조합 루트가 기존 SDK 원천을 주입한다. 실행 기능은 플러그인 레지스트리를 읽지 않는다. */
export const GroupClusterProvider = GroupClusterContext.Provider;
export function useGroupClusters() {
  const source = useContext(GroupClusterContext);
  return useSyncExternalStore(source.subscribe, source.get, source.get);
}

/**
 * 같은 원천을 훅 밖의 소비자에게도 건넨다 — 대화 중심 화면의 본문 렌더러와 「구성원」 탭 등록은 렌더 함수·모듈 수준에서
 * 「이 Objective 이 목표 대화의 뿌리(지휘관)인가」를 고른다. 조합 루트가 Provider 에 넘기는 것과 같은 원천을 한 번 묶는다.
 */
let boundClusterSource: ObjectiveClusterSource = emptyClusterSource;
export function bindGroupClusterSource(source: ObjectiveClusterSource): void {
  boundClusterSource = source;
}
/** 목표 대화(보드)의 뿌리인가 — 구성원이 아직 없어도 지휘관이면 참이다. */
export function isGroupConversationRoot(objectiveId: string): boolean {
  return boundClusterSource.get().some((cluster) => cluster.conversation?.objectiveId === objectiveId);
}
export function subscribeGroupClusters(listener: () => void): () => void {
  return boundClusterSource.subscribe(listener);
}

/** 이 Objective 의 대화가 그룹 대화로 서는가 — 목표 대화의 뿌리이거나 구성원을 가진 루트다(데스크톱 가운데 칸과 같은 판정). */
export function hasGroupConversation(objectiveId: string): boolean {
  return isGroupConversationRoot(objectiveId) || getState().nestedObjectiveRecords.some((objectiveRecord) => objectiveRecord.parentObjectiveId === objectiveId);
}

function subscribeGroupConversation(listener: () => void): () => void {
  const disposeClusters = subscribeGroupClusters(listener);
  const disposeConsole = subscribeConsole(listener);
  return () => { disposeClusters(); disposeConsole(); };
}

export type GroupConversationStatus = "group" | "single" | "unknown";

/**
 * 이 Objective의 본문이 그룹 대화인지(`"group"`), 1:1 대화인지(`"single"`), 아직 판정 전인지(`"unknown"`) 돌려준다.
 * 첫 방문 서버에서 `/objectives/state` 첫 응답이 닿기 전에는 `"unknown"`으로 돌려,
 * 판정 전 1:1 `AgentChatView` 소켓을 먼저 열었다가 그룹 대화로 바뀌며 소켓을 두 번 여는 경합을 막는다.
 */
export function groupConversationStatus(
  objectiveRecord: Pick<ObjectiveRecord, "id" | "commodoreId" | "parentObjectiveId">,
  hasNested = false,
): GroupConversationStatus {
  if (objectiveRecord.parentObjectiveId) return "single";
  if (hasNested || hasGroupConversation(objectiveRecord.id)) return "group";
  if (!isObjectiveBoardSettled(objectiveRecord.commodoreId)) return "unknown";
  return "single";
}

function subscribeGroupConversationStatus(listener: () => void): () => void {
  const disposeGroup = subscribeGroupConversation(listener);
  const disposeObjectives = subscribeObjective(listener);
  return () => { disposeGroup(); disposeObjectives(); };
}

export function useGroupConversationStatus(
  objectiveRecord: Pick<ObjectiveRecord, "id" | "commodoreId" | "parentObjectiveId">,
  hasNested = false,
): GroupConversationStatus {
  const read = () => groupConversationStatus(objectiveRecord, hasNested);
  return useSyncExternalStore(subscribeGroupConversationStatus, read, read);
}

/**
 * 모바일 Objective 화면이 이 루트를 그룹 대화로 세우는가 — 살아 있는 채팅 루트이며, 그룹 대화가 서는 대화다.
 * 채팅 본문(`MobileGroupConversation` 을 고르는 자리)과 아래 소켓 수명이 같은 판정을 읽는다.
 */
export function showsMobileGroupConversation(objectiveId: string): boolean {
  if (getAgentState().sessions[objectiveId]?.chatActive !== true) return false;
  const objectiveRecord = getState().objectiveRecords.find((candidate) => candidate.id === objectiveId);
  return !!objectiveRecord && hasGroupConversation(objectiveId);
}

/**
 * `history`는 휴면 참여자의 저장된 지난 대화를 한 번 읽은 상태다(읽기 전용 투영, 재개 없음). live 소켓이 서면
 * 그 스냅숏이 통째로 갈아 끼운다. `trimmed`는 비활성 유예 만료로 꼬리만 남긴 상태이며 재진입 시 전체 원장을 다시 채운다.
 */
type Held = {
  /** 이 대화가 사는 머신. */
  server: ServerStore | null;
  root: string;
  generation: string | undefined;
  journal: ConversationJournal;
  staging: ConversationJournal;
  loading: boolean;
  available: boolean;
  trimmed?: boolean;
  socket?: ReturnType<typeof createChatSocketSession>;
  history: "idle" | "loading" | "done" | "failed";
  historyAbort?: AbortController;
};
const held = new Map<string, Held>();
/**
 * 그룹 화면이 실제로 본 활성 루트들. 구독이 모두 내려가 유예가 지나면 수요에서 빼 소켓을 닫고 원장 꼬리만 남긴다 —
 * 기동 직후 채팅이 살아 있는 Objective 전부에 소켓·저널 재생을 한꺼번에 걸거나, 떠난 대화의 소켓을 영구 고정하지 않는다.
 */
const demanded = new Set<string>();
const activeSubscribers = new Map<string, number>();
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
const leaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** 화면이 잠시 언마운트됐다 돌아올 때 재연결 깜빡임을 막는 비활성 소켓 유지 유예(ms). */
export const INACTIVE_GROUP_SOCKET_GRACE_MS = 2_500;
/** 훅 없이 명령형으로 요청(`demandGroupTimeline`)했을 때의 최대 임대 시간(ms). */
const DEMAND_LEASE_MS = 3_000;
/** 비활성 루트에서 사이드바 미리보기와 재진입 첫 프레임(빈 화면 0)용으로 남길 참여자별 꼬리 엔트리 상한. */
const INACTIVE_TAIL_ENTRIES = 24;

let resync: (() => void) | null = null;
const HISTORY_PATH = (objectiveId: string) => `/api/v1/agent/sessions/${encodeURIComponent(objectiveId)}/chat-history`;

function clearRootTimers(rootId: string): void {
  const idle = idleTimers.get(rootId);
  if (idle !== undefined) { clearTimeout(idle); idleTimers.delete(rootId); }
  const lease = leaseTimers.get(rootId);
  if (lease !== undefined) { clearTimeout(lease); leaseTimers.delete(rootId); }
}

function clearAllTimers(): void {
  for (const timer of idleTimers.values()) clearTimeout(timer);
  idleTimers.clear();
  for (const timer of leaseTimers.values()) clearTimeout(timer);
  leaseTimers.clear();
}

function trimInactiveJournal(journal: ConversationJournal): ConversationJournal {
  if (journal.entries.length <= INACTIVE_TAIL_ENTRIES && journal.queue.length === 0 && journal.queueSeen.size === 0) {
    return journal;
  }
  const entries = journal.entries.length > INACTIVE_TAIL_ENTRIES
    ? journal.entries.slice(-INACTIVE_TAIL_ENTRIES)
    : journal.entries;
  return {
    ...journal,
    entries,
    draftId: null,
    queue: [],
    queueSeen: new Map(),
  };
}

function expireInactiveRoot(rootId: string): void {
  clearRootTimers(rootId);
  if ((activeSubscribers.get(rootId) ?? 0) > 0) return;
  demanded.delete(rootId);
  let changed = false;
  for (const record of held.values()) {
    if (record.root !== rootId) continue;
    if (record.socket) {
      record.socket.dispose();
      record.socket = undefined;
      changed = true;
    }
    if (record.available) { record.available = false; changed = true; }
    stopHistory(record);
    if (record.loading) { record.loading = false; changed = true; }
    if (record.staging !== EMPTY_CONVERSATION_JOURNAL) {
      record.staging = EMPTY_CONVERSATION_JOURNAL;
      changed = true;
    }
    const trimmed = trimInactiveJournal(record.journal);
    if (trimmed !== record.journal) {
      record.journal = trimmed;
      record.trimmed = true;
      if (record.history === "done") record.history = "idle";
      changed = true;
    }
  }
  if (changed) notify();
}

function acquireGroupTimelineRoot(rootId: string): void {
  clearRootTimers(rootId);
  activeSubscribers.set(rootId, (activeSubscribers.get(rootId) ?? 0) + 1);
  if (!demanded.has(rootId)) {
    demanded.add(rootId);
    resync?.();
  }
}

function releaseGroupTimelineRoot(rootId: string): void {
  const count = (activeSubscribers.get(rootId) ?? 0) - 1;
  if (count > 0) {
    activeSubscribers.set(rootId, count);
    return;
  }
  activeSubscribers.delete(rootId);
  if (!demanded.has(rootId) || leaseTimers.has(rootId)) return;
  const existing = idleTimers.get(rootId);
  if (existing !== undefined) clearTimeout(existing);
  idleTimers.set(rootId, setTimeout(() => expireInactiveRoot(rootId), INACTIVE_GROUP_SOCKET_GRACE_MS));
}

/**
 * 활성 서버 전환 시 `(다)` 미분리 스토어의 이전 서버 소켓·이력·수요를 동기적으로 비운다.
 * 마운트된 React 훅(`activeSubscribers`)의 참조 수는 유지해 전환 완료 뒤 새 활성 서버(또는 복귀 서버)에서
 * `subscribeActiveServer`가 현재 보이는 루트를 다시 demand할 수 있게 한다.
 */
function resetGroupTimelineForConnectionSwitch(): void {
  // 지켜보는 머신의 대화는 화면이 옮겨 가도 이어진다.
  const kept = new Set<string>();
  for (const [id, record] of held) {
    if (record.server && isServerWatched(record.server)) { kept.add(record.root); continue; }
    record.socket?.dispose();
    stopHistory(record);
    held.delete(id);
  }
  for (const rootId of new Set([...demanded, ...idleTimers.keys(), ...leaseTimers.keys()])) {
    if (kept.has(rootId)) continue;
    demanded.delete(rootId);
    clearRootTimers(rootId);
  }
  notify();
}

/** 테스트·전체 정돈용 초기화 — 마운트 구독 참조 수까지 모두 비운다. */
export function resetGroupTimelineStore(): void {
  clearAllTimers();
  for (const record of held.values()) {
    record.socket?.dispose();
    stopHistory(record);
  }
  held.clear();
  demanded.clear();
  activeSubscribers.clear();
  notify();
}

registerConnectionSwitchReset("execution:group-timeline", resetGroupTimelineForConnectionSwitch);

/** 서버가 트랜스크립트에서 투영한 지난 대화. 응답 줄은 소켓 저널과 같은 모양이라 같은 해석기를 지난다. */
async function fetchHistory(objectiveId: string, signal: AbortSignal, targetStore: ServerStore | null): Promise<ConversationJournal | null> {
  const response = await requestServer(HISTORY_PATH(objectiveId), { signal }, targetStore);
  if (!response.ok) return null;
  const payload = await response.json() as { readonly entries?: unknown; readonly truncated?: unknown };
  if (!Array.isArray(payload.entries)) return null;
  let journal = EMPTY_CONVERSATION_JOURNAL;
  for (const entry of payload.entries) {
    const row = readChatJournalEvent(JSON.stringify(entry));
    if (row) journal = reduceConversationJournal(journal, row, objectiveId);
  }
  return payload.truncated === true ? { ...journal, truncated: true } : journal;
}

function stopHistory(record: Held): void {
  record.historyAbort?.abort();
  record.historyAbort = undefined;
  if (record.history === "loading") { record.history = "idle"; record.loading = false; }
}
const listeners = new Set<() => void>();
let revision = 0;
const notify = () => { revision++; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getRevision = () => revision;

/**
 * execution 설치 수명이 소유한다. UI 구독자 수·선택 그룹·패널 접힘은 연결 수명에 참여하지 않는다.
 * 소켓과 휴면 이력은 대화 중심 화면이 서 있고 그 화면이 루트를 본 뒤에만 연다(`demanded`). 판정은 호스트가 주입한 `conversation.isActive()`이고,
 * 그 subscribe가 레이아웃을 깨운다. 능력이 없는 호스트는 대화 중심 화면으로 본다.
 * 대화 중심 화면이 활성화된 동안만 그룹 루트의 참여자 몫을 연다 — 열린 대화의
 * 주인은 호스트가 실은 `conversation.subjectObjectiveId()` 이고, 목록 홈에서는 null 이라 아무것도 열지 않는다.
 */
export function installGroupTimeline(ctx: {
  readonly experiments: Pick<ExecutionClientDeps["experiments"], "read" | "subscribe">;
  readonly conversation?: Pick<NonNullable<ExecutionClientDeps["conversation"]>, "isActive" | "subscribe" | "subjectObjectiveId">;
}): () => void {
  let disposed = false;
  const sync = () => {
    if (disposed) return;
    const live = liveServers().map((server) => {
      const state = server && server !== getActiveServer() ? getServerConsoleState(server) : getState();
      return { server, state, sessions: getAgentState(server).sessions, runtime: ownObjectiveRuntime(server) };
    });
    const all = live.flatMap(({ server, state, sessions, runtime }) =>
      [...state.objectiveRecords, ...state.nestedObjectiveRecords].map((objectiveRecord) => ({ objectiveRecord, server, session: sessions[objectiveRecord.id], runtime: runtime[objectiveRecord.id] })));
    const roots = new Set(live.flatMap(({ state }) => state.objectiveRecords.map((objectiveRecord) => objectiveRecord.id)));
    const sessions = new Map(all.map(({ objectiveRecord, session }) => [objectiveRecord.id, session]));
    const layout = ctx.conversation ? ctx.conversation.isActive() : true;
    const subject = layout ? null : ctx.conversation?.subjectObjectiveId?.() ?? null;
    const mobileRoot = subject !== null && showsMobileGroupConversation(subject) ? subject : null;
    const enabledFor = (rootId: string) => layout || rootId === mobileRoot;
    for (const [id, record] of held) {
      if (!roots.has(record.root)) { record.socket?.dispose(); stopHistory(record); held.delete(id); continue; }
      const enabled = enabledFor(record.root) && demanded.has(record.root);
      if (!sessions.has(id) || !enabled) stopHistory(record);
      if (!enabled || sessions.get(id)?.chatActive !== true) {
        record.socket?.dispose(); record.socket = undefined; record.available = false;
        if (record.history !== "loading") record.loading = false;
      }
    }
    for (const { objectiveRecord, server: originStore, session, runtime } of all) {
      let record = held.get(objectiveRecord.id);
      const root = objectiveRecord.parentObjectiveId ?? objectiveRecord.id;
      // 휴면에서 읽은 지난 대화는 새 세대의 live 스냅숏이 닿을 때까지 그대로 보인다(재개 순간 빈 화면으로 깜빡이지 않게).
      let carried: ConversationJournal | undefined;
      if (record && session?.generation !== record.generation && session?.chatActive === true) {
        record.socket?.dispose(); stopHistory(record);
        if (record.history === "done") carried = record.journal;
        held.delete(objectiveRecord.id); record = undefined;
      }
      if (!record) {
        record = { server: originStore, root, generation: session?.generation, journal: carried ?? EMPTY_CONVERSATION_JOURNAL, staging: EMPTY_CONVERSATION_JOURNAL, loading: false, available: false, history: "idle" };
        held.set(objectiveRecord.id, record);
      }
      record.root = root;
      record.server = originStore;
      const enabled = enabledFor(root);
      // 휴면 참여자: 저장된 트랜스크립트를 한 번 읽는다. ticket·재개·소켓 없이 파일 읽기 라우트만 부른다.
      // 이 페이지에서 이미 live로 읽은 온전한 원장이 있으면 보존하고, 비활성 정리로 꼬리만 남은 상태(`trimmed`)면 다시 채운다.
      if (enabled && demanded.has(root) && runtime?.lifecycle === "dormant" && !record.socket && record.history === "idle" && (record.journal.entries.length === 0 || record.trimmed === true)) {
        const pending = record;
        const abort = new AbortController();
        pending.history = "loading"; pending.historyAbort = abort; pending.loading = true;
        void fetchHistory(objectiveRecord.id, abort.signal, originStore).then(
          (journal) => ({ kind: "ok" as const, journal }),
          (error: unknown) => ({ kind: isConnectionSwitchedError(error) || isNoActiveConnectionError(error) ? "switched" as const : "error" as const, journal: null }),
        ).then((outcome) => {
          // 그새 live 소켓이 섰거나 대화 화면을 떠났거나 서버가 바뀌었다면 이 응답을 버린다 — 늦은 이력이 live 스냅숏이나 새 서버를 덮지 않는다.
          if (disposed || abort.signal.aborted || held.get(objectiveRecord.id) !== pending || pending.historyAbort !== abort || !isServerLive(originStore)) return;
          pending.historyAbort = undefined; pending.loading = false;
          if (outcome.kind === "switched") { pending.history = "idle"; notify(); return; }
          if (outcome.journal) { pending.journal = outcome.journal; pending.trimmed = false; pending.history = "done"; } else pending.history = "failed";
          notify();
        });
      }
      if (!enabled || !demanded.has(root) || session?.chatActive !== true || record.socket) continue;
      stopHistory(record);
      const current = record;
      current.loading = true;
      const stream = createConversationStream<NonNullable<ReturnType<typeof readChatJournalEvent>>>({
        delta: (row) => row.event.kind === "text-delta" ? { key: objectiveRecord.id, text: row.event.text } : null,
        withText: (row, text) => ({ ...row, event: { kind: "text-delta", text } }),
        apply: (events) => {
          if (held.get(objectiveRecord.id) !== current) return;
          let changed = false;
          for (const row of events) {
            if (row.event.kind === "snapshot-end") { current.journal = current.staging; current.loading = false; current.trimmed = false; changed = true; continue; }
            const before = current.staging;
            current.staging = reduceConversationJournal(current.staging, row, objectiveRecord.id);
            if (row.event.kind === "replay-start" && row.seq > 1) current.staging = { ...current.staging, truncated: true };
            if (!current.loading || row.event.kind === "cleared") {
              current.journal = current.staging;
              changed ||= before !== current.staging;
            }
          }
          if (changed && !disposed) notify();
        },
      });
      const socket = createChatSocketSession({
        objectiveId: objectiveRecord.id,
        serverStore: originStore,
        onConnection: (connection) => {
          if (disposed || held.get(objectiveRecord.id) !== current) return;
          current.available = connection === "open";
          if (connection === "open") { stream.flush(); current.staging = EMPTY_CONVERSATION_JOURNAL; current.loading = true; }
          else if (connection === "lost") current.loading = false;
          notify();
        },
        onEvent: (raw) => {
          if (disposed || held.get(objectiveRecord.id) !== current) return;
          const row = readLiveChatJournalEvent(raw);
          if (!row) return;
          stream.push(row);
        },
      });
      current.socket = { ...socket, dispose: () => { stream.dispose(); socket.dispose(); } };
      socket.start();
    }
    notify();
  };
  const offActiveServer = subscribeActiveServer((store) => {
    if (disposed || !store || !isServerBootAuthorized(store)) return;
    for (const [rootId, count] of activeSubscribers) {
      if (count > 0) demanded.add(rootId);
    }
    sync();
  }, { immediate: false });
  const followed = new Map<ServerStore, () => void>();
  const offLive = subscribeLiveConsoleReconnect((store) => {
    if (!followed.has(store)) followed.set(store, subscribeServerConsoleState(store, () => { if (store !== getActiveServer() && isServerWatched(store)) sync(); }));
    if (store !== getActiveServer()) sync();
  });
  const cleanups = [offLive, () => { for (const off of followed.values()) off(); }, subscribeConsole(sync), subscribeAgent(sync), subscribeGroupClusters(sync), ctx.conversation ? ctx.conversation.subscribe(sync) : ctx.experiments.subscribe(sync), offActiveServer];
  resync = sync;
  sync();
  return () => {
    disposed = true;
    for (const off of cleanups) off();
    clearAllTimers();
    for (const record of held.values()) { record.socket?.dispose(); stopHistory(record); }
    held.clear();
    // 활성 구독자가 붙어 있는 루트의 수요만 보존한다 — 레일 목록 변화로 설치가 다시 돌아도 같은 루트를 보는 화면은 이어받되,
    // 구독자가 없는 옛 수요는 남기지 않는다.
    for (const rootId of [...demanded]) {
      if ((activeSubscribers.get(rootId) ?? 0) === 0) demanded.delete(rootId);
    }
    if (resync === sync) resync = null;
    notify();
  };
}

function snapshot(rootObjectiveId: string | null, board: ObjectiveClusterConversation | undefined, commanderName: string): GroupTimelineSnapshot {
  const server = (rootObjectiveId !== null && held.get(rootObjectiveId)?.server) || getActiveServer();
  const state = server && server !== getActiveServer() ? getServerConsoleState(server) : getState();
  const objectiveRecords = [...state.objectiveRecords, ...state.nestedObjectiveRecords];
  const root = objectiveRecords.find((objectiveRecord) => objectiveRecord.id === rootObjectiveId);
  const runtime = ownObjectiveRuntime(server);
  const roster = (board?.members ?? []).map((speaker): Pick<ConversationParticipant, "speaker"> => ({ speaker }));
  const byMember = new Map(roster.flatMap((member) => member.speaker.objectiveId ? [[member.speaker.objectiveId, member] as const] : []));
  const current = objectiveRecords.filter((objectiveRecord) => objectiveRecord.id === rootObjectiveId || objectiveRecord.parentObjectiveId === rootObjectiveId);
  const participants: ConversationParticipant[] = current.map((objectiveRecord) => {
    const listed = byMember.get(objectiveRecord.id);
    const speaker: ConversationSpeaker = listed?.speaker ?? { kind: objectiveRecord.id === rootObjectiveId ? (board ? "commander" : "objectiveRecord") : "member", name: objectiveRecord.id === rootObjectiveId && board ? commanderName : objectiveRecord.title, objectiveId: objectiveRecord.id };
    const observed = runtime[objectiveRecord.id];
    return { speaker, activity: observed?.lifecycle === "live" ? observed.activity : observed?.lifecycle === "dormant" ? "ended" : "unknown" };
  });
  // 아직 기동하지 않은 명부도 표식은 보인다. 실행 상태를 꾸며내지 않는다.
  for (const member of roster) if (!participants.some(({ speaker }) => speaker.objectiveId === member.speaker.objectiveId)) participants.push({ ...member, activity: "unknown" });
  const journals = new Map<string, ConversationJournal>();
  const unavailable: string[] = [];
  let loading = false;
  for (const [index, participant] of participants.entries()) {
    const id = participant.speaker.objectiveId;
    if (!id) continue;
    const record = held.get(id);
    if (record?.root === rootObjectiveId) { journals.set(id, record.journal); loading ||= record.loading; }
    // 열린 턴은 원장만 안다 — 말이 아직 없는 새 턴도 턴 접기가 지난 턴의 답을 다시 접지 않도록 그대로 싣는다.
    const openTurn = record?.root === rootObjectiveId ? record.journal.turn : null;
    if (openTurn) participants[index] = { ...participant, turn: openTurn };
    // 휴면 참여자의 지난 대화를 읽었으면 읽을 수 있는 원장이다. 비활성 정리 뒤 라이브 재연결 중인 순간은 불가 안내를 깜빡이지 않는다.
    const readable = record?.available === true
      || (record?.loading === true && record?.trimmed === true && Boolean(record?.socket))
      || (record?.history === "done" && runtime[id]?.lifecycle === "dormant");
    if (!readable) unavailable.push(id);
  }
  // 제거된 구성원의 이미 관측한 말은 부모가 살아 있는 동안 보존한다. 재로드 후 없는 원장은 복원했다고 주장하지 않는다.
  const historical: ConversationParticipant[] = [];
  for (const event of board?.events ?? []) if (event.kind === "member-left" && event.speaker.objectiveId && !participants.some(({ speaker }) => speaker.objectiveId === event.speaker.objectiveId)) {
    const record = held.get(event.speaker.objectiveId);
    if (record?.root === rootObjectiveId) journals.set(event.speaker.objectiveId, record.journal);
    historical.push({ speaker: event.speaker, activity: "ended" });
  }
  const composed = composeGroupTimeline({ rootObjectiveId, participants: [...participants, ...historical], journals, board, loading, unavailableObjectiveIds: unavailable });
  // 보드가 실은 사령관 별칭 — 사령관 발화자의 역할 이름(「Commodore」)을 별칭으로 읽는다. 별칭이 이미 있거나
  // 보드가 없으면(플러그인 대화) 그대로 둔다. 바뀌지 않은 줄은 같은 객체를 돌려줘 말풍선 메모를 지킨다.
  // 말풍선 머리·보드 행위 줄·진행 줄·미리보기가 같은 이름을 쓴다.
  const renamed = renameCommodoreSpeakers(composed, board?.commodoreAlias ?? null);
  const renamedParticipants = participants.map((participant) => {
    const speaker = renameCommodoreSpeaker(participant.speaker, board?.commodoreAlias ?? null);
    return speaker === participant.speaker ? participant : { ...participant, speaker };
  });
  return { ...renamed, participants: renamedParticipants, working: renamed.working, ...(root || board ? {} : { loading: false }) };
}

/** 사령관 발화자 하나를 별칭으로 읽는다 — 역할 이름이 아니면(별칭이 이미 있으면) 그대로 둔다. */
function renameCommodoreSpeaker(speaker: ConversationSpeaker, alias: string | null): ConversationSpeaker {
  if (!alias || speaker.kind !== "commodore") return speaker;
  const name = commodoreDisplayName(speaker.name, alias);
  return name === speaker.name ? speaker : { ...speaker, name };
}

/** 스냅샷 안의 사령관 발화자를 모두 별칭으로 읽는다. 별칭이 없으면 스냅샷을 그대로 돌려준다. */
function renameCommodoreSpeakers(snapshot: GroupTimelineSnapshot, alias: string | null): GroupTimelineSnapshot {
  if (!alias) return snapshot;
  const speaker = (candidate: ConversationSpeaker): ConversationSpeaker => renameCommodoreSpeaker(candidate, alias);
  const entry = (item: GroupTimelineEntry): GroupTimelineEntry => {
    switch (item.kind) {
      case "message": {
        const nextSpeaker = speaker(item.speaker);
        const nextRecipient = item.recipient ? speaker(item.recipient) : item.recipient;
        return nextSpeaker === item.speaker && nextRecipient === item.recipient ? item : { ...item, speaker: nextSpeaker, ...(nextRecipient ? { recipient: nextRecipient } : {}) };
      }
      case "delegation": {
        const sender = speaker(item.sender);
        const recipients = item.recipients.map(speaker);
        return sender === item.sender && recipients.every((recipient, index) => recipient === item.recipients[index]) ? item : { ...item, sender, recipients };
      }
      case "plugin-notice": {
        const recipient = speaker(item.recipient);
        return recipient === item.recipient ? item : { ...item, recipient };
      }
      case "member-joined":
      case "member-left":
      case "board-action":
      case "session-error": {
        const nextSpeaker = speaker(item.speaker);
        return nextSpeaker === item.speaker ? item : { ...item, speaker: nextSpeaker };
      }
      default: return item;
    }
  };
  const entries = snapshot.entries.map(entry);
  const working = snapshot.working.map(speaker);
  const preview = snapshot.preview?.speaker ? { ...snapshot.preview, speaker: speaker(snapshot.preview.speaker) } : snapshot.preview;
  return { ...snapshot, entries, working, preview };
}

/**
 * 지정한 루트 Objective의 그룹 대화 원장(라이브 소켓·휴면 이력)을 한시 임대로 수요에 등록한다.
 * 활성 훅 구독이 이어받지 않으면 임대 만료 후 자동으로 정리돼 소켓이 영구 고정되지 않는다.
 */
export function demandGroupTimeline(rootObjectiveId: string): void {
  if (!rootObjectiveId) return;
  const idle = idleTimers.get(rootObjectiveId);
  if (idle !== undefined) { clearTimeout(idle); idleTimers.delete(rootObjectiveId); }
  const prevLease = leaseTimers.get(rootObjectiveId);
  if (prevLease !== undefined) clearTimeout(prevLease);
  leaseTimers.set(rootObjectiveId, setTimeout(() => {
    leaseTimers.delete(rootObjectiveId);
    if ((activeSubscribers.get(rootObjectiveId) ?? 0) === 0) expireInactiveRoot(rootObjectiveId);
  }, DEMAND_LEASE_MS));
  if (!demanded.has(rootObjectiveId)) {
    demanded.add(rootObjectiveId);
    resync?.();
  }
}

export function useGroupTimeline(rootObjectiveId: string | null): GroupTimelineSnapshot {
  const t = useT();
  const activeServer = useOptionalActiveServerStore();
  const tick = useSyncExternalStore(subscribe, getRevision, getRevision);
  const state = useConsoleState();
  const clusters = useGroupClusters();
  // 이 루트를 실제로 보는 동안에만 구독 참조 수를 잡고, 언마운트 뒤 유예가 지나면 비활성 소켓·원장을 정리한다.
  useEffect(() => {
    if (!rootObjectiveId) return;
    acquireGroupTimelineRoot(rootObjectiveId);
    return () => releaseGroupTimelineRoot(rootObjectiveId);
  }, [rootObjectiveId, activeServer]);
  return useMemo(() => snapshot(rootObjectiveId, clusters.find((cluster) => cluster.conversation?.objectiveId === rootObjectiveId)?.conversation, t("cluster.picker.coordinator")), [rootObjectiveId, clusters, state, tick, t]);
}

/** 여러 활성 루트 Objective의 실시간 그룹 대화 타임라인을 한꺼번에 투영한다(더 월드 전역 채팅·말풍선용). */
export function useGroupTimelines(rootObjectiveIds: readonly string[]): ReadonlyMap<string, GroupTimelineSnapshot> {
  const t = useT();
  const activeServer = useOptionalActiveServerStore();
  const tick = useSyncExternalStore(subscribe, getRevision, getRevision);
  const state = useConsoleState();
  const clusters = useGroupClusters();
  const idKey = rootObjectiveIds.join(",");
  useEffect(() => {
    const acquired: string[] = [];
    const seen = new Set<string>();
    for (const rootId of rootObjectiveIds) {
      if (!rootId || seen.has(rootId)) continue;
      seen.add(rootId);
      acquired.push(rootId);
      acquireGroupTimelineRoot(rootId);
    }
    return () => {
      for (const rootId of acquired) releaseGroupTimelineRoot(rootId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idKey가 rootObjectiveIds 변경을 대표한다.
  }, [idKey, activeServer]);
  return useMemo(() => {
    const map = new Map<string, GroupTimelineSnapshot>();
    const boards = new Map(clusters.flatMap((cluster) => cluster.conversation ? [[cluster.conversation.objectiveId, cluster.conversation] as const] : []));
    const coordinatorLabel = t("cluster.picker.coordinator");
    for (const rootId of rootObjectiveIds) {
      if (!rootId) continue;
      map.set(rootId, snapshot(rootId, boards.get(rootId), coordinatorLabel));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idKey가 rootObjectiveIds 변경을 대표한다.
  }, [idKey, clusters, state, tick, t]);
}

/**
 * 한 루트 대화 참여자들의 지금 문맥 창(컨텍스트 레일의 재료). 참여자의 원장 소켓은 이 루트를 본 화면이 있을 때만 열리므로 읽는 쪽이
 * 수요를 건다 — 소켓은 그룹 대화와 같은 것을 나눠 쓴다. 측정이 없는 참여자는 `null`이다.
 */
export function useParticipantContexts(rootObjectiveId: string | null): ReadonlyMap<string, AgentChatContext | null> {
  const activeServer = useOptionalActiveServerStore();
  useEffect(() => {
    if (!rootObjectiveId) return;
    acquireGroupTimelineRoot(rootObjectiveId);
    return () => releaseGroupTimelineRoot(rootObjectiveId);
  }, [rootObjectiveId, activeServer]);
  // 흘러나오는 글로는 문맥이 바뀌지 않는다. 값이 그대로면 같은 Map을 줘 글자마다 레일을 다시 그리지 않는다.
  const last = useRef<ReadonlyMap<string, AgentChatContext | null>>(new Map());
  const read = useCallback(() => {
    const contexts = new Map<string, AgentChatContext | null>();
    if (rootObjectiveId) for (const [id, record] of held) if (record.root === rootObjectiveId) contexts.set(id, record.journal.context);
    const same = contexts.size === last.current.size
      && [...contexts].every(([id, context]) => last.current.has(id) && last.current.get(id) === context);
    if (!same) last.current = contexts;
    return last.current;
  }, [rootObjectiveId]);
  return useSyncExternalStore(subscribe, read, read);
}

export function useConversationPreviews(): Readonly<Record<string, ConversationPreview>> {
  const t = useT();
  const tick = useSyncExternalStore(subscribe, getRevision, getRevision);
  const state = useConsoleState();
  const clusters = useGroupClusters();
  return useMemo(() => {
    const boards = new Map(clusters.flatMap((cluster) => cluster.conversation ? [[cluster.conversation.objectiveId, cluster.conversation] as const] : []));
    const ids = new Set([...state.objectiveRecords.map((objectiveRecord) => objectiveRecord.id), ...boards.keys()]);
    const previews: Record<string, ConversationPreview> = {};
    for (const id of ids) { const preview = snapshot(id, boards.get(id), t("cluster.picker.coordinator")).preview; if (preview) previews[id] = preview; }
    return previews;
  }, [state, clusters, tick, t]);
}
