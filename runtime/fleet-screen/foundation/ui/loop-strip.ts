/**
 * 쉬지 않고 도는 작은 표시(글자 물결, 흐르는 선)를 한 바퀴만 미리 그려 두고 `transform`으로 넘긴다.
 *
 * `background-position`이나 `stroke-dashoffset`을 움직이면 화면을 매 프레임 다시 칠한다. 그러는 동안 Apple GPU 드라이버가
 * 수백 MB를 잡아 둔다. 그려 둔 칸을 넘기기만 하면 다시 칠하지 않으므로 같은 움직임에 그 몫이 없다.
 */

import { onHiddenRest } from "./hidden-rest.js";

const STRIP_MAX_BYTES = 32 * 1024 * 1024;
/** 초당 120장 화면에서 여러 사령관과 구성원이 함께 일해도 들어가는 크기. 넘으면 그 표시만 원래 움직임으로 둔다. */
const STRIPS_BUDGET_BYTES = 192 * 1024 * 1024;
const STRIP_MAX_SIDE = 8192;
/** 가벼운 모션은 다른 무한 모션처럼 100ms 칸으로 끊는다(state-motion.ts). */
const STEPPED_TICK_MS = 100;

let usedBytes = 0;

export interface LoopStripSpec {
  /** 자리가 잡힌(positioned) 요소. 칸은 그 왼쪽 위에서 `left`·`top`만큼 떨어져 선다. */
  readonly host: HTMLElement;
  readonly left: number;
  readonly top: number;
  /** 칸 하나의 크기와 배율. 크기는 기기 픽셀이다. */
  readonly width: number;
  readonly height: number;
  readonly dpr: number;
  readonly cells: number;
  readonly durationMs: number;
  /** `phase`(0 이상 1 미만)에 보일 칸. */
  readonly cellAt: (phase: number) => number;
  /** 부드러운 모션에서 한 바퀴에 넘기는 장수. */
  readonly frames: number;
  /** 원래 움직임이 시작한 시각. 바꿔 끼워도 자세가 이어진다. */
  readonly startTime: number;
  /** 칸 하나를 그린다. 원점은 칸의 왼쪽 위이고 단위는 기기 픽셀이다. 칸 밖은 잘린다. */
  readonly paint: (context: CanvasRenderingContext2D, cell: number) => void;
}

export interface LoopStrip {
  dispose(): void;
}

/** 화면 기준 CSS 픽셀 자리를 담는 가장 작은 칸(기기 픽셀). 배율이 정수면 칸을 CSS 픽셀에 맞춘다. 반 픽셀에 걸친 그림은 흐려진다. */
export function cellAround(left: number, top: number, right: number, bottom: number, dpr: number): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  const unit = Number.isInteger(dpr) ? dpr : 1;
  const down = (value: number): number => Math.floor((value * dpr) / unit) * unit;
  const up = (value: number): number => Math.ceil((value * dpr) / unit) * unit;
  return { x: down(left), y: down(top), width: up(right) - down(left), height: up(bottom) - down(top) };
}

/** 상한을 넘거나 그릴 수 없으면 null 이다. 부르는 쪽은 원래 움직임을 그대로 둔다. */
export function mountLoopStrip(spec: LoopStripSpec): LoopStrip | null {
  const { host, width, height, dpr, cells, durationMs } = spec;
  if (width < 1 || height < 1 || cells < 1) return null;
  const rows = Math.min(cells, Math.floor(STRIP_MAX_SIDE / height));
  if (rows < 1) return null;
  const columns = Math.ceil(cells / rows);
  const bytes = columns * width * rows * height * 4;
  if (columns * width > STRIP_MAX_SIDE || bytes > STRIP_MAX_BYTES || usedBytes + bytes > STRIPS_BUDGET_BYTES) return null;
  const canvas = document.createElement("canvas");
  if (typeof canvas.animate !== "function") return null;
  canvas.width = columns * width;
  canvas.height = rows * height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const at = (cell: number) => ({ x: Math.floor(cell / rows) * width, y: (cell % rows) * height });
  try {
    for (let cell = 0; cell < cells; cell += 1) {
      const { x, y } = at(cell);
      context.save();
      context.beginPath();
      context.rect(x, y, width, height);
      context.clip();
      context.translate(x, y);
      spec.paint(context, cell);
      context.restore();
    }
  } catch {
    // 이 브라우저가 읽지 못하는 색 표기 등. 원래 움직임을 그대로 둔다.
    canvas.width = 0;
    return null;
  }
  usedBytes += bytes;

  const clip = document.createElement("span");
  Object.assign(clip.style, {
    position: "absolute", overflow: "hidden", pointerEvents: "none",
    left: `${spec.left}px`, top: `${spec.top}px`, width: `${width / dpr}px`, height: `${height / dpr}px`,
  });
  Object.assign(canvas.style, {
    position: "absolute", left: "0", top: "0", maxWidth: "none",
    width: `${canvas.width / dpr}px`, height: `${canvas.height / dpr}px`, willChange: "transform",
  });
  clip.append(canvas);
  host.append(clip);

  const root = document.documentElement;
  let animation: Animation | null = null;
  const play = () => {
    const stepped = root.dataset.stateMotion === "stepped";
    const count = stepped ? Math.max(1, Math.round(durationMs / STEPPED_TICK_MS)) : spec.frames;
    const keyframes: Keyframe[] = [];
    let last = -1;
    for (let index = 0; index < count; index += 1) {
      const cell = spec.cellAt(index / count);
      if (cell === last) continue;
      last = cell;
      const { x, y } = at(cell);
      keyframes.push({ offset: index / count, transform: `translate(${-x / dpr}px, ${-y / dpr}px)`, easing: "step-end" });
    }
    keyframes.push({ ...keyframes[0], offset: 1 });
    animation?.cancel();
    animation = canvas.animate(keyframes, { duration: durationMs, iterations: Number.POSITIVE_INFINITY });
    animation.startTime = stepped ? Math.round(spec.startTime / STEPPED_TICK_MS) * STEPPED_TICK_MS : spec.startTime;
  };
  play();
  let motion = root.dataset.stateMotion;
  const observer = new MutationObserver(() => {
    if (root.dataset.stateMotion === motion) return;
    motion = root.dataset.stateMotion;
    // 창이 숨으면 CSS 무한 모션처럼 멈춘다. 다시 보이면 제 시각에 맞춰 잇는다.
    if (motion === "inactive") animation?.pause();
    else play();
  });
  observer.observe(root, { attributes: true, attributeFilter: ["data-state-motion"] });
  return {
    dispose() {
      observer.disconnect();
      animation?.cancel();
      clip.remove();
      canvas.width = 0;
      canvas.height = 0;
      usedBytes -= bytes;
    },
  };
}

const REFRESH_SAMPLES = 8;

/** 이 화면이 지금 초당 넘기는 장수. 숨은 문서에서는 다시 보일 때까지 기다린다. */
function measureRefresh(done: (fps: number) => void): () => void {
  const gaps: number[] = [];
  let previous = 0;
  let handle = requestAnimationFrame(function tick(now) {
    if (previous > 0) gaps.push(now - previous);
    previous = now;
    if (gaps.length < REFRESH_SAMPLES) {
      handle = requestAnimationFrame(tick);
      return;
    }
    // 가끔 밀린 프레임은 버리고 가장 흔한 간격을 쓴다.
    gaps.sort((a, b) => a - b);
    done(Math.min(240, Math.max(30, 1000 / gaps[Math.floor(gaps.length / 4)]!)));
  });
  return () => cancelAnimationFrame(handle);
}

/** 모습이 이만큼 그대로면 띠를 만든다. 글자가 잇따라 바뀌는 동안 헛되이 만들지 않게 한다. */
const SETTLE_MS = 500;

export interface LoopStripSource {
  /** 원래 CSS 움직임이 걸린 요소. */
  readonly target: HTMLElement | SVGElement;
  /** 바뀌면 다시 만들어야 하는 크기를 가진 요소. */
  readonly sized: Element;
  /** `fps`에 맞춘 띠의 모양. 지금 만들 수 없으면 null 이다. */
  readonly describe: (fps: number, startTime: number) => LoopStripSpec | null;
  /** 띠가 서거나 걷힌다. 원래 움직임은 `true`인 동안 꺼 둔다. */
  readonly replaced: (active: boolean) => void;
}

/**
 * 원래 CSS 움직임을 띠로 바꿔 끼우고 지킨다. 크기·글자·테마·배율이 바뀌면 곧바로 원래 움직임으로 돌아갔다가 다시 만든다.
 * 화면 밖에 있거나, 움직임을 줄였거나, 늘 새로 그리는 더 월드 안이면 바꾸지 않는다.
 */
export function followLoopStrip(source: LoopStripSource): () => void {
  const { target, sized } = source;
  if (typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined" || typeof target.getAnimations !== "function") return () => {};
  if (target.closest('[data-motion-scope="independent"]')) return () => {};
  let strip: LoopStrip | null = null;
  let origin: number | null = null;
  let visible = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopMeasuring: (() => void) | null = null;

  const original = () => target.getAnimations().find((animation) => animation instanceof CSSAnimation && animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY);
  const drop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    stopMeasuring?.();
    stopMeasuring = null;
    if (!strip) return;
    strip.dispose();
    strip = null;
    source.replaced(false);
    // 다시 켜진 CSS 움직임은 처음부터 시작한다. 하던 자리에서 잇는다.
    const animation = original();
    if (animation && origin !== null) animation.startTime = origin;
  };
  const build = (fps: number) => {
    stopMeasuring = null;
    const start = original()?.startTime;
    if (typeof start !== "number") return;
    const spec = source.describe(fps, start);
    strip = spec && mountLoopStrip(spec);
    if (!strip) return;
    origin = start;
    source.replaced(true);
  };
  const refresh = () => {
    drop();
    if (!visible) return;
    timer = setTimeout(() => {
      timer = null;
      stopMeasuring = measureRefresh(build);
    }, SETTLE_MS);
  };

  const seen = new IntersectionObserver((entries) => {
    const next = entries[entries.length - 1]?.isIntersecting === true;
    if (next === visible) return;
    visible = next;
    refresh();
  });
  seen.observe(sized);
  let size = "";
  const resized = new ResizeObserver(() => {
    const rect = sized.getBoundingClientRect();
    const next = `${rect.width}x${rect.height}`;
    if (next === size) return;
    size = next;
    refresh();
  });
  resized.observe(sized);
  const edited = new MutationObserver((records) => {
    // 띠를 얹고 걷는 것은 글자가 바뀐 것이 아니다.
    if (records.some((record) => !(record.target instanceof Element && record.target.closest("[data-loop-strip]")))) refresh();
  });
  edited.observe(sized, { characterData: true, childList: true, subtree: true });
  const themed = new MutationObserver((records) => {
    // 창이 숨은 동안에는 원래 움직임이 꺼져 있어 만들지 못했을 수 있다. 다시 보이면 만든다.
    if (!strip || records.some((record) => record.attributeName === "data-theme")) refresh();
  });
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-state-motion"] });
  // 다시 보이면 `data-state-motion`이 바뀌어 위에서 새로 만든다.
  const stopResting = onHiddenRest(drop);
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  calm.addEventListener("change", refresh);
  // 글꼴이 늦게 오면 글자만 바뀌고 상자 크기는 그대로일 수 있다.
  document.fonts?.addEventListener("loadingdone", refresh);
  let scale: MediaQueryList | null = null;
  const watchScale = () => {
    scale = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    scale.addEventListener("change", rescaled, { once: true });
  };
  const rescaled = () => {
    refresh();
    watchScale();
  };
  watchScale();
  return () => {
    seen.disconnect();
    resized.disconnect();
    edited.disconnect();
    themed.disconnect();
    stopResting();
    calm.removeEventListener("change", refresh);
    document.fonts?.removeEventListener("loadingdone", refresh);
    scale?.removeEventListener("change", rescaled);
    drop();
  };
}
