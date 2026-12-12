import { createContext, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { getDisplaySettingsStoreState, useDeviceDisplaySettingsStore } from "../../../settings/client/global-settings-store.js";
import type { MapRenderer } from "./map-renderers.js";

/** 닫힘이 끝날 때까지 남는 지도는 전역 키 입력을 받지 않는다. */
export const CommodoreMapActiveContext = createContext(true);

export function useMapReducedMotion(): boolean {
  const settings = useDeviceDisplaySettingsStore();
  const [osReduced, setOsReduced] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setOsReduced(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return osReduced || getDisplaySettingsStoreState().state?.lightMotion === true || settings.state?.lightMotion === true;
}

type Box = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
interface Origin { rect: Box; radius: number }

function radiusOf(el: HTMLElement, fallback: number): number {
  const value = Number.parseFloat(el.ownerDocument.defaultView?.getComputedStyle(el).borderTopLeftRadius ?? "");
  return Number.isFinite(value) ? value : fallback;
}

function measureToggle(el: HTMLElement): Origin | null {
  if (!el.isConnected || el.closest("[inert]") || !el.getClientRects().length) return null;
  if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  const { top, right, bottom, left } = el.getBoundingClientRect();
  const stack = el.closest(".context-rail-stack")?.getBoundingClientRect();
  const rect = stack ? { top: Math.max(top, stack.top), bottom: Math.min(bottom, stack.bottom), left, right } : { top, right, bottom, left };
  if (rect.bottom - rect.top < 4 || right <= left) return null;
  return { rect, radius: radiusOf(el, 12) };
}

// 컴패니언은 지도를 여는 커밋에서 레일이 사라진다. 그때만 같은 칸의 클릭 직전 위치를 한 번 쓴다.
const pendingToggle = new WeakMap<Element, { id: string; origin: Origin; at: number }>();

export function recordMapToggleOrigin(button: HTMLButtonElement | null, id: string): void {
  const scope = button?.closest(".conversation-main, .conversation-column");
  if (!button || !scope) return;
  const origin = measureToggle(button);
  if (origin) pendingToggle.set(scope, { id, origin, at: performance.now() });
}

export function mapToggleOrigin(host: HTMLElement, id: string, opening: boolean): Origin | null {
  const main = host.closest(".conversation-main");
  const column = host.closest(".conversation-column");
  const scope = column ?? main;
  if (!scope) return null;
  const pending = (main && pendingToggle.get(main)) ?? pendingToggle.get(scope);
  if (main) pendingToggle.delete(main);
  pendingToggle.delete(scope);
  for (const button of scope.querySelectorAll<HTMLElement>("[data-map-commodore]")) {
    const owner = button.closest(".conversation-main");
    if (button.dataset.mapCommodore !== id || (owner && owner !== main)) continue;
    const live = measureToggle(button);
    if (live) return live;
  }
  return opening && pending?.id === id && performance.now() - pending.at < 600 ? pending.origin : null;
}

/** 그리기·피킹과 같은 CSS 픽셀 투영을 사용한다. 검색·필터로 사라진 점에는 돌아가지 않는다. */
export function resolveMapNodeOrigin(
  id: string, stage: HTMLElement | null, renderer: MapRenderer | null, visible: ReadonlySet<string>,
): Origin | null {
  if (!stage?.isConnected || !renderer || !visible.has(id)) return null;
  let point;
  try { point = renderer.project(id); } catch { return null; }
  if (!point?.visible || !Number.isFinite(point.x) || !Number.isFinite(point.y)
    || point.x < 0 || point.x > stage.clientWidth || point.y < 0 || point.y > stage.clientHeight) return null;
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const sx = rect.width / stage.offsetWidth;
  const sy = rect.height / stage.offsetHeight;
  const x = rect.left + (stage.clientLeft + point.x) * sx;
  const y = rect.top + (stage.clientTop + point.y) * sy;
  const r = Number.isFinite(point.radius) && point.radius > 0 ? point.radius : 6;
  return { rect: { left: x - r * sx, top: y - r * sy, right: x + r * sx, bottom: y + r * sy }, radius: r };
}

const axes = ["top", "right", "bottom", "left", "radius", "progress"] as const;
type Frame = Record<typeof axes[number], number>;

function insets(host: HTMLElement, { rect, radius }: Origin, progress: number): Frame {
  const box = host.getBoundingClientRect();
  const x = box.width ? host.offsetWidth / box.width : 1;
  const y = box.height ? host.offsetHeight / box.height : 1;
  return {
    top: (rect.top - box.top) * y, right: (box.right - rect.right) * x,
    bottom: (box.bottom - rect.bottom) * y, left: (rect.left - box.left) * x,
    radius, progress,
  };
}

function paint(host: HTMLElement, frame: Frame): void {
  for (const axis of axes) {
    if (axis !== "progress") host.style.setProperty(`--map-morph-${axis}`, `${frame[axis].toFixed(2)}px`);
  }
  const t = Math.max(0, Math.min(1, frame.progress));
  host.style.setProperty("--map-morph-a", String(Math.max(0, (t - 0.33) / 0.67)));
  host.style.setProperty("--map-morph-shell-a", String(Math.min(1, t * 3)));
}

function clearFrame(host: HTMLElement): void {
  for (const axis of axes) {
    if (axis !== "progress") host.style.removeProperty(`--map-morph-${axis}`);
  }
  host.style.removeProperty("--map-morph-a");
  host.style.removeProperty("--map-morph-shell-a");
}

/**
 * #3224와 같은 임계 감쇠 해를 네 변에 직접 적용한다. A→B 도중 닫아도 새 닻에
 * 이전 진행률을 곱하지 않고, 실제 그려진 사각형과 각 변의 속도에서 이어 간다.
 */
function spring(win: Window, host: HTMLElement, current: Frame, target: () => Frame | null, finish: () => void) {
  const velocity: Frame = { top: 0, right: 0, bottom: 0, left: 0, radius: 0, progress: 0 };
  const rate = 22;
  let last = win.performance.now();
  let frame: number;
  let elapsed = 0;
  const tick = (now: number) => {
    const dt = Math.min(0.055, Math.max(0, (now - last) / 1000));
    last = now;
    elapsed += dt;
    const decay = Math.exp(-rate * dt);
    // 닫히는 도중 닻을 잃으면 해당 위치에서 그대로 흐려진다.
    const goal = target();
    for (const axis of axes) {
      if (!goal && axis !== "progress") {
        velocity[axis] = 0;
        continue;
      }
      const end = goal?.[axis] ?? 0;
      const delta = current[axis] - end;
      const blend = velocity[axis] + rate * delta;
      current[axis] = end + (delta + blend * dt) * decay;
      velocity[axis] = (velocity[axis] - rate * blend * dt) * decay;
    }
    // 움직이는 카메라가 정착을 무한히 미루지 않도록 마지막 프레임은 최신 투영에 맞춘다.
    if (elapsed >= 0.43) {
      paint(host, goal ?? { ...current, progress: 0 });
      finish();
    } else {
      paint(host, current);
      frame = win.requestAnimationFrame(tick);
    }
  };
  paint(host, current);
  frame = win.requestAnimationFrame(tick);
  return {
    redirect() { elapsed = 0; },
    dispose() { win.cancelAnimationFrame(frame); },
  };
}

type Status = "closed" | "opening" | "open" | "closing";
interface Item<T> { key: string; value: T }
interface Presence<T> { resetKey: string; status: Status; present: Item<T> | null; backdrop: Item<T> | null }

/** 활성 항목만 입력을 받는다. 마지막 내용은 닫기가 끝날 때까지만 유지한다. */
export function useMorphPresence<T>(options: {
  resetKey: string;
  active: Item<T> | null;
  reduced: boolean;
  resolveOrigin: (host: HTMLElement, item: Item<T>, opening: boolean) => Origin | null;
  resolveStage?: (host: HTMLElement) => HTMLElement;
  defaultRadius: number;
}) {
  const { resetKey, active, reduced } = options;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const animation = useRef<ReturnType<typeof spring> | null>(null);
  const latest = useRef(options);
  const committed = useRef<Presence<T> | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const prev = committed.current;
  const reset = !prev || prev.resetKey !== resetKey || reduced;
  const switching = active && prev?.present && active.key !== prev.present.key;
  let status: Status = active ? "open" : "closed";
  if (!reset) {
    if (active && (prev.status !== "open" || switching)) status = "opening";
    if (!active && prev.present) status = "closing";
  }
  const present = active ?? (status === "closing" ? prev?.present ?? null : null);
  const backdrop = status === "opening" && prev ? (prev.status === "open" ? prev.present : prev.backdrop) : null;
  const animating = status === "opening" || status === "closing";

  useLayoutEffect(() => () => {
    animation.current?.dispose();
    animation.current = null;
  }, []);

  useLayoutEffect(() => {
    latest.current = options;
    committed.current = { resetKey, status, present, backdrop };
    const host = hostRef.current;
    if (!host || !present || !animating) {
      animation.current?.dispose();
      animation.current = null;
      if (host?.style.getPropertyValue("--map-morph-a")) clearFrame(host);
      return;
    }
    if (animation.current) {
      if (status !== prev?.status || present.key !== prev?.present?.key) animation.current.redirect();
      return;
    }
    const finish = () => {
      animation.current = null;
      const { active, resetKey } = latest.current;
      committed.current = { resetKey, status: active ? "open" : "closed", present: active, backdrop: null };
      redraw();
    };
    const win = host.ownerDocument.defaultView;
    if (!win?.requestAnimationFrame || !host.offsetWidth || !host.offsetHeight) return finish();
    const full = () => {
      const stage = latest.current.resolveStage?.(host) ?? host;
      return insets(host, { rect: stage.getBoundingClientRect(), radius: radiusOf(stage, latest.current.defaultRadius) }, 1);
    };
    const anchor = (opening: boolean) => {
      const item = committed.current?.present;
      const origin = item && latest.current.resolveOrigin(host, item, opening);
      return origin ? insets(host, origin, 0) : null;
    };
    const start = active ? (anchor(true) ?? { ...full(), progress: 0 }) : full();
    animation.current = spring(win, host, start, () => latest.current.active ? full() : anchor(false), finish);
  });

  return { hostRef, status, present, backdrop, animating, closing: status === "closing", mounted: present !== null };
}
