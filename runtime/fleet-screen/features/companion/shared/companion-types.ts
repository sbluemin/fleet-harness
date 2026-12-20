import type { AdmiralStarState, AdmiralStyle } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { WorldWeatherMode } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";

import type { SocketLike } from "../../../slots/index.js";

import type {
  ActorCommandReactionEvent,
  ActorCommandReactionKind,
  ActorPresentation,
} from "../../the-world/client/engine/actor-presentation-policy.js";
import type { WorldAnimMode, WorldExpression } from "../../the-world/client/engine/mongle-actor-rig.js";
import type { WorldAdmiralHat, WorldCommodoreActorSpec } from "../../the-world/shared/world-actor-identity.js";

/**
 * 데스크톱 컴패니언 3D 오버레이 공용 계약.
 *
 * - 캐릭터는 기존 three.js 몽글 3D 리그만 사용하며 2D 대체 캐릭터는 두지 않는다.
 * - 좌표는 오버레이 뷰포트(작업 영역) 기준 로컬 DIP(CSS) 픽셀을 사용한다.
 */

export type CompanionConnectionKind = "home" | "remote" | "wsl";

export interface CompanionConnectionDescriptor {
  readonly id: string;
  readonly kind: CompanionConnectionKind;
  readonly label: string;
}

export const COMPANION_ADMIRAL_ACTOR_ID = "__admiral__" as const;
export const COMPANION_ACTOR_KEY_SEPARATOR = "::";

export function buildCompanionActorKey(connectionId: string, commodoreId: string): string {
  return `${connectionId}${COMPANION_ACTOR_KEY_SEPARATOR}${commodoreId}`;
}

export function parseCompanionActorKey(
  key: string,
): { readonly connectionId: string; readonly commodoreId: string } | null {
  const idx = key.indexOf(COMPANION_ACTOR_KEY_SEPARATOR);
  if (idx <= 0 || idx + COMPANION_ACTOR_KEY_SEPARATOR.length >= key.length) return null;
  return {
    connectionId: key.slice(0, idx),
    commodoreId: key.slice(idx + COMPANION_ACTOR_KEY_SEPARATOR.length),
  };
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
}

export type CompanionMotionMode = "calm" | "lively" | "still";

export type CompanionRoamRange = "edge-band" | "free" | "pinned";

export type CompanionChatOpenMode = "chat" | "ask" | "approvals" | "objectives";

export interface CompanionDisplayDescriptor {
  readonly id: number;
  readonly label: string;
  readonly active: boolean;
}

export interface CompanionBehaviorPreferences {
  readonly hideAdmiral?: boolean | undefined;
  readonly motionMode: CompanionMotionMode;
  readonly roamRange: CompanionRoamRange;
  readonly interactionsEnabled: boolean;
  readonly bottomSafeMarginEnabled: boolean;
  readonly remoteIndicatorEnabled: boolean;
  readonly alwaysShowNametag: boolean;
  readonly hideOnFullScreen: boolean;
  readonly stillOnBattery: boolean;
  readonly commandReactionsEnabled: boolean;
}

export type CompanionBehaviorPreferencesPatch = Partial<CompanionBehaviorPreferences>;

export const DEFAULT_COMPANION_BEHAVIOR_PREFERENCES: CompanionBehaviorPreferences = {
  hideAdmiral: false,
  motionMode: "calm",
  roamRange: "edge-band",
  interactionsEnabled: true,
  bottomSafeMarginEnabled: false,
  remoteIndicatorEnabled: true,
  alwaysShowNametag: false,
  hideOnFullScreen: false,
  stillOnBattery: false,
  commandReactionsEnabled: true,
};

export type CompanionCommandReactionKind = ActorCommandReactionKind;

export type CompanionCommandReactionEvent = ActorCommandReactionEvent;

export interface CompanionActorSelection {
  readonly admiral?: boolean | undefined;
  readonly commodoreId: string;
  readonly connectionId: string;
  readonly anchor: CompanionAnchorPoint;
  readonly nearbyAnchors?: readonly CompanionAnchorPoint[] | undefined;
  readonly displayLabel: string;
  readonly openAsk?: boolean | undefined;
  readonly openMode?: CompanionChatOpenMode | undefined;
  readonly targetId?: string | undefined;
}

export type CompanionActorSpec = Omit<WorldCommodoreActorSpec, "role"> & (
  | { readonly role: "commodore"; readonly actorKind?: "commodore" | undefined }
  | { readonly role: "admiral"; readonly actorKind: "admiral" }
) & {
  readonly admiralStarState?: AdmiralStarState | undefined;
  readonly admiralStyle?: AdmiralStyle | undefined;
  readonly connectionId: string;
  readonly connectionKind?: CompanionConnectionKind | undefined;
  readonly connectionLabel?: string | undefined;
  readonly approvalCount?: number | undefined;
  readonly hasObjectiveAttention?: boolean | undefined;
  readonly hasErrorState?: boolean | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly lastCommandReaction?: CompanionCommandReactionEvent | null | undefined;
};

export type CompanionRenderState =
  | "moving"
  | "calm-motion"
  | "transition"
  | "idle-animating"
  | "empty-stopped"
  | "hidden-stopped";

export type CompanionSnapEdge = "left" | "right" | "top" | "bottom";

export interface CompanionSavedActorPosition {
  readonly xRatio: number;
  readonly yRatio: number;
  readonly snappedEdge: CompanionSnapEdge | null;
  readonly pinned?: boolean | undefined;
}

export interface CompanionActorPositionChange extends CompanionSavedActorPosition {
  readonly commodoreId: string;
  readonly connectionId?: string | undefined;
}

export type CompanionAttentionKind = "ask" | "objective" | "both";

export interface CompanionOverlayMarker {
  readonly actorKey?: string | undefined;
  readonly connectionId?: string | undefined;
  readonly connectionKind?: CompanionConnectionKind | undefined;
  readonly connectionLabel?: string | undefined;
  readonly commodoreId: string;
  readonly name: string;
  readonly xRatio: number;
  readonly yRatio: number;
  readonly needsAttention: boolean;
  readonly askCount: number;
  readonly approvalCount?: number | undefined;
  readonly hasObjectiveAttention?: boolean | undefined;
  readonly hasErrorState?: boolean | undefined;
  readonly hasHat?: boolean | undefined;
  readonly attentionKind: CompanionAttentionKind | null;
  readonly isHovered: boolean;
  readonly isSelected?: boolean | undefined;
  readonly hoverFrozen?: boolean | undefined;
}

export type CompanionBehaviorKind =
  | "idle"
  | "walk"
  | "sprint"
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
  | "step-aside"
  | "interact"
  | "hover-freeze";

export interface CompanionActorPerfEntry {
  readonly actorKey?: string | undefined;
  readonly commodoreId: string;
  readonly connectionId: string;
  readonly connectionKind?: CompanionConnectionKind | undefined;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly moving: boolean;
  readonly state: MongleState;
  readonly worldAnim: WorldAnimMode;
  readonly expression: WorldExpression;
  readonly needsAttention: boolean;
  readonly askCount: number;
  readonly approvalCount?: number | undefined;
  readonly hasObjectiveAttention?: boolean | undefined;
  readonly hasErrorState?: boolean | undefined;
  readonly hat?: WorldAdmiralHat | null | undefined;
  readonly weatherMode?: WorldWeatherMode | undefined;
  readonly dragging: boolean;
  readonly snappedEdge: CompanionSnapEdge | null;
  readonly pinned?: boolean | undefined;
  readonly hoverFrozen?: boolean | undefined;
  readonly interactingWithActorKey?: string | null | undefined;
  readonly behaviorKind: CompanionBehaviorKind;
  readonly reactionKind?: CompanionCommandReactionKind | null | undefined;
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

export interface CompanionRenderPerfStats {
  readonly framesRendered: number;
  readonly rafTicks: number;
  readonly rafActive: boolean;
  readonly renderState: CompanionRenderState;
  readonly idleThrottled: boolean;
  readonly targetFps: number;
  readonly effectiveDpr?: number | undefined;
  readonly visible: boolean;
  readonly paused: boolean;
  readonly actorCount: number;
  readonly movingActorCount: number;
  readonly selectedCommodoreId: string | null;
  readonly selectedConnectionId?: string | null | undefined;
  readonly selectedActorKey?: string | null | undefined;
  readonly hoveredCommodoreId: string | null;
  readonly hoveredConnectionId?: string | null | undefined;
  readonly hoveredActorKey?: string | null | undefined;
  readonly draggingCommodoreId: string | null;
  readonly draggingConnectionId?: string | null | undefined;
  readonly draggingActorKey?: string | null | undefined;
  readonly pointerPassthrough: boolean;
  readonly lastRenderAt: number;
  readonly pairInteractionCount?: number | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly compileAsyncDone?: boolean | undefined;
  readonly renderer: CompanionRendererInfoSnapshot;
  readonly actors: readonly CompanionActorPerfEntry[];
}

export interface CompanionActorPoseState extends ActorPresentation {
  readonly actorKey: string;
  readonly spec: CompanionActorSpec;
  readonly x: number;
  readonly y: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly yaw: number;
  readonly moving: boolean;
  readonly moveSpeed: number;
  readonly liftY: number;
  readonly jumpVel: number;
  readonly isSelected: boolean;
  readonly isHovered: boolean;
  readonly dragging: boolean;
  readonly snappedEdge: CompanionSnapEdge | null;
  readonly behaviorKind: CompanionBehaviorKind;
  readonly anchor: CompanionAnchorPoint;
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

export interface CompanionOverlayHostCallbacks {
  readonly roomStorage?: Pick<Storage, "getItem" | "setItem">;
  readonly onSelectRoom?: (selection: {
    readonly taskforceId: string;
    readonly connectionId: string;
    readonly displayLabel: string;
    readonly anchor: CompanionAnchorPoint;
  }) => void;
  readonly onPointerPassthroughChange?: ((passthrough: boolean) => void) | undefined;
  readonly onSelectCommodore?: ((selection: CompanionActorSelection) => void) | undefined;
  readonly onActorPositionChange?: ((change: CompanionActorPositionChange) => void) | undefined;
  readonly onOpenConsole?: ((connectionId: string, commodoreId: string, admiral?: boolean) => void) | undefined;
  readonly onSnooze?: (() => void) | undefined;
  readonly onGatherToEdge?: (() => void) | undefined;
  readonly onResetPositions?: (() => void) | undefined;
  readonly onPreferencesChange?: ((patch: CompanionBehaviorPreferencesPatch) => void) | undefined;
  readonly onSelectDisplay?: ((displayId: number) => void) | undefined;
}
