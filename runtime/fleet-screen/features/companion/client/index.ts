export type {
  CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

export type {
  WorldAdmiralHat,
  WorldCommodoreGifts,
} from "../../the-world/shared/world-actor-identity.js";

export type {
  CompanionActorPerfEntry,
  CompanionActorPoseState,
  CompanionActorSelection,
  CompanionActorSpec,
  CompanionAnchorPoint,
  CompanionHostTransport,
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
  createCompanionCommodoreSource,
  projectCommodoresToCompanionActors,
  type CompanionCommodoreSource,
  type CompanionCommodoreSourceOptions,
} from "./companion-commodore-source.js";

export {
  companionEn,
  companionKo,
  getCompanionT,
  resolveCompanionLocale,
  type CompanionMessageKey,
} from "./i18n.js";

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
  type CompanionOverlayMountOptions,
  type CompanionOverlayMountState,
  type CompanionOverlayStageProps,
} from "./companion-overlay-stage.js";
