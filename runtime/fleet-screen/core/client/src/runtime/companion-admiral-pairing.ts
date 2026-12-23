import { useSyncExternalStore } from "react";

import { createListenerSet } from "../integration/listener-set.js";
import { getOptionalScreenStorage, getScreenSlots } from "./screen-runtime.js";

/**
 * 컴패니언을 이미 사용한 서버인지 기억한다. 새 원격 서버에서만 더 월드를 자동으로 켠다.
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

/** 컴패니언을 켜지 못한 이유. `outdated`는 그 서버가 제독을 제공하지 않는 옛 버전이라는 뜻이다. */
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
