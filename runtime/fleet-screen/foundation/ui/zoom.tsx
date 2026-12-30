import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * 오버레이의 이미지·동영상 확대·축소. 모든 오버레이가 이 조작 하나를 쓴다.
 *
 * `stage` 는 손짓을 받는 고정된 칸이고 `plane` 은 그 안에서 커지고 움직이는 층이다. 배율 1 은 화면 맞춤이다.
 * 위치는 매 프레임 `plane` 의 transform 에만 쓰고, React 에는 목표 배율만 알린다.
 */

interface View { readonly scale: number; readonly x: number; readonly y: number }
interface Point { readonly x: number; readonly y: number }
interface ZoomState { readonly zoomed: boolean; readonly percent: number; readonly atMax: boolean }

const FIT: View = { scale: 1, x: 0, y: 0 };
const REST: ZoomState = { zoomed: false, percent: 100, atMax: false };
/** 목표를 따라가는 빠르기. 이 시간마다 남은 거리의 63%를 간다. */
const FOLLOW_MS = 75;
const BUTTON_STEP = 1.5;
const KEY_PAN = 90;
const DOUBLE_TAP_MS = 320;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
/** 한계를 넘은 만큼은 조금만 따라간다. 놓으면 제자리로 돌아온다. */
const resist = (value: number, limit: number) => Math.abs(value) <= limit ? value : Math.sign(value) * (limit + (Math.abs(value) - limit) * 0.3);

const reducedMotion = () => document.documentElement.dataset.reduceMotion === "on"
  || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

class ZoomController {
  private view = FIT;
  private goal = FIT;
  private frame = 0;
  private last = 0;
  private readonly pointers = new Map<number, Point>();
  private gesture: { readonly view: View; readonly at: Point; readonly distance: number } | null = null;
  private dragged = false;
  private touchedAt = -Infinity;
  private tap: { readonly at: number; readonly point: Point } | null = null;
  private readonly resize: ResizeObserver | null;
  private readonly restore: () => void;

  constructor(private readonly stage: HTMLElement, private readonly plane: HTMLElement, private readonly notify: (state: ZoomState) => void) {
    const { touchAction, userSelect } = stage.style;
    const { cursor } = plane.style;
    stage.style.touchAction = "none";
    stage.style.userSelect = "none";
    this.restore = () => { Object.assign(stage.style, { touchAction, userSelect }); Object.assign(plane.style, { cursor, transform: "", willChange: "" }); };
    stage.addEventListener("wheel", this.onWheel, { passive: false });
    stage.addEventListener("pointerdown", this.onPointerDown);
    stage.addEventListener("pointermove", this.onPointerMove);
    stage.addEventListener("pointerup", this.onPointerEnd);
    stage.addEventListener("pointercancel", this.onPointerEnd);
    stage.addEventListener("dblclick", this.onDoubleClick);
    stage.addEventListener("click", this.onClick, true);
    plane.addEventListener("load", this.emit, true);
    plane.addEventListener("loadedmetadata", this.emit, true);
    this.resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => this.jump(this.bound(this.goal)));
    this.resize?.observe(stage);
    this.emit();
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    const { stage, plane } = this;
    stage.removeEventListener("wheel", this.onWheel);
    stage.removeEventListener("pointerdown", this.onPointerDown);
    stage.removeEventListener("pointermove", this.onPointerMove);
    stage.removeEventListener("pointerup", this.onPointerEnd);
    stage.removeEventListener("pointercancel", this.onPointerEnd);
    stage.removeEventListener("dblclick", this.onDoubleClick);
    stage.removeEventListener("click", this.onClick, true);
    plane.removeEventListener("load", this.emit, true);
    plane.removeEventListener("loadedmetadata", this.emit, true);
    this.resize?.disconnect();
    this.restore();
  }

  step(direction: 1 | -1): void {
    this.zoomTo(this.goal.scale * (direction > 0 ? BUTTON_STEP : 1 / BUTTON_STEP), { x: 0, y: 0 });
  }

  reset(): void { this.moveTo(FIT); }

  /** 맞춤이면 실제 크기로, 확대 중이면 맞춤으로. 실제 크기가 너무 가깝거나 멀면 두 배에서 세 배 사이로 멈춘다. */
  toggle(at: Point = { x: 0, y: 0 }): void {
    if (this.goal.scale > 1) this.reset();
    else this.zoomTo(clamp(1 / this.content().ratio, 2, 3), at);
  }

  key(key: string): boolean {
    if (key === "+" || key === "=") this.step(1);
    else if (key === "-" || key === "_") this.step(-1);
    else if (key === "0") this.reset();
    else if (this.goal.scale > 1 && key.startsWith("Arrow")) {
      const { x, y } = this.goal;
      this.moveTo({
        ...this.goal,
        x: x + (key === "ArrowLeft" ? KEY_PAN : key === "ArrowRight" ? -KEY_PAN : 0),
        y: y + (key === "ArrowUp" ? KEY_PAN : key === "ArrowDown" ? -KEY_PAN : 0),
      });
    } else return false;
    return true;
  }

  /** 맞춤일 때 그림이 실제로 차지하는 크기와, 원본 대비 배율. 여백을 둔 `object-fit: contain` 은 여백을 뺀다. */
  private content() {
    const media = this.plane.querySelector<HTMLElement>("img, video, canvas") ?? this.plane;
    const { offsetWidth: width, offsetHeight: height } = media;
    const natural = media instanceof HTMLImageElement ? [media.naturalWidth, media.naturalHeight]
      : media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight]
      : media instanceof HTMLCanvasElement ? [media.width, media.height] : [width, height];
    const [w, h] = natural as [number, number];
    if (!w || !h || !width || !height) return { width, height, ratio: 1 };
    const ratio = Math.min(width / w, height / h);
    return { width: w * ratio, height: h * ratio, ratio };
  }

  private get max(): number { return clamp(2 / this.content().ratio, 8, 40); }

  private limits(scale: number): Point {
    const { width, height } = this.content();
    return { x: Math.max(0, (width * scale - this.stage.clientWidth) / 2), y: Math.max(0, (height * scale - this.stage.clientHeight) / 2) };
  }

  private bound(view: View): View {
    const scale = clamp(view.scale, 1, this.max);
    if (scale < 1.02) return FIT;
    const limit = this.limits(scale);
    return { scale, x: clamp(view.x, -limit.x, limit.x), y: clamp(view.y, -limit.y, limit.y) };
  }

  /** 화면 좌표를 칸 가운데 기준으로. */
  private local(point: Point): Point {
    const box = this.stage.getBoundingClientRect();
    return { x: point.x - box.left - box.width / 2, y: point.y - box.top - box.height / 2 };
  }

  private zoomTo(scale: number, at: Point): void {
    const next = clamp(scale, 1, this.max);
    const ratio = next / this.goal.scale;
    this.moveTo({ scale: next, x: at.x - (at.x - this.goal.x) * ratio, y: at.y - (at.y - this.goal.y) * ratio });
  }

  private moveTo(view: View): void {
    this.goal = this.bound(view);
    this.emit();
    if (reducedMotion()) { this.jump(this.goal); return; }
    if (this.frame) return;
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private jump(view: View): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.goal = view;
    this.view = view;
    this.paint(false);
    this.emit();
  }

  private readonly tick = (now: number): void => {
    const part = 1 - Math.exp(-clamp(now - this.last, 1, 64) / FOLLOW_MS);
    this.last = now;
    const { view, goal } = this;
    const scale = view.scale * (goal.scale / view.scale) ** part;
    // 위치는 배율이 간 만큼 따라간다. 그래야 가리킨 곳이 확대되는 내내 손끝 아래에 머문다.
    const along = Math.abs(goal.scale - view.scale) > 0.001 ? (scale - view.scale) / (goal.scale - view.scale) : part;
    this.view = { scale, x: view.x + (goal.x - view.x) * along, y: view.y + (goal.y - view.y) * along };
    const done = Math.abs(goal.scale / this.view.scale - 1) < 0.0008 && Math.abs(goal.x - this.view.x) < 0.2 && Math.abs(goal.y - this.view.y) < 0.2;
    if (done) this.view = goal;
    this.frame = done ? 0 : requestAnimationFrame(this.tick);
    this.paint(!done);
  };

  /** 움직이는 동안만 층을 고정해 매끄럽게 옮기고, 멈추면 풀어 그 배율로 또렷하게 다시 그린다. */
  private paint(moving: boolean): void {
    const { scale, x, y } = this.view;
    const { style } = this.plane;
    style.willChange = moving ? "transform" : "";
    style.transform = scale === 1 && !x && !y ? "" : `translate(${x}px, ${y}px) scale(${scale})`;
    style.cursor = this.goal.scale > 1 ? this.pointers.size ? "grabbing" : "grab" : "";
  }

  private readonly emit = (): void => {
    const { scale } = this.goal;
    this.notify({ zoomed: scale > 1, percent: Math.round(scale * this.content().ratio * 100), atMax: scale >= this.max });
  };

  private readonly onWheel = (event: WheelEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    // 트랙패드의 두 손가락 벌리기는 ctrlKey 휠로 온다. 한 번의 값이 작아 더 크게 받는다.
    const delta = clamp(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1), -240, 240);
    if (delta) this.zoomTo(this.goal.scale * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0022)), this.local({ x: event.clientX, y: event.clientY }));
  };

  private begin(): void {
    const points = [...this.pointers.values()];
    const [a, b] = points;
    if (!a) { this.gesture = null; return; }
    // 손이 닿는 순간의 모습에서 시작한다. 따라가던 움직임은 거기서 멈춘다.
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.goal = this.view;
    this.gesture = {
      view: this.view,
      at: this.local(b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a),
      distance: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0,
    };
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    // 칸 밖에서 떼어 pointerup 을 못 받은 지난 손짓은 새로 누를 때 버린다.
    if (event.isPrimary) this.pointers.clear();
    if (this.pointers.size === 2) return;
    if (!this.pointers.size) this.dragged = false;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    this.begin();
    if (this.pointers.size === 2) this.dragged = true;
  };

  private readonly onPointerMove = (event: PointerEvent): void => {
    if (!this.gesture || !this.pointers.has(event.pointerId)) return;
    if (!event.buttons) { this.onPointerEnd(event); return; }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const [a, b] = [...this.pointers.values()] as [Point, Point?];
    const { view, at, distance } = this.gesture;
    const now = this.local(b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } : a);
    if (!this.dragged) {
      if (Math.hypot(now.x - at.x, now.y - at.y) < (event.pointerType === "mouse" ? 4 : 8)) return;
      this.dragged = true;
    }
    if (!b && view.scale <= 1) return;
    // 움직인 뒤에만 붙잡는다. 누르기만 한 것은 동영상의 재생·정지로 가야 한다.
    if (!this.stage.hasPointerCapture(event.pointerId)) this.stage.setPointerCapture(event.pointerId);
    let scale = b && distance ? view.scale * Math.hypot(a.x - b.x, a.y - b.y) / distance : view.scale;
    if (scale < 1) scale = 1 - (1 - scale) * 0.4;
    if (scale > this.max) scale = this.max * (scale / this.max) ** 0.3;
    const ratio = scale / view.scale;
    const limit = this.limits(scale);
    const x = now.x - (at.x - view.x) * ratio;
    const y = now.y - (at.y - view.y) * ratio;
    this.view = b ? { scale, x, y } : { scale, x: resist(x, limit.x), y: resist(y, limit.y) };
    this.goal = this.view;
    this.paint(true);
    if (b) this.emit();
  };

  private readonly onPointerEnd = (event: PointerEvent): void => {
    if (!this.pointers.delete(event.pointerId)) return;
    if (this.pointers.size) { this.begin(); return; }
    this.gesture = null;
    if (this.dragged) { this.tap = null; this.moveTo(this.view); return; }
    this.moveTo(this.view);
    if (event.pointerType === "mouse" || event.type !== "pointerup") return;
    this.touchedAt = event.timeStamp;
    const point = { x: event.clientX, y: event.clientY };
    const twice = this.tap && event.timeStamp - this.tap.at < DOUBLE_TAP_MS && Math.hypot(point.x - this.tap.point.x, point.y - this.tap.point.y) < 32;
    this.tap = twice ? null : { at: event.timeStamp, point };
    if (twice) this.toggle(this.local(point));
  };

  private readonly onDoubleClick = (event: MouseEvent): void => {
    // 터치의 두 번 탭은 위에서 이미 받았다. 뒤따르는 dblclick 은 버린다.
    if (event.timeStamp - this.touchedAt < 700) return;
    this.toggle(this.local({ x: event.clientX, y: event.clientY }));
  };

  /** 끌고 나서 따라오는 클릭이 재생이나 닫기로 새지 않게 한다. */
  private readonly onClick = (event: MouseEvent): void => {
    if (!this.dragged) return;
    this.dragged = false;
    event.preventDefault();
    event.stopPropagation();
  };
}

export interface Zoom extends ZoomState {
  readonly stageRef: (node: HTMLElement | null) => void;
  readonly planeRef: (node: HTMLElement | null) => void;
  readonly zoomIn: () => void;
  readonly zoomOut: () => void;
  readonly toggle: () => void;
  readonly reset: () => void;
  /** 쓴 키면 true. 확대 중이 아니면 방향키는 넘기기에 남긴다. */
  readonly handleKey: (key: string) => boolean;
}

export function useZoom(enabled = true): Zoom {
  const [stage, stageRef] = useState<HTMLElement | null>(null);
  const [plane, planeRef] = useState<HTMLElement | null>(null);
  const [state, setState] = useState(REST);
  const controller = useRef<ZoomController | null>(null);
  useLayoutEffect(() => {
    if (!enabled || !stage || !plane) return;
    const own = new ZoomController(stage, plane, (next) => setState((previous) =>
      previous.zoomed === next.zoomed && previous.percent === next.percent && previous.atMax === next.atMax ? previous : next));
    controller.current = own;
    return () => { own.destroy(); controller.current = null; setState(REST); };
  }, [enabled, stage, plane]);
  const zoomIn = useCallback(() => controller.current?.step(1), []);
  const zoomOut = useCallback(() => controller.current?.step(-1), []);
  const toggle = useCallback(() => controller.current?.toggle(), []);
  const reset = useCallback(() => controller.current?.reset(), []);
  const handleKey = useCallback((key: string) => controller.current?.key(key) ?? false, []);
  return useMemo(() => ({ ...state, stageRef, planeRef, zoomIn, zoomOut, toggle, reset, handleKey }), [state, zoomIn, zoomOut, toggle, reset, handleKey]);
}

const COPY = {
  en: { in: "Zoom in", out: "Zoom out", fit: "Fit to screen", actual: "Enlarge" },
  ko: { in: "확대", out: "축소", fit: "화면에 맞춤", actual: "크게 보기" },
} as const;

/** − 배율 + 단추. 모양은 놓이는 오버레이의 단추를 그대로 따른다. 끝에 닿아도 초점을 잃지 않게 `disabled` 대신 알리기만 한다. */
export function ZoomControls({ zoom, language, className }: { readonly zoom: Zoom; readonly language: "en" | "ko"; readonly className?: string }) {
  const copy = COPY[language];
  const middle = zoom.zoomed ? copy.fit : copy.actual;
  return <>
    <button type="button" className={className} data-zoom="out" aria-disabled={!zoom.zoomed} aria-label={copy.out} title={`${copy.out} (−)`} onClick={zoom.zoomOut}><ZoomGlyph /></button>
    <button type="button" className={className} data-zoom="percent" aria-label={`${zoom.percent}%, ${middle}`} title={middle} onClick={zoom.toggle}>{zoom.percent}%</button>
    <button type="button" className={className} data-zoom="in" aria-disabled={zoom.atMax} aria-label={copy.in} title={`${copy.in} (+)`} onClick={zoom.zoomIn}><ZoomGlyph plus /></button>
  </>;
}

const ZoomGlyph = ({ plus = false }: { readonly plus?: boolean }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d={plus ? "M8 3v10M3 8h10" : "M3 8h10"} /></svg>
);
