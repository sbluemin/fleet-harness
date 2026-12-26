/**
 * 입력창 둘레 계기 눈금(작전 입안)과 이어진 금색 선(전권 위임) 2D 캔버스 렌더러.
 *
 * 평소 대화(`talk`)에서는 그리지 않는다. 전권 위임은 눈금과 같은 자리를 끊기지 않은 한 줄로 두른다.
 * 대기 중에는 멈춘 테두리만 남고, 빛은 타이핑 파동과 요청 처리(`work`) 때만 흐른다.
 */
import { isLightThemeDocument, isReducedMotionPreferred } from "./ring-theme.js";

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

/** 전권 위임 선이 입력창에서 떨어진 거리와 굵기. */
const LINE_GAP = 7;
const LINE_WIDTH = 1.5;
const STREAK_LAYERS = 12;
/** 빨리 칠 때 선 위의 빛을 이만큼(초) 띄운다. 붙으면 선이 내내 켜진 것처럼 보인다. */
const LINE_KEY_GAP = 0.3;

/** 목표값으로 다가가다 충분히 가까우면 딱 붙는다. 붙어야 그리기를 쉴 수 있다. */
const ease = (a: number, b: number, k: number) => (Math.abs(a - b) < 0.002 ? b : mix(a, b, k));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const step = (a: number, b: number, by: number) => (a < b ? Math.min(b, a + by) : Math.max(b, a - by));
const smooth = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2);
const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const near = (a: number, b: number) => {
  const d = Math.abs(a - b) % 1;
  return Math.min(d, 1 - d);
};

/** 전권 위임 선의 색과 그 위를 지나는 빛의 색. 놓인 화면이 테마와 하늘 시간대에 맞춰 준다. */
export interface ComposerRingTone {
  line: string;
  lit: string;
}

export interface ComposerRingController {
  mode: ComposerRingMode;
  tone: ComposerRingTone;
  work: boolean;
  ready: boolean;
  turn: boolean;
  heat: number;
  setProgress: (value: number) => void;
  pulseKey: () => void;
  pulseSend: () => void;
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
  let flare = 0;
  let flareAt = 0;
  let blast = 0;
  let dpr = 1;
  let tone: ComposerRingTone = { line: "transparent", lit: "transparent" };
  // 전권 위임 선. grow는 그어진 만큼, join은 눈금(0)이 선(1)으로 이어진 만큼이다.
  let grow = 0;
  let growTo = 0;
  let join = 1;
  let joinTo = 1;
  let deed = 0;
  let sinceKey = LINE_KEY_GAP;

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

  const outline = (ctx: CanvasRenderingContext2D) => {
    ctx.beginPath();
    ctx.roundRect(PAD - LINE_GAP, PAD - LINE_GAP, w + LINE_GAP * 2, h + LINE_GAP * 2, r + LINE_GAP);
  };
  /** 선 둘레의 `from`에서 `len`만큼만 그린다. 둘 다 한 바퀴를 1로 센다. */
  const dashAt = (ctx: CanvasRenderingContext2D, from: number, len: number) => {
    const total = per + 2 * Math.PI * LINE_GAP;
    ctx.setLineDash([len * total, (1 - len) * total]);
    ctx.lineDashOffset = -from * total;
  };

  const pushWave = (pos: number, dir: number, amp = 1, speed = 0.42, hot = 0) => {
    if (waves.length < 14) waves.push({ pos, dir, amp, speed, hot, life: 1 });
  };

  /** 눈금이 누워 이웃과 이어진다. t=0이면 멈춘 눈금과 같고 t=1이면 한 줄이다. */
  function drawJoining(ctx: CanvasRenderingContext2D, t: number, isDay: boolean): void {
    const e = smooth(t);
    const angle = (e * Math.PI) / 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let i = 0; i < n; i += 1) {
      const p = pts[i]!;
      const major = i % 10 === 0;
      const tick = 3.2 + (major ? 3.5 : 0);
      const half = mix(tick, (per / n) * 1.12, e) / 2;
      const o = mix(6 + tick / 2, LINE_GAP, e);
      const x = PAD + p[0] + p[2] * o;
      const y = PAD + p[1] + p[3] * o;
      const dx = (p[2] * c - p[3] * s) * half;
      const dy = (p[3] * c + p[2] * s) * half;
      const alpha = 0.17 + (major ? 0.1 : 0);
      ctx.lineWidth = mix(major ? 1.7 : 1.15, LINE_WIDTH, e);
      ctx.beginPath();
      ctx.moveTo(x - dx, y - dy);
      ctx.lineTo(x + dx, y + dy);
      ctx.globalAlpha = show * (1 - e);
      ctx.strokeStyle = isDay ? `rgb(40 56 68 / ${alpha * 210}%)` : `rgb(186 200 201 / ${alpha * 100}%)`;
      ctx.stroke();
      ctx.globalAlpha = show * e;
      ctx.strokeStyle = tone.line;
      ctx.stroke();
    }
  }

  function drawLine(ctx: CanvasRenderingContext2D, calm: boolean): void {
    // 탭이 놓인 위쪽 가운데에서 양쪽으로 그어져 아래에서 만난다.
    const half = (1 - (1 - grow) ** 3) / 2;
    const top = (w / 2 - r) / (per + 2 * Math.PI * LINE_GAP);
    ctx.lineWidth = LINE_WIDTH;
    ctx.strokeStyle = tone.line;
    ctx.globalAlpha = 1;
    outline(ctx);
    if (half < 0.5) dashAt(ctx, top - half, half * 2);
    ctx.stroke();

    // 길이가 다른 점선을 겹쳐 이음매 없이 끝을 흐린다. 토막을 이어 그리면 이음매가 눈금처럼 번쩍인다.
    ctx.strokeStyle = tone.lit;
    const streak = (pos: number, len: number, amp: number, width: number, tail = false) => {
      if (amp < 0.01) return;
      ctx.lineWidth = width;
      ctx.globalAlpha = Math.min(1, amp) * 2 / STREAK_LAYERS;
      for (let i = 0; i < STREAK_LAYERS; i += 1) {
        const k = tail ? (i + 1) / STREAK_LAYERS : 1 - (2 * Math.asin(Math.sqrt((i + 0.5) / STREAK_LAYERS))) / Math.PI;
        const dash = len * k;
        dashAt(ctx, tail ? pos - dash : pos - dash / 2, dash);
        ctx.stroke();
      }
    };
    if (grow === 1) {
      if (!calm) streak(sweep, 0.16, flow * 0.5, LINE_WIDTH, true);
      for (const v of waves) {
        const amp = v.life * Math.min(1, v.amp);
        streak(v.pos, 0.075, amp * 0.22, 5);
        streak(v.pos, 0.055, amp * 0.8, 2.2);
      }
      if (deed > 0) {
        if (calm) {
          ctx.setLineDash([]);
          ctx.globalAlpha = deed;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        } else {
          const t = 1 - deed;
          // 보내기 쪽 아래 모서리에서 나가 한 바퀴 돌고 온다.
          const sendAt = (w + h - 4 * r + Math.PI * r * 0.75) / per;
          streak(sendAt + 1 - deed ** 3, 0.2 * Math.sqrt(Math.sin(Math.PI * Math.min(1, t * 1.4 + 0.12)) || 0), deed * 2.2, 2.6, true);
        }
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(layout) : null;
  ro?.observe(host);
  layout();

  return {
    get mode() {
      return mode;
    },
    set mode(m: ComposerRingMode) {
      if (m === mode) return;
      const from = mode;
      mode = m;
      if (m === "auto") {
        // 눈금이 서 있던 자리에서는 눈금을 눕혀 잇고, 아니면 처음부터 긋는다.
        if (grow === 0) {
          join = from === "plan" && show > 0 ? 0 : 1;
          grow = 1 - join;
        }
        growTo = 1;
        joinTo = 1;
      } else if (from === "auto") {
        waves.length = 0;
        deed = 0;
        if (m === "plan") {
          joinTo = 0;
          grow = growTo = 1;
        } else {
          growTo = 0;
          joinTo = 1;
        }
      }
    },
    get tone() {
      return tone;
    },
    set tone(v: ComposerRingTone) {
      tone = v;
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
      if (mode === "auto") {
        if (sinceKey < LINE_KEY_GAP && waves.length > 0) return;
        sinceKey = 0;
      }
      const p = 0.5 + ((w * 0.92 + h) / per) * 0.5;
      pushWave(p, 1, 0.75);
      pushWave(p, -1, 0.75);
    },
    pulseSend() {
      pushWave(0.74, 1, 1.5, 0.9, 1);
      pushWave(0.74, -1, 1.5, 0.9, 1);
    },
    pulseDeed() {
      if (mode === "auto") deed = 1;
    },
    pulseBlast() {
      blast = 1;
    },
    layout,
    draw(dt: number, isDay = isLightThemeDocument()) {
      if (!g || w <= 0 || h <= 0) return false;
      const calm = isReducedMotionPreferred();
      sinceKey += dt;
      const lining = grow > 0 || mode === "auto";
      grow = calm ? growTo : step(grow, growTo, dt / (growTo ? 0.52 : 0.24));
      join = calm ? joinTo : step(join, joinTo, dt / 0.46);
      // 다 누웠던 눈금이 다시 서면 그 자리를 작전 입안의 눈금에 넘긴다.
      if (join === 0 && joinTo === 0) {
        grow = growTo = 0;
        join = joinTo = 1;
      } else if (lining && join === 1) show = growTo; // 선을 거둔 자리에 눈금이 비치지 않게 함께 끈다.
      else show = ease(show, mode === "talk" ? 0 : 1, 1 - Math.exp(-dt * 5));
      const lined = grow > 0 || mode === "auto";
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w + PAD * 2, h + PAD * 2);
      if (show < 0.01 && !lined) return mode !== "talk";

      g.globalAlpha = show;
      lit = ease(lit, want, 1 - Math.exp(-dt * 2.2));
      turn = ease(turn, turnTo, 1 - Math.exp(-dt * 3));
      glow = ease(glow, ready ? 1 : 0, 1 - Math.exp(-dt * 1.5));
      flow = ease(flow, work ? 1 : 0, 1 - Math.exp(-dt * 4));
      sweep = (sweep + dt * flow * (mode === "auto" ? 0.22 : 0.16)) % 1;
      flare = Math.max(0, flare - dt * 0.7);
      blast = Math.max(0, blast - dt * 1.2);
      deed = Math.max(0, deed - dt / 1.15);
      for (let i = waves.length - 1; i >= 0; i -= 1) {
        const v = waves[i]!;
        v.pos += v.dir * v.speed * dt;
        v.life -= dt * (calm ? 9 : 0.85);
        if (v.life <= 0) waves.splice(i, 1);
      }

      const moving = work || flow > 0 || waves.length > 0 || heat > 0
        || flare > 0 || blast > 0 || deed > 0 || grow !== growTo || join !== joinTo
        || show !== (mode === "talk" ? 0 : 1) || lit !== want || turn !== turnTo || glow !== (ready ? 1 : 0);

      if (lined) {
        if (join < 1) drawJoining(g, join, isDay);
        else if (grow > 0) drawLine(g, calm);
        g.globalAlpha = 1;
        return moving;
      }

      const move = calm ? 0 : 1;
      const breath = glow * 0.5;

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
        const jit = heat * (0.4 + Math.random() * 0.6) * move;
        const len = 3.2 + (major ? 3.5 : 0) + on * 2.2 + swell * 9 + breath * on * 2 + jit * 9 + mine * 3 + blast * 16;
        const al = clamp(0.17 + (major ? 0.1 : 0) + on * 0.68 + swell * 0.55 + mine * 0.42 + heat * 0.5, 0, 1);
        const H = clamp(hot + heat * 1.1 + fl, 0, 1);
        const cool = (1 - on) * (1 - H) * 0.85;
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
