/**
 * 제독 작전 무대 Web Audio 효과음. 기본은 꺼져 있으며 사용자가 소리 버튼을 켤 때만 AudioContext를 연다.
 */

export type StageSfxName =
  | "drum"
  | "horn"
  | "gun"
  | "step"
  | "lamp"
  | "light"
  | "wake"
  | "morse"
  | "flag"
  | "stamp"
  | "tide";

export interface StageAudioController {
  readonly enabled: boolean;
  setEnabled: (on: boolean) => void;
  play: (name: StageSfxName) => void;
  dispose: () => void;
}

export function createStageAudio(): StageAudioController {
  let ctx: AudioContext | null = null;
  let master: DynamicsCompressorNode | null = null;
  let enabled = false;

  const ensureContext = () => {
    if (ctx) return;
    if (typeof window === "undefined") return;
    const AudioCtor = window.AudioContext
      ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    ctx = new AudioCtor();
    master = ctx.createDynamicsCompressor();
    const gain = ctx.createGain();
    gain.gain.value = 0.6;
    master.connect(gain).connect(ctx.destination);
  };

  const tone = (
    freq: number,
    dur: number,
    opts?: { type?: OscillatorType; to?: number; gain?: number; at?: number; cut?: number },
  ) => {
    if (!ctx || !master) return;
    const { type = "sine", to = freq, gain = 0.2, at = 0, cut = 4000 } = opts ?? {};
    const t = ctx.currentTime + at;
    const osc = ctx.createOscillator();
    const v = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    filter.type = "lowpass";
    filter.frequency.value = cut;
    v.gain.setValueAtTime(0.0001, t);
    v.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.04, dur / 4));
    v.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(filter).connect(v).connect(master);
    osc.start(t);
    osc.stop(t + dur + 0.05);
  };

  const noise = (dur: number, gain: number, cut: number, swell = false) => {
    if (!ctx || !master) return;
    const src = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate * dur)), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) {
      const k = i / data.length;
      data[i] = (Math.random() * 2 - 1) * (swell ? Math.sin(k * Math.PI) : (1 - k) ** 3);
    }
    const filter = ctx.createBiquadFilter();
    const v = ctx.createGain();
    filter.type = "lowpass";
    filter.frequency.value = cut;
    v.gain.value = gain;
    src.buffer = buf;
    src.connect(filter).connect(v).connect(master);
    src.start();
  };

  const play = (name: StageSfxName) => {
    if (!enabled || !ctx) return;
    switch (name) {
      case "drum":
        tone(74, 0.95, { to: 32, gain: 0.75 });
        tone(150, 0.14, { to: 50, gain: 0.22, type: "triangle" });
        break;
      case "horn":
        for (const [f, a] of [[61.7, 0.24], [82.4, 0.2], [92.5, 0.12]] as const) {
          tone(f, 3.4, { type: "sawtooth", gain: a, cut: 420 });
          tone(f * 1.006, 3.4, { type: "sawtooth", gain: a * 0.7, cut: 340 });
        }
        break;
      case "gun":
        tone(58, 1.5, { to: 24, gain: 0.95 });
        noise(1.8, 0.75, 900);
        break;
      case "step":
        tone(84, 0.12, { to: 42, gain: 0.2, type: "triangle" });
        noise(0.1, 0.1, 700);
        break;
      case "lamp":
        tone(180, 0.07, { to: 90, gain: 0.1, type: "square", cut: 900 });
        break;
      case "light":
        noise(0.5, 0.25, 1800);
        tone(110, 0.8, { gain: 0.12, type: "sawtooth", cut: 300 });
        break;
      case "wake":
        tone(46, 1.5, { to: 62, gain: 0.22, type: "sawtooth", cut: 220 });
        tone(311, 0.5, { gain: 0.03, at: 0.35 });
        break;
      case "morse":
        for (const [at, d] of [[0, 0.07], [0.16, 0.07], [0.32, 0.24], [0.68, 0.07], [0.84, 0.24]] as const) {
          tone(620, d, { gain: 0.05, at, type: "square", cut: 1500 });
        }
        break;
      case "flag":
        tone(196, 0.9, { gain: 0.1, type: "triangle" });
        tone(294, 1.1, { gain: 0.08, at: 0.12, type: "triangle" });
        noise(0.35, 0.1, 1400);
        break;
      case "stamp":
        tone(96, 0.3, { to: 36, gain: 0.7 });
        noise(0.14, 0.35, 1200);
        break;
      case "tide":
        noise(2.8, 0.42, 460, true);
        break;
    }
  };

  return {
    get enabled() {
      return enabled;
    },
    setEnabled(on) {
      enabled = on;
      if (on) {
        ensureContext();
        void ctx?.resume?.();
        play("flag");
      }
    },
    play,
    dispose() {
      enabled = false;
      if (ctx) {
        void ctx.close?.().catch(() => {});
        ctx = null;
        master = null;
      }
    },
  };
}
