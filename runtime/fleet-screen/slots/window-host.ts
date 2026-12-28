import type { AdmiralTalk, AdmiralTalkEvent } from "@fleet-console/protocol/features/workspace/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds, CompanionChatEdge, CompanionPlacementAnchor } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";
import type { MountScreen, ScreenHandle, ScreenSlots } from "./index.js";

/** Pages fill their root. A floating window also supplies placement and talk events. */
export interface MountConsoleScreen extends MountScreen {
  (root: HTMLElement, slots: ScreenSlots, host: ScreenWindowHost): CompanionChatHandle;
}

export interface CompanionChatResize {
  readonly edge: CompanionChatEdge;
  /** 누른 곳에서 얼마나 왔는가. 창이 함께 움직여도 어긋나지 않게 화면에서 잰다. */
  readonly dx: number;
  readonly dy: number;
  readonly phase: "start" | "move" | "end";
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
  /** 채팅 여닫기 아바타 이동 정보. */
  readonly hop?: CompanionChatHopPlace | null;
  /** 카드를 잠시 크게 펼칠 수 있거나(`can`) 펼쳐 두었다(`on`). */
  readonly enlarge?: "can" | "on" | null;
  /** 콘솔에서 보낸 플로우 요청. */
  readonly flowRequest?: CompanionFlowRequestTarget | null;
  /** 창을 가린 쪽이 붙인 번호. 이 상태의 그림이 화면에 오르면 `onDrawn`으로 돌려준다. */
  readonly veil?: number | null;
  /** 다른 앱에 갔다가 채팅으로 돌아올 때마다 는다. 늘면 보고 있는 대화의 입력창에 초점을 준다. */
  readonly returned?: number;
  /**
   * 채팅 안에서 제독이 앉는 자리. `vacant`면 제독이 창 밖에 나가 있어 비워 둔다. `ask`면 자리를 재어 `onChatSeat`으로 알린다.
   * 둘 다 없이 `seq`만 바뀌면 돌아온 제독을 그린 뒤 `shown`으로 알린다.
   */
  readonly seat?: CompanionChatSeat | null;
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

export interface CompanionChatHopPlace {
  readonly phase: "idle" | "open" | "close";
  readonly seq: number;
  readonly area: CompanionBounds;
  readonly anchor: CompanionPlacementAnchor | null;
}

export interface CompanionChatHopEvent {
  readonly phase: "leaving" | "drawn" | "landed" | "gone";
  readonly seq: number;
}

export interface CompanionChatMoveEvent {
  readonly x: number;
  readonly y: number;
  readonly phase: "start" | "move" | "end";
  readonly dragging?: true;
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
  /** 카드의 변이나 모서리를 끌고 있다. */
  readonly onResize?: (resize: CompanionChatResize) => void;
  /** 카드를 끌어 옮기고 있다. */
  readonly onMove?: (move: CompanionChatMoveEvent) => void;
  /** 플로우를 보는 동안 카드를 키우거나 되돌린다. */
  readonly onEnlarge?: (on: boolean) => void;
  /** 채팅 여닫기 아바타 이동이 그려졌거나, 도착했거나, 돌아갔다. `leaving`은 떠 있던 제독이 선 자세로 돌아온 뒤에, `drawn`은 내린 뒤에 끝나는 약속을 돌려줄 수 있다. */
  readonly onChatHop?: (hop: CompanionChatHopEvent) => void | Promise<unknown>;
  /** 제독이 앉는 자리를 쟀거나, 돌아온 제독이 화면에 올랐다. */
  readonly onChatSeat?: (seat: CompanionChatSeatEvent) => void;
  /** 글을 받을 준비가 됐거나, 받을 입력창이 없다고 정해졌다. 창을 처음 보일 때다. 여러 번 불릴 수 있다. */
  readonly onReady?: () => void;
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
