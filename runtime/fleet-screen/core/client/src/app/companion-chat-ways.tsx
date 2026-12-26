import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ADMIRAL_WAYS_SIZE, admiralWaysWidth } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

import { AdmiralWaysBox, useAdmiralWaysTracker } from "../../../../features/companion/client/admiral-ways.js";
import { getCompanionT } from "../../../../features/companion/client/i18n.js";
import "./companion-chat-ways.css";

/** 채팅창 안의 제독에서 갈 수 있는 곳. 채팅 닫기는 닫기 단추와 같아 두지 않는다. */
export interface ChatAdmiralWays {
  /** 플로우에서 대화로 돌아간다. */
  readonly onTalk?: (() => void) | undefined;
  readonly onFlow?: (() => void) | undefined;
  /** 콘솔 본 창이 따로 있을 때만 있다. */
  readonly onConsole?: (() => void) | undefined;
}

/** 460px 창의 왼쪽에 둘이 나란히 서야 이름표와 닫기 단추를 덮지 않는다. */
const PAIR_WIDTH = 122;
const widthOf = (count: number): number => count === 2 ? PAIR_WIDTH : admiralWaysWidth(count);
const GAP = 6;
const EDGE = 8;
/** 낮은 창에서는 이름표가 옆에 서므로 갈래는 아래로 간다. `companion-partner.css`의 낮은 창과 같다. */
const LOW_HEIGHT = 560;
/** 제독이나 창이 움직이거나, 이름표가 펴져 있거나, 사람이 창을 끌고 있다. */
const BUSY_SHELL = "[data-gesture], [data-hop-opening], [data-hop-closing], [data-avatar-hop-target], [data-flow-seat]";
const BUSY_INSIDE = '.companion-partner-list, .companion-partner-flight, .companion-partner > .avatar-context-trigger[aria-expanded="true"]';

interface Placement { readonly side: "left" | "below" | "above"; readonly x: number; readonly y: number; readonly area: { readonly width: number; readonly height: number } }

/** 창 밖은 잘리고 바탕화면에서는 눌리지도 않는다. 왼쪽에 자리가 없거나 닫기 단추를 덮으면 아래에 선다. */
function placeWays(seat: HTMLElement, box: HTMLElement, width: number, above: boolean): Placement | null {
  const shell = seat.closest<HTMLElement>(".companion-chat-shell");
  const parent = box.offsetParent;
  if (!shell || !(parent instanceof HTMLElement)) return null;
  const card = shell.getBoundingClientRect();
  const origin = parent.getBoundingClientRect();
  const actor = seat.getBoundingClientRect();
  const { height } = ADMIRAL_WAYS_SIZE;
  const close = shell.querySelector(".companion-chat-close")?.getBoundingClientRect();
  const left = actor.left - GAP - width;
  // 몸은 캔버스의 가운데보다 조금 아래에 있다.
  const top = actor.top + actor.height * 0.66 - height / 2;
  const blocked = close !== undefined && left < close.right + 2 && top < close.bottom + 2;
  const beside = !above && card.height > LOW_HEIGHT && left >= card.left + EDGE && !blocked;
  const x = beside ? left : Math.max(card.left + EDGE, Math.min(actor.left, card.right - EDGE - width));
  const y = above ? actor.top - height - GAP : beside ? top : actor.bottom + 4;
  return {
    side: above ? "above" : beside ? "left" : "below",
    x: Math.round(x - origin.left),
    y: Math.round(y - origin.top),
    area: { width: origin.width, height: origin.height },
  };
}

let lastKeyWasTab = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", (event) => { lastKeyWasTab = event.key === "Tab"; }, true);
  window.addEventListener("pointerdown", () => { lastKeyWasTab = false; }, true);
}

/**
 * 채팅창 안의 제독에 갈래를 단다. 언제 펴고 접을지는 바탕화면과 콘솔의 제독과 같은 추적기가 정한다.
 * 누르면 지금 하던 일(상대 목록, 제독에게 돌아가기)이 그대로 되고 갈래는 접힌다.
 */
export function useChatWays(seatRef: RefObject<HTMLElement | null>, ways: ChatAdmiralWays | null, language: string, above = false): {
  readonly seatProps: {
    readonly onPointerDown: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: () => void;
    readonly onContextMenu: (event: MouseEvent<HTMLElement>) => void;
    readonly onClickCapture: (event: MouseEvent<HTMLElement>) => void;
    readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
    readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  };
  readonly box: ReactNode;
  /** 누를 것이 따로 없는 자리에서 바로 편다. */
  readonly show: () => void;
} {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const composing = useRef(false);
  const held = useRef(false);
  const touched = useRef(false);
  const count = [ways?.onTalk, ways?.onFlow, ways?.onConsole].filter(Boolean).length;
  const mayOpen = useCallback((): boolean => {
    const seat = seatRef.current;
    const shell = seat?.closest(".companion-chat-shell");
    return count > 0 && !!seat && !!shell && !composing.current
      && !seat.closest("[inert]") && !shell.matches(BUSY_SHELL) && !shell.querySelector(BUSY_INSIDE);
  }, [count, seatRef]);
  const tracker = useAdmiralWaysTracker(seatRef, boxRef, setOpen, mayOpen);

  useLayoutEffect(() => {
    if (open && seatRef.current && boxRef.current) setPlacement(placeWays(seatRef.current, boxRef.current, widthOf(count), above));
  }, [above, count, open, seatRef]);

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

  const choose = (run: (() => void) | undefined) => run && ((): void => {
    tracker.current?.close(true);
    run();
  });
  const inside = (target: EventTarget | null): boolean => target instanceof Node && (seatRef.current?.contains(target) === true || boxRef.current?.contains(target) === true);
  const onBlur = (event: FocusEvent<HTMLElement>): void => {
    if (tracker.current?.isPinned() && !touched.current && !inside(event.relatedTarget)) tracker.current.close();
  };
  return {
    show: () => tracker.current?.pin(),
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
    box: ways && count > 0 ? (
      <span className="companion-chat-ways" onBlur={onBlur}>
        <AdmiralWaysBox
          open={open}
          placement={placement ?? { side: above ? "above" : "left", x: 0, y: 0 }}
          area={placement?.area ?? { width: 1, height: 1 }}
          chatOpen
          t={getCompanionT(language)}
          boxRef={boxRef}
          width={widthOf(count)}
          onTalk={choose(ways.onTalk)}
          onFlow={choose(ways.onFlow)}
          onConsole={choose(ways.onConsole)}
          onLeave={() => {
            tracker.current?.close(true);
            seatRef.current?.focus({ preventScroll: true });
          }}
        />
      </span>
    ) : null,
  };
}

/** 아직 나눈 말이 없는 첫 화면의 가운데 제독. 누를 것이 따로 없으니 누르면 갈래가 펴진다. */
export function WelcomeWaysSeat({ ways, language, name, children }: {
  readonly ways: ChatAdmiralWays;
  readonly language: string;
  readonly name: string;
  readonly children: ReactNode;
}) {
  const seatRef = useRef<HTMLButtonElement | null>(null);
  const { seatProps, box, show } = useChatWays(seatRef, ways, language);
  return (
    <>
      <button ref={seatRef} type="button" className="companion-welcome-seat" aria-label={name} data-testid="companion-welcome-seat" onClick={show} {...seatProps}>{children}</button>
      {box}
    </>
  );
}
