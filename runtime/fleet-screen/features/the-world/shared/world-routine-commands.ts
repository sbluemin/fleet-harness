import type { ConsoleLocale } from "@fleet-console/i18n";
import type {
  CommodoreRoutine,
  CommodoreRunStatus,
  RoutineSchedule,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import type {
  WorldRoutineItem,
  WorldRoutineOutcome,
  WorldRoutineRuntimeState,
  WorldRoutineTranscriptSignal,
} from "./world-types.js";

/**
 * 인월드 함대 루틴 관제 보드·마을 풍차용 순수 투영 및 구조화 지시문 빌더.
 *
 * - 일시정지·재개·삭제는 기존 Console HTTP API(`routine-toggle`·`routine-remove`)를 직접 호출한다.
 * - 생성·수정·즉시 실행은 더 월드 밖 서버 API 수정 없이 기존 `commodore/message` 경로로
 *   명확한 구조화 지시문을 보내 사령관이 `console_routines` 도구/즉시 턴으로 완결하게 한다.
 * - 보안 불변식: 원시 파일시스템 경로(`path`)는 지시문·스펙 어디에도 싣지 않는다.
 */

export type WorldRoutinePresetId =
  | "daily_0900"
  | "weekdays_0900"
  | "every_60m"
  | "every_240m"
  | "once_in_1h"
  | "custom";

export interface WorldRoutineCreateInput {
  readonly commodoreId: string;
  readonly commodoreName: string;
  readonly districtLabel?: string | null | undefined;
  readonly theaterId?: string | null | undefined;
  readonly name: string;
  readonly task: string;
  readonly schedule: RoutineSchedule;
}

export interface WorldRoutineEditInput {
  readonly routineId: string;
  readonly currentName: string;
  readonly name: string;
  readonly task: string;
  readonly schedule: RoutineSchedule;
}

export interface WorldRoutineRunNowInput {
  readonly routineId: string;
  readonly name: string;
  readonly task: string;
}

/** 턴 시작 직전 `lastRunAt`이 기록되는 간격을 고려한 실행 중 추론 창(15분). */
const ACTIVE_ROUTINE_RUN_WINDOW_MS = 15 * 60_000;

function formatLocalDayKey(epochMs: number, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(epochMs);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(epochMs);
  }
}

export function isTimestampToday(epochMs: number | null | undefined, nowMs: number, timeZone?: string): boolean {
  if (typeof epochMs !== "number" || !Number.isFinite(epochMs)) return false;
  return formatLocalDayKey(epochMs, timeZone) === formatLocalDayKey(nowMs, timeZone);
}

export function formatRoutineScheduleSummary(
  schedule: RoutineSchedule,
  locale: ConsoleLocale | undefined,
  timeZone?: string,
): string {
  const isEn = locale === "en";
  const intlLocale = isEn ? "en-US" : "ko-KR";
  if (schedule.kind === "every") {
    if (schedule.minutes % 60 === 0) {
      const hours = schedule.minutes / 60;
      return isEn ? `Every ${hours}h` : `${hours}시간마다`;
    }
    return isEn ? `Every ${schedule.minutes}m` : `${schedule.minutes}분마다`;
  }
  if (schedule.kind === "once") {
    const formatted = new Intl.DateTimeFormat(intlLocale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    }).format(schedule.at);
    return isEn ? `Once · ${formatted}` : `1회 · ${formatted}`;
  }
  const [rawH, rawM] = schedule.time.split(":").map(Number);
  const hour = Number.isFinite(rawH) ? rawH! : 9;
  const minute = Number.isFinite(rawM) ? rawM! : 0;
  const timeText = new Intl.DateTimeFormat(intlLocale, {
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(2024, 0, 7, hour, minute));
  const days = [...schedule.days].sort((a, b) => a - b);
  const dayLabel = days.length === 7
    ? (isEn ? "Daily" : "매일")
    : days.join(",") === "1,2,3,4,5"
      ? (isEn ? "Weekdays" : "평일")
      : days
          .map((d) => new Intl.DateTimeFormat(intlLocale, { weekday: "short" }).format(new Date(2024, 0, 7 + d)))
          .join("·");
  return `${dayLabel} ${timeText}`;
}

export function formatRoutineScheduleDirective(
  schedule: RoutineSchedule,
  locale: ConsoleLocale | undefined,
  timeZone?: string,
): string {
  const isEn = locale === "en";
  if (schedule.kind === "every") {
    return isEn
      ? `every ${schedule.minutes} minutes (schedule: { kind: "every", minutes: ${schedule.minutes} })`
      : `${schedule.minutes}분마다 (schedule: { kind: "every", minutes: ${schedule.minutes} })`;
  }
  if (schedule.kind === "once") {
    const human = new Intl.DateTimeFormat(isEn ? "en-US" : "ko-KR", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      ...(timeZone ? { timeZone } : {}),
    }).format(schedule.at);
    return isEn
      ? `once at ${human} (schedule: { kind: "once", at: ${schedule.at} })`
      : `1회 실행 ${human} (schedule: { kind: "once", at: ${schedule.at} })`;
  }
  const days = [...schedule.days].sort((a, b) => a - b);
  return isEn
    ? `daily at ${schedule.time} on days [${days.join(",")}] (schedule: { kind: "daily", time: "${schedule.time}", days: [${days.join(",")}] })`
    : `정기 ${schedule.time} / 요일 [${days.join(",")}] (schedule: { kind: "daily", time: "${schedule.time}", days: [${days.join(",")}] })`;
}

export function buildPresetSchedule(preset: Exclude<WorldRoutinePresetId, "custom">, nowMs = Date.now()): RoutineSchedule {
  switch (preset) {
    case "daily_0900":
      return { kind: "daily", time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] };
    case "weekdays_0900":
      return { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] };
    case "every_60m":
      return { kind: "every", minutes: 60 };
    case "every_240m":
      return { kind: "every", minutes: 240 };
    case "once_in_1h":
      return { kind: "once", at: Math.round((nowMs + 60 * 60_000) / 60_000) * 60_000 };
  }
}

export function buildCreateRoutineMessage(
  input: WorldRoutineCreateInput,
  locale: ConsoleLocale | undefined,
  timeZone?: string,
): string {
  const isEn = locale === "en";
  const name = input.name.trim().slice(0, 60);
  const task = input.task.trim().slice(0, 1000);
  const scheduleLine = formatRoutineScheduleDirective(input.schedule, locale, timeZone);
  const districtLine = input.districtLabel
    ? (isEn
        ? `Target district: ${input.districtLabel}${input.theaterId ? ` (theaterId: ${input.theaterId})` : ""}`
        : `대상 구역: ${input.districtLabel}${input.theaterId ? ` (theaterId: ${input.theaterId})` : ""}`)
    : null;
  const lines = [
    isEn ? `[Fleet Routine Hub · Create Routine]` : `[함대 루틴 관제 · 루틴 생성]`,
    isEn ? `Name: ${name}` : `이름: ${name}`,
    ...(districtLine ? [districtLine] : []),
    isEn ? `Schedule: ${scheduleLine}` : `일정: ${scheduleLine}`,
    isEn ? `Task: ${task}` : `지시문: ${task}`,
    isEn
      ? `Register this routine right away using your routines tool (action: "add").`
      : `위 설정으로 routines 도구(action: "add")를 호출해 루틴을 바로 등록해 줘.`,
  ];
  return lines.join("\n");
}

export function buildEditRoutineMessage(
  input: WorldRoutineEditInput,
  locale: ConsoleLocale | undefined,
  timeZone?: string,
): string {
  const isEn = locale === "en";
  const name = input.name.trim().slice(0, 60);
  const task = input.task.trim().slice(0, 1000);
  const scheduleLine = formatRoutineScheduleDirective(input.schedule, locale, timeZone);
  const lines = [
    isEn
      ? `[Fleet Routine Hub · Update Routine] ${input.currentName} (routineId: ${input.routineId})`
      : `[함대 루틴 관제 · 루틴 수정] ${input.currentName} (routineId: ${input.routineId})`,
    isEn ? `New name: ${name}` : `새 이름: ${name}`,
    isEn ? `New schedule: ${scheduleLine}` : `새 일정: ${scheduleLine}`,
    isEn ? `New task: ${task}` : `새 지시문: ${task}`,
    isEn
      ? `Update this routine right away using your routines tool (action: "update", routineId: "${input.routineId}").`
      : `위 설정으로 routines 도구(action: "update", routineId: "${input.routineId}")를 호출해 루틴을 수정해 줘.`,
  ];
  return lines.join("\n");
}

export function buildRunRoutineNowMessage(
  input: WorldRoutineRunNowInput,
  locale: ConsoleLocale | undefined,
): string {
  const isEn = locale === "en";
  const lines = [
    isEn
      ? `[Fleet Routine Hub · Run Now] ${input.name} (routineId: ${input.routineId})`
      : `[함대 루틴 관제 · 즉시 실행] ${input.name} (routineId: ${input.routineId})`,
    isEn ? `Task: ${input.task}` : `지시문: ${input.task}`,
    isEn
      ? `Run this routine immediately right now without waiting for the next scheduled wake, and report the result.`
      : `다음 예약을 기다리지 말고 이 루틴을 지금 즉시 실행한 뒤 결과를 보고해 줘.`,
  ];
  return lines.join("\n");
}

export interface ProjectCommodoreRoutinesInput {
  readonly commodoreId: string;
  readonly commodoreActorId: string;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly villageId: string;
  readonly routines: readonly CommodoreRoutine[];
  readonly run: Pick<CommodoreRunStatus, "phase" | "step" | "reason" | "routineNextRuns" | "routineTimeZone">;
  readonly signal: WorldRoutineTranscriptSignal | null;
  readonly nowMs: number;
}

export interface ProjectCommodoreRoutinesResult {
  readonly items: readonly WorldRoutineItem[];
  readonly enabledCount: number;
  readonly totalCount: number;
  readonly villageRunning: boolean;
  readonly villageNeedsAttention: boolean;
}

/**
 * 한 사령관의 `CommodoreRoutine[]` + `CommodoreRunStatus` + 선택적 기록 신호를
 * 관제 보드 항목과 3D 마을 풍차 상태(`villageRunning` · `villageNeedsAttention`)로 투영한다.
 */
export function projectCommodoreRoutines(input: ProjectCommodoreRoutinesInput): ProjectCommodoreRoutinesResult {
  const { routines, run, signal, nowMs } = input;
  const totalCount = routines.length;
  const enabledCount = routines.filter((r) => r.enabled).length;
  const nextRuns = run.routineNextRuns ?? {};
  const timeZone = run.routineTimeZone;

  const isCommodoreTurning = run.phase === "turn";
  const isCommodoreErrored = run.phase === "error" || run.phase === "retrying";

  // 가장 최근 실행된 루틴(lastRunAt 최대값) 식별
  let latestRunId: string | null = null;
  let latestRunAt = -1;
  for (const r of routines) {
    if (typeof r.lastRunAt === "number" && r.lastRunAt > latestRunAt) {
      latestRunAt = r.lastRunAt;
      latestRunId = r.id;
    }
  }

  // 현재 루틴이 실행 중인지 판정:
  // 1) 기록이 로드된 경우 `activeRoutineTurn === true` (wake:routine 이후 result 미도착)
  // 2) 기록 미로드 시 `phase === "turn"` + 최근 15분 이내 `lastRunAt`이 기록된 활성 루틴 존재
  const hasRecentRunForTurn =
    signal === null
    && isCommodoreTurning
    && latestRunId !== null
    && latestRunAt >= 0
    && (nowMs - latestRunAt) <= ACTIVE_ROUTINE_RUN_WINDOW_MS;
  const activeTurnBySignal = isCommodoreTurning && signal?.activeRoutineTurn === true;

  let anyRoutineRunning = false;
  let anyRoutineAttention = false;

  const items: WorldRoutineItem[] = routines.map((routine) => {
    const nextRunAt = routine.enabled && typeof nextRuns[routine.id] === "number"
      ? nextRuns[routine.id]!
      : null;
    const lastRunAt = typeof routine.lastRunAt === "number" ? routine.lastRunAt : null;

    const isTargetOfActiveRun =
      routine.enabled
      && (
        (hasRecentRunForTurn && routine.id === latestRunId)
        || (
          activeTurnBySignal
          && (
            (latestRunId !== null && routine.id === latestRunId)
            || (latestRunId === null && enabledCount === 1)
          )
        )
      );

    const isRunning = isTargetOfActiveRun;
    if (isRunning) anyRoutineRunning = true;

    let lastOutcome: WorldRoutineOutcome = null;
    let lastError: string | undefined;
    let needsAttention = false;

    if (!isRunning) {
      const isPrimaryTarget =
        (latestRunId !== null && routine.id === latestRunId)
        || (latestRunId === null && routine.enabled && enabledCount === 1);

      if (signal?.lastRoutineOutcome === "error" && isPrimaryTarget) {
        lastOutcome = "error";
        lastError = signal.lastRoutineError ?? run.reason;
        needsAttention = true;
      } else if (isCommodoreErrored && isPrimaryTarget && (signal ? signal.activeRoutineTurn : lastRunAt !== null)) {
        lastOutcome = "error";
        lastError = run.reason ?? signal?.lastRoutineError;
        needsAttention = true;
      } else if (signal?.lastRoutineOutcome === "cancelled" && isPrimaryTarget) {
        lastOutcome = "cancelled";
      } else if (lastRunAt !== null) {
        lastOutcome = "ok";
      }
    }

    if (needsAttention) anyRoutineAttention = true;

    const isScheduledToday =
      routine.enabled
      && (
        isTimestampToday(nextRunAt, nowMs, timeZone)
        || (nextRunAt === null && routine.schedule.kind === "every")
      );

    const runtimeState: WorldRoutineRuntimeState = isRunning
      ? "running"
      : !routine.enabled
        ? "paused"
        : needsAttention
          ? "attention"
          : "scheduled";

    return {
      id: routine.id,
      commodoreId: input.commodoreId,
      commodoreActorId: input.commodoreActorId,
      commodoreName: input.commodoreName,
      commodoreTone: input.commodoreTone,
      villageId: input.villageId,
      name: routine.name,
      task: routine.task,
      schedule: routine.schedule,
      enabled: routine.enabled,
      ...(routine.pausedBy ? { pausedBy: routine.pausedBy } : {}),
      createdAt: routine.createdAt,
      updatedAt: routine.updatedAt,
      lastRunAt,
      nextRunAt,
      ...(timeZone ? { timeZone } : {}),
      runtimeState,
      lastOutcome,
      ...(lastError ? { lastError } : {}),
      isRunning,
      needsAttention,
      isScheduledToday,
    };
  });

  // 1회성(`once`) 루틴은 실행 시작 시 배열에서 소비되므로 기록 신호가 활성 루틴 턴이면 마을 풍차도 실행 중으로 표시한다.
  const villageRunning = anyRoutineRunning || activeTurnBySignal;
  const villageNeedsAttention =
    anyRoutineAttention
    || (totalCount > 0 && (signal?.lastRoutineOutcome === "error" || (isCommodoreErrored && signal?.activeRoutineTurn === true)));

  return {
    items,
    enabledCount,
    totalCount,
    villageRunning,
    villageNeedsAttention,
  };
}
