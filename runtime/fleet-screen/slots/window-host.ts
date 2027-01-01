import type { AdmiralTalk, AdmiralTalkEvent, AdmiralTalkNotice } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { AdmiralWaysPlacement, CompanionBounds, CompanionPlacementAnchor } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { MountScreen, ScreenHandle, ScreenSlots, SlotValue } from "./index.js";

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
  /** 콘솔 창(`talk.form === "chat"`)이 열려 있는 동안 투명 패널에 함께 띄운 퀵 입력의 상태. */
  readonly quickTalk?: AdmiralTalk | null;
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
  /** 바탕화면에 펼친 세 칸. 콘솔 창에 있거나 모두 다 물러났으면 없다. */
  readonly desk?: CompanionDeskTarget | null;
  /** 이번에 연 콘솔은 가운데 칸에서 보던 것을 그대로 잇는다. 새로 고른 것이 없다. */
  readonly carried?: boolean;
  /** `seq`가 늘면 그 주인의 대화가 콘솔에 섰을 때 우측 패널을 편다. `commodoreId`가 없으면 제독이다. */
  readonly openSidePanel?: { readonly seq: number; readonly commodoreId: string | null };
}

/** 바탕화면의 세 칸 가운데 펼 것. 모두 거짓이면 물러나는 중이다. */
export interface CompanionDeskTarget {
  readonly left: boolean;
  readonly center: boolean;
  readonly right: boolean;
  /** 가운데 칸이 커지며 나오고 돌아갈 자리(창 왼쪽 위에서 잰 DIP). */
  readonly from: { readonly x: number; readonly y: number } | null;
  readonly ask?: CompanionDeskAsk;
  /** 칸마다 사람이 고정해 두었는가. 고정하지 않은 칸은 세 칸 밖을 누르면 닫힌다. */
  readonly pins: CompanionDeskPins;
  /** 한꺼번에 접었다. 좁아서 밀려나 있던 칸도 되돌리지 않는다. */
  readonly dismissed?: boolean;
  /** 밖을 눌러 접었다. 밀려나 있던 칸 가운데 고정하지 않은 것은 되돌리지 않는다. */
  readonly outside?: boolean;
}

export interface CompanionDeskPins { readonly left: boolean; readonly center: boolean; readonly right: boolean }

/** 세 칸에 무엇을 세우라는 말. `seq`가 늘 때마다 한 번 따른다. */
export interface CompanionDeskAsk {
  readonly seq: number;
  /** `talk`는 가운데에 그 사람과의 대화를, `flow`는 가운데에 플로우를, `work`는 오른쪽에 그 사람의 일을 세운다. */
  readonly to: "talk" | "flow" | "work";
  /** `commodoreId`가 없으면 제독이다. 꺼낸 단체방이면 사이드바 줄의 이름(`taskforceRowId`)이다. */
  readonly person: { readonly connectionId: string | null; readonly commodoreId?: string };
  readonly notice?: AdmiralTalkNotice;
  readonly ask?: boolean;
  /** 마지막 답이 시작하는 자리를 보인다. */
  readonly latest?: boolean;
}

/** 가운데 칸에 선 것. 모델과 설정처럼 대화도 플로우도 월드도 아닌 화면은 `page`다. */
export type CompanionDeskView = "talk" | "flow" | "world" | "page";

export interface CompanionDeskPerson {
  readonly commodore?: { readonly connectionId: string; readonly commodoreId: string };
}

/** 화면이 그린 세 칸(DIP). `rects`는 누를 수 있는 자리이고 창 왼쪽 위에서 잰다. 나머지는 자리를 잡은 뒤의 값이다. */
export interface CompanionDeskShape {
  readonly rects: readonly CompanionBounds[];
  /** 왼쪽과 오른쪽 칸이 화면 끝에서부터 차지하는 폭. 접혔으면 0이다. */
  readonly left: number;
  readonly right: number;
  readonly center: CompanionBounds | null;
  readonly view: CompanionDeskView | null;
  /** 오른쪽 칸의 주인. */
  readonly owner: CompanionDeskPerson;
  /** 가운데 칸에서 지금 말하고 있는 사람. */
  readonly talking: CompanionDeskPerson | null;
  /** 마지막으로 따른 `CompanionDeskAsk`. */
  readonly heard: number;
  /** 움직임이 끝났다. */
  readonly settled?: true;
}

/** 바탕화면에 세 칸을 펼칠 수 있는 창이 주는 손잡이. */
export interface CompanionDeskHost {
  /** 칸을 펴거나 접거나 고정해 달라. 싣지 않은 칸은 그대로 둔다. `outside`는 세 칸 밖을 눌렀다는 말이다. */
  readonly open: (patch: { readonly left?: boolean; readonly center?: boolean; readonly right?: boolean; readonly pins?: Partial<CompanionDeskPins>; readonly outside?: true }) => void;
  readonly report: (shape: CompanionDeskShape) => void;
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
  /** 콘솔 창과 동시에 띄운 퀵 입력에서 일어난 일. 없으면 `onTalk`를 쓴다. */
  readonly onQuickTalk?: (event: AdmiralTalkEvent) => void;
  /** 콘솔 창이 열려 있는 동안 퀵 입력을 포털할 같은 렌더러 자식 문서의 뿌리. */
  readonly quickPortalRoot?: SlotValue<HTMLElement | null> | null;
  /** 퀵 입력의 높이나, 카드 밖으로 편 목록이 넘친 만큼이 바뀌었다. */
  readonly onQuickSize?: (size: CompanionQuickSize) => void;
  /** 갑판의 모양이 바뀌었거나, 갑판째 옮겼거나, 다 내려갔다. */
  readonly onDeck?: (shape: CompanionDeckShape) => void;
  /** 바탕화면에 펼친 세 칸을 여닫고 자리를 알린다. 없으면 세 칸을 펼칠 수 없는 창이다. */
  readonly desk?: CompanionDeskHost;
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
