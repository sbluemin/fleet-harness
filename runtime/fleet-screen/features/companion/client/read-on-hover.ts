import { useEffect, useRef, type RefObject } from "react";
import { isDomElement, isDomNode } from "@fleet-console/ui/popup-layer";

/** 스쳐 지나가면 움직이지 않는다. */
export const READ_OPEN_MS = 160;
/** 말풍선 사이의 틈을 건너는 동안에는 접지 않는다. */
export const READ_CLOSE_MS = 220;

/**
 * 커서를 올려 두면 전문을 펴고 떠나면 돌려놓는다. 손가락으로 쓰는 화면에서는 한 번 눌러 펴고 다시 눌러 접는다.
 * 무엇을 펼 수 있는지는 `itemOf`가 정한다. 펼 것이 없으면 `null`이다.
 */
export function useReadOnHover(rootRef: RefObject<HTMLElement | null>, options: {
  readonly itemOf: (target: Element) => string | null;
  readonly reading: string | null;
  readonly onRead: (id: string | null) => void;
  readonly active: boolean;
}): void {
  const latest = useRef(options);
  latest.current = options;
  const { active } = options;
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !active) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 커서가 지금 올라가 있는 것. */
    let over: string | null = null;
    /** 글을 골라 끄는 동안에는 밖으로 나가도 접지 않는다. */
    let pressing = false;
    const wait = (next: string | null): void => {
      over = next;
      clearTimeout(timer);
      if (next === latest.current.reading) return;
      timer = setTimeout(() => { if (!pressing) latest.current.onRead(next); }, next === null ? READ_CLOSE_MS : READ_OPEN_MS);
    };
    const ownerWin = root.ownerDocument?.defaultView ?? window;
    const onOver = (event: PointerEvent): void => {
      if (event.pointerType === "touch" || !isDomElement(event.target)) return;
      const next = latest.current.itemOf(event.target);
      if (next !== over || next !== latest.current.reading) wait(next);
    };
    const onOut = (event: PointerEvent): void => {
      if (event.pointerType !== "touch" && !(isDomNode(event.relatedTarget) && root.contains(event.relatedTarget))) wait(null);
    };
    const onDown = (event: PointerEvent): void => { pressing = event.pointerType !== "touch"; };
    const onUp = (): void => {
      if (!pressing) return;
      pressing = false;
      if (over !== latest.current.reading) wait(over);
    };
    const onClick = (event: MouseEvent): void => {
      if ((event as PointerEvent).pointerType !== "touch" || !isDomElement(event.target) || event.target.closest("button, a, input, textarea, select, label, summary")) return;
      const next = latest.current.itemOf(event.target);
      if (next) latest.current.onRead(next === latest.current.reading ? null : next);
    };
    root.addEventListener("pointerover", onOver);
    root.addEventListener("pointerout", onOut);
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("click", onClick);
    ownerWin.addEventListener("pointerup", onUp, true);
    return () => {
      clearTimeout(timer);
      root.removeEventListener("pointerover", onOver);
      root.removeEventListener("pointerout", onOut);
      root.removeEventListener("pointerdown", onDown);
      root.removeEventListener("click", onClick);
      ownerWin.removeEventListener("pointerup", onUp, true);
    };
  }, [active, rootRef]);
}
