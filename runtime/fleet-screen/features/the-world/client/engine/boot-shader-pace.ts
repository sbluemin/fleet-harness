/**
 * 월드에 들어갈 때 셰이더를 한 프레임에 몇 개 넘길지 정한다.
 *
 * 넘기는 비용은 환경마다 크게 다르다. 드라이버가 뒤에서 컴파일하면 하나에 1ms도 안 걸리지만, 넘기는 순간 멈추는 환경도 있다.
 * 그래서 적게 시작해 실제로 걸린 시간을 재며 늘리고, 하나가 오래 걸리면 처음 개수로 돌아간다.
 */

/** 처음 개수이자, 느린 환경에서 돌아가는 개수. */
export const SHADERS_PER_FRAME_MIN = 2;
const SHADERS_PER_FRAME_MAX = 32;
/** 끝나기를 기다리는 셰이더의 상한. 드라이버의 컴파일 대기열을 채워 다른 화면까지 멈추게 하지 않는다. */
export const SHADERS_IN_FLIGHT_MAX = 48;
/** 하나를 넘기는 데 이보다 오래 걸리면 넘기는 순간 멈추는 환경으로 본다. */
const SLOW_SUBMIT_MS = 4;
/** 느린 환경에서 한 프레임에 쓰는 시간. */
const SLOW_FRAME_BUDGET_MS = 3.5;
/** 빠른 환경에서 한 프레임에 쓰는 시간. 프레임 간격의 절반을 넘지 않아 진입 연출과 콘솔이 그릴 시간을 남긴다. */
const FRAME_BUDGET_MIN_MS = 6;
const FRAME_BUDGET_MAX_MS = 16;
const FRAME_SHARE = 0.5;

export interface ShaderPace {
  /** 이번 프레임을 연다. */
  beginFrame(now: number): void;
  /** 하나 더 넘겨도 되는지. 매번 넘기기 직전에 묻는다. */
  canSubmit(now: number, inFlight: number): boolean;
  /** 하나를 넘기는 데 걸린 시간을 알린다. */
  submitted(costMs: number): void;
  endFrame(): void;
}

export function createShaderPace(): ShaderPace {
  let limit = SHADERS_PER_FRAME_MIN;
  let slow = false;
  let frameStart = 0;
  let previousStart: number | null = null;
  let budget = SLOW_FRAME_BUDGET_MS;
  let count = 0;
  let worst = 0;
  return {
    beginFrame(now) {
      const interval = previousStart === null ? 0 : now - previousStart;
      previousStart = now;
      frameStart = now;
      count = 0;
      worst = 0;
      budget = slow ? SLOW_FRAME_BUDGET_MS : Math.min(FRAME_BUDGET_MAX_MS, Math.max(FRAME_BUDGET_MIN_MS, interval * FRAME_SHARE));
    },
    canSubmit(now, inFlight) {
      if (inFlight >= SHADERS_IN_FLIGHT_MAX || count >= limit) return false;
      return count === 0 || now - frameStart < budget;
    },
    submitted(costMs) {
      count += 1;
      worst = Math.max(worst, costMs);
      if (costMs > SLOW_SUBMIT_MS) limit = SHADERS_PER_FRAME_MIN;
    },
    endFrame() {
      slow = worst > SLOW_SUBMIT_MS;
      if (count === 0) return;
      limit = slow ? SHADERS_PER_FRAME_MIN : count >= limit ? Math.min(SHADERS_PER_FRAME_MAX, limit * 2) : limit;
    },
  };
}

/**
 * 지금 넘길 수 있는 첫 항목을 `waiting`에서 꺼낸다. 컴파일이 끝나지 않은 재질을 쓰는 항목은 순서를 지키며 남긴다.
 * 남긴 항목을 나중에 따로 넘기면 걸린 시간을 재지 못해 예산 밖으로 몰리므로, 다시 이 함수를 거치게 한다.
 */
export function takeSubmittable<T>(waiting: T[], materialsOf: (item: T) => readonly number[], busy: ReadonlySet<number>): T | null {
  // 앞에 남긴 항목과 같은 재질을 쓰는 것이 앞지르지 않게 한다.
  const held = new Set(busy);
  for (let i = 0; i < waiting.length; i += 1) {
    const materials = materialsOf(waiting[i]!);
    if (materials.some((id) => held.has(id))) {
      for (const id of materials) held.add(id);
      continue;
    }
    return waiting.splice(i, 1)[0]!;
  }
  return null;
}
