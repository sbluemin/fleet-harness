import { useSyncExternalStore } from "react";

import { createListenerSet } from "../integration/listener-set.js";
import { getOptionalScreenStorage, getScreenSlots } from "./screen-runtime.js";

/**
 * 컴패니언과 제독이 함께 켜진 적이 있는지 서버마다 남기는 기기 영속 키.
 *
 * 컴패니언은 따르는 서버의 제독이 켜져 있어야 보인다. 표시가 없으면 이 서버를 처음 따르는 것이므로 한 번 함께 켜 주고,
 * 표시가 있는데 꺼져 있으면 사람이 끈 것이므로 다시 켜지 않고 컴패니언을 끈다.
 * 집 서버는 표시가 하나뿐이던 때의 키를 그대로 쓴다.
 */
const COMPANION_ADMIRAL_PAIRED_KEY = "fleet-console.companion.admiralPaired";

function pairedKey(serverId: string | null): string {
  const homeId = getScreenSlots()?.connections.home?.id ?? null;
  return serverId === null || serverId === homeId
    ? COMPANION_ADMIRAL_PAIRED_KEY
    : `${COMPANION_ADMIRAL_PAIRED_KEY}.${serverId}`;
}

export function isCompanionPairedWithAdmiral(serverId: string | null): boolean {
  return getOptionalScreenStorage()?.device.get(pairedKey(serverId)) === "1";
}

export function markCompanionPairedWithAdmiral(serverId: string | null): void {
  const storage = getOptionalScreenStorage();
  const key = pairedKey(serverId);
  if (storage === null || storage.device.get(key) === "1") return;
  storage.device.set(key, "1");
  storage.flush();
}

/** 컴패니언을 켜지 못한 이유. `outdated`는 그 서버가 제독 설정을 모르는 옛 버전이라는 뜻이다. */
export interface CompanionEnableFailure {
  readonly serverId: string | null;
  readonly reason: "outdated" | "save-failed";
}

let enableFailure: CompanionEnableFailure | null = null;
const failureListeners = createListenerSet();

export function setCompanionEnableFailure(next: CompanionEnableFailure | null): void {
  if (enableFailure === next) return;
  enableFailure = next;
  failureListeners.emit();
}

const readFailure = (): CompanionEnableFailure | null => enableFailure;

export function useCompanionEnableFailure(): CompanionEnableFailure | null {
  return useSyncExternalStore(failureListeners.subscribe, readFailure, readFailure);
}
