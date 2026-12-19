import type { CommodoreStatusKind } from "../shared/commodore-status-projection.js";
import type { WorldActorSpec, WorldVillageSpec } from "../shared/world-types.js";

/**
 * 마을 작업 상태 오라 분류 (P2-4 Living Village Aura).
 *
 * 기본 콘솔(`commodoreMongleState`)과 동일한 우선순위
 * (`error/retrying > attention > working > idle`)로 마을 오라와 항공 핀을 투영한다.
 * 시작 전(`fresh`)·유휴 목표 수나 전달 대기(`queued`)는 `working`으로 승격하지 않는다.
 */
export type VillageAuraWorkState = "error" | "attention" | "working" | "idle";

export type VillageWorkSource = "none" | "commodore" | "team" | "both";

export interface ResolvedVillageSkyPinStatus {
  readonly auraState: VillageAuraWorkState;
  readonly kind: CommodoreStatusKind;
  readonly isRetrying: boolean;
  readonly workSource: VillageWorkSource;
}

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
  error: 0,
  attention: 1,
  working: 2,
  idle: 3,
};

function mapCommodoreKindToAuraState(kind: CommodoreStatusKind): VillageAuraWorkState {
  switch (kind) {
    case "error":
      return "error";
    case "decision":
      return "attention";
    case "running":
      return "working";
    case "queued":
    case "idle":
      return "idle";
  }
}

function resolveActorStatusKind(actor: WorldActorSpec): CommodoreStatusKind {
  if (actor.state === "error" || actor.isRetrying === true) return "error";
  const askCount = actor.askCount ?? 0;
  if (actor.needsAttention === true || actor.state === "decision" || askCount > 0) {
    return "decision";
  }
  if (actor.state === "running") return "running";
  if (actor.state === "awaiting") return "queued";
  return "idle";
}

/**
 * 마을의 실제 작업 주체(사령관 본인 턴 vs 소속 팀 실행 중 세션)를 분리 판별한다.
 * 시작 전(`fresh`)·유휴 미완료 목표 수(`activeObjectiveCount`)와 전달 대기(`queued`)는 작업 중으로 보지 않는다.
 */
export function resolveVillageWorkSource(
  village: WorldVillageSpec,
  actors?: readonly WorldActorSpec[],
): VillageWorkSource {
  let commodoreWorking = village.commodoreRunning === true || Boolean(village.workStep);
  let teamWorking = village.teamWorking === true || Boolean(village.teamWorkStep);

  if (!teamWorking) {
    for (let i = 0; i < village.districts.length; i += 1) {
      const d = village.districts[i]!;
      if (d.hasRunningWork === true || Boolean(d.activeWorkStep)) {
        // 단독 구역에서 사령관 본인의 workStep만 투영된 경우와 소속 팀 작업을 구분한다.
        const isSoloCommodoreMirror =
          village.districts.length === 1
          && commodoreWorking
          && d.activeWorkStep === village.workStep
          && !village.teamWorking
          && !village.teamWorkStep;
        if (!isSoloCommodoreMirror) {
          teamWorking = true;
          break;
        }
      }
    }
  }

  if (actors) {
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i]!;
      if (a.commodoreId !== village.commodoreId) continue;
      if (a.role === "commodore") {
        if (a.state === "running" || Boolean(a.workStep)) {
          commodoreWorking = true;
        }
      } else if (a.state === "running") {
        teamWorking = true;
      }
    }
  }

  if (commodoreWorking && teamWorking) return "both";
  if (commodoreWorking) return "commodore";
  if (teamWorking) return "team";
  return "none";
}

/**
 * 마을 스펙과 (선택적) 액터 목록으로부터 항공 핀 및 오라의 상세 상태를 판별한다.
 * 오류·재시도(`error`/`retrying`) > 확인 필요(`decision`) > 실제 작업(`running`, 본인/팀 구분) > 전달 대기(`queued`)·대기(`idle`).
 */
export function resolveVillageSkyPinStatus(
  village: WorldVillageSpec,
  actors?: readonly WorldActorSpec[],
): ResolvedVillageSkyPinStatus {
  const workSource = resolveVillageWorkSource(village, actors);

  let hasError = village.hasError || village.isRetrying === true;
  let isRetrying = village.isRetrying === true;
  let hasAttention = village.needsAttention || village.openAsksCount > 0;
  let isQueued = village.commodoreQueued === true;

  for (let i = 0; i < village.districts.length; i += 1) {
    const d = village.districts[i]!;
    if (d.hasError) hasError = true;
    if (d.needsAttention) hasAttention = true;
  }

  if (actors) {
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i]!;
      if (a.commodoreId !== village.commodoreId) continue;
      if (a.role === "commodore" && a.isRetrying === true) isRetrying = true;
      const cand = resolveActorStatusKind(a);
      if (cand === "error") hasError = true;
      else if (cand === "decision") hasAttention = true;
      else if (cand === "queued" && a.role === "commodore") isQueued = true;
    }
  }

  let kind: CommodoreStatusKind;
  if (hasError) {
    kind = "error";
  } else if (hasAttention) {
    kind = "decision";
  } else if (workSource !== "none") {
    kind = "running";
  } else if (isQueued) {
    kind = "queued";
  } else {
    kind = "idle";
  }

  return {
    auraState: mapCommodoreKindToAuraState(kind),
    kind,
    isRetrying: kind === "error" && isRetrying,
    workSource,
  };
}

/**
 * 마을 스펙과 (선택적) 액터 목록으로부터 Living Village Aura 작업 상태를 판별한다.
 * 기본 콘솔 우선순위: 오류·재시도(`error`) > 확인 필요(`attention`) > 실제 작업 중(`working`) > 대기(`idle`).
 */
export function resolveVillageAuraState(
  village: WorldVillageSpec,
  actors?: readonly WorldActorSpec[],
): VillageAuraWorkState {
  return resolveVillageSkyPinStatus(village, actors).auraState;
}

export function getVillageAuraPalette(state: VillageAuraWorkState): VillageAuraPalette {
  return VILLAGE_AURA_PALETTES[state];
}

export function getVillageSkyPinPriority(state: VillageAuraWorkState): number {
  return SKY_PIN_PRIORITY[state];
}
