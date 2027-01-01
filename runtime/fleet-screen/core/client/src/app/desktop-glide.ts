import { evaluateCriticallyDampedSpring } from "../../../../features/commodore/client/commodore-objective-panel-spring.js";
import { readReducedMotion } from "./companion-chat-seat.js";

const STEP_MS = 1000 / 60;
/** 스프링이 멈추지 않는 값을 받아도 끝나는 때. */
const LONGEST_MS = 1_200;

export interface GlidePart {
  readonly element: () => HTMLElement | null;
  /** 진행률(0..1)에서의 모습. 합성기가 옮길 수 있는 `transform`과 `opacity`만 쓴다. */
  readonly at: (value: number) => { readonly transform?: string; readonly opacity?: number };
}

export interface Glide {
  /** 지금 자리와 속도에서 `target`까지 간다. */
  to(target: number): void;
  /**
   * 떠나기 전에 도착할 모습으로 거의 비치지 않게 그려 둔다. 숨어 있던 넓은 면은 보이는 순간 처음 칠해지므로,
   * 그대로 떠나면 첫 장이 늦어 끊겨 보인다. 이 그림이 화면에 오른 뒤에 `to`를 부른다.
   */
  prime(target: number): void;
  /** 움직이지 않고 그 자리에 놓는다. */
  place(value: number): void;
  /** 폭처럼 `at`이 읽는 값이 바뀌었다. 멈춰 있으면 다시 그리고, 움직이는 중이면 지금 자리에서 잇는다. */
  refresh(): void;
  value(): number;
  target(): number;
  moving(): boolean;
  dispose(): void;
}

/**
 * 바탕화면의 칸과 팝업이 함께 쓰는 움직임. 임계 감쇠 스프링을 미리 풀어 합성기에 맡긴다.
 * 처음 열 때는 안쪽의 내용이 같은 때에 그려지고 자료가 이어서 온다. 매 장 스크립트로 옮기면 그동안 멈추고,
 * 밀린 시간을 줄여 세면 느려진다. 도중에 다시 부르면 그 순간의 자리와 속도를 이어받는다.
 */
export function createGlide(parts: readonly GlidePart[], { omega = 20, surface, onSettled }: {
  readonly omega?: number;
  /** 보이고 숨기는 면. 다 물러나면 숨긴다. */
  readonly surface: () => HTMLElement | null;
  readonly onSettled: () => void;
}): Glide {
  let from = 0;
  let speed = 0;
  let target = 0;
  let running: Animation[] = [];

  const read = (): { readonly value: number; readonly velocity: number } => {
    if (running.length === 0) return { value: target, velocity: 0 };
    const at = running[0]!.currentTime;
    return evaluateCriticallyDampedSpring(from, speed, target, typeof at === "number" ? at / 1000 : 0, omega);
  };
  const paint = (value: number): void => {
    for (const part of parts) {
      const element = part.element();
      if (!element) continue;
      const { transform, opacity } = part.at(value);
      if (transform !== undefined) element.style.transform = transform;
      if (opacity !== undefined) element.style.opacity = String(opacity);
    }
  };
  const stop = (): void => {
    const before = running;
    running = [];
    for (const animation of before) animation.cancel();
  };
  const show = (visible: boolean): void => {
    const element = surface();
    if (element) element.style.visibility = visible ? "visible" : "hidden";
  };
  const settle = (): void => {
    paint(target);
    show(target > 0);
    stop();
    onSettled();
  };
  /** 이 자리와 속도에서 `target`으로 떠난다. */
  const leave = (now: { readonly value: number; readonly velocity: number }): void => {
    from = now.value;
    speed = now.velocity;
    const samples = [from];
    for (let time = STEP_MS; time < LONGEST_MS; time += STEP_MS) {
      const next = evaluateCriticallyDampedSpring(from, speed, target, time / 1000, omega);
      samples.push(next.value);
      if (next.settled) break;
    }
    const drawn = parts.flatMap(({ element: find, at }) => {
      const element = find();
      return element && typeof element.animate === "function" ? [{ element, at }] : [];
    });
    if (drawn.length < parts.length || samples.length < 2 || document.hidden || readReducedMotion(undefined)) {
      settle();
      return;
    }
    show(true);
    const next = drawn.map(({ element, at }) => element.animate(samples.map((value) => ({ ...at(value) })), {
      duration: (samples.length - 1) * STEP_MS, easing: "linear", fill: "both",
    }));
    // 새 움직임이 덮은 뒤에 앞의 것을 거둔다. 한 장이라도 멈춘 자리가 비치지 않는다.
    stop();
    running = next;
    void Promise.allSettled(next.map(({ finished }) => finished)).then(() => { if (running === next) settle(); });
  };
  return {
    to(value) {
      if (value === target) return;
      const now = read();
      target = value;
      leave(now);
    },
    prime(value) {
      if (running.length > 0) return;
      paint(value);
      show(true);
      for (const part of parts) {
        const element = part.element();
        if (element) element.style.opacity = "0.004";
      }
    },
    place(value) {
      stop();
      target = value;
      paint(value);
      show(value > 0);
    },
    refresh() {
      if (running.length > 0) leave(read());
      // 그려 두고 기다리는 중이면 떠날 때 새 값을 읽는다.
      else if (target > 0) paint(target);
    },
    value: () => read().value,
    target: () => target,
    moving: () => running.length > 0,
    dispose: stop,
  };
}
