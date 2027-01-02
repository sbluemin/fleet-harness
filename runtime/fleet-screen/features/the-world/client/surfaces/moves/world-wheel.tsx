import { getConsoleAreaRect } from "@fleet-console/ui/console-area";
import { usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from "react";

import { WorldIcon, type WorldIconName } from "../world-icons.js";
import "./moves.css";

export interface WorldWheelItem {
  readonly id: string;
  readonly icon: WorldIconName;
  readonly label: string;
  readonly run: () => void;
}

export interface WorldWheelAnchor {
  /** 무대 기준 좌표(px). 바퀴 가운데의 빈 구멍이 여기에 온다. */
  readonly x: number;
  readonly y: number;
  readonly radius?: number | undefined;
}

/** 조각의 두께, 조각 사이의 틈(라디안), 고리 밖에서도 방향으로 눌리는 폭. */
const SLICE_DEPTH = 88;
const SLICE_GAP = 0.035;
const REACH = 64;
const HOLE_MIN = 66;
const HOLE_MAX = 84;
const EDGE = 12;

const TURN = Math.PI * 2;

function slicePath(index: number, count: number, hole: number, center: number): string {
  const outer = hole + SLICE_DEPTH;
  const from = ((index - 0.5) / count) * TURN - Math.PI / 2;
  const to = from + TURN / count;
  const at = (radius: number, angle: number) => `${(center + Math.cos(angle) * radius).toFixed(1)} ${(center + Math.sin(angle) * radius).toFixed(1)}`;
  // 안쪽은 반지름이 작아 같은 너비의 틈에 더 큰 각이 든다.
  const inner = (SLICE_GAP * outer) / hole;
  return `M${at(outer, from + SLICE_GAP)}A${outer} ${outer} 0 0 1 ${at(outer, to - SLICE_GAP)}L${at(hole, to - inner)}A${hole} ${hole} 0 0 0 ${at(hole, from + inner)}Z`;
}

/**
 * 말 걸기와 감정 표현이 함께 쓰는 바퀴.
 *
 * 조각을 누르거나, 그쪽을 가리켜 누르거나, 숫자 키로 고른다. 화살표와 Tab으로 옮기고 Enter나 Space로 누른다.
 * 가운데는 비어 있어 바로 뒤의 몽글이 보인다. 뒤 화면을 흐리지 않는다.
 */
export function WorldWheel({ label, closeLabel, name, items, anchor, onClose, testId }: {
  readonly label: string;
  readonly closeLabel: string;
  /** 가운데 아래에 적는 이름. */
  readonly name?: string | undefined;
  readonly items: readonly WorldWheelItem[];
  readonly anchor?: WorldWheelAnchor | null | undefined;
  readonly onClose: () => void;
  readonly testId?: string | undefined;
}) {
  const [active, setActive] = useState(0);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const reachRef = useRef<HTMLDivElement | null>(null);

  usePopupDismiss({
    open: true,
    surfaceRef: reachRef,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside" && event?.target !== backdropRef.current) return;
      onClose();
    },
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (document.documentElement.hasAttribute("data-modal-open")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input, textarea, select"))) return;
      const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
      const chosen = digit ? items[Number(digit) - 1] : event.key === "Enter" || event.code === "Space" ? items[active] : undefined;
      if (chosen) {
        event.preventDefault();
        event.stopPropagation();
        chosen.run();
        return;
      }
      const step = event.key === "ArrowRight" || event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "Tab" ? -1 : 0;
      if (!step) return;
      event.preventDefault();
      setActive((index) => (index + step + items.length) % items.length);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [active, items]);

  // 사이드바와 가장자리에 조각이 잘리지 않게 가운데를 안으로 들인다.
  const stage = typeof document === "undefined" ? null : document.querySelector<HTMLElement>(".the-world-root");
  const area = getConsoleAreaRect();
  const width = stage?.clientWidth || area.width || 1280;
  const height = stage?.clientHeight || area.height || 800;
  const inset = stage ? Number.parseFloat(getComputedStyle(stage).getPropertyValue("--world-sidebar-inset")) || 0 : 0;
  const hole = Math.round(Math.max(HOLE_MIN, Math.min(HOLE_MAX, (anchor?.radius ?? 0) * 1.15)));
  const outer = hole + SLICE_DEPTH;
  const fit = (value: number, from: number, to: number) => (to - from < outer * 2 ? (from + to) / 2 : Math.max(from + outer, Math.min(to - outer, value)));
  const left = fit(anchor?.x ?? (inset + width) / 2, inset + EDGE, width - EDGE);
  const top = fit(anchor?.y ?? height * 0.52, EDGE, height - EDGE);

  const pointed = (event: PointerEvent<HTMLElement> | MouseEvent<HTMLElement>): number | null => {
    const box = event.currentTarget.getBoundingClientRect();
    const dx = event.clientX - (box.left + box.width / 2);
    const dy = event.clientY - (box.top + box.height / 2);
    if (Math.hypot(dx, dy) < hole) return null;
    return (Math.round((Math.atan2(dx, -dy) / TURN) * items.length) + items.length) % items.length;
  };

  return (
    <div ref={backdropRef} className="twk twk-moves-wheel-backdrop" onPointerDown={(event) => event.stopPropagation()} onWheel={(event) => event.stopPropagation()}>
      <div
        ref={reachRef}
        className="twk-moves-reach"
        style={{ left, top, width: (outer + REACH) * 2, height: (outer + REACH) * 2 }}
        role="menu"
        aria-label={label}
        data-testid={testId}
        onPointerMove={(event) => {
          const index = pointed(event);
          if (index !== null) setActive(index);
        }}
        onClick={(event) => {
          const index = pointed(event);
          if (index !== null) items[index]?.run();
        }}
      >
        <div className="twk-moves-wheel" style={{ width: outer * 2, height: outer * 2 }}>
          {items.map((item, index) => {
            const angle = (index / items.length) * TURN - Math.PI / 2;
            const middle = hole + SLICE_DEPTH / 2;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                className={`twk-moves-slice${index === active ? " is-on" : ""}`}
                style={{
                  clipPath: `path("${slicePath(index, items.length, hole, outer)}")`,
                  "--twk-moves-x": `${Math.round(outer + Math.cos(angle) * middle)}px`,
                  "--twk-moves-y": `${Math.round(outer + Math.sin(angle) * middle)}px`,
                } as CSSProperties}
                aria-keyshortcuts={String(index + 1)}
                onFocus={() => setActive(index)}
                onClick={(event) => {
                  event.stopPropagation();
                  item.run();
                }}
              >
                <span>
                  <WorldIcon name={item.icon} size={22} />
                  <b>{item.label}</b>
                  <small aria-hidden="true">{index + 1}</small>
                </span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="twk-moves-hole"
          style={{ width: hole * 2 - 8, height: hole * 2 - 8 }}
          aria-label={closeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onClose();
          }}
        >
          {name ? <span>{name}</span> : null}
        </button>
      </div>
    </div>
  );
}
