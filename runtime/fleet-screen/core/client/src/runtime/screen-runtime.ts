import type { ScreenSlots } from "../../../../slots/index.js";
import { createListenerSet } from "../integration/listener-set.js";
import type { ScreenStorage } from "./screen-storage.js";

/**
 * `mountScreen`이 소유하는 호스트 자리(`ScreenSlots`)·저장소(`ScreenStorage`) 정식 접근자
 * (`core/client/src/runtime/screen-runtime.ts`).
 *
 * `server-bucket.ts`의 `bindActiveServerController`와 대칭되는 마운트 소유 호스트 포트다.
 * 단순한 "과도기 이름만 바꾼 전역"이 아니라 아래 수명·소유 규칙을 강제한다:
 *
 * 1. **단일 소유자**: 제품 경로에서는 오직 `mountScreen`만이 `bindScreenRuntimeHost({ slots, storage })`로
 *    호스트 포트를 묶고, `unmount()` 시 반환된 해제 함수로 직전 마운트 상태를 복원한다.
 * 2. **다중·중첩 마운트 안전성**: `bindScreenRuntimeHost`는 이전 `boundHost`를 포착해 언마운트 시
 *    복원하며, 바깥 마운트가 먼저 내려가더라도 살아 있는 안쪽 마운트의 포트를 덮어쓰지 않는다.
 *    React 트리 내부에서는 `useScreenSlots()`·`useScreenStorage()`·`useOptionalScreenSlots()`·
 *    `useOptionalScreenStorage()`가 `ScreenRuntimeContext`를 우선 읽어 마운트 간 완전 격리된다.
 * 3. **단독 단위 시험 폴백**: `mountScreen` / `ScreenRuntimeProvider` 밖 단위 시험은
 *    `bindScreenSlotsForTest`·`bindScreenStorageForTest`(또는 `@fleet-console/screen/testing`의
 *    `bindTestStorage`)로 명시적 폴백을 묶고 해제 시 이전 값으로 되돌린다.
 *    마운트된 `boundHost`가 살아 있는 동안에는 시험 폴백보다 항상 `boundHost`가 우선한다.
 * 4. **무음 폴백 금지**: 마운트 호스트와 시험 저장소가 모두 없으면 `getScreenStorage()`는
 *    `localStorage`로 조용히 떨어지지 않고 `ScreenStorageNotBoundError`를 던진다.
 */

export class ScreenStorageNotBoundError extends Error {
  constructor() {
    super("ScreenStorage accessed before mountScreen bound shell.storage");
    this.name = "ScreenStorageNotBoundError";
  }
}

export function isScreenStorageNotBoundError(error: unknown): error is ScreenStorageNotBoundError {
  return error instanceof ScreenStorageNotBoundError;
}

export interface ScreenRuntimeHost {
  readonly slots: ScreenSlots;
  readonly storage: ScreenStorage;
}

let boundHost: ScreenRuntimeHost | null = null;
let testFallbackSlots: ScreenSlots | null = null;
let testFallbackStorage: ScreenStorage | null = null;
let transitionalFallbackSlots: ScreenSlots | null = null;
let transitionalFallbackStorage: ScreenStorage | null = null;
const hostListeners = createListenerSet();

/**
 * `mountScreen`이 현재 마운트의 `ScreenSlots`·`ScreenStorage` 호스트 포트를 연결한다.
 * 반환된 해제 함수는 이 마운트가 현재 바인딩일 때만 이전 호스트로 복원한다(다중·중첩 마운트 안전).
 */
export function bindScreenRuntimeHost(host: ScreenRuntimeHost | null): () => void {
  const previous = boundHost;
  boundHost = host;
  hostListeners.emit();
  return () => {
    if (boundHost !== host) return;
    boundHost = previous;
    hostListeners.emit();
  };
}

/** 현재 마운트(또는 단독 시험 폴백)의 `ScreenSlots`를 읽는다. 바인딩 전이면 `null`. */
export function getScreenSlots(): ScreenSlots | null {
  if (boundHost !== null) return boundHost.slots;
  return testFallbackSlots ?? transitionalFallbackSlots;
}

/** 현재 마운트(또는 단독 시험 폴백)의 `ScreenStorage`를 읽는다. 없으면 `null`. */
export function getOptionalScreenStorage(): ScreenStorage | null {
  if (boundHost !== null) return boundHost.storage;
  return testFallbackStorage ?? transitionalFallbackStorage;
}

/** `ScreenStorage`가 현재 바인딩돼 있는지 돌려준다. */
export function hasScreenStorage(): boolean {
  return getOptionalScreenStorage() !== null;
}

/**
 * 현재 마운트(또는 단독 시험 폴백)의 `ScreenStorage`를 읽는다.
 * 바인딩 전에 호출되면 조용히 `localStorage`로 떨어지지 않고 `ScreenStorageNotBoundError`를 던진다.
 */
export function getScreenStorage(): ScreenStorage {
  const storage = getOptionalScreenStorage();
  if (storage === null) throw new ScreenStorageNotBoundError();
  return storage;
}

/**
 * 마운트 호스트 또는 단독 시험 폴백 바인딩 변화를 구독한다.
 * (`ScreenRuntimeProvider` 밖 단독 컴포넌트 시험에서 React 훅이 반응하도록 쓰는 내부 구독 창구다.)
 */
export function subscribeScreenRuntimeHost(listener: () => void): () => void {
  return hostListeners.subscribe(listener);
}

/**
 * `mountScreen` / `ScreenRuntimeProvider` 밖 단독 단위 시험에서 `ScreenSlots`를 묶는 정식 도우미.
 * 반환된 해제 함수는 이전 시험 폴백으로 복원한다.
 */
export function bindScreenSlotsForTest(slots: ScreenSlots | null): () => void {
  const previous = testFallbackSlots;
  testFallbackSlots = slots;
  if (boundHost === null) hostListeners.emit();
  return () => {
    if (testFallbackSlots !== slots) return;
    testFallbackSlots = previous;
    if (boundHost === null) hostListeners.emit();
  };
}

/**
 * `mountScreen` / `ScreenRuntimeProvider` 밖 단독 단위 시험에서 `ScreenStorage`를 묶는 정식 도우미.
 * 반환된 해제 함수는 이전 시험 폴백으로 복원한다.
 */
export function bindScreenStorageForTest(storage: ScreenStorage | null): () => void {
  const previous = testFallbackStorage;
  testFallbackStorage = storage;
  if (boundHost === null) hostListeners.emit();
  return () => {
    if (testFallbackStorage !== storage) return;
    testFallbackStorage = previous;
    if (boundHost === null) hostListeners.emit();
  };
}

/**
 * M4 과도기 호환 전용: 미이관 시험이 `bindTransitionalSlots()`만 부를 때도 `getScreenSlots()`와
 * `useOptionalScreenSlots()`가 같은 테스트 슬롯을 보도록 동기화한다.
 * (`screen-runtime.ts`는 `runtime/transitional/`을 임포트하지 않는다.)
 */
export function syncTransitionalTestFallbackSlots(slots: ScreenSlots | null): void {
  transitionalFallbackSlots = slots;
  if (boundHost === null && testFallbackSlots === null) hostListeners.emit();
}

/**
 * M4 과도기 호환 전용: 미이관 시험이 `bindTransitionalStorage()`만 부를 때도 `getScreenStorage()`와
 * `useOptionalScreenStorage()`가 같은 테스트 저장소를 보도록 동기화한다.
 */
export function syncTransitionalTestFallbackStorage(storage: ScreenStorage | null): void {
  transitionalFallbackStorage = storage;
  if (boundHost === null && testFallbackStorage === null) hostListeners.emit();
}
