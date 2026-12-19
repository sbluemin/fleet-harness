/**
 * Lightweight zero-dependency 2D Canvas renderer for The World's wormhole
 * loading splash, single circular scene reveal, immediate-return edge clearing,
 * and escape collapse veil.
 *
 * Keeps the entire transition in a single GPU texture capped at ~1M pixels
 * (~4 MB, crisp 1:1 on 1280×800 and high-clarity on portrait viewports) instead
 * of promoting large CSS/SVG layers with will-change + scale.
 */

export type WormholeCanvasMode = "loading" | "reveal" | "dive" | "resume-dive" | "escape";

export interface WormholeCanvasDynamicState {
  readonly mode: WormholeCanvasMode;
  readonly progress?: number | undefined;
}

export interface WormholeCanvasOptions {
  readonly mode: WormholeCanvasMode;
  readonly reducedMotion?: boolean;
  /** Optional live state reader so loading → reveal transitions seamlessly in one canvas without flicker. */
  readonly getState?: (() => WormholeCanvasDynamicState) | undefined;
}

const MAX_CANVAS_DIM = 1440;
const MAX_CANVAS_PIXELS = 1280 * 800;

const DIVE_DURATION_MS = 1060;
const REVEAL_DURATION_MS = 440;
const RESUME_DIVE_DURATION_MS = 320;
const REDUCED_REVEAL_DURATION_MS = 160;
const ESCAPE_DURATION_MS = 800;

const LOADING_OUTER_SPIN_MS = 6400;
const LOADING_INNER_SPIN_MS = 3800;
const LOADING_STREAK_PERIOD_MS = 1700;
const LOADING_RING_PERIOD_MS = 2100;
const LOADING_RING_COUNT = 6;

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;

// Starlight palette matching The World's cerulean / indigo / teal / amber tokens.
const COL_CERULEAN = "91, 168, 240";
const COL_INDIGO = "133, 128, 240";
const COL_TEAL = "76, 199, 184";
const COL_AMBER = "244, 185, 66";
const COL_STARLIGHT = "248, 246, 255";
const COL_WARM_WHITE = "255, 250, 236";

interface StreakRay {
  readonly cos: number;
  readonly sin: number;
  readonly innerRatio: number;
  readonly outerRatio: number;
  readonly warm: boolean;
}

const STREAK_RAYS: readonly StreakRay[] = Array.from({ length: 16 }, (_, idx) => {
  const rad = idx * 22.5 * DEG_TO_RAD;
  return {
    cos: Math.cos(rad),
    sin: Math.sin(rad),
    innerRatio: idx % 2 === 0 ? 0.2 : 0.29,
    outerRatio: idx % 2 === 0 ? 0.94 : 0.83,
    warm: idx % 3 === 0,
  };
});

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutExpoish(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function easeInOutQuad(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}

function easeInQuad(t: number): number {
  const x = clamp01(t);
  return x * x;
}

function resolveCanvasSize(canvas: HTMLCanvasElement): { width: number; height: number } {
  const cw = canvas.clientWidth || 1280;
  const ch = canvas.clientHeight || 800;
  const dimScale = Math.min(1, MAX_CANVAS_DIM / Math.max(cw, ch));
  const areaScale = Math.min(1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cw * ch)));
  const scale = Math.min(dimScale, areaScale);
  return {
    width: Math.max(1, Math.min(MAX_CANVAS_DIM, Math.round(cw * scale))),
    height: Math.max(1, Math.min(MAX_CANVAS_DIM, Math.round(ch * scale))),
  };
}

function prefersReducedMotion(explicit?: boolean): boolean {
  if (explicit) return true;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

function drawNebulaBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cx: number,
  cy: number,
  alpha: number,
  solidBase: boolean,
): void {
  if (solidBase) {
    ctx.fillStyle = "#0d111a";
    ctx.fillRect(0, 0, w, h);
  }
  if (alpha <= 0.004) return;

  const radius = Math.hypot(w * 0.55, h * 0.62);
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0, `rgba(48, 50, 96, ${(0.88 * alpha).toFixed(3)})`);
  grad.addColorStop(0.4, `rgba(22, 34, 58, ${(0.86 * alpha).toFixed(3)})`);
  grad.addColorStop(1, `rgba(11, 15, 24, ${(0.96 * alpha).toFixed(3)})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

interface VortexSector {
  readonly startDeg: number;
  readonly endDeg: number;
  readonly color: string;
  readonly alpha: number;
}

const OUTER_LOADING_SECTORS: readonly VortexSector[] = [
  { startDeg: 0, endDeg: 14, color: COL_CERULEAN, alpha: 0.34 },
  { startDeg: 34, endDeg: 48, color: COL_INDIGO, alpha: 0.42 },
  { startDeg: 66, endDeg: 76, color: COL_AMBER, alpha: 0.22 },
];

const INNER_LOADING_SECTORS: readonly VortexSector[] = [
  { startDeg: 0, endDeg: 10, color: COL_TEAL, alpha: 0.38 },
  { startDeg: 28, endDeg: 38, color: COL_AMBER, alpha: 0.3 },
];

const OUTER_WARP_SECTORS: readonly VortexSector[] = [
  { startDeg: 0, endDeg: 14, color: COL_CERULEAN, alpha: 0.56 },
  { startDeg: 32, endDeg: 46, color: COL_INDIGO, alpha: 0.54 },
];

const INNER_WARP_SECTORS: readonly VortexSector[] = [
  { startDeg: 0, endDeg: 10, color: COL_TEAL, alpha: 0.48 },
  { startDeg: 28, endDeg: 38, color: COL_AMBER, alpha: 0.44 },
];

function drawVortex(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerRadius: number,
  rotationRad: number,
  opacity: number,
  repeatDeg: number,
  sectors: readonly VortexSector[],
): void {
  if (opacity <= 0.004 || outerRadius <= 2) return;

  const innerRadius = outerRadius * 0.08;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);

  for (let base = 0; base < 360; base += repeatDeg) {
    for (let i = 0; i < sectors.length; i += 1) {
      const s = sectors[i]!;
      const a0 = (base + s.startDeg) * DEG_TO_RAD;
      const a1 = (base + s.endDeg) * DEG_TO_RAD;
      const grad = ctx.createRadialGradient(0, 0, innerRadius, 0, 0, outerRadius);
      const peakAlpha = (s.alpha * opacity).toFixed(3);
      const midAlpha = (s.alpha * opacity * 0.48).toFixed(3);
      grad.addColorStop(0, `rgba(${s.color}, 0)`);
      grad.addColorStop(0.24, `rgba(${s.color}, ${peakAlpha})`);
      grad.addColorStop(0.62, `rgba(${s.color}, ${midAlpha})`);
      grad.addColorStop(1, `rgba(${s.color}, 0)`);

      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, outerRadius, a0, a1);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawStreaks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  rotationRad: number,
  opacity: number,
  lineWidthScale: number,
): void {
  if (opacity <= 0.004 || radius <= 2) return;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rotationRad);
  ctx.lineCap = "round";

  for (let i = 0; i < STREAK_RAYS.length; i += 1) {
    const ray = STREAK_RAYS[i]!;
    const r0 = radius * ray.innerRatio;
    const r1 = radius * ray.outerRatio;
    ctx.beginPath();
    ctx.moveTo(ray.cos * r0, ray.sin * r0);
    ctx.lineTo(ray.cos * r1, ray.sin * r1);
    if (ray.warm) {
      ctx.strokeStyle = `rgba(${COL_AMBER}, ${(0.76 * opacity).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, 1.45 * lineWidthScale);
    } else {
      ctx.strokeStyle = `rgba(${COL_CERULEAN}, ${(0.66 * opacity).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.7, 1.15 * lineWidthScale);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  opacity: number,
  rgb: string,
  lineWidth: number,
): void {
  if (opacity <= 0.004 || radius <= 1) return;

  // Soft outer aura ring (avoids expensive ctx.shadowBlur on every frame).
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TWO_PI);
  ctx.strokeStyle = `rgba(${rgb}, ${(0.22 * opacity).toFixed(3)})`;
  ctx.lineWidth = lineWidth * 4.2;
  ctx.stroke();

  // Crisp core ring.
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TWO_PI);
  ctx.strokeStyle = `rgba(${rgb}, ${(0.82 * opacity).toFixed(3)})`;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function drawFlash(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  opacity: number,
): void {
  if (opacity <= 0.004 || radius <= 2) return;

  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  grad.addColorStop(0, `rgba(${COL_WARM_WHITE}, ${(0.96 * opacity).toFixed(3)})`);
  grad.addColorStop(0.42, `rgba(${COL_CERULEAN}, ${(0.56 * opacity).toFixed(3)})`);
  grad.addColorStop(0.74, `rgba(${COL_STARLIGHT}, 0)`);
  grad.addColorStop(1, "rgba(0, 0, 0, 0)");

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, TWO_PI);
  ctx.fill();
}

function renderLoadingFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsedMs: number,
  reduced: boolean,
): void {
  const cx = w * 0.5;
  const cy = h * 0.46;
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);

  drawNebulaBackdrop(ctx, w, h, cx, cy, 1, true);

  if (reduced) {
    drawVortex(ctx, cx, cy, maxDim * 0.52, 0, 0.52, 90, OUTER_LOADING_SECTORS);
    drawVortex(ctx, cx, cy, maxDim * 0.36, 20 * DEG_TO_RAD, 0.44, 60, INNER_LOADING_SECTORS);
    drawStreaks(ctx, cx, cy, maxDim * 0.34, 0, 0.25, 1);
    drawRing(ctx, cx, cy, minDim * 0.21, 0.24, COL_CERULEAN, 1.1);
    drawRing(ctx, cx, cy, minDim * 0.32, 0.18, COL_AMBER, 1.0);
    return;
  }

  // Dual counter-rotating vortexes.
  const outerPhase = (elapsedMs % LOADING_OUTER_SPIN_MS) / LOADING_OUTER_SPIN_MS;
  const outerScale = 1 + 0.06 * Math.sin(outerPhase * Math.PI);
  drawVortex(ctx, cx, cy, maxDim * 0.54 * outerScale, outerPhase * TWO_PI, 0.72, 90, OUTER_LOADING_SECTORS);

  const innerPhase = (elapsedMs % LOADING_INNER_SPIN_MS) / LOADING_INNER_SPIN_MS;
  const innerScale = 1.04 - 0.08 * Math.sin(innerPhase * Math.PI);
  drawVortex(
    ctx,
    cx,
    cy,
    maxDim * 0.38 * innerScale,
    (1 - innerPhase) * TWO_PI + 20 * DEG_TO_RAD,
    0.68,
    60,
    INNER_LOADING_SECTORS,
  );

  // Two staggered starlight streak waves.
  for (let wave = 0; wave < 2; wave += 1) {
    const phase = ((elapsedMs + wave * (LOADING_STREAK_PERIOD_MS * 0.5)) % LOADING_STREAK_PERIOD_MS) / LOADING_STREAK_PERIOD_MS;
    const eased = easeInQuad(phase);
    const scale = lerp(0.18, 2.45, eased);
    const rot = lerp(0, 14 * DEG_TO_RAD, eased);
    const alpha = phase < 0.25 ? (phase / 0.25) * 0.85 : ((1 - phase) / 0.75) * 0.85;
    drawStreaks(ctx, cx, cy, maxDim * 0.22 * scale, rot, alpha, 0.85 + eased * 0.45);
  }

  // Six staggered expanding tunnel rings.
  const ringBaseRadius = minDim * 0.26;
  for (let i = 0; i < LOADING_RING_COUNT; i += 1) {
    const offsetMs = (i / LOADING_RING_COUNT) * LOADING_RING_PERIOD_MS;
    const phase = ((elapsedMs + offsetMs) % LOADING_RING_PERIOD_MS) / LOADING_RING_PERIOD_MS;
    const eased = easeInQuad(phase);
    const scale = lerp(0.06, 2.85, eased);
    let alpha = 0;
    if (phase < 0.18) {
      alpha = (phase / 0.18) * 0.92;
    } else if (phase < 0.72) {
      alpha = lerp(0.92, 0.72, (phase - 0.18) / 0.54);
    } else {
      alpha = lerp(0.72, 0, (phase - 0.72) / 0.28);
    }
    const rgb = i % 2 === 1 ? COL_AMBER : COL_CERULEAN;
    drawRing(ctx, cx, cy, ringBaseRadius * scale, alpha, rgb, 1.15);
  }
}

function renderRevealFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  loadingElapsedMs: number,
  revealElapsedMs: number,
  reduced: boolean,
): boolean {
  const durationMs = reduced ? REDUCED_REVEAL_DURATION_MS : REVEAL_DURATION_MS;
  const t = clamp01(revealElapsedMs / durationMs);
  if (t >= 1) {
    ctx.clearRect(0, 0, w, h);
    return true;
  }

  const cx = w * 0.5;
  const cy = h * 0.46;
  const maxCornerRadius = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));

  if (reduced) {
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.globalAlpha = 1 - t;
    renderLoadingFrame(ctx, w, h, loadingElapsedMs, true);
    ctx.restore();
    return false;
  }

  // Keep the exact opaque wormhole backdrop from loading, then open a single crisp
  // circular aperture from the center outward so the ready 3D scene is revealed once.
  renderLoadingFrame(ctx, w, h, loadingElapsedMs, false);

  const ease = easeOutExpoish(t);
  const outerRadius = lerp(24, maxCornerRadius * 1.18, ease);
  const clearInner = Math.max(0, outerRadius * 0.78);

  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  const cutGrad = ctx.createRadialGradient(cx, cy, clearInner, cx, cy, outerRadius);
  cutGrad.addColorStop(0, "rgba(0, 0, 0, 1)");
  cutGrad.addColorStop(0.75, "rgba(0, 0, 0, 0.92)");
  cutGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = cutGrad;
  ctx.beginPath();
  ctx.arc(cx, cy, outerRadius, 0, TWO_PI);
  ctx.fill();
  ctx.restore();

  // Single luminous rim along the parting circular edge; never flashes over the revealed center.
  const rimAlpha = (1 - t) * 0.88;
  const lineScale = Math.max(1, Math.min(w, h) / 640);
  drawRing(ctx, cx, cy, outerRadius * 0.92, rimAlpha, COL_CERULEAN, 1.8 * lineScale);
  drawRing(ctx, cx, cy, outerRadius * 0.96, rimAlpha * 0.52, COL_AMBER, 1.1 * lineScale);

  return false;
}

function renderResumeEdgeClearFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsedMs: number,
  reduced: boolean,
): boolean {
  const durationMs = reduced ? REDUCED_REVEAL_DURATION_MS : RESUME_DIVE_DURATION_MS;
  const t = clamp01(elapsedMs / durationMs);
  ctx.clearRect(0, 0, w, h);
  if (t >= 1) return true;

  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.min(w, h);
  const maxCornerRadius = Math.hypot(cx, cy);
  const ease = easeOutExpoish(t);
  const fade = 1 - ease;

  // Immediate return: keep the center 100% sharp and unobstructed from frame 0,
  // sweeping only a crisp perimeter veil outward past the screen corners.
  const clearRadius = reduced
    ? minDim * 0.56
    : lerp(minDim * 0.44, maxCornerRadius * 1.16, ease);
  const edgeOuterRadius = Math.max(clearRadius + minDim * 0.28, maxCornerRadius * 1.08);
  const edgeAlpha = (reduced ? 0.34 : 0.72) * fade;

  if (edgeAlpha > 0.004) {
    const grad = ctx.createRadialGradient(cx, cy, clearRadius, cx, cy, edgeOuterRadius);
    grad.addColorStop(0, "rgba(11, 15, 24, 0)");
    grad.addColorStop(0.45, `rgba(18, 28, 48, ${(edgeAlpha * 0.65).toFixed(3)})`);
    grad.addColorStop(1, `rgba(11, 15, 24, ${edgeAlpha.toFixed(3)})`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  if (!reduced) {
    const lineScale = Math.max(1, minDim / 640);
    drawRing(ctx, cx, cy, clearRadius, fade * 0.58, COL_CERULEAN, 1.5 * lineScale);
    drawRing(ctx, cx, cy, clearRadius * 1.03, fade * 0.32, COL_AMBER, 1.0 * lineScale);
  }

  return false;
}

function renderDiveFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsedMs: number,
  durationMs: number,
  reduced: boolean,
): boolean {
  ctx.clearRect(0, 0, w, h);
  if (reduced) {
    // Reduced motion: render one subtle static frame and stop.
    drawNebulaBackdrop(ctx, w, h, w * 0.5, h * 0.48, 0.22, false);
    return true;
  }

  const cx = w * 0.5;
  const cy = h * 0.48;
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);
  const timeScale = durationMs / DIVE_DURATION_MS;
  const overallT = clamp01(elapsedMs / durationMs);

  // Radial-gradient backdrop fadeout: 1 -> 0.9 (@36%) -> 0 (@100%).
  const veilAlpha = overallT < 0.36
    ? lerp(1, 0.9, overallT / 0.36)
    : lerp(0.9, 0, easeOutExpoish((overallT - 0.36) / 0.64));
  drawNebulaBackdrop(ctx, w, h, cx, cy, veilAlpha, false);

  // Outer vortex burst (980ms).
  const outerT = clamp01(elapsedMs / (980 * timeScale));
  const outerEase = easeOutExpoish(outerT);
  drawVortex(
    ctx,
    cx,
    cy,
    maxDim * 0.38 * lerp(0.28, 2.45, outerEase),
    lerp(0, 115 * DEG_TO_RAD, outerEase) + 10 * DEG_TO_RAD,
    lerp(0.96, 0, outerEase),
    60,
    OUTER_WARP_SECTORS,
  );

  // Inner vortex counter-burst (900ms).
  const innerT = clamp01(elapsedMs / (900 * timeScale));
  const innerEase = easeOutExpoish(innerT);
  drawVortex(
    ctx,
    cx,
    cy,
    maxDim * 0.28 * lerp(0.22, 2.3, innerEase),
    lerp(95 * DEG_TO_RAD, 0, innerEase) + 24 * DEG_TO_RAD,
    lerp(0.9, 0, innerEase),
    60,
    INNER_WARP_SECTORS,
  );

  // Starlight streaks burst (860ms).
  const streakT = clamp01(elapsedMs / (860 * timeScale));
  const streakEase = easeOutExpoish(streakT);
  const streakAlpha = streakT < 0.4
    ? lerp(0.96, 0.84, streakT / 0.4)
    : lerp(0.84, 0, (streakT - 0.4) / 0.6);
  drawStreaks(
    ctx,
    cx,
    cy,
    maxDim * 0.28 * lerp(0.16, 2.5, streakEase),
    lerp(0, 18 * DEG_TO_RAD, streakEase),
    streakAlpha,
    1.25,
  );

  // Three staggered expanding rings (primary / secondary / tertiary).
  const ringConfigs = [
    { delay: 0, dur: 820, rgb: COL_CERULEAN, width: 1.8 },
    { delay: 80, dur: 940, rgb: COL_AMBER, width: 1.7 },
    { delay: 160, dur: 1040, rgb: COL_TEAL, width: 1.2 },
  ] as const;
  const ringBase = minDim * 0.27;
  for (let i = 0; i < ringConfigs.length; i += 1) {
    const cfg = ringConfigs[i]!;
    const localMs = elapsedMs - cfg.delay * timeScale;
    if (localMs <= 0) continue;
    const rt = clamp01(localMs / (cfg.dur * timeScale));
    const re = easeOutExpoish(rt);
    const rAlpha = rt < 0.38
      ? lerp(0.98, 0.92, rt / 0.38)
      : lerp(0.92, 0, (rt - 0.38) / 0.62);
    drawRing(ctx, cx, cy, ringBase * lerp(0.08, 3.2, re), rAlpha, cfg.rgb, cfg.width);
  }

  // Central flash burst (780ms).
  const flashT = clamp01(elapsedMs / (780 * timeScale));
  let flashScale: number;
  let flashAlpha: number;
  if (flashT < 0.26) {
    const p = flashT / 0.26;
    flashScale = lerp(0.26, 1.22, easeOutExpoish(p));
    flashAlpha = lerp(0.95, 0.98, p);
  } else {
    const p = (flashT - 0.26) / 0.74;
    flashScale = lerp(1.22, 2.9, easeOutExpoish(p));
    flashAlpha = lerp(0.98, 0, easeOutExpoish(p));
  }
  drawFlash(ctx, cx, cy, minDim * 0.3 * flashScale, flashAlpha);

  return overallT >= 1;
}

function renderEscapeFrame(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  elapsedMs: number,
  reduced: boolean,
): boolean {
  ctx.clearRect(0, 0, w, h);
  if (reduced) {
    drawNebulaBackdrop(ctx, w, h, w * 0.5, h * 0.48, 0.35, false);
    return true;
  }

  const cx = w * 0.5;
  const cy = h * 0.48;
  const maxDim = Math.max(w, h);
  const minDim = Math.min(w, h);
  const overallT = clamp01(elapsedMs / ESCAPE_DURATION_MS);

  // Radial-gradient backdrop convergence: 0 -> 0.92 (@55%) -> 1 (@100%).
  const veilAlpha = overallT < 0.55
    ? lerp(0, 0.92, easeInOutQuad(overallT / 0.55))
    : lerp(0.92, 1, (overallT - 0.55) / 0.45);
  drawNebulaBackdrop(ctx, w, h, cx, cy, veilAlpha, false);

  // Outer vortex reverse collapse (780ms).
  const vortexT = clamp01(elapsedMs / 780);
  const vortexEase = easeInOutQuad(vortexT);
  drawVortex(
    ctx,
    cx,
    cy,
    maxDim * 0.38 * lerp(2.15, 0.32, vortexEase),
    lerp(90 * DEG_TO_RAD, 0, vortexEase) + 10 * DEG_TO_RAD,
    lerp(0, 0.92, vortexEase),
    60,
    OUTER_WARP_SECTORS,
  );

  // Starlight streaks reverse collapse (760ms).
  const streakT = clamp01(elapsedMs / 760);
  const streakEase = easeInOutQuad(streakT);
  const streakAlpha = streakT < 0.65
    ? lerp(0, 0.8, streakT / 0.65)
    : lerp(0.8, 0.9, (streakT - 0.65) / 0.35);
  drawStreaks(
    ctx,
    cx,
    cy,
    maxDim * 0.28 * lerp(2.3, 0.2, streakEase),
    lerp(16 * DEG_TO_RAD, 0, streakEase),
    streakAlpha,
    1.2,
  );

  // Two staggered collapsing rings (primary & secondary).
  const ringConfigs = [
    { delay: 0, dur: 760, rgb: COL_CERULEAN, width: 1.8 },
    { delay: 90, dur: 710, rgb: COL_AMBER, width: 1.6 },
  ] as const;
  const ringBase = minDim * 0.27;
  for (let i = 0; i < ringConfigs.length; i += 1) {
    const cfg = ringConfigs[i]!;
    const localMs = elapsedMs - cfg.delay;
    if (localMs <= 0) continue;
    const rt = clamp01(localMs / cfg.dur);
    const re = easeInOutQuad(rt);
    const rAlpha = rt < 0.5
      ? lerp(0, 0.88, rt / 0.5)
      : lerp(0.88, 0.96, (rt - 0.5) / 0.5);
    drawRing(ctx, cx, cy, ringBase * lerp(2.6, 0.12, re), rAlpha, cfg.rgb, cfg.width);
  }

  return overallT >= 1;
}

/**
 * Mounts the wormhole/warp 2D canvas animation on `canvas` and returns a
 * cleanup function that cancels rAF and immediately releases the GPU backing
 * store (`canvas.width = 0; canvas.height = 0`).
 */
export function startWormholeCanvas(
  canvas: HTMLCanvasElement,
  options: WormholeCanvasOptions,
): () => void {
  const reduced = prefersReducedMotion(options.reducedMotion);
  let disposed = false;
  let rafId = 0;

  let width = 0;
  let height = 0;
  const syncSize = () => {
    const next = resolveCanvasSize(canvas);
    if (next.width !== width || next.height !== height) {
      width = next.width;
      height = next.height;
      canvas.width = width;
      canvas.height = height;
    }
  };

  syncSize();
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return () => {
      canvas.width = 0;
      canvas.height = 0;
    };
  }

  const startMs = typeof performance !== "undefined" ? performance.now() : Date.now();
  let revealStartMs: number | null = null;
  let lastDynamicMode: WormholeCanvasMode = options.getState?.().mode ?? options.mode;
  let drewReducedLoading = false;

  const drawFrame = (nowMs: number): boolean => {
    const dynamic = options.getState?.();
    const activeMode = dynamic?.mode ?? options.mode;
    if (activeMode !== lastDynamicMode) {
      if (activeMode === "reveal" && revealStartMs === null) {
        revealStartMs = nowMs;
      }
      drewReducedLoading = false;
      lastDynamicMode = activeMode;
    }
    const elapsedMs = Math.max(0, nowMs - startMs);
    if (activeMode === "loading") {
      if (!reduced || !drewReducedLoading) {
        renderLoadingFrame(ctx, width, height, elapsedMs, reduced);
        if (reduced) drewReducedLoading = true;
      }
      // Keep listening when a dynamic getState() can transition loading → reveal.
      return reduced && !options.getState;
    }
    if (activeMode === "reveal") {
      if (revealStartMs === null) revealStartMs = startMs;
      return renderRevealFrame(ctx, width, height, elapsedMs, Math.max(0, nowMs - revealStartMs), reduced);
    }
    if (activeMode === "resume-dive") {
      return renderResumeEdgeClearFrame(ctx, width, height, elapsedMs, reduced);
    }
    if (activeMode === "escape") {
      return renderEscapeFrame(ctx, width, height, elapsedMs, reduced);
    }
    return renderDiveFrame(ctx, width, height, elapsedMs, DIVE_DURATION_MS, reduced);
  };

  const handleResize = () => {
    if (disposed) return;
    syncSize();
    drewReducedLoading = false;
    const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
    drawFrame(nowMs);
  };

  if (typeof window !== "undefined") {
    window.addEventListener("resize", handleResize);
  }

  const finishedImmediately = drawFrame(startMs);

  if (!finishedImmediately && typeof requestAnimationFrame === "function") {
    const tick = (nowMs: number) => {
      if (disposed) return;
      const done = drawFrame(nowMs);
      if (!done && !disposed) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  return () => {
    disposed = true;
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("resize", handleResize);
    }
    canvas.width = 0;
    canvas.height = 0;
  };
}
