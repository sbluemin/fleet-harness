/**
 * 입력창 둘레 계기 눈금(작전 입안)과 제독 소매 금줄(전권 위임) 2D 캔버스 렌더러.
 *
 * 시안 `ring.js`의 기하·파동·빛 흐름을 그대로 옮겼다. 평소 대화(`talk`)에서는 그리지 않는다.
 */
import { isLightThemeDocument, isReducedMotionPreferred } from "./stage-theme.js";

export type ComposerRingMode = "talk" | "auto" | "plan";

interface RingWave {
  pos: number;
  dir: number;
  amp: number;
  speed: number;
  hot: number;
  life: number;
}

const PAD = 34;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const near = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

export interface ComposerRingController {
  mode: ComposerRingMode;
  work: boolean;
  scan: boolean;
  ready: boolean;
  turn: boolean;
  heat: number;
  setProgress: (value: number) => void;
  pulseKey: () => void;
  pulseSend: () => void;
  pulseMorse: () => void;
  pulseDeed: () => void;
  pulseBlast: () => void;
  draw: (ms: number, dt: number, isDay?: boolean) => void;
  layout: () => void;
  dispose: () => void;
}

export function createComposerRing(
  host: HTMLElement,
  canvas: HTMLCanvasElement,
): ComposerRingController {
  const g = canvas.getContext("2d");
  const waves: RingWave[] = [];
  let w = 0;
  let h = 0;
  let r = 24;
  let per = 1;
  let n = 0;
  let pts: readonly (readonly [number, number, number, number])[] = [];
  let mode: ComposerRingMode = "talk";
  let show = 0;
  let lit = 0;
  let want = 0;
  let heat = 0;
  let glow = 0;
  let turn = 0;
  let turnTo = 0;
  let scan = false;
  let work = false;
  let ready = false;
  let morse = 0;
  let flare = 0;
  let flareAt = 0;
  let blast = 0;
  let dpr = 1;

  function at(t: number): readonly [number, number, number, number] {
    let d = (((t % 1) + 1) % 1) * per;
    const q = (Math.PI * r) / 2;
    const side = [Math.max(0, w - 2 * r), Math.max(0, h - 2 * r), Math.max(0, w - 2 * r), Math.max(0, h - 2 * r)] as const;
    const corners = [
      [w - r, r, -90],
      [w - r, h - r, 0],
      [r, h - r, 90],
      [r, r, 180],
    ] as const;
    for (let k = 0; k < 4; k += 1) {
      if (d < side[k]!) {
        if (k === 0) return [r + d, 0, 0, -1];
        if (k === 1) return [w, r + d, 1, 0];
        if (k === 2) return [w - r - d, h, 0, 1];
        return [0, h - r - d, -1, 0];
      }
      d -= side[k]!;
      if (d < q) {
        const a = d / Math.max(1, r);
        const c = corners[k]!;
        const A = (c[2] * Math.PI) / 180 + a;
        return [c[0] + Math.cos(A) * r, c[1] + Math.sin(A) * r, Math.cos(A), Math.sin(A)];
      }
      d -= q;
    }
    return [r, 0, 0, -1];
  }

  function layout(): void {
    const b = host.getBoundingClientRect();
    w = b.width;
    h = b.height;
    if (w <= 0 || h <= 0) return;
    r = Math.min(26, h / 2);
    dpr = Math.min(typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1, 2);
    canvas.width = Math.round((w + PAD * 2) * dpr);
    canvas.height = Math.round((h + PAD * 2) * dpr);
    canvas.style.width = `${w + PAD * 2}px`;
    canvas.style.height = `${h + PAD * 2}px`;
    per = Math.max(1, 2 * (w + h - 4 * r) + 2 * Math.PI * r);
    n = Math.max(60, Math.round(per / 60) * 10);
    pts = Array.from({ length: n }, (_, i) => at(i / n));
  }

  const pushWave = (pos: number, dir: number, amp = 1, speed = 0.42, hot = 0) => {
    if (waves.length < 14) waves.push({ pos, dir, amp, speed, hot, life: 1 });
  };

  function drawGold(ctx: CanvasRenderingContext2D, t: number, calm: boolean): void {
    const path = (o: number) => {
      ctx.beginPath();
      ctx.roundRect(PAD - o, PAD - o, w + o * 2, h + o * 2, r + o);
    };
    for (const [o, lw] of [[5, 5.5], [11.5, 1.8], [15.5, 1.8]] as const) {
      const grad = ctx.createLinearGradient(0, PAD - o, 0, PAD + h + o);
      grad.addColorStop(0, "#f0cf86");
      grad.addColorStop(0.18, "#a87a30");
      grad.addColorStop(0.5, "#6e4c19");
      grad.addColorStop(0.84, "#b98a3c");
      grad.addColorStop(1, "#4d3511");
      path(o);
      ctx.strokeStyle = grad;
      ctx.lineWidth = lw;
      ctx.stroke();
      if (lw > 3) {
        path(o + 2.2);
        ctx.strokeStyle = "rgb(255 236 190 / 34%)";
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "butt";
    const streak = (pos: number, len: number, width: number, col: string, amp: number, o = 5) => {
      const N = 26;
      for (let i = 0; i < N; i += 1) {
        const u = i / N;
        const a = Math.sin(u * Math.PI) ** 2 * amp;
        const p = at(pos + u * len);
        const q = at(pos + ((i + 1.15) / N) * len);
        ctx.strokeStyle = `rgb(${col} / ${a * 100}%)`;
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(PAD + p[0] + p[2] * o, PAD + p[1] + p[3] * o);
        ctx.lineTo(PAD + q[0] + q[2] * o, PAD + q[1] + q[3] * o);
        ctx.stroke();
      }
    };
    const sweep = calm ? 0.12 : t * (work ? 0.3 : 0.04);
    streak(sweep, 0.16, 5, "255 232 178", work ? 0.85 : 0.5);
    streak(sweep + 0.5, 0.12, 5, "255 226 168", work ? 0.5 : 0.26);
    streak(sweep + 0.03, 0.14, 1.8, "255 232 178", work ? 0.8 : 0.4, 11.5);
    for (const v of waves) streak(v.pos - 0.03, 0.06, 5, "255 246 220", v.life * 0.9);
    ctx.globalCompositeOperation = "source-over";
  }

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(layout) : null;
  ro?.observe(host);
  layout();

  return {
    get mode() {
      return mode;
    },
    set mode(m: ComposerRingMode) {
      mode = m;
    },
    get work() {
      return work;
    },
    set work(v: boolean) {
      work = v;
    },
    get scan() {
      return scan;
    },
    set scan(v: boolean) {
      scan = v;
    },
    get ready() {
      return ready;
    },
    set ready(v: boolean) {
      ready = v;
    },
    get turn() {
      return turnTo > 0;
    },
    set turn(v: boolean) {
      turnTo = v ? 1 : 0;
    },
    get heat() {
      return heat;
    },
    set heat(v: number) {
      heat = v;
    },
    setProgress(v: number) {
      if (v > want + 0.001) {
        flare = 1;
        flareAt = v - 0.1;
      }
      want = v;
    },
    pulseKey() {
      if (per <= 1) return;
      const p = 0.5 + ((w * 0.92 + h) / per) * 0.5;
      pushWave(p, 1, 0.75);
      pushWave(p, -1, 0.75);
    },
    pulseSend() {
      pushWave(0.74, 1, 1.5, 0.9, 1);
      pushWave(0.74, -1, 1.5, 0.9, 1);
    },
    pulseMorse() {
      morse = 1.3;
    },
    pulseDeed() {
      pushWave(0.06, 1, 1, 0.7);
    },
    pulseBlast() {
      blast = 1;
    },
    layout,
    draw(ms: number, dt: number, isDay = isLightThemeDocument()) {
      if (!g || w <= 0 || h <= 0) return;
      const calm = isReducedMotionPreferred();
      const t = ms / 1000;
      show = mix(show, mode === "talk" ? 0 : 1, 1 - Math.exp(-dt * 5));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w + PAD * 2, h + PAD * 2);
      if (show < 0.01) return;

      g.globalAlpha = show;
      lit = mix(lit, want, 1 - Math.exp(-dt * 2.2));
      turn = mix(turn, turnTo, 1 - Math.exp(-dt * 3));
      glow = mix(glow, ready ? 1 : 0, 1 - Math.exp(-dt * 1.5));
      flare = Math.max(0, flare - dt * 0.7);
      morse = Math.max(0, morse - dt);
      blast = Math.max(0, blast - dt * 1.2);
      for (let i = waves.length - 1; i >= 0; i -= 1) {
        const v = waves[i]!;
        v.pos += v.dir * v.speed * dt;
        v.life -= dt * (calm ? 9 : 0.85);
        if (v.life <= 0) waves.splice(i, 1);
      }

      if (mode === "auto") {
        drawGold(g, t, calm);
        g.globalAlpha = 1;
        return;
      }

      const move = calm ? 0 : 1;
      const breath = ready ? 0.5 + 0.5 * Math.sin(t * 1.9) * move : 0;
      const code = morse > 0
        ? (((1.3 - morse) * 9) % 4 < (Math.floor(((1.3 - morse) * 9) / 4) % 2 ? 2.6 : 1))
        : false;

      for (let i = 0; i < n; i += 1) {
        const u = i / n;
        const p = pts[i]!;
        const major = i % 10 === 0;
        const on = clamp(((lit - u) * n) / 5 + (lit > 0.995 ? 9 : 0), 0, 1);
        let swell = 0;
        let hot = 0;
        for (const v of waves) {
          const k = Math.exp(-(((near(u, v.pos) * per) / 46) ** 2)) * v.life * v.amp;
          swell += k;
          hot += k * v.hot;
        }
        if (scan) {
          const k = Math.exp(-(((near(u, (t * 0.16 * move) % 1) * per) / 90) ** 2));
          swell += k * 0.55;
          hot += k * 0.5;
        }
        const mine = turn
          * Math.exp(-((((u - 0.74) * per) / Math.max(1, w * 0.36)) ** 2))
          * (0.55 + 0.45 * Math.sin(t * 2.6) * move);
        const fl = flare * Math.exp(-(((near(u, flareAt) * per) / 120) ** 2));
        hot += fl * 1.2;
        swell += fl * 0.8;
        const sig = code ? Math.exp(-((((u - 0.14) * per) / Math.max(1, w * 0.2)) ** 2)) : 0;
        const jit = heat * (0.4 + Math.random() * 0.6) * move;
        const len = 3.2 + (major ? 3.5 : 0) + on * 2.2 + swell * 9 + breath * on * 2 + jit * 9 + sig * 6 + mine * 3 + blast * 16;
        const al = clamp(0.17 + (major ? 0.1 : 0) + on * 0.68 + swell * 0.55 + mine * 0.42 + sig * 0.8 + heat * 0.5, 0, 1);
        const H = clamp(hot + heat * 1.1 + fl, 0, 1);
        const cool = clamp(sig + (1 - on) * (1 - H) * 0.85, 0, 1);
        const R = mix(mix(244, 255, H), 176, cool);
        const G = mix(mix(178, 244, H), 204, cool);
        const B = mix(mix(92, 224, H), 220, cool);
        g.strokeStyle = isDay
          ? `rgb(${mix(40, 176, H)} ${mix(56, 104, H)} ${mix(68, 20, H)} / ${Math.min(1, al * 2.1) * 100}%)`
          : `rgb(${R} ${G} ${B} / ${al * 100}%)`;
        g.lineWidth = major ? 1.7 : 1.15;
        const o = 6 + blast * (1 - blast) * 40;
        g.beginPath();
        g.moveTo(PAD + p[0] + p[2] * o, PAD + p[1] + p[3] * o);
        g.lineTo(PAD + p[0] + p[2] * (o + len), PAD + p[1] + p[3] * (o + len));
        g.stroke();
      }

      if (lit > 0.003 || heat > 0) {
        const e = Math.max(lit, heat);
        const c = heat > 0.02
          ? `255 ${Math.round(mix(196, 246, heat))} ${Math.round(mix(110, 226, heat))}`
          : "246 190 104";
        for (const [lw, al] of [[7, 10 + glow * 9 + heat * 22], [1.6, 88]] as const) {
          g.strokeStyle = `rgb(${isDay ? "164 92 12" : c} / ${isDay && lw > 3 ? al * 0.7 : al}%)`;
          g.lineWidth = lw;
          g.beginPath();
          const m = Math.ceil(e * 220);
          for (let i = 0; i <= m; i += 1) {
            const q = at((Math.min(e, 0.9999) * i) / m);
            if (i) g.lineTo(PAD + q[0] + q[2] * 3, PAD + q[1] + q[3] * 3);
            else g.moveTo(PAD + q[0] + q[2] * 3, PAD + q[1] + q[3] * 3);
          }
          g.stroke();
        }
      }
      g.globalAlpha = 1;
    },
    dispose() {
      ro?.disconnect();
    },
  };
}
