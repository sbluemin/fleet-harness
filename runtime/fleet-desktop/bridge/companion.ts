/**
 * `companion` 도메인 브리지 동작·푸시 주제 목록과 순수 인자 검증.
 *
 * - Node·DOM·Electron을 가져오지 않는다.
 * - 제독 오버레이의 권한은 대화와 콘솔을 표시하는 화면보다 좁다.
 * - 제독의 상태와 대화는 기존 `/s/<connectionId>/api/v1/...` 중계 경로를 그대로 쓰며,
 *   서버 출처·호스트·포트·쿠키·토큰은 절대 이 DTO에 싣지 않는다.
 */

import { TASKFORCE_ID } from "@fleet-console/protocol/features/commodore/shared/contracts/taskforce";
import { readAdmiralTalkEvent, type AdmiralTalk, type AdmiralTalkEvent, type AdmiralTalkNotice } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import {
  isCompanionAppearanceInvalidationKind,
  type CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import { isConsoleMotionLevel, type ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import {
  type AdmiralWaysPlacement,
  type CompanionBounds,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import { plainRowId } from "@fleet-console/protocol/features/workbench/shared/fleet-sidebar";
import { isValidConnectionId } from "./connections.js";
import {
  validateOpenExternalArgs,
  type BridgeActionSpec,
  type BridgeEventSpec,
} from "./shell.js";

export {
  isCompanionAppearanceInvalidationKind,
  type CompanionAppearanceInvalidationKind,
};

export interface CompanionWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
}

/** 오버레이 뷰포트(주 디스플레이 `workArea` 좌상단 원점) 기준 DIP 좌표. */
export interface CompanionAnchor {
  readonly x: number;
  readonly y: number;
  /** 제독의 키. 채팅 창이 몸을 비켜 서는 데 쓴다. */
  readonly actorSize?: number;
}

export type CompanionMotionMode = "calm" | "lively" | "still";

export interface CompanionDisplayDescriptor {
  readonly id: number;
  readonly label: string;
  readonly active: boolean;
  /** 모니터 전체의 화면 좌표(DIP). */
  readonly bounds?: CompanionBounds;
}

/** 제독의 키(CSS px). `auto`는 화면 크기에 맞춘 30~45다. */
export type CompanionActorSize = "auto" | number;
export const COMPANION_MIN_ACTOR_SIZE = 30;
export const COMPANION_MAX_ACTOR_SIZE = 112;

export interface CompanionBehaviorPreferences {
  readonly actorSize: CompanionActorSize;
  readonly motionMode: CompanionMotionMode;
  readonly hideOnFullScreen: boolean;
  readonly stillOnBattery: boolean;
}

export type CompanionBehaviorPreferencesPatch = Partial<CompanionBehaviorPreferences>;

export const DEFAULT_COMPANION_BEHAVIOR_PREFERENCES: CompanionBehaviorPreferences = {
  actorSize: "auto",
  motionMode: "calm",
  hideOnFullScreen: true,
  stillOnBattery: false,
};

/** 작업 영역 대비 정규화(0..1)된 제독 위치. */
export interface CompanionSavedPosition {
  readonly xRatio: number;
  readonly yRatio: number;
}

/** 제독을 놓은 자리. `anchor`는 열려 있는 대화를 옮긴 제독 곁으로 데려오는 데만 쓰고 저장하지 않는다. */
export interface CompanionDropInput extends CompanionSavedPosition {
  readonly anchor?: CompanionAnchor;
  /** 놓은 것이 제독이 아니라 꺼낸 사령관이면 그 사령관. */
  readonly commodore?: CompanionCommodoreRef;
}

/** 바탕화면에 꺼낼 수 있는 하나. 사령관이거나 단체방이다. */
export interface CompanionCommodoreRef {
  readonly connectionId: string;
  /** 단체방이면 사이드바에서 그 방의 줄을 부르는 이름(`taskforceRowId`)이다. */
  readonly commodoreId: string;
}

/** 꺼낸 것이 단체방이면 그 방의 id. */
export function companionRoomId(commodoreId: string): string | null {
  const id = plainRowId(commodoreId);
  return id !== commodoreId && TASKFORCE_ID.test(id) ? id : null;
}

/** 몽글마다 WebGL 문맥을 하나 쓴다. Chromium은 문서 하나에 16개까지만 살려 두고 오래된 것부터 지운다. 단체방의 얼굴은 문맥 하나를 나눠 쓰므로 세지 않는다. */
export const MAX_OUT_COMMODORES = 12;

/** 바탕화면에 꺼내 둔 사령관. */
export interface CompanionOutCommodore extends CompanionCommodoreRef {
  /** 사람이 놓은 자리이거나, 아직 놓지 않았으면 처음 선 자리다. */
  readonly position: CompanionSavedPosition;
  /** 사이드바와 바탕화면 사이를 오가는 중이다. */
  readonly flight?: CompanionAvatarFlight;
  /** 사이드바의 자리를 비웠다. 꺼내는 그림이 그 자리에 서기 전까지는 없다. */
  readonly away?: true;
  /** 단체방에 읽지 않은 답이 있다. */
  readonly unread?: true;
}

/** 사이드바가 세는 안 읽음과 같은 값이다. */
/** 바탕화면에 꺼낸 단체방이나 전체 채팅(`FLEET_FEED_ROW_ID`)에 읽지 않은 말이 있는지. */
export interface CompanionUnreadInput extends CompanionCommodoreRef {
  readonly unread: boolean;
}

/** `seat`은 화면 문서 왼쪽 위에서 잰 상단 제독 아바타의 자리다. 보이지 않으면 뛰지 않고 바로 나오거나 들어간다. */
export interface CompanionSetSnoozedInput {
  readonly snoozed: boolean;
  readonly seat?: CompanionAvatarSpot;
}

/** `seat`은 화면 문서 왼쪽 위에서 잰 사이드바 아바타의 자리다. 보이지 않으면 뛰지 않고 바로 나오거나 들어간다. */
export interface CompanionSetCommodoreOutInput extends CompanionCommodoreRef {
  readonly out: boolean;
  readonly seat?: CompanionAvatarSpot;
}

export type CompanionConnectionKind = "home" | "remote" | "wsl";

/**
 * 호스트(`ownScreenRegistry`)가 컴패니언 문서에 노출하는 최소 허용 연결 정보.
 * 서버 출처·호스트·포트·인증서 지문·쿠키·토큰은 절대 싣지 않는다.
 */
export interface CompanionConnectionDescriptor {
  readonly id: string;
  readonly kind: CompanionConnectionKind;
  readonly label: string;
  /** 이 머신이 든 함대의 대표 연결. 스스로 대표면 없다. */
  readonly fleetId?: string;
}

/**
 * macOS 비활성 오버레이(`focusable: false`, `setIgnoreMouseEvents(true, { forward: true })`)에
 * 전달하는 오버레이 로컬 DIP 포인터 위치. 오버레이 영역 밖이거나 대화 창에 가려지면 `inside: false`다.
 */
export type CompanionOverlayPointerState =
  | { readonly inside: true; readonly x: number; readonly y: number }
  | { readonly inside: false };

export const DEFAULT_COMPANION_SHORTCUT_ACCELERATOR = "Alt+Shift+M";

export type CompanionShortcutStatus = "registered" | "conflict" | "disabled";

export interface CompanionShortcutState {
  readonly enabled: boolean;
  readonly accelerator: string;
  readonly status: CompanionShortcutStatus;
}

export interface CompanionSetShortcutInput {
  readonly enabled?: boolean;
  readonly accelerator?: string;
}

export interface CompanionStateSnapshot {
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly snoozed?: boolean;
  /** 제독이 바탕화면에 나가 있어 콘솔의 상단 아바타를 흐리게 남긴다. */
  readonly admiralAway?: boolean;
  readonly paused?: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  /** 컴패니언이 따르는 서버. 시작할 때 고른 서버이고, 고르지 않았으면 집 서버다. */
  readonly serverConnectionId?: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly displays?: readonly CompanionDisplayDescriptor[];
  readonly chatOpen: boolean;
  /** 채팅이 열려 있으면 어느 서버의 제독과 이야기하는지. */
  readonly chatConnectionId: string | null;
  /** 갑판에 제독이 함께 선다. 갑판이 걷힐 때까지 바탕화면의 제독은 내린다. */
  readonly chatPlanning: boolean;
  /** 콘솔 창 안에 제독이 앉아 있다. 그동안 바탕화면의 제독은 숨는다. */
  readonly chatAvatarHeld?: boolean;
  /** 채팅 창이 그려져 앞에 있다. 퀵 입력은 카드가 제자리에 그려진 뒤에야 참이다. */
  readonly chatInFront: boolean;
  /** 채팅과 바탕화면 사이를 오가는 제독. 바탕화면의 창이 그린다. */
  readonly avatarFlight?: CompanionAvatarFlight;
  /** 컴패니언 대화 창이 지금 플로우를 보이고 있다. */
  readonly flowOpen?: boolean;
  /** 더 월드가 화면에 보이는 동안 바탕화면 제독이 물러나 있다. */
  readonly worldHidden?: boolean;
  readonly shortcut?: CompanionShortcutState;
  readonly preferences?: CompanionBehaviorPreferences;
  readonly motion?: ConsoleMotionLevel;
  readonly batteryStillActive?: boolean;
  /** 바탕화면에 꺼내 둔 사령관들. 없으면 싣지 않는다. */
  readonly commodores?: readonly CompanionOutCommodore[];
  /** 바탕화면에 펼친 두 칸. 모두 접혀 있으면 싣지 않는다. */
  readonly desk?: CompanionDeskState;
  /** 전체 채팅에 읽지 않은 말이 있다. */
  readonly feedUnread?: true;
  /** 같은 모니터에 떠 있는 콘솔 창이 덮는 자리(작업 영역 기준 DIP). 꺼낸 사령관·단체방이 비켜 서거나 숨는 데 쓴다. */
  readonly consoleObstacle?: CompanionBounds;
}

/** `commodore`가 없으면 제독이다. 단체방이면 사이드바 줄의 이름(`taskforceRowId`), 전체 채팅이면 `FLEET_FEED_ROW_ID`가 사령관 자리에 든다. */
export interface CompanionDeskPerson {
  readonly commodore?: CompanionCommodoreRef;
}

/** 가운데 칸에 선 것. 모델과 설정처럼 대화도 플로우도 월드도 아닌 화면은 `page`다. */
export type CompanionDeskView = "talk" | "flow" | "world" | "page";

/** 바탕화면의 두 칸이 자리를 잡은 뒤 덮는 곳. 작업 영역 왼쪽 위에서 잰다. 접힌 칸은 싣지 않는다. */
export interface CompanionDeskState {
  /** 왼쪽 칸의 오른쪽 끝. */
  readonly left?: number;
  readonly center?: CompanionBounds;
  /** 가운데 칸이 펼쳐져 있을 때 거기 선 것. */
  readonly view?: CompanionDeskView;
  /** 가운데 칸에 플로우를 연 주인. 제독이면 `{}`이고 사령관·단체방이면 그 참조다. */
  readonly flow?: CompanionDeskPerson;
  /** 가운데의 대화 옆에 일(작전, 목표)을 펼쳐 둔 사람. */
  readonly work?: CompanionDeskPerson;
}

/** 제독 곁의 「목록」(`left`)이나 캐릭터 발밑의 칩(`work`)을 눌렀다. */
export type CompanionDeskToggleInput =
  | { readonly part: "left" }
  | ({ readonly part: "work" } & CompanionDeskPerson);

/** 칸마다 사람이 고정해 두었는가. 고정하지 않은 칸은 두 칸 밖을 누르면 닫힌다. */
export interface CompanionDeskPins {
  readonly left: boolean;
  readonly center: boolean;
}

/** 화면 안에서 칸을 펴거나 접거나 고정했다. 싣지 않은 칸은 그대로 둔다. */
export interface CompanionDeskPatch {
  readonly left?: boolean;
  readonly center?: boolean;
  readonly pins?: Partial<CompanionDeskPins>;
  /** 두 칸 밖을 눌렀다. 고정하지 않은 칸이 모두 닫힌다. */
  readonly outside?: true;
  /** 가운데에 전체 채팅을 세운다. */
  readonly feed?: true;
}

/** 화면이 그린 두 칸. `rects`는 누를 수 있는 자리이고 창 왼쪽 위에서 잰다. 나머지는 자리를 잡은 뒤의 값이다. */
export interface CompanionDeskShape {
  readonly rects: readonly CompanionBounds[];
  /** 왼쪽 칸이 화면 끝에서부터 차지하는 폭. 접혔으면 0이다. */
  readonly left: number;
  readonly center: CompanionBounds | null;
  readonly view: CompanionDeskView | null;
  /** 가운데 칸에서 지금 말하고 있는 사람. 아무와도 말하지 않으면 `null`이다. */
  readonly talking: CompanionDeskPerson | null;
  /** 그 사람의 일을 대화 옆에 펼쳐 두었다. */
  readonly working?: true;
  /** 마지막으로 따른 `CompanionDeskAsk`. 그 전에 잰 값으로 새 상태를 덮지 않게 한다. */
  readonly heard: number;
  /** 움직임이 끝났다. 모두 접혔으면 창을 거둬도 된다. */
  readonly settled?: true;
}

/** 가운데 칸에 무엇을 세우라는 말. `seq`가 늘 때마다 한 번 따른다. */
export interface CompanionDeskAsk {
  readonly seq: number;
  /** `talk`는 가운데에 그 사람과의 대화를, `flow`는 가운데에 플로우를 세운다. */
  readonly to: "talk" | "flow";
  /** `commodoreId`가 없으면 제독이다. */
  readonly person: { readonly connectionId: string | null; readonly commodoreId?: string };
  readonly notice?: AdmiralTalkNotice;
  /** 답을 기다리는 첫 질문으로 간다. */
  readonly ask?: true;
  /** 마지막 답이 시작하는 자리를 보인다. */
  readonly latest?: true;
}

/** 바탕화면의 두 칸 가운데 펼 것. 모두 거짓이면 물러나는 중이다. */
export interface CompanionDeskTarget {
  readonly left: boolean;
  readonly center: boolean;
  /** 가운데 칸이 커지며 나오고 돌아갈 자리. 창 왼쪽 위에서 잰다. 제독이 없으면 `null`이다. */
  readonly from: { readonly x: number; readonly y: number } | null;
  readonly ask?: CompanionDeskAsk;
  readonly pins: CompanionDeskPins;
  /** 제독을 재우며 한꺼번에 접었다. 좁아서 밀려나 있던 칸도 되돌리지 않는다. */
  readonly dismissed?: boolean;
  /** 밖을 눌러 접었다. 밀려나 있던 칸 가운데 고정하지 않은 것은 되돌리지 않는다. */
  readonly outside?: boolean;
}

/** 메인 창에서 컴패니언 대화 창을 열 때 넘기는 요청. */
export interface CompanionOpenChatInput {
  readonly connectionId?: string;
  readonly openMode?: "chat" | "ask" | "plan" | "deck";
  readonly notice?: { readonly kind: "approval" | "ask" | "review"; readonly id: string };
}

/** 메인 창에서 컴패니언 대화 창의 플로우를 열 때 넘기는 요청. */
export interface CompanionOpenFlowInput {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly taskforceId?: string;
  readonly searchQuery?: string;
  readonly clearCommodoreFilter?: boolean;
  readonly whole?: boolean;
  readonly direct?: boolean;
}

/** 메인 프로세스가 컴패니언 대화 창에 전달하는 플로우 지시. `nonce`가 바뀔 때마다 적용한다. */
export interface CompanionFlowRequest extends CompanionOpenFlowInput {
  readonly nonce: number;
  readonly action?: "open" | "leave";
}

/** 제독과 말하는 자리의 지금 상태. 규칙은 메인 프로세스가 콘솔과 같은 `stepAdmiralTalk`으로 돌린다. */
export interface CompanionChatTarget {
  readonly talk: AdmiralTalk;
  /** 콘솔 창(`talk.form === "chat"`)이 열려 있는 동안 투명 패널에 함께 띄운 퀵 입력의 상태. */
  readonly quickTalk?: AdmiralTalk;
  /** 퀵 입력이 꺼낸 사령관의 것이면 그 사령관. 콘솔이 닫혀 있으면 `talk`가, 열려 있으면 `quickTalk`가 그 사령관과의 상태다. */
  readonly commodore?: CompanionCommodoreRef;
  /** 퀵 입력이 사령관의 것인 동안 제독 곁에 남은 말. */
  readonly admiralWords?: AdmiralTalk["words"];
  /** 퀵 입력을 쓰지 않는 사령관들 곁에 남은 말. */
  readonly commodoreWords?: readonly (CompanionCommodoreRef & { readonly words: NonNullable<AdmiralTalk["words"]> })[];
  readonly connectionId: string | null;
  /** 화면 문서 왼쪽 위에서 잰 카드의 자리. */
  readonly card: CompanionBounds;
  /** 퀵 입력이 선 자리. 작업 영역 왼쪽 위에서 잰다. */
  readonly quickBounds?: CompanionBounds;
  /** 퀵 입력 카드와 위 말풍선까지 합친 자리. 제독 머리 위 완료 글이 비켜 서는 데 쓴다. */
  readonly quickOccupied?: CompanionBounds;
  /** 퀵 입력 카드 기준으로 제독이 서 있는 쪽. 말풍선 정렬과 꼬리 방향에 쓴다. */
  readonly quickSide?: "left" | "right" | "center";
  /** 퀵 입력이 닫히며 물러나는 중이다. 창을 숨기기 전에 부드럽게 걷는다. */
  readonly quickClosing?: true;
  /** 키보드로 펴는 두 갈래가 설 자리. 창 왼쪽 위에서 잰다. */
  readonly ways?: AdmiralWaysPlacement;
  /** `card`가 안쪽에서 잰 높이로 정해졌다. 그전의 퀵 카드는 보이지 않는다. */
  readonly measured?: true;
  /** 접었지만 제독 곁의 말이 아직 그려지지 않았다. 카드는 남고 말은 카드 크기로 기다린다. */
  readonly folding?: true;
  /** 작전 입안의 갑판이 설 자리. */
  readonly deck?: CompanionDeckTarget;
  /** 콘솔이 닫히는 중이다. 제독이 떠날 때까지 보던 화면을 그대로 둔다. */
  readonly chatClosing?: true;
  /** 콘솔에서 보낸 플로우 열기·닫기 요청. */
  readonly flowRequest?: CompanionFlowRequest;
  /** 가린 창의 번호. 이 상태의 그림이 화면에 오르면 `chatReady`의 `drawn`으로 돌려준다. */
  readonly veil?: number;
  /** 다른 앱에 갔다가 채팅으로 돌아올 때마다 는다. 창 안을 눌러 돌아온 것은 세지 않는다. */
  readonly returned?: number;
  /**
   * 채팅 안에서 제독이 앉는 자리. `vacant`면 제독이 바탕화면에 나가 있어 비워 둔다. `ask`면 자리를 재어 `chatSeat`으로 알린다.
   * 비우거나 돌아와 앉은 그림이 화면에 오르면 `shown`으로 알린다.
   */
  readonly seat?: { readonly seq: number; readonly vacant?: true; readonly ask?: true };
  /** 바탕화면에 펼친 두 칸. 콘솔 창에 있거나 모두 다 물러났으면 싣지 않는다. */
  readonly desk?: CompanionDeskTarget;
  /** 이번에 연 콘솔은 가운데 칸에서 보던 것을 그대로 잇는다. 새로 고른 것이 없다. */
  readonly carried?: true;
  /** 콘솔이 열린 채 칩을 누를 때마다 `seq`가 는다. 그 주인의 대화가 콘솔에 섰을 때 우측 패널을 편다. */
  readonly openSidePanel?: { readonly seq: number; readonly commodoreId: string | null };
}

/** 채팅 문서 왼쪽 위에서 잰 발 중앙과 크기(DIP). 앉은 제독이 없으면 `null`이다. */
export interface CompanionChatSeatInput {
  readonly seq: number;
  readonly spot?: CompanionAvatarSpot | null;
  readonly shown?: true;
}

/** 발 중앙의 자리와 그림의 한 변. */
export interface CompanionAvatarSpot {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/** 창을 열거나 창으로 돌아오면 들어가고(`in`), 닫거나 다른 앱으로 가면 나온다(`out`). `seat`은 작업 영역에서 잰 창 안의 자리다. */
export interface CompanionAvatarFlight {
  readonly seq: number;
  readonly way: "out" | "in";
  readonly seat: CompanionAvatarSpot;
}

export interface CompanionAvatarFlightInput {
  readonly seq: number;
  /** `drawn`은 떠날 자리에 그려졌다는 뜻이다. */
  readonly phase: "drawn" | "landed";
  /** 사이드바를 오가는 사령관이면 그 사령관. */
  readonly commodore?: CompanionCommodoreRef;
}

/** `veil` 번호와 함께 받은 상태의 그림이 화면에 올랐다. */
export interface CompanionChatReadyInput {
  readonly drawn: number;
}

export interface CompanionDeckTarget {
  /** 작업 영역의 화면 좌표와 크기. */
  readonly area: CompanionBounds;
  readonly anchor: CompanionAnchor | null;
  /** 제독을 끌어 갑판째 여기로 옮겼다. 바탕화면의 제독도 여기로 옮겨 선다. */
  readonly placed?: true;
  /** 퀵 입력에서 넓어졌으면 그 카드의 자리. 작업 영역 왼쪽 위에서 잰다. */
  readonly from?: CompanionBounds;
}

/** 갑판에서 누를 수 있는 자리와, 제독을 끌어 옮긴 자리. */
export interface CompanionDeckInput {
  /** 창 왼쪽 위에서 잰다. */
  readonly rects: readonly CompanionBounds[];
  /** 움직이는 중이라 창을 모양대로 자르지 않는다. */
  readonly moving: boolean;
  readonly anchor?: CompanionAnchor;
  /** 아직 끌고 있다. `anchor`가 다른 모니터로 넘어갔을 때만 창이 따라간다. */
  readonly dragging?: true;
  /** 갑판에 선 제독이 그려졌다. 처음 그리는 데 몇 초가 걸릴 수 있어, 그때까지 바탕화면의 제독이 남는다. */
  readonly drawn?: true;
  /** 갑판에 선 제독의 자리. 작업 영역 왼쪽 위에서 잰다. */
  readonly star?: CompanionAvatarSpot;
  /** 접는 움직임이 끝났다. 창을 거둔다. */
  readonly gone?: true;
}

/** 퀵 입력의 높이와, 카드 밖으로 편 것이 네 쪽으로 넘친 만큼. */
export interface CompanionQuickSizeInput {
  readonly height: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  /** 이 높이의 카드가 화면에 그려졌다. */
  readonly drawn: boolean;
  /** 카드 밖에 띄운 말풍선 각각의 자리(창 왼쪽 위 DIP). 빈 곳 클릭 통과와 Windows 창 모양에 쓴다. */
  readonly bubbles?: readonly CompanionBounds[];
  /** 움직임 중 출발·도착·사라지는 말풍선까지 포함한 표시 영역(창 왼쪽 위 DIP). Windows 창 모양이 움직임을 자르지 않게 쓴다. */
  readonly bubbleVisuals?: readonly CompanionBounds[];
}

export interface CompanionPickedImages {
  readonly files: readonly { readonly name: string; readonly type: string; readonly data: Uint8Array }[];
}

export interface CompanionReportAnchorInput {
  readonly anchor: CompanionAnchor | null;
}

export interface CompanionTalkInput {
  readonly event: AdmiralTalkEvent;
  /** 꺼낸 사령관에게서 일어난 일이면 그 사령관. `connectionId`와 함께 준다. */
  readonly commodoreId?: string;
  readonly connectionId?: string;
  readonly anchor?: CompanionAnchor;
  /** 콘솔 창과 동시에 띄운 퀵 입력에서 일어난 일이다. */
  readonly surface?: "quick";
}

/**
 * 메인 창에서 사령관·목표 대신 세울 화면. `section`은 모델 페이지에만 적용한다.
 * `flow`는 모든 사령관의 목표를 보는 플로우다. 이제 채팅창 안에 서므로 여기서 보내지 않고, 받는 쪽만 남긴다. `archive`는 설정의 보관함이다.
 */
export type CompanionMainWindowSurface = "models" | "admiral" | "taskforce" | "flow" | "archive";
export type CompanionModelsSection = "pool" | "providers";

export interface CompanionOpenMainWindowInput {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly askId?: string;
  /** 주면 메인 창이 그 화면을 연다 — 컴패니언 「설정」 카드의 「모델에서 담기」가 모델 페이지를 연다. */
  readonly surface?: CompanionMainWindowSurface;
  /** 모델 페이지의 탭. */
  readonly section?: CompanionModelsSection;
  /** `surface`가 `taskforce`일 때 열 태스크포스. */
  readonly taskforceId?: string;
}

/** `companion.focusCommodore` 페이로드 — 메인 창이 열면서 고를 서버·사령관·목표, 또는 세울 화면. */
export interface CompanionFocusTarget {
  readonly connectionId?: string;
  readonly commodoreId?: string;
  readonly objectiveId?: string;
  readonly askId?: string;
  readonly surface?: CompanionMainWindowSurface;
  readonly section?: CompanionModelsSection;
  readonly taskforceId?: string;
}

/** 바탕화면에 제독이 나와 있는가. 콘솔로 돌아가는 비행 중에는 도착할 때까지 남는다. */
export function showsAdmiral(state: {
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly snoozed?: boolean | undefined;
  readonly avatarFlight?: CompanionAvatarFlight | undefined;
}): boolean {
  return state.enabled && state.overlayVisible && (state.snoozed !== true || state.avatarFlight?.way === "in");
}

/** 제독이 입안의 갑판에 서 있는가. 갑판이 그려진 뒤부터 다 내려갈 때까지 바탕화면의 몸을 내려 둘로 보이지 않게 한다. */
export function isAdmiralOnDeck(state: {
  readonly chatPlanning?: boolean | undefined;
  readonly chatOpen: boolean;
  readonly chatInFront?: boolean | undefined;
}): boolean {
  return state.chatPlanning === true && (state.chatInFront === true || !state.chatOpen);
}

/** 투명 오버레이 문서(`fleet-desktop://app/companion-overlay.html`) 전용 최소 부트스트랩. */
export interface CompanionOverlayBootstrapData {
  readonly schemaVersion: 1;
  readonly document: "companion-overlay";
  readonly platform: "darwin" | "win32" | "unknown";
  readonly locale: string;
  readonly theme: "dark" | "light";
  readonly enabled: boolean;
  readonly overlayVisible: boolean;
  readonly snoozed?: boolean;
  /** 제독이 바탕화면에 나가 있어 콘솔의 상단 아바타를 흐리게 남긴다. */
  readonly admiralAway?: boolean;
  readonly paused?: boolean;
  readonly mainWindowVisible: boolean;
  readonly homeConnectionId: string | null;
  /** 컴패니언이 따르는 서버. 시작할 때 고른 서버이고, 고르지 않았으면 집 서버다. */
  readonly serverConnectionId?: string | null;
  readonly connections?: readonly CompanionConnectionDescriptor[];
  readonly displays?: readonly CompanionDisplayDescriptor[];
  readonly workArea: CompanionWorkArea;
  readonly chatOpen: boolean;
  /** `CompanionStateSnapshot`의 같은 값. */
  readonly chatPlanning: boolean;
  readonly chatAvatarHeld?: boolean;
  readonly chatInFront: boolean;
  readonly avatarFlight?: CompanionAvatarFlight;
  readonly talk: AdmiralTalk;
  /** 사람이 마지막으로 놓은 제독의 자리. */
  readonly position?: CompanionSavedPosition;
  readonly preferences?: CompanionBehaviorPreferences;
  readonly motion?: ConsoleMotionLevel;
  /** 배터리 절전(`stillOnBattery`)으로 현재 가만히 모드가 강제 중인지 여부. */
  readonly batteryStillActive?: boolean;
  readonly shortcut?: CompanionShortcutState;
  readonly commodores?: readonly CompanionOutCommodore[];
  readonly desk?: CompanionDeskState;
  readonly feedUnread?: true;
  readonly consoleObstacle?: CompanionBounds;
}

export const COMPANION_COMMODORE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
export const COMPANION_OBJECTIVE_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
const COMPANION_SHORTCUT_MODIFIERS = new Set([
  "Command",
  "Cmd",
  "Control",
  "Ctrl",
  "CommandOrControl",
  "CmdOrCtrl",
  "Alt",
  "Option",
  "AltGr",
  "Shift",
  "Super",
  "Meta",
]);
const COMPANION_SHORTCUT_KEY_PATTERN = /^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Tab|Enter|Return|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|Plus|Minus|Period|Comma|Slash|Backslash|BracketLeft|BracketRight|Semicolon|Quote|Backquote)$/u;
const MAX_DISPLAY_LABEL_LENGTH = 120;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/u;
const MIN_ANCHOR_COORD = -16_384;
const MAX_ANCHOR_COORD = 32_768;

export function isValidCompanionObjectiveId(value: unknown): value is string {
  return typeof value === "string"
    && value !== "."
    && value !== ".."
    && COMPANION_OBJECTIVE_ID_PATTERN.test(value);
}

export function isValidCompanionShortcutAccelerator(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64 || CONTROL_CHAR_PATTERN.test(trimmed)) return false;
  const parts = trimmed.split("+");
  if (parts.length < 2 || parts.length > 4) return false;
  const key = parts[parts.length - 1]!;
  if (!COMPANION_SHORTCUT_KEY_PATTERN.test(key)) return false;
  const seen = new Set<string>();
  for (let i = 0; i < parts.length - 1; i += 1) {
    const mod = parts[i]!;
    if (!COMPANION_SHORTCUT_MODIFIERS.has(mod) || seen.has(mod)) return false;
    seen.add(mod);
  }
  return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateEmptyObject(raw: unknown): Record<string, never> | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  return Object.keys(raw).length === 0 ? {} : null;
}

export function isValidCompanionCommodoreId(value: unknown): value is string {
  return typeof value === "string"
    && value !== "."
    && value !== ".."
    && COMPANION_COMMODORE_ID_PATTERN.test(value);
}

/** 바탕화면에 꺼낼 수 있는 이름인가. 사령관만 받는 자리에는 `isValidCompanionCommodoreId`를 쓴다. */
export function isValidCompanionOutId(value: unknown): value is string {
  return isValidCompanionCommodoreId(value) || (typeof value === "string" && companionRoomId(value) !== null);
}

export function sanitizeCompanionConnectionLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/gu, "").trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > MAX_DISPLAY_LABEL_LENGTH ? cleaned.slice(0, MAX_DISPLAY_LABEL_LENGTH) : cleaned;
}

function validateSetEnabledArgs(raw: unknown): { readonly enabled: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.enabled !== "boolean") return null;
  return { enabled: raw.enabled };
}

function validateSetSnoozedArgs(raw: unknown): CompanionSetSnoozedInput | null {
  if (!isPlainRecord(raw) || typeof raw.snoozed !== "boolean") return null;
  if (raw.seat === undefined) return { snoozed: raw.snoozed };
  const seat = readSpot(raw.seat);
  return seat && { snoozed: raw.snoozed, seat };
}

export function readCompanionCommodoreRef(raw: unknown): CompanionCommodoreRef | null {
  if (!isPlainRecord(raw) || !isValidConnectionId(raw.connectionId) || !isValidCompanionOutId(raw.commodoreId)) return null;
  return { connectionId: raw.connectionId, commodoreId: raw.commodoreId };
}

function validateSetCommodoreOutArgs(raw: unknown): CompanionSetCommodoreOutInput | null {
  const ref = readCompanionCommodoreRef(raw);
  if (!ref || !isPlainRecord(raw) || typeof raw.out !== "boolean") return null;
  if (raw.seat === undefined) return { ...ref, out: raw.out };
  const seat = readSpot(raw.seat);
  return seat && { ...ref, out: raw.out, seat };
}

function validateReportViewedCommodoreArgs(raw: unknown): { readonly commodore: CompanionCommodoreRef | null } | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.commodore === null) return { commodore: null };
  const commodore = readCompanionCommodoreRef(raw.commodore);
  return commodore && { commodore };
}

function validateReportUnreadArgs(raw: unknown): CompanionUnreadInput | null {
  const ref = readCompanionCommodoreRef(raw);
  return ref && isPlainRecord(raw) && typeof raw.unread === "boolean" ? { ...ref, unread: raw.unread } : null;
}

export interface CompanionSetWorldVisibleInput {
  readonly visible: boolean;
  /** 콘솔이 더 월드 화면을 열고 있는가(최소화·가려짐 상태여도 참). */
  readonly active?: boolean;
}

function validateSetWorldVisibleArgs(raw: unknown): CompanionSetWorldVisibleInput | null {
  if (!isPlainRecord(raw) || typeof raw.visible !== "boolean") return null;
  if (raw.active !== undefined && typeof raw.active !== "boolean") return null;
  return raw.active === undefined ? { visible: raw.visible } : { visible: raw.visible, active: raw.active };
}

function validateReportFlowOpenArgs(raw: unknown): { readonly open: boolean } | null {
  if (!isPlainRecord(raw) || typeof raw.open !== "boolean") return null;
  return { open: raw.open };
}

function validateOpenChatArgs(raw: unknown): CompanionOpenChatInput | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  const { connectionId, openMode, notice } = raw;
  if (connectionId !== undefined && !isValidConnectionId(connectionId)) return null;
  if (openMode !== undefined && openMode !== "chat" && openMode !== "ask" && openMode !== "plan" && openMode !== "deck") return null;
  let validNotice: CompanionOpenChatInput["notice"];
  if (notice !== undefined) {
    if (!isPlainRecord(notice)) return null;
    const { kind, id } = notice;
    if ((kind !== "approval" && kind !== "ask" && kind !== "review") || typeof id !== "string" || id.length === 0 || id.length > 256) return null;
    validNotice = { kind, id };
  }
  return {
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(openMode !== undefined ? { openMode } : {}),
    ...(validNotice !== undefined ? { notice: validNotice } : {}),
  };
}

function validateOpenFlowArgs(raw: unknown): CompanionOpenFlowInput | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  const { connectionId, commodoreId, taskforceId, searchQuery, clearCommodoreFilter, whole, direct } = raw;
  if (connectionId !== undefined && !isValidConnectionId(connectionId)) return null;
  if (commodoreId !== undefined && !isValidCompanionCommodoreId(commodoreId)) return null;
  if (taskforceId !== undefined && (typeof taskforceId !== "string" || !TASKFORCE_ID.test(taskforceId))) return null;
  if (searchQuery !== undefined && (typeof searchQuery !== "string" || searchQuery.length > 256)) return null;
  if (clearCommodoreFilter !== undefined && typeof clearCommodoreFilter !== "boolean") return null;
  if (whole !== undefined && typeof whole !== "boolean") return null;
  if (direct !== undefined && typeof direct !== "boolean") return null;
  return {
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(taskforceId !== undefined ? { taskforceId } : {}),
    ...(searchQuery !== undefined ? { searchQuery } : {}),
    ...(clearCommodoreFilter !== undefined ? { clearCommodoreFilter } : {}),
    ...(whole !== undefined ? { whole } : {}),
    ...(direct !== undefined ? { direct } : {}),
  };
}

export interface CompanionPointerInput {
  readonly passthrough: boolean;
  /** Windows에서 그려진 제독과 그 곁에 펼친 것들. 창 안의 DIP 좌표다. */
  readonly shape?: CompanionBounds[] | "drag";
}

function readShape(raw: unknown, limit: number): CompanionBounds[] | null {
  if (!Array.isArray(raw) || raw.length > limit) return null;
  const shape: CompanionBounds[] = [];
  for (const rect of raw) {
    if (!isPlainRecord(rect)) return null;
    const { x, y, width, height } = rect;
    if (!isSpan(x, MAX_ANCHOR_COORD) || !isSpan(y, MAX_ANCHOR_COORD) ||
        !isSpan(width, MAX_ANCHOR_COORD, 1) || !isSpan(height, MAX_ANCHOR_COORD, 1) ||
        ![x, y, width, height].every(Number.isInteger)) return null;
    shape.push({ x, y, width, height });
  }
  return shape;
}

function validateSetPointerPassthroughArgs(raw: unknown): CompanionPointerInput | null {
  if (!isPlainRecord(raw) || typeof raw.passthrough !== "boolean") return null;
  if (raw.shape === undefined) return { passthrough: raw.passthrough };
  if (raw.shape === "drag") return { passthrough: false, shape: "drag" };
  const shape = readShape(raw.shape, 32);
  return shape && { passthrough: raw.passthrough, shape };
}

/** 말풍선, 사령관, 펼친 메뉴까지 센다. */
const MAX_DECK_RECTS = 96;

function validateDeckArgs(raw: unknown): CompanionDeckInput | null {
  if (!isPlainRecord(raw) || typeof raw.moving !== "boolean") return null;
  const rects = readShape(raw.rects, MAX_DECK_RECTS);
  const anchor = raw.anchor === undefined ? undefined : validateAnchor(raw.anchor);
  if (!rects || anchor === null || (raw.gone !== undefined && raw.gone !== true) || (raw.dragging !== undefined && raw.dragging !== true) || (raw.drawn !== undefined && raw.drawn !== true)) return null;
  const star = raw.star === undefined ? undefined : readSpot(raw.star);
  if (star === null) return null;
  return { rects, moving: raw.moving, ...(anchor ? { anchor } : {}), ...(raw.dragging ? { dragging: true as const } : {}), ...(raw.drawn ? { drawn: true as const } : {}), ...(star ? { star } : {}), ...(raw.gone ? { gone: true as const } : {}) };
}

function readDeskPerson(raw: unknown): CompanionDeskPerson | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.commodore === undefined) return {};
  const commodore = readCompanionCommodoreRef(raw.commodore);
  return commodore && { commodore };
}

function validateDeskToggleArgs(raw: unknown): CompanionDeskToggleInput | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.part === "left") return raw.commodore === undefined ? { part: "left" } : null;
  const person = raw.part === "work" ? readDeskPerson(raw) : null;
  return person && { part: "work", ...person };
}

function readDeskSides({ left, center }: Record<string, unknown>): Partial<CompanionDeskPins> | null {
  for (const value of [left, center]) if (value !== undefined && typeof value !== "boolean") return null;
  return {
    ...(typeof left === "boolean" ? { left } : {}),
    ...(typeof center === "boolean" ? { center } : {}),
  };
}

function validateDeskPatchArgs(raw: unknown): CompanionDeskPatch | null {
  if (!isPlainRecord(raw)) return null;
  const sides = readDeskSides(raw);
  const pins = raw.pins === undefined ? undefined : isPlainRecord(raw.pins) ? readDeskSides(raw.pins) : null;
  if (!sides || pins === null || (raw.outside !== undefined && raw.outside !== true) || (raw.feed !== undefined && raw.feed !== true)) return null;
  return { ...sides, ...(pins ? { pins } : {}), ...(raw.outside ? { outside: true as const } : {}), ...(raw.feed ? { feed: true as const } : {}) };
}

function validateDeskShapeArgs(raw: unknown): CompanionDeskShape | null {
  if (!isPlainRecord(raw) || !isSpan(raw.left, MAX_ANCHOR_COORD) || !isSeq(raw.heard)) return null;
  const { left, view, heard } = raw;
  const rects = readShape(raw.rects, MAX_DECK_RECTS);
  const center = raw.center === null ? [] : readShape([raw.center], 1);
  const talking = raw.talking === null ? undefined : readDeskPerson(raw.talking);
  if (!rects || !center || talking === null || (raw.working !== undefined && raw.working !== true) || (raw.settled !== undefined && raw.settled !== true)) return null;
  if (view !== null && view !== "talk" && view !== "flow" && view !== "world" && view !== "page") return null;
  return { rects, left, center: center[0] ?? null, view, talking: talking ?? null, heard, ...(raw.working ? { working: true as const } : {}), ...(raw.settled ? { settled: true as const } : {}) };
}

function validateAnchor(raw: unknown): CompanionAnchor | null {
  if (!isPlainRecord(raw)) return null;
  const { x, y, actorSize } = raw;
  if (actorSize !== undefined && (typeof actorSize !== "number" || !isValidCompanionActorSize(actorSize))) return null;
  if (
    typeof x !== "number"
    || typeof y !== "number"
    || !Number.isFinite(x)
    || !Number.isFinite(y)
    || x < MIN_ANCHOR_COORD
    || x > MAX_ANCHOR_COORD
    || y < MIN_ANCHOR_COORD
    || y > MAX_ANCHOR_COORD
  ) {
    return null;
  }
  return { x: Math.round(x), y: Math.round(y), ...(actorSize !== undefined ? { actorSize } : {}) };
}

function validateReportAnchorArgs(raw: unknown): CompanionReportAnchorInput | null {
  if (!isPlainRecord(raw) || !("anchor" in raw)) return null;
  if (raw.anchor === null) return { anchor: null };
  const anchor = validateAnchor(raw.anchor);
  return anchor ? { anchor } : null;
}

function validateTalkArgs(raw: unknown): CompanionTalkInput | null {
  if (!isPlainRecord(raw)) return null;
  const { connectionId, commodoreId, surface } = raw;
  if (connectionId !== undefined && !isValidConnectionId(connectionId)) return null;
  if (commodoreId !== undefined && (connectionId === undefined || !isValidCompanionOutId(commodoreId))) return null;
  if (surface !== undefined && surface !== "quick") return null;
  const event = readAdmiralTalkEvent(raw.event);
  const anchor = raw.anchor === undefined ? undefined : validateAnchor(raw.anchor);
  if (event === null || anchor === null) return null;
  return {
    event,
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(anchor !== undefined ? { anchor } : {}),
    ...(surface !== undefined ? { surface } : {}),
  };
}

const MAX_QUICK_SPAN = 4_000;
const isSpan = (value: unknown, limit = MAX_QUICK_SPAN, from = 0): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= from && value <= limit;

function validateQuickSizeArgs(raw: unknown): CompanionQuickSizeInput | null {
  if (!isPlainRecord(raw)) return null;
  const { height, top, right, bottom, left, drawn, bubbles, bubbleVisuals } = raw;
  if (!(isSpan(height) && isSpan(top) && isSpan(right) && isSpan(bottom) && isSpan(left) && typeof drawn === "boolean")) {
    return null;
  }
  const validBubbles = bubbles === undefined ? undefined : readShape(bubbles, 16);
  if (bubbles !== undefined && validBubbles === null) return null;
  const validVisuals = bubbleVisuals === undefined ? undefined : readShape(bubbleVisuals, 32);
  if (bubbleVisuals !== undefined && validVisuals === null) return null;
  return {
    height: Math.ceil(height),
    top: Math.ceil(top),
    right: Math.ceil(right),
    bottom: Math.ceil(bottom),
    left: Math.ceil(left),
    drawn,
    ...(validBubbles ? { bubbles: validBubbles } : {}),
    ...(validVisuals ? { bubbleVisuals: validVisuals } : {}),
  };
}

const isSeq = (raw: unknown): raw is number => typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0;

function readSpot(raw: unknown): CompanionAvatarSpot | null {
  if (!isPlainRecord(raw) || !isSpan(raw.x, MAX_ANCHOR_COORD, MIN_ANCHOR_COORD) || !isSpan(raw.y, MAX_ANCHOR_COORD, MIN_ANCHOR_COORD) || !isSpan(raw.size, 1_000, 1)) return null;
  return { x: raw.x, y: raw.y, size: raw.size };
}

function validateChatSeatArgs(raw: unknown): CompanionChatSeatInput | null {
  if (!isPlainRecord(raw) || !isSeq(raw.seq)) return null;
  const { seq, spot, shown } = raw;
  if (shown !== undefined) return shown === true ? { seq, shown } : null;
  if (spot === null) return { seq, spot };
  const read = readSpot(spot);
  return read && { seq, spot: read };
}

function validateAvatarFlightArgs(raw: unknown): CompanionAvatarFlightInput | null {
  if (!isPlainRecord(raw) || !isSeq(raw.seq)) return null;
  const commodore = raw.commodore === undefined ? undefined : readCompanionCommodoreRef(raw.commodore);
  if (commodore === null || (raw.phase !== "drawn" && raw.phase !== "landed")) return null;
  return { seq: raw.seq, phase: raw.phase, ...(commodore ? { commodore } : {}) };
}

function validateChatReadyArgs(raw: unknown): CompanionChatReadyInput | null {
  return isPlainRecord(raw) && isSeq(raw.drawn) ? { drawn: raw.drawn } : null;
}

export function isValidCompanionMotionMode(value: unknown): value is CompanionMotionMode {
  return value === "calm" || value === "lively" || value === "still";
}

export function isValidCompanionActorSize(value: unknown): value is CompanionActorSize {
  return value === "auto" || (
    typeof value === "number" && Number.isInteger(value)
    && value >= COMPANION_MIN_ACTOR_SIZE && value <= COMPANION_MAX_ACTOR_SIZE
  );
}

export function normalizeCompanionBehaviorPreferences(
  raw: unknown,
  fallback: CompanionBehaviorPreferences = DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
): CompanionBehaviorPreferences {
  if (!isPlainRecord(raw)) return { ...fallback };
  return {
    actorSize: isValidCompanionActorSize(raw.actorSize) ? raw.actorSize : fallback.actorSize,
    motionMode: isValidCompanionMotionMode(raw.motionMode) ? raw.motionMode : fallback.motionMode,
    hideOnFullScreen: typeof raw.hideOnFullScreen === "boolean" ? raw.hideOnFullScreen : fallback.hideOnFullScreen,
    stillOnBattery: typeof raw.stillOnBattery === "boolean" ? raw.stillOnBattery : fallback.stillOnBattery,
  };
}

function validateSetPreferencesArgs(raw: unknown): CompanionBehaviorPreferencesPatch | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.length > 4) return null;
  const patch: { actorSize?: CompanionActorSize; motionMode?: CompanionMotionMode; hideOnFullScreen?: boolean; stillOnBattery?: boolean } = {};
  for (const key of keys) {
    const value = raw[key];
    if (key === "motionMode") {
      if (!isValidCompanionMotionMode(value)) return null;
      patch.motionMode = value;
    } else if (key === "actorSize") {
      if (!isValidCompanionActorSize(value)) return null;
      patch.actorSize = value;
    } else if (key === "hideOnFullScreen" || key === "stillOnBattery") {
      if (typeof value !== "boolean") return null;
      patch[key] = value;
    } else {
      return null;
    }
  }
  return patch;
}

function validateSelectDisplayArgs(raw: unknown): { readonly displayId: number } | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== "displayId") return null;
  if (typeof raw.displayId !== "number" || !Number.isSafeInteger(raw.displayId)) return null;
  return { displayId: raw.displayId };
}

function validateSavePositionArgs(raw: unknown): CompanionDropInput | null {
  if (!isPlainRecord(raw)) return null;
  const { xRatio, yRatio } = raw;
  const anchor = raw.anchor === undefined ? undefined : validateAnchor(raw.anchor);
  const commodore = raw.commodore === undefined ? undefined : readCompanionCommodoreRef(raw.commodore);
  if (anchor === null || commodore === null) return null;
  if (typeof xRatio !== "number" || typeof yRatio !== "number" || !Number.isFinite(xRatio) || !Number.isFinite(yRatio)) {
    return null;
  }
  return {
    xRatio: Math.min(1, Math.max(0, xRatio)),
    yRatio: Math.min(1, Math.max(0, yRatio)),
    ...(anchor ? { anchor } : {}),
    ...(commodore ? { commodore } : {}),
  };
}

function validateSetShortcutArgs(raw: unknown): CompanionSetShortcutInput | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0 || keys.length > 2) return null;
  let enabled: boolean | undefined;
  let accelerator: string | undefined;
  for (const key of keys) {
    if (key === "enabled") {
      if (typeof raw.enabled !== "boolean") return null;
      enabled = raw.enabled;
    } else if (key === "accelerator") {
      if (!isValidCompanionShortcutAccelerator(raw.accelerator)) return null;
      accelerator = raw.accelerator.trim();
    } else {
      return null;
    }
  }
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(accelerator !== undefined ? { accelerator } : {}),
  };
}

function validateOpenMainWindowArgs(raw: unknown): CompanionOpenMainWindowInput | null {
  if (raw === undefined) return {};
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length === 0) return {};
  let connectionId: string | undefined;
  let commodoreId: string | undefined;
  let objectiveId: string | undefined;
  let askId: string | undefined;
  let surface: CompanionMainWindowSurface | undefined;
  let section: CompanionModelsSection | undefined;
  let taskforceId: string | undefined;
  for (const key of keys) {
    if (key === "connectionId") {
      if (raw.connectionId === undefined) continue;
      if (!isValidConnectionId(raw.connectionId)) return null;
      connectionId = raw.connectionId;
    } else if (key === "commodoreId") {
      if (raw.commodoreId === undefined) continue;
      if (!isValidCompanionCommodoreId(raw.commodoreId)) return null;
      commodoreId = raw.commodoreId;
    } else if (key === "objectiveId") {
      if (raw.objectiveId === undefined) continue;
      if (!isValidCompanionObjectiveId(raw.objectiveId)) return null;
      objectiveId = raw.objectiveId;
    } else if (key === "askId") {
      if (!isValidCompanionObjectiveId(raw.askId)) return null;
      askId = raw.askId;
    } else if (key === "surface") {
      if (raw.surface === undefined) continue;
      if (raw.surface !== "models" && raw.surface !== "admiral" && raw.surface !== "taskforce" && raw.surface !== "flow" && raw.surface !== "archive") return null;
      surface = raw.surface;
    } else if (key === "section") {
      if (raw.section === undefined) continue;
      if (raw.section !== "pool" && raw.section !== "providers") return null;
      section = raw.section;
    } else if (key === "taskforceId") {
      if (raw.taskforceId === undefined) continue;
      if (typeof raw.taskforceId !== "string" || !TASKFORCE_ID.test(raw.taskforceId)) return null;
      taskforceId = raw.taskforceId;
    } else {
      return null;
    }
  }
  if (section !== undefined && surface !== "models") return null;
  if ((surface === "taskforce") !== (taskforceId !== undefined)) return null;
  if ((surface === "admiral" || surface === "taskforce" || surface === "flow" || surface === "archive") && (commodoreId || objectiveId)) return null;
  if (askId && (!connectionId || !commodoreId || objectiveId || surface)) return null;
  return {
    ...(askId ? { askId } : {}),
    ...(connectionId !== undefined ? { connectionId } : {}),
    ...(commodoreId !== undefined ? { commodoreId } : {}),
    ...(objectiveId !== undefined ? { objectiveId } : {}),
    ...(surface !== undefined ? { surface } : {}),
    ...(section !== undefined ? { section } : {}),
    ...(taskforceId !== undefined ? { taskforceId } : {}),
  };
}

function defineCompanionAction<TName extends string, TArgs, TResult>(
  spec: Omit<BridgeActionSpec<TName, TArgs, TResult>, "_result">,
): BridgeActionSpec<TName, TArgs, TResult> {
  return spec;
}

export const COMPANION_BRIDGE_ACTIONS = {
  getState: defineCompanionAction<"companion.getState", Record<string, never>, CompanionStateSnapshot>({
    name: "companion.getState",
    budget: { capacity: 20, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay"],
    validate: validateEmptyObject,
  }),
  enter: defineCompanionAction<"companion.enter", Record<string, never>, { readonly ok: true }>({
    name: "companion.enter",
    budget: { capacity: 5, refillPerSecond: 1 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
  setEnabled: defineCompanionAction<"companion.setEnabled", { readonly enabled: boolean }, CompanionStateSnapshot>({
    name: "companion.setEnabled",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSetEnabledArgs,
  }),
  setPointerPassthrough: defineCompanionAction<
    "companion.setPointerPassthrough",
    CompanionPointerInput,
    { readonly ok: true }
  >({
    name: "companion.setPointerPassthrough",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSetPointerPassthroughArgs,
  }),
  /** 제독이나 채팅에서 일어난 일. 무엇이 열리고 닫히는지는 메인 프로세스가 공용 규칙으로 정한다. */
  talk: defineCompanionAction<"companion.talk", CompanionTalkInput, { readonly ok: true }>({
    name: "companion.talk",
    budget: { capacity: 40, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay"],
    validate: validateTalkArgs,
  }),
  /** 퀵 입력에 담긴 것의 높이가 바뀌었다. 창의 크기와 자리는 메인 프로세스가 정한다. */
  setQuickSize: defineCompanionAction<"companion.setQuickSize", CompanionQuickSizeInput, { readonly ok: true }>({
    name: "companion.setQuickSize",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateQuickSizeArgs,
  }),
  /** 갑판의 모양이 바뀌었다. 나머지 투명한 자리는 뒤 앱의 것이다. */
  setDeck: defineCompanionAction<"companion.setDeck", CompanionDeckInput, { readonly ok: true }>({
    name: "companion.setDeck",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateDeckArgs,
  }),
  /** 칩을 눌렀다. 펴고 접거나 주인을 바꾸는 것은 메인 프로세스가 정한다. */
  toggleDesk: defineCompanionAction<"companion.toggleDesk", CompanionDeskToggleInput, { readonly ok: true }>({
    name: "companion.toggleDesk",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateDeskToggleArgs,
  }),
  /** 화면 안에서 두 칸 가운데 하나를 펴거나 접거나 고정했다. 밖을 누른 것도 여기로 온다. */
  openDesk: defineCompanionAction<"companion.openDesk", CompanionDeskPatch, { readonly ok: true }>({
    name: "companion.openDesk",
    budget: { capacity: 40, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateDeskPatchArgs,
  }),
  /** 두 칸이 차지한 자리나 거기 선 것이 바뀌었다. */
  setDesk: defineCompanionAction<"companion.setDesk", CompanionDeskShape, { readonly ok: true }>({
    name: "companion.setDesk",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateDeskShapeArgs,
  }),
  /** 채팅 안에서 제독이 앉는 자리를 알린다. */
  chatSeat: defineCompanionAction<"companion.chatSeat", CompanionChatSeatInput, { readonly ok: true }>({
    name: "companion.chatSeat",
    budget: { capacity: 120, refillPerSecond: 60 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateChatSeatArgs,
  }),
  /** 채팅과 바탕화면 사이를 오가는 제독이 그려졌거나 도착했다. */
  avatarFlight: defineCompanionAction<"companion.avatarFlight", CompanionAvatarFlightInput, { readonly ok: true }>({
    name: "companion.avatarFlight",
    budget: { capacity: 60, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateAvatarFlightArgs,
  }),
  /** 어느 앱에서든 마우스 단추를 누르고 있는가. 끌던 것을 제독 위로 가져왔을 때 팝오버를 펴지 않는다. */
  pointerPressed: defineCompanionAction<"companion.pointerPressed", Record<string, never>, { readonly pressed: boolean }>({
    name: "companion.pointerPressed",
    budget: { capacity: 40, refillPerSecond: 30 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  /** 접은 카드의 자리에 제독 곁의 말이 그려졌다. 이제 카드를 거둔다. */
  wordsShown: defineCompanionAction<"companion.wordsShown", Record<string, never>, { readonly ok: true }>({
    name: "companion.wordsShown",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  /** 제독 곁의 말에서 사람이 누른 웹 링크를 기본 브라우저로 연다. */
  openLink: defineCompanionAction<"companion.openLink", { readonly url: string }, { readonly ok: true }>({
    name: "companion.openLink",
    budget: { capacity: 5, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateOpenExternalArgs,
  }),
  /** 채팅에 붙일 이미지를 고른다. 고른 파일의 내용만 돌려주고 경로는 싣지 않는다. */
  pickImages: defineCompanionAction<"companion.pickImages", Record<string, never>, CompanionPickedImages>({
    name: "companion.pickImages",
    budget: { capacity: 4, refillPerSecond: 0.5 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
  /** 이번에 연 그림이 화면에 올랐다. 메인 프로세스는 그때까지 창을 투명하게 둔다. */
  chatReady: defineCompanionAction<"companion.chatReady", CompanionChatReadyInput, { readonly ok: true }>({
    name: "companion.chatReady",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateChatReadyArgs,
  }),
  openMainWindow: defineCompanionAction<
    "companion.openMainWindow",
    CompanionOpenMainWindowInput,
    { readonly ok: true }
  >({
    name: "companion.openMainWindow",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay", "main"],
    validate: validateOpenMainWindowArgs,
  }),
  savePosition: defineCompanionAction<"companion.savePosition", CompanionDropInput, { readonly ok: true }>({
    name: "companion.savePosition",
    budget: { capacity: 30, refillPerSecond: 10 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSavePositionArgs,
  }),
  setShortcut: defineCompanionAction<
    "companion.setShortcut",
    CompanionSetShortcutInput,
    CompanionStateSnapshot
  >({
    name: "companion.setShortcut",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSetShortcutArgs,
  }),
  summonChat: defineCompanionAction<"companion.summonChat", Record<string, never>, { readonly ok: true }>({
    name: "companion.summonChat",
    budget: { capacity: 10, refillPerSecond: 3 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
  /** 콘솔 창에서 보고 있는 서버의 제독 대화 또는 입안을 컴패니언 창으로 연다. */
  openChat: defineCompanionAction<"companion.openChat", CompanionOpenChatInput, { readonly ok: boolean }>({
    name: "companion.openChat",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateOpenChatArgs,
  }),
  /** 콘솔 창에서 보고 있는 서버의 플로우를 컴패니언 창으로 연다. */
  openFlow: defineCompanionAction<"companion.openFlow", CompanionOpenFlowInput, { readonly ok: boolean }>({
    name: "companion.openFlow",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateOpenFlowArgs,
  }),
  /** 콘솔 창에서 ⌘B 등으로 컴패니언 창의 플로우를 닫는다. */
  closeFlow: defineCompanionAction<"companion.closeFlow", Record<string, never>, { readonly ok: true }>({
    name: "companion.closeFlow",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateEmptyObject,
  }),
  /** 사령관을 바탕화면에 꺼내거나 사이드바로 돌려보낸다. */
  setCommodoreOut: defineCompanionAction<"companion.setCommodoreOut", CompanionSetCommodoreOutInput, { readonly ok: true }>({
    name: "companion.setCommodoreOut",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay"],
    validate: validateSetCommodoreOutArgs,
  }),
  /** 콘솔 창이 지금 어느 사령관의 대화를 보이는가. 보고 있는 답은 바탕화면에 다시 띄우지 않는다. */
  reportViewedCommodore: defineCompanionAction<"companion.reportViewedCommodore", { readonly commodore: CompanionCommodoreRef | null }, { readonly ok: true }>({
    name: "companion.reportViewedCommodore",
    budget: { capacity: 40, refillPerSecond: 15 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateReportViewedCommodoreArgs,
  }),
  /** 꺼낸 단체방에 읽지 않은 답이 생겼거나 다 읽었다. 얼마나 읽었는지는 화면만 안다. */
  reportUnread: defineCompanionAction<"companion.reportUnread", CompanionUnreadInput, { readonly ok: true }>({
    name: "companion.reportUnread",
    budget: { capacity: 40, refillPerSecond: 15 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateReportUnreadArgs,
  }),
  /** 콘솔 창에 더 월드가 화면에 보이는 동안 바탕화면 제독을 내린다. */
  setWorldVisible: defineCompanionAction<"companion.setWorldVisible", CompanionSetWorldVisibleInput, { readonly ok: true }>({
    name: "companion.setWorldVisible",
    budget: { capacity: 40, refillPerSecond: 15 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateSetWorldVisibleArgs,
  }),
  /** 컴패니언 대화 창이 지금 플로우를 보이고 있는지 메인 프로세스에 알린다. */
  reportFlowOpen: defineCompanionAction<"companion.reportFlowOpen", { readonly open: boolean }, { readonly ok: true }>({
    name: "companion.reportFlowOpen",
    budget: { capacity: 40, refillPerSecond: 15 },
    detachedAllowed: false,
    allowedRoles: ["main"],
    validate: validateReportFlowOpenArgs,
  }),
  setSnoozed: defineCompanionAction<"companion.setSnoozed", CompanionSetSnoozedInput, CompanionStateSnapshot>({
    name: "companion.setSnoozed",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["main", "companion-overlay"],
    validate: validateSetSnoozedArgs,
  }),
  resetPosition: defineCompanionAction<"companion.resetPosition", Record<string, never>, { readonly ok: true }>({
    name: "companion.resetPosition",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  setPreferences: defineCompanionAction<
    "companion.setPreferences",
    CompanionBehaviorPreferencesPatch,
    CompanionStateSnapshot
  >({
    name: "companion.setPreferences",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    // 본 창 안에 선 제독도 같은 크기와 움직임을 쓴다.
    allowedRoles: ["main", "companion-overlay"],
    validate: validateSetPreferencesArgs,
  }),
  setMotion: defineCompanionAction<
    "companion.setMotion",
    { readonly motion: ConsoleMotionLevel },
    CompanionStateSnapshot
  >({
    name: "companion.setMotion",
    budget: { capacity: 20, refillPerSecond: 5 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: (raw) => isPlainRecord(raw) && Object.keys(raw).length === 1 && isConsoleMotionLevel(raw.motion)
      ? { motion: raw.motion } : null,
  }),
  selectDisplay: defineCompanionAction<
    "companion.selectDisplay",
    { readonly displayId: number },
    { readonly ok: true }
  >({
    name: "companion.selectDisplay",
    budget: { capacity: 10, refillPerSecond: 2 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSelectDisplayArgs,
  }),
  /** 끄는 커서가 다른 모니터로 넘어갔다. 창을 그 모니터로 옮긴다. */
  dragToDisplay: defineCompanionAction<
    "companion.dragToDisplay",
    { readonly displayId: number },
    { readonly ok: true }
  >({
    name: "companion.dragToDisplay",
    budget: { capacity: 30, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateSelectDisplayArgs,
  }),
  /** 옮겨 간 창에 제독을 그렸다. */
  displayDrawn: defineCompanionAction<"companion.displayDrawn", Record<string, never>, { readonly ok: true }>({
    name: "companion.displayDrawn",
    budget: { capacity: 30, refillPerSecond: 20 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateEmptyObject,
  }),
  /** 오버레이에 실제로 그려진 제독의 현재 자리를 메인 프로세스에 알린다. 보이지 않으면 null이다. */
  reportAnchor: defineCompanionAction<"companion.reportAnchor", CompanionReportAnchorInput, { readonly ok: true }>({
    name: "companion.reportAnchor",
    budget: { capacity: 120, refillPerSecond: 40 },
    detachedAllowed: false,
    allowedRoles: ["companion-overlay"],
    validate: validateReportAnchorArgs,
  }),
} as const;

export const COMPANION_BRIDGE_EVENTS = {
  "companion.stateChanged": {
    topic: "companion.stateChanged",
    subscribeMethod: "companionStateChanged",
    audience: ["main", "companion-overlay"],
  } as BridgeEventSpec<"companion.stateChanged", "companionStateChanged", CompanionStateSnapshot>,
  "companion.displayChanged": {
    topic: "companion.displayChanged",
    subscribeMethod: "companionDisplayChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.displayChanged",
    "companionDisplayChanged",
    { readonly workArea: CompanionWorkArea; readonly displays?: readonly CompanionDisplayDescriptor[] }
  >,
  "companion.chatTargetChanged": {
    topic: "companion.chatTargetChanged",
    subscribeMethod: "companionChatTargetChanged",
    audience: ["main", "companion-overlay"],
  } as BridgeEventSpec<"companion.chatTargetChanged", "companionChatTargetChanged", CompanionChatTarget>,
  "companion.themeChanged": {
    topic: "companion.themeChanged",
    subscribeMethod: "companionThemeChanged",
    audience: ["main", "companion-overlay"],
  } as BridgeEventSpec<"companion.themeChanged", "companionThemeChanged", { readonly theme: "dark" | "light" }>,
  "companion.localeChanged": {
    topic: "companion.localeChanged",
    subscribeMethod: "companionLocaleChanged",
    audience: ["main", "companion-overlay"],
  } as BridgeEventSpec<"companion.localeChanged", "companionLocaleChanged", { readonly locale: string }>,
  "companion.appearanceInvalidated": {
    topic: "companion.appearanceInvalidated",
    subscribeMethod: "companionAppearanceInvalidated",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.appearanceInvalidated",
    "companionAppearanceInvalidated",
    { readonly kind: CompanionAppearanceInvalidationKind; readonly connectionId?: string }
  >,
  "companion.pointerChanged": {
    topic: "companion.pointerChanged",
    subscribeMethod: "companionPointerChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.pointerChanged",
    "companionPointerChanged",
    CompanionOverlayPointerState
  >,
  "companion.focusCommodore": {
    topic: "companion.focusCommodore",
    subscribeMethod: "companionFocusCommodore",
    audience: ["main"],
  } as BridgeEventSpec<
    "companion.focusCommodore",
    "companionFocusCommodore",
    CompanionFocusTarget
  >,
  /** 바탕화면에서 사령관을 돌려보냈다. 화면은 사이드바의 자리를 재어 `setCommodoreOut`으로 답한다. */
  "companion.commodoreRecalled": {
    topic: "companion.commodoreRecalled",
    subscribeMethod: "companionCommodoreRecalled",
    audience: ["main"],
  } as BridgeEventSpec<"companion.commodoreRecalled", "companionCommodoreRecalled", CompanionCommodoreRef>,
  "companion.flowClosed": {
    topic: "companion.flowClosed",
    subscribeMethod: "companionFlowClosed",
    audience: ["main"],
  } as BridgeEventSpec<
    "companion.flowClosed",
    "companionFlowClosed",
    { readonly connectionId?: string | null }
  >,
  "companion.summonRequested": {
    topic: "companion.summonRequested",
    subscribeMethod: "companionSummonRequested",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.summonRequested",
    "companionSummonRequested",
    { readonly openMode?: "plan" }
  >,
  "companion.positionReset": {
    topic: "companion.positionReset",
    subscribeMethod: "companionPositionReset",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<"companion.positionReset", "companionPositionReset", Record<string, never>>,
  "companion.preferencesChanged": {
    topic: "companion.preferencesChanged",
    subscribeMethod: "companionPreferencesChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.preferencesChanged",
    "companionPreferencesChanged",
    { readonly preferences: CompanionBehaviorPreferences; readonly batteryStillActive?: boolean }
  >,
  "companion.motionChanged": {
    topic: "companion.motionChanged",
    subscribeMethod: "companionMotionChanged",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.motionChanged",
    "companionMotionChanged",
    { readonly motion: ConsoleMotionLevel }
  >,
  "companion.powerPaused": {
    topic: "companion.powerPaused",
    subscribeMethod: "companionPowerPaused",
    audience: ["companion-overlay"],
  } as BridgeEventSpec<
    "companion.powerPaused",
    "companionPowerPaused",
    { readonly paused: boolean }
  >,
} as const;
