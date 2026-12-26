import type { ConsoleLocale } from "@fleet-console/i18n";
import {
  pickActivityText,
  type WorldActivityAmbientSound,
} from "../activities/activity-contract.js";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { WorldIcon } from "./world-icons.js";

export interface WorldFocusTimerProps {
  /** 모닥불 착석·시네마·도구 메뉴 토글 등으로 대기 프리셋 바를 노출할지 여부. */
  readonly visible: boolean;
  /** 포토 모드·전체 모달 등으로 실행 중인 앰비언트 필까지 잠시 숨길지 여부. */
  readonly suppressed?: boolean | undefined;
  readonly cinemaMode: boolean;
  readonly sittingAtCampfire?: boolean | undefined;
  readonly belowOnboardingHint?: boolean | undefined;
  readonly dismissible?: boolean | undefined;
  readonly todaySessions?: number | undefined;
  readonly startRequest?: { readonly minutes: number; readonly nonce: number } | null | undefined;
  readonly locale?: ConsoleLocale | undefined;
  /** 해금된 활동 배경음(소리병 등). 1개 이상일 때만 선택 버튼을 노출한다. */
  readonly ambientSounds?: readonly WorldActivityAmbientSound[] | undefined;
  readonly activeAmbientSoundId?: string | null | undefined;
  readonly onSelectAmbientSound?: ((soundId: string | null) => void) | undefined;
  readonly onComplete: (minutes: number) => void;
  readonly onDismiss?: (() => void) | undefined;
  readonly onDockedVisibleChange?: ((dockedVisible: boolean) => void) | undefined;
}

const PRESET_MINUTES = [15, 25, 50] as const;

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * 모닥불 불멍 · 시네마 관전 · 도구 메뉴 공용 앰비언트 집중 타이머(15분 / 25분 / 50분).
 *
 * - 대기 중에는 0Hz로 멈춰 있고, 실행 중에만 wall-clock(`endsAt`) 기준으로 1Hz 카운트다운해
 *   백그라운드 탭 스로틀링 중에도 시간 오차가 누적되지 않는다.
 * - 실행/일시정지 중인 세션은 모닥불에서 일어나 사령관과 대화해도 상단 컴팩트 필로 유지된다.
 * - 종료 시 광장 소집 종·오늘 완료 횟수 기록과 함께 휴식 알림을 울린다.
 */
export const WorldFocusTimer = memo(function WorldFocusTimer({
  visible,
  suppressed = false,
  cinemaMode,
  sittingAtCampfire = false,
  belowOnboardingHint = false,
  dismissible = false,
  todaySessions = 0,
  startRequest = null,
  locale,
  ambientSounds,
  activeAmbientSoundId = null,
  onSelectAmbientSound,
  onComplete,
  onDismiss,
  onDockedVisibleChange,
}: WorldFocusTimerProps) {
  const t = getWorldT(locale);
  const [presetMinutes, setPresetMinutes] = useState<number>(25);
  const [remainingSec, setRemainingSec] = useState<number | null>(null);
  const [running, setRunning] = useState(false);
  const endsAtRef = useRef<number | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    if (!running) {
      endsAtRef.current = null;
      return;
    }
    const syncRemaining = () => {
      const endsAt = endsAtRef.current;
      if (endsAt === null) return;
      const next = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
      if (next <= 0) {
        endsAtRef.current = null;
        setRunning(false);
        setRemainingSec(null);
        onCompleteRef.current(presetMinutes);
        return;
      }
      setRemainingSec(next);
    };

    const id = window.setInterval(syncRemaining, 500);
    const onVisibilityChange = () => {
      if (!document.hidden) syncRemaining();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [presetMinutes, running]);

  const handleStartPreset = useCallback((mins: number) => {
    playDistrictSelect();
    const totalSec = mins * 60;
    endsAtRef.current = Date.now() + totalSec * 1000;
    setPresetMinutes(mins);
    setRemainingSec(totalSec);
    setRunning(true);
  }, []);

  const lastStartNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!startRequest || startRequest.nonce === lastStartNonceRef.current) return;
    lastStartNonceRef.current = startRequest.nonce;
    handleStartPreset(startRequest.minutes);
  }, [handleStartPreset, startRequest]);

  const handleTogglePause = useCallback(() => {
    playDistrictHover();
    if (running) {
      const endsAt = endsAtRef.current;
      if (endsAt !== null) {
        const left = Math.max(1, Math.ceil((endsAt - Date.now()) / 1000));
        setRemainingSec(left);
      }
      endsAtRef.current = null;
      setRunning(false);
    } else {
      const left = remainingSec ?? presetMinutes * 60;
      endsAtRef.current = Date.now() + left * 1000;
      setRunning(true);
    }
  }, [presetMinutes, remainingSec, running]);

  const handleReset = useCallback(() => {
    playDistrictHover();
    endsAtRef.current = null;
    setRunning(false);
    setRemainingSec(null);
  }, []);

  const isActive = remainingSec !== null;
  const isRendered = !suppressed && (visible || isActive);
  const isDockedVisible = isRendered && !cinemaMode && !sittingAtCampfire;

  useEffect(() => {
    onDockedVisibleChange?.(isDockedVisible);
  }, [isDockedVisible, onDockedVisibleChange]);

  useEffect(() => () => {
    onDockedVisibleChange?.(false);
  }, [onDockedVisibleChange]);

  if (!isRendered) return null;

  const totalSec = Math.max(1, presetMinutes * 60);
  const progressPct = isActive
    ? Math.max(0, Math.min(100, Math.round(((totalSec - remainingSec) / totalSec) * 100)))
    : 0;

  return (
    <div
      className={`the-world-focus-timer${cinemaMode ? " is-cinema" : sittingAtCampfire ? " is-campfire" : " is-docked"}${!cinemaMode && !sittingAtCampfire && belowOnboardingHint ? " is-below-hint" : ""}${running ? " is-running" : isActive ? " is-paused" : ""}`}
      role="region"
      aria-label={t("theWorld.focusTimer.aria")}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {isActive ? (
        <span className="the-world-focus-timer-progress" aria-hidden="true">
          <span
            className="the-world-focus-timer-progress-fill"
            style={{ width: `${progressPct}%` }}
          />
        </span>
      ) : null}

      <span className="the-world-focus-timer-lead">
        <WorldIcon name={running ? "fire" : "clock"} size={13} tone={running ? "amber" : "teal"} />
        <span className="the-world-focus-timer-label">{t("theWorld.focusTimer.label")}</span>
      </span>

      {isActive ? (
        <>
          <span className="the-world-focus-timer-clock" aria-live="off">
            {formatClock(remainingSec)}
          </span>
          <button
            type="button"
            className="the-world-focus-timer-btn is-primary"
            aria-label={running ? t("theWorld.focusTimer.pauseAria") : t("theWorld.focusTimer.resumeAria")}
            onClick={handleTogglePause}
          >
            {running ? t("theWorld.focusTimer.pause") : t("theWorld.focusTimer.resume")}
          </button>
          <button
            type="button"
            className="the-world-focus-timer-btn"
            aria-label={t("theWorld.focusTimer.resetAria")}
            onClick={handleReset}
          >
            <WorldIcon name="close" size={11} />
          </button>
        </>
      ) : (
        <div className="the-world-focus-timer-presets">
          {PRESET_MINUTES.map((mins) => (
            <button
              key={mins}
              type="button"
              className="the-world-focus-timer-btn"
              aria-label={t("theWorld.focusTimer.startPresetAria", { minutes: mins })}
              onClick={() => handleStartPreset(mins)}
            >
              {t("theWorld.focusTimer.presetMin", { minutes: mins })}
            </button>
          ))}
          {todaySessions > 0 ? (
            <span className="the-world-focus-timer-today">
              <WorldIcon name="trophy" size={11} tone="amber" />
              <span>{t("theWorld.focusTimer.todayCount", { count: todaySessions })}</span>
            </span>
          ) : null}
          {dismissible && onDismiss ? (
            <button
              type="button"
              className="the-world-focus-timer-btn"
              aria-label={t("theWorld.focusTimer.closeAria")}
              onClick={onDismiss}
            >
              <WorldIcon name="close" size={11} />
            </button>
          ) : null}
        </div>
      )}

      {ambientSounds && ambientSounds.length > 0 && onSelectAmbientSound ? (
        <div
          className="the-world-focus-timer-ambient"
          style={{ display: "inline-flex", alignItems: "center", gap: "4px", marginLeft: "4px" }}
        >
          {ambientSounds.map((sound) => {
            const active = activeAmbientSoundId === sound.id;
            return (
              <button
                key={sound.id}
                type="button"
                className={`the-world-focus-timer-btn${active ? " is-primary" : ""}`}
                aria-pressed={active}
                onClick={() => onSelectAmbientSound(active ? null : sound.id)}
              >
                {pickActivityText(sound.label, locale)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
});
