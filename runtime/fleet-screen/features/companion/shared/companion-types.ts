import type { MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";

import type { ActorPresentation } from "../../the-world/client/engine/actor-presentation-policy.js";
import type { WorldAnimMode, WorldExpression } from "../../the-world/client/engine/mongle-actor-rig.js";
import type { WorldCommodoreActorSpec } from "../../the-world/shared/world-actor-identity.js";

/**
 * 데스크톱 컴패니언 3D 오버레이 공용 계약.
 *
 * - 캐릭터는 기존 three.js 몽글 3D 리그만 사용하며 2D 대체 캐릭터는 두지 않는다.
 * - 좌표는 오버레이 뷰포트(작업 영역) 기준 로컬 DIP(CSS) 픽셀을 사용한다.
 */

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

export interface CompanionActorSelection {
  readonly commodoreId: string;
  readonly anchor: CompanionAnchorPoint;
  readonly displayLabel: string;
}

export interface CompanionActorSpec extends WorldCommodoreActorSpec {
  readonly connectionId: string;
}

export type CompanionRenderState =
  | "moving"
  | "transition"
  | "idle-animating"
  | "empty-stopped"
  | "hidden-stopped";

export type CompanionSnapEdge = "left" | "right" | "top" | "bottom";

export interface CompanionSavedActorPosition {
  readonly xRatio: number;
  readonly yRatio: number;
  readonly snappedEdge: CompanionSnapEdge | null;
}

export interface CompanionActorPositionChange extends CompanionSavedActorPosition {
  readonly commodoreId: string;
}

export type CompanionAttentionKind = "ask" | "objective";

export interface CompanionOverlayMarker {
  readonly commodoreId: string;
  readonly name: string;
  readonly xRatio: number;
  readonly yRatio: number;
  readonly needsAttention: boolean;
  readonly askCount: number;
  readonly attentionKind: CompanionAttentionKind | null;
  readonly isHovered: boolean;
}

export type CompanionBehaviorKind =
  | "idle"
  | "walk"
  | "sprint"
  | "wave"
  | "cheer"
  | "spin"
  | "twirl"
  | "clap"
  | "sit"
  | "doze"
  | "look-around"
  | "attention"
  | "work"
  | "drag"
  | "step-aside";

export interface CompanionActorPerfEntry {
  readonly commodoreId: string;
  readonly connectionId: string;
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
  readonly dragging: boolean;
  readonly snappedEdge: CompanionSnapEdge | null;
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

export interface CompanionRenderPerfStats {
  readonly framesRendered: number;
  readonly rafTicks: number;
  readonly rafActive: boolean;
  readonly renderState: CompanionRenderState;
  readonly idleThrottled: boolean;
  readonly targetFps: number;
  readonly visible: boolean;
  readonly paused: boolean;
  readonly actorCount: number;
  readonly movingActorCount: number;
  readonly selectedCommodoreId: string | null;
  readonly hoveredCommodoreId: string | null;
  readonly draggingCommodoreId: string | null;
  readonly pointerPassthrough: boolean;
  readonly lastRenderAt: number;
  readonly renderer: CompanionRendererInfoSnapshot;
  readonly actors: readonly CompanionActorPerfEntry[];
}

export interface CompanionActorPoseState extends ActorPresentation {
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
}

export interface CompanionOverlayHostCallbacks {
  readonly onPointerPassthroughChange?: ((passthrough: boolean) => void) | undefined;
  readonly onSelectCommodore?: ((selection: CompanionActorSelection) => void) | undefined;
  readonly onActorPositionChange?: ((change: CompanionActorPositionChange) => void) | undefined;
}
