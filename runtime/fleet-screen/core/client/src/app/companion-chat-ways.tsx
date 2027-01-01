import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ADMIRAL_WAYS_SIZE, admiralWaysWidth } from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import { AdmiralWaysBox, useAdmiralWaysTracker } from "../../../../features/companion/client/admiral-ways.js";
import { getCompanionT } from "../../../../features/companion/client/i18n.js";
import "./companion-chat-ways.css";

const WIDTH = admiralWaysWidth(1);
const GAP = 6;
const EDGE = 8;
/** 제독이 오가거나 이름표가 펴져 있다. */
const BUSY_SHELL = "[data-admiral-out], [data-chat-closing], [data-flow-seat]";
const BUSY_INSIDE = '.companion-partner-list, .companion-partner-flight, .companion-partner > .avatar-context-trigger[aria-expanded="true"]';

interface Placement { readonly side: "above"; readonly x: number; readonly y: number; readonly area: { readonly width: number; readonly height: number } }

/** 창 밖은 잘리고 바탕화면에서는 눌리지도 않는다. 제독의 머리 위, 창 안에 선다. */
function placeWays(seat: HTMLElement, box: HTMLElement): Placement | null {
  const shell = seat.closest<HTMLElement>(".companion-chat-shell");
  const parent = box.offsetParent;
  if (!shell || !(parent instanceof HTMLElement)) return null;
  const card = shell.getBoundingClientRect();
  const origin = parent.getBoundingClientRect();
  const actor = seat.getBoundingClientRect();
  const x = Math.max(card.left + EDGE, Math.min(actor.left, card.right - EDGE - WIDTH));
  return {
    side: "above",
    x: Math.round(x - origin.left),
    y: Math.round(actor.top - ADMIRAL_WAYS_SIZE.height - GAP - origin.top),
    area: { width: origin.width, height: origin.height },
  };
}

let lastKeyWasTab = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (event) => { lastKeyWasTab = event.key === "Tab"; }, true);
  window.addEventListener("pointerdown", () => { lastKeyWasTab = false; }, true);
}

/**
 * 플로우에 선 제독에 대화로 돌아가는 갈래를 단다. 언제 펴고 접을지는 바탕화면의 제독과 같은 추적기가 정한다.
 * 제독을 누르면 하던 대로 대화로 돌아가고 갈래는 접힌다.
 */
export function useChatWays(seatRef: RefObject<HTMLElement | null>, onTalk: () => void, language: string): {
  readonly seatProps: {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: () => void;
    readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
    readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
  readonly box: ReactNode;
} {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const composing = useRef(false);
  const held = useRef(false);
  const touched = useRef(false);
  const mayOpen = useCallback((): boolean => {
    const seat = seatRef.current;
    const shell = seat?.closest(".companion-chat-shell");
    return !!seat && !!shell && !composing.current
      && !seat.closest("[inert]") && !shell.matches(BUSY_SHELL) && !shell.querySelector(BUSY_INSIDE);
  }, [seatRef]);
  const tracker = useAdmiralWaysTracker(seatRef, boxRef, setOpen, mayOpen);

  useLayoutEffect(() => {
    if (open && seatRef.current && boxRef.current) setPlacement(placeWays(seatRef.current, boxRef.current));
  }, [open, seatRef]);

  useEffect(() => {
    const start = (): void => {
      composing.current = true;
      tracker.current?.close();
    };
    const end = (): void => { composing.current = false; };
    window.addEventListener("compositionstart", start, true);
    window.addEventListener("compositionend", end, true);
    return () => {
      window.removeEventListener("compositionstart", start, true);
      window.removeEventListener("compositionend", end, true);
    };
  }, [tracker]);
  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && (seatRef.current?.contains(target) || boxRef.current?.contains(target))) return;
      tracker.current?.close();
    };
    // 커서로 펴서 초점이 다른 곳에 있어도 Esc는 갈래부터 접는다.
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      tracker.current?.close(true);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, seatRef, tracker]);

  const inside = (target: EventTarget | null): boolean => target instanceof Node && (seatRef.current?.contains(target) === true || boxRef.current?.contains(target) === true);
  const onBlur = (event: FocusEvent<HTMLElement>): void => {
    if (tracker.current?.isPinned() && !touched.current && !inside(event.relatedTarget)) tracker.current.close();
  };
  return {
    seatProps: {
      onPointerDown(event) {
        const touch = event.pointerType === "touch";
        touched.current = touch;
        held.current = false;
        tracker.current?.press({ x: event.clientX, y: event.clientY }, touch, () => { held.current = true; });
        if (!touch) tracker.current?.close(true);
      },
      onPointerCancel() { tracker.current?.release(); },
      onContextMenu(event) { if (touched.current) event.preventDefault(); },
      onClickCapture(event) {
        // 길게 눌러 편 뒤의 click은 누른 것이 아니다.
        if (held.current) {
          held.current = false;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        tracker.current?.close(true);
      },
      onFocus(event) {
        // 목록은 Tab으로도 닫히며 초점을 돌려준다. 그때는 사람이 제독으로 온 것이 아니다.
        const from = event.relatedTarget;
        if (!lastKeyWasTab || from instanceof Element && from.closest(".companion-partner-list, .companion-admiral-ways")) return;
        touched.current = false;
        tracker.current?.pin();
      },
      onBlur,
    },
    box: (
      <span className="companion-chat-ways" onBlur={onBlur}>
        <AdmiralWaysBox
          open={open}
          placement={placement ?? { side: "above", x: 0, y: 0 }}
          area={placement?.area ?? { width: 1, height: 1 }}
          chatOpen
          t={getCompanionT(language)}
          boxRef={boxRef}
          width={WIDTH}
          onTalk={() => {
            tracker.current?.close(true);
            onTalk();
          }}
          onLeave={() => {
            tracker.current?.close(true);
            seatRef.current?.focus({ preventScroll: true });
          }}
        />
      </span>
    ),
  };
}
