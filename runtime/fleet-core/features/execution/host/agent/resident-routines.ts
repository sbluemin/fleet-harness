import type { CommodoreRoutine } from "@fleet-console/protocol/features/commodore/shared/contracts/types";

/** 지역 달력은 날짜를 더해 DST를 따르고, 간격은 생성/수정 시점의 고정 위상을 잇는다. 지난 반복은 재생하지 않는다. */
export function nextRoutineAt(routine: CommodoreRoutine, after: number): number | null {
  if (!routine.enabled) return null;
  const schedule = routine.schedule;
  if (schedule.kind === "once") return Math.max(after, schedule.at);
  if (schedule.kind === "every") {
    const interval = schedule.minutes * 60_000;
    const anchor = routine.updatedAt;
    return anchor + Math.max(1, Math.floor((after - anchor) / interval) + 1) * interval;
  }
  const [hour, minute] = schedule.time.split(":").map(Number);
  for (let offset = 0; offset <= 7; offset += 1) {
    const date = new Date(after);
    date.setDate(date.getDate() + offset);
    date.setHours(hour!, minute!, 0, 0);
    if (schedule.days.includes(date.getDay()) && date.getTime() > after) return date.getTime();
  }
  return null;
}

interface RoutineTimerOptions {
  readonly now: () => number;
  readonly onTimer: (at: number) => void;
  readonly unref?: boolean;
}

/** 상주 세션이 바뀌어도 유지되는 실행 예정 시각과 타이머. 실제 소비 시점은 각 역할이 결정한다. */
export class ResidentRoutineScheduler {
  private times = new Map<string, { readonly at: number; readonly revision: string }>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  status() {
    return {
      routineTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      routineNextRuns: Object.fromEntries([...this.times].map(([id, value]) => [id, value.at])),
    };
  }

  cancel() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 타이머 옵션이 없으면 꺼지거나 삭제된 루틴만 걷고 나머지 예약은 보존한다. */
  schedule(routines: readonly CommodoreRoutine[], options: RoutineTimerOptions | null): number | undefined {
    this.cancel();
    const enabled = routines.filter((routine) => routine.enabled);
    const ids = new Set(enabled.map((routine) => routine.id));
    for (const id of this.times.keys()) if (!ids.has(id)) this.times.delete(id);
    if (!options) return;

    // 다른 루틴의 변경이나 일시 중단 중에 도래한 예약을 다음 주기로 밀지 않는다.
    for (const routine of enabled) {
      const revision = JSON.stringify([routine.updatedAt, routine.schedule]);
      if (this.times.get(routine.id)?.revision === revision) continue;
      const at = nextRoutineAt(routine, options.now());
      if (at !== null) this.times.set(routine.id, { at, revision });
    }
    if (!this.times.size) return;
    const at = Math.min(...Array.from(this.times.values(), (item) => item.at));
    // 타이머 한도를 넘긴 예약은 일찍 깨어나므로 역할별로 기한을 다시 확인한다.
    const delay = Math.min(Math.max(0, at - options.now()), 2_147_483_647);
    this.timer = setTimeout(() => {
      this.timer = null;
      options.onTimer(at);
    }, delay);
    if (options.unref) this.timer.unref?.();
    return at;
  }

  due(routines: readonly CommodoreRoutine[], now: () => number) {
    return routines.filter((routine) => routine.enabled && (this.times.get(routine.id)?.at ?? Infinity) <= now());
  }

  /** 저장 이벤트가 동기적으로 재예약할 수 있어 먼저 소비하고, 저장 실패 시 복구할 수 있게 한다. */
  consume(due: readonly CommodoreRoutine[]): () => void {
    const previous = new Map(this.times);
    for (const routine of due) this.times.delete(routine.id);
    return () => { this.times = previous; };
  }
}
