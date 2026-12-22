import { useSyncExternalStore } from "react";

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * 로컬 시간대 기준 `YYYY-MM-DD`.
 * 시작 화면·사이드바 목표 행·플로우 카드/필터/검토 대기함이 모두 이 단일 계산을 공유한다.
 */
export function localTodayIso(now: Date | number = new Date()): string {
  const date = typeof now === "number" ? new Date(now) : now;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 완료되지 않은 목표의 마감일(`YYYY-MM-DD`)이 로컬 오늘보다 이전인지 판정한다. */
export function isDueDateOverdue(
  dueDate: string | null | undefined,
  done: boolean,
  today: string = localTodayIso(),
): boolean {
  return !done && !!dueDate && dueDate < today;
}

/** 짧은 마감일 표기(`M/D`). 플로우·공용 상세·시작 화면이 같은 표기를 공유한다. */
export function formatShortDueDate(iso: string): string {
  const parts = iso.split("-");
  if (parts.length !== 3) return iso;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

/** 다음 로컬 자정까지 남은 밀리초. DST(23시간/25시간 날)에서도 로컬 달력 기준으로 정확히 자정을 가리킨다. */
export function msUntilNextLocalMidnight(now: Date | number = new Date()): number {
  const current = typeof now === "number" ? new Date(now) : now;
  const nextMidnight = new Date(
    current.getFullYear(),
    current.getMonth(),
    current.getDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, nextMidnight.getTime() - current.getTime());
}

const listeners = new Set<() => void>();
let currentToday = localTodayIso();
let midnightTimer: ReturnType<typeof setTimeout> | null = null;
let domBound = false;

function clearMidnightTimer(): void {
  if (midnightTimer !== null) {
    clearTimeout(midnightTimer);
    midnightTimer = null;
  }
}

function scheduleMidnightTimer(): void {
  clearMidnightTimer();
  if (listeners.size === 0) return;
  midnightTimer = setTimeout(() => {
    midnightTimer = null;
    refreshLocalToday();
  }, msUntilNextLocalMidnight());
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function refreshLocalToday(): void {
  const next = localTodayIso();
  const changed = next !== currentToday;
  currentToday = next;
  scheduleMidnightTimer();
  if (changed) notifyListeners();
}

function handleVisibilityChange(): void {
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    refreshLocalToday();
  }
}

function handleWindowReturn(): void {
  refreshLocalToday();
}

function bindDomEvents(): void {
  if (domBound) return;
  domBound = true;
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", handleWindowReturn);
    window.addEventListener("pageshow", handleWindowReturn);
  }
}

function unbindDomEvents(): void {
  if (!domBound) return;
  domBound = false;
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.removeEventListener("focus", handleWindowReturn);
    window.removeEventListener("pageshow", handleWindowReturn);
  }
}

/**
 * 로컬 자정 경과 또는 창 복귀(visibilitychange/focus/pageshow)로 로컬 날짜가 바뀌면 구독자를 깨운다.
 */
export function subscribeLocalToday(listener: () => void): () => void {
  if (listeners.size === 0) {
    currentToday = localTodayIso();
    bindDomEvents();
  }
  listeners.add(listener);
  if (midnightTimer === null) {
    scheduleMidnightTimer();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearMidnightTimer();
      unbindDomEvents();
    }
  };
}

function getLocalTodaySnapshot(): string {
  const next = localTodayIso();
  if (next !== currentToday) currentToday = next;
  return currentToday;
}

/** 현재 로컬 날짜(`YYYY-MM-DD`)를 구독한다. 자정과 창 복귀 시 자동으로 다시 평가된다. */
export function useLocalTodayIso(): string {
  return useSyncExternalStore(subscribeLocalToday, getLocalTodaySnapshot, getLocalTodaySnapshot);
}
