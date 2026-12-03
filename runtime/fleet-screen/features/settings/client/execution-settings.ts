import { OBJECTIVE_CATALOG_CHANGED_EVENT } from "../../execution/client/objective-records.js";
import { useOptionalActiveServerStore } from "../../../core/client/src/runtime/screen-context.js";
import { createServerBucket, getActiveServer, requestServer, subscribeActiveServer } from "../../../core/client/src/runtime/server-bucket.js";
import { isConnectionSwitchedError, type ServerStore } from "../../../core/client/src/runtime/server-store.js";

export interface AiGatewayModelSelection {
  readonly id: string;
  /** 위임에 줄 강도. 부재 = 이 모델의 사다리 전체. */
  readonly efforts?: readonly string[];
  /** 고른 서비스 티어. 부재 = 일반. 옛 서버·저장값의 `fast`는 읽을 때 Fast로 접는다. */
  readonly speed?: "fast" | "ultrafast";
  readonly fast?: boolean;
}

export interface AiGatewaySettings {
  readonly models?: readonly AiGatewayModelSelection[];
  /**
   * 옵트인 공급자 소진 순서. 부재 = 선호 없음. 저장 시 키 부재는 서버가 "보존"으로
   * 읽으므로, 해제는 빈 배열로만 표현된다.
   */
  readonly providerPriority?: readonly AiGatewayProviderId[];
}

export type AiGatewayProviderId = "anthropic" | "codex" | "xai" | "claude" | "muse-code" | "opencode" | "gemini" | "antigravity";

/** Absent / null is Auto. `"early"` / `"late"` are 88 / 97. A number is Custom 70–99. */
export type CompactCeiling = "early" | "late" | number;

export interface AiGatewayCatalogModel {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: number | null;
  readonly fast: boolean;
  /** 이 모델이 Ultrafast 등급도 받는가. 옛 서버 응답에는 필드가 없을 수 있다. */
  readonly ultrafast?: boolean;
  readonly description: string | null;
  readonly effort: { readonly levels: readonly string[] } | null;
  /** 강도별 지능 점수. 점수가 없는 단은 키가 없다. 옛 서버 응답에는 필드 자체가 없을 수 있다. */
  readonly intelligence?: Readonly<Partial<Record<string, number>>> | null;
}

export interface AiGatewayCatalogProvider {
  readonly id: AiGatewayProviderId;
  readonly models: readonly AiGatewayCatalogModel[];
}

export interface AiGatewayCatalog {
  readonly providers: readonly AiGatewayCatalogProvider[];
  /** 역할별 추천 기준 점수(`lead`·`overseer`). 화면 안내용. */
  readonly roleThresholds?: { readonly lead: number; readonly overseer: number };
  readonly intelligenceIndex?: { readonly name: string; readonly observedAt: string };
}

/** Which xAI endpoint a subscription turn opens on. Mirrors the gateway's own vocabulary. */
export type XaiEndpointPreference = "direct" | "cli-proxy";

export interface SystemPromptSettingsState {
  readonly aiGateway: AiGatewaySettings | null;
  readonly aiGatewayCatalog: AiGatewayCatalog;
  readonly wireLogEnabled: boolean;
  readonly compactCeiling: CompactCeiling | null;
  readonly xaiEndpoint: XaiEndpointPreference;
  /** 공급자 로그인 상태. null·부재는 아직 모름이라 로그인 필요로 보지 않는다. */
  readonly aiGatewayLogin: Readonly<Partial<Record<AiGatewayProviderId, string | null>>>;
}

export type SystemPromptSettingsUpdate =
  | { readonly aiGateway: AiGatewaySettings | null }
  | { readonly wireLogEnabled: boolean }
  | { readonly compactCeiling: CompactCeiling | null }
  | { readonly xaiEndpoint: XaiEndpointPreference };

class TerminalSettingsApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TerminalSettingsApiError";
    this.status = status;
  }
}

export async function fetchSystemPromptSettings(
  signal?: AbortSignal,
  targetServer?: ServerStore | null,
): Promise<SystemPromptSettingsState> {
  const originServer = targetServer ?? getActiveServer();
  const response = await requestServer("/api/v1/agent/settings", { signal }, originServer);
  await assertOk(response);
  return assertSystemPromptSettingsState(await response.json(), response.status);
}

export async function saveSystemPromptSettings(
  settings: SystemPromptSettingsUpdate,
  signal?: AbortSignal,
  targetServer?: ServerStore | null,
): Promise<SystemPromptSettingsState> {
  const originServer = targetServer ?? getActiveServer();
  const response = await requestServer("/api/v1/agent/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
    signal,
  }, originServer);
  await assertOk(response);
  const state = assertSystemPromptSettingsState(await response.json(), response.status);
  if ("aiGateway" in settings && (originServer === null || getActiveServer() === originServer)) {
    window.dispatchEvent(new Event(OBJECTIVE_CATALOG_CHANGED_EVENT));
  }
  return state;
}

async function assertOk(response: Response): Promise<void> {
  if (response.ok) return;
  let message = response.statusText || `HTTP ${response.status}`;
  try {
    const payload = await response.json() as { readonly error?: unknown };
    if (typeof payload.error === "string") message = payload.error;
  } catch {
    // 응답 본문이 JSON이 아니면 statusText를 사용한다.
  }
  throw new TerminalSettingsApiError(response.status, message);
}

function assertSystemPromptSettingsState(value: unknown, status: number): SystemPromptSettingsState {
  const payload = value as Partial<SystemPromptSettingsState>;
  if (
    !payload
    || !isAiGatewayCatalog(payload.aiGatewayCatalog)
    || typeof payload.wireLogEnabled !== "boolean"
    || !isCompactCeiling(payload.compactCeiling)
    || !isXaiEndpointPreference(payload.xaiEndpoint)
  ) {
    throw new TerminalSettingsApiError(status, "Invalid Terminal settings response");
  }
  return {
    aiGateway: payload.aiGateway ?? null,
    aiGatewayCatalog: payload.aiGatewayCatalog,
    wireLogEnabled: payload.wireLogEnabled,
    compactCeiling: payload.compactCeiling,
    xaiEndpoint: payload.xaiEndpoint,
    aiGatewayLogin: isAiGatewayLogin(payload.aiGatewayLogin) ? payload.aiGatewayLogin : {},
  };
}

function isAiGatewayLogin(value: unknown): value is SystemPromptSettingsState["aiGatewayLogin"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((status) => status === null || typeof status === "string");
}

function isXaiEndpointPreference(value: unknown): value is XaiEndpointPreference {
  return value === "direct" || value === "cli-proxy";
}

function isAiGatewayCatalog(value: unknown): value is AiGatewayCatalog {
  if (!value || typeof value !== "object") return false;
  const providers = (value as AiGatewayCatalog).providers;
  return Array.isArray(providers) && providers.every((provider) =>
    provider && typeof provider.id === "string" && Array.isArray(provider.models));
}

function isCompactCeiling(value: unknown): value is CompactCeiling | null {
  if (value === null) return true;
  if (value === "early" || value === "late") return true;
  return typeof value === "number" && Number.isInteger(value) && value >= 70 && value <= 99;
}

import * as React from "react";


// aiGatewayCatalog는 서버 소유 읽기 전용 투영이라 저장 필드에서 제외한다.
export type SystemPromptSettingsField = "aiGateway" | "wireLogEnabled" | "compactCeiling" | "xaiEndpoint";

interface SystemPromptSettingsStoreState {
  readonly loading: boolean;
  readonly state: SystemPromptSettingsState | null;
  readonly savingFields: ReadonlySet<SystemPromptSettingsField>;
  readonly error: string | null;
}

type Listener = () => void;

export const EXECUTION_SETTINGS_RETAIN_KEY = "settings:execution";

interface SystemPromptSettingsBucket {
  snapshot: SystemPromptSettingsStoreState;
  /** 로드 세대값. 저장(낙관적 갱신)이 시작되면 증가시켜, 그 이전에 출발한 in-flight GET 응답을 폐기한다. */
  loadGeneration: number;
  readonly savingFields: Set<SystemPromptSettingsField>;
  readonly failedFields: Map<SystemPromptSettingsField, string>;
  /**
   * 저장이 도는 동안 같은 필드에 들어온 다음 값. 목록형 필드(체크박스 여러 개)는 연달아 누르는
   * 것이 정상 사용이라, 저장 중 조작을 거절하면 사용자가 만진 것이 조용히 사라진다. 중간 값은
   * 서버에 보낼 이유가 없으므로 필드당 마지막 의도 하나만 남긴다.
   */
  readonly pendingValues: Map<SystemPromptSettingsField, unknown>;
  readonly listeners: Set<Listener>;
  disposed: boolean;
}

function createInitialSnapshot(): SystemPromptSettingsStoreState {
  return {
    loading: false,
    state: null,
    savingFields: new Set(),
    error: null,
  };
}

function createSystemPromptSettingsBucket(): SystemPromptSettingsBucket {
  return {
    snapshot: createInitialSnapshot(),
    loadGeneration: 0,
    savingFields: new Set(),
    failedFields: new Map(),
    pendingValues: new Map(),
    listeners: new Set(),
    disposed: false,
  };
}

function disposeSystemPromptSettingsBucket(bucket: SystemPromptSettingsBucket): void {
  bucket.disposed = true;
  bucket.loadGeneration += 1;
  bucket.savingFields.clear();
  bucket.failedFields.clear();
  bucket.pendingValues.clear();
  bucket.snapshot = createInitialSnapshot();
  bucket.listeners.clear();
}

const activeListeners = new Set<Listener>();
const buckets = createServerBucket<SystemPromptSettingsBucket>({
  key: EXECUTION_SETTINGS_RETAIN_KEY,
  create: () => createSystemPromptSettingsBucket(),
  dispose: disposeSystemPromptSettingsBucket,
});
let activeWatcherInstalled = false;

function ensureActiveServerWatcher(): void {
  if (activeWatcherInstalled) return;
  activeWatcherInstalled = true;
  subscribeActiveServer(() => {
    for (const listener of [...activeListeners]) listener();
  }, { immediate: false });
}

function resolveBucket(
  target?: ServerStore | null,
): { readonly bucket: SystemPromptSettingsBucket; readonly server: ServerStore | null } {
  ensureActiveServerWatcher();
  return buckets.resolve(target);
}

export function useSystemPromptSettingsStore(): SystemPromptSettingsStoreState {
  const contextServer = useOptionalActiveServerStore();
  const subscribeActive = React.useCallback(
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
  const getSnapshot = React.useCallback(
    () => resolveBucket(contextServer ?? undefined).bucket.snapshot,
    [contextServer],
  );
  return React.useSyncExternalStore(subscribeActive, getSnapshot, getSnapshot);
}

export function getSystemPromptSettingsStoreState(targetServer?: ServerStore | null): SystemPromptSettingsStoreState {
  return resolveBucket(targetServer).bucket.snapshot;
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

export async function loadSystemPromptSettings(signal?: AbortSignal, targetServer?: ServerStore | null): Promise<void> {
  const { bucket, server } = resolveBucket(targetServer);
  if (bucket.disposed || signal?.aborted || bucket.savingFields.size > 0) return;
  const generation = ++bucket.loadGeneration;
  setBucketSnapshot(bucket, server, { loading: true });
  try {
    const state = await fetchSystemPromptSettings(signal, server);
    if (bucket.disposed || signal?.aborted || generation !== bucket.loadGeneration) return;
    bucket.failedFields.clear();
    setBucketSnapshot(bucket, server, { state, error: null });
  } catch (error) {
    if (bucket.disposed || signal?.aborted || generation !== bucket.loadGeneration || isConnectionSwitchedError(error)) return;
    setBucketSnapshot(bucket, server, { error: toErrorMessage(error) });
  } finally {
    if (!bucket.disposed && generation === bucket.loadGeneration) setBucketSnapshot(bucket, server, { loading: false });
  }
}

export async function setSystemPromptSettingsField<Field extends SystemPromptSettingsField>(
  field: Field,
  value: SystemPromptSettingsState[Field],
  targetServer?: ServerStore | null,
): Promise<boolean> {
  const { bucket, server } = resolveBucket(targetServer);
  const current = bucket.snapshot.state;
  if (bucket.disposed || !current) return false;
  bucket.loadGeneration += 1;
  // 낙관 갱신은 조건 없이 즉시 선다 — 저장이 도는 중이어도 화면은 방금 누른 것을 보여 준다.
  setBucketSnapshot(bucket, server, { state: { ...current, [field]: value }, loading: false, error: currentError(bucket) });
  if (bucket.savingFields.has(field)) {
    // 진행 중인 저장이 이 값을 이어 보낸다.
    bucket.pendingValues.set(field, value);
    return true;
  }

  // 이 연쇄가 시작되기 전 값 — 실패하면 중간 의도가 아니라 여기로 되감는다.
  const rollback = current[field];
  bucket.savingFields.add(field);
  bucket.failedFields.delete(field);
  setBucketSnapshot(bucket, server, {});

  let sending: SystemPromptSettingsState[Field] | undefined = value;
  let ok = true;
  while (sending !== undefined) {
    if (bucket.disposed || !bucket.snapshot.state) {
      ok = false;
      break;
    }
    const update = toSettingsUpdate(field, { ...bucket.snapshot.state, [field]: sending });
    try {
      const state = await saveSystemPromptSettings(update, undefined, server);
      if (bucket.disposed || !bucket.snapshot.state) {
        ok = false;
        break;
      }
      bucket.failedFields.delete(field);
      // 전체 응답은 다른 필드의 낙관값과 카탈로그를 되감는다. 저장한 필드만 확정하되,
      // 그 사이 새 의도가 들어왔으면 서버가 확인해 준 이전 값으로 화면을 되돌리지 않는다.
      if (!bucket.pendingValues.has(field)) {
        setBucketSnapshot(bucket, server, { state: { ...bucket.snapshot.state, [field]: state[field] }, error: currentError(bucket) });
      }
    } catch (error) {
      ok = false;
      if (bucket.disposed || !bucket.snapshot.state) break;
      if (!isConnectionSwitchedError(error)) {
        bucket.failedFields.set(field, toErrorMessage(error));
      }
      bucket.pendingValues.delete(field);
      setBucketSnapshot(bucket, server, { state: { ...bucket.snapshot.state, [field]: rollback }, error: currentError(bucket) });
      break;
    }
    sending = bucket.pendingValues.has(field) ? bucket.pendingValues.get(field) as SystemPromptSettingsState[Field] : undefined;
    bucket.pendingValues.delete(field);
  }

  if (!bucket.disposed) {
    bucket.savingFields.delete(field);
    setBucketSnapshot(bucket, server, {});
  }
  return ok;
}

function toSettingsUpdate(field: SystemPromptSettingsField, state: SystemPromptSettingsState): SystemPromptSettingsUpdate {
  if (field === "aiGateway") return { aiGateway: state.aiGateway };
  if (field === "wireLogEnabled") {
    return { wireLogEnabled: state.wireLogEnabled };
  }
  if (field === "compactCeiling") {
    return { compactCeiling: state.compactCeiling };
  }
  if (field === "xaiEndpoint") {
    return { xaiEndpoint: state.xaiEndpoint };
  }
  // 후미에 아무 필드나 저장하는 폴백을 두면, 분기를 빠뜨린 새 필드가 조용히 **다른 설정**을
  // 저장한다. 필드를 더하고 분기를 빠뜨리면 이 줄이 컴파일에서 막는다.
  const unhandled: never = field;
  throw new Error(`Unsupported settings field: ${String(unhandled)}`);
}

function currentError(bucket: SystemPromptSettingsBucket): string | null {
  let latest: string | null = null;
  for (const message of bucket.failedFields.values()) latest = message;
  return latest;
}

function setBucketSnapshot(
  bucket: SystemPromptSettingsBucket,
  server: ServerStore | null,
  patch: Partial<SystemPromptSettingsStoreState>,
): void {
  if (bucket.disposed) return;
  bucket.snapshot = { ...bucket.snapshot, ...patch, savingFields: new Set(bucket.savingFields) };
  const notified = new Set<Listener>();
  for (const listener of [...bucket.listeners]) {
    notified.add(listener);
    listener();
  }
  if (server === getActiveServer()) {
    for (const listener of [...activeListeners]) {
      if (!notified.has(listener)) listener();
    }
  }
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
