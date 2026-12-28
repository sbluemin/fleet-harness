import { getWorldAudioOutput } from "../../engine/world-audio.js";
import type { SwingStage } from "./course.js";

/** 덩굴 그네의 소리. 종은 기음과 어긋난 배음을 겹쳐 길게 울린다. */

function tone(freq: number, peak: number, attack: number, duration: number, type: OscillatorType = "sine", end = freq, delay = 0): void {
  const audio = getWorldAudioOutput();
  if (!audio) return;
  const { ctx, out } = audio;
  const at = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  osc.frequency.exponentialRampToValueAtTime(end, at + duration);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.linearRampToValueAtTime(peak, at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
  osc.connect(gain).connect(out);
  osc.start(at);
  osc.stop(at + duration + 0.02);
  osc.onended = () => gain.disconnect();
}

const BELL_HZ: Readonly<Record<SwingStage, number>> = { 1: 392, 2: 523.25, 3: 329.63 };

export function playSwingBell(stage: SwingStage): void {
  const base = BELL_HZ[stage];
  const strikes = stage === 3 ? 3 : 1;
  for (let i = 0; i < strikes; i += 1) {
    for (const [ratio, peak, length] of [[0.5, 0.10, 3.6], [1, 0.16, 3], [1.19, 0.06, 2.2], [2.0, 0.07, 1.6], [2.74, 0.04, 1]] as const) {
      tone(base * ratio, peak, 0.006, length, "sine", base * ratio, i * 0.62);
    }
  }
}

/** 이어 잡을수록 한 음씩 오른다. */
export function playVineGrab(chain: number): void {
  const scale = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21];
  tone(293.66 * 2 ** (scale[Math.min(scale.length - 1, chain - 1)]! / 12), 0.09, 0.01, 0.42, "triangle");
}

export const playVineRelease = (): void => tone(240, 0.05, 0.03, 0.34, "sine", 620);
export const playVineSnap = (): void => tone(190, 0.12, 0.004, 0.2, "square", 60);
export const playMushroomBoing = (): void => tone(120, 0.16, 0.01, 0.5, "sine", 420);
