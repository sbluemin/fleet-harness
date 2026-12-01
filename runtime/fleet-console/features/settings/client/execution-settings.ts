import { OBJECTIVE_CATALOG_CHANGED_EVENT } from "../../execution/client/objective-records.js";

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

export type AiGatewayProviderId = "anthropic" | "codex" | "xai" | "claude" | "muse-code" | "opencode" | "gemini";
export type AiGatewayCatalogProviderId = AiGatewayProviderId | "antigravity";

export interface AntigravityAcpSettings {
  readonly enabled: boolean;
  readonly status: "off" | "checking" | "ready" | "unavailable";
}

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
  readonly id: AiGatewayCatalogProviderId;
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
  /** 구버전 호스트는 ACP 제어를 싣지 않는다. */
  readonly antigravityAcp?: AntigravityAcpSettings;
}

export type SystemPromptSettingsUpdate =
  | { readonly aiGateway: AiGatewaySettings | null }
  | { readonly wireLogEnabled: boolean }
  | { readonly compactCeiling: CompactCeiling | null }
  | { readonly xaiEndpoint: XaiEndpointPreference }
  | { readonly antigravityAcpEnabled: boolean };

class TerminalSettingsApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "TerminalSettingsApiError";
    this.status = status;
  }
}

export async function fetchSystemPromptSettings(signal?: AbortSignal): Promise<SystemPromptSettingsState> {
  const response = await fetch("/api/v1/agent/settings", { signal });
  await assertOk(response);
  return assertSystemPromptSettingsState(await response.json(), response.status);
}

export async function saveSystemPromptSettings(settings: SystemPromptSettingsUpdate, signal?: AbortSignal): Promise<SystemPromptSettingsState> {
  const response = await fetch("/api/v1/agent/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
    signal,
  });
  await assertOk(response);
  const state = assertSystemPromptSettingsState(await response.json(), response.status);
  if ("aiGateway" in settings || "antigravityAcpEnabled" in settings) {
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
    ...(isAntigravityAcpSettings(payload.antigravityAcp) ? { antigravityAcp: payload.antigravityAcp } : {}),
  };
}

function isAntigravityAcpSettings(value: unknown): value is AntigravityAcpSettings {
  if (!value || typeof value !== "object") return false;
  const { enabled, status } = value as Partial<AntigravityAcpSettings>;
  return typeof enabled === "boolean" && (status === "off" || status === "checking" || status === "ready" || status === "unavailable");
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
export type SystemPromptSettingsField = "aiGateway" | "wireLogEnabled" | "compactCeiling" | "xaiEndpoint" | "antigravityAcp";
type SettingsFieldValue<Field extends SystemPromptSettingsField> = Exclude<SystemPromptSettingsState[Field], undefined>;

interface SystemPromptSettingsStoreState {
  readonly loading: boolean;
  readonly state: SystemPromptSettingsState | null;
  readonly savingFields: ReadonlySet<SystemPromptSettingsField>;
  readonly error: string | null;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let snapshot: SystemPromptSettingsStoreState = {
  loading: false,
  state: null,
  savingFields: new Set(),
  error: null,
};
// 로드 세대값. 저장(낙관적 갱신)이 시작되면 증가시켜, 그 이전에 출발한 in-flight GET 응답을 폐기한다.
let loadGeneration = 0;
const savingFields = new Set<SystemPromptSettingsField>();
const failedFields = new Map<SystemPromptSettingsField, string>();
/**
 * 저장이 도는 동안 같은 필드에 들어온 다음 값. 목록형 필드(체크박스 여러 개)는 연달아 누르는
 * 것이 정상 사용이라, 저장 중 조작을 거절하면 사용자가 만진 것이 조용히 사라진다. 중간 값은
 * 서버에 보낼 이유가 없으므로 필드당 마지막 의도 하나만 남긴다.
 */
const pendingValues = new Map<SystemPromptSettingsField, unknown>();
let catalogRefreshPending = false;

function refreshCatalogSettings(): void {
  if (savingFields.size > 0) {
    catalogRefreshPending = true;
    return;
  }
  catalogRefreshPending = false;
  void readSystemPromptSettings(undefined, false);
}

export function useSystemPromptSettingsStore(): SystemPromptSettingsStoreState {
  return React.useSyncExternalStore(subscribe, getSystemPromptSettingsStoreState, getSystemPromptSettingsStoreState);
}

export function getSystemPromptSettingsStoreState(): SystemPromptSettingsStoreState {
  return snapshot;
}

export function subscribe(listener: Listener): () => void {
  if (listeners.size === 0 && typeof window !== "undefined") {
    window.addEventListener(OBJECTIVE_CATALOG_CHANGED_EVENT, refreshCatalogSettings);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener(OBJECTIVE_CATALOG_CHANGED_EVENT, refreshCatalogSettings);
    }
  };
}

export function loadSystemPromptSettings(signal?: AbortSignal): Promise<void> {
  return readSystemPromptSettings(signal, true);
}

async function readSystemPromptSettings(signal: AbortSignal | undefined, clearSaveErrors: boolean): Promise<void> {
  if (signal?.aborted || savingFields.size > 0) return;
  const generation = ++loadGeneration;
  setSnapshot({ loading: true });
  try {
    const state = await fetchSystemPromptSettings(signal);
    if (signal?.aborted || generation !== loadGeneration) return;
    if (clearSaveErrors) failedFields.clear();
    setSnapshot({ state, error: currentError() });
  } catch (error) {
    if (signal?.aborted || generation !== loadGeneration) return;
    setSnapshot({ error: toErrorMessage(error) });
  } finally {
    if (generation === loadGeneration) setSnapshot({ loading: false });
  }
}

export async function setSystemPromptSettingsField<Field extends SystemPromptSettingsField>(
  field: Field,
  value: SettingsFieldValue<Field>,
): Promise<boolean> {
  const current = snapshot.state;
  if (!current || (field === "antigravityAcp" && !current.antigravityAcp)) return false;
  loadGeneration += 1;
  // 낙관 갱신은 조건 없이 즉시 선다 — 저장이 도는 중이어도 화면은 방금 누른 것을 보여 준다.
  setSnapshot({ state: { ...current, [field]: value }, loading: false, error: currentError() });
  if (savingFields.has(field)) {
    // 진행 중인 저장이 이 값을 이어 보낸다.
    pendingValues.set(field, value);
    return true;
  }

  // 이 연쇄가 시작되기 전 값 — 실패하면 중간 의도가 아니라 여기로 되감는다.
  const rollback = current[field];
  savingFields.add(field);
  failedFields.delete(field);
  setSnapshot({});

  let sending: SettingsFieldValue<Field> | undefined = value;
  let ok = true;
  while (sending !== undefined) {
    const update = toSettingsUpdate(field, { ...snapshot.state!, [field]: sending });
    try {
      const state = await saveSystemPromptSettings(update);
      failedFields.delete(field);
      // 전체 응답은 다른 필드의 낙관값과 카탈로그를 되감는다. 저장한 필드만 확정하되,
      // 그 사이 새 의도가 들어왔으면 서버가 확인해 준 이전 값으로 화면을 되돌리지 않는다.
      if (!pendingValues.has(field)) {
        const latest = snapshot.state!;
        // ACP 상태와 발견 모델은 같은 응답에서 확정하되 다른 공급자 카탈로그나 풀 선택을 되감지 않는다.
        const aiGatewayCatalog = field === "antigravityAcp" ? {
          ...latest.aiGatewayCatalog,
          providers: [
            ...latest.aiGatewayCatalog.providers.filter((provider) => provider.id !== "antigravity"),
            ...state.aiGatewayCatalog.providers.filter((provider) => provider.id === "antigravity"),
          ],
        } : latest.aiGatewayCatalog;
        setSnapshot({ state: { ...latest, [field]: state[field], aiGatewayCatalog }, error: currentError() });
      }
    } catch (error) {
      ok = false;
      failedFields.set(field, toErrorMessage(error));
      pendingValues.delete(field);
      setSnapshot({ state: { ...snapshot.state!, [field]: rollback }, error: currentError() });
      break;
    }
    sending = pendingValues.has(field) ? pendingValues.get(field) as SettingsFieldValue<Field> : undefined;
    pendingValues.delete(field);
  }

  savingFields.delete(field);
  setSnapshot({});
  if (catalogRefreshPending && savingFields.size === 0) refreshCatalogSettings();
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
  if (field === "antigravityAcp") {
    return { antigravityAcpEnabled: state.antigravityAcp!.enabled };
  }
  // 후미에 아무 필드나 저장하는 폴백을 두면, 분기를 빠뜨린 새 필드가 조용히 **다른 설정**을
  // 저장한다. 필드를 더하고 분기를 빠뜨리면 이 줄이 컴파일에서 막는다.
  const unhandled: never = field;
  throw new Error(`Unsupported settings field: ${String(unhandled)}`);
}

function currentError(): string | null {
  let latest: string | null = null;
  for (const message of failedFields.values()) latest = message;
  return latest;
}

function setSnapshot(patch: Partial<SystemPromptSettingsStoreState>): void {
  snapshot = { ...snapshot, ...patch, savingFields: new Set(savingFields) };
  for (const listener of listeners) listener();
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
