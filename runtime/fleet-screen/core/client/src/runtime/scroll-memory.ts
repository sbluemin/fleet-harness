import type { ServerStore } from "./server-store.js";

/**
 * 서버별 스크롤 위치 기억(`core:scroll-memory`, 메모리 전용).
 *
 * 채팅 로그·사령관 대화가 다른 대화나 함대에 다녀오며 내려가더라도 `ServerStore.retain` 안에
 * 마지막 스크롤 좌표를 남겨 두고, 복귀 뒤 본문이 준비(`ready === true`)된 첫 페인트 전에 1프레임 안에 복원한다.
 * 저장소(localStorage/sessionStorage)에는 쓰지 않는다.
 */

export const SCROLL_MEMORY_RETAIN_KEY = "core:scroll-memory";
const DEFAULT_FOLLOW_THRESHOLD_PX = 32;
const MAX_SCROLL_KEYS_PER_SERVER = 128;

export interface ScrollSnapshot {
  readonly scrollTop: number;
  readonly following: boolean;
  readonly bottomDistance: number;
  /** 가상화 목록 재진입 시 읽던 행을 정확히 되찾기 위한 선택 앵커 좌표. */
  readonly anchorKey?: string | null;
  readonly anchorOffset?: number;
}

/**
 * 바탕화면의 가운데 칸은 작은 점에서 커지며 나온다. 그동안 화면 좌표는 줄어 있고 스크롤과 여백은 그대로라, 둘을 함께 쓰려면 이 값으로 나눈다.
 * 다 나온 뒤에는 크기가 바뀌지 않아 다시 재라는 알림도 오지 않는다.
 */
export function drawnScale(element: HTMLElement, drawnHeight: number): number {
  const scale = element.offsetHeight > 0 ? drawnHeight / element.offsetHeight : 1;
  // 소수로 떨어진 높이는 줄어든 것이 아니다.
  return scale > 0 && Math.abs(scale - 1) > 0.01 ? scale : 1;
}

export interface ServerScrollMemory {
  save(scrollKey: string, snapshot: ScrollSnapshot): void;
  read(scrollKey: string): ScrollSnapshot | null;
  delete(scrollKey: string): void;
  clear(): void;
  size(): number;
}

function createServerScrollMemory(): ServerScrollMemory {
  const entries = new Map<string, ScrollSnapshot>();
  return {
    save(scrollKey: string, snapshot: ScrollSnapshot): void {
      if (!scrollKey) return;
      // 최근 사용 순서를 유지하고 상한을 넘으면 가장 오래된 키를 걷어 메모리 누수를 막는다.
      if (entries.has(scrollKey)) {
        entries.delete(scrollKey);
      } else if (entries.size >= MAX_SCROLL_KEYS_PER_SERVER) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(scrollKey, {
        scrollTop: Math.max(0, Number.isFinite(snapshot.scrollTop) ? snapshot.scrollTop : 0),
        following: snapshot.following,
        bottomDistance: Math.max(0, Number.isFinite(snapshot.bottomDistance) ? snapshot.bottomDistance : 0),
        ...(snapshot.anchorKey !== undefined ? { anchorKey: snapshot.anchorKey } : {}),
        ...(snapshot.anchorOffset !== undefined && Number.isFinite(snapshot.anchorOffset) ? { anchorOffset: snapshot.anchorOffset } : {}),
      });
    },
    read(scrollKey: string): ScrollSnapshot | null {
      return entries.get(scrollKey) ?? null;
    },
    delete(scrollKey: string): void {
      entries.delete(scrollKey);
    },
    clear(): void {
      entries.clear();
    },
    size(): number {
      return entries.size;
    },
  };
}

export function getServerScrollMemory(store: ServerStore): ServerScrollMemory {
  return store.retain(
    SCROLL_MEMORY_RETAIN_KEY,
    () => createServerScrollMemory(),
    (memory) => memory.clear(),
  );
}

export function captureElementScrollSnapshot(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  followThresholdPx: number = DEFAULT_FOLLOW_THRESHOLD_PX,
): ScrollSnapshot {
  const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
  const scrollTop = Math.max(0, element.scrollTop);
  const bottomDistance = Math.max(0, maxScroll - scrollTop);
  return {
    scrollTop,
    following: bottomDistance <= followThresholdPx,
    bottomDistance,
  };
}

export function restoreElementScrollSnapshot(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
  snapshot: ScrollSnapshot,
): void {
  if (snapshot.following) {
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    return;
  }
  const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
  element.scrollTop = Math.min(maxScroll, Math.max(0, snapshot.scrollTop));
}
