export {
  createChromeAttachmentBroker,
  type ChromeAttachmentBrokerDeps,
} from "./attachment-broker.js";
export {
  createChromeBridgeHandlers,
  notifyDetachedWindowClosed,
  type ChromeBridgeDispatcherBundle,
  type ChromeBridgeHandlersDeps,
} from "./handlers.js";
export {
  createChromeBridgeTranslator,
  type ChromeBridgeTranslator,
} from "./messages.js";
export {
  projectChromeSnapshot,
  projectChromeViewOnly,
  projectLocalPasswordState,
  sanitizeChromeNotice,
  sanitizeExecutionHostLabel,
  type ChromeServerIdentityRedaction,
  type ChromeSnapshotCutouts,
  type ChromeSnapshotProjectionInput,
} from "./projection.js";
export {
  createChromeSnapshotPublisher,
  type ChromeSnapshotPublisher,
  type ChromeSnapshotTarget,
} from "./snapshot-publisher.js";
export {
  authorizeChromeSurfaceCall,
  createSingleConsoleSurfaceResolver,
  sameSurfaceRef,
  surfaceRefKey,
  type SingleConsoleSurfaceResolverDeps,
} from "./surface-resolver.js";
export {
  createChromeBridgeRejection,
  type ChromeAttachmentBroker,
  type ChromeAttachmentEventPayload,
  type ChromeAttachmentResultInput,
  type ChromeBridgeCaller,
  type ChromeBridgeHandlerTable,
  type ChromeBridgePageEvents,
  type ChromeBridgeRejectionReason,
  type ChromeBridgeWireHandlerMap,
  type ChromeConsoleRequestInit,
  type ChromeHostRequestPayload,
  type ChromePagePresentation,
  type ChromePresentationChangedPayload,
  type ChromeRemoteFilePickResult,
  type ChromeSurfaceKind,
  type ChromeSurfaceResolver,
  type ChromeSurfaceUiPatch,
  type ResolvedChromeSurface,
} from "./types.js";
