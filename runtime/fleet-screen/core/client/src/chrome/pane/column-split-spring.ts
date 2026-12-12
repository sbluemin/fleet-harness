/**
 * 오른쪽 분할 패널(사령관 목표 패널·플릿 브라우저 패널) 전환용 해석적 임계 감쇠 스프링(`omega = 20` rad/s).
 * 열기·닫기 도중 반전해도 현재 위치(`from`)와 속도(`speed`)를 그대로 승계해
 * 위치 점프나 속도 불연속 없이 되돌아간다.
 */

export const COLUMN_SPLIT_SPRING_OMEGA = 20;
export const COLUMN_SPLIT_SPRING_POSITION_EPSILON = 0.00045;
export const COLUMN_SPLIT_SPRING_VELOCITY_EPSILON = 0.012;
export const COLUMN_SPLIT_OPACITY_GAIN = 3.3;

export interface ColumnSplitSpringSample {
  readonly value: number;
  readonly velocity: number;
  readonly settled: boolean;
}

export function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

export function mixScalar(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

/**
 * 진행률 `0..1`에서 분할 패널 내부 트랙·서랍 카드의 불투명도를 계산한다(`clamp(p * 3.3)`).
 */
export function columnSplitOpacity(progress: number): number {
  return clampUnit(progress * COLUMN_SPLIT_OPACITY_GAIN);
}

/**
 * `elapsedSeconds` 경과 시점의 임계 감쇠 스프링 위치·속도·정착 여부를 계산한다.
 */
export function evaluateCriticallyDampedSpring(
  from: number,
  speed: number,
  target: number,
  elapsedSeconds: number,
  omega = COLUMN_SPLIT_SPRING_OMEGA,
): ColumnSplitSpringSample {
  const time = Math.max(0, elapsedSeconds);
  const d = from - target;
  const k = speed + omega * d;
  const q = Math.exp(-omega * time);
  const value = clampUnit(target + (d + k * time) * q);
  const velocity = (speed - omega * k * time) * q;
  if (
    Math.abs(value - target) < COLUMN_SPLIT_SPRING_POSITION_EPSILON
    && Math.abs(velocity) < COLUMN_SPLIT_SPRING_VELOCITY_EPSILON
  ) {
    return { value: target, velocity: 0, settled: true };
  }
  return { value, velocity, settled: false };
}
