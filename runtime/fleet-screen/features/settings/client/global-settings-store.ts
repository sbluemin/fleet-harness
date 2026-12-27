import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS, fontFamilyForAxis, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";

import { fetchGlobalSettingsState, readServerExperiments, updateGlobalSettings } from "./global-settings-api.js";
import { getShortcutOverrides, setShortcutOverrides } from "../../../core/client/src/integration/shortcut-bindings.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { useOptionalActiveServerStore, useOptionalScreenRuntime } from "../../../core/client/src/runtime/screen-context.js";
import { getScreenSlots, subscribeScreenRuntimeHost } from "../../../core/client/src/runtime/screen-runtime.js";
import { isServerBootAuthorized } from "../../../core/client/src/runtime/server-boot.js";
import {
  createServerBucket,
  getActiveServer,
  getBoundActiveServerAccess,
  subscribeActiveServer,
} from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

export const GLOBAL_SETTINGS_RETAIN_KEY = "settings:global";

/**
 * 이 기기(로컬/홈) 단일 소유 표시 설정 필드 목록(계약 6.1·6.5).
 * `slots.connections.home !== null`인 호스트에서는 활성 서버가 원격/WSL로 바뀌어도
 * 이 필드들은 항상 홈 서버 버킷만 읽고 쓰며, 문서 스타일도 소유 서버 변화에만 반응한다.
 */
export const DEVICE_DISPLAY_SETTINGS_FIELDS = [
  "theme",
  "fonts",
  "uiFont",
  "language",
  "shortcuts",
  "lightMotion",
  "lowerUnfocusedFrameRate",
  "avatarFuzz",
  "sidebarCommanderAvatar",
  "sidebarHideCommanders",
  "taskforceBubbleColor",
  "sideBarDoubleClickOpen",
  "commodoreChatWidth",
] as const;

export type DeviceDisplaySettingsField = (typeof DEVICE_DISPLAY_SETTINGS_FIELDS)[number];

export type GlobalSettingsField = keyof GlobalSettingsState;

const DEVICE_DISPLAY_SETTINGS_FIELD_SET: ReadonlySet<GlobalSettingsField> = new Set<GlobalSettingsField>(
  DEVICE_DISPLAY_SETTINGS_FIELDS,
);

export function isDeviceDisplaySettingsField(field: GlobalSettingsField): field is DeviceDisplaySettingsField {
  return DEVICE_DISPLAY_SETTINGS_FIELD_SET.has(field);
}

/** 저장된 글꼴 설정을 문서에 반영한다 — 표시 설정 소유 서버가 값을 확정·되돌릴 때마다 호출된다. */
function applyFontSettingsToDocument(fonts: ConsoleFontSettings): void {
  if (typeof document === "undefined") return;
  const style = document.documentElement.style;
  for (const axis of ["ui", "content", "code"] as const) {
    style.setProperty(`--font-${axis}`, fontFamilyForAxis(fonts, axis));
    style.setProperty(`--font-${axis}-size`, `${fonts[axis].size}px`);
  }
  style.setProperty("--font-ui-scale", String(fonts.ui.size / 14));
  document.documentElement.setAttribute("data-ui-font", fonts.ui.font.source);
}

const EMPTY_SHORTCUTS = {};

function applyDocumentSettings(state: GlobalSettingsState | null): void {
  const targetShortcuts = state?.shortcuts ?? EMPTY_SHORTCUTS;
  if (targetShortcuts !== getShortcutOverrides()) {
    setShortcutOverrides(targetShortcuts);
  }
  if (state?.fonts) {
    applyFontSettingsToDocument(state.fonts);
  } else if (state === null) {
    applyFontSettingsToDocument(DEFAULT_FONTS);
  }
}

/** `integration/store.ts`가 로드되지 않은 단독 실행·시험 환경에서 문서 `data-theme`만 보정한다. */
function applyDocumentThemeFallback(state: GlobalSettingsState | null): void {
  if (state?.theme && typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") !== state.theme) {
    document.documentElement.setAttribute("data-theme", state.theme);
  }
}

export interface GlobalSettingsStoreState {
  readonly loadStatus: "pending" | "ready" | "failed";
  readonly loading: boolean;
  readonly state: GlobalSettingsState | null;
  readonly savingFields: ReadonlySet<GlobalSettingsField>;
  /** 아직 해소되지 않은 저장 실패 중 가장 최근 것. 해소되면 사라진다. */
  readonly error: string | null;
}

type Listener = () => void;

interface GlobalSettingsBucket {
  /**
   * 저장이 진행 중인 필드들. 예전에는 이 자리가 단일 값이어서 어떤 필드든 저장 중이면 무관한
   * 필드의 저장까지 거부됐고, 거부된 쪽은 아무 말 없이 사라졌다 — 연달아 저장되는 설정 중
   * 뒤엣것이 조용히 유실되는 경로다.
   */
  readonly savingFields: Set<GlobalSettingsField>;
  /**
   * 아직 해소되지 않은 필드별 저장 실패. 필드마다 따로 들고 있어야, 겹쳐 나간 다른 필드의
   * 성공이 남의 실패 메시지를 지우고 그 되돌림을 다시 무음으로 만드는 일이 없다.
   */
  readonly failedFields: Map<GlobalSettingsField, string>;
  snapshot: GlobalSettingsStoreState;
  loadGeneration: number;
  readonly listeners: Set<Listener>;
  disposed: boolean;
}

function createInitialSnapshot(): GlobalSettingsStoreState {
  return {
    loadStatus: "pending",
    loading: false,
    state: null,
    savingFields: new Set(),
    error: null,
  };
}

function createGlobalSettingsBucket(): GlobalSettingsBucket {
  return {
    savingFields: new Set(),
    failedFields: new Map(),
    snapshot: createInitialSnapshot(),
    loadGeneration: 0,
    listeners: new Set(),
    disposed: false,
  };
}

function disposeGlobalSettingsBucket(bucket: GlobalSettingsBucket): void {
  bucket.disposed = true;
  bucket.loadGeneration += 1;
  bucket.savingFields.clear();
  bucket.failedFields.clear();
  bucket.snapshot = createInitialSnapshot();
  bucket.listeners.clear();
}

const activeListeners = new Set<Listener>();
const displayListeners = new Set<Listener>();
const buckets = createServerBucket<GlobalSettingsBucket>({
  key: GLOBAL_SETTINGS_RETAIN_KEY,
  create: () => createGlobalSettingsBucket(),
  dispose: disposeGlobalSettingsBucket,
});
let lastSyncedServer: ServerStore | null | undefined = undefined;
let lastSyncedDisplayOwner: ServerStore | null | undefined = undefined;
let activeServerWatcherInstalled = false;

/**
 * 기기 표시 설정(`DEVICE_DISPLAY_SETTINGS_FIELDS`)의 단일 소유 서버를 반환한다(계약 6.1).
 * `slots.connections.home`이 있고 레지스트리에서 찾을 수 있으면 항상 그 `homeStore`를 반환하며,
 * `home === null`(Mobile 또는 home 슬롯 없는 단독 시험)일 때만 `getActiveServer()`로 폴백한다.
 */
export function getDisplaySettingsOwnerServer(): ServerStore | null {
  const homeId = getScreenSlots()?.connections.home?.id ?? null;
  if (homeId !== null) {
    const homeStore = getBoundActiveServerAccess().get(homeId);
    if (homeStore !== null) return homeStore;
  }
  return getActiveServer();
}

function resolveFieldTarget(
  field: GlobalSettingsField,
  targetServer?: ServerStore | null,
): ServerStore | null | undefined {
  if (targetServer !== undefined) return targetServer;
  return isDeviceDisplaySettingsField(field) ? getDisplaySettingsOwnerServer() : undefined;
}

function syncDisplayOwnerIfChanged(): void {
  const displayOwner = getDisplaySettingsOwnerServer();
  if (displayOwner === lastSyncedDisplayOwner) return;
  lastSyncedDisplayOwner = displayOwner;
  const { bucket } = resolveBucket(displayOwner);
  applyDocumentSettings(bucket.snapshot.state);
  for (const listener of [...displayListeners]) listener();
  applyDocumentThemeFallback(bucket.snapshot.state);
}

function ensureActiveServerWatcher(): void {
  if (activeServerWatcherInstalled) return;
  activeServerWatcherInstalled = true;
  subscribeActiveServer(
    (active) => {
      if (active !== lastSyncedServer) {
        notifyGlobalSettingsActiveServerChanged();
      } else {
        syncDisplayOwnerIfChanged();
      }
    },
    { immediate: false },
  );
  subscribeScreenRuntimeHost(() => {
    syncDisplayOwnerIfChanged();
  });
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: GlobalSettingsBucket; readonly server: ServerStore | null } {
  ensureActiveServerWatcher();
  return buckets.resolve(target);
}

/**
 * 활성 서버 전환 시 서버 소유 설정 구독자(`activeListeners`)를 깨운다.
 * 기기 표시 설정 소유 서버(`displayOwner`)가 이전과 같으면(`home ↔ remote/WSL` 전환)
 * 문서 글꼴·단축키·테마를 절대 재적용하거나 초기화하지 않는다.
 */
export function notifyGlobalSettingsActiveServerChanged(): void {
  const active = getActiveServer();
  lastSyncedServer = active;
  const displayOwner = getDisplaySettingsOwnerServer();
  const displayOwnerChanged = displayOwner !== lastSyncedDisplayOwner;
  const displayBucket = displayOwnerChanged ? resolveBucket(displayOwner).bucket : null;
  if (displayOwnerChanged) {
    lastSyncedDisplayOwner = displayOwner;
    applyDocumentSettings(displayBucket!.snapshot.state);
  }
  const notified = new Set<Listener>();
  for (const listener of [...activeListeners]) {
    notified.add(listener);
    listener();
  }
  if (displayOwnerChanged) {
    for (const listener of [...displayListeners]) {
      if (!notified.has(listener)) {
        notified.add(listener);
        listener();
      }
    }
    applyDocumentThemeFallback(displayBucket!.snapshot.state);
  }
}

export function useGlobalSettingsStore(): GlobalSettingsStoreState {
  const contextServer = useOptionalActiveServerStore();
  useEffect(() => {
    const active = contextServer ?? getActiveServer();
    if (active !== lastSyncedServer) {
      notifyGlobalSettingsActiveServerChanged();
    }
  }, [contextServer]);
  const subscribeActive = useCallback(
    (listener: Listener) => {
      ensureActiveServerWatcher();
      activeListeners.add(listener);
      const bucket = contextServer ? resolveBucket(contextServer).bucket : null;
      bucket?.listeners.add(listener);
      return () => {
        activeListeners.delete(listener);
        bucket?.listeners.delete(listener);
      };
    },
    [contextServer],
  );
  const getSnapshot = useCallback(
    () => resolveBucket(contextServer ?? undefined).bucket.snapshot,
    [contextServer],
  );
  return useSyncExternalStore(subscribeActive, getSnapshot, getSnapshot);
}

export function getGlobalSettingsStoreState(server?: ServerStore | null): GlobalSettingsStoreState {
  return resolveBucket(server).bucket.snapshot;
}

export function getDisplaySettingsStoreState(): GlobalSettingsStoreState {
  return resolveBucket(getDisplaySettingsOwnerServer()).bucket.snapshot;
}

export function useDeviceDisplaySettingsStore(): GlobalSettingsStoreState {
  const runtime = useOptionalScreenRuntime();
  const contextServer = useOptionalActiveServerStore();
  const homeId = runtime?.slots.connections.home?.id ?? null;
  const contextOwner = runtime !== null
    ? (homeId !== null ? runtime.servers.get(homeId) ?? contextServer : contextServer)
    : undefined;

  useEffect(() => {
    syncDisplayOwnerIfChanged();
  }, [contextOwner]);

  const subscribeDisplay = useCallback(
    (listener: Listener) => {
      ensureActiveServerWatcher();
      displayListeners.add(listener);
      const bucket = contextOwner ? resolveBucket(contextOwner).bucket : null;
      bucket?.listeners.add(listener);
      return () => {
        displayListeners.delete(listener);
        bucket?.listeners.delete(listener);
      };
    },
    [contextOwner],
  );
  const getSnapshot = useCallback(
    () => resolveBucket(contextOwner !== undefined ? contextOwner : getDisplaySettingsOwnerServer()).bucket.snapshot,
    [contextOwner],
  );
  return useSyncExternalStore(subscribeDisplay, getSnapshot, getSnapshot);
}

export function subscribeDisplaySettings(listener: Listener): () => void {
  ensureActiveServerWatcher();
  displayListeners.add(listener);
  return () => {
    displayListeners.delete(listener);
  };
}

/**
 * 기기 표시 설정 소유 서버가 부팅 가능(`open`·`reconnecting`)하고 아직 로드되지 않았으면 1회 로드한다.
 * 비홈 원격 서버를 보는 중 설정 화면이 열려도 홈 표시 설정이 비지 않게 보장한다.
 */
export async function ensureDisplaySettingsLoaded(signal?: AbortSignal): Promise<void> {
  const displayOwner = getDisplaySettingsOwnerServer();
  if (!displayOwner || !isServerBootAuthorized(displayOwner)) return;
  const { bucket } = resolveBucket(displayOwner);
  if (bucket.disposed || bucket.snapshot.loadStatus === "ready" || bucket.snapshot.loading) return;
  await loadGlobalSettings(signal, displayOwner);
}

export function hydrateGlobalSettings(state: GlobalSettingsState, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  bucket.loadGeneration += 1;
  // 서버가 권위 있는 상태를 다시 준 순간, 그 전의 저장 실패는 더 이상 화면이 말할 사실이
  // 아니다. 여기서 거두지 않으면 다음에 성공하는 저장이 이미 사라진 경고를 되살린다.
  bucket.failedFields.clear();
  setBucketSnapshot(bucket, server, { loadStatus: "ready", loading: false, state, error: null });
}

export function failGlobalSettingsLoad(error: unknown, targetServer?: ServerStore | null): void {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  // 마지막으로 성공한 상태는 지우지 않는다. 일시적인 읽기 실패가 콘솔을 설정 없는 상태로
  // 떨어뜨리면 사용자에게 남는 선택지는 리로드뿐이다.
  setBucketSnapshot(bucket, server, { loadStatus: "failed", loading: false, error: toErrorMessage(error) });
}

/** 이 필드가 지금 저장 중인지. 무관한 필드의 저장을 기다리지 않으려는 호출자를 위한 것이다. */
export function isSavingGlobalSettingsField(field: GlobalSettingsField, targetServer?: ServerStore | null): boolean {
  return resolveBucket(resolveFieldTarget(field, targetServer)).bucket.savingFields.has(field);
}

export function subscribe(listener: Listener, targetServer?: ServerStore | null): () => void {
  ensureActiveServerWatcher();
  if (targetServer) {
    const { bucket } = resolveBucket(targetServer);
    bucket.listeners.add(listener);
    return () => {
      bucket.listeners.delete(listener);
    };
  }
  activeListeners.add(listener);
  return () => {
    activeListeners.delete(listener);
  };
}

export function applyExternalExperiments(
  rawExperiments: unknown,
  targetServer?: ServerStore | null,
): ConsoleExperimentSettings {
  const experiments = readServerExperiments(rawExperiments);
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed || bucket.savingFields.has("experiments")) return experiments;
  if (bucket.snapshot.state) {
    setBucketSnapshot(bucket, server, {
      state: { ...bucket.snapshot.state, experiments },
    });
  }
  return experiments;
}

/** 창에서 받은 테마는 기기 표시 설정에만 반영한다. 서버에 다시 저장하지 않는다. */
export function applyExternalTheme(theme: GlobalSettingsState["theme"]): void {
  const { bucket, server } = resolveBucket(getDisplaySettingsOwnerServer());
  const current = bucket.snapshot.state;
  if (bucket.disposed || !current || bucket.savingFields.has("theme") || current.theme === theme) return;
  bucket.loadGeneration += 1;
  setBucketSnapshot(bucket, server, { state: { ...current, theme }, loading: false });
}

/**
 * 외부(다른 창·다른 탭·API)에서 저장된 모션 표시 설정 변경을 즉시 반영한다.
 * 저장 중인 필드는 덮어쓰지 않고, 이 소식보다 먼저 출발한 `loadGlobalSettings` 응답은 세대 증가로 걸러낸다.
 */
export function applyExternalMotion(
  rawMotion: unknown,
  targetServer?: ServerStore | null,
): void {
  if (!rawMotion || typeof rawMotion !== "object") return;
  const record = rawMotion as Record<string, unknown>;
  const hasLightMotion = typeof record.lightMotion === "boolean";
  const hasLowerUnfocused = typeof record.lowerUnfocusedFrameRate === "boolean";
  if (!hasLightMotion && !hasLowerUnfocused) return;
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed) return;
  bucket.loadGeneration += 1;
  const current = bucket.snapshot.state;
  if (!current) return;
  const nextLightMotion = hasLightMotion && !bucket.savingFields.has("lightMotion")
    ? (record.lightMotion as boolean)
    : current.lightMotion;
  const nextLowerUnfocused = hasLowerUnfocused && !bucket.savingFields.has("lowerUnfocusedFrameRate")
    ? (record.lowerUnfocusedFrameRate as boolean)
    : current.lowerUnfocusedFrameRate;
  if (nextLightMotion === current.lightMotion && nextLowerUnfocused === current.lowerUnfocusedFrameRate) {
    return;
  }
  setBucketSnapshot(bucket, server, {
    state: {
      ...current,
      lightMotion: nextLightMotion,
      lowerUnfocusedFrameRate: nextLowerUnfocused,
    },
  });
}

export async function loadGlobalSettings(signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  // 저장 중인 값은 GET보다 최신이다. 저장 전 출발한 읽기도 세대로 걸러낸다.
  if (bucket.disposed || signal?.aborted || bucket.savingFields.size > 0) return;
  const generation = ++bucket.loadGeneration;
  setBucketSnapshot(bucket, server, { loading: true });
  try {
    const state = await fetchGlobalSettingsState(signal, server);
    if (bucket.disposed || signal?.aborted || generation !== bucket.loadGeneration) return;
    bucket.failedFields.clear();
    setBucketSnapshot(bucket, server, { loadStatus: "ready", state, error: null });
  } catch (error) {
    if (bucket.disposed || signal?.aborted || generation !== bucket.loadGeneration || isConnectionSwitchedError(error)) return;
    setBucketSnapshot(bucket, server, { loadStatus: "failed", error: toErrorMessage(error) });
  } finally {
    if (!bucket.disposed && generation === bucket.loadGeneration) setBucketSnapshot(bucket, server, { loading: false });
  }
}

export async function setGlobalSettingsField<Field extends GlobalSettingsField>(
  field: Field,
  value: GlobalSettingsState[Field],
  targetServer?: ServerStore | null,
): Promise<boolean> {
  const { bucket, server } = resolveBucket(resolveFieldTarget(field, targetServer));
  // 같은 필드에 대한 겹친 저장만 막는다. 다른 필드는 서로를 기다릴 이유가 없고, 기다리게 하면
  // 그 사이 눌린 설정이 아무 말 없이 버려진다.
  if (bucket.disposed || bucket.savingFields.has(field)) return false;
  bucket.loadGeneration += 1;
  const previousValue = bucket.snapshot.state ? bucket.snapshot.state[field] : undefined;
  const optimisticState = bucket.snapshot.state ? { ...bucket.snapshot.state, [field]: value } as GlobalSettingsState : null;
  bucket.savingFields.add(field);
  // 이 필드를 다시 시도하는 것이므로 이 필드의 지난 실패만 거둔다.
  bucket.failedFields.delete(field);
  setBucketSnapshot(bucket, server, { state: optimisticState, loading: false, error: currentError(bucket) });
  try {
    const result = await updateGlobalSettings({ [field]: value }, undefined, server);
    if (bucket.disposed) return false;
    bucket.savingFields.delete(field);
    // 서버 응답을 통째로 덮으면 그 사이 낙관적으로 반영된 다른 필드가 되감긴다. 이 요청이
    // 실제로 바꾼 필드만 서버 값으로 확정하고 나머지는 현재 스냅샷을 남긴다.
    const merged = bucket.snapshot.state
      ? { ...bucket.snapshot.state, [field]: result.state[field] } as GlobalSettingsState
      : result.state;
    bucket.failedFields.delete(field);
    setBucketSnapshot(bucket, server, { state: merged, error: currentError(bucket) });
    return true;
  } catch (error) {
    if (bucket.disposed) return false;
    bucket.savingFields.delete(field);
    // 이 필드만 되돌린다. 스냅샷 전체를 되돌리면 그동안 성공한 다른 필드의 저장까지 사라진다.
    const reverted = bucket.snapshot.state && previousValue !== undefined
      ? { ...bucket.snapshot.state, [field]: previousValue } as GlobalSettingsState
      : bucket.snapshot.state;
    if (!isConnectionSwitchedError(error)) {
      bucket.failedFields.set(field, toErrorMessage(error));
    }
    setBucketSnapshot(bucket, server, { state: reverted, error: currentError(bucket) });
    return false;
  }
}

/** 해소되지 않은 실패 중 가장 최근 것. 하나도 없으면 null이라 화면이 조용해진다. */
function currentError(bucket: GlobalSettingsBucket): string | null {
  let latest: string | null = null;
  for (const message of bucket.failedFields.values()) latest = message;
  return latest;
}

function setBucketSnapshot(
  bucket: GlobalSettingsBucket,
  server: ServerStore | null,
  patch: Partial<GlobalSettingsStoreState>,
): void {
  if (bucket.disposed) return;
  bucket.snapshot = { ...bucket.snapshot, ...patch, savingFields: new Set(bucket.savingFields) };
  const isActive = server === getActiveServer();
  const displayOwner = getDisplaySettingsOwnerServer();
  const isDisplayOwner = server === displayOwner;
  if (isActive) {
    lastSyncedServer = server;
  }
  if (isDisplayOwner) {
    lastSyncedDisplayOwner = server;
    // 단축키·글꼴·테마는 기기 표시 설정 소유 서버(홈, 또는 홈이 없을 때 활성 서버)일 때만
    // 문서에 반영한다 — 원격/WSL 서버의 수화나 늦은 저장이 문서 모양과 단축키를 덮지 않게 막는다.
    if (patch.state) {
      applyDocumentSettings(patch.state);
    }
  }
  const notified = new Set<Listener>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (isActive) {
    for (const listener of [...activeListeners]) {
      if (!notified.has(listener)) {
        notified.add(listener);
        listener();
      }
    }
  }
  if (isDisplayOwner) {
    for (const listener of [...displayListeners]) {
      if (!notified.has(listener)) {
        notified.add(listener);
        listener();
      }
    }
    if (patch.state) {
      applyDocumentThemeFallback(patch.state);
    }
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
