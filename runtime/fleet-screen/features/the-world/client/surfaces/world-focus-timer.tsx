import type { ConsoleLocale } from "@fleet-console/i18n";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import {
  pickActivityText,
  type WorldActivityAmbientSound,
} from "../activities/activity-contract.js";
import { memo, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { getWorldT } from "../i18n/index.js";
import { KitButton, KitProgress } from "./kit/world-kit.js";
import "./hud/hud.css";

export interface WorldFocusTimerProps {
  /** 시간을 고르거나 멈추는 작은 창. */
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 위쪽 막대가 내준 자리. 남은 시간은 여기에 선다. */
  readonly barSlot: HTMLElement | null;
  /** 포토 모드·전체 모달 등으로 창과 고르기 줄을 잠시 숨길지 여부. 남은 시간은 그대로 둔다. */
  readonly suppressed?: boolean | undefined;
  /** 관전 중에는 위쪽 막대가 없어 그 자리에 남은 시간만 둔다. */
  readonly cinemaMode: boolean;
  /** 모닥불이나 쉼터에 앉아 있어 그 자리에서 바로 시작할 수 있는지 여부. */
  readonly seated?: boolean | undefined;
  readonly todaySessions?: number | undefined;
  readonly startRequest?: { readonly minutes: number; readonly nonce: number } | null | undefined;
  readonly locale?: ConsoleLocale | undefined;
  /** 해금된 활동 배경음(소리병 등). 1개 이상일 때만 선택 버튼을 노출한다. */
  readonly ambientSounds?: readonly WorldActivityAmbientSound[] | undefined;
  readonly activeAmbientSoundId?: string | null | undefined;
  readonly onSelectAmbientSound?: ((soundId: string | null) => void) | undefined;
  readonly onComplete: (minutes: number) => void;
}

const PRESET_MINUTES = [15, 25, 50] as const;

function formatClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

/**
 * 집중 시간(15분 / 25분 / 50분).
 *
 * - 대기 중에는 0Hz로 멈춰 있고, 실행 중에만 wall-clock(`endsAt`) 기준으로 1Hz 카운트다운해
 *   백그라운드 탭 스로틀링 중에도 시간 오차가 누적되지 않는다. 1Hz는 이 부품만 다시 그린다.
 * - 시작하면 남은 시간이 위쪽 막대 안에 들어가고, 누르면 멈추거나 그만두는 창이 열린다.
 * - 종료 시 광장 소집 종·오늘 완료 횟수 기록과 함께 휴식 알림을 울린다.
 */
export const WorldFocusTimer = memo(function WorldFocusTimer({
  open,
  onOpenChange,
  barSlot,
  suppressed = false,
  cinemaMode,
  seated = false,
  todaySessions = 0,
  startRequest = null,
  locale,
  ambientSounds,
  activeAmbientSoundId = null,
  onSelectAmbientSound,
  onComplete,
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

  const active = remainingSec !== null;
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelOpen = open && !suppressed;
  usePopupDismiss({ open: panelOpen, surfaceRef: panelRef, anchorRefs: [chipRef], outsidePolicy: "topmost", onDismiss: () => onOpenChange(false) });

  const start = (minutes: number) => {
    handleStartPreset(minutes);
    onOpenChange(false);
  };
  const total = presetMinutes * 60;
  const chip = active ? (
    <button
      ref={chipRef}
      type="button"
      className={`twk-btn twk-hud-time${running ? "" : " is-paused"}${panelOpen ? " is-on" : ""}`}
      aria-label={t("theWorld.hud2.timeLeft", { time: formatClock(remainingSec) })}
      title={t("theWorld.hud2.focus")}
      aria-expanded={panelOpen}
      onClick={() => { playDistrictHover(); onOpenChange(!open); }}
    >
      <i style={{ "--twk-hud-p": `${((total - remainingSec) / total) * 100}%` } as CSSProperties} aria-hidden="true" />
      {formatClock(remainingSec)}
    </button>
  ) : null;

  const sounds = ambientSounds && ambientSounds.length > 0 && onSelectAmbientSound
    ? ambientSounds.map((sound) => {
        const on = activeAmbientSoundId === sound.id;
        return (
          <KitButton key={sound.id} size="sm" on={on} aria-pressed={on} onClick={() => onSelectAmbientSound(on ? null : sound.id)}>
            {pickActivityText(sound.label, locale)}
          </KitButton>
        );
      })
    : null;

  return (
    <>
      {chip && cinemaMode ? <div className="twk twk-bar twk-hud-clock">{chip}</div> : chip && barSlot ? createPortal(chip, barSlot) : null}

      {seated && !active && !suppressed ? (
        <div className="twk twk-bar twk-hud-seat-time" role="region" aria-label={t("theWorld.hud2.focus")} onPointerDown={(e) => e.stopPropagation()}>
          <b>{t("theWorld.hud2.focus")}</b>
          {PRESET_MINUTES.map((minutes) => (
            <KitButton key={minutes} size="sm" aria-label={t("theWorld.focusTimer.startPresetAria", { minutes })} onClick={() => start(minutes)}>
              {t("theWorld.focusTimer.presetMin", { minutes })}
            </KitButton>
          ))}
          {sounds ? <><span className="twk-sep" />{sounds}</> : null}
        </div>
      ) : null}

      {panelOpen ? (
        <div ref={panelRef} className="twk twk-pop twk-in twk-hud-focus" role="dialog" aria-label={t("theWorld.hud2.focus")} onPointerDown={(e) => e.stopPropagation()}>
          {active ? (
            <>
              <p className="twk-hud-focus-clock" aria-live="off">{formatClock(remainingSec)}</p>
              <p className="twk-sub">{running ? t("theWorld.hud2.focusing", { minutes: presetMinutes }) : t("theWorld.hud2.focusPaused")}</p>
              <KitProgress done={total - remainingSec} total={total} label={t("theWorld.hud2.focus")} />
              <div className="twk-fx">
                <KitButton tone="soft" icon={running ? "pause" : "play"} onClick={handleTogglePause}>{running ? t("theWorld.hud2.pause") : t("theWorld.hud2.resume")}</KitButton>
                <KitButton onClick={() => { handleReset(); onOpenChange(false); }}>{t("theWorld.hud2.stop")}</KitButton>
              </div>
            </>
          ) : (
            <>
              <div className="twk-fx">
                <h3 className="twk-sp">{t("theWorld.hud2.howLong")}</h3>
                <KitButton size="sm" icon="close" label={t("theWorld.focusTimer.closeAria")} onClick={() => onOpenChange(false)} />
              </div>
              <div className="twk-hud-focus-picks">
                {PRESET_MINUTES.map((minutes) => (
                  <button key={minutes} type="button" className="twk-cell" aria-label={t("theWorld.focusTimer.startPresetAria", { minutes })} onClick={() => start(minutes)}>
                    <b>{minutes}</b>
                    {t("theWorld.hud2.minutes")}
                  </button>
                ))}
              </div>
              {todaySessions > 0 ? <p className="twk-sub">{t("theWorld.hud2.focusToday", { count: todaySessions })}</p> : null}
            </>
          )}
          {sounds ? <div className="twk-hud-focus-sounds">{sounds}</div> : null}
        </div>
      ) : null}
    </>
  );
});
