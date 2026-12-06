/**
 * Shared `<canvas>` surface for remote WebCodecs / JPEG fallback streams.
 *
 * Leaf module under `runtime/fleet-screen/foundation/remote-stream/`:
 * imports ONLY `react` and sibling types. Consumed identically by Fleet Browser
 * (`RemoteFrameStage`) and Computer Use (`ComputerScreenShareCard`).
 */

import {
  useEffect,
  useRef,
  type MouseEventHandler,
  type ReactElement,
  type RefObject,
} from "react";

import type { RemoteStreamTargetSession, RemoteStreamTargetSnapshot } from "./session.js";

export interface RemoteStreamCanvasProps {
  readonly session: RemoteStreamTargetSession | null;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly canvasRef?: RefObject<HTMLCanvasElement | null>;
  readonly onSnapshot?: (snapshot: RemoteStreamTargetSnapshot) => void;
  readonly onMouseDown?: MouseEventHandler<HTMLCanvasElement>;
  readonly onMouseMove?: MouseEventHandler<HTMLCanvasElement>;
  readonly onMouseUp?: MouseEventHandler<HTMLCanvasElement>;
  readonly onContextMenu?: MouseEventHandler<HTMLCanvasElement>;
}

export function RemoteStreamCanvas({
  session,
  className,
  ariaLabel,
  canvasRef,
  onSnapshot,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onContextMenu,
}: RemoteStreamCanvasProps): ReactElement {
  const internalRef = useRef<HTMLCanvasElement | null>(null);
  const resolvedRef = canvasRef ?? internalRef;
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;

  useEffect(() => {
    const canvas = resolvedRef.current;
    if (!session || !canvas) return undefined;
    session.attachCanvas(canvas);
    onSnapshotRef.current?.(session.getSnapshot());
    const unsubscribe = session.subscribe((next) => {
      onSnapshotRef.current?.(next);
    });
    return () => {
      unsubscribe();
      session.attachCanvas(null);
    };
  }, [session, resolvedRef]);

  return (
    <canvas
      ref={resolvedRef}
      className={className}
      aria-label={ariaLabel}
      draggable={false}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onContextMenu={onContextMenu}
    />
  );
}
