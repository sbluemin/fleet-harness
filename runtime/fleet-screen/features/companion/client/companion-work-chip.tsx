import { useState, type CSSProperties, type Ref } from "react";
import { TARGET_GLYPH_PATH } from "@fleet-console/markdown/target-glyph";
import { SWARM_GLYPH_PATH } from "../../objectives/client/swarm-glyph.js";
import type { CompanionWorkKind } from "./companion-work.js";
import "./companion-work-chip.css";

export const WORK_CHIP_HEIGHT = 26;
const GLYPH_SLOT = 20;
const CHIP_PADDING = 6;
const EDGE = 4;

const KINDS: readonly CompanionWorkKind[] = ["operation", "swarm", "voyage"];

/** 작전 탭의 것과 같은 획이다. */
const OPERATION_GLYPH_PATH = "M2 8.5h2.7l1.6-4.2 2.4 7.4 1.7-3.2H14";

const GLYPHS: Record<CompanionWorkKind, { readonly box: number; readonly width: number; readonly path: string }> = {
  operation: { box: 16, width: 1.4, path: OPERATION_GLYPH_PATH },
  swarm: { box: 20, width: 1.6, path: SWARM_GLYPH_PATH },
  voyage: { box: 16, width: 1.45, path: TARGET_GLYPH_PATH },
};

/** 발을 기준으로 칩의 가운데 위가 설 자리. 발밑이 모자라거나 머리 위의 것이 발밑으로 내려오면 화면 안쪽 옆에 선다. */
export function placeWorkChip(
  anchor: { readonly x: number; readonly y: number; readonly actorSize?: number | undefined },
  area: { readonly width: number; readonly height: number },
  count: number,
  flipped: boolean,
): { readonly x: number; readonly y: number; readonly beside: boolean } {
  const size = anchor.actorSize ?? 45;
  const below = Math.round(size * 0.74);
  const low = anchor.y + below + WORK_CHIP_HEIGHT > area.height - EDGE;
  const half = (CHIP_PADDING + GLYPH_SLOT * Math.max(1, count)) / 2 + EDGE;
  if (!low && !flipped) return { x: Math.round(Math.max(half - anchor.x, Math.min(area.width - half - anchor.x, 0))), y: below, beside: false };
  const reach = Math.round(size * 0.75) + (CHIP_PADDING + GLYPH_SLOT * Math.max(1, count)) / 2;
  return {
    x: anchor.x > area.width / 2 ? -reach : reach,
    // 바닥에서는 곁에 뜨는 말풍선과 퀵 입력의 아래 줄에 선다.
    y: low ? Math.round(area.height - EDGE - WORK_CHIP_HEIGHT - anchor.y) : -WORK_CHIP_HEIGHT / 2,
    beside: true,
  };
}

/** 진행 중인 일이 있을 때만 발밑에 뜬다. 누르면 콘솔의 우측 패널이 화면 끝에서 나온다. */
export function CompanionWorkChip({ ref, kinds, open, offset, accent, label, onPress, onHover }: {
  readonly ref: Ref<HTMLDivElement>;
  readonly kinds: readonly CompanionWorkKind[];
  /** 이 캐릭터의 패널이 켜져 있다. */
  readonly open: boolean;
  readonly offset: { readonly x: number; readonly y: number };
  readonly accent: CSSProperties | undefined;
  readonly label: string;
  readonly onPress: () => void;
  readonly onHover: (hovering: boolean) => void;
}) {
  // 사라지는 동안에는 마지막 글리프를 그대로 둔다.
  const [last, setLast] = useState(kinds);
  if (kinds.length > 0 && kinds !== last) setLast(kinds);
  const shown = kinds.length > 0;
  return (
    <div ref={ref} className="companion-work-chip-seat">
      <button
        type="button"
        className="companion-work-chip"
        data-on={shown || undefined}
        {...(shown ? { "data-companion-hit": "" } : {})}
        inert={!shown}
        aria-expanded={open}
        aria-label={label}
        data-testid="companion-work-chip"
        style={{ ...accent, transform: `translate(-50%, 0) translate(${offset.x}px, ${offset.y}px)` }}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerEnter={() => onHover(true)}
        onPointerLeave={() => onHover(false)}
        onClick={onPress}
      >
        {KINDS.map((kind) => {
          const { box, width, path } = GLYPHS[kind];
          return (
            <span key={kind} className="companion-work-glyph" data-kind={kind} data-on={last.includes(kind) || undefined} aria-hidden="true">
              <svg viewBox={`0 0 ${box} ${box}`} fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
            </span>
          );
        })}
      </button>
    </div>
  );
}
