import type { AdmiralTalk, AdmiralTalkEvent, AdmiralTalkNotice } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds, CompanionPlacementAnchor } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { MountScreen, ScreenHandle, ScreenSlots } from "./index.js";

/** Pages fill their root. A floating window also supplies placement and talk events. */
export interface MountConsoleScreen extends MountScreen {
  (root: HTMLElement, slots: ScreenSlots, host: ScreenWindowHost): CompanionChatHandle;
}

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";

export interface CompanionQuickSize {
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  /** 이 높이의 카드가 화면에 그려졌다. */
  readonly drawn: boolean;
  /** 카드 밖에 띄운 말풍선 각각의 자리(창 왼쪽 위 DIP). */
  readonly bubbles?: readonly CompanionBounds[];
  /** 움직임 중 출발·도착·사라지는 말풍선까지 포함한 표시 영역(창 왼쪽 위 DIP). */
  readonly bubbleVisuals?: readonly CompanionBounds[];
}

/** 콘솔 창에서 넘긴 플로우 열기·닫기 요청. `nonce`가 바뀔 때마다 적용한다. */
export interface CompanionFlowRequestTarget {
  readonly nonce: number;
  readonly action?: "open" | "leave";
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly searchQuery?: string;
  readonly clearCommodoreFilter?: boolean;
  readonly whole?: boolean;
  readonly direct?: boolean;
}

/** 창을 가진 쪽이 정한 상태. */
export interface CompanionChatTarget {
  readonly talk: AdmiralTalk;
  readonly connectionId: string | null;
  /** 퀵 입력이 바탕화면에 꺼낸 사령관의 것이면 그 사령관. */
  readonly commodoreId?: string | null;
  /** 투명한 창 안에서 카드가 설 자리. */
  readonly card: CompanionBounds;
  /** 퀵 입력 카드 기준으로 제독이 서 있는 쪽. 말풍선 정렬과 꼬리 방향에 쓴다. */
  readonly quickSide?: "left" | "right" | "center";
  /** 퀵 입력이 닫히며 물러나는 중이다. */
  readonly quickClosing?: boolean;
  /** 접힌 퀵 입력의 카드가 제독 곁의 말과 이어지는 중이다. */
  readonly folding?: boolean;
  /** 키보드로 펴는 두 갈래가 설 자리. 퀵 입력일 때만 있다. */
  readonly ways?: AdmiralWaysPlacement | null;
  /** `card`가 여기서 잰 높이로 정해졌다. */
  readonly measured?: boolean;
  /** 작전 입안의 갑판이 설 자리. */
  readonly deck?: CompanionDeckPlace | null;
  /** 콘솔이 닫히는 중이다. 제독이 떠날 때까지 보던 화면을 그대로 둔다. */
  readonly chatClosing?: boolean;
  /** 콘솔에서 보낸 플로우 요청. */
  readonly flowRequest?: CompanionFlowRequestTarget | null;
  /** 창을 가린 쪽이 붙인 번호. 이 상태의 그림이 화면에 오르면 `onDrawn`으로 돌려준다. */
  readonly veil?: number | null;
  /** 다른 앱에 갔다가 채팅으로 돌아올 때마다 는다. 늘면 보고 있는 대화의 입력창에 초점을 준다. */
  readonly returned?: number;
  /**
   * 채팅 안에서 제독이 앉는 자리. `vacant`면 제독이 창 밖에 나가 있어 비워 둔다. `ask`면 자리를 재어 `onChatSeat`으로 알린다.
   * 비우거나 돌아와 앉은 그림이 화면에 오르면 `shown`으로 알린다.
   */
  readonly seat?: CompanionChatSeat | null;
  /** 바탕화면 오른쪽 끝에 켜 둔 패널의 주인. `commodoreId`가 없으면 제독이다. */
  readonly sidePanel?: CompanionSidePanelOwner | null;
  readonly sideTalk?: CompanionSideTalkTarget | null;
  readonly flowPopup?: CompanionFlowPopupTarget | null;
  /** `seq`가 늘면 그 주인의 대화가 콘솔에 섰을 때 우측 패널을 편다. `commodoreId`가 없으면 제독이다. */
  readonly openSidePanel?: { readonly seq: number; readonly commodoreId: string | null };
}

export interface CompanionSidePanelOwner {
  readonly connectionId: string | null;
  /** 꺼낸 단체방의 패널이면 사이드바 줄의 이름(`taskforceRowId`)이다. */
  readonly commodoreId?: string;
}

/** 옆 패널이 차지한 자리(DIP). `rects`는 창 왼쪽 위에서 잰 누를 수 있는 자리이고, `width`는 자리를 잡은 뒤의 폭이다. */
export interface CompanionSidePanelShape {
  readonly rects: readonly CompanionBounds[];
  readonly width: number;
  readonly close?: true;
  readonly gone?: true;
  /** 이 사람의 패널로 바꾸거나 열어 달라. 비어 있으면 제독이다. */
  readonly owner?: SidePanelPerson;
  /** 왼쪽 칸에서 지금 말하고 있는 사람. 바뀔 때만 싣는다. */
  readonly talking?: SidePanelPerson | null;
  /** 플로우 팝업을 사람이 닫았거나, 칩으로 다 돌아갔다. */
  readonly flow?: "close" | "gone";
  /** 바탕화면 플로우 팝업 카드의 자리(작업 영역 기준 DIP). */
  readonly flowBounds?: CompanionBounds;
}

interface SidePanelPerson {
  readonly commodore?: { readonly connectionId: string; readonly commodoreId: string };
}

/** 왼쪽 칸에 패널 주인과의 대화를 세우라는 말. `seq`가 늘 때마다 한 번 따른다. */
export interface CompanionSideTalkTarget {
  readonly seq: number;
  readonly notice?: AdmiralTalkNotice;
  readonly ask?: boolean;
  /** 마지막 답이 시작하는 자리를 보인다. */
  readonly latest?: boolean;
}

/** 바탕화면 가운데에 뜨는 플로우. `from`은 커지며 나오고 돌아갈 칩의 가운데(창 왼쪽 위에서 잰 DIP)다. */
export interface CompanionFlowPopupTarget {
  readonly open: boolean;
  readonly from: { readonly x: number; readonly y: number } | null;
}

export interface CompanionChatSeat {
  readonly seq: number;
  readonly vacant?: boolean;
  readonly ask?: boolean;
}

export interface CompanionChatSeatEvent {
  readonly seq: number;
  /** 창 문서 왼쪽 위에서 잰 발 중앙과 크기(DIP). 앉은 제독이 없으면 `null`이다. */
  readonly spot?: { readonly x: number; readonly y: number; readonly size: number } | null;
  readonly shown?: true;
}

/** 창은 작업 영역을 모두 덮는다. */
export interface CompanionDeckPlace {
  readonly area: CompanionBounds;
  readonly anchor: CompanionPlacementAnchor | null;
  readonly from?: CompanionBounds;
}

export interface CompanionDeckShape {
  /** 누를 수 있는 자리. 창 왼쪽 위에서 잰다. */
  readonly rects: readonly CompanionBounds[];
  readonly moving: boolean;
  readonly anchor?: CompanionPlacementAnchor;
  readonly dragging?: true;
  /** 갑판에 선 제독이 그려졌다. */
  readonly drawn?: true;
  /** 그 제독의 발 중앙과 크기(DIP). */
  readonly star?: { readonly x: number; readonly y: number; readonly size: number };
  readonly gone?: true;
}

export interface ScreenWindowHost {
  readonly initialTarget: CompanionChatTarget;
  /** CSS 한 픽셀이 창에서 차지하는 길이(DIP). */
  readonly getZoomFactor?: () => number;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  /** 이 창에서 일어난 일. 창을 가진 쪽이 공용 규칙을 돌려 `setTarget`으로 돌려준다. */
  readonly onTalk: (event: AdmiralTalkEvent) => void;
  /** 퀵 입력의 높이나, 카드 밖으로 편 목록이 넘친 만큼이 바뀌었다. */
  readonly onQuickSize?: (size: CompanionQuickSize) => void;
  /** 갑판의 모양이 바뀌었거나, 갑판째 옮겼거나, 다 내려갔다. */
  readonly onDeck?: (shape: CompanionDeckShape) => void;
  /** 바탕화면 옆 패널의 자리가 바뀌었거나, 사람이 닫았거나, 다 물러났다. */
  readonly onSidePanel?: (shape: CompanionSidePanelShape) => void;
  /** 제독이 앉는 자리를 쟀거나, 비우거나 다시 앉은 그림이 화면에 올랐다. */
  readonly onChatSeat?: (seat: CompanionChatSeatEvent) => void;
  /** `veil` 번호와 함께 받은 상태의 그림이 화면에 올랐다. */
  readonly onDrawn?: (veil: number) => void;
  /** 플로우 화면이 열리거나 닫힐 때 호스트에 알린다. */
  readonly onFlowOpenChange?: (open: boolean) => void;
  /** 다른 서버의 제독으로 옮겨 달라고 했다. 받은 쪽이 `setTarget`으로 바꾼다. 없으면 바꿀 길이 없으므로 서버 줄을 세우지 않는다. */
  readonly onSelectServer?: (connectionId: string) => void;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
}
