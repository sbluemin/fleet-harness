import {
  COLUMN_SPLIT_SPRING_OMEGA,
  evaluateCriticallyDampedSpring,
} from "../../../core/client/src/chrome/pane/column-split-spring.js";

/** 도킹 목표 패널 카드의 최소 높이(CSS px). */
export const OBJECTIVE_PANEL_MIN_HEIGHT_PX = 128;
/** 구조 변경(목표 추가·제거·펼침·접힘·섹션·검색·필터) 시 하단 높이 스프링 각진동수(rad/s). */
export const OBJECTIVE_PANEL_STRUCTURAL_OMEGA = COLUMN_SPLIT_SPRING_OMEGA;
/** 실시간 기록 배치 확장 시 완만한 하단 높이 스프링 각진동수(rad/s). */
export const OBJECTIVE_PANEL_LIVE_OMEGA = 15;
/** 실시간 기록 누적 증가량이 이 값 이상이면 디바운스 없이 1회 완만 확장한다(CSS px). */
export const OBJECTIVE_PANEL_LIVE_DELTA_THRESHOLD_PX = 72;
/** 실시간 기록이 임계값 미만으로 증가할 때 확장 전 정지 대기 시간(ms). */
export const OBJECTIVE_PANEL_LIVE_DEBOUNCE_MS = 380;
/** 높이 스프링 정착 위치 허용 오차(CSS px). */
export const OBJECTIVE_PANEL_HEIGHT_POSITION_EPSILON_PX = 0.4;
/** 높이 스프링 정착 속도 허용 오차(CSS px/s). */
export const OBJECTIVE_PANEL_HEIGHT_VELOCITY_EPSILON_PX = 8;

const NORMALIZATION_FLOOR_PX = 1000;

export interface ObjectivePanelHeightSpringSample {
  readonly value: number;
  readonly velocity: number;
  readonly settled: boolean;
}

export interface ObjectivePanelTimelineBounds {
  readonly maxHeightPx: number;
  readonly liveFloorPx: number;
}

export interface LiveHeightStabilizationInput {
  readonly desiredHeightPx: number;
  readonly maxHeightPx: number;
  readonly currentTargetPx: number;
  readonly highWaterHeightPx: number;
  readonly liveLockedAtCap: boolean;
  readonly timelineOverflowing: boolean;
  readonly timelineStickToBottom: boolean;
  readonly composerFocused: boolean;
  readonly pointerOverOtherRow: boolean;
}

export type LiveHeightStabilizationDecision =
  | {
      readonly action: "hold";
      readonly liveLockedAtCap: boolean;
      readonly deferred: boolean;
    }
  | {
      readonly action: "noop";
      readonly liveLockedAtCap: boolean;
    }
  | {
      readonly action: "expand-now";
      readonly targetHeightPx: number;
      readonly highWaterHeightPx: number;
      readonly liveLockedAtCap: boolean;
    }
  | {
      readonly action: "debounce";
      readonly targetHeightPx: number;
    };

export function clampObjectivePanelHeight(heightPx: number, maxHeightPx: number): number {
  const maxPx = Math.max(OBJECTIVE_PANEL_MIN_HEIGHT_PX, maxHeightPx);
  if (!Number.isFinite(heightPx)) return OBJECTIVE_PANEL_MIN_HEIGHT_PX;
  return Math.min(maxPx, Math.max(OBJECTIVE_PANEL_MIN_HEIGHT_PX, heightPx));
}

/**
 * 가용 패널 높이에 맞춰 펼친 목표 타임라인의 상한과 진행 중 목표 안정 바닥(Soft Floor)을 계산한다.
 */
export function computeObjectivePanelTimelineBounds(maxPanelHeightPx: number): ObjectivePanelTimelineBounds {
  const maxH = Math.max(OBJECTIVE_PANEL_MIN_HEIGHT_PX, maxPanelHeightPx);
  const maxHeightPx = Math.max(160, Math.min(400, Math.round(maxH * 0.58)));
  const liveFloorPx = Math.min(maxHeightPx, Math.max(140, Math.min(220, Math.round(maxH * 0.36))));
  return { maxHeightPx, liveFloorPx };
}

/**
 * `evaluateCriticallyDampedSpring`을 픽셀 높이 도메인으로 정규화해 평가한다.
 * 임계 감쇠 특성으로 오버슈트 없이 목표 높이에 정착하며, 도중 반전 시 현재 위치·속도를 연속 승계한다.
 */
export function evaluateObjectivePanelHeightSpring(
  fromPx: number,
  speedPx: number,
  targetPx: number,
  elapsedSeconds: number,
  maxHeightPx: number,
  omega = OBJECTIVE_PANEL_STRUCTURAL_OMEGA,
): ObjectivePanelHeightSpringSample {
  const maxPx = Math.max(OBJECTIVE_PANEL_MIN_HEIGHT_PX, maxHeightPx);
  const clampedTarget = clampObjectivePanelHeight(targetPx, maxPx);
  const scale = Math.max(NORMALIZATION_FLOOR_PX, maxPx, fromPx, clampedTarget);
  const sample = evaluateCriticallyDampedSpring(
    fromPx / scale,
    speedPx / scale,
    clampedTarget / scale,
    elapsedSeconds,
    omega,
  );
  const value = clampObjectivePanelHeight(sample.value * scale, maxPx);
  const velocity = sample.velocity * scale;
  const settled = sample.settled
    || (
      Math.abs(value - clampedTarget) < OBJECTIVE_PANEL_HEIGHT_POSITION_EPSILON_PX
      && Math.abs(velocity) < OBJECTIVE_PANEL_HEIGHT_VELOCITY_EPSILON_PX
    );
  if (settled) {
    return { value: clampedTarget, velocity: 0, settled: true };
  }
  return { value, velocity, settled: false };
}

/**
 * 펼친 목표에 실시간 기록(자문·스트리밍·흐름 갱신)이 유입될 때의 4단계 안정화 판정:
 * - 규칙 A(안정 바닥): CSS `has-live-floor`로 펼침 시 1회 선확보
 * - 규칙 B(배치·임계값): 누적 증가 `>= 72px` 또는 상한 도달 시 즉시 1회 완만 확장, 그 외 `380ms` 디바운스
 * - 규칙 C(상한 잠금·조작 보호): 패널/타임라인 상한 도달, 위로 스크롤해 과거 읽기, 인라인 입력 중, 다른 행 호버 중 확장 보류
 * - 규칙 D(단방향 성장): 펼친 동안 High-Water Mark 미만으로 축소하지 않음(접힘/전환 시 구조 채널에서 회수)
 */
export function decideLiveHeightStabilization(
  input: LiveHeightStabilizationInput,
): LiveHeightStabilizationDecision {
  const maxH = Math.max(OBJECTIVE_PANEL_MIN_HEIGHT_PX, input.maxHeightPx);
  const desiredH = clampObjectivePanelHeight(input.desiredHeightPx, maxH);
  const atCap = desiredH >= maxH - 1 || input.timelineOverflowing;
  const nextLockedAtCap = input.liveLockedAtCap || atCap;

  const interactionHeld = !input.timelineStickToBottom
    || input.composerFocused
    || input.pointerOverOtherRow;

  if (
    input.liveLockedAtCap
    || input.currentTargetPx >= maxH - 1
    || input.timelineOverflowing
    || interactionHeld
  ) {
    const effective = Math.max(input.highWaterHeightPx, desiredH);
    return {
      action: "hold",
      liveLockedAtCap: nextLockedAtCap,
      deferred: interactionHeld && !nextLockedAtCap && effective - input.currentTargetPx >= 2,
    };
  }

  const effectiveTarget = Math.max(input.highWaterHeightPx, desiredH);
  const delta = effectiveTarget - input.currentTargetPx;
  if (delta < 2) {
    return { action: "noop", liveLockedAtCap: nextLockedAtCap };
  }

  if (delta >= OBJECTIVE_PANEL_LIVE_DELTA_THRESHOLD_PX || effectiveTarget >= maxH - 1) {
    return {
      action: "expand-now",
      targetHeightPx: effectiveTarget,
      highWaterHeightPx: effectiveTarget,
      liveLockedAtCap: effectiveTarget >= maxH - 1,
    };
  }

  return { action: "debounce", targetHeightPx: effectiveTarget };
}
