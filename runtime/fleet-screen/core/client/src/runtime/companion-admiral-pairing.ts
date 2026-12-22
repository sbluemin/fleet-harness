import { getOptionalScreenStorage } from "./screen-runtime.js";

/**
 * 컴패니언과 제독이 이 기기에서 함께 켜진 적이 있는지 남기는 기기 영속 키.
 *
 * 컴패니언은 제독이 켜져 있어야 보인다. 표시가 없으면 제독을 요구하지 않던 때부터 쓰던 사람이므로 제독을 한 번 켜 주고,
 * 표시가 있는데 제독이 꺼져 있으면 사람이 끈 것이므로 다시 켜지 않고 컴패니언을 끈다.
 */
const COMPANION_ADMIRAL_PAIRED_KEY = "fleet-console.companion.admiralPaired";

export function isCompanionPairedWithAdmiral(): boolean {
  return getOptionalScreenStorage()?.device.get(COMPANION_ADMIRAL_PAIRED_KEY) === "1";
}

export function markCompanionPairedWithAdmiral(): void {
  const storage = getOptionalScreenStorage();
  if (storage === null || storage.device.get(COMPANION_ADMIRAL_PAIRED_KEY) === "1") return;
  storage.device.set(COMPANION_ADMIRAL_PAIRED_KEY, "1");
  storage.flush();
}
