export type {
  CompanionAppearanceInvalidationKind,
} from "@fleet-console/protocol/features/commodore/shared/avatars";

export {
  DEFAULT_COMPANION_BEHAVIOR_PREFERENCES,
  type CompanionActorPerfEntry,
  type CompanionAnchorPoint,
  type CompanionBehaviorPreferences,
  type CompanionBehaviorPreferencesPatch,
  type CompanionConnectionDescriptor,
  type CompanionConnectionKind,
  type CompanionDisplayDescriptor,
  type CompanionHostTransport,
  type CompanionMotionMode,
  type CompanionRenderPerfStats,
  type CompanionSavedPosition,
  type CompanionWorkArea,
} from "../shared/companion-types.js";

export {
  computeSafeRoamBounds,
  hasClearKeepOutPosition,
  resolveDefaultPosition,
  type CompanionKeepOutRect,
  type CompanionRoamConfig,
} from "./companion-roam-simulation.js";

export type { Companion3dRuntimeHandle } from "./companion-3d-runtime.js";

export {
  mountCompanionOverlay,
  type CompanionOverlayMountHandle,
  type CompanionSeatFlight,
  type CompanionStageCommodore,
} from "./companion-overlay-stage.js";

export { setCompanionListUnread } from "./companion-admiral-chips.js";

export { mountCompanionRoom, type CompanionRoomMountState } from "./companion-room-stage.js";

export { createCommodoreFeeds, type CommodoreFeeds } from "./companion-commodore-source.js";

export { observeStateMotion } from "../../../core/client/src/integration/state-motion.js";

export {
  QuickAdmiralBubbleStack,
  type QuickAdmiralBubbleStackProps,
} from "./quick-admiral-bubbles.js";

export {
  QUICK_ADMIRAL_BUBBLE_MAX,
  resolveQuickBubbleLayout,
  selectQuickAdmiralMessages,
  type QuickAdmiralBubbleMessage,
  type QuickBubbleLayout,
} from "./quick-admiral-bubbles-model.js";
