/**
 * 무대 전용 고해상도(최대 680px) 제독 별빛 요정 렌더러.
 *
 * 공용 아바타 아틀라스(320px 상한)의 부담을 키우지 않고, 무대 위 주인공 한 곳만
 * 기존 제품 셰이더(`ADMIRAL_VERT_SRC`/`ADMIRAL_FRAG_SRC`)와 공유 스타일(`hat`/`tone`/`cape`)을
 * 그대로 사용해 최대 680px까지 선명하게 그린다. WebGL2 불가 시 2D 캔버스 폴백으로 전환한다.
 */
import type { AdmiralStyle } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  ADMIRAL_CAPE_CODE,
  ADMIRAL_FRAG_SRC,
  ADMIRAL_HAT_CODE,
  ADMIRAL_PITCH,
  ADMIRAL_VERT_SRC,
  ADMIRAL_YAW,
  computeAdmiralRig,
  createEmptyAdmiralRig,
  resolveAdmiralStarRgb,
  type AdmiralAnimRig,
} from "../admiral-3d-glsl.js";

export type StageAdmiralPoseName =
  | "stand"
  | "speak"
  | "point"
  | "listen"
  | "think"
  | "command"
  | "cheer"
  | "hail";

export type StageAdmiralFacing = "front" | "right" | "left" | "back";

export const STAGE_ADMIRAL_FACING_YAW: Readonly<Record<StageAdmiralFacing, number>> = {
  front: 0,
  right: 1.02,
  left: -0.7,
  back: Math.PI,
};

interface PoseTarget {
  readonly armL?: number;
  readonly armR?: number;
  readonly roll?: number;
  readonly pitch?: number;
  readonly eyeX?: number;
  readonly eyeY?: number;
  readonly sup?: number;
  readonly fight?: number;
  readonly aura?: number;
  readonly blush?: number;
  readonly talk?: number;
  readonly look?: number;
  readonly expr?: number;
}

const POSES: Readonly<Record<StageAdmiralPoseName, PoseTarget>> = {
  stand:   { armL: 0.05, armR: 0.05 },
  speak:   { armL: 0.3, armR: 1.0, talk: 1 },
  point:   { armL: 0, armR: 2.5, roll: -0.07, eyeX: 0.05, eyeY: 0.02, look: 0.34, expr: 4 },
  listen:  { armL: 0.1, armR: 0.1, roll: 0.07, pitch: 0.12, eyeY: -0.05 },
  think:   { armL: 0, armR: 1.5, roll: -0.1, eyeY: 0.05, eyeX: -0.03 },
  command: { sup: 0.96, aura: 0.5, expr: 4 },
  cheer:   { armL: 0, armR: 2.5, aura: 0.25 },
  hail:    { fight: 0.92, aura: 0.5 },
};

const POSE_KEYS = [
  "armL", "armR", "roll", "pitch", "eyeX", "eyeY",
  "sup", "fight", "aura", "blush", "talk", "look",
] as const;

type PoseChannel = (typeof POSE_KEYS)[number];

export interface StageAdmiralDrawInput {
  readonly t: number;
  readonly dt: number;
  readonly pose: StageAdmiralPoseName;
  readonly yaw: number;
  readonly phase: number;
  readonly stride: number;
  readonly pulse: number;
  readonly rush: number;
  readonly scale: number;
  readonly slowFrames: number;
  readonly calm: boolean;
  readonly day: boolean;
  readonly style: AdmiralStyle;
}

export interface StageHeroAdmiralHandle {
  readonly ok: boolean;
  draw: (input: StageAdmiralDrawInput) => void;
  dispose: () => void;
}

const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (k: number, dt: number) => 1 - Math.exp(-dt * k);

export function createStageHeroAdmiral(canvas: HTMLCanvasElement): StageHeroAdmiralHandle {
  const rig: AdmiralAnimRig = createEmptyAdmiralRig();
  const blended = Object.fromEntries(POSE_KEYS.map((k) => [k, 0])) as Record<PoseChannel, number>;
  let gl: WebGL2RenderingContext | null = null;
  let prog: WebGLProgram | null = null;
  let vao: WebGLVertexArrayObject | null = null;
  let ctx2d: CanvasRenderingContext2D | null = null;
  let res = 0;
  let disposed = false;

  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const UNIFORM_NAMES = [
    "uTime", "uFuzz", "uYaw", "uPitch", "uState", "uAttentionTone", "uHat", "uCape",
    "uMini", "uLightBg", "uBaseCol", "uFragOffset", "uLoopZero",
    "uRig0", "uRig1", "uRig2", "uRig3", "uRig4", "uRigExprMode",
  ] as const;

  const init = (): boolean => {
    try {
      gl = canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: false,
        powerPreference: "high-performance",
      });
    } catch {
      gl = null;
    }
    if (!gl) return false;
    const compile = (type: number, src: string) => {
      const s = gl!.createShader(type);
      if (!s) return null;
      gl!.shaderSource(s, src);
      gl!.compileShader(s);
      return s;
    };
    const vs = compile(gl.VERTEX_SHADER, ADMIRAL_VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, ADMIRAL_FRAG_SRC);
    prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      if (prog) gl.deleteProgram(prog);
      gl = null;
      prog = null;
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    const linked = gl.getProgramParameter(prog, gl.LINK_STATUS);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!linked) {
      gl.deleteProgram(prog);
      gl = null;
      prog = null;
      return false;
    }
    gl.useProgram(prog);
    vao = gl.createVertexArray();
    if (vao) gl.bindVertexArray(vao);
    for (const name of UNIFORM_NAMES) {
      uniforms[name] = gl.getUniformLocation(prog, name);
    }
    return true;
  };

  const handleLost = (event: Event) => {
    event.preventDefault();
    prog = null;
  };
  const handleRestored = () => {
    if (disposed) return;
    res = 0;
    init();
  };

  init();
  canvas.addEventListener("webglcontextlost", handleLost);
  canvas.addEventListener("webglcontextrestored", handleRestored);

  const drawFallback2D = (sizePx: number, style: AdmiralStyle) => {
    if (!ctx2d) {
      try {
        ctx2d = canvas.getContext("2d");
      } catch {
        ctx2d = null;
      }
    }
    if (!ctx2d) return;
    if (canvas.width !== sizePx || canvas.height !== sizePx) {
      canvas.width = sizePx;
      canvas.height = sizePx;
    }
    const rgb = resolveAdmiralStarRgb(style.tone);
    const fill = `rgb(${Math.round(rgb[0] * 255)} ${Math.round(rgb[1] * 255)} ${Math.round(rgb[2] * 255)})`;
    const cx = sizePx / 2;
    const cy = sizePx * 0.56;
    const outer = sizePx * 0.34;
    const inner = outer * 0.56;
    ctx2d.clearRect(0, 0, sizePx, sizePx);
    ctx2d.save();
    ctx2d.translate(cx, cy);
    ctx2d.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const r = i % 2 === 0 ? outer : inner;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      if (i === 0) ctx2d.moveTo(Math.cos(a) * r, Math.sin(a) * r);
      else ctx2d.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    ctx2d.closePath();
    ctx2d.fillStyle = fill;
    ctx2d.fill();
    ctx2d.fillStyle = "#191726";
    const eyeSep = outer * 0.24;
    ctx2d.beginPath();
    ctx2d.ellipse(-eyeSep, -outer * 0.04, outer * 0.08, outer * 0.18, 0, 0, Math.PI * 2);
    ctx2d.ellipse(eyeSep, -outer * 0.04, outer * 0.08, outer * 0.18, 0, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.restore();
  };

  return {
    get ok() {
      return !disposed && gl !== null && prog !== null && !gl.isContextLost();
    },
    draw(input) {
      if (disposed) return;
      const target = POSES[input.pose] ?? POSES.stand;
      const k = input.calm ? 1 : ease(5.5, input.dt);
      for (const key of POSE_KEYS) {
        blended[key] = mix(blended[key], target[key] ?? 0, k);
      }
      computeAdmiralRig(rig, {
        state: "idle",
        prevState: "idle",
        transBlend: 1,
        activity: null,
        attentionTone: "warn",
        timeSec: input.t * 0.8,
        frozen: input.calm,
        trick: "none",
        trickProgress: 0,
      });
      const step = Math.sin(input.phase);
      const talk = blended.talk * (0.5 + 0.5 * Math.sin(input.t * 3.6)) * (input.calm ? 0 : 1);
      rig.yawAdd += input.yaw + blended.look;
      rig.legStride = step * input.stride * 1.3;
      rig.offY += Math.abs(Math.cos(input.phase)) * 0.036 * input.stride;
      rig.roll += blended.roll + step * 0.07 * input.stride;
      rig.pitchAdd += blended.pitch;
      rig.wingFlapL += blended.armL - step * 1.1 * input.stride + talk * 0.35;
      rig.wingFlapR += blended.armR + step * 1.1 * input.stride + talk * 0.8;
      rig.eyeX += blended.eyeX;
      rig.eyeY += blended.eyeY;
      rig.supermanPose = clamp(blended.sup, 0, 1);
      rig.fightPose = clamp(blended.fight, 0, 1);
      rig.auraBoost += blended.aura + input.pulse * 0.5 + input.rush * 0.3;
      rig.blushAdd = Math.max(rig.blushAdd, blended.blush);
      rig.hatBounce += Math.abs(step) * 0.018 * input.stride;
      if (target.expr !== undefined) rig.exprMode = target.expr;

      const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, input.slowFrames > 40 ? 1 : 2) : 1;
      const want = Math.round(clamp(220 * Math.max(0.7, input.scale) * dpr, 120, 680));

      if (!gl || !prog || gl.isContextLost()) {
        drawFallback2D(want, input.style);
        return;
      }

      if (Math.abs(want - res) > 30) {
        res = want;
        canvas.width = res;
        canvas.height = res;
        gl.viewport(0, 0, res, res);
      }

      const baseCol = resolveAdmiralStarRgb(input.style.tone);
      gl.useProgram(prog);
      gl.uniform1f(uniforms.uTime ?? null, input.t);
      gl.uniform1f(uniforms.uFuzz ?? null, 1);
      gl.uniform1f(uniforms.uYaw ?? null, ADMIRAL_YAW);
      gl.uniform1f(uniforms.uPitch ?? null, ADMIRAL_PITCH);
      gl.uniform1i(uniforms.uState ?? null, 0);
      gl.uniform1i(uniforms.uAttentionTone ?? null, 0);
      gl.uniform1i(uniforms.uHat ?? null, ADMIRAL_HAT_CODE[input.style.hat] ?? 0);
      gl.uniform1i(uniforms.uCape ?? null, ADMIRAL_CAPE_CODE[input.style.cape] ?? 0);
      gl.uniform1i(uniforms.uMini ?? null, 0);
      gl.uniform1i(uniforms.uLightBg ?? null, input.day ? 1 : 0);
      gl.uniform3f(uniforms.uBaseCol ?? null, baseCol[0], baseCol[1], baseCol[2]);
      gl.uniform2f(uniforms.uFragOffset ?? null, 0, 0);
      gl.uniform1i(uniforms.uLoopZero ?? null, 0);
      gl.uniform4f(uniforms.uRig0 ?? null, rig.offX, rig.offY, rig.offZ, rig.roll);
      gl.uniform4f(uniforms.uRig1 ?? null, rig.scaleX, rig.scaleY, rig.scaleZ, rig.yawAdd);
      gl.uniform4f(uniforms.uRig2 ?? null, rig.pitchAdd, rig.eyeX, rig.eyeY, rig.eyeBlink);
      gl.uniform4f(uniforms.uRig3 ?? null, rig.wingFlapL, rig.wingFlapR, rig.hatBounce, rig.supermanPose);
      gl.uniform4f(uniforms.uRig4 ?? null, rig.fightPose, rig.legStride, rig.auraBoost, rig.blushAdd);
      gl.uniform1i(uniforms.uRigExprMode ?? null, rig.exprMode);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", handleLost);
      canvas.removeEventListener("webglcontextrestored", handleRestored);
      if (gl && !gl.isContextLost()) {
        if (prog) gl.deleteProgram(prog);
        if (vao) gl.deleteVertexArray(vao);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
      prog = null;
      vao = null;
      gl = null;
      ctx2d = null;
    },
  };
}
