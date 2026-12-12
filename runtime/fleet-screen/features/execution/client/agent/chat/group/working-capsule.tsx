import * as React from "react";
import { createWorkingPainter, type WorkingGlyph } from "./working-capsule-paint.js";

export type { WorkingGlyph };

const RATE = 26;
const WIDTH = 90;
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

export function WorkingCapsule({ glyph }: { readonly glyph: WorkingGlyph }) {
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const target = React.useRef(glyph);
  React.useLayoutEffect(() => {
    target.current = glyph;
  }, [glyph]);

  // 진행 신호만은 동작 줄이기와 무관하게 계속 움직인다. 상태 변경 때 시계나 프레임 루프를 다시 만들지 않는다.
  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    const springs = new Map<WorkingGlyph, Spring>([[target.current, { weight: 1, velocity: 0 }]]);
    const paint = createWorkingPainter(ctx);
    let frame: number;
    let last = performance.now();
    const start = last;
    const tick = (timestamp: number) => {
      const now = Math.max(last, timestamp);
      advance(springs, target.current, (now - last) / 1000);
      last = now;

      // 두 CSS 크기의 종횡비가 같으므로 레이아웃을 읽지 않고도 화면 배율을 따라갈 수 있다.
      const scale = Math.max(2, Math.ceil(window.devicePixelRatio || 1));
      if (canvas.width !== WIDTH * scale || canvas.height !== HEIGHT * scale) {
        canvas.width = WIDTH * scale;
        canvas.height = HEIGHT * scale;
      }
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, WIDTH, HEIGHT);
      paint(springs, (now - start) / 1000);
      frame = window.requestAnimationFrame(tick);
    };
    tick(start);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return <canvas ref={canvasRef} className="group-chat-working-canvas" aria-hidden="true" />;
}
