import type { AdmiralDeskChipId } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { ConsoleMotionLevel } from "@fleet-console/protocol/features/settings/shared/motion";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { AdmiralTalkEvent } from "@fleet-console/protocol/features/admiral/shared/admiral-talk";
import type { WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { projectWorldAdmiralActor } from "../../admiral/shared/admiral-actor.js";

import type { WorldCommodoreActorSpec } from "../../the-world/shared/world-actor-identity.js";
import type { SocketLike } from "../../../slots/index.js";

import type { ActorPresentation } from "../../character/motion/actor-presentation-policy.js";
import type { WorldAnimMode, WorldExpression } from "../../character/motion/actor-motion.js";

/**
 * 데스크톱 컴패니언 3D 오버레이 공용 계약.
 *
 * - 바탕화면에는 홈 서버의 제독 하나와, 사람이 꺼낸 사령관들이 선다. 몸·표정·동작은 더 월드의 3D 몽글 리그를 그대로 쓴다.
 * - 좌표는 오버레이 뷰포트(작업 영역) 기준 로컬 DIP(CSS) 픽셀을 사용한다.
 */

export type CompanionConnectionKind = "home" | "remote" | "wsl";

export interface CompanionConnectionDescriptor {
  readonly id: string;
  readonly kind: CompanionConnectionKind;
  readonly label: string;
  /** 이 머신이 든 함대의 대표 연결. 더 월드는 대표에만 있다. 스스로 대표면 없다. */
  readonly fleetId?: string;
}

export interface CompanionWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly scaleFactor: number;
}

export interface CompanionAnchorPoint {
  readonly x: number;
  readonly y: number;
  /** 제독의 키. 채팅 창이 몸을 비켜 서는 데 쓴다. */
  readonly actorSize?: number | undefined;
}

export type CompanionMotionMode = "calm" | "lively" | "still";

export interface CompanionDisplayDescriptor {
  readonly id: number;
  readonly label: string;
  readonly active: boolean;
  /** 모니터 전체의 화면 좌표. 제독을 끌고 넘어갈 이웃을 찾는 데 쓴다. */
  readonly bounds?: Pick<CompanionWorkArea, "x" | "y" | "width" | "height"> | undefined;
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

/** `plan`은 작전 입안을 고른 채 연다. */
export type CompanionChatOpenMode = "chat" | "ask" | "plan";

export type CompanionNoticeKind = "approval" | "ask" | "review";

/** 채팅에서 바로 보여 줄 소식 하나. */
export interface CompanionNoticeTarget {
  readonly kind: CompanionNoticeKind;
  readonly id: string;
}

/** 사람을 기다리는 일 하나. */
export interface CompanionNotice extends CompanionNoticeTarget {
  readonly executionMode?: ExecutionMode | undefined;
  readonly connectionId: string;
  /** 홈이 아닌 서버의 이름. */
  readonly server: string | null;
  readonly title: string;
  readonly at: number;
  readonly expiresAt?: number;
  /** 실패나 오류. 기다리는 일과 색으로 구분한다. */
  readonly tone?: "error";
}

/** 홈 제독이 맡긴 일 하나가 끝났다. */
export interface CompanionFinishedWork {
  readonly executionMode?: ExecutionMode | undefined;
  readonly connectionId: string;
  /** 위임의 id. 채팅의 '작전' 패널에서 이 위임을 연다. */
  readonly id: string;
  readonly failed: boolean;
  /** 끝난 시각. 표시를 누르면 가장 최근 것을 연다. */
  readonly at: number;
  readonly title: string;
  readonly result: string;
}

/** 제독을 눌러 그 서버의 제독 채팅을 여는 요청. */
export interface CompanionChatRequest {
  readonly connectionId: string;
  readonly anchor: CompanionAnchorPoint;
  /** 답을 기다리는 질문이 있는가. */
  readonly openAsk: boolean;
  /** 배지나 메뉴로 무엇을 열지 골랐을 때만 있다. 몸을 누르면 비운다. */
  readonly openMode?: CompanionChatOpenMode | undefined;
  readonly notice?: CompanionNoticeTarget | undefined;
}

export type CompanionAdmiralSpec = ReturnType<typeof projectWorldAdmiralActor> & {
  readonly name: string;
  readonly connectionId: string;
};

/** 바탕화면에 꺼낸 사령관. */
export type CompanionCommodoreSpec = WorldCommodoreActorSpec & {
  readonly actorKind: "commodore";
  readonly connectionId: string;
  readonly outfit?: WorldOutfit;
  readonly admiralStarState?: undefined;
  readonly admiralStyle?: undefined;
};

export type CompanionActorSpec = CompanionAdmiralSpec | CompanionCommodoreSpec;

export type CompanionRenderState =
  | "moving"
  | "calm-motion"
  | "transition"
  | "idle-animating"
  | "empty-stopped"
  | "hidden-stopped";

/** 작업 영역 대비 정규화(0..1)된 제독 위치. */
export interface CompanionSavedPosition {
  readonly xRatio: number;
  readonly yRatio: number;
}

export interface CompanionOverlayMarker {
  readonly name: string;
  readonly xRatio: number;
  /** 모자와 구슬까지 포함한 머리 위. */
  readonly yRatio: number;
  readonly footYRatio: number;
  readonly actorSizePx: number;
  readonly isHovered: boolean;
  /** 보고가 끝났고 사람이 아직 채팅을 열지 않았다. */
  readonly isReportReady: boolean;
}

export type CompanionBehaviorKind =
  | "idle"
  | "walk"
  | "wave"
  | "cheer"
  | "spin"
  | "star_hop"
  | "tumble"
  | "barrel_roll"
  | "twirl"
  | "clap"
  | "sit"
  | "doze"
  | "look-around"
  | "attention"
  | "work"
  | "drag"
  | "hover-freeze";

export interface CompanionActorPerfEntry {
  readonly connectionId: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly hitX: number;
  readonly hitY: number;
  /** 뛰어오른 높이를 뺀 몸의 가운데. */
  readonly restY: number;
  readonly hitRadius: number;
  readonly moving: boolean;
  readonly starState: CompanionActorSpec["admiralStarState"];
  readonly worldAnim: WorldAnimMode;
  readonly expression: WorldExpression;
  readonly askCount: number;
  readonly hat: CompanionActorSpec["hat"];
  readonly dragging: boolean;
  readonly hovered: boolean;
  readonly selected: boolean;
  readonly behaviorKind: CompanionBehaviorKind;
  readonly actorSizePx: number;
  readonly rigScale: number;
}

export interface CompanionRendererInfoSnapshot {
  readonly calls: number;
  readonly triangles: number;
  readonly geometries: number;
  readonly textures: number;
  readonly programs: number;
}

export interface CompanionTapePerf {
  readonly aheadMs: number;
  readonly bytes: number;
  readonly recording: boolean;
}

export interface CompanionRenderPerfStats {
  readonly framesRendered: number;
  readonly rafTicks: number;
  readonly rafActive: boolean;
  readonly renderState: CompanionRenderState;
  readonly idleThrottled: boolean;
  readonly targetFps: number;
  readonly effectiveDpr: number;
  readonly visible: boolean;
  readonly paused: boolean;
  readonly pointerPassthrough: boolean;
  readonly lastRenderAt: number;
  readonly behaviorPreferences: CompanionBehaviorPreferences;
  readonly batteryStillActive: boolean;
  readonly compileAsyncDone: boolean;
  readonly renderer: CompanionRendererInfoSnapshot;
  /** 미리 그려 둔 그림. 넘기고 있지 않으면 null이다. */
  readonly tape: CompanionTapePerf | null;
  readonly admiral: CompanionActorPerfEntry | null;
}

export interface CompanionActorPoseState extends ActorPresentation {
  readonly spec: CompanionActorSpec;
  readonly x: number;
  readonly y: number;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly actorSizePx: number;
  readonly yaw: number;
  readonly moving: boolean;
  readonly moveSpeed: number;
  readonly liftY: number;
  readonly jumpVel: number;
  readonly isSelected: boolean;
  readonly isHovered: boolean;
  readonly dragging: boolean;
  /** 끌고 있거나 동작 줄이기를 켜서 일하는 몸짓을 접는다. 움직임 메뉴는 따르지 않는다. */
  readonly workHeld: boolean;
  /** 채팅으로 떠나려고 선 자세로 돌아온 만큼(`0..1`). 떠나는 중이 아니면 없다. */
  readonly stand?: number | undefined;
  readonly behaviorKind: CompanionBehaviorKind;
}

export interface CompanionHostTransport {
  /** 호스트가 소유한 연결 릴레이로 계약 경로(`/api/v1/...`) 요청을 전달한다. */
  readonly request: (
    connectionId: string,
    contractPath: string,
    init?: RequestInit,
  ) => Promise<Response>;
  /** 호스트가 소유한 연결 소켓 릴레이로 통합 실시간 이벤트 WebSocket(`"events"`)을 연다. */
  readonly openEventsSocket: (connectionId: string) => Promise<SocketLike>;
}

/** 어느 서버의 제독이, 어디에 서서 불렸는가. */
export interface CompanionTalkPlace {
  readonly connectionId: string;
  readonly anchor: CompanionAnchorPoint;
}

export interface CompanionOverlayHostCallbacks {
  readonly onPointerPassthroughChange?: ((passthrough: boolean) => void) | undefined;
  /** 제독에게서 일어난 일. 무엇이 열리고 닫힐지는 공용 규칙이 정한다. */
  readonly onTalk?: ((event: AdmiralTalkEvent, place: CompanionTalkPlace) => void) | undefined;
  /** 제독 곁의 목록, 플로우, 콘솔 칩을 눌렀다. 주지 않는 화면에는 채팅 칩만 선다. */
  readonly onChip?: ((id: AdmiralDeskChipId, place: CompanionTalkPlace) => void) | undefined;
  /** 발밑 칩을 눌렀다. 주지 않는 화면에는 칩이 서지 않는다. */
  readonly onSidePanel?: (() => void) | undefined;
  /** 입력창이 열린 채 키보드로 팝오버를 접었다. 바로 이어서 쓸 수 있게 초점을 옮긴다. */
  readonly onResumeWriting?: (() => void) | undefined;
  /** 답 속의 웹 링크를 눌렀다. 주지 않으면 말풍선을 누른 것과 같다. */
  readonly onOpenLink?: ((url: string) => void) | undefined;
  /** `folding`인 동안 말이 카드의 자리에 그려졌다. 카드를 다른 창에 그리는 쪽만 듣는다. */
  readonly onWordsShown?: (() => void) | undefined;
  /** 이 화면이 모르는 곳에서 마우스 단추를 누르고 있는가. 화면 밖의 앱 위에도 뜨는 쪽만 준다. */
  readonly isPointerPressed?: (() => Promise<boolean>) | undefined;
  readonly onPositionChange?: ((position: CompanionSavedPosition, anchor: CompanionAnchorPoint) => void) | undefined;
  /**
   * 끄는 커서가 다른 모니터로 넘어갔다. 호스트는 창을 그 모니터로 옮기고 새 작업 영역을 준다.
   * 주지 않으면 제독은 지금 자리를 벗어나지 않는다.
   */
  readonly onDragToDisplay?: ((displayId: number) => Promise<unknown>) | undefined;
  /** 옮겨 간 창에 제독을 그렸다. */
  readonly onDisplayDrawn?: (() => void) | undefined;
  /** 채팅과 바탕화면 사이를 오가는 제독이 떠날 자리에 그려졌거나(`drawn`) 도착했다. */
  readonly onSeatFlight?: ((step: { readonly seq: number; readonly phase: "drawn" | "landed" }) => void) | undefined;
  readonly onSnooze?: (() => void) | undefined;
  readonly onResetPosition?: (() => void) | undefined;
  readonly onPreferencesChange?: ((patch: CompanionBehaviorPreferencesPatch) => void) | undefined;
  readonly onMotionChange?: ((motion: ConsoleMotionLevel) => void) | undefined;
  readonly onSelectDisplay?: ((displayId: number) => void) | undefined;
}
