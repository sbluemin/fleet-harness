/**
 * 입력창 캡슐 둘레를 감싸는 계기 눈금(작전 입안)·금색 선(전권 위임) React 래퍼.
 */
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { createComposerRing, type ComposerRingController, type ComposerRingMode } from "./composer-ring.js";
import { isLightThemeDocument, subscribeLightTheme, subscribeRingTone } from "./ring-theme.js";
import "./composer-ring.css";

export interface AdmiralComposerRingHandle {
  pulseKey: () => void;
  pulseSend: () => void;
  pulseDeed: () => void;
  pulseBlast: () => void;
  setHeat: (heat: number) => void;
}

export interface AdmiralComposerRingProps {
  readonly hostRef: { readonly current: HTMLElement | null };
  readonly mode: ComposerRingMode;
  readonly working?: boolean;
  readonly ready?: boolean;
  readonly userTurn?: boolean;
  readonly progress?: number;
  /** 뒤에 깔린 화면이 밝은가. 월드에서는 콘솔 테마와 다를 수 있다. 없으면 문서의 테마를 따른다. */
  readonly light?: boolean | undefined;
  /** `talk`으로 바뀐 뒤 남은 선을 다 거두었을 때. 부른 쪽이 이때 떼어 낸다. */
  readonly onCleared?: (() => void) | undefined;
  readonly ringRef?: Ref<AdmiralComposerRingHandle>;
}

export function AdmiralComposerRing({
  hostRef,
  mode,
  working = false,
  ready = false,
  userTurn = false,
  progress = 0,
  light,
  onCleared,
  ringRef,
}: AdmiralComposerRingProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctrlRef = useRef<ComposerRingController | null>(null);
  // 멈춘 테두리는 다시 그리지 않는다. 상태·파동·크기·테마가 바뀔 때만 깨운다.
  const wakeRef = useRef<() => void>(() => {});
  const onClearedRef = useRef(onCleared);
  onClearedRef.current = onCleared;

  useImperativeHandle(ringRef, () => {
    const poke = (change: (ctrl: ComposerRingController) => void) => {
      if (!ctrlRef.current) return;
      change(ctrlRef.current);
      wakeRef.current();
    };
    return {
      pulseKey: () => poke((ctrl) => ctrl.pulseKey()),
      pulseSend: () => poke((ctrl) => ctrl.pulseSend()),
      pulseDeed: () => poke((ctrl) => ctrl.pulseDeed()),
      pulseBlast: () => poke((ctrl) => ctrl.pulseBlast()),
      setHeat: (h: number) => poke((ctrl) => { ctrl.heat = h; }),
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    let day = light ?? isLightThemeDocument();
    let rafId = 0;
    let lastMs = 0;
    let stopped = false;
    const wake = () => {
      if (stopped || rafId || document.hidden) return;
      lastMs = 0;
      rafId = requestAnimationFrame(tick);
    };

    const ctrl = createComposerRing(host, canvas, wake);
    ctrlRef.current = ctrl;
    wakeRef.current = wake;
    const readTone = () => {
      const style = getComputedStyle(canvas);
      ctrl.tone = {
        line: style.getPropertyValue("--admiral-composer-line").trim(),
        lit: style.getPropertyValue("--admiral-composer-line-lit").trim(),
      };
    };
    readTone();
    ctrl.mode = mode;
    ctrl.work = working;
    ctrl.ready = ready;
    ctrl.turn = userTurn;
    ctrl.setProgress(progress);

    const offTheme = subscribeLightTheme((next) => {
      day = light ?? next;
      wake();
    });

    const offTone = subscribeRingTone(() => {
      readTone();
      wake();
    });

    function tick(ms: number) {
      rafId = 0;
      if (stopped || document.hidden) return;
      const dt = Math.min(0.05, lastMs ? (ms - lastMs) / 1000 : 0.016);
      lastMs = ms;
      if (ctrl.draw(dt, day)) rafId = requestAnimationFrame(tick);
      else if (ctrl.mode === "talk") onClearedRef.current?.();
    }
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else {
        wake();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    wake();

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      offTheme();
      offTone();
      ctrl.dispose();
      ctrlRef.current = null;
    };
    // hostRef는 안정 ref이며, 상태 속성은 아래 effect에서 즉시 동기화한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRef, light]);

  useEffect(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    ctrl.mode = mode;
    ctrl.work = working;
    ctrl.ready = ready;
    ctrl.turn = userTurn;
    ctrl.setProgress(progress);
    wakeRef.current();
  }, [mode, progress, ready, userTurn, working]);

  return <canvas ref={canvasRef} className="admiral-composer-ring" aria-hidden="true" />;
}
