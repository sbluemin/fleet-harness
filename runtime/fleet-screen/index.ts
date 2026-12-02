// @fleet-console/screen public entry point (Commit 1: contracts & runtime skeleton).
// `mountScreen` implementation is exported from `./core/client/src/app/mount-screen.js` in Commit 3 (Mission #9).
export type * from "./slots/index.js";

export {
  ACTIVE_CONNECTION_STORAGE_KEY,
  BROWSER_COLUMN_WIDTH_KEY,
  DEFAULT_BROWSER_COLUMN_WIDTH_PX,
  LOCALE_STORAGE_KEY,
  STORAGE_COALESCE_MS,
  createScreenStorage,
  serverStorageKey,
  type BoundedKeyMap,
  type CreateScreenStorageOptions,
  type KeyValueStore,
  type ScreenStorage,
} from "./core/client/src/runtime/screen-storage.js";

export {
  NARROW_VIEWPORT_QUERY,
  WIDE_VIEWPORT_QUERY,
  createLayoutPolicyStore,
  resolveEffectiveViewMode,
  type LayoutPolicy,
  type LayoutPolicyStore,
  type ResolvedViewMode,
  type ViewModeSnapshot,
} from "./core/client/src/runtime/layout-policy.js";

export {
  ConnectionClosedError,
  ConnectionSwitchedError,
  ConnectionUnavailableError,
  EventStreamLimitError,
  MAX_EVENT_STREAMS_PER_CONNECTION,
  MonitoringReadOnlyError,
  REQUIRED_API_MINOR,
  SERVER_IDENTITY_TONES,
  createServerStore,
  createServerStoreRegistry,
  deriveMonogramFromLabel,
  deriveToneFromConnectionId,
  isConnectionClosedError,
  isConnectionStoppedError,
  isConnectionSwitchedError,
  isConnectionUnavailableError,
  isEventStreamLimitError,
  isMonitoringReadOnlyError,
  isSocketOpenError,
  judgeConnectionCompatibility,
  resolveServerMark,
  type CreateServerStoreOptions,
  type CreateServerStoreRegistryOptions,
  type ResolvedServerMark,
  type ServerIdentityTone,
  type ServerStore,
  type ServerStoreRegistry,
} from "./core/client/src/runtime/server-store.js";

export {
  getKeyboardConvention,
  primaryModifierLabel,
  usesAppleCommandKey,
  usesWindowsSelectionCopy,
  type KeyboardConvention,
  type KeyboardPlatformSource,
} from "./core/client/src/runtime/keyboard-convention.js";

export {
  ScreenRuntimeProvider,
  useActiveConnection,
  useActiveServerStore,
  useScreenRuntime,
  useScreenSlots,
  useScreenStorage,
  useScreenViewMode,
  useServerRegistry,
  useServerStores,
  useSlotValue,
  type ScreenRuntimeValue,
} from "./core/client/src/runtime/screen-context.js";
