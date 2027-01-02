import { captureConversationDraft, restoreConversationDraft, readConversationDraft, saveConversationDraft } from "../../commodore/client/conversation-draft.js";
import { useCallback, useSyncExternalStore } from "react";
import type { KeyValueStore, SubscribableKeyValueStore } from "../../../core/client/src/runtime/screen-storage.js";
import { getOptionalScreenStorage } from "../../../core/client/src/runtime/screen-runtime.js";
import { type DeliveryDraft, DeliveryDismissed, DeliveryReturned, messageDelivery } from "../../execution/client/composer-primitives/message-delivery.js";
import { fleetLeadOf, getFleetLead, subscribeFleetLead, useFleetLead } from "../../../core/client/src/runtime/fleet.js";
import { createServerBucket } from "../../../core/client/src/runtime/server-bucket.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import type { CommandBoardCardItem, CommandBoardColumnId, CommandBoardPendingDispatch } from "./command-board-data.js";
import type { CommodoreMessageReceipt } from "../../commodore/client/commodore-state.js";
import type { CommodoreReferenceValue } from "../../commodore/client/commodore-reference-input.js";
import type { DecisionPacketResume } from "../../objectives/client/decision-packet.js";
import { setContextFlyout } from "../../workbench/client/conversation/context-rail/store.js";

/**
 * 플로우(Command Board) 클라이언트 상태 — 제독의 갈래와 ⌘B, 검색, 우측 컨텍스트 레일 딥링크가 함께 여닫는다.
 * 모든 사령관의 목표를 4열(시작 전 · 진행 중 · 검토 대기 · 완료)과 3종 보기(보드 · 사령관별 · 검토 대기함)로 보여 준다.
 * 플로우는 제독 채팅창 안에 선다. `open`은 채팅창이 대화 대신 플로우를 보이는지이고, 창을 띄우고 거두는 일은
 * `bindFlowWindow`로 묶인 쪽이 맡는다.
 *
 * - 플로우는 함대에 하나다. `open`·`selectedCommodores` 등은 어느 대화를 열었든 대표의 `ServerStore.retain("flow:command-board")`에 보존한다.
 * - 카드에 쓰던 글(`getQuickDraft`)만 그 사령관이 사는 머신에 둔다. 그 머신의 대화와 같은 초안이고, 거기로 보낸다.
 * - `viewMode`는 기기 선호라 `storage.device`에 옛 키 이름 그대로 저장한다.
 */

export type CommandBoardViewMode = "unified" | "commodore" | "triage";

export const COMMAND_BOARD_RETAIN_KEY = "flow:command-board";
const VIEW_MODE_KEY = "fleet-console.commandBoard.viewMode";

function readDeviceStorage(): SubscribableKeyValueStore | null {
  return getOptionalScreenStorage()?.device ?? null;
}

function readViewModeFromStorage(device: KeyValueStore | null): CommandBoardViewMode {
  try {
    const stored = device?.get(VIEW_MODE_KEY) ?? null;
    return stored === "unified" || stored === "commodore" || stored === "triage" ? stored : "unified";
  } catch {
    return "unified";
  }
}

function writeSavedViewMode(mode: CommandBoardViewMode): void {
  try {
    readDeviceStorage()?.set(VIEW_MODE_KEY, mode);
  } catch {
    // 저장이 막혀도 이번 세션의 선택은 유지한다.
  }
}

interface ReviewOrigin extends DecisionPacketResume {
  readonly mode: "list" | "packet";
  readonly commodoreId: string;
  readonly askId: string;
  /** 검토 대기함에서 골랐다. 보드의 카드에서 골랐으면 보기를 바꾸지 않는다. */
  readonly triage: boolean;
  readonly nonce: number;
}

/** 플로우가 서는 제독 채팅창. 모바일 배치처럼 묶인 창이 없으면 상태만 바뀐다. */
export interface FlowWindow {
  /** 창을 띄울 수 있는가. 서버와 이어질 수 없는 동안에는 띄우지 않는다. */
  canShow(): boolean;
  /** 창이 채팅으로 떠 있는가. */
  isShown(): boolean;
  /** 창을 띄운다. 이미 떠 있으면 그대로 둔다. */
  show(): void;
  close(): void;
}

let flowWindow: FlowWindow | null = null;

export function bindFlowWindow(next: FlowWindow): () => void {
  flowWindow = next;
  return () => { if (flowWindow === next) flowWindow = null; };
}

export interface CommandBoardStoreState {
  readonly firstRequest: { commodoreId: string; name: string; text: string; receipt: CommodoreMessageReceipt | undefined } | null;
  readonly instructions: ReadonlyMap<string, { acceptedAt: number; receipt: CommodoreMessageReceipt | undefined }>;
  readonly moves: ReadonlyMap<string, CommandBoardPendingDispatch>;
  readonly open: boolean;
  readonly viewMode: CommandBoardViewMode;
  readonly selectedCommodores: ReadonlySet<string>;
  /** 구성원이 0명인 태스크포스처럼 명시적으로 빈 사령관 범위를 열어 둔 상태. */
  readonly emptyCommodoreScope: boolean;
  readonly onlyAttention: boolean;
  readonly onlyDue: boolean;
  readonly onlyOverdue: boolean;
  readonly searchQuery: string;
  readonly searchOpen: boolean;
  readonly collapsedLanes: ReadonlySet<string>;
  readonly expandedDone: ReadonlySet<string>;
  readonly selectedCardId: string | null;
  readonly resumeReview: ReviewOrigin | null;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_BOARD_CONDITIONS = {
  emptyCommodoreScope: false,
  onlyAttention: false,
  onlyDue: false,
  onlyOverdue: false,
  searchQuery: "",
  searchOpen: false,
};

let loadedFromDevice: SubscribableKeyValueStore | null = readDeviceStorage();
let deviceViewMode: CommandBoardViewMode = readViewModeFromStorage(loadedFromDevice);

function hydrateDeviceViewModeIfNeeded(): void {
  const device = readDeviceStorage();
  if (!device || device === loadedFromDevice) return;
  loadedFromDevice = device;
  deviceViewMode = readViewModeFromStorage(device);
}

/** 빠른 지시와 공용 상세 입력은 서버별·목표별 같은 초안을 사용한다. */
export function cardDraftKey(commodoreId: string, objectiveId: string): string {
  return `card:${encodeURIComponent(commodoreId)}:${encodeURIComponent(objectiveId)}`;
}

export interface ConversationOpenRequest {
  readonly decisionsOnly: boolean;
}

// 접거나 시트를 나가도 각각 읽던 자리를 유지한다. 스크롤은 렌더링을 일으키지 않는다.
// 목표 흐름 줄은 처음 열 때 펼쳐 둔다. 사람이 접거나 대화 서랍을 열면 그 값을 같은 서버 세션 동안 유지한다.
function createConversationDrawer() {
  let current = { open: false, seen: false, decisionsOnly: false, expanded: EMPTY_SET, flowOpen: true };
  const subscribers = new Set<() => void>();
  const update = (patch: Partial<typeof current>) => {
    current = { ...current, ...patch };
    for (const notify of subscribers) notify();
  };
  return {
    scroll: { conversation: null as number | null, decisions: 0 },
    read: () => current,
    subscribe: (notify: () => void) => {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    // 목표 흐름 줄과 대화 서랍은 하나만 열린다: 대화를 열면 흐름이 접히고, 흐름을 펼치면 대화가 닫힌다.
    setOpen: (open: boolean, request?: ConversationOpenRequest) =>
      update(open ? { open, decisionsOnly: request?.decisionsOnly ?? current.decisionsOnly, seen: true, flowOpen: false } : { open }),
    setFlowOpen: (flowOpen: boolean) => update(flowOpen ? { flowOpen, open: false } : { flowOpen }),
    setDecisionsOnly: (decisionsOnly: boolean) => update({ decisionsOnly }),
    toggleDecision(id: string) {
      const expanded = new Set(current.expanded);
      if (!expanded.delete(id)) expanded.add(id);
      update({ expanded });
    },
  };
}

// 타이핑은 해당 트레이만 구독한다. 보드 전체 스냅샷이나 기기 저장소에는 넣지 않는다.
function createQuickDraft(key: string, server: ServerStore | null) {
  const delivery = messageDelivery(server, key);
  delivery?.onRecovered((seq, at) => recordCardInstruction(key, { entryId: `c${seq}`, at }, server));
  let current: CommodoreReferenceValue & { sending: boolean } = { ...readConversationDraft(server, key), sending: false };
  const subscribers = new Set<() => void>();
  const update = (next: typeof current) => {
    if (current.text !== next.text || current.references !== next.references) saveConversationDraft(server, key, next);
    current = next;
    for (const notify of subscribers) notify();
  };
  server?.conversations?.onReset(() => update({ text: "", references: [], sending: false }));
  return {
    read: () => current,
    subscribe: (notify: () => void) => {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    drawer: createConversationDrawer(),
    editor: {
      read: () => captureConversationDraft(current),
      write: (draft: DeliveryDraft) => update({ ...current, ...restoreConversationDraft(draft) }),
    },
    edit: (value: string | CommodoreReferenceValue) => update({
      ...current, ...(typeof value === "string" ? { text: value, references: [] } : value),
    }),
    async send(dispatch: (value: CommodoreReferenceValue) => Promise<void>, preset?: string) {
      if (current.sending || delivery?.busy) return false;
      const sent = current;
      const parked = delivery?.begin(preset === undefined ? captureConversationDraft(sent) : { text: preset }, preset !== undefined);
      const next = { ...(preset !== undefined ? sent : parked ? restoreConversationDraft(parked) : { text: "", references: [] }), sending: true };
      update(next);
      try {
        await dispatch({ text: (preset ?? sent.text).trim(), references: preset === undefined ? sent.references : [] });
      } catch (error) {
        if (error instanceof DeliveryReturned && !current.text) {
          update({ text: preset ?? sent.text, references: preset === undefined ? sent.references : [], sending: false });
          throw error;
        }
        const restore = preset === undefined && !(error instanceof DeliveryDismissed);
        if (restore && (current !== next || parked)) delivery?.keepRejected(captureConversationDraft(sent));
        update({ ...(restore && !parked && current === next ? sent : current), sending: false });
        throw error;
      }
      // 같은 문장을 다시 입력해도 다른 편집이다. 즉시 전송 칩은 입력 중인 문장을 소비하지 않는다.
      const unchanged = current === next && !parked;
      update({ ...current, sending: false });
      return unchanged;
    },
  };
}

export function getQuickDraft(key: string, server: ServerStore | null) {
  const drafts = commandBoardBucket.of(server).quickDrafts;
  let draft = drafts.get(key);
  if (!draft) {
    draft = createQuickDraft(key, server);
    drafts.set(key, draft);
  }
  return draft;
}

/** 새 목표를 쓰는 두 자리. 글과 고른 것이 서로 섞이지 않는다. */
export type GoalDraftPlace = "create" | "add";
export interface GoalDraft {
  readonly commodoreId: string;
  readonly intent: "register" | "run" | null;
  readonly text: string;
}

export interface SentGoal {
  readonly commodoreId: string;
  readonly receipt: CommodoreMessageReceipt | undefined;
  readonly text: string;
  readonly intent: GoalDraft["intent"];
}

interface CommandBoardBucket {
  readonly server: ServerStore | null;
  /** 플로우가 화면에서 내려가도 남는, 아직 보내지 않은 새 목표. 화면을 다시 그리지 않는다. */
  readonly goalDrafts: Map<GoalDraftPlace, GoalDraft>;
  /** 대화의 입력창에서 막 보낸 새 목표. 플로우가 서면 한 번 알리고 비운다. */
  sentGoal: SentGoal | null;
  readonly quickDrafts: Map<string, ReturnType<typeof createQuickDraft>>;
  firstRequest: CommandBoardStoreState["firstRequest"];
  instructions: CommandBoardStoreState["instructions"];
  moves: CommandBoardStoreState["moves"];
  open: boolean;
  selectedCommodores: ReadonlySet<string>;
  emptyCommodoreScope: boolean;
  onlyAttention: boolean;
  onlyDue: boolean;
  onlyOverdue: boolean;
  searchQuery: string;
  searchOpen: boolean;
  collapsedLanes: ReadonlySet<string>;
  expandedDone: ReadonlySet<string>;
  selectedCardId: string | null;
  /** 플로우로 새로 연 창이다. 그대로 닫으면 대화가 아니라 창이 닫힌다. */
  direct: boolean;
  resumeReview: ReviewOrigin | null;
  unifiedOnEntry: boolean;
  /** 좁은 창에서 마지막으로 보던 열. 화면을 다시 그리지 않는다. */
  column: CommandBoardColumnId | null;
  suspendedForWorld: boolean;
  /** 함대 전체로 여는 동안 비켜 둔 조건. */
  keptConditions: BoardConditions | null;
  /** 한 사령관의 목표만 보려고 걸어 둔 조건. 사람이 바꾸지 않았으면 다음에 그냥 열 때 걷는다. */
  narrowed: BoardConditions | null;
  snapshot: CommandBoardStoreState;
}

export function readGoalDraft(place: GoalDraftPlace, server: ServerStore | null): GoalDraft | null {
  return resolveBucket(server).goalDrafts.get(place) ?? null;
}

/** 빈 글은 남기지 않는다. */
export function saveGoalDraft(place: GoalDraftPlace, draft: GoalDraft | null, server: ServerStore | null): void {
  const { goalDrafts } = resolveBucket(server);
  if (draft?.text.trim()) goalDrafts.set(place, draft);
  else goalDrafts.delete(place);
}

/** 새 목표를 보내고 플로우로 돌아간다. 그 목표가 설 열부터 보이고, 가리던 사령관 조건은 걷는다. */
export function showSentGoal(sent: SentGoal, server: ServerStore | null): void {
  const bucket = resolveBucket(server);
  bucket.sentGoal = sent;
  bucket.column = sent.intent === "run" ? "active" : "fresh";
  if (bucket.server !== getFleetLead()) return;
  updateBucket(bucket, { selectedCardId: null, resumeReview: null });
  setCommandBoardViewMode("unified");
  openCommandBoard({ clearCommodoreFilter: bucket.emptyCommodoreScope || (bucket.selectedCommodores.size > 0 && !bucket.selectedCommodores.has(sent.commodoreId)) });
}

export function takeSentGoal(server: ServerStore | null): SentGoal | null {
  const bucket = resolveBucket(server);
  const { sentGoal } = bucket;
  bucket.sentGoal = null;
  return sentGoal;
}

interface CommandBoardBucketPatch {
  firstRequest?: CommandBoardStoreState["firstRequest"];
  instructions?: CommandBoardStoreState["instructions"];
  moves?: CommandBoardStoreState["moves"];
  open?: boolean;
  selectedCommodores?: ReadonlySet<string>;
  emptyCommodoreScope?: boolean;
  onlyAttention?: boolean;
  onlyDue?: boolean;
  onlyOverdue?: boolean;
  searchQuery?: string;
  searchOpen?: boolean;
  collapsedLanes?: ReadonlySet<string>;
  expandedDone?: ReadonlySet<string>;
  selectedCardId?: string | null;
  resumeReview?: ReviewOrigin | null;
}

function makeSnapshot(
  bucket: Omit<CommandBoardBucket, "server" | "quickDrafts" | "goalDrafts" | "sentGoal" | "direct" | "column" | "suspendedForWorld" | "keptConditions" | "narrowed" | "snapshot">,
): CommandBoardStoreState {
  return {
    firstRequest: bucket.firstRequest,
    instructions: bucket.instructions,
    moves: bucket.moves,
    open: bucket.open,
    viewMode: bucket.unifiedOnEntry ? "unified" : deviceViewMode,
    selectedCommodores: bucket.selectedCommodores,
    emptyCommodoreScope: bucket.emptyCommodoreScope,
    onlyAttention: bucket.onlyAttention,
    onlyDue: bucket.onlyDue,
    onlyOverdue: bucket.onlyOverdue,
    searchQuery: bucket.searchQuery,
    searchOpen: bucket.searchOpen,
    collapsedLanes: bucket.collapsedLanes,
    expandedDone: bucket.expandedDone,
    selectedCardId: bucket.selectedCardId,
    resumeReview: bucket.resumeReview,
  };
}

function createBucket(server: ServerStore | null): CommandBoardBucket {
  const base = {
    unifiedOnEntry: false,
    firstRequest: null,
    instructions: new Map<string, { acceptedAt: number; receipt: CommodoreMessageReceipt | undefined }>(),
    moves: new Map<string, CommandBoardPendingDispatch>(),
    open: false,
    selectedCommodores: EMPTY_SET,
    ...EMPTY_BOARD_CONDITIONS,
    collapsedLanes: EMPTY_SET,
    expandedDone: EMPTY_SET,
    selectedCardId: null as string | null,
    direct: false,
    resumeReview: null,
  };
  return {
    server,
    ...base,
    quickDrafts: new Map(),
    goalDrafts: new Map(),
    sentGoal: null,
    suspendedForWorld: false,
    column: null,
    keptConditions: null,
    narrowed: null,
    snapshot: makeSnapshot(base),
  };
}

function resetBucketFields(bucket: CommandBoardBucket): void {
  bucket.unifiedOnEntry = false;
  bucket.quickDrafts.clear();
  bucket.goalDrafts.clear();
  bucket.sentGoal = null;
  bucket.firstRequest = null;
  bucket.instructions = new Map();
  bucket.moves = new Map();
  bucket.open = false;
  bucket.selectedCommodores = EMPTY_SET;
  bucket.emptyCommodoreScope = false;
  bucket.onlyAttention = false;
  bucket.onlyDue = false;
  bucket.onlyOverdue = false;
  bucket.searchQuery = "";
  bucket.searchOpen = false;
  bucket.collapsedLanes = EMPTY_SET;
  bucket.expandedDone = EMPTY_SET;
  bucket.selectedCardId = null;
  bucket.direct = false;
  bucket.resumeReview = null;
  bucket.suspendedForWorld = false;
  bucket.keptConditions = null;
  bucket.narrowed = null;
  bucket.column = null;
  bucket.snapshot = makeSnapshot(bucket);
}

function disposeBucket(bucket: CommandBoardBucket): void {
  resetBucketFields(bucket);
}

const commandBoardBucket = createServerBucket<CommandBoardBucket>({
  key: COMMAND_BOARD_RETAIN_KEY,
  create: createBucket,
  dispose: disposeBucket,
});
const listeners = new Set<() => void>();

/** 어느 머신으로 물어도 그 함대의 보드 하나다. */
function resolveBucket(target?: ServerStore | null): CommandBoardBucket {
  return commandBoardBucket.of(target ? fleetLeadOf(target) : target === null ? null : getFleetLead());
}

function readBucketSnapshot(bucket: CommandBoardBucket): CommandBoardStoreState {
  hydrateDeviceViewModeIfNeeded();
  if (!bucket.unifiedOnEntry && bucket.snapshot.viewMode !== deviceViewMode) {
    bucket.snapshot = { ...bucket.snapshot, viewMode: deviceViewMode };
  }
  return bucket.snapshot;
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function updateBucket(
  bucket: CommandBoardBucket,
  patch: CommandBoardBucketPatch,
): void {
  if (patch.firstRequest !== undefined) bucket.firstRequest = patch.firstRequest;
  if (patch.instructions) bucket.instructions = patch.instructions;
  if (patch.moves) bucket.moves = patch.moves;
  if (patch.open !== undefined) {
    bucket.open = patch.open;
    if (!patch.open) bucket.direct = false;
  }
  if (patch.resumeReview !== undefined) bucket.resumeReview = patch.resumeReview;
  if (patch.selectedCommodores !== undefined) bucket.selectedCommodores = patch.selectedCommodores;
  if (patch.emptyCommodoreScope !== undefined) bucket.emptyCommodoreScope = patch.emptyCommodoreScope;
  if (patch.onlyAttention !== undefined) bucket.onlyAttention = patch.onlyAttention;
  if (patch.onlyDue !== undefined) bucket.onlyDue = patch.onlyDue;
  if (patch.onlyOverdue !== undefined) bucket.onlyOverdue = patch.onlyOverdue;
  if (patch.searchQuery !== undefined) bucket.searchQuery = patch.searchQuery;
  if (patch.searchOpen !== undefined) bucket.searchOpen = patch.searchOpen;
  if (patch.collapsedLanes !== undefined) bucket.collapsedLanes = patch.collapsedLanes;
  if (patch.expandedDone !== undefined) bucket.expandedDone = patch.expandedDone;
  if (patch.selectedCardId !== undefined) bucket.selectedCardId = patch.selectedCardId;
  bucket.snapshot = makeSnapshot(bucket);
  if (bucket.server === getFleetLead()) emit();
}

// 다른 함대로 가면 열어 둔 플로우를 접는다.
subscribeFleetLead((_lead, previous) => {
  if (flowWindow && previous) closeCommandBoard(previous);
  emit();
});

export function setFirstObjectiveRequest(request: CommandBoardStoreState["firstRequest"], server: ServerStore | null): void {
  updateBucket(resolveBucket(server), { firstRequest: request });
}

/** 이동과 별도로 카드마다 마지막 지시의 대화 위치만 보존한다. */
export function recordCardInstruction(key: string, receipt: CommodoreMessageReceipt | undefined, server: ServerStore | null): void {
  const bucket = resolveBucket(server);
  updateBucket(bucket, { instructions: new Map(bucket.instructions).set(key, { acceptedAt: Date.now(), receipt }) });
}

/** 옮긴 카드의 영수증을 그 함대의 보드에 남긴다. 대화 전환이나 필터 변경은 접수를 취소하지 않는다. */
export function recordCommandBoardMove(key: string, move: CommandBoardPendingDispatch, server: ServerStore | null): void {
  const bucket = resolveBucket(server);
  updateBucket(bucket, { moves: new Map(bucket.moves).set(key, move) });
}

/** 사이드바가 관찰한 전이도 반영한다. 수화 중 목록에 잠시 없는 카드는 완료 근거가 아니다. */
export function reconcileCommandBoardMoves(items: readonly CommandBoardCardItem[], server?: ServerStore | null): void {
  const bucket = resolveBucket(server);
  if (bucket.firstRequest && items.some((item) => !item.objective.archived)) setFirstObjectiveRequest(null, bucket.server);
  if (!bucket.moves.size) return;
  let next: Map<string, CommandBoardPendingDispatch> | undefined;
  for (const item of items) {
    const key = cardDraftKey(item.commodoreId, item.id);
    const move = bucket.moves.get(key);
    if (move && move.fromColumn !== item.column) {
      next ??= new Map(bucket.moves);
      next.delete(key);
    }
  }
  if (next) updateBucket(bucket, { moves: next });
}

export function getCommandBoardState(targetServer?: ServerStore | null): CommandBoardStoreState {
  return readBucketSnapshot(resolveBucket(targetServer));
}

export function subscribeCommandBoard(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useCommandBoardState(): CommandBoardStoreState {
  const bucket = resolveBucket(useFleetLead());
  const getSnapshot = useCallback(
    () => readBucketSnapshot(bucket),
    [bucket],
  );
  return useSyncExternalStore(subscribeCommandBoard, getSnapshot, getSnapshot);
}

export function isCommandBoardOpen(targetServer?: ServerStore | null): boolean {
  return resolveBucket(targetServer).open;
}

export function useCommandBoardOpen(): boolean {
  const bucket = resolveBucket(useFleetLead());
  const getSnapshot = useCallback(
    () => bucket.open,
    [bucket],
  );
  return useSyncExternalStore(subscribeCommandBoard, getSnapshot, () => false);
}

/** 보드에서 질문을 골라 연 대화만 결정 줄을 펼친다. 플로우로 돌아오면 그 질문이 있던 자리에서 잇는다. */
export function useCommandBoardAsk(commodoreId: string) {
  const { open, resumeReview } = useCommandBoardState();
  return !open && resumeReview?.commodoreId === commodoreId ? resumeReview : null;
}

export function openCommandBoard(
  options?: {
    readonly commodoreId?: string;
    readonly commodoreIds?: readonly string[];
    readonly searchQuery?: string;
    readonly clearCommodoreFilter?: boolean;
    readonly direct?: boolean;
  },
  targetServer?: ServerStore | null,
): boolean {
  const bucket = resolveBucket(targetServer);
  const inFront = bucket.server === getFleetLead();
  if (inFront && flowWindow?.canShow() === false) return false;
  const showing = bucket.open && (flowWindow?.isShown() ?? true);
  // 월드나 질문에 답하던 대화에서 돌아올 때는 직행으로 보던 보드를 그대로 복원한다.
  const returning = bucket.suspendedForWorld || bucket.resumeReview !== null;
  if (!bucket.open && !returning) bucket.unifiedOnEntry = false;
  bucket.suspendedForWorld = false;
  setContextFlyout(null);
  if (inFront) {
    const direct = options?.direct ?? (flowWindow !== null && !flowWindow.isShown());
    if (!showing) bucket.direct = direct;
    flowWindow?.show();
  }
  const hasExplicitScope = options?.commodoreIds !== undefined || Boolean(options?.commodoreId);
  if (hasExplicitScope) {
    const narrowedIds = options?.commodoreIds !== undefined
      ? options.commodoreIds.filter((id) => id.length > 0)
      : [options!.commodoreId!];
    // 사령관·태스크포스 단추에서 바로 열 때만 이전 조건과 상세를 걷고, 기기의 보기 선호는 바꾸지 않는다.
    bucket.unifiedOnEntry = true;
    settleNarrowed(bucket);
    if (hasBoardConditions(bucket)) bucket.keptConditions = pickBoardConditions(bucket);
    const searchQuery = options?.searchQuery?.trim() ?? "";
    updateBucket(bucket, {
      open: true,
      selectedCommodores: narrowedIds.length > 0 ? new Set(narrowedIds) : EMPTY_SET,
      ...EMPTY_BOARD_CONDITIONS,
      emptyCommodoreScope: narrowedIds.length === 0,
      searchQuery,
      searchOpen: !!searchQuery,
      selectedCardId: null,
      resumeReview: null,
    });
    bucket.narrowed = pickBoardConditions(bucket);
    return true;
  }
  // 함대 전체나 한 사령관으로 잠깐 연 보드에서 새로 고른 조건이 없으면, 그 전에 걸어 둔 조건으로 돌아온다.
  if (!bucket.open && !returning) settleNarrowed(bucket);
  const { keptConditions } = bucket;
  if (keptConditions && !bucket.open && !returning) {
    bucket.keptConditions = null;
    if (!options?.clearCommodoreFilter && !hasBoardConditions(bucket)) updateBucket(bucket, keptConditions);
  }
  if (options?.clearCommodoreFilter) {
    bucket.unifiedOnEntry = false;
    updateBucket(bucket, { open: true, selectedCommodores: EMPTY_SET, emptyCommodoreScope: false, resumeReview: null });
    return true;
  }
  if (!bucket.open) {
    const resumeReview = bucket.resumeReview?.triage ? bucket.resumeReview : null;
    if (resumeReview) setCommandBoardViewMode("triage");
    updateBucket(bucket, { open: true, resumeReview });
  }
  return true;
}

type BoardConditions = Pick<CommandBoardStoreState, "selectedCommodores" | keyof typeof EMPTY_BOARD_CONDITIONS>;

const hasBoardConditions = (bucket: BoardConditions): boolean =>
  bucket.selectedCommodores.size > 0 || bucket.emptyCommodoreScope || bucket.onlyAttention || bucket.onlyDue || bucket.onlyOverdue || bucket.searchQuery !== "" || bucket.searchOpen;

const pickBoardConditions = ({ selectedCommodores, emptyCommodoreScope, onlyAttention, onlyDue, onlyOverdue, searchQuery, searchOpen }: BoardConditions): BoardConditions =>
  ({ selectedCommodores, emptyCommodoreScope, onlyAttention, onlyDue, onlyOverdue, searchQuery, searchOpen });

/** 한 사령관만 보던 조건을 걷는다. 그 사이 사람이 조건을 바꿨으면 사람이 고른 것으로 남긴다. */
function settleNarrowed(bucket: CommandBoardBucket): void {
  const { narrowed } = bucket;
  if (!narrowed) return;
  bucket.narrowed = null;
  if ((Object.keys(narrowed) as (keyof BoardConditions)[]).every((key) => bucket[key] === narrowed[key])) {
    updateBucket(bucket, { selectedCommodores: EMPTY_SET, ...EMPTY_BOARD_CONDITIONS });
  }
}

export function readCommandBoardColumn(server: ServerStore | null): CommandBoardColumnId | null {
  return resolveBucket(server).column;
}

export function rememberCommandBoardColumn(column: CommandBoardColumnId, server: ServerStore | null): void {
  resolveBucket(server).column = column;
}

/** `direct`는 창이 플로우로 새로 떴다는 뜻이다. 걸어 둔 조건은 지우지 않고 이번에만 모든 사령관의 목표를 보인다. 이미 보고 있는 보드는 `force`가 없으면 그대로 둔다. */
export function openWholeCommandBoard(options?: { readonly direct?: boolean; readonly force?: boolean }): void {
  const bucket = resolveBucket();
  if (flowWindow?.canShow() === false || (!options?.force && bucket.open && (flowWindow?.isShown() ?? true))) return;
  settleNarrowed(bucket);
  if (hasBoardConditions(bucket)) bucket.keptConditions = pickBoardConditions(bucket);
  const kept = bucket.keptConditions;
  updateBucket(bucket, { selectedCommodores: EMPTY_SET, ...EMPTY_BOARD_CONDITIONS, selectedCardId: null, resumeReview: null });
  bucket.suspendedForWorld = false;
  bucket.keptConditions = null;
  openCommandBoard(options);
  bucket.keptConditions = kept;
}

export function clearCommandBoardReview(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.resumeReview) updateBucket(bucket, { resumeReview: null });
}

/** 채팅창이 플로우에서 대화로 돌아온다. 보던 칸, 조건, 고른 카드와 쓰던 글은 남는다. */
export function closeCommandBoard(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (!bucket.open) return;
  updateBucket(bucket, { open: false });
}

/** 플로우로 새로 연 창인가. 지휘관 대화에 다녀와도 그대로 물러날 수 있게 함께 넘긴다. */
export function isCommandBoardDirect(): boolean {
  return resolveBucket().direct;
}

/** 지휘관 대화로 가느라 비켜 둔 플로우로 돌아온다. 보던 보기, 조건, 고른 카드를 하나도 바꾸지 않는다. */
export function resumeCommandBoard(direct: boolean): void {
  const bucket = resolveBucket();
  if (bucket.open) return;
  updateBucket(bucket, { open: true });
  bucket.direct = direct;
}

/** 플로우에서 물러난다. 바로 들어왔으면 진입한 곳으로, 대화하다 열었으면 대화로 돌아간다. */
export function leaveCommandBoard(): void {
  const bucket = resolveBucket();
  if (bucket.direct && flowWindow) flowWindow.close();
  else closeCommandBoard();
}

/**
 * 더 월드로 진입할 때 열려 있던 플로우를 닫되 복귀 표식을 남긴다.
 * `selectedCardId`와 필터·검색 상태는 버킷에 유지되므로, 월드를 닫을 때 보던 플로우와 목표 상세로 그대로 돌아간다.
 */
export function suspendCommandBoardForWorld(targetServer?: ServerStore | null): boolean {
  const bucket = resolveBucket(targetServer);
  if (!bucket.open) {
    bucket.suspendedForWorld = false;
    return false;
  }
  bucket.suspendedForWorld = true;
  updateBucket(bucket, { open: false });
  return true;
}

/** 더 월드에서 명시적 목적지 없이 콘솔로 나올 때, 직전에 보던 플로우가 있으면 복원한다. */
export function restoreCommandBoardFromWorld(targetServer?: ServerStore | null): boolean {
  if (!resolveBucket(targetServer).suspendedForWorld) return false;
  return openCommandBoard(undefined, targetServer);
}

/** 더 월드 안에서 특정 콘솔 대화·상세·스테이지로 직접 이동할 때 대기 중인 플로우 복귀 표식을 비운다. */
export function clearCommandBoardWorldReturn(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  bucket.suspendedForWorld = false;
}

export function toggleCommandBoard(targetServer?: ServerStore | null): boolean {
  const bucket = resolveBucket(targetServer);
  if (flowWindow?.canShow() === false) return false;
  if (bucket.open && (flowWindow?.isShown() ?? true)) {
    leaveCommandBoard();
    return true;
  }
  return openCommandBoard(undefined, targetServer);
}

export function setCommandBoardViewMode(viewMode: CommandBoardViewMode): void {
  hydrateDeviceViewModeIfNeeded();
  const activeBucket = resolveBucket();
  if (!activeBucket.unifiedOnEntry && deviceViewMode === viewMode) return;
  activeBucket.unifiedOnEntry = false;
  deviceViewMode = viewMode;
  writeSavedViewMode(viewMode);
  activeBucket.snapshot = makeSnapshot(activeBucket);
  emit();
}

export function toggleCommandBoardCommodoreFilter(
  commodoreId: string,
  targetServer?: ServerStore | null,
): void {
  const bucket = resolveBucket(targetServer);
  const next = new Set(bucket.selectedCommodores);
  if (next.has(commodoreId)) next.delete(commodoreId);
  else next.add(commodoreId);
  updateBucket(bucket, { selectedCommodores: next, emptyCommodoreScope: false });
}

export function setCommandBoardOnlyAttention(onlyAttention: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.onlyAttention === onlyAttention) return;
  updateBucket(bucket, { onlyAttention });
}

export function setCommandBoardOnlyDue(onlyDue: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.onlyDue === onlyDue) return;
  updateBucket(bucket, { onlyDue });
}

export function setCommandBoardOnlyOverdue(onlyOverdue: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.onlyOverdue === onlyOverdue) return;
  updateBucket(bucket, { onlyOverdue });
}

export function clearCommandBoardFilters(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (
    bucket.selectedCommodores.size === 0
    && !bucket.emptyCommodoreScope
    && !bucket.onlyAttention
    && !bucket.onlyDue
    && !bucket.onlyOverdue
    && bucket.searchQuery === ""
    && !bucket.searchOpen
  ) {
    return;
  }
  updateBucket(bucket, {
    selectedCommodores: EMPTY_SET,
    ...EMPTY_BOARD_CONDITIONS,
  });
}

export function setCommandBoardSearchQuery(searchQuery: string, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.searchQuery === searchQuery) return;
  updateBucket(bucket, { searchQuery });
}

export function setCommandBoardSearchOpen(searchOpen: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.searchOpen === searchOpen) return;
  updateBucket(bucket, { searchOpen });
}

export function toggleCommandBoardLaneCollapsed(commodoreId: string, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  const next = new Set(bucket.collapsedLanes);
  if (next.has(commodoreId)) next.delete(commodoreId);
  else next.add(commodoreId);
  updateBucket(bucket, { collapsedLanes: next });
}

export function setCommandBoardDoneExpanded(key: string, expanded: boolean, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.expandedDone.has(key) === expanded) return;
  const next = new Set(bucket.expandedDone);
  if (expanded) next.add(key);
  else next.delete(key);
  updateBucket(bucket, { expandedDone: next });
}

export function setCommandBoardSelectedCardId(selectedCardId: string | null, targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  if (bucket.selectedCardId === selectedCardId) return;
  updateBucket(bucket, { selectedCardId });
}

let reviewNonce = 0;

/** 질문에 답하러 대화로 간다. 다음에 플로우를 열면 그 질문이 있던 자리에서 잇는다. */
export function leaveCommandBoardForReview(origin: Omit<ReviewOrigin, "nonce">): void {
  updateBucket(resolveBucket(), { open: false, resumeReview: { ...origin, nonce: ++reviewNonce } });
}

/** 테스트 격리용 초기화. */
export function __resetCommandBoardStoreForTests(targetServer?: ServerStore | null): void {
  const bucket = resolveBucket(targetServer);
  deviceViewMode = "unified";
  resetBucketFields(bucket);
  emit();
}
