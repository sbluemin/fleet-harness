/**
 * 공용 `<AdmiralAvatar>` 첫 프레임 도장 감지·합성 대기 유틸리티.
 *
 * 콘솔 제독 ↔ 채팅(`CompanionChatHop`), 콘솔 제독 ↔ 더 월드(`ConsoleAdmiralLayer`),
 * 컴패니언 Flow 전환이 모두 같은 기준으로 첫 그리기를 확인해 빈 프레임·이중 제독을 막는다.
 */

/** 비행 아바타를 보이게 한 뒤 원래 아바타를 숨기기까지 기다리는 합성 여유 프레임 수. */
export const DRAWN_DELAY_FRAMES = 2;

export interface WaitPaintedOptions {
  /**
   * 최대 대기 시간(ms).
   * - 양수: 시간이 다 되면 `{ painted: false }`로 마친다.
   * - `null` · `undefined` · `Infinity`: 취소 전까지 그려질 때까지 기다린다.
   */
  readonly timeoutMs?: number | null | undefined;
  /** 첫 그리기가 감지된 뒤 화면 합성을 기다릴 추가 애니메이션 프레임 수(기본 1). */
  readonly settleFrames?: number | undefined;
}

export interface WaitPaintedResult {
  readonly painted: boolean;
}

const PAINTED = '[data-star-frames], [data-star-renderer="fallback"]';

/** 3D 캔버스 또는 폴백 2D 캔버스가 최소 한 장 그려졌는지 확인한다. `container`가 아바타 자신이어도 된다. */
export function isAvatarPainted(container: Element | null): boolean {
  if (!container) return false;
  const canvas = container.querySelector<HTMLCanvasElement>("canvas");
  if (canvas && (canvas.width <= 0 || canvas.height <= 0)) return false;
  return container.matches(PAINTED) || container.querySelector(PAINTED) !== null;
}

/** 지정한 수의 애니메이션 프레임이 지난 뒤 `onDone`을 부른다. 반환 함수로 취소한다. */
export function waitAnimationFrames(frames: number, onDone: () => void): () => void {
  if (frames <= 0 || typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    onDone();
    return () => undefined;
  }
  let cancelled = false;
  let frameId = 0;
  let left = frames;
  const step = (): void => {
    frameId = 0;
    if (cancelled) return;
    left -= 1;
    if (left <= 0) {
      onDone();
      return;
    }
    frameId = window.requestAnimationFrame(step);
  };
  frameId = window.requestAnimationFrame(step);
  return () => {
    cancelled = true;
    if (frameId !== 0) {
      window.cancelAnimationFrame(frameId);
      frameId = 0;
    }
  };
}

/**
 * 아바타 캔버스가 최소 한 장 그려진 뒤 `settleFrames`만큼 더 지나면 `onDone`을 부른다.
 * 반환 함수로 언제든 취소할 수 있으며, 취소 후에는 `onDone`이 호출되지 않는다.
 */
export function waitPaintedThen(
  container: () => Element | null,
  onDone: (result: WaitPaintedResult) => void,
  options?: WaitPaintedOptions,
): () => void {
  const settleFrames = Math.max(0, options?.settleFrames ?? 1);
  const timeoutMs = options?.timeoutMs;
  const hasDeadline = typeof timeoutMs === "number" && Number.isFinite(timeoutMs);

  if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
    onDone({ painted: isAvatarPainted(container()) });
    return () => undefined;
  }

  let cancelled = false;
  let frameId = 0;
  let timerId = 0;
  let cancelSettle: (() => void) | null = null;
  const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());
  const deadline = hasDeadline ? now() + Math.max(0, timeoutMs) : Number.POSITIVE_INFINITY;

  const finish = (painted: boolean): void => {
    if (cancelled) return;
    cancelSettle = waitAnimationFrames(settleFrames, () => {
      cancelSettle = null;
      if (!cancelled) onDone({ painted });
    });
  };

  const poll = (): void => {
    frameId = 0;
    if (cancelled) return;
    if (isAvatarPainted(container())) {
      finish(true);
      return;
    }
    if (hasDeadline && now() >= deadline) {
      finish(false);
      return;
    }
    timerId = window.setTimeout(() => {
      timerId = 0;
      if (cancelled) return;
      frameId = window.requestAnimationFrame(poll);
    }, 16);
  };

  frameId = window.requestAnimationFrame(poll);

  return () => {
    cancelled = true;
    if (timerId !== 0) {
      window.clearTimeout(timerId);
      timerId = 0;
    }
    if (frameId !== 0) {
      window.cancelAnimationFrame(frameId);
      frameId = 0;
    }
    cancelSettle?.();
    cancelSettle = null;
  };
}
