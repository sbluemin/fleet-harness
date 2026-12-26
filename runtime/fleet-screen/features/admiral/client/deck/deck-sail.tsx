import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { DeckT } from "./deck-copy.js";

/** 개시까지 누르고 있어야 하는 시간. */
const HOLD_MS = 1_100;
const NUDGE_MS = 1_700;

/**
 * 길게 눌러 개시한다. 되돌릴 수 없는 일이라 스치거나 잘못 누른 것으로는 떠나지 않는다.
 * 움직임을 줄인 화면에서는 채워지는 것이 보이지 않으므로 한 번 누르면 떠난다.
 */
export function DeckSail({ t, calm, disabled, waiting, ready, onHeat, onSail }: {
  readonly t: DeckT;
  readonly calm: boolean;
  readonly disabled: boolean;
  /** 맡을 일을 정하는 중이라 아직 떠날 수 없다. */
  readonly waiting: boolean;
  readonly ready: boolean;
  readonly onHeat: (heat: number) => void;
  readonly onSail: () => void;
}) {
  const [heat, setHeat] = useState(0);
  const [nudge, setNudge] = useState(false);
  const frame = useRef(0);
  const nudgeTimer = useRef(0);
  const latest = useRef({ onHeat, onSail });
  latest.current = { onHeat, onSail };

  const put = useCallback((value: number) => {
    setHeat(value);
    latest.current.onHeat(value);
  }, []);
  const release = useCallback(() => {
    if (!frame.current) return;
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    put(0);
    setNudge(true);
    window.clearTimeout(nudgeTimer.current);
    nudgeTimer.current = window.setTimeout(() => setNudge(false), NUDGE_MS);
  }, [put]);
  const press = (): void => {
    if (frame.current || disabled) return;
    setNudge(false);
    const start = performance.now();
    const tick = (now: number): void => {
      const value = Math.min(1, (now - start) / HOLD_MS);
      if (value < 1) {
        put(value);
        frame.current = requestAnimationFrame(tick);
        return;
      }
      frame.current = 0;
      put(0);
      latest.current.onSail();
    };
    frame.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(nudgeTimer.current);
  }, []);
  // 누르는 사이 편성이 바뀌어 꺼지면 거기서 멈춘다.
  useEffect(() => { if (disabled) release(); }, [disabled, release]);

  const onPointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.button !== 0 || calm) return;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 이미 끝난 누름 */ }
    press();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (event.repeat || disabled) return;
    if (calm) onSail();
    else press();
  };
  return (
    <button
      type="button"
      className="admiral-deck-sail"
      data-testid="admiral-deck-sail"
      data-hot={heat > 0.72 || undefined}
      data-ready={ready || undefined}
      style={{ "--admiral-deck-hold": heat } as React.CSSProperties}
      disabled={disabled}
      title={t(waiting ? "sailWaiting" : calm ? "sailTitleCalm" : "sailTitle")}
      onPointerDown={onPointerDown}
      onPointerUp={release}
      onPointerCancel={release}
      onBlur={release}
      onKeyDown={onKeyDown}
      onKeyUp={release}
      onClick={() => { if (calm) onSail(); }}
      onContextMenu={(event) => event.preventDefault()}
    >
      <i aria-hidden="true" />
      <span>{t(heat > 0 ? "sailHolding" : nudge ? "sailNudge" : "sail")}</span>
    </button>
  );
}
