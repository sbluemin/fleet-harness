/**
 * 외항 파도타기의 물길·파도·단계 정의(three 없음). 좌표는 모두 월드 좌표(m)다.
 *
 * 먼바다에서 서쪽(-x)으로 밀려오는 너울을 타고 북쪽·중앙 항공모함 사이 수로로 들어온다.
 * 파도 높이는 `surfHeight` 하나로 정하고, 수면 셰이더의 `SURF_WAVE_GLSL`이 같은 식을 쓴다.
 */

export const HARBOR_SURF_ID = "harbor-surf";
export const HARBOR_SURF_RIDE_ID = "harbor-surf:ride";

export type SurfTier = 1 | 2 | 3;

/** 물길 중심 z. 북쪽 항모 뱃전(-134)과 부두(-33)의 가운데다. */
export const LANE_Z = -83;
/** 보드가 갈 수 있는 반폭. */
export const LANE_HALF = 21;
/** 부두 앞 도착선. */
export const FINISH_X = 545;
/** 부두 끝 북쪽에 띄운 서핑 오두막과, 말을 거는 부두 위 자리. */
export const SHACK = { x: 495, z: -39.6 } as const;
export const SHACK_SPOT = { x: 495, z: -31.4 } as const;

export interface SurfGate { readonly x: number; readonly z: number; readonly half: number }
export interface SurfBarrel { readonly x: number; readonly z: number; readonly phase: number }

export interface SurfStage {
  readonly tier: SurfTier;
  readonly startX: number;
  readonly amp: number;
  readonly length: number;
  readonly waveSpeed: number;
  readonly speed: number;
  readonly gates: readonly SurfGate[];
  readonly barrels: readonly SurfBarrel[];
  /** 무너지는 파도 터널. 동쪽 끝이 입구다. */
  readonly tunnel: { readonly x0: number; readonly x1: number } | null;
  readonly storm: boolean;
  readonly need: { readonly gates: number; readonly tricks: number };
  /** 완벽 성공 기준. 넘어지지 않고 모든 부표를 지나야 한다. */
  readonly perfectTricks: number;
}

function gates(first: number, spacing: number, half: number, offsets: readonly number[]): SurfGate[] {
  return offsets.map((offset, i) => ({ x: first - i * spacing, z: LANE_Z + offset, half }));
}

function barrels(spots: readonly (readonly [x: number, offset: number])[]): SurfBarrel[] {
  return spots.map(([x, offset], i) => ({ x, z: LANE_Z + offset, phase: i * 1.7 }));
}

export const SURF_STAGES: Readonly<Record<SurfTier, SurfStage>> = {
  1: {
    tier: 1, startX: 975, amp: 1.6, length: 38, waveSpeed: 4, speed: 11.5, storm: false,
    gates: gates(920, 46, 5.8, [0, 7, -5, 9, -8, 3, -10, 0]),
    barrels: [], tunnel: null,
    need: { gates: 6, tricks: 0 }, perfectTricks: 0,
  },
  2: {
    tier: 2, startX: 1075, amp: 3.1, length: 44, waveSpeed: 5, speed: 13.5, storm: false,
    gates: gates(1015, 46, 4.7, [4, -8, 10, -4, -14, 6, 14, -6, 8, 0]),
    barrels: barrels([
      [992, 4], [969, -5], [945, 4], [923, 9], [900, 2], [877, -7], [853, -9], [808, 2], [762, 5], [738, 11], [716, 0], [670, -2], [624, 3],
    ]),
    tunnel: null,
    need: { gates: 8, tricks: 800 }, perfectTricks: 1600,
  },
  3: {
    tier: 3, startX: 1190, amp: 4.1, length: 48, waveSpeed: 6, speed: 15, storm: true,
    gates: [
      ...gates(1130, 48, 4.4, [4, -8, 6, -5, 0]),
      ...gates(750, 45, 4.4, [-6, 6, -8, 5, 0]),
    ],
    barrels: barrels([
      [1106, 3], [1060, -3], [1034, 5], [1010, 1], [962, -4], [728, -4], [705, 3], [660, -7], [637, 1], [592, 4],
    ]),
    tunnel: { x0: 915, x1: 785 },
    need: { gates: 8, tricks: 1000 }, perfectTricks: 2200,
  },
};

export function smooth(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 터널은 좌우로 굽는다. 입구와 출구는 물길 중심이다. */
export function tunnelZ(stage: SurfStage, x: number): number {
  const t = stage.tunnel;
  if (!t) return LANE_Z;
  const u = Math.max(0, Math.min(1, (t.x0 - x) / (t.x0 - t.x1)));
  return LANE_Z + 7 * Math.sin(u * Math.PI * 2) * smooth(0, 0.12, u) * smooth(1, 0.88, u);
}

export interface SurfWaves {
  readonly stage: SurfStage;
  time: number;
  /** 놀이를 시작하고 끝낼 때 바다가 일고 잦아드는 정도(0~1). */
  power: number;
  /** 파도를 일으키는 범위의 중심 x. 보드를 따라간다. */
  focusX: number;
}

/** 수면이 잔잔한 바다보다 솟은 높이. */
export function surfHeight(w: SurfWaves, x: number, z: number): number {
  const s = w.stage;
  const phase = (x + s.waveSpeed * w.time) / s.length + 0.1 * Math.sin(z * 0.05);
  const k = Math.floor(phase);
  const p = phase - k;
  const f = p < 0.36 ? 0.5 - 0.5 * Math.cos((Math.PI * p) / 0.36) : 0.5 + 0.5 * Math.cos((Math.PI * (p - 0.36)) / 0.64);
  let gain = 0.8 + 0.2 * Math.sin(k * 2.4 + 1.3);
  gain *= 1 - smooth(27, 47, Math.abs(z - LANE_Z));
  gain *= 0.35 * smooth(505, 580, x) + 0.65 * smooth(590, 690, x);
  gain *= (1 - smooth(130, 200, w.focusX - x)) * (1 - smooth(30, 60, x - w.focusX));
  if (s.tunnel) gain *= 1 - 0.86 * smooth(s.tunnel.x1 - 34, s.tunnel.x1, x) * (1 - smooth(s.tunnel.x0, s.tunnel.x0 + 34, x));
  return s.amp * w.power * gain * Math.pow(Math.max(0, f), 1.35);
}

export const SURF_WAVE_GLSL = /* glsl */ `
uniform vec4 uSwell;  // 높이, 파장, 속력, 시간
uniform vec4 uReach;  // 중심 x, 세기, 터널 x0, x1
float surfCurve(float a, float b, float v) {
  float t = clamp((v - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
float surfHeight(vec2 p) {
  float phase = (p.x + uSwell.z * uSwell.w) / uSwell.y + 0.1 * sin(p.y * 0.05);
  float k = floor(phase);
  float q = phase - k;
  float f = q < 0.36 ? 0.5 - 0.5 * cos(3.14159265 * q / 0.36) : 0.5 + 0.5 * cos(3.14159265 * (q - 0.36) / 0.64);
  float gain = 0.8 + 0.2 * sin(k * 2.4 + 1.3);
  gain *= 1.0 - surfCurve(27.0, 47.0, abs(p.y - (${LANE_Z.toFixed(1)})));
  gain *= 0.35 * surfCurve(505.0, 580.0, p.x) + 0.65 * surfCurve(590.0, 690.0, p.x);
  gain *= (1.0 - surfCurve(130.0, 200.0, uReach.x - p.x)) * (1.0 - surfCurve(30.0, 60.0, p.x - uReach.x));
  if (uReach.z > 0.0) gain *= 1.0 - 0.86 * surfCurve(uReach.w - 34.0, uReach.w, p.x) * (1.0 - surfCurve(uReach.z, uReach.z + 34.0, p.x));
  return uSwell.x * uReach.y * gain * pow(max(f, 0.0), 1.35);
}
`;
