import * as React from "react";
import { createWorkingPainter, type WorkingGlyph } from "./working-capsule-paint.js";

export type { WorkingGlyph };

const RATE = 26;
const WIDTH = 90;
const HEIGHT = 40;
const MIN_INTERSECTION = 0.000001;

type Spring = { weight: number; velocity: number };

// 한 프레임 동안 목표가 고정된 임계감쇠의 해. 도중에 방향이 바뀌어도 위치와 속도는 이어진다.
function advance(springs: Map<WorkingGlyph, Spring>, target: WorkingGlyph, dt: number): void {
  if (!springs.has(target)) springs.set(target, { weight: 0, velocity: 0 });
  if (springs.size === 1) return;

  const decay = Math.exp(-RATE * dt);
  let settled = true;
  for (const [glyph, spring] of springs) {
    const goal = glyph === target ? 1 : 0;
    const offset = spring.weight - goal;
    const slope = spring.velocity + RATE * offset;
    spring.weight = goal + (offset + slope * dt) * decay;
    spring.velocity = (spring.velocity - RATE * slope * dt) * decay;
    if (Math.abs(spring.weight - goal) > 0.0001 || Math.abs(spring.velocity) > 0.0026) settled = false;
  }
  if (settled) {
    springs.clear();
    springs.set(target, { weight: 1, velocity: 0 });
  }
}

/** 캔버스가 놓인 표면의 밝기 극성을 읽는다(더 월드 하늘 위상 → 모바일 색상 모드 → 데스크톱 테마). */
function isLightCapsuleSurface(canvas: HTMLCanvasElement): boolean {
  const worldRoot = canvas.closest<HTMLElement>(".the-world-root[data-sky-phase]");
  if (worldRoot) return worldRoot.getAttribute("data-sky-phase") === "day";
  const root = canvas.ownerDocument.documentElement;
  if (root.getAttribute("data-view-mode") === "mobile") {
    const mobileScheme = root.getAttribute("data-mobile-scheme");
    if (mobileScheme === "light" || mobileScheme === "dark") return mobileScheme === "light";
  }
  return root.getAttribute("data-theme") === "light";
}

export function WorkingCapsule({ glyph }: { readonly glyph: WorkingGlyph }) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const target = React.useRef(glyph);
  const onGlyphChangeRef = React.useRef<((next: WorkingGlyph) => void) | null>(null);
  React.useLayoutEffect(() => {
    target.current = glyph;
    onGlyphChangeRef.current?.(glyph);
  }, [glyph]);

  // 진행 신호만은 동작 줄이기와 무관하게 계속 움직인다. 상태 변경 때 시계나 프레임 루프를 다시 만들지 않는다.
  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    // 작은 그림이라 CPU로 그린다. GPU로 매 프레임 그리면 macOS의 그래픽 드라이버가 수백 MB를 잡아 둔다.
    const ctx = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !ctx) return;

    const doc = canvas.ownerDocument;
    const root = doc.documentElement;
    const worldRoot = canvas.closest<HTMLElement>(".the-world-root[data-sky-phase]");
    let currentTarget = target.current;
    const springs = new Map<WorkingGlyph, Spring>([[currentTarget, { weight: 1, velocity: 0 }]]);
    const paint = createWorkingPainter(ctx);
    let light = isLightCapsuleSurface(canvas);
    let disposed = false;
    let intersecting = true;
    let active = !doc.hidden && intersecting;
    let frame: number | null = null;
    let last = performance.now();
    const start = last;
    let lastPaintedTime = -Infinity;
    let dirty = true;

    const cancel = () => {
      if (frame === null) return;
      window.cancelAnimationFrame(frame);
      frame = null;
    };

    const draw = (timestamp: number) => {
      const now = Math.max(last, timestamp);
      // 두 CSS 크기의 종횡비가 같으므로 레이아웃을 읽지 않고도 화면 배율을 따라갈 수 있다.
      const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
      const resized = canvas.width !== WIDTH * scale || canvas.height !== HEIGHT * scale;
      if (!dirty && !resized && now <= lastPaintedTime) return;

      advance(springs, currentTarget, (now - last) / 1000);
      last = now;
      if (resized) {
        canvas.width = WIDTH * scale;
        canvas.height = HEIGHT * scale;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      paint(springs, (now - start) / 1000, light);
      lastPaintedTime = now;
      dirty = false;
    };

    const onFrame = (timestamp: number) => {
      frame = null;
      if (disposed || !active) return;
      draw(timestamp);
      schedule();
    };

    const schedule = () => {
      if (disposed || !active || frame !== null) return;
      frame = window.requestAnimationFrame(onFrame);
    };

    const syncActive = () => {
      if (disposed) return;
      const nextActive = !doc.hidden && intersecting;
      if (nextActive === active) return;
      active = nextActive;
      if (active) {
        draw(performance.now());
        schedule();
      } else {
        cancel();
      }
    };

    onGlyphChangeRef.current = (next) => {
      if (disposed || next === currentTarget) return;
      if (!active) {
        const now = Math.max(last, performance.now());
        advance(springs, currentTarget, (now - last) / 1000);
        last = now;
      }
      currentTarget = next;
      dirty = true;
    };

    const syncTheme = () => {
      if (disposed) return;
      const nextLight = isLightCapsuleSurface(canvas);
      if (nextLight === light) return;
      light = nextLight;
      dirty = true;
    };

    const themeObserver = typeof MutationObserver !== "undefined" ? new MutationObserver(syncTheme) : null;
    themeObserver?.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-view-mode", "data-mobile-scheme"] });
    if (worldRoot) themeObserver?.observe(worldRoot, { attributes: true, attributeFilter: ["data-sky-phase"] });

    // 비가시(탭 숨김·화면 밖)일 때만 루프를 멈춘다. inert 조상은 가시 전환 중에도 붙을 수 있으므로 정지 조건으로 쓰지 않는다.
    const visibilityObserver = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver((entries) => {
          const entry = entries[entries.length - 1];
          if (!entry) return;
          intersecting = entry.isIntersecting && entry.intersectionRatio >= MIN_INTERSECTION;
          syncActive();
        }, { threshold: MIN_INTERSECTION })
      : null;
    visibilityObserver?.observe(canvas);
    doc.addEventListener("visibilitychange", syncActive);

    if (active) {
      draw(start);
      schedule();
    }

    return () => {
      disposed = true;
      onGlyphChangeRef.current = null;
      themeObserver?.disconnect();
      visibilityObserver?.disconnect();
      doc.removeEventListener("visibilitychange", syncActive);
      cancel();
    };
  }, []);

  return <canvas ref={canvasRef} className="group-chat-working-canvas" aria-hidden="true" />;
}
