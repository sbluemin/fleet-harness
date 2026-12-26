import {
  SHOUT_CHOICES,
  type CanyonEchoAcousticProfile,
  type CanyonEchoShoutId,
} from "./data.js";

export interface PlayCanyonEchoSoundOptions {
  readonly audioCtx?: AudioContext | null | undefined;
  readonly destination?: AudioNode | null | undefined;
  readonly muted?: boolean | undefined;
}

let sharedAudioCtx: AudioContext | null = null;
let sharedNoiseBuffer: AudioBuffer | null = null;

function resolveAudioContext(provided?: AudioContext | null): AudioContext | null {
  if (provided) {
    return provided.state === "closed" ? null : provided;
  }
  if (typeof window === "undefined") return null;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return sharedAudioCtx;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
  if (sharedNoiseBuffer && sharedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return sharedNoiseBuffer;
  }
  try {
    const length = Math.max(1, Math.floor(ctx.sampleRate * 0.65));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic soft white noise for mist spray and breathy wind-flute puffs.
    let seed = 0x1a2b3c4d;
    for (let i = 0; i < length; i += 1) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
    sharedNoiseBuffer = buffer;
    return buffer;
  } catch {
    return null;
  }
}

function getShoutPitchShift(shoutId: CanyonEchoShoutId): number {
  return SHOUT_CHOICES.find((choice) => choice.id === shoutId)?.pitchShift ?? 1.0;
}

function scheduleVoiceCall(
  ctx: AudioContext,
  dest: AudioNode,
  startAt: number,
  baseFreq: number,
  shoutId: CanyonEchoShoutId,
  gainPeak: number,
  filterFreq: number,
  q: number,
  waveform: OscillatorType,
  pan: number,
): void {
  const osc = ctx.createOscillator();
  const sub = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();

  osc.type = waveform;
  sub.type = "sine";
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(filterFreq, startAt);
  filter.Q.setValueAtTime(q, startAt);

  const duration = shoutId === "hello" ? 0.42 : shoutId === "whistle" ? 0.36 : 0.34;
  if (shoutId === "yahoo") {
    osc.frequency.setValueAtTime(baseFreq * 0.92, startAt);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.24, startAt + 0.11);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.96, startAt + duration);
  } else if (shoutId === "hello") {
    osc.frequency.setValueAtTime(baseFreq * 0.96, startAt);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.12, startAt + 0.14);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.04, startAt + 0.24);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.9, startAt + duration);
  } else if (shoutId === "wind") {
    osc.frequency.setValueAtTime(baseFreq * 0.88, startAt);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.15, startAt + 0.2);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.02, startAt + duration);
  } else {
    osc.frequency.setValueAtTime(baseFreq * 1.08, startAt);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.38, startAt + 0.12);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.22, startAt + duration);
  }

  sub.frequency.setValueAtTime(baseFreq * 0.5, startAt);
  sub.frequency.exponentialRampToValueAtTime(baseFreq * 0.52, startAt + duration);

  env.gain.setValueAtTime(0.0001, startAt);
  env.gain.linearRampToValueAtTime(gainPeak, startAt + 0.045);
  env.gain.exponentialRampToValueAtTime(0.0001, startAt + duration + 0.18);

  osc.connect(filter);
  sub.connect(filter);
  filter.connect(env);

  if (pan !== 0 && typeof ctx.createStereoPanner === "function") {
    const panner = ctx.createStereoPanner();
    panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, pan)), startAt);
    env.connect(panner);
    panner.connect(dest);
  } else {
    env.connect(dest);
  }

  osc.start(startAt);
  sub.start(startAt);
  osc.stop(startAt + duration + 0.22);
  sub.stop(startAt + duration + 0.22);
}

function scheduleNoiseLayer(
  ctx: AudioContext,
  dest: AudioNode,
  startAt: number,
  duration: number,
  centerHz: number,
  q: number,
  gainPeak: number,
): void {
  const buffer = getNoiseBuffer(ctx);
  if (!buffer) return;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(centerHz, startAt);
  filter.Q.setValueAtTime(q, startAt);
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, startAt);
  env.gain.linearRampToValueAtTime(gainPeak, startAt + 0.05);
  env.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);
  src.connect(filter);
  filter.connect(env);
  env.connect(dest);
  src.start(startAt);
  src.stop(startAt + duration + 0.04);
}

/**
 * Synthesizes a procedural multi-tap canyon echo tailored to the spot's acoustic profile.
 * Safe no-op in SSR, headless, muted, or closed AudioContext environments.
 */
export function playCanyonEchoSound(
  profile: CanyonEchoAcousticProfile,
  shoutId: CanyonEchoShoutId,
  options?: PlayCanyonEchoSoundOptions,
): boolean {
  if (options?.muted) return false;
  const ctx = resolveAudioContext(options?.audioCtx);
  if (!ctx) return false;

  if (ctx.state === "suspended") {
    void ctx.resume().catch(() => {});
  }

  const dest = options?.destination ?? ctx.destination;
  const now = ctx.currentTime + 0.015;
  const shoutPitch = getShoutPitchShift(shoutId);
  const callFreq = profile.baseFreqHz * shoutPitch;

  // Outgoing player call (crisp, centered, slightly softer than UI alerts).
  scheduleVoiceCall(
    ctx,
    dest,
    now,
    callFreq,
    shoutId,
    0.11,
    Math.min(2200, callFreq * 2.6),
    1.8,
    profile.character === "horn" ? "sawtooth" : "triangle",
    0,
  );

  // Spot-specific reflected echoes.
  for (let i = 0; i < profile.tapDelaysSec.length; i += 1) {
    const delay = profile.tapDelaysSec[i] ?? 0.45 * (i + 1);
    const pitchMult = profile.pitchMultipliers[i] ?? 1.0;
    const gainMult = profile.tapGains[i] ?? 0.35;
    const tapAt = now + delay;
    const tapFreq = callFreq * pitchMult;
    const tapGain = 0.095 * gainMult;

    switch (profile.character) {
      case "chasm": {
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt,
          tapFreq,
          shoutId,
          tapGain,
          Math.max(420, tapFreq * (2.2 - i * 0.35)),
          2.0,
          "triangle",
          i % 2 === 0 ? -0.22 : 0.22,
        );
        break;
      }
      case "mist": {
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt,
          tapFreq,
          shoutId,
          tapGain * 0.85,
          tapFreq * 2.8,
          2.6,
          "sine",
          i % 2 === 0 ? -0.3 : 0.3,
        );
        scheduleNoiseLayer(ctx, dest, tapAt + 0.02, 0.38, 1750 + i * 240, 2.2, 0.032 * gainMult);
        break;
      }
      case "cathedral": {
        // Vaulted stone arch: fundamental + warm 5th harmonic bloom.
        scheduleVoiceCall(ctx, dest, tapAt, tapFreq, shoutId, tapGain, tapFreq * 2.4, 3.2, "triangle", 0);
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt + 0.035,
          tapFreq * 1.498,
          shoutId,
          tapGain * 0.52,
          tapFreq * 3.1,
          3.8,
          "sine",
          i % 2 === 0 ? 0.25 : -0.25,
        );
        break;
      }
      case "flute": {
        // Western cliff overlook: airy high whistle with breathy wind noise.
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt,
          tapFreq,
          "whistle",
          tapGain * 0.9,
          tapFreq * 2.1,
          4.2,
          "sine",
          -0.28 + i * 0.24,
        );
        scheduleNoiseLayer(ctx, dest, tapAt, 0.32, Math.min(3400, tapFreq * 2.4), 5.0, 0.022 * gainMult);
        break;
      }
      case "ricochet": {
        // Ruined pillar ring: rapid alternating left/right stone bounce.
        const pan = i % 2 === 0 ? -0.72 : 0.72;
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt,
          tapFreq,
          shoutId,
          tapGain * 0.95,
          tapFreq * 3.0,
          3.6,
          "triangle",
          pan,
        );
        break;
      }
      case "horn": {
        // Southern red cliffs: warm low canyon-horn answer.
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt,
          tapFreq,
          shoutId,
          tapGain * 1.05,
          Math.max(360, tapFreq * 2.1),
          1.6,
          "sawtooth",
          i % 2 === 0 ? 0.24 : -0.24,
        );
        scheduleVoiceCall(
          ctx,
          dest,
          tapAt + 0.02,
          tapFreq * 0.5,
          shoutId,
          tapGain * 0.45,
          Math.max(240, tapFreq * 1.4),
          1.4,
          "sine",
          0,
        );
        break;
      }
    }
  }

  return true;
}
