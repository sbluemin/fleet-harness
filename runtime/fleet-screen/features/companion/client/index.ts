export type {
  CompanionActorPerfEntry,
  CompanionActorPoseState,
  CompanionActorSelection,
  CompanionActorSpec,
  CompanionAnchorPoint,
  CompanionOverlayHostCallbacks,
  CompanionRendererInfoSnapshot,
  CompanionRenderPerfStats,
  CompanionRenderState,
  CompanionWorkArea,
} from "../shared/companion-types.js";

export {
  computeSafeRoamBounds,
  createCompanionRoamSimulation,
  resolveCompanionActorSizePx,
  type CompanionRoamConfig,
  type CompanionRoamSimulation,
  type SafeRoamBounds,
} from "./companion-roam-simulation.js";

export {
  buildHomeRelayUrl,
  createCompanionCommodoreSource,
  projectCommodoresToCompanionActors,
  type CompanionCommodoreSource,
  type CompanionCommodoreSourceOptions,
} from "./companion-commodore-source.js";

export {
  createCompanion3dRuntime,
  type Companion3dRuntimeHandle,
  type Companion3dRuntimeOptions,
  type CompanionActorProjection,
  type CompanionSceneRendererAdapter,
} from "./companion-3d-runtime.js";

export {
  CompanionOverlayStage,
  mountCompanionOverlay,
  type CompanionOverlayMountHandle,
  type CompanionOverlayMountState,
  type CompanionOverlayStageProps,
} from "./companion-overlay-stage.js";
