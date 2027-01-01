import { useEffect, useRef } from "react";

const colors = [
  ["#ff547e", "#ffd661"], ["#5ee6ff", "#fffbc3"], ["#aefc71", "#6cd1ff"], ["#ffba45", "#ff7690"], ["#bc89ff", "#ffdf8d"],
] as const;

interface Shell {
  x: number; y: number; born: number; index: number;
}

// 거리는 관성에 공기 저항을 더하고, 낙하량은 시간의 제곱에 비례한다.
function paint(g: CanvasRenderingContext2D, shot: Shell, now: number, width: number, height: number, reduced: boolean) {
  const { index } = shot;
  g.globalAlpha = 1;
  const x = shot.x * width;
  const y = shot.y * height;
  const base = Math.min(width, height);
  const age = (now - shot.born) / 1000 - 0.42;
  const palette = colors[index % colors.length]!;
  if (!reduced && age < 0) {
    const p = 1 - (age / 0.42) ** 2;
    const head = height + (y - height) * p;
    const trail = g.createLinearGradient(x, head, x, head + 125);
    trail.addColorStop(0, "#fffce7");
    trail.addColorStop(1, "transparent");
    g.fillStyle = trail;
    g.fillRect(x - 1.3, head, 2.6, 125);
    return;
  }
  const t = reduced ? 0.68 : Math.max(0, age);
  const fade = Math.min(1, Math.max(0, (2.95 - age) / 1.35));
  const size = base * (0.22 + 0.024 * (index % 4));
  const spread = 1 - Math.exp(-2.55 * t);
  const glow = g.createRadialGradient(x, y, 0, x, y, size);
  glow.addColorStop(0, palette[0] + "9a");
  glow.addColorStop(1, palette[0] + "00");
  g.globalAlpha = fade * (0.9 - spread * 0.58);
  g.fillStyle = glow;
  g.fillRect(x - size, y - size, size * 2, size * 2);
  for (let i = 0; i < 115; i++) {
    const theta = i * 2.39996 + index;
    const radius = Math.sqrt(1 - (2 * i / 115 - 1) ** 2);
    const reach = size * radius * (1 + 0.13 * Math.sin(i * 23 + index));
    const dx = Math.cos(theta) * reach;
    const dy = Math.sin(theta) * reach;
    const prev = Math.max(0, t - 0.29);
    const tail = 1 - Math.exp(-2.55 * prev);
    const gravity = size * 0.088;
    const sx = x + dx * spread;
    const sy = y + dy * spread + gravity * t * t;
    const tint = palette[i % 3 === 0 ? 1 : 0];
    g.globalAlpha = fade * (reduced ? 0.72 : 0.68 + 0.3 * Math.sin(i + t * 12));
    g.strokeStyle = tint;
    g.lineWidth = 1.9;
    g.beginPath();
    g.moveTo(x + dx * tail, y + dy * tail + gravity * prev * prev);
    g.lineTo(sx, sy);
    g.stroke();
    g.fillStyle = tint;
    g.beginPath(); g.arc(sx, sy, 3.3, 0, 2 * Math.PI); g.fill();
    g.fillStyle = "#fff9d3";
    g.fillRect(sx - 1.25, sy - 1.25, 2.5, 2.5);
  }
}

/** 월드가 그린 하늘 위에 포인터의 실제 화면 좌표로 쏜다. */
export function Fireworks({ en, onLaunch }: { en: boolean; onLaunch: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shells = useRef<Shell[]>([]);
  const counter = useRef(2);
  const resume = useRef<() => void>(() => {});
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      || !!canvas.closest(".is-reduced-motion");
    const now = performance.now();
    shells.current = [{ x: 0.28, y: 0.32, born: now - 250, index: 0 }, { x: 0.72, y: 0.27, born: now, index: 1 }];
    let frame = 0;
    const draw = (time: number) => {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      g.clearRect(0, 0, width, height);
      g.globalCompositeOperation = "lighter";
      shells.current = shells.current.filter(shot => time - shot.born < 3400);
      for (const shot of shells.current) paint(g, shot, time, width, height, reduced);
      frame = shells.current.length ? window.requestAnimationFrame(draw) : 0;
    };
    resume.current = () => { if (!frame) frame = window.requestAnimationFrame(draw); };
    resume.current();
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <button type="button" className="the-world-festival-sky" aria-label={en ? "Launch a firework" : "하늘에 불꽃 쏘기"}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        const x = e.detail ? (e.clientX - r.left) / r.width : 0.5;
        const y = e.detail ? (e.clientY - r.top) / r.height : 0.35;
        shells.current.push({ x, y, born: performance.now(), index: counter.current++ });
        if (shells.current.length > 9) shells.current.shift();
        resume.current();
        onLaunch();
      }}>
      <canvas ref={ref} />
    </button>
  );
}
