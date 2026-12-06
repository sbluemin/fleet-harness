import { useCallback, useEffect, useSyncExternalStore } from "react";
import { resolveExperimentSettings, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { DEFAULT_FONTS, fontFamilyForAxis, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";

import { fetchGlobalSettingsState, updateGlobalSettings } from "./global-settings-api.js";
import { getShortcutOverrides, setShortcutOverrides } from "../../../core/client/src/integration/shortcut-bindings.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, getActiveServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

export const GLOBAL_SETTINGS_RETAIN_KEY = "settings:global";

/** 저장된 글꼴 설정을 문서에 반영한다 — 설정 스토어가 서버 값을 확정·되돌릴 때마다 호출된다. */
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

function applyDocumentSettings(state: GlobalSettingsState | null): void {
  const targetShortcuts = state ? state.shortcuts : {};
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

export type GlobalSettingsField = keyof GlobalSettingsState;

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
const buckets = createServerBucket<GlobalSettingsBucket>({
  key: GLOBAL_SETTINGS_RETAIN_KEY,
  create: () => createGlobalSettingsBucket(),
  dispose: disposeGlobalSettingsBucket,
});
let lastSyncedServer: ServerStore | null | undefined = undefined;
let activeServerWatcherInstalled = false;

function ensureActiveServerWatcher(): void {
  if (activeServerWatcherInstalled) return;
  activeServerWatcherInstalled = true;
  subscribeActiveServer(
    (active) => {
      if (active !== lastSyncedServer) {
        notifyGlobalSettingsActiveServerChanged();
      }
    },
    { immediate: false },
  );
}

function resolveBucket(target?: ServerStore | null): { readonly bucket: GlobalSettingsBucket; readonly server: ServerStore | null } {
  ensureActiveServerWatcher();
  return buckets.resolve(target);
}

/** 활성 서버 전환 시 새 서버의 전역 설정(글꼴·단축키·테마)을 문서에 즉시 반영하고 구독자를 깨운다. */
export function notifyGlobalSettingsActiveServerChanged(): void {
  const active = getActiveServer();
  lastSyncedServer = active;
  const { bucket } = resolveBucket(active);
  applyDocumentSettings(bucket.snapshot.state);
  for (const listener of [...activeListeners]) listener();
  applyDocumentThemeFallback(bucket.snapshot.state);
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
export function isSavingGlobalSettingsField(field: GlobalSettingsField): boolean {
  return resolveBucket().bucket.savingFields.has(field);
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
  const experiments = resolveExperimentSettings(rawExperiments);
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed || bucket.savingFields.has("experiments")) return experiments;
  if (bucket.snapshot.state) {
    setBucketSnapshot(bucket, server, {
      state: { ...bucket.snapshot.state, experiments },
    });
  }
  return experiments;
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
  const { bucket, server } = resolveBucket(targetServer);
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
  if (isActive) {
    lastSyncedServer = server;
    // 단축키·글꼴·테마는 활성 서버의 설정일 때만 문서에 반영한다 — 비활성 서버의 늦은 저장이
    // 지금 보고 있는 서버의 문서 모양과 단축키를 덮지 않게 막는다.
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
      if (!notified.has(listener)) listener();
    }
    if (patch.state) {
      applyDocumentThemeFallback(patch.state);
    }
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
