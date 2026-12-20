export type {
  CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

export type {
  WorldAdmiralHat,
  WorldCommodoreGifts,
} from "../../the-world/shared/world-actor-identity.js";

export {
  COMPANION_ACTOR_KEY_SEPARATOR,
  COMPANION_ADMIRAL_ACTOR_ID,
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  buildCompanionActorKey,
  parseCompanionActorKey,
  type CompanionActorPerfEntry,
  type CompanionActorPoseState,
  type CompanionActorPositionChange,
  type CompanionActorSelection,
  type CompanionActorSpec,
  type CompanionAnchorPoint,
  type CompanionAttentionKind,
  type CompanionBehaviorKind,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionChatOpenMode,
  type CompanionCommandReactionEvent,
  type CompanionCommandReactionKind,
  type CompanionConnectionDescriptor,
  type CompanionConnectionKind,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionMotionMode,
  type CompanionOverlayHostCallbacks,
  type CompanionOverlayMarker,
  type CompanionRendererInfoSnapshot,
  type CompanionRenderPerfStats,
  type CompanionRenderState,
  type CompanionRoamRange,
  type CompanionSavedActorPosition,
  type CompanionSnapEdge,
  type CompanionWorkArea,
} from "../shared/companion-types.js";

export {
  COMPANION_BOTTOM_SAFE_MARGIN_PX,
  COMPANION_EDGE_SNAP_THRESHOLD_PX,
  COMPANION_SIZE_DIVISOR,
  computeSafeRoamBounds,
  createCompanionRoamSimulation,
  pickCompanionHitTarget,
  resolveCompanionActorSizePx,
  type CompanionAutonomousAction,
  type CompanionDragEndResult,
  type CompanionHitCandidate,
  type CompanionRoamConfig,
  type CompanionRoamSimulation,
  type SafeRoamBounds,
} from "./companion-roam-simulation.js";

export {
  createCompanionCommodoreSource,
  projectCommodoresToCompanionActors,
  type CompanionCommodoreSource,
  type CompanionCommodoreSourceOptions,
} from "./companion-commodore-source.js";

export { resolveCompanionRoomAnchor } from "./companion-roundtables.js";

export {
  companionEn,
  companionKo,
  getCompanionT,
  resolveCompanionLocale,
  type CompanionMessageKey,
} from "./i18n.js";

export {
  COMPANION_ACTIVE_FRAME_INTERVAL_MS,
  COMPANION_ACTIVE_TARGET_FPS,
  COMPANION_CALM_FRAME_INTERVAL_MS,
  COMPANION_CALM_TARGET_FPS,
  COMPANION_DRAG_THRESHOLD_PX,
  COMPANION_IDLE_FRAME_INTERVAL_MS,
  COMPANION_IDLE_TARGET_FPS,
  createCompanion3dRuntime,
  resolveCompanionActorScale,
  type Companion3dRuntimeHandle,
  type Companion3dRuntimeOptions,
  type CompanionActorProjection,
  type CompanionPickedActorTarget,
  type CompanionSceneRendererAdapter,
} from "./companion-3d-runtime.js";

export {
  CompanionOverlayStage,
  mountCompanionOverlay,
  type CompanionOverlayMountHandle,
  type CompanionOverlayMountOptions,
  type CompanionOverlayMountState,
  type CompanionOverlayStageProps,
} from "./companion-overlay-stage.js";
