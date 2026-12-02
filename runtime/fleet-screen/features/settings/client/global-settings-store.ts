import { useSyncExternalStore } from "react";
import { fontFamilyForAxis, type ConsoleFontSettings } from "@fleet-console/protocol/features/settings/shared/fonts";

import { fetchGlobalSettingsState, updateGlobalSettings } from "./global-settings-api.js";
import { getShortcutOverrides, setShortcutOverrides } from "../../../core/client/src/integration/shortcut-bindings.js";
import type { GlobalSettingsState } from "../../../core/client/src/integration/types.js";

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

export type GlobalSettingsField = keyof GlobalSettingsState;

interface GlobalSettingsStoreState {
  readonly loadStatus: "pending" | "ready" | "failed";
  readonly loading: boolean;
  readonly state: GlobalSettingsState | null;
  readonly savingFields: ReadonlySet<GlobalSettingsField>;
  /** 아직 해소되지 않은 저장 실패 중 가장 최근 것. 해소되면 사라진다. */
  readonly error: string | null;
}

type Listener = () => void;

const listeners = new Set<Listener>();
/**
 * 저장이 진행 중인 필드들. 예전에는 이 자리가 단일 값이어서 어떤 필드든 저장 중이면 무관한
 * 필드의 저장까지 거부됐고, 거부된 쪽은 아무 말 없이 사라졌다 — 연달아 저장되는 설정 중
 * 뒤엣것이 조용히 유실되는 경로다.
 */
const savingFields = new Set<GlobalSettingsField>();
/**
 * 아직 해소되지 않은 필드별 저장 실패. 필드마다 따로 들고 있어야, 겹쳐 나간 다른 필드의
 * 성공이 남의 실패 메시지를 지우고 그 되돌림을 다시 무음으로 만드는 일이 없다.
 */
const failedFields = new Map<GlobalSettingsField, string>();
let snapshot: GlobalSettingsStoreState = {
  loadStatus: "pending",
  loading: false,
  state: null,
  savingFields: new Set(),
  error: null,
};
let loadGeneration = 0;

export function useGlobalSettingsStore(): GlobalSettingsStoreState {
  return useSyncExternalStore(subscribe, getGlobalSettingsStoreState, getGlobalSettingsStoreState);
}

export function getGlobalSettingsStoreState(): GlobalSettingsStoreState {
  return snapshot;
}

export function hydrateGlobalSettings(state: GlobalSettingsState): void {
  loadGeneration += 1;
  // 서버가 권위 있는 상태를 다시 준 순간, 그 전의 저장 실패는 더 이상 화면이 말할 사실이
  // 아니다. 여기서 거두지 않으면 다음에 성공하는 저장이 이미 사라진 경고를 되살린다.
  failedFields.clear();
  setSnapshot({ loadStatus: "ready", loading: false, state, error: null });
}

export function failGlobalSettingsLoad(error: unknown): void {
  // 마지막으로 성공한 상태는 지우지 않는다. 일시적인 읽기 실패가 콘솔을 설정 없는 상태로
  // 떨어뜨리면 사용자에게 남는 선택지는 리로드뿐이다.
  setSnapshot({ loadStatus: "failed", loading: false, error: toErrorMessage(error) });
}

/** 이 필드가 지금 저장 중인지. 무관한 필드의 저장을 기다리지 않으려는 호출자를 위한 것이다. */
export function isSavingGlobalSettingsField(field: GlobalSettingsField): boolean {
  return savingFields.has(field);
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadGlobalSettings(signal?: AbortSignal): Promise<void> {
  // 저장 중인 값은 GET보다 최신이다. 저장 전 출발한 읽기도 세대로 걸러낸다.
  if (signal?.aborted || savingFields.size > 0) return;
  const generation = ++loadGeneration;
  setSnapshot({ loading: true });
  try {
    const state = await fetchGlobalSettingsState(signal);
    if (signal?.aborted || generation !== loadGeneration) return;
    failedFields.clear();
    setSnapshot({ loadStatus: "ready", state, error: null });
  } catch (error) {
    if (signal?.aborted || generation !== loadGeneration) return;
    setSnapshot({ loadStatus: "failed", error: toErrorMessage(error) });
  } finally {
    if (generation === loadGeneration) setSnapshot({ loading: false });
  }
}

export async function setGlobalSettingsField<Field extends GlobalSettingsField>(field: Field, value: GlobalSettingsState[Field]): Promise<boolean> {
  // 같은 필드에 대한 겹친 저장만 막는다. 다른 필드는 서로를 기다릴 이유가 없고, 기다리게 하면
  // 그 사이 눌린 설정이 아무 말 없이 버려진다.
  if (savingFields.has(field)) return false;
  loadGeneration += 1;
  const previousValue = snapshot.state ? snapshot.state[field] : undefined;
  const optimisticState = snapshot.state ? { ...snapshot.state, [field]: value } as GlobalSettingsState : null;
  savingFields.add(field);
  // 이 필드를 다시 시도하는 것이므로 이 필드의 지난 실패만 거둔다.
  failedFields.delete(field);
  setSnapshot({ state: optimisticState, loading: false, error: currentError() });
  try {
    const result = await updateGlobalSettings({ [field]: value });
    savingFields.delete(field);
    // 서버 응답을 통째로 덮으면 그 사이 낙관적으로 반영된 다른 필드가 되감긴다. 이 요청이
    // 실제로 바꾼 필드만 서버 값으로 확정하고 나머지는 현재 스냅샷을 남긴다.
    const merged = snapshot.state
      ? { ...snapshot.state, [field]: result.state[field] } as GlobalSettingsState
      : result.state;
    failedFields.delete(field);
    setSnapshot({ state: merged, error: currentError() });
    return true;
  } catch (error) {
    savingFields.delete(field);
    // 이 필드만 되돌린다. 스냅샷 전체를 되돌리면 그동안 성공한 다른 필드의 저장까지 사라진다.
    const reverted = snapshot.state && previousValue !== undefined
      ? { ...snapshot.state, [field]: previousValue } as GlobalSettingsState
      : snapshot.state;
    failedFields.set(field, toErrorMessage(error));
    setSnapshot({ state: reverted, error: currentError() });
    return false;
  }
}

/** 해소되지 않은 실패 중 가장 최근 것. 하나도 없으면 null이라 화면이 조용해진다. */
function currentError(): string | null {
  let latest: string | null = null;
  for (const message of failedFields.values()) latest = message;
  return latest;
}

function setSnapshot(patch: Partial<GlobalSettingsStoreState>): void {
  snapshot = { ...snapshot, ...patch, savingFields: new Set(savingFields) };
  // 단축키 등록부는 이 스토어의 상태를 그대로 따른다 — 부트스트랩뿐 아니라 설정 페인의 재요청,
  // 낙관 반영, 저장 실패의 되돌림까지. 여기서 맞추지 않으면 부팅 때 읽기가 실패한 세션은 나중에
  // 설정을 열어 서버 값을 받아도 기본 조합으로 발화한다.
  if (patch.state && patch.state.shortcuts !== getShortcutOverrides()) setShortcutOverrides(patch.state.shortcuts);
  if (patch.state?.fonts) applyFontSettingsToDocument(patch.state.fonts);
  for (const listener of listeners) listener();
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
