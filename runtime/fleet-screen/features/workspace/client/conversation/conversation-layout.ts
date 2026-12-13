import { COLUMN_SPLIT_DIVIDER_PX } from "../../../../core/client/src/chrome/pane/column-split-width.js";

/**
 * 데스크톱 3열 대화 스테이지(`채팅 본문 | 카드 레일 | 우측 인-패널`)의 단일 가로 기하 계약.
 * 카드 레일은 채팅 위 절대배치 오버레이가 아니라 채팅 본문 오른쪽의 독립 플렉스 열이며,
 * 우측 인-패널(목표 패널 등)과 도구 패널은 이 3열 최소 폭 계산을 공유한다.
 */

/** 우측 카드 레일 칩 본체 폭(CSS px, `context-rail.css` `--context-rail-chip-width`와 일치). */
export const CONTEXT_RAIL_CHIP_WIDTH_PX = 58;
/** 카드 레일 스크롤 상자 호버 고리 여유 패딩(CSS px, `--context-rail-pad`). */
export const CONTEXT_RAIL_PAD_PX = 4;
/** 카드 레일 칩 우측 끝과 채팅 스크롤바 트랙 사이 여백(CSS px, `--context-rail-end-gap`, 기본 `--space-1`). */
export const CONTEXT_RAIL_END_GAP_PX = 4;
/** 대화 스크롤바 트랙 폭(CSS px, `theme.css` `::-webkit-scrollbar` width와 일치). */
export const CONVERSATION_SCROLLBAR_WIDTH_PX = 10;
/** 카드 레일 열 전체가 가로로 점유하는 고정 트랙 폭: 좌측 호버 패드(4) + 칩(58) + 레일↔스크롤바 여백(4) + 스크롤바(10) = 76px. */
export const CONTEXT_RAIL_TRACK_PX =
  CONTEXT_RAIL_CHIP_WIDTH_PX +
  CONTEXT_RAIL_PAD_PX +
  CONTEXT_RAIL_END_GAP_PX +
  CONVERSATION_SCROLLBAR_WIDTH_PX;

/** 카드 레일 열을 제외한 채팅 본문 열의 최소 폭(CSS px). */
export const CONVERSATION_CHAT_MIN_WIDTH_PX = 404;
/**
 * 가운데 대화 열(채팅 본문 + 우측 카드 레일) 최소 폭(CSS px).
 * 우측 인-패널(목표 패널)이나 도구 패널을 열어도 채팅 본문이 `CONVERSATION_CHAT_MIN_WIDTH_PX` 아래로
 * 찌그러지지 않게 보장한다.
 */
export const CONVERSATION_MIN_WIDTH =
  CONVERSATION_CHAT_MIN_WIDTH_PX + CONTEXT_RAIL_TRACK_PX;
export const CONVERSATION_RESERVED_ARENA_WIDTH = CONVERSATION_MIN_WIDTH;

/** 우측 인-패널이 열려 스테이지가 좁아질 때 좌측 사이드바를 컴팩트로 접는 Console 폭 임계값(CSS px). */
export const CONVERSATION_SIDE_PANEL_SIDEBAR_COMPACT_PX = 1140;
/** 우측 인-패널을 도킹 대신 드로어로 전환하는 Console 폭 임계값(CSS px). */
export const CONVERSATION_SIDE_PANEL_DRAWER_PX = 900;
/** 우측 인-패널(목표 패널) 기본 최소 폭(CSS px). */
export const CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX = 320;
/** 우측 인-패널 도킹 분할 크롬 폭: 분할선(4px) + 분할선↔패널 틈(12px) + 패널 우측 여백(12px). */
export const CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX = COLUMN_SPLIT_DIVIDER_PX + 24;
/** 우측 인-패널(목표 패널) 기본 최대 폭 상한(CSS px). */
export const CONVERSATION_SIDE_PANEL_MAX_WIDTH_PX = 1200;
/** 중간 뷰포트 구간에서 기본 패널 폭을 탄력 축소하기 시작하는 대화 스테이지 폭(CSS px). */
export const CONVERSATION_SIDE_PANEL_RESPONSIVE_STAGE_PX = 1120;

/** 우측 인-패널(도킹)이 최소 폭을 유지할 수 있는 최소 스테이지 폭(채팅+레일 최소 폭 + 분할 크롬 + 패널 최소 폭). */
export function conversationSidePanelDockMinStagePx(panelMinWidthPx: number): number {
  return CONVERSATION_MIN_WIDTH + CONVERSATION_SIDE_PANEL_SPLIT_CHROME_PX + panelMinWidthPx;
}

/** 수동 리사이즈 저장값이 없을 때 대화 스테이지 폭에 맞춰 우측 인-패널 기본 폭을 정한다. */
export function responsiveConversationSidePanelDefaultWidth(
  stageWidth: number,
  defaultWidthPx: number,
  minWidthPx = CONVERSATION_SIDE_PANEL_MIN_WIDTH_PX,
): number {
  if (!Number.isFinite(stageWidth) || stageWidth <= 0 || stageWidth >= CONVERSATION_SIDE_PANEL_RESPONSIVE_STAGE_PX) {
    return defaultWidthPx;
  }
  return Math.max(
    minWidthPx,
    Math.min(defaultWidthPx, Math.round(stageWidth * 0.31)),
  );
}
