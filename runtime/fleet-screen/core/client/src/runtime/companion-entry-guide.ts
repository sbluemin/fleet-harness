import { useSyncExternalStore } from "react";

import { createListenerSet } from "../integration/listener-set.js";
import {
  getOptionalScreenStorage,
  getScreenSlots,
  subscribeScreenRuntimeHost,
} from "./screen-runtime.js";

/**
 * 데스크톱 컴패니언 최초 활성화 진입·복귀 안내를 이미 확인(또는 진입)했는지 남기는 기기 영속 키.
 * Desktop의 `shell.storage`(기기 저장소)에 기록되며, 웹(컴패니언 슬롯 없음)에서는 읽거나 쓰지 않는다.
 */
export const COMPANION_ENTRY_GUIDE_SEEN_KEY = "fleet-console.companion.entryGuideSeen";

const localListeners = createListenerSet();

function hasCompanionSlot(): boolean {
  return getScreenSlots()?.shell.companion != null;
}

/**
 * 데스크톱 컴패니언 진입·복귀 안내를 이미 본 상태인지 반환한다.
 * 컴패니언 슬롯이 없는 환경(웹 등)에서는 항상 `true`로 취급해 안내가 절대 노출되지 않게 한다.
 */
export function isCompanionEntryGuideSeen(): boolean {
  if (!hasCompanionSlot()) return true;
  const storage = getOptionalScreenStorage();
  if (storage === null) return false;
  return storage.device.get(COMPANION_ENTRY_GUIDE_SEEN_KEY) === "1";
}

/** 데스크톱 컴패니언 최초 진입·복귀 안내를 아직 띄워야 하는 상태인지 반환한다. */
export function isCompanionEntryGuidePending(): boolean {
  return !isCompanionEntryGuideSeen();
}

/**
 * 최초 진입·복귀 안내를 확인/닫기/진입 처리하고 즉시 기기 저장소에 영속화한다.
 * 이후 재활성화·재부팅 시 안내가 반복 노출되지 않는다.
 */
export function markCompanionEntryGuideSeen(): void {
  if (!hasCompanionSlot()) return;
  const storage = getOptionalScreenStorage();
  if (storage !== null) {
    if (storage.device.get(COMPANION_ENTRY_GUIDE_SEEN_KEY) !== "1") {
      storage.device.set(COMPANION_ENTRY_GUIDE_SEEN_KEY, "1");
      storage.flush();
    }
  }
  localListeners.emit();
}

export function subscribeCompanionEntryGuide(listener: () => void): () => void {
  let unsubStorage: (() => void) | null = null;
  const bindStorage = (): void => {
    unsubStorage?.();
    const storage = getOptionalScreenStorage();
    unsubStorage = storage ? storage.device.subscribe(COMPANION_ENTRY_GUIDE_SEEN_KEY, listener) : null;
  };
  bindStorage();
  const unsubLocal = localListeners.subscribe(listener);
  const unsubHost = subscribeScreenRuntimeHost(() => {
    bindStorage();
    listener();
  });
  return () => {
    unsubStorage?.();
    unsubStorage = null;
    unsubLocal();
    unsubHost();
  };
}

export function useCompanionEntryGuidePending(): boolean {
  return useSyncExternalStore(
    subscribeCompanionEntryGuide,
    isCompanionEntryGuidePending,
    isCompanionEntryGuidePending,
  );
}
