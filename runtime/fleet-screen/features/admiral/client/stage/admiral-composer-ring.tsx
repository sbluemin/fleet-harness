/**
 * 입력창 캡슐 둘레를 감싸는 계기 눈금(작전 입안)·금줄(전권 위임) React 래퍼.
 */
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { wantAvatarShaders } from "./avatar-shaders.js";
import { createComposerRing, type ComposerRingController, type ComposerRingMode } from "./composer-ring.js";
import { isLightThemeDocument, subscribeLightTheme } from "./stage-theme.js";
import "./admiral-stage.css";

export interface AdmiralComposerRingHandle {
  pulseKey: () => void;
  pulseSend: () => void;
  pulseMorse: () => void;
  pulseDeed: () => void;
  pulseBlast: () => void;
  setHeat: (heat: number) => void;
}

export interface AdmiralComposerRingProps {
  readonly hostRef: { readonly current: HTMLElement | null };
  readonly mode: ComposerRingMode;
  readonly working?: boolean;
  readonly scanning?: boolean;
  readonly ready?: boolean;
  readonly userTurn?: boolean;
  readonly progress?: number;
  readonly ringRef?: Ref<AdmiralComposerRingHandle>;
}

export function AdmiralComposerRing({
  hostRef,
  mode,
  working = false,
  scanning = false,
  ready = false,
  userTurn = false,
  progress = 0,
  ringRef,
}: AdmiralComposerRingProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ctrlRef = useRef<ComposerRingController | null>(null);

  useImperativeHandle(ringRef, () => ({
    pulseKey: () => ctrlRef.current?.pulseKey(),
    pulseSend: () => ctrlRef.current?.pulseSend(),
    pulseMorse: () => ctrlRef.current?.pulseMorse(),
    pulseDeed: () => ctrlRef.current?.pulseDeed(),
    pulseBlast: () => ctrlRef.current?.pulseBlast(),
    setHeat: (h: number) => {
      if (ctrlRef.current) ctrlRef.current.heat = h;
    },
  }), []);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const ctrl = createComposerRing(host, canvas);
    ctrlRef.current = ctrl;
    ctrl.mode = mode;
    ctrl.work = working;
    ctrl.scan = scanning;
    ctrl.ready = ready;
    ctrl.turn = userTurn;
    ctrl.setProgress(progress);

    let day = isLightThemeDocument();
    const offTheme = subscribeLightTheme((next) => { day = next; });
    let rafId = 0;
    let lastMs = 0;
    let stopped = false;

    const tick = (ms: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (document.hidden) return;
      const dt = Math.min(0.05, lastMs ? (ms - lastMs) / 1000 : 0.016);
      lastMs = ms;
      ctrl.draw(ms, dt, day);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else if (!stopped && !rafId) {
        lastMs = 0;
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    rafId = requestAnimationFrame(tick);

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      offTheme();
      ctrl.dispose();
      ctrlRef.current = null;
    };
    // hostRef는 안정 ref이며, 상태 속성은 아래 effect에서 즉시 동기화한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRef]);

  useEffect(() => (mode === "plan" ? wantAvatarShaders() : undefined), [mode]);

  useEffect(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    ctrl.mode = mode;
    ctrl.work = working;
    ctrl.scan = scanning;
    ctrl.ready = ready;
    ctrl.turn = userTurn;
    ctrl.setProgress(progress);
  }, [mode, progress, ready, scanning, userTurn, working]);

  return <canvas ref={canvasRef} className="admiral-stage-ring" aria-hidden="true" />;
}
