/**
 * 입력창 둘레 계기 눈금(작전 입안)과 제독 소매 금줄(전권 위임) 2D 캔버스 렌더러.
 *
 * 시안 `ring.js`의 기하·파동을 옮겼다. 평소 대화(`talk`)에서는 그리지 않는다.
 * 대기 중에는 멈춘 테두리만 남고, 빛은 타이핑 파동과 요청 처리(`work`) 때만 흐른다.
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

/** 금줄의 [입력창에서 떨어진 거리, 굵기]. 첫 줄이 굵은 띠다. */
const GOLD_BAND = [4, 3.8] as const;
const GOLD_LINES = [GOLD_BAND, [9, 1.2], [12, 1.2]] as const;
const STREAK_LAYERS = 12;

/** 목표값으로 다가가다 충분히 가까우면 딱 붙는다. 붙어야 그리기를 쉴 수 있다. */
const ease = (a: number, b: number, k: number) => (Math.abs(a - b) < 0.002 ? b : mix(a, b, k));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const near = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

export interface ComposerRingController {
  mode: ComposerRingMode;
  work: boolean;
  ready: boolean;
  turn: boolean;
  heat: number;
  setProgress: (value: number) => void;
  pulseKey: () => void;
  pulseSend: () => void;
  pulseMorse: () => void;
  pulseDeed: () => void;
  pulseBlast: () => void;
  /** 한 프레임을 그리고, 다음 프레임도 달라질 것이 있으면 true를 돌려준다. */
  draw: (dt: number, isDay?: boolean) => boolean;
  layout: () => void;
  dispose: () => void;
}

export function createComposerRing(
  host: HTMLElement,
  canvas: HTMLCanvasElement,
  /** 크기가 바뀌어 캔버스가 비워졌을 때 다시 그리게 한다. */
  onLayout: () => void,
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
  let work = false;
  let flow = 0;
  let sweep = 0;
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
    // 나오는 움직임이 줄여 놓은 동안에도 다 나온 크기로 잰다.
    const scale = host.offsetWidth > 0 && b.width > 0 ? b.width / host.offsetWidth : 1;
    w = b.width / scale;
    h = b.height / scale;
    if (w <= 0 || h <= 0) return;
    // 감싸는 면이 캔버스를 품은 상자보다 넓으면 그 면의 모서리로 옮긴다.
    const box = canvas.offsetParent;
    if (box && box !== host && host.contains(box)) {
      const o = box.getBoundingClientRect();
      canvas.style.left = `${(b.left - o.left) / scale - box.clientLeft - PAD}px`;
      canvas.style.top = `${(b.top - o.top) / scale - box.clientTop - PAD}px`;
    } else {
      canvas.style.left = "";
      canvas.style.top = "";
    }
    r = Math.min(26, h / 2);
    dpr = Math.min(typeof window !== "undefined" ? (window.devicePixelRatio || 1) : 1, 2);
    canvas.width = Math.round((w + PAD * 2) * dpr);
    canvas.height = Math.round((h + PAD * 2) * dpr);
    canvas.style.width = `${w + PAD * 2}px`;
    canvas.style.height = `${h + PAD * 2}px`;
    per = Math.max(1, 2 * (w + h - 4 * r) + 2 * Math.PI * r);
    n = Math.max(60, Math.round(per / 60) * 10);
    pts = Array.from({ length: n }, (_, i) => at(i / n));
    onLayout();
  }

  const pushWave = (pos: number, dir: number, amp = 1, speed = 0.42, hot = 0) => {
    if (waves.length < 14) waves.push({ pos, dir, amp, speed, hot, life: 1 });
  };

  function drawGold(ctx: CanvasRenderingContext2D, calm: boolean): void {
    const path = (o: number) => {
      ctx.beginPath();
      ctx.roundRect(PAD - o, PAD - o, w + o * 2, h + o * 2, r + o);
    };
    for (const [o, lw] of GOLD_LINES) {
      const grad = ctx.createLinearGradient(0, PAD - o, 0, PAD + h + o);
      grad.addColorStop(0, "#d8b974");
      grad.addColorStop(0.18, "#98702f");
      grad.addColorStop(0.5, "#654719");
      grad.addColorStop(0.84, "#a57c38");
      grad.addColorStop(1, "#4a3412");
      path(o);
      ctx.strokeStyle = grad;
      ctx.lineWidth = lw;
      ctx.stroke();
      if (o === GOLD_BAND[0]) {
        path(o + lw / 2 - 0.5);
        ctx.strokeStyle = "rgb(255 236 190 / 22%)";
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "lighter";
    // 길이가 다른 점선을 겹쳐 가운데가 밝은 빛줄기를 만든다. 토막을 이어 그리면 이음매가 눈금처럼 번쩍인다.
    const streak = (pos: number, len: number, col: string, amp: number, [o, lw]: readonly [number, number]) => {
      if (amp < 0.01) return;
      const total = per + 2 * Math.PI * o;
      path(o);
      ctx.strokeStyle = `rgb(${col} / ${(amp / STREAK_LAYERS) * 100}%)`;
      ctx.lineWidth = lw;
      for (let i = 0; i < STREAK_LAYERS; i += 1) {
        const inset = Math.asin(Math.sqrt((i + 0.5) / STREAK_LAYERS)) / Math.PI;
        const dash = len * (1 - inset * 2) * total;
        ctx.setLineDash([dash, total - dash]);
        ctx.lineDashOffset = -(pos + len * inset) * total;
        ctx.stroke();
      }
    };
    const s = calm ? 0.12 : sweep;
    streak(s, 0.16, "255 232 178", flow * 0.6, GOLD_BAND);
    streak(s + 0.5, 0.12, "255 226 168", flow * 0.36, GOLD_BAND);
    streak(s + 0.03, 0.14, "255 232 178", flow * 0.55, GOLD_LINES[1]);
    for (const v of waves) streak(v.pos - 0.03, 0.06, "255 246 220", v.life * 0.6, GOLD_BAND);
    ctx.setLineDash([]);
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
    draw(dt: number, isDay = isLightThemeDocument()) {
      if (!g || w <= 0 || h <= 0) return false;
      const calm = isReducedMotionPreferred();
      show = ease(show, mode === "talk" ? 0 : 1, 1 - Math.exp(-dt * 5));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w + PAD * 2, h + PAD * 2);
      if (show < 0.01) return mode !== "talk";

      g.globalAlpha = show;
      lit = ease(lit, want, 1 - Math.exp(-dt * 2.2));
      turn = ease(turn, turnTo, 1 - Math.exp(-dt * 3));
      glow = ease(glow, ready ? 1 : 0, 1 - Math.exp(-dt * 1.5));
      flow = ease(flow, work ? 1 : 0, 1 - Math.exp(-dt * 4));
      sweep = (sweep + dt * flow * (mode === "auto" ? 0.3 : 0.16)) % 1;
      flare = Math.max(0, flare - dt * 0.7);
      morse = Math.max(0, morse - dt);
      blast = Math.max(0, blast - dt * 1.2);
      for (let i = waves.length - 1; i >= 0; i -= 1) {
        const v = waves[i]!;
        v.pos += v.dir * v.speed * dt;
        v.life -= dt * (calm ? 9 : 0.85);
        if (v.life <= 0) waves.splice(i, 1);
      }

      const moving = work || flow > 0 || waves.length > 0 || heat > 0
        || flare > 0 || morse > 0 || blast > 0
        || show !== (mode === "talk" ? 0 : 1) || lit !== want || turn !== turnTo || glow !== (ready ? 1 : 0);

      if (mode === "auto") {
        drawGold(g, calm);
        g.globalAlpha = 1;
        return moving;
      }

      const move = calm ? 0 : 1;
      const breath = glow * 0.5;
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
        if (flow > 0) {
          const k = Math.exp(-(((near(u, sweep * move) * per) / 90) ** 2)) * flow;
          swell += k * 0.55;
          hot += k * 0.5;
        }
        const mine = turn
          * Math.exp(-((((u - 0.74) * per) / Math.max(1, w * 0.36)) ** 2))
          * 0.55;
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
      return moving;
    },
    dispose() {
      ro?.disconnect();
    },
  };
}
