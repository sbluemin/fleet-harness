/** 오래 걸리는 재건을 여러 프레임에 나눠 끝까지 밀어 준다. */

/** 한 프레임에 쓰는 시간(ms). */
const FRAME_BUDGET_MS = 6;
/** 요청이 이만큼(ms) 밀리면 몫을 늘려 서둘러 끝낸다. */
const MAX_WAIT_MS = 600;
const OVERDUE_BUDGET_MS = 24;

export interface SliceJob {
  /** 하던 일을 버리고 새로 시작한다. 밀린 시간은 버린 일의 것을 이어 센다. */
  start(work: Iterator<void, void>, now: number): void;
  /** 이번 프레임 몫만큼 나아간다. 이번에 일이 끝났으면 `true`. */
  step(clock: () => number): boolean;
  /** 남은 일을 지금 모두 끝낸다. */
  finish(): void;
  cancel(): void;
  readonly pending: boolean;
}

export function createSliceJob(): SliceJob {
  let work: Iterator<void, void> | null = null;
  let waitingSince = 0;

  function end(): void {
    work?.return?.();
    work = null;
  }

  return {
    start(next, now) {
      // 밀린 시간은 끝까지 간 적이 없는 첫 요청부터 센다.
      if (!work) waitingSince = now;
      end();
      work = next;
    },
    step(clock) {
      if (!work) return false;
      const begin = clock();
      const deadline = begin + (begin - waitingSince > MAX_WAIT_MS ? OVERDUE_BUDGET_MS : FRAME_BUDGET_MS);
      do {
        if (work.next().done) {
          work = null;
          return true;
        }
      } while (clock() < deadline);
      return false;
    },
    finish() {
      while (work && !work.next().done);
      work = null;
    },
    cancel: end,
    get pending() {
      return work !== null;
    },
  };
}
