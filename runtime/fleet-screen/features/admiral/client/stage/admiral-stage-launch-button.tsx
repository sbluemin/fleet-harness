/**
 * 길게 눌러 개시(`작전 개시` / `Launch`) 단추.
 *
 * 마우스·터치 길게 누르기와 키보드 Space/Enter 길게 누르기를 모두 지원하며,
 * `prefers-reduced-motion: reduce`에서는 한 번 눌러 바로 개시한다.
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { AdmiralLanguage } from "../i18n.js";
import { stageText } from "./stage-copy.js";
import { isReducedMotionPreferred } from "./stage-theme.js";

export interface AdmiralStageLaunchButtonProps {
  readonly language: AdmiralLanguage;
  readonly disabled?: boolean;
  readonly calling?: boolean;
  readonly onHoldChange?: (heat: number) => void;
  readonly onDrumTick?: (heat: number) => void;
  readonly onLaunch: () => void;
}

export function AdmiralStageLaunchButton({
  language,
  disabled = false,
  calling = false,
  onHoldChange,
  onDrumTick,
  onLaunch,
}: AdmiralStageLaunchButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const holdingRef = useRef(false);
  const heldRef = useRef(0);
  const drumAtRef = useRef(0);
  const handledRef = useRef(false);
  const hintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [hot, setHot] = useState(false);

  const callbacksRef = useRef({ onHoldChange, onDrumTick, onLaunch });
  callbacksRef.current = { onHoldChange, onDrumTick, onLaunch };

  useEffect(() => {
    let rafId = 0;
    let lastT = 0;
    let stopped = false;

    const tick = (ms: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (!holdingRef.current && heldRef.current === 0) {
        lastT = ms;
        return;
      }
      const dt = Math.min(0.05, lastT ? (ms - lastT) / 1000 : 0.016);
      lastT = ms;
      heldRef.current = Math.max(0, Math.min(1, heldRef.current + (holdingRef.current ? dt / 1.45 : -dt * 1.6)));
      btnRef.current?.style.setProperty("--admiral-stage-hold", String(heldRef.current));
      setHot(heldRef.current > 0.55);
      callbacksRef.current.onHoldChange?.(heldRef.current);
      if (heldRef.current > drumAtRef.current) {
        drumAtRef.current = heldRef.current + Math.max(0.09, 0.3 - heldRef.current * 0.22);
        callbacksRef.current.onDrumTick?.(heldRef.current);
      }
      if (heldRef.current === 0) {
        drumAtRef.current = 0;
      }
      if (heldRef.current >= 1) {
        holdingRef.current = false;
        heldRef.current = 0;
        drumAtRef.current = 0;
        setHot(false);
        setLabel(null);
        btnRef.current?.style.setProperty("--admiral-stage-hold", "0");
        callbacksRef.current.onHoldChange?.(0);
        callbacksRef.current.onLaunch();
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(rafId);
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
    };
  }, []);

  const setPress = useCallback((down: boolean) => {
    if (disabled) return;
    if (!down && holdingRef.current && heldRef.current < 1) {
      setLabel(stageText(language, "sailNudge"));
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      hintTimerRef.current = setTimeout(() => setLabel(null), 1700);
    }
    holdingRef.current = down;
    if (down) {
      if (hintTimerRef.current) clearTimeout(hintTimerRef.current);
      setLabel(stageText(language, "sailHolding"));
    } else if (heldRef.current < 1) {
      // 짧은 안내 문구가 이미 설정됐으면 유지
    }
  }, [disabled, language]);

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    handledRef.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (!isReducedMotionPreferred()) setPress(true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || (e.key !== " " && e.key !== "Enter")) return;
    e.preventDefault();
    if (!e.repeat) {
      handledRef.current = true;
      if (isReducedMotionPreferred()) onLaunch();
      else setPress(true);
    }
  };

  const onClick = () => {
    if (disabled) return;
    if (isReducedMotionPreferred() || !handledRef.current) onLaunch();
    handledRef.current = false;
  };

  return (
    <button
      ref={btnRef}
      type="button"
      className={`admiral-stage-sail${calling ? " is-calling" : ""}`}
      data-hot={hot ? "true" : undefined}
      data-testid="admiral-stage-sail-btn"
      disabled={disabled}
      title={stageText(language, isReducedMotionPreferred() ? "sailTitleCalm" : "sailTitle")}
      onPointerDown={onPointerDown}
      onPointerUp={() => setPress(false)}
      onPointerCancel={() => setPress(false)}
      onKeyDown={onKeyDown}
      onKeyUp={() => setPress(false)}
      onBlur={() => setPress(false)}
      onClick={onClick}
    >
      <span className="admiral-stage-sail-fill" />
      <span className="admiral-stage-sail-txt">{label ?? stageText(language, "sailLabel")}</span>
    </button>
  );
}
