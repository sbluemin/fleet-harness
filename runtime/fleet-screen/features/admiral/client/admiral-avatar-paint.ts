/**
 * 공용 `<AdmiralAvatar>` 첫 프레임 도장 감지·합성 대기 유틸리티.
 *
 * 컴패니언 채팅 전환(`CompanionChatHop`)과 플로우 전환이 같은 기준으로 첫 그리기를 확인해 빈 프레임·이중 제독을 막는다.
 */
import type { CompanionPlacementAnchor } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";
import type { AvatarHopSpot } from "@fleet-console/ui/avatar-hop";


/**
 * 떠 있던 제독의 선 자세와 겹쳐 설 발 중앙 좌표와 캔버스 크기.
 * 두 그림은 여백과 원근이 다르다. 배율과 높이는 두 그림을 겹쳐 가장 잘 맞는 값을 잰 것이다.
 */
export function floatingAdmiralHopSpot(anchor: CompanionPlacementAnchor): AvatarHopSpot {
  const actorSize = anchor.actorSize ?? 45;
  return { x: anchor.x, y: anchor.y + actorSize * 0.8, size: Math.round(actorSize * 1.707) };
}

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

const PRESENTED_LIMIT_MS = 150;

/**
 * `host`의 지금 모습이 실제로 화면에 오른 뒤 `onDone`을 부른다. 반환 함수로 취소한다.
 *
 * 애니메이션 프레임을 세는 것으로는 알 수 없다. 큰 투명 창이 넓어질 때처럼 그릴 것이 밀리면 화면은 몇 장 뒤따라온다.
 * 같은 장에 보이지 않는 글자 하나를 함께 그리고, 그 장이 나갔다는 Element Timing 알림을 기다린다.
 * 알림이 없거나 늦어도 `DRAWN_DELAY_FRAMES`와 한도가 지나면 잇는다.
 */
export function waitPresentedThen(host: Element, onDone: () => void, limitMs = PRESENTED_LIMIT_MS): () => void {
  const Observer = typeof PerformanceObserver === "undefined" ? null : PerformanceObserver;
  if (document.hidden || !Observer?.supportedEntryTypes?.includes("element")) return waitAnimationFrames(DRAWN_DELAY_FRAMES, onDone);
  const mark = document.createElement("span");
  mark.setAttribute("elementtiming", "admiral-presented");
  // 완전히 투명한 글자는 그린 것으로 치지 않아 알림이 오지 않는다.
  mark.style.cssText = "position: absolute; left: 50%; top: 50%; font-size: 4px; line-height: 1; color: rgb(0 0 0 / 0.4%);";
  mark.textContent = ".";
  let left = 2;
  const step = (): void => {
    left -= 1;
    if (left > 0) return;
    stop();
    onDone();
  };
  let presented = false;
  const present = (): void => {
    if (presented) return;
    presented = true;
    step();
  };
  const observer = new Observer((list) => {
    if (list.getEntries().some((entry) => (entry as PerformanceEntry & { readonly element?: Element | null }).element === mark)) present();
  });
  observer.observe({ type: "element" });
  host.append(mark);
  const timer = window.setTimeout(present, limitMs);
  const cancelFrames = waitAnimationFrames(DRAWN_DELAY_FRAMES, step);
  function stop(): void {
    observer.disconnect();
    window.clearTimeout(timer);
    cancelFrames();
    mark.remove();
  }
  return stop;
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
