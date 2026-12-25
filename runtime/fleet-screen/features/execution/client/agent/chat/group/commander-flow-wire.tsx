import * as React from "react";
import { cellAround, followLoopStrip, type LoopStripSpec } from "@fleet-console/ui/loop-strip";

const WIRE_MS = 1100;
/** 점선 무늬의 한 칸(`stroke-dasharray: 5 7`)과 한 바퀴에 지나는 거리(`commander-flow-wire` 키프레임). */
const DASH = [5, 7] as const;
const DASH_PERIOD = DASH[0] + DASH[1];
const DASH_TRAVEL = 24;
/** 획과 안티앨리어싱이 칸 밖으로 나가지 않게 두는 여백(CSS 픽셀). */
const PAD = 3;

/**
 * 와이어 위를 흐르는 점선. 예전처럼 `stroke-dashoffset`으로 시작하고, 자리가 잡히면 무늬 한 칸을 지나는 동안을 미리 그려
 * `transform`으로 넘긴다. 모습과 속도는 같고 화면을 매 프레임 다시 칠하지 않는다.
 */
export function FlowWireDashes({ path, width, height }: { readonly path: string; readonly width: number; readonly height: number }) {
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const pathRef = React.useRef<SVGPathElement>(null);
  React.useLayoutEffect(() => {
    const host = hostRef.current;
    const wire = pathRef.current;
    if (!host || !wire) return undefined;
    return followLoopStrip({
      target: wire,
      sized: wire,
      describe: (fps, startTime) => describeWire(wire, host, path, fps, startTime),
      replaced: (active) => {
        if (active) wire.dataset.liveStrip = "";
        else delete wire.dataset.liveStrip;
      },
    });
  }, [path]);
  return (
    <>
      <svg className="commander-flow-svg" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
        <path ref={pathRef} d={path} className="commander-flow-wire-flow" />
      </svg>
      <span ref={hostRef} className="commander-flow-wire-strip" data-loop-strip aria-hidden="true" />
    </>
  );
}

function describeWire(wire: SVGPathElement, host: HTMLElement, path: string, fps: number, startTime: number): LoopStripSpec | null {
  const dpr = window.devicePixelRatio;
  const bounds = wire.getBBox();
  const board = host.getBoundingClientRect();
  const x = board.left + bounds.x;
  const y = board.top + bounds.y;
  const { x: left, y: top, width, height } = cellAround(x - PAD, y - PAD, x + bounds.width + PAD, y + bounds.height + PAD, dpr);
  const style = getComputedStyle(wire);
  const line = new Path2D(path);
  const loops = DASH_TRAVEL / DASH_PERIOD;
  const cells = Math.round((fps * WIRE_MS) / 1000 / loops);
  return {
    host, dpr, width, height, cells, startTime,
    left: left / dpr - board.left,
    top: top / dpr - board.top,
    durationMs: WIRE_MS,
    frames: cells * loops,
    cellAt: (phase) => Math.round(phase * cells * loops) % cells,
    paint: (context, cell) => {
      context.translate(board.left * dpr - left, board.top * dpr - top);
      context.scale(dpr, dpr);
      context.strokeStyle = style.stroke;
      context.lineWidth = Number.parseFloat(style.strokeWidth);
      context.setLineDash([...DASH]);
      context.lineDashOffset = DASH_PERIOD * (1 - cell / cells);
      context.stroke(line);
    },
  };
}
