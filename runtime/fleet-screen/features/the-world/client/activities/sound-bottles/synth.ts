import type { SoundBottleSlug } from "./catalog.js";

/**
 * 9종 소리병의 순수 프로시저럴 Web Audio API 배경음 합성기.
 *
 * 외부 오디오 파일이나 네트워크 요청 없이 `AudioContext` 노드로만 합성하며,
 * 반환하는 `stop()` 함수가 모든 타이머와 오디오 노드를 누수 없이 해제한다.
 */

const noiseBufferCache = new WeakMap<AudioContext, AudioBuffer>();

function getPinkNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const cached = noiseBufferCache.get(ctx);
  if (cached) return cached;

  const length = Math.max(1, Math.floor(ctx.sampleRate * 4));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch += 1) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const sample = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, sample));
    }
  }
  noiseBufferCache.set(ctx, buffer);
  return buffer;
}

interface SynthRig {
  readonly bus: GainNode;
  addSource(node: AudioScheduledSourceNode): void;
  addNode(node: AudioNode): void;
  scheduleLoop(minMs: number, maxMs: number, fn: () => void): void;
  stop(): void;
}

function createSynthRig(ctx: AudioContext, destination: AudioNode, targetGain: number): SynthRig {
  const bus = ctx.createGain();
  const now = ctx.currentTime;
  bus.gain.setValueAtTime(0.0001, now);
  bus.gain.linearRampToValueAtTime(targetGain, now + 0.35);
  bus.connect(destination);

  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [bus];
  const timers = new Set<number>();
  let stopped = false;

  const scheduleLoop = (minMs: number, maxMs: number, fn: () => void) => {
    const tick = () => {
      if (stopped) return;
      if (ctx.state === "running") {
        try {
          fn();
        } catch {
          // 오디오 컨텍스트 종료 중 호출은 무시한다.
        }
      }
      const wait = minMs + Math.random() * Math.max(50, maxMs - minMs);
      const id = window.setTimeout(() => {
        timers.delete(id);
        tick();
      }, wait);
      timers.add(id);
    };
    const firstId = window.setTimeout(() => {
      timers.delete(firstId);
      tick();
    }, Math.min(900, minMs * 0.45));
    timers.add(firstId);
  };

  return {
    bus,
    addSource(node) {
      sources.push(node);
      nodes.push(node);
    },
    addNode(node) {
      nodes.push(node);
    },
    scheduleLoop,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const id of timers) window.clearTimeout(id);
      timers.clear();

      const t = ctx.currentTime;
      try {
        bus.gain.cancelScheduledValues(t);
        bus.gain.setValueAtTime(Math.max(0.0001, bus.gain.value), t);
        bus.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      } catch {
        // 이미 닫힌 컨텍스트면 즉시 정리한다.
      }

      window.setTimeout(() => {
        for (const src of sources) {
          try {
            src.stop();
          } catch {
            // 이미 멈춘 소스 무시
          }
        }
        for (const node of nodes) {
          try {
            node.disconnect();
          } catch {
            // 연결 해제 실패 무시
          }
        }
      }, 260);
    },
  };
}

function attachNoiseLayer(
  ctx: AudioContext,
  rig: SynthRig,
  opts: {
    readonly filterType: BiquadFilterType;
    readonly frequency: number;
    readonly q?: number;
    readonly gain: number;
    readonly lfoFreq?: number;
    readonly lfoDepth?: number;
    readonly lfoGainDepth?: number;
  },
): void {
  const src = ctx.createBufferSource();
  src.buffer = getPinkNoiseBuffer(ctx);
  src.loop = true;

  const filter = ctx.createBiquadFilter();
  filter.type = opts.filterType;
  filter.frequency.value = opts.frequency;
  if (opts.q !== undefined) filter.Q.value = opts.q;

  const gain = ctx.createGain();
  gain.gain.value = opts.gain;

  src.connect(filter);
  filter.connect(gain);
  gain.connect(rig.bus);
  rig.addSource(src);
  rig.addNode(filter);
  rig.addNode(gain);

  if (opts.lfoFreq && (opts.lfoDepth || opts.lfoGainDepth)) {
    const lfo = ctx.createOscillator();
    lfo.type = "sine";
    lfo.frequency.value = opts.lfoFreq;
    if (opts.lfoDepth) {
      const lfoFilterGain = ctx.createGain();
      lfoFilterGain.gain.value = opts.lfoDepth;
      lfo.connect(lfoFilterGain);
      lfoFilterGain.connect(filter.frequency);
      rig.addNode(lfoFilterGain);
    }
    if (opts.lfoGainDepth) {
      const lfoAmpGain = ctx.createGain();
      lfoAmpGain.gain.value = opts.lfoGainDepth;
      lfo.connect(lfoAmpGain);
      lfoAmpGain.connect(gain.gain);
      rig.addNode(lfoAmpGain);
    }
    rig.addSource(lfo);
    lfo.start();
  }

  src.start(0, Math.random() * 2);
}

function triggerOneShotVoice(
  ctx: AudioContext,
  bus: GainNode,
  opts: {
    readonly type: OscillatorType;
    readonly startHz: number;
    readonly midHz?: number;
    readonly endHz: number;
    readonly duration: number;
    readonly peak: number;
    readonly delay?: number;
  },
): void {
  const t0 = ctx.currentTime + (opts.delay ?? 0);
  const tEnd = t0 + opts.duration;
  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.startHz, t0);
  if (opts.midHz !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(opts.midHz, t0 + opts.duration * 0.42);
  }
  osc.frequency.exponentialRampToValueAtTime(opts.endHz, tEnd);

  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(opts.peak, t0 + Math.min(0.04, opts.duration * 0.25));
  env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

  osc.connect(env);
  env.connect(bus);
  osc.onended = () => {
    osc.onended = null;
    osc.disconnect();
    env.disconnect();
  };
  osc.start(t0);
  osc.stop(tEnd + 0.02);
}

export function startSoundBottleAmbience(
  slug: SoundBottleSlug,
  audioCtx: AudioContext,
  destination: AudioNode,
): () => void {
  const rig = createSynthRig(audioCtx, destination, 0.72);

  switch (slug) {
    case "waves": {
      // 천천히 밀려오는 파도 본체 + 거품이 빠지는 고역 잔물결
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 360,
        q: 0.7,
        gain: 0.56,
        lfoFreq: 0.14,
        lfoDepth: 220,
        lfoGainDepth: 0.24,
      });
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 1150,
        q: 0.9,
        gain: 0.18,
        lfoFreq: 0.14,
        lfoGainDepth: 0.12,
      });
      break;
    }

    case "seagulls": {
      // 잔잔한 바닷바람 바탕 + 먼 갈매기 울음
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 320,
        gain: 0.34,
        lfoFreq: 0.12,
        lfoDepth: 110,
      });
      rig.scheduleLoop(2800, 5600, () => {
        const base = 1150 + Math.random() * 280;
        triggerOneShotVoice(audioCtx, rig.bus, {
          type: "triangle",
          startHz: base,
          midHz: base * 1.42,
          endHz: base * 0.84,
          duration: 0.42,
          peak: 0.075,
        });
        if (Math.random() > 0.4) {
          triggerOneShotVoice(audioCtx, rig.bus, {
            type: "sine",
            startHz: base * 1.08,
            midHz: base * 1.32,
            endHz: base * 0.78,
            duration: 0.34,
            peak: 0.055,
            delay: 0.52,
          });
        }
      });
      break;
    }

    case "waterfall": {
      // 웅장한 폭포 저역 낙수 + 시원한 물보라 대역
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 460,
        q: 0.6,
        gain: 0.54,
        lfoFreq: 0.22,
        lfoDepth: 90,
      });
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 1550,
        q: 0.75,
        gain: 0.28,
        lfoFreq: 0.31,
        lfoDepth: 260,
      });
      break;
    }

    case "forest_wind": {
      // 숲 수관 바람 + 가끔 들리는 산새 지저귐
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 420,
        q: 1.4,
        gain: 0.42,
        lfoFreq: 0.16,
        lfoDepth: 170,
        lfoGainDepth: 0.16,
      });
      rig.scheduleLoop(3400, 6800, () => {
        const f = 1950 + Math.random() * 550;
        triggerOneShotVoice(audioCtx, rig.bus, {
          type: "sine",
          startHz: f,
          midHz: f * 1.24,
          endHz: f * 0.94,
          duration: 0.14,
          peak: 0.048,
        });
        triggerOneShotVoice(audioCtx, rig.bus, {
          type: "sine",
          startHz: f * 1.12,
          endHz: f * 1.38,
          duration: 0.12,
          peak: 0.042,
          delay: 0.17,
        });
      });
      break;
    }

    case "alpine_wind": {
      // 맑고 높은 설산 바람 + 부드러운 고원 공명
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 760,
        q: 2.2,
        gain: 0.34,
        lfoFreq: 0.11,
        lfoDepth: 240,
        lfoGainDepth: 0.14,
      });
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 260,
        gain: 0.24,
        lfoFreq: 0.08,
        lfoGainDepth: 0.08,
      });
      break;
    }

    case "maple_leaves": {
      // 바스락거리는 낙엽 고역 + 따뜻한 가을바람
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 2150,
        q: 1.6,
        gain: 0.22,
        lfoFreq: 0.38,
        lfoDepth: 520,
        lfoGainDepth: 0.12,
      });
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 390,
        gain: 0.3,
        lfoFreq: 0.17,
        lfoDepth: 120,
      });
      break;
    }

    case "farm_meadow": {
      // 따뜻한 들바람 + 규칙적인 풀벌레 트릴
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 520,
        q: 1.1,
        gain: 0.28,
        lfoFreq: 0.15,
        lfoDepth: 140,
      });
      rig.scheduleLoop(1600, 3100, () => {
        const pitch = 3700 + Math.random() * 450;
        for (let i = 0; i < 3; i += 1) {
          triggerOneShotVoice(audioCtx, rig.bus, {
            type: "sine",
            startHz: pitch,
            endHz: pitch * 0.98,
            duration: 0.08,
            peak: 0.026,
            delay: i * 0.11,
          });
        }
      });
      break;
    }

    case "wetland_frogs": {
      // 잔잔한 호수 물결 + 물방울 & 먼 개구리 소리
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 300,
        gain: 0.32,
        lfoFreq: 0.18,
        lfoDepth: 95,
      });
      rig.scheduleLoop(2200, 4800, () => {
        if (Math.random() > 0.45) {
          // 맑은 물방울 톡 소리
          const drop = 540 + Math.random() * 240;
          triggerOneShotVoice(audioCtx, rig.bus, {
            type: "sine",
            startHz: drop,
            endHz: drop * 1.9,
            duration: 0.09,
            peak: 0.055,
          });
        } else {
          // 먼 습지 개구리 울음
          const croak = 190 + Math.random() * 55;
          triggerOneShotVoice(audioCtx, rig.bus, {
            type: "triangle",
            startHz: croak,
            midHz: croak * 1.38,
            endHz: croak * 0.92,
            duration: 0.16,
            peak: 0.055,
          });
          triggerOneShotVoice(audioCtx, rig.bus, {
            type: "triangle",
            startHz: croak * 1.04,
            midHz: croak * 1.42,
            endHz: croak * 0.9,
            duration: 0.15,
            peak: 0.048,
            delay: 0.21,
          });
        }
      });
      break;
    }

    case "springs_water": {
      // 대나무 홈통에서 흐르는 온천수 + 잔잔한 기포 소리
      attachNoiseLayer(audioCtx, rig, {
        filterType: "bandpass",
        frequency: 980,
        q: 1.2,
        gain: 0.36,
        lfoFreq: 0.25,
        lfoDepth: 190,
      });
      attachNoiseLayer(audioCtx, rig, {
        filterType: "lowpass",
        frequency: 340,
        gain: 0.28,
      });
      rig.scheduleLoop(1400, 3200, () => {
        const bubble = 360 + Math.random() * 220;
        triggerOneShotVoice(audioCtx, rig.bus, {
          type: "sine",
          startHz: bubble,
          endHz: bubble * 1.65,
          duration: 0.1,
          peak: 0.04,
        });
      });
      break;
    }
  }

  return () => {
    rig.stop();
  };
}
