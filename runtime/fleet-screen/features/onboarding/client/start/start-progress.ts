import { useMemo, useSyncExternalStore } from "react";

import { getScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";

/**
 * 시작 온보딩을 어디까지 했는가. 앱을 끄거나 「나중에」로 나가도 하던 데서 잇기 위해 이 기기에 둔다.
 * 첫 답장을 받으면 지운다. 다시 뜰지는 설정의 본 기록(`COMMISSIONING_SEEN_KEY`)이 정하고, 이 값은 자리만 기억한다.
 */
const START_PROGRESS_STORAGE_KEY = "fleet-console.start-onboarding";

export const START_PROVIDERS = ["claude", "codex", "antigravity"] as const;
export type StartProvider = (typeof START_PROVIDERS)[number];
export const START_PROVIDER_NAME: Readonly<Record<StartProvider, string>> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
export type StartStep = "greet" | "ai" | "crew" | "ask";
const STEPS: readonly StartProgress["step"][] = ["greet", "ai", "crew", "ask", "sent"];

export interface StartProgress {
  /** `sent`는 첫 부탁을 보내고 답장을 기다리는 동안이다. 답장이 실패하면 여기서 AI를 다시 고른다. */
  readonly step: StartStep | "sent";
  readonly provider: StartProvider | null;
  readonly name: string;
  /** 고른 얼굴. 아직 고르지 않았으면 0이다. */
  readonly base: number;
  readonly commodoreId: string | null;
}

export const EMPTY_START_PROGRESS: StartProgress = { step: "greet", provider: null, name: "", base: 0, commodoreId: null };

function parseProgress(raw: string | null): StartProgress | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StartProgress> | null;
    const step = STEPS.find((item) => item === value?.step);
    if (!value || !step) return null;
    return {
      step,
      provider: START_PROVIDERS.find((item) => item === value.provider) ?? null,
      name: typeof value.name === "string" ? value.name : "",
      base: typeof value.base === "number" && Number.isInteger(value.base) ? value.base : 0,
      commodoreId: typeof value.commodoreId === "string" ? value.commodoreId : null,
    };
  } catch {
    return null;
  }
}

export function readStartProgress(): StartProgress | null {
  return parseProgress(getScreenStorage().device.get(START_PROGRESS_STORAGE_KEY));
}

export function saveStartProgress(progress: StartProgress | null): void {
  getScreenStorage().device.set(START_PROGRESS_STORAGE_KEY, progress && JSON.stringify(progress));
}

/** 사령관까지 만들고 첫 부탁을 보내기 전에 앱을 껐다. 목록이 비어 있지 않아도 이어서 연다. */
export function startAwaitsFirstRequest(commodoreIds: readonly string[]): boolean {
  const progress = readStartProgress();
  return progress?.step === "ask" && progress.commodoreId !== null && commodoreIds.includes(progress.commodoreId);
}

const subscribe = (listener: () => void): (() => void) => getScreenStorage().device.subscribe(START_PROGRESS_STORAGE_KEY, listener);
const readRaw = (): string | null => getScreenStorage().device.get(START_PROGRESS_STORAGE_KEY);

export function useStartProgress(): StartProgress | null {
  const raw = useSyncExternalStore(subscribe, readRaw, readRaw);
  return useMemo(() => parseProgress(raw), [raw]);
}
