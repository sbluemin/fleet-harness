import { openCommanderConversation } from "../../workspace/client/commander-tab/commander-navigation.js";
import { setAdmiralRailOpen } from "../../admiral/client/admiral-state.js";
import { useSyncExternalStore } from "react";

import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientTheaterInboxCapability } from "../../workspace/shared/theater-inbox.js";

import { jumpToMachine } from "../../../core/client/src/runtime/machine-jump.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { clearTheaterInboxReturnCallback } from "../../workspace/client/theater-inbox/store.js";
import { registerObjectiveDetailOpener } from "../../objectives/client/unified-detail-nav.js";
import {
  clearObjectiveDetailReturn,
  focusCommanderObjectivePanel,
  isCurrentObjectivePanelDrawerLayout,
  setObjectivePanelOpen,
} from "./commodore-objective-panel-store.js";
import { setCommodoreMapMode, setCommodoreMapSelection } from "./commodore-map/map-mode.js";
import { loadCommodore, loadTranscript, transcriptNeeded } from "./commodore-state.js";
import { getConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { getConversationSubject } from "../../workspace/client/conversation/conversation-slots.js";
import { getState } from "../../../core/client/src/integration/store.js";
import { readCommodoreList } from "./commodore-list.js";

export const COMMODORE_SURFACE_ID = "commodore";
/** 퇴역한 사령관 우측 사이드바 탭 id — 옛 Console 이 넘긴 사이드바 상태는 무시한다. */
const RETIRED_COMMODORE_TABS = new Set(["commodore-routines", "commodore-info"]);

/** 옛 Console 이 넘긴 퇴역 사령관 사이드바 탭이면 null, 그 밖에는 그대로 돌려준다. */
export function commodoreRailTab(tabId: string): string | null {
  return RETIRED_COMMODORE_TABS.has(tabId) ? null : tabId;
}

export const COMMODORE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CommodoreConversationParams {
  readonly commodoreId: string;
  readonly theaterId: string | null;
  readonly readOnly: boolean;
  readonly map: { readonly node: string | null } | null;
}

export function readCommodoreConversationParams(params: Readonly<Record<string, unknown>>): CommodoreConversationParams | null {
  if (typeof params.commodoreId !== "string") return null;
  const map = typeof params.map === "object" && params.map !== null ? params.map as { readonly node?: unknown } : null;
  return {
    commodoreId: params.commodoreId,
    theaterId: typeof params.theaterId === "string" ? params.theaterId : null,
    readOnly: params.readOnly === true,
    map: map ? { node: typeof map.node === "string" ? map.node : null } : null,
  };
}

let port: ClientConversationCapability | null = null;
let inbox: ClientTheaterInboxCapability | null = null;

/* ── 컴포저 설정 열기 요청 — 빈 상태의 「작전 구역 추가」·만들기 창 착지·옛 설정 주소가 입력창 설정 칩의 팝오버를 연다 ── */

export type CommodoreComposerSettingsSection = "commodore" | "commander" | "theaters";

/** 모델 페이지 열기 이벤트 — 모델 기능(설치)이 받아 그 칸으로 모델 화면을 연다. 순환 import 없이 두 기능을 잇는다. */
export const OPEN_MODELS_PAGE_EVENT = "fleet:open-models-page";

export interface CommodoreComposerSettingsRequest {
  readonly commodoreId: string;
  readonly section: CommodoreComposerSettingsSection;
  readonly nonce: number;
  readonly at: number;
}

let pendingSettingsRequest: CommodoreComposerSettingsRequest | null = null;
let settingsRequestNonce = 0;
const settingsRequestListeners = new Set<() => void>();

export const subscribeCommodoreComposerSettingsRequest = (listener: () => void): (() => void) => {
  settingsRequestListeners.add(listener);
  return () => { settingsRequestListeners.delete(listener); };
};

export const readCommodoreComposerSettingsRequest = (): CommodoreComposerSettingsRequest | null => pendingSettingsRequest;

/** 이 사령관 대화의 설정 팝오버를 연다. 대화가 아직 서지 않았으면 선 뒤에 연다. */
export function requestCommodoreComposerSettings(commodoreId: string, section: CommodoreComposerSettingsSection): void {
  pendingSettingsRequest = { commodoreId, section, nonce: ++settingsRequestNonce, at: Date.now() };
  for (const listener of settingsRequestListeners) listener();
}

export function consumeCommodoreComposerSettingsRequest(requestNonce: number): void {
  if (pendingSettingsRequest?.nonce !== requestNonce) return;
  pendingSettingsRequest = null;
}

/** 모델 페이지(라우팅 풀·공급자 연결)를 연다 — 모델 기능이 없는 빌드에서는 아무 일도 없다. */
export function requestModelsPage(section: "pool" | "providers"): void {
  window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section } }));
}

/* ── 질문 카드 초점 요청 — 더 월드·콘솔에서 특정 질문(askId)으로 1회 펼침·스크롤·초점 ── */

export type CommodoreAskFocusTarget = "console" | "world";

export interface CommodoreAskFocusRequest {
  readonly commodoreId: string;
  readonly askId: string;
  readonly target: CommodoreAskFocusTarget;
  readonly nonce: number;
}

let pendingAskFocus: CommodoreAskFocusRequest | null = null;
let askFocusNonce = 0;
const askFocusListeners = new Set<() => void>();

export function requestCommodoreAskFocus(
  commodoreId: string,
  askId: string,
  target: CommodoreAskFocusTarget = "world",
): void {
  pendingAskFocus = { commodoreId, askId, target, nonce: ++askFocusNonce };
  for (const listener of [...askFocusListeners]) listener();
}

export function clearCommodoreAskFocus(target?: CommodoreAskFocusTarget): void {
  if (!pendingAskFocus) return;
  if (target !== undefined && pendingAskFocus.target !== target) return;
  pendingAskFocus = null;
  for (const listener of [...askFocusListeners]) listener();
}

export function useCommodoreAskFocus(
  commodoreId: string,
  target: CommodoreAskFocusTarget,
): { readonly askId: string; readonly nonce: number } | null {
  const current = useSyncExternalStore(
    (listener) => { askFocusListeners.add(listener); return () => { askFocusListeners.delete(listener); }; },
    () => pendingAskFocus,
    () => null,
  );
  return current && current.commodoreId === commodoreId && current.target === target
    ? { askId: current.askId, nonce: current.nonce }
    : null;
}

/* ── 턴 드러내기 — 가운데 기록과 사령관 패널이 함께 쓴다 ─────────────── */

export interface CommodoreReveal {
  readonly at: number;
  readonly entryId?: string;
  readonly nonce: number;
  /** 전송 알림은 같은 시각의 다른 행위가 아니라 접수된 사람 메시지만 가리킨다. */
  readonly match?: "turn" | "message" | "mention";
}

let reveal: (CommodoreReveal & { readonly commodoreId: string }) | null = null;
const revealListeners = new Set<() => void>();

export function revealCommodoreTurn(commodoreId: string, at: number, entryId?: string, match: "turn" | "message" | "mention" = "turn"): void {
  reveal = { commodoreId, at, ...(entryId ? { entryId } : {}), match, nonce: (reveal?.nonce ?? 0) + 1 };
  for (const listener of revealListeners) listener();
}

/** 대화가 줄을 찾은 요청. 저장소를 비우지 않는다 — 지금 인스턴스의 표시를 지우지 않고, 다음 마운트만 거른다. */
let consumedRevealNonce = -1;

export function consumeCommodoreReveal(nonce: number): void {
  consumedRevealNonce = nonce;
}

export function useCommodoreReveal(theaterId: string) {
  const current = useSyncExternalStore(
    (listener) => { revealListeners.add(listener); return () => { revealListeners.delete(listener); }; },
    () => reveal,
    () => null,
  );
  return current?.commodoreId === theaterId && current.nonce !== consumedRevealNonce ? current : null;
}

registerConnectionSwitchReset("commodore:conversation-nav", () => {
  const hadSettings = pendingSettingsRequest !== null;
  const hadReveal = reveal !== null;
  const hadAskFocus = pendingAskFocus !== null;
  pendingSettingsRequest = null;
  reveal = null;
  consumedRevealNonce = -1;
  pendingAskFocus = null;
  if (hadSettings) {
    for (const listener of [...settingsRequestListeners]) listener();
  }
  if (hadReveal) {
    for (const listener of [...revealListeners]) listener();
  }
  if (hadAskFocus) {
    for (const listener of [...askFocusListeners]) listener();
  }
});

/**
 * 설치 때 받은 능력을 쥔다. 구버전 호스트(능력 없음)면 대화 중심 화면은 없는 것으로 다룬다. Theater Inbox 능력은
 * 대화 배치가 아닐 때 사령관 기록 칸을 여는 데 쓴다.
 */
export function connectCommodoreConversation(next: ClientConversationCapability | undefined, nextInbox?: ClientTheaterInboxCapability): () => void {
  port = next ?? null;
  inbox = nextInbox ?? null;
  const unregisterDetail = registerObjectiveDetailOpener(({ commodoreId, objectiveId, onReturn, opener, ...focus }) => {
    const detailFocus = {
      ...(focus.missionId ? { missionId: focus.missionId } : {}),
      ...(focus.section ? { section: focus.section } : {}),
      ...(focus.decisionTarget ? { decisionTarget: focus.decisionTarget } : {}),
      ...(onReturn || opener ? { autoFocus: true } : {}),
    };
    const returnOptions = onReturn ? { onReturn } : undefined;
    if (!port?.isActive()) return;
    openCommanderConversation(commodoreId ?? "", objectiveId);
    focusCommanderObjectivePanel(objectiveId, detailFocus, isCurrentObjectivePanelDrawerLayout(), returnOptions);
    setAdmiralRailOpen(true);
  });
  return () => {
    unregisterDetail();
    if (port === next) port = null;
    if (inbox === nextInbox) inbox = null;
  };
}

export interface CommodoreConversationOptions {
  readonly openSingleReview?: boolean;
  readonly askId?: string;
  /** 이 시각을 덮는 턴을 드러낸다(행위 곁 칸·목표 대화의 사령관 행위 줄). */
  readonly revealAt?: number;
  /** 팔레트 이동은 열린 대화의 컴포저로 키보드 포커스를 넘긴다. */
  readonly focusComposer?: boolean;
  /** 목표 대화에서 행위 기록을 보러 온 것 — 입력 대신 돌아가기만 선다. */
  readonly readOnly?: boolean;
  readonly objectiveId?: string;
  /** 채팅 대신 신경망(지도)으로 시작한다 — `node` 는 고를 노드 id, null 이면 고르지 않은 요약이다. */
  readonly map?: { readonly node: string | null };
}

/** 호스트의 대화 배치 여부 — Theater 머리의 첫 칸 판정도 같은 능력을 읽는다. */
export function isCommodoreConversationActive(): boolean {
  return port?.isActive() === true;
}

/** 대화 배치 여부가 바뀌면 깨운다 — 능력이 없는 호스트에서는 아무것도 하지 않는다. */
export function subscribeCommodoreConversationActive(listener: () => void): () => void {
  return port?.subscribe(listener) ?? (() => {});
}

/**
 * 가운데 칸이 이 사령관을 가리키는가. 사령관 대화뿐 아니라 그 사령관의 지휘관 대화도 사이드바 줄을 강조한다.
 * 표면이 서 있으면 사령관 대화 표면(`COMMODORE_SURFACE_ID`)일 때만 그 표면의 사령관을 보고,
 * 시작 전 목표 등 다른 표면에서는 false다. 없으면 열린 Objective 의 소유 사령관을 본다.
 */
export function isCommodoreConversationSelected(commodoreId: string): boolean {
  const owner = commodoreId;
  const surface = getConversationSurface();
  if (surface) {
    return surface.surfaceId === COMMODORE_SURFACE_ID
      && readCommodoreConversationParams(surface.params)?.commodoreId === owner;
  }
  const subject = getConversationSubject() ?? getState().objectiveRecords.find((record) => record.id === getState().activeObjectiveId);
  return subject?.commodoreId === owner;
}

/**
 * 가운데 칸에 그 사령관의 대화(입력창이 있는 것)가 지금 서 있는가. 읽기 전용 기록은 입력창이 없어 치지 않는다.
 * 호스트의 「붙일 곳」 판정(`ComposerQuoteReceiver.targets` 의 `current`)이 읽는다. 바뀜은 `subscribeCommodoreConversationActive` 가 깨운다.
 */
export function isCommodoreConversationOpen(commodoreId: string): boolean {
  const surface = port?.current();
  if (!surface || surface.surfaceId !== COMMODORE_SURFACE_ID) return false;
  const params = readCommodoreConversationParams(surface.params);
  return params?.commodoreId === commodoreId && !params.readOnly;
}

/** 대화 배치 여부를 따라 다시 그리는 훅 — 대화 배치의 구독자가 현재 표면을 다시 읽는다. */
export function useCommodoreConversationActive(): boolean {
  return useSyncExternalStore(
    subscribeCommodoreConversationActive,
    isCommodoreConversationActive,
    () => false,
  );
}

/**
 * 빈 상태의 「Theater 추가」·만들기 창 착지·옛 설정 주소가 간다 — 사령관 대화를 세우고 그 입력창의 설정 칸을 연다(기본은 작전 구역 칸).
 * 대화 배치 밖에서는 대화가 서지 않아 false를 돌려준다.
 */
export function openCommodoreTheaterSettings(commodoreId: string, section: CommodoreComposerSettingsSection = "theaters"): boolean {
  if (!isCommodoreConversationOpen(commodoreId) && !openCommodoreConversation(commodoreId)) return false;
  requestCommodoreComposerSettings(commodoreId, section);
  return true;
}

/** 사령관 자기 Theater 목록의 첫 Theater — 사령관에서 Theater 로 가는 방향만 쓴다. 없으면 undefined. */
export function commodoreHomeTheater(commodoreId: string): string | undefined {
  return readCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.find((theater) => theater.theaterId)?.theaterId ?? undefined;
}

/** 가운데 칸에 그 Theater 의 사령관을 세운다. 대화 중심 화면이 꺼져 있으면 false — 부르는 쪽이 시트로 돌아간다. Theater id는 UUID가 아니라 여기서 거절한다. */
export function openCommodoreConversation(commodoreId: string, options: CommodoreConversationOptions = {}): boolean {
  if (jumpToMachine({ commodoreId, objectiveId: options.objectiveId })) return true;
  if (!port || !port.isActive() || !COMMODORE_UUID.test(commodoreId)) return false;
  clearObjectiveDetailReturn();
  clearTheaterInboxReturnCallback();
  // 그 사령관 자기 Theater 목록의 첫 Theater 를 대화 파라미터에 둔다. 패널이 열리는 화면 Theater는 이 값이다.
  // 섹션 문맥은 theater()가 사령관 UUID로 돌려 주고, Inbox도 그 UUID를 쓴다.
  const theaterId = commodoreHomeTheater(commodoreId);
  const opened = port.open(COMMODORE_SURFACE_ID, { ...options, commodoreId, ...(theaterId ? { theaterId } : {}) });
  if (!opened) return false;
  void loadCommodore(commodoreId);
  if (transcriptNeeded(commodoreId)) void loadTranscript(commodoreId);
  if (options.revealAt !== undefined) revealCommodoreTurn(commodoreId, options.revealAt);
  return true;
}

/**
 * 사령관 대화를 세우고 목표 패널(데스크톱) 또는 목표 플라이아웃(그 외 호스트)을 연다. 대화 중심 화면이 꺼져 있으면 아무것도 하지 않는다.
 */
export function openCommodoreTasksPanel(commodoreId: string): void {
  if (!isCommodoreConversationOpen(commodoreId) && !openCommodoreConversation(commodoreId)) return;
  setObjectivePanelOpen(commodoreId, true, isCurrentObjectivePanelDrawerLayout(), { persist: false });
  setAdmiralRailOpen(true);
}

/**
 * 사령관 대화를 세우고 신경망(지도)으로 바꿔 `nodeId` 노드를 고른다 — null 이면 고르지 않은 요약이다. 없어진 「정보」 칸 주소(설명·정보·기억)가
 * 이리로 온다. 대화 중심 화면이 꺼져 있으면 false 다.
 */
export function openCommodoreMap(commodoreId: string, nodeId: string | null): boolean {
  // 새로 서는 대화는 본문이 마운트하며 이 값으로 시작하고, 이미 선 대화는 아래에서 곧장 바꾼다.
  if (!openCommodoreConversation(commodoreId, { map: { node: nodeId } })) return false;
  setCommodoreMapMode(commodoreId, "map");
  setCommodoreMapSelection(commodoreId, nodeId);
  return true;
}

/**
 * 사령관 기록을 연다 — 대화 중심 화면이면 가운데 대화, 아니면 Theater Inbox 의 사령관 기록 칸(질문 카드가 그 위에 서 있다).
 * 사이드바 「내 결정」의 질문 줄과 확인 필요 행이 부른다.
 */
export function openCommodoreLog(commodoreId: string, theaterId: string | null = null): void {
  if (openCommodoreConversation(commodoreId)) return;
  if (theaterId) inbox?.open({ theaterId, sectionId: "commodore:commodore", pageId: "conversation" });
}
