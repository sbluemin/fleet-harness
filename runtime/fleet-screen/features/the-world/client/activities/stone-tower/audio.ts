/**
 * 돌탑 쌓기 절차적 Web Audio 효과음 합성기.
 *
 * 돌이 돌 위에 얹힐 때의 단정하고 맑은 마찰·공명 클릭을 합성하며,
 * 탑이 높아질수록(돌이 작아질수록) 음정이 미세하게 맑아진다.
 * 주요 이정표(1, 5, 14, 25, 36)에는 은은한 고산 풍경(chime) 여운을 얹는다.
 */

import { clampStoneTowerCount, isStoneTowerMilestone, MAX_STONE_TOWER_STONES } from "./data.js";

export interface StoneStackSoundOptions {
  readonly audioCtx?: AudioContext | null | undefined;
  readonly destination?: AudioNode | null | undefined;
  readonly muted?: boolean | undefined;
}

type WebkitAudioWindow = Window & {
  readonly webkitAudioContext?: typeof AudioContext | undefined;
};

let fallbackAudioCtx: AudioContext | null = null;
let cachedNoiseBuffer: AudioBuffer | null = null;
let cachedNoiseSampleRate = 0;

function resolveAudioContext(provided: AudioContext | null | undefined): AudioContext | null {
  if (provided) {
    return provided.state === "running" ? provided : null;
  }
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext;
  if (!Ctor) return null;
  if (!fallbackAudioCtx || fallbackAudioCtx.state === "closed") {
    try {
      fallbackAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (fallbackAudioCtx.state === "suspended") {
    void fallbackAudioCtx.resume().catch(() => {});
  }
  return fallbackAudioCtx.state === "running" ? fallbackAudioCtx : null;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoiseBuffer && cachedNoiseSampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.04));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  // 결정적 백색 잡음에 빠른 감쇠 포락선을 미리 얹어 바위 표면 클릭감을 만든다.
  let seed = 0x51a7e29d;
  for (let i = 0; i < length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const white = (seed / 0xffffffff) * 2 - 1;
    const env = Math.pow(1 - i / length, 2.2);
    channel[i] = white * env;
  }
  cachedNoiseBuffer = buffer;
  cachedNoiseSampleRate = ctx.sampleRate;
  return buffer;
}

/**
 * 돌을 얹을 때의 맑은 돌 부딪힘 소리를 재생한다.
 * SSR·헤드리스·음소거·정지된 오디오 컨텍스트에서는 안전하게 무시(`false`)한다.
 */
export function playStoneStackSound(stoneIndex: number, options?: StoneStackSoundOptions): boolean {
  if (options?.muted) return false;
  const ctx = resolveAudioContext(options?.audioCtx);
  if (!ctx) return false;

  const destination = options?.destination ?? ctx.destination;
  const safeIndex = Math.max(1, clampStoneTowerCount(stoneIndex));
  const progress = (safeIndex - 1) / Math.max(1, MAX_STONE_TOWER_STONES - 1);
  const now = ctx.currentTime;

  try {
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.32, now);
    master.connect(destination);

    // 1) 짧은 여과 잡음 클릭: 거친 편암이 맞닿는 첫 마찰감
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = getNoiseBuffer(ctx);
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = "bandpass";
    noiseFilter.frequency.setValueAtTime(1650 + progress * 750, now);
    noiseFilter.Q.setValueAtTime(3.2, now);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.55, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
    noiseSrc.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(master);
    noiseSrc.start(now);
    noiseSrc.stop(now + 0.04);

    // 2) 이중 화강암 공명 톤: 묵직한 저역 울림 + 맑은 상배음
    const baseFreq = 350 + progress * 240;
    const overtoneFreq = baseFreq * 2.48;

    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = "triangle";
    bodyOsc.frequency.setValueAtTime(baseFreq * 1.06, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(baseFreq, now + 0.065);
    const bodyFilter = ctx.createBiquadFilter();
    bodyFilter.type = "bandpass";
    bodyFilter.frequency.setValueAtTime(baseFreq, now);
    bodyFilter.Q.setValueAtTime(4.5, now);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.001, now);
    bodyGain.gain.linearRampToValueAtTime(0.65, now + 0.004);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    bodyOsc.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(master);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.15);

    const ringOsc = ctx.createOscillator();
    ringOsc.type = "sine";
    ringOsc.frequency.setValueAtTime(overtoneFreq, now);
    const ringGain = ctx.createGain();
    ringGain.gain.setValueAtTime(0.001, now);
    ringGain.gain.linearRampToValueAtTime(0.24, now + 0.003);
    ringGain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    ringOsc.connect(ringGain);
    ringGain.connect(master);
    ringOsc.start(now);
    ringOsc.stop(now + 0.12);

    // 3) 이정표(1, 5, 14, 25, 36)에는 은은한 고산 풍경 여운 추가
    if (isStoneTowerMilestone(safeIndex)) {
      const chimeFreqs = safeIndex === MAX_STONE_TOWER_STONES ? [587.33, 880, 1174.66] : [587.33, 880];
      chimeFreqs.forEach((freq, i) => {
        const start = now + 0.045 + i * 0.06;
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.14 / (i + 1), start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0008, start + 0.68);
        osc.connect(gain);
        gain.connect(master);
        osc.start(start);
        osc.stop(start + 0.72);
      });
    }

    return true;
  } catch {
    return false;
  }
}
