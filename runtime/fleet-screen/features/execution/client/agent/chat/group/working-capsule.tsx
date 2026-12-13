import * as React from "react";
import { createWorkingPainter, type WorkingGlyph } from "./working-capsule-paint.js";

export type { WorkingGlyph };

const RATE = 26;
const HEIGHT = 40;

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

/** 캔버스가 놓인 표면의 밝기 극성을 읽는다(더 월드 하늘 위상 → 모바일 팔레트 → 데스크톱 테마). */
function isLightCapsuleSurface(canvas: HTMLCanvasElement): boolean {
  const worldRoot = canvas.closest<HTMLElement>(".the-world-root[data-sky-phase]");
  if (worldRoot) return worldRoot.getAttribute("data-sky-phase") === "day";
  const root = canvas.ownerDocument.documentElement;
  if (root.getAttribute("data-view-mode") === "mobile") {
    const scheme = root.getAttribute("data-mobile-scheme");
    if (scheme === "light" || scheme === "dark") return scheme === "light";
  }
  return root.getAttribute("data-theme") === "light";
}

export function WorkingCapsule({ glyph, avatarSize, still = false }: {
  readonly glyph: WorkingGlyph;
  readonly avatarSize?: number;
  readonly still?: boolean;
}) {
  const compact = avatarSize !== undefined && avatarSize < 80;
  const width = compact ? 40 : 90;
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const target = React.useRef(glyph);
  React.useLayoutEffect(() => {
    target.current = glyph;
  }, [glyph]);

  // 정지한 칩은 도구·테마가 바뀔 때만 다시 그린다.
  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const springs = new Map<WorkingGlyph, Spring>([[target.current, { weight: 1, velocity: 0 }]]);
    const paint = createWorkingPainter(ctx, compact);
    let light = isLightCapsuleSurface(canvas);
    const syncTheme = () => {
      light = isLightCapsuleSurface(canvas);
      if (still) tick(start);
    };
    const root = canvas.ownerDocument.documentElement;
    const worldRoot = canvas.closest<HTMLElement>(".the-world-root[data-sky-phase]");
    const observer = typeof MutationObserver !== "undefined" ? new MutationObserver(syncTheme) : null;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-view-mode", "data-mobile-scheme"] });
    if (worldRoot) observer?.observe(worldRoot, { attributes: true, attributeFilter: ["data-sky-phase"] });

    let frame = 0;
    let last = performance.now();
    const start = last;
    const tick = (timestamp: number) => {
      const now = Math.max(last, timestamp);
      advance(springs, target.current, (now - last) / 1000);
      last = now;

      // 두 CSS 크기의 종횡비가 같으므로 레이아웃을 읽지 않고도 화면 배율을 따라갈 수 있다.
      const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
      if (canvas.width !== width * scale || canvas.height !== HEIGHT * scale) {
        canvas.width = width * scale;
        canvas.height = HEIGHT * scale;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, HEIGHT);
      paint(springs, (now - start) / 1000, light);
      if (!still) frame = window.requestAnimationFrame(tick);
    };
    tick(start);
    return () => {
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [compact, width, still, still ? glyph : null]);

  if (avatarSize === undefined) return <canvas ref={canvasRef} className="group-chat-working-canvas" aria-hidden="true" />;
  const size = avatarSize === 48 ? 24 : avatarSize;
  return <canvas ref={canvasRef} style={{ width: compact ? size : 78, height: compact ? size : 35 }} aria-hidden="true" />;
}
