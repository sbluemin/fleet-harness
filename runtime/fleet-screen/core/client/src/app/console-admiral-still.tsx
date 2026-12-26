import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";

import { AdmiralAvatar } from "../../../../features/admiral/client/admiral-avatar.js";
import { useAdmiralSnapshot } from "../../../../features/admiral/client/admiral-state.js";
import { getAdmiralT } from "../../../../features/admiral/client/i18n.js";
import { computeSafeRoamBounds, resolveClearDefaultPosition, resolveClearPosition, resolveDefaultPosition, type CompanionKeepOutRect } from "../../../../features/companion/client/companion-roam-simulation.js";
import type { CompanionSavedPosition, CompanionWorkArea } from "../../../../features/companion/shared/companion-types.js";

const SIZE_PX = 44;
const DRAG_THRESHOLD_PX = 6;

let webglAvailable: boolean | null = null;

/** 이 브라우저가 3D 제독을 그릴 수 있는지 한 번만 살핀다. 시험한 컨텍스트는 바로 돌려준다. */
export function canDrawAdmiral3d(): boolean {
  if (webglAvailable === null) {
    try {
      const gl = document.createElement("canvas").getContext("webgl2");
      webglAvailable = gl !== null;
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      webglAvailable = false;
    }
  }
  return webglAvailable;
}

/** 3D를 그릴 수 없을 때의 제독. 걷지는 않지만 옮기고 눌러 대화창을 여는 일은 같다. */
export function StillAdmiral({ area, keepOut, initialPosition, chatOpen, language, onPress, onMoved }: {
  readonly area: CompanionWorkArea;
  readonly keepOut: () => readonly CompanionKeepOutRect[];
  readonly initialPosition: CompanionSavedPosition | undefined;
  readonly chatOpen: boolean;
  readonly language: "en" | "ko";
  readonly onPress: () => void;
  readonly onMoved: (position: CompanionSavedPosition) => void;
}) {
  const star = useAdmiralSnapshot().state?.star;
  const [position, setPosition] = useState(initialPosition);
  const drag = useRef<{ readonly x: number; readonly y: number; moved: CompanionSavedPosition | null } | null>(null);
  const bounds = computeSafeRoamBounds(area.width, area.height, SIZE_PX);
  const [spot, setSpot] = useState(() => position
    ? { x: position.xRatio * area.width, y: position.yRatio * area.height }
    : resolveDefaultPosition(bounds));
  useLayoutEffect(() => {
    const update = () => {
      const safe = computeSafeRoamBounds(area.width, area.height, SIZE_PX);
      const rects = keepOut();
      const next = position
        ? resolveClearPosition(safe, rects.filter((rect) => rect.firm), { x: position.xRatio * area.width, y: position.yRatio * area.height })
        : resolveClearDefaultPosition(safe, rects);
      setSpot((prev) => prev.x === next.x && prev.y === next.y ? prev : next);
    };
    update();
    const timer = window.setInterval(update, 1200);
    const frame = window.requestAnimationFrame(update);
    window.addEventListener("click", update);
    window.addEventListener("keyup", update);
    return () => {
      window.clearInterval(timer);
      window.cancelAnimationFrame(frame);
      window.removeEventListener("click", update);
      window.removeEventListener("keyup", update);
    };
  }, [area, position, keepOut]);
  const x = Math.max(bounds.minX, Math.min(bounds.maxX, spot.x));
  const y = Math.max(bounds.minY, Math.min(bounds.maxY, spot.y));

  const onPointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const start = drag.current;
    if (!start || (!start.moved && Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_THRESHOLD_PX)) return;
    const origin = event.currentTarget.offsetParent?.getBoundingClientRect();
    start.moved = {
      xRatio: (event.clientX - (origin?.left ?? 0)) / area.width,
      yRatio: (event.clientY - (origin?.top ?? 0) + SIZE_PX / 2) / area.height,
    };
    setPosition(start.moved);
  };
  return (
    <button
      type="button"
      className="companion-overlay-hit console-admiral-still"
      aria-label={getAdmiralT(language)("admiral.name")}
      aria-expanded={chatOpen}
      data-testid="companion-actor"
      style={{ left: x - SIZE_PX / 2, top: y - SIZE_PX }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { x: event.clientX, y: event.clientY, moved: null };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={() => {
        const moved = drag.current?.moved;
        if (moved) onMoved(moved);
      }}
      onPointerCancel={() => { drag.current = null; }}
      onClick={() => {
        const moved = drag.current?.moved;
        drag.current = null;
        if (!moved) onPress();
      }}
    >
      <AdmiralAvatar state={star?.state ?? "idle"} size={SIZE_PX} decorative testId="console-admiral-still" />
    </button>
  );
}
