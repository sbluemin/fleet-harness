import { useSyncExternalStore } from "react";

import type { ClientConversationCapability } from "../../workspace/shared/conversation-surfaces.js";
import type { ClientTheaterInboxCapability } from "../../workspace/shared/theater-inbox.js";

import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { setCommodoreMapMode, setCommodoreMapSelection } from "./commodore-map/map-mode.js";
import { loadCommodore, loadTranscript, transcriptNeeded } from "./commodore-state.js";
import { getConversationSurface } from "../../workspace/client/conversation/conversation-surface-store.js";
import { getConversationSubject } from "../../workspace/client/conversation/conversation-slots.js";
import { revealContextExtra } from "../../workspace/client/conversation/context-rail/store.js";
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

/* ── 사령관 설정 카드 열기 요청 — 빈 상태의 「작전 구역 추가」·옛 설정 주소가 우측 「설정」 카드의 그 칸을 연다 ── */

export type CommodoreSettingsSection = "model" | "commander" | "theaters" | "advanced";

/** 우측 카드 스택에서 「설정」 카드의 보조 칩 id — 레일 플라이아웃 열기 요청이 이 id를 쓴다. */
export const COMMODORE_SETTINGS_EXTRA_ID = "commodore-settings";

/** 모델 페이지 열기 이벤트 — 모델 기능(설치)이 받아 그 칸으로 모델 화면을 연다. 순환 import 없이 두 기능을 잇는다. */
export const OPEN_MODELS_PAGE_EVENT = "fleet:open-models-page";

export interface CommodoreSettingsRequest {
  readonly commodoreId: string;
  /** 펼칠 칸. 없으면 카드만 연다(네 칸 모두 접힌 요약). */
  readonly section: CommodoreSettingsSection | null;
  readonly nonce: number;
  readonly at: number;
}

let pendingSettingsRequest: CommodoreSettingsRequest | null = null;
let settingsRequestNonce = 0;
const settingsRequestListeners = new Set<() => void>();

export const subscribeCommodoreSettingsRequest = (listener: () => void): (() => void) => {
  settingsRequestListeners.add(listener);
  return () => { settingsRequestListeners.delete(listener); };
};

export const readCommodoreSettingsRequest = (): CommodoreSettingsRequest | null => pendingSettingsRequest;

function requestCommodoreSettingsSection(commodoreId: string, section: CommodoreSettingsSection | null): void {
  pendingSettingsRequest = { commodoreId, section, nonce: ++settingsRequestNonce, at: Date.now() };
  for (const listener of settingsRequestListeners) listener();
}

export function consumeCommodoreSettingsRequest(requestNonce: number): void {
  if (pendingSettingsRequest?.nonce !== requestNonce) return;
  pendingSettingsRequest = null;
}

/** 모델 페이지(라우팅 풀·공급자 연결)를 연다 — 모델 기능이 없는 빌드에서는 아무 일도 없다. */
export function requestModelsPage(section: "pool" | "providers"): void {
  window.dispatchEvent(new CustomEvent(OPEN_MODELS_PAGE_EVENT, { detail: { section } }));
}

/* ── 턴 드러내기 — 가운데 기록과 사령관 패널이 함께 쓴다 ─────────────── */

let reveal: { readonly commodoreId: string; readonly at: number; readonly nonce: number } | null = null;
const revealListeners = new Set<() => void>();

export function revealCommodoreTurn(commodoreId: string, at: number): void {
  reveal = { commodoreId, at, nonce: (reveal?.nonce ?? 0) + 1 };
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
  pendingSettingsRequest = null;
  reveal = null;
  consumedRevealNonce = -1;
  if (hadSettings) {
    for (const listener of [...settingsRequestListeners]) listener();
  }
  if (hadReveal) {
    for (const listener of [...revealListeners]) listener();
  }
});

/**
 * 설치 때 받은 능력을 쥔다. 구버전 호스트(능력 없음)면 대화 중심 화면은 없는 것으로 다룬다. Theater Inbox 능력은
 * 대화 배치가 아닐 때 사령관 기록 칸을 여는 데 쓴다.
 */
export function connectCommodoreConversation(next: ClientConversationCapability | undefined, nextInbox?: ClientTheaterInboxCapability): () => void {
  port = next ?? null;
  inbox = nextInbox ?? null;
  return () => {
    if (port === next) port = null;
    if (inbox === nextInbox) inbox = null;
  };
}

export interface CommodoreConversationOptions {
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
 * 표면이 서 있으면 그 표면의 사령관만 본다. 없으면 열린 Objective 의 소유 사령관을 본다.
 */
export function isCommodoreConversationSelected(commodoreId: string): boolean {
  const owner = commodoreId;
  const surface = getConversationSurface();
  if (surface) return readCommodoreConversationParams(surface.params)?.commodoreId === owner;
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
 * 사령관 대화를 세우고 우측 카드 스택의 「설정」 카드를 연다 — `section`을 주면 그 칸을 펼친다.
 * 대화 배치 밖(모바일 등)에서는 대화가 서지 않아 false를 돌려준다.
 */
export function openCommodoreSettings(commodoreId: string, section?: CommodoreSettingsSection): boolean {
  if (!isCommodoreConversationOpen(commodoreId) && !openCommodoreConversation(commodoreId)) return false;
  requestCommodoreSettingsSection(commodoreId, section ?? null);
  revealContextExtra(COMMODORE_SETTINGS_EXTRA_ID);
  return true;
}

/**
 * 빈 상태의 「Theater 추가」·만들기 창 착지·옛 설정 주소가 간다 — 설정 카드의 작전 구역 칸이 기본이다.
 * 라우팅 풀은 사령관 설정이 아니라 모델 페이지에 있어 그리로 보낸다.
 */
export function openCommodoreTheaterSettings(commodoreId: string, section: CommodoreSettingsSection | "pool" = "theaters"): boolean {
  if (section === "pool") { requestModelsPage("pool"); return true; }
  return openCommodoreSettings(commodoreId, section);
}

/** 사령관 자기 Theater 목록의 첫 Theater — 사령관에서 Theater 로 가는 방향만 쓴다. 없으면 undefined. */
export function commodoreHomeTheater(commodoreId: string): string | undefined {
  return readCommodoreList().find((row) => row.commodoreId === commodoreId)?.theaters.find((theater) => theater.theaterId)?.theaterId ?? undefined;
}

/** 가운데 칸에 그 Theater 의 사령관을 세운다. 대화 중심 화면이 꺼져 있으면 false — 부르는 쪽이 시트로 돌아간다. Theater id는 UUID가 아니라 여기서 거절한다. */
export function openCommodoreConversation(commodoreId: string, options: CommodoreConversationOptions = {}): boolean {
  if (!port || !port.isActive() || !COMMODORE_UUID.test(commodoreId)) return false;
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
 * 사령관 대화를 세우고 우측 부유 엣지 스택의 목표 플라이아웃을 연다. 대화 중심 화면이 꺼져 있으면 아무것도 하지 않는다.
 */
export function openCommodoreTasksPanel(commodoreId: string): void {
  if (!isCommodoreConversationOpen(commodoreId) && !openCommodoreConversation(commodoreId)) return;
  revealContextExtra("goals");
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
  if (theaterId) inbox?.open({ theaterId, sectionId: "commodore:commodore", pageId: "log" });
}
