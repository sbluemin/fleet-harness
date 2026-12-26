/**
 * 유적의 숲 비석 문양 공명음(Web Audio API 프로시저럴 합성).
 *
 * 외부 오디오 파일 없이 각 비석(0..5)에 D 펜타토닉 석종 음정을 배정해
 * 조각을 모을수록 이야기가 하나의 선율로 이어지는 감각을 준다.
 */

const STELE_FREQUENCIES_HZ = [293.66, 329.63, 392.0, 440.0, 493.88, 587.33] as const;

export interface SteleAudioOptions {
  readonly audioCtx?: AudioContext | null | undefined;
  readonly destination?: AudioNode | null | undefined;
  readonly muted?: boolean | undefined;
}

let fallbackAudioCtx: AudioContext | null = null;

function resolveAudioOutput(options?: SteleAudioOptions): {
  readonly ctx: AudioContext;
  readonly out: AudioNode;
} | null {
  if (options?.muted) return null;
  if (options?.audioCtx) {
    if (options.audioCtx.state === "closed") return null;
    if (options.audioCtx.state === "suspended") {
      void options.audioCtx.resume().catch(() => {});
    }
    if (options.audioCtx.state !== "running") return null;
    return { ctx: options.audioCtx, out: options.destination ?? options.audioCtx.destination };
  }
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    if (!fallbackAudioCtx) fallbackAudioCtx = new Ctx();
    if (fallbackAudioCtx.state === "suspended") {
      void fallbackAudioCtx.resume().catch(() => {});
    }
    if (fallbackAudioCtx.state !== "running") return null;
    return { ctx: fallbackAudioCtx, out: fallbackAudioCtx.destination };
  } catch {
    return null;
  }
}

function playStoneTone(
  ctx: AudioContext,
  out: AudioNode,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = "triangle",
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(3600, freq * 4.2), now);
  filter.frequency.exponentialRampToValueAtTime(Math.max(400, freq * 1.6), now + duration);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(gainPeak, now + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(out);

  osc.start(now);
  osc.stop(now + duration + 0.03);
}

/** 비석 문양을 읽거나 새로 깨울 때 울리는 고대 석종 공명음. */
export function playSteleResonance(
  chapterIndex: number,
  isNewDiscovery: boolean,
  isCompleteNow: boolean,
  options?: SteleAudioOptions,
): void {
  const resolved = resolveAudioOutput(options);
  if (!resolved) return;
  const { ctx, out } = resolved;
  const baseFreq = STELE_FREQUENCIES_HZ[Math.max(0, Math.min(STELE_FREQUENCIES_HZ.length - 1, chapterIndex))]!;

  // 기음 + 5도 공명(돌이 울리는 따뜻한 잔향)
  playStoneTone(ctx, out, baseFreq, 0, isNewDiscovery ? 1.15 : 0.65, isNewDiscovery ? 0.11 : 0.06, "triangle");
  playStoneTone(ctx, out, baseFreq * 1.5, 0.05, isNewDiscovery ? 1.25 : 0.7, isNewDiscovery ? 0.065 : 0.035, "sine");

  if (isNewDiscovery) {
    // 새 조각 해금 시 옥타브 배음이 맑게 떠오른다.
    playStoneTone(ctx, out, baseFreq * 2, 0.13, 1.05, 0.055, "sine");
  }

  if (isCompleteNow) {
    // 여섯 조각 완성 시 유적의 숲 화음(D-A-D-F#)이 고요하게 퍼진다.
    playStoneTone(ctx, out, 293.66, 0.24, 1.9, 0.07, "triangle");
    playStoneTone(ctx, out, 440.0, 0.36, 1.85, 0.06, "sine");
    playStoneTone(ctx, out, 587.33, 0.48, 1.8, 0.065, "sine");
    playStoneTone(ctx, out, 739.99, 0.62, 2.0, 0.055, "sine");
  }
}
