// @fleet-console/screen public entry point.
export type * from "./slots/index.js";
export { mountScreen } from "./core/client/src/app/mount-screen.js";

export {
  ACTIVE_CONNECTION_STORAGE_KEY,
  BROWSER_COLUMN_WIDTH_KEY,
  DEFAULT_BROWSER_COLUMN_WIDTH_PX,
  LEGACY_SERVER_STORAGE_KEYS,
  LEGACY_SERVER_STORAGE_MIGRATED_KEY,
  LEGACY_SERVER_STORAGE_PREFIXES,
  LOCALE_STORAGE_KEY,
  STORAGE_COALESCE_MS,
  createScreenStorage,
  isLegacyServerStorageKey,
  migrateLegacyServerStorage,
  serverStorageKey,
  type BoundedKeyMap,
  type CreateScreenStorageOptions,
  type KeyValueStore,
  type MigrateLegacyServerStorageOptions,
  type MigrateLegacyServerStorageResult,
  type ScreenStorage,
  type SubscribableKeyValueStore,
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
  NoActiveConnectionError,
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
  isNoActiveConnectionError,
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
  useOptionalActiveServerStore,
  useOptionalScreenSlots,
  useOptionalScreenStorage,
  useOptionalSlotValue,
  useScreenRuntime,
  useScreenSlots,
  useScreenStorage,
  useScreenViewMode,
  useServerRegistry,
  useServerStores,
  useSlotValue,
  type ScreenRuntimeValue,
} from "./core/client/src/runtime/screen-context.js";

export {
  ScreenStorageNotBoundError,
  bindScreenRuntimeHost,
  getOptionalScreenStorage,
  getScreenSlots,
  getScreenStorage,
  hasScreenStorage,
  isScreenStorageNotBoundError,
  type ScreenRuntimeHost,
} from "./core/client/src/runtime/screen-runtime.js";

export {
  createServerBucket,
  getActiveServer,
  requestServer,
  subscribeActiveServer,
  type ActiveServerAccess,
  type ActiveServerChangeReason,
  type ActiveServerListener,
  type CreateServerBucketOptions,
  type ServerBucketHandle,
  type SubscribeActiveServerOptions,
} from "./core/client/src/runtime/server-bucket.js";

export {
  SERVER_BOOT_RETAIN_KEY,
  getServerBootState,
  isServerBootAuthorized,
  listRegisteredServerBootHooks,
  markServerSettingsBooted,
  registerServerBootHook,
  resetServerBootState,
  runServerBootHooks,
  subscribeServerBoot,
  useServerBootState,
  type ServerBootHook,
  type ServerBootHookCleanup,
  type ServerBootSnapshot,
} from "./core/client/src/runtime/server-boot.js";

export {
  SCROLL_MEMORY_RETAIN_KEY,
  captureElementScrollSnapshot,
  getServerScrollMemory,
  restoreElementScrollSnapshot,
  useServerScrollMemory,
  type ScrollSnapshot,
  type ServerScrollMemory,
  type UseServerScrollMemoryOptions,
} from "./core/client/src/runtime/scroll-memory.js";

export {
  SERVER_ATTENTION_RETAIN_KEY,
  getServerAttentionSnapshot,
  markServerAttentionRead,
  startServerAttention,
  subscribeServerAttention,
  useServerAttention,
  type ServerAttentionSnapshot,
} from "./core/client/src/runtime/server-attention.js";

export {
  CLIENT_STORE_CLASSIFICATION,
  NON_STORE_UTILITY_MODULES,
  listRegisteredConnectionSwitchResets,
  registerConnectionSwitchReset,
  resetUnmigratedStoresForConnectionSwitch,
  type ClientStoreCategory,
  type ClientStoreClassificationEntry,
  type ClientStoreOwner,
  type ConnectionSwitchResetFn,
} from "./core/client/src/runtime/store-classification.js";
