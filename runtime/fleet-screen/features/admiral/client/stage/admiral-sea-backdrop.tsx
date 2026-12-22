/**
 * 전권 위임(`command === "full"`) 모드 대화 뒤에 열리는 같은 WebGL2 바다 배경.
 *
 * 화면이 숨겨지거나 창이 가려지면 그리기를 멈추고, 언마운트 시 GPU 자원을 모두 해제한다.
 */
import { useEffect, useRef } from "react";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { shipLayerForKey } from "./fleet-art.js";
import { createHarborScene, type HarborShipDraw } from "./harbor-scene.js";
import { isLightThemeDocument, isReducedMotionPreferred, subscribeLightTheme, toneToLinearRgb } from "./stage-theme.js";
import "./admiral-stage.css";

export interface SeaBackdropShip {
  readonly id: string;
  readonly crewKey: string;
  readonly tone: IdentityTone;
  readonly lit: boolean;
}

export interface AdmiralSeaBackdropProps {
  readonly ships?: readonly SeaBackdropShip[];
  readonly active?: boolean;
  readonly recalled?: boolean;
}

export function AdmiralSeaBackdrop({
  ships = [],
  active = true,
  recalled = false,
}: AdmiralSeaBackdropProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const shipsRef = useRef(ships);
  shipsRef.current = ships;
  const recalledRef = useRef(recalled);
  recalledRef.current = recalled;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || !active) return;

    const scene = createHarborScene(canvas);
    if (!scene.ok) return () => scene.dispose();

    let day = isLightThemeDocument();
    const offTheme = subscribeLightTheme((next) => { day = next; });
    let width = host.clientWidth;
    let height = host.clientHeight;
    let dawn = 0;
    let rafId = 0;
    let lastT = 0;
    let stopped = false;

    const resize = () => {
      width = host.clientWidth;
      height = host.clientHeight;
      if (width > 0 && height > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
        scene.size(width, height, dpr);
      }
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(host);

    const tick = (ms: number) => {
      if (stopped) return;
      rafId = requestAnimationFrame(tick);
      if (document.hidden || width <= 0 || height <= 0) return;
      const t = ms / 1000;
      const dt = Math.min(0.05, lastT ? t - lastT : 0.016);
      lastT = t;
      const calm = isReducedMotionPreferred();
      const targetDawn = recalledRef.current ? 0 : 0.3;
      dawn = calm ? targetDawn : dawn + (targetDawn - dawn) * (1 - Math.exp(-dt * 1.2));

      const narrow = width < 760;
      const hz = Math.round(height * 0.33);
      const nw = width * (narrow ? 0.8 : 0.4);
      const list = shipsRef.current;
      const drawn: HarborShipDraw[] = list.map((s, i) => {
        const row = i % 2 === 1 ? 1 : 2;
        const far = row === 1 ? 0.5 : 0;
        const w = row === 1 ? nw * 0.7 : nw;
        const y = row === 1 ? hz + height * 0.04 : hz + height * 0.15;
        const x = width * (0.12 + (0.76 * (i + 0.5)) / Math.max(1, list.length));
        const bob = calm ? 0 : Math.sin(t * 0.62 + i * 2.3) * 0.9 * (w / 420);
        return {
          x,
          y: y + bob,
          w,
          layer: shipLayerForKey(s.crewKey),
          hue: toneToLinearRgb(s.tone),
          lit: recalledRef.current ? 0 : s.lit ? 1 : 0.06,
          far,
          shade: recalledRef.current ? 0.55 : 1,
          smoke: recalledRef.current ? 0 : s.lit ? 0.16 : 0,
          seed: i * 2.3,
        };
      });

      scene.draw({
        t: calm ? 14 : t,
        hz,
        qy: height * 9,
        sunX: width / 2,
        lift: -70,
        dawn,
        blaze: 0,
        rush: 0,
        scroll: 0,
        flash: 0,
        day,
        house: [narrow ? width * 0.86 : width * 0.885, 0],
        lamps: [],
        spots: [],
        beams: [],
        muzzles: [],
        ships: drawn,
      });
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      } else if (!stopped && !rafId) {
        lastT = 0;
        rafId = requestAnimationFrame(tick);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    rafId = requestAnimationFrame(tick);

    return () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", onVisibility);
      ro?.disconnect();
      offTheme();
      scene.dispose();
    };
  }, [active]);

  if (!active) return null;
  return (
    <div ref={hostRef} className="admiral-sea-backdrop" aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
