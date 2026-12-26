import {
  getStonePreset,
  STONE_SKIP_THROW_DIR_X,
  STONE_SKIP_THROW_DIR_Z,
  type StonePresetId,
} from "./stone-skip-copy.js";

export type StoneThrowGrade = "perfect" | "good" | "soft";

export interface StoneHopArc {
  readonly startX: number;
  readonly startY: number;
  readonly startZ: number;
  readonly endX: number;
  readonly endY: number;
  readonly endZ: number;
  readonly peakHeight: number;
  readonly startTime: number;
  readonly duration: number;
}

export interface StoneThrowPlan {
  readonly presetId: StonePresetId;
  readonly skipCount: number;
  readonly grade: StoneThrowGrade;
  readonly accuracy: number;
  readonly hops: readonly StoneHopArc[];
  readonly totalFlightSec: number;
  readonly sinkDurationSec: number;
  readonly finalX: number;
  readonly finalZ: number;
  readonly waterY: number;
  readonly colorHex: number;
}

export interface StoneSampleOut {
  x: number;
  y: number;
  z: number;
  spinAngle: number;
  /** 현재까지 수면에 닿은 튕김 수 (0..skipCount). */
  completedBounces: number;
  submerged: boolean;
  finished: boolean;
}

export interface GaugeEvaluation {
  readonly skipCount: number;
  readonly grade: StoneThrowGrade;
  readonly accuracy: number;
}

/**
 * 0..1 사이를 왕복하는 타이밍 게이지 위치(`0.5`가 중앙 스위트 스폿)를
 * 물수제비 튕김 횟수와 판정 등급으로 변환한다.
 */
export function evaluateThrowGauge(gaugePos: number, presetId: StonePresetId): GaugeEvaluation {
  const preset = getStonePreset(presetId);
  const clamped = Math.max(0, Math.min(1, gaugePos));
  const distFromCenter = Math.abs(clamped - 0.5);
  const accuracy = Math.max(0, Math.min(1, 1 - distFromCenter * 2));

  if (distFromCenter <= preset.sweetHalfWidth) {
    const inner = 1 - distFromCenter / Math.max(0.001, preset.sweetHalfWidth);
    const minSweet = Math.max(preset.minGoodSkips + 1, Math.ceil(preset.maxSkips * 0.65));
    const span = Math.max(0, preset.maxSkips - minSweet);
    const skipCount = Math.min(preset.maxSkips, minSweet + Math.round(inner * span));
    return { skipCount, grade: "perfect", accuracy };
  }

  if (distFromCenter <= preset.goodHalfWidth) {
    const band = 1 - (distFromCenter - preset.sweetHalfWidth)
      / Math.max(0.001, preset.goodHalfWidth - preset.sweetHalfWidth);
    const maxGood = Math.max(preset.minGoodSkips, Math.ceil(preset.maxSkips * 0.6) - 1);
    const skipCount = Math.max(2, Math.round(2 + band * (maxGood - 2)));
    return { skipCount, grade: "good", accuracy };
  }

  const skipCount = distFromCenter <= 0.4 ? 2 : 1;
  return { skipCount, grade: "soft", accuracy };
}

/**
 * 물가 시작점과 수면 높이, 게이지 판정으로부터 열린 수면(v < centerV) 위 포물선 튕김 궤적을 생성한다.
 * 모든 착수 지점이 4~42m 범위 안에 머물도록 거리를 제한해 반대편 둑이나 버드나무에 닿지 않게 한다.
 */
export function buildStoneThrowPlan(params: {
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
  readonly waterY: number;
  readonly gaugePos: number;
  readonly presetId: StonePresetId;
  /** 자연스러운 좌우 편차(-1..+1). 생략 시 0. */
  readonly yawJitterNorm?: number | undefined;
}): StoneThrowPlan {
  const preset = getStonePreset(params.presetId);
  const evalResult = evaluateThrowGauge(params.gaugePos, params.presetId);
  const yawOffset = Math.max(-1, Math.min(1, params.yawJitterNorm ?? 0)) * 0.055;
  const cos = Math.cos(yawOffset);
  const sin = Math.sin(yawOffset);
  const dirX = STONE_SKIP_THROW_DIR_X * cos - STONE_SKIP_THROW_DIR_Z * sin;
  const dirZ = STONE_SKIP_THROW_DIR_X * sin + STONE_SKIP_THROW_DIR_Z * cos;

  const hops: StoneHopArc[] = [];
  let curX = params.originX;
  let curY = params.originY;
  let curZ = params.originZ;
  let elapsed = 0;
  let totalDist = 0;
  const maxCorridorDist = 42;

  // 첫 투척은 물가에서 수면 첫 접촉까지, 이후 skipCount - 1회 수면 위 포물선 도약
  // 하나하나 눈으로 셀 수 있도록 여유 있는 비행 시간과 또렷한 포물선 높이를 유지한다.
  const totalHops = Math.max(1, evalResult.skipCount);
  for (let i = 0; i < totalHops; i += 1) {
    const progress = totalHops > 1 ? i / (totalHops - 1) : 1;
    const rawStep = i === 0
      ? preset.firstHopDist + evalResult.accuracy * 1.2
      : Math.max(1.85, (preset.firstHopDist * 0.72) * Math.pow(0.84, i - 1));
    const remaining = Math.max(1.1, maxCorridorDist - totalDist);
    const stepDist = Math.min(rawStep, remaining);
    totalDist += stepDist;

    const nextX = curX + dirX * stepDist;
    const nextZ = curZ + dirZ * stepDist;
    const nextY = params.waterY;
    const peakHeight = i === 0
      ? Math.max(curY - params.waterY + 0.45, 1.22)
      : Math.max(0.28, 0.94 * Math.pow(0.83, i - 1) * (0.88 + 0.12 * (1 - progress)));
    const duration = i === 0
      ? 0.44
      : Math.max(0.21, 0.36 * Math.pow(0.91, i - 1));

    hops.push({
      startX: curX,
      startY: curY,
      startZ: curZ,
      endX: nextX,
      endY: nextY,
      endZ: nextZ,
      peakHeight,
      startTime: elapsed,
      duration,
    });

    curX = nextX;
    curY = nextY;
    curZ = nextZ;
    elapsed += duration;
  }

  return {
    presetId: params.presetId,
    skipCount: evalResult.skipCount,
    grade: evalResult.grade,
    accuracy: evalResult.accuracy,
    hops,
    totalFlightSec: elapsed,
    sinkDurationSec: 0.45,
    finalX: curX,
    finalZ: curZ,
    waterY: params.waterY,
    colorHex: preset.colorHex,
  };
}

/**
 * 경과 시간(`elapsedSec`)에 해당하는 돌의 위치와 완료된 튕김 횟수를 `out`에 채운다(0-GC).
 */
export function sampleStoneThrow(plan: StoneThrowPlan, elapsedSec: number, out: StoneSampleOut): void {
  const t = Math.max(0, elapsedSec);
  const hops = plan.hops;
  let completed = 0;

  for (let i = 0; i < hops.length; i += 1) {
    const hop = hops[i]!;
    const hopEnd = hop.startTime + hop.duration;
    if (t < hopEnd) {
      const u = Math.max(0, Math.min(1, (t - hop.startTime) / Math.max(0.001, hop.duration)));
      const linearY = hop.startY + (hop.endY - hop.startY) * u;
      const arcLift = 4 * u * (1 - u) * hop.peakHeight;
      out.x = hop.startX + (hop.endX - hop.startX) * u;
      out.y = linearY + arcLift;
      out.z = hop.startZ + (hop.endZ - hop.startZ) * u;
      out.spinAngle = t * 24;
      out.completedBounces = completed;
      out.submerged = false;
      out.finished = false;
      return;
    }
    completed += 1;
  }

  const sinkT = Math.min(1, (t - plan.totalFlightSec) / Math.max(0.001, plan.sinkDurationSec));
  out.x = plan.finalX;
  out.y = plan.waterY - sinkT * 0.45;
  out.z = plan.finalZ;
  out.spinAngle = plan.totalFlightSec * 24;
  out.completedBounces = plan.skipCount;
  out.submerged = true;
  out.finished = sinkT >= 1;
}
