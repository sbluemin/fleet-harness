import {
  COMMODORE_STATUS_PRIORITY,
  type CommodoreStatusKind,
} from "../shared/commodore-status-projection.js";
import type { WorldActorSpec, WorldVillageSpec } from "../shared/world-types.js";

/**
 * 마을 작업 상태 오라 분류 (P2-4 Living Village Aura).
 *
 * P0-2 통일 상태 투영(`shared/commodore-status-projection.ts`)의
 * 우선순위(`decision > running > queued > error > idle`)에 직결한다.
 */
export type VillageAuraWorkState = "error" | "attention" | "working" | "idle";

export type VillageAuraSignalTone = "coral" | "warn" | "aurora" | "muted";

export interface VillageAuraPalette {
  /** 마을 등불 글로우 코어 색 (hex). */
  readonly lanternHex: number;
  /** 마을 등불 맥동 강도 (0..1). */
  readonly lanternPulseAmp: number;
  /** 마을 등불 맥동 속도 (rad/s). */
  readonly lanternPulseSpeed: number;
  /** 마을 등불 기본 스케일 배율. */
  readonly lanternScale: number;
  /** 주간에도 등불 발광을 유지하는 최소 가시도 (0..1). */
  readonly lanternDayFloor: number;
  /** 창문 불빛 색 (hex). */
  readonly windowHex: number;
  /** 창문 불빛 기본 강도 (0..1.5). */
  readonly windowIntensity: number;
  /** 창문 불빛 맥동 진폭 (0..0.6). */
  readonly windowPulseAmp: number;
  /** 창문 불빛 맥동 속도 (rad/s). */
  readonly windowPulseSpeed: number;
  /** 주간 창문 불빛 최소 가시도 (0..1). */
  readonly windowDayFloor: number;
  /** 굴뚝 연기 색 (hex). */
  readonly smokeHex: number;
  /** 굴뚝 연기 불투명도/강도 배율. */
  readonly smokeOpacity: number;
  /** 굴뚝 연기 상승 빈도 배율 (속도). */
  readonly smokeFrequency: number;
  /** 굴뚝 연기 퍼프 크기 배율. */
  readonly smokeScale: number;
  /** 굴뚝 당 고품질(high/auto) 연기 퍼프 수. */
  readonly smokePuffsPerChimney: number;
  /** 굴뚝 당 절전(eco) 연기 퍼프 수. */
  readonly smokePuffsPerChimneyEco: number;
  /** 항공 마을 핀 상태 점 시그널 토큰. */
  readonly signalTone: VillageAuraSignalTone;
}

const VILLAGE_AURA_PALETTES: Readonly<Record<VillageAuraWorkState, VillageAuraPalette>> = {
  error: {
    lanternHex: 0xfb7185,
    lanternPulseAmp: 0.34,
    lanternPulseSpeed: 5.2,
    lanternScale: 1.28,
    lanternDayFloor: 0.78,
    windowHex: 0xfda4af,
    windowIntensity: 1.25,
    windowPulseAmp: 0.42,
    windowPulseSpeed: 4.8,
    windowDayFloor: 0.72,
    smokeHex: 0x6b4248,
    smokeOpacity: 0.92,
    smokeFrequency: 1.48,
    smokeScale: 1.22,
    smokePuffsPerChimney: 4,
    smokePuffsPerChimneyEco: 1,
    signalTone: "coral",
  },
  attention: {
    lanternHex: 0xfbbf24,
    lanternPulseAmp: 0.28,
    lanternPulseSpeed: 3.4,
    lanternScale: 1.22,
    lanternDayFloor: 0.72,
    windowHex: 0xffe082,
    windowIntensity: 1.18,
    windowPulseAmp: 0.34,
    windowPulseSpeed: 3.1,
    windowDayFloor: 0.66,
    smokeHex: 0xf4dca8,
    smokeOpacity: 0.88,
    smokeFrequency: 1.24,
    smokeScale: 1.12,
    smokePuffsPerChimney: 3,
    smokePuffsPerChimneyEco: 1,
    signalTone: "warn",
  },
  working: {
    lanternHex: 0x38bdf8,
    lanternPulseAmp: 0.18,
    lanternPulseSpeed: 2.3,
    lanternScale: 1.14,
    lanternDayFloor: 0.62,
    windowHex: 0xfff2c6,
    windowIntensity: 1.08,
    windowPulseAmp: 0.18,
    windowPulseSpeed: 2.1,
    windowDayFloor: 0.54,
    smokeHex: 0xf1f5f9,
    smokeOpacity: 0.84,
    smokeFrequency: 1.34,
    smokeScale: 1.08,
    smokePuffsPerChimney: 3,
    smokePuffsPerChimneyEco: 1,
    signalTone: "aurora",
  },
  idle: {
    lanternHex: 0xfde68a,
    lanternPulseAmp: 0.06,
    lanternPulseSpeed: 0.9,
    lanternScale: 0.86,
    lanternDayFloor: 0.0,
    windowHex: 0xffcc70,
    windowIntensity: 0.72,
    windowPulseAmp: 0.05,
    windowPulseSpeed: 0.75,
    windowDayFloor: 0.0,
    smokeHex: 0xd8e2ec,
    smokeOpacity: 0.48,
    smokeFrequency: 0.68,
    smokeScale: 0.78,
    smokePuffsPerChimney: 1,
    smokePuffsPerChimneyEco: 0,
    signalTone: "muted",
  },
};

const SKY_PIN_PRIORITY: Readonly<Record<VillageAuraWorkState, number>> = {
  attention: 0,
  working: 1,
  error: 2,
  idle: 3,
};

function mapCommodoreKindToAuraState(kind: CommodoreStatusKind): VillageAuraWorkState {
  switch (kind) {
    case "decision":
      return "attention";
    case "running":
    case "queued":
      return "working";
    case "error":
      return "error";
    case "idle":
      return "idle";
  }
}

function resolveActorStatusKind(actor: WorldActorSpec): CommodoreStatusKind {
  const askCount = actor.askCount ?? 0;
  if (actor.needsAttention === true || actor.state === "decision" || askCount > 0) {
    return "decision";
  }
  if (actor.state === "running") return "running";
  if (actor.state === "awaiting") return "queued";
  if (actor.state === "error") return "error";
  return "idle";
}

/**
 * 마을 스펙과 (선택적) 액터 목록으로부터 Living Village Aura 작업 상태를 판별한다.
 * P0-2 통일 우선순위: 확인 필요(`decision`) > 작업 중/전달 대기(`running`/`queued`) > 오류(`error`) > 대기(`idle`).
 */
export function resolveVillageAuraState(
  village: WorldVillageSpec,
  actors?: readonly WorldActorSpec[],
): VillageAuraWorkState {
  let highestKind: CommodoreStatusKind = "idle";
  let highestPrio = COMMODORE_STATUS_PRIORITY.idle;

  if (actors) {
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i]!;
      if (a.commodoreId !== village.commodoreId) continue;
      const cand = resolveActorStatusKind(a);
      const prio = COMMODORE_STATUS_PRIORITY[cand];
      if (prio > highestPrio) {
        highestPrio = prio;
        highestKind = cand;
        if (cand === "decision") return "attention";
      }
    }
  }

  if (village.needsAttention || village.openAsksCount > 0) {
    return "attention";
  }
  for (let i = 0; i < village.districts.length; i += 1) {
    if (village.districts[i]!.needsAttention) {
      return "attention";
    }
  }

  if (highestPrio < COMMODORE_STATUS_PRIORITY.running) {
    let hasRunning = Boolean(village.workStep) || village.activeObjectiveCount > 0;
    if (!hasRunning) {
      for (let i = 0; i < village.districts.length; i += 1) {
        if (village.districts[i]!.activeWorkStep) {
          hasRunning = true;
          break;
        }
      }
    }
    if (hasRunning) {
      highestPrio = COMMODORE_STATUS_PRIORITY.running;
      highestKind = "running";
    }
  }

  if (highestPrio < COMMODORE_STATUS_PRIORITY.error) {
    let hasErr = village.hasError;
    if (!hasErr) {
      for (let i = 0; i < village.districts.length; i += 1) {
        if (village.districts[i]!.hasError) {
          hasErr = true;
          break;
        }
      }
    }
    if (hasErr) {
      highestKind = "error";
    }
  }

  return mapCommodoreKindToAuraState(highestKind);
}

export function getVillageAuraPalette(state: VillageAuraWorkState): VillageAuraPalette {
  return VILLAGE_AURA_PALETTES[state];
}

export function getVillageSkyPinPriority(state: VillageAuraWorkState): number {
  return SKY_PIN_PRIORITY[state];
}
