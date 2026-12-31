import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Translate } from "@fleet-console/i18n";
import {
  ADMIRAL_WAYS_SIZE,
  admiralWaysWidth,
  computeAdmiralWaysPlacement,
  type AdmiralWaysPlacement,
  type CompanionPlacementAnchor,
} from "@fleet-console/protocol/features/companion/shared/companion-chat-placement";

import "./admiral-ways.css";
import type { CompanionWorkArea } from "../shared/companion-types.js";
import type { CompanionMessageKey } from "./i18n.js";

/** 스쳐 지나가면 펴지 않는다. */
const OPEN_MS = 220;
/** 제독과 팝오버를 모두 벗어난 뒤에 닫는다. */
const CLOSE_MS = 300;
/** 터치로 길게 누르면 편다. */
const HOLD_MS = 450;
/** 이보다 움직이면 누른 것이 아니라 끈 것이다. */
const HOLD_SLOP_PX = 6;
const PAD_PX = 8;

interface Point { readonly x: number; readonly y: number }
interface Box { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

const isInside = (box: Box, point: Point): boolean =>
  point.x >= box.left - PAD_PX && point.x <= box.right + PAD_PX && point.y >= box.top - PAD_PX && point.y <= box.bottom + PAD_PX;

/** 제독을 떠난 점과 팝오버를 감싼 볼록한 길 위인가. 비스듬히 가도 이 안이면 가는 중이다. */
export function isOnTheWay(from: Point, box: Box, point: Point): boolean {
  const points: [number, number][] = [
    [from.x, from.y - 10], [from.x, from.y + 10],
    [box.left - PAD_PX, box.top - PAD_PX], [box.right + PAD_PX, box.top - PAD_PX],
    [box.right + PAD_PX, box.bottom + PAD_PX], [box.left - PAD_PX, box.bottom + PAD_PX],
  ];
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const turn = (o: readonly number[], a: readonly number[], b: readonly number[]): number =>
    (a[0]! - o[0]!) * (b[1]! - o[1]!) - (a[1]! - o[1]!) * (b[0]! - o[0]!);
  const half = (list: readonly [number, number][]): [number, number][] => {
    const chain: [number, number][] = [];
    for (const next of list) {
      while (chain.length > 1 && turn(chain.at(-2)!, chain.at(-1)!, next) <= 0) chain.pop();
      chain.push(next);
    }
    return chain.slice(0, -1);
  };
  const hull = [...half(points), ...half([...points].reverse())];
  return hull.every((corner, index) => turn(corner, hull[(index + 1) % hull.length]!, [point.x, point.y]) >= 0);
}

export interface AdmiralWaysTracker {
  /** 커서가 옮겨 갔다. `pressed`는 어느 단추든 눌려 있는가. */
  move(point: Point, onActor: boolean, pressed: boolean): void;
  leave(): void;
  /** 제독을 눌렀다. 터치면 길게 누르는지 센다. */
  press(point: Point, touch: boolean, onHold: () => void): void;
  release(): void;
  /** 키보드로 왔거나 길게 눌러 폈다. 커서가 떠나도 닫지 않는다. */
  pin(): void;
  /** 닫는다. `spent`이면 커서가 제독을 한 번 떠날 때까지 다시 펴지 않는다. */
  close(spent?: boolean): void;
  isPinned(): boolean;
  dispose(): void;
}

/** 언제 펴고 닫을지. 커서를 DOM 이벤트로 받든 운영체제에서 읽어 오든 같은 규칙을 쓴다. */
export function createAdmiralWaysTracker(options: {
  readonly onChange: (open: boolean) => void;
  /** 펴진 팝오버가 차지한 자리. 커서와 같은 좌표다. */
  readonly box: () => Box | null;
  /** 끌고 있거나 우클릭 메뉴가 떠 있으면 거짓이다. */
  readonly mayOpen: () => boolean;
  /** 이 화면이 모르는 곳에서 단추를 누르고 있는지 묻는다. 물을 곳이 없으면 `null`이다. */
  readonly isPressedElsewhere?: (() => Promise<boolean> | null) | undefined;
}): AdmiralWaysTracker {
  let open = false;
  let disposed = false;
  let pinned = false;
  let spent = false;
  let over = false;
  let from: Point | null = null;
  let pressedAt: Point | null = null;
  let opening: ReturnType<typeof setTimeout> | null = null;
  let closing: ReturnType<typeof setTimeout> | null = null;
  let holding: ReturnType<typeof setTimeout> | null = null;

  const stop = (timer: ReturnType<typeof setTimeout> | null): null => {
    if (timer !== null) clearTimeout(timer);
    return null;
  };
  const setOpen = (next: boolean): void => {
    opening = stop(opening);
    closing = stop(closing);
    if (!next) pinned = false;
    if (open === next) return;
    open = next;
    options.onChange(next);
  };
  const show = (): void => {
    opening = null;
    if (!options.mayOpen()) return;
    const asked = options.isPressedElsewhere?.() ?? null;
    if (asked === null) {
      setOpen(true);
      return;
    }
    void asked.catch(() => false).then((pressed) => {
      if (disposed || open || !over || spent || pressedAt || opening !== null) return;
      // 다른 앱에서 끌던 것을 들고 머물러 있다. 손을 뗄 때까지 기다린다.
      if (pressed) opening = setTimeout(show, OPEN_MS);
      else if (options.mayOpen()) setOpen(true);
    });
  };
  const waitToClose = (): void => { closing ??= setTimeout(() => setOpen(false), CLOSE_MS); };

  return {
    move(point, onActor, pressed) {
      over = onActor;
      if (!onActor) spent = false;
      if (pressedAt && Math.hypot(point.x - pressedAt.x, point.y - pressedAt.y) > HOLD_SLOP_PX) holding = stop(holding);
      if (pressed) {
        opening = stop(opening);
        if (pressedAt && Math.hypot(point.x - pressedAt.x, point.y - pressedAt.y) > HOLD_SLOP_PX) setOpen(false);
        return;
      }
      if (!open) {
        if (onActor && !spent) opening ??= setTimeout(show, OPEN_MS);
        else opening = stop(opening);
        return;
      }
      const box = options.box();
      if (onActor) from = point;
      if (onActor || (box && isInside(box, point))) {
        closing = stop(closing);
        pinned = false;
        return;
      }
      if (pinned) return;
      if (box && from && isOnTheWay(from, box, point)) closing = stop(closing);
      waitToClose();
    },
    leave() {
      over = false;
      spent = false;
      opening = stop(opening);
      if (open && !pinned) waitToClose();
    },
    press(point, touch, onHold) {
      pressedAt = point;
      opening = stop(opening);
      holding = stop(holding);
      if (!touch) return;
      holding = setTimeout(() => {
        holding = null;
        if (!options.mayOpen()) return;
        onHold();
        pinned = true;
        setOpen(true);
      }, HOLD_MS);
    },
    release() {
      pressedAt = null;
      holding = stop(holding);
    },
    pin() {
      if (!options.mayOpen()) return;
      setOpen(true);
      pinned = true;
    },
    close(isSpent = false) {
      spent = isSpent && over;
      setOpen(false);
    },
    isPinned: () => pinned,
    dispose() {
      disposed = true;
      opening = stop(opening);
      closing = stop(closing);
      holding = stop(holding);
    },
  };
}

/** 제독이 DOM 요소로 서 있는 곳에서 추적기에 커서를 이어 준다. 입안의 갑판과 채팅창이 함께 쓴다. */
export function useAdmiralWaysTracker(
  seatRef: RefObject<HTMLElement | null>,
  boxRef: RefObject<HTMLElement | null>,
  onChange: (open: boolean) => void,
  mayOpen: () => boolean,
): RefObject<AdmiralWaysTracker | null> {
  const trackerRef = useRef<AdmiralWaysTracker | null>(null);
  const latest = useRef({ onChange, mayOpen });
  latest.current = { onChange, mayOpen };
  useEffect(() => {
    const tracker = createAdmiralWaysTracker({
      onChange: (open) => latest.current.onChange(open),
      mayOpen: () => latest.current.mayOpen(),
      box: () => boxRef.current?.getBoundingClientRect() ?? null,
    });
    trackerRef.current = tracker;
    const onMove = (event: PointerEvent): void => {
      if (event.pointerType === "touch" && event.buttons === 0) return;
      const onSeat = event.target instanceof Node && seatRef.current?.contains(event.target) === true;
      tracker.move({ x: event.clientX, y: event.clientY }, onSeat, event.buttons !== 0);
    };
    const onUp = (): void => tracker.release();
    const onLeave = (): void => tracker.leave();
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerup", onUp);
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.documentElement.removeEventListener("mouseleave", onLeave);
      tracker.dispose();
      trackerRef.current = null;
    };
  }, [boxRef, seatRef]);
  return trackerRef;
}

/** 오버레이와 콘솔에서는 제독의 자리에서 설 곳을 정한다. */
export function AdmiralWays({ anchor, workArea, openWidth, lower = 0, ...props }: Omit<AdmiralWaysBoxProps, "placement" | "area"> & {
  /** 펴는 순간의 제독. 펴진 동안에는 제독이 움직이지 않는다. */
  readonly anchor: CompanionPlacementAnchor | null;
  readonly workArea: CompanionWorkArea;
  /** 오른쪽에 켜 둔 패널이 덮지 않는 폭. */
  readonly openWidth: number;
  /** 발밑에 다른 것이 있어 그만큼 내려선다. */
  readonly lower?: number;
}) {
  const width = admiralWaysWidth([props.onChat, props.onFlow, props.onConsole].filter(Boolean).length);
  const placement = useMemo<AdmiralWaysPlacement | null>(
    () => {
      if (!anchor) return null;
      const spot = computeAdmiralWaysPlacement({ width: openWidth, height: workArea.height - lower }, anchor, { ...ADMIRAL_WAYS_SIZE, width });
      return spot.side === "below" ? { ...spot, y: spot.y + lower } : spot;
    },
    [anchor, lower, openWidth, width, workArea.height],
  );
  return placement && <AdmiralWaysBox {...props} placement={placement} area={workArea} />;
}

interface AdmiralWaysBoxProps {
  readonly open: boolean;
  readonly placement: Omit<AdmiralWaysPlacement, "side"> & { readonly side: AdmiralWaysPlacement["side"] | "above" };
  /** `placement`를 잰 자리의 크기. */
  readonly area: { readonly width: number; readonly height: number };
  readonly chatOpen: boolean;
  readonly t: Translate<CompanionMessageKey>;
  readonly boxRef: React.RefObject<HTMLDivElement | null>;
  /** 단추 수로 정한 폭 대신 쓴다. */
  readonly width?: number | undefined;
  /** 채팅창의 상단에서는 닫기 단추와 같아 두지 않는다. */
  readonly onChat?: (() => void) | undefined;
  /** 플로우에서 대화로 돌아간다. 채팅을 여닫는 것이 아니라서 이름이 다르다. */
  readonly onTalk?: (() => void) | undefined;
  /** 플로우를 열 길이 없는 자리에서는 없다. */
  readonly onFlow?: (() => void) | undefined;
  /** 콘솔 창을 꺼낼 길이 없는 자리에서는 없다. */
  readonly onConsole?: (() => void) | undefined;
  /** 키보드로 나간다. 초점을 제독에게 돌려준다. */
  readonly onLeave: () => void;
}

/** 제독에서 펴지는 팝오버. 접힌 동안에도 그대로 두어 부드럽게 펴고 접는다. */
export function AdmiralWaysBox({ open, placement, area, chatOpen, t, boxRef, onChat, onTalk, onFlow, onConsole, onLeave, width: ownWidth }: AdmiralWaysBoxProps) {
  const width = ownWidth ?? admiralWaysWidth([onChat, onTalk, onFlow, onConsole].filter(Boolean).length);
  // 접히는 연출 동안 이름이 먼저 바뀌지 않게 한다.
  const [label, setLabel] = useState(chatOpen);
  useLayoutEffect(() => { if (open) setLabel(chatOpen); }, [chatOpen, open]);
  const latest = useRef(onLeave);
  latest.current = onLeave;
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        latest.current();
        return;
      }
      if (!/^Arrow/u.test(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const buttons = [...box.querySelectorAll("button")];
      const index = buttons.findIndex((button) => button === document.activeElement);
      const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? buttons.length - 1 : 1;
      buttons[index < 0 ? 0 : (index + step) % buttons.length]?.focus({ preventScroll: true });
    };
    box.addEventListener("keydown", onKeyDown);
    return () => box.removeEventListener("keydown", onKeyDown);
  }, [boxRef, open]);
  return (
    <div
      ref={boxRef}
      className="companion-admiral-ways"
      role="group"
      aria-label={t("companion.ways.aria")}
      data-companion-hit={open ? "" : undefined}
      data-open={open || undefined}
      data-side={placement.side}
      data-testid="companion-admiral-ways"
      inert={!open}
      style={{
        left: `${(placement.x / area.width) * 100}%`,
        top: `${(placement.y / area.height) * 100}%`,
        width,
        height: ADMIRAL_WAYS_SIZE.height,
      }}
      // 쓰던 입력창이 초점을 잃지 않는다.
      onMouseDown={(event) => event.preventDefault()}
    >
      {onChat && <button type="button" onClick={onChat} data-companion-way="chat">{t(label ? "companion.ways.closeChat" : "companion.ways.openChat")}</button>}
      {onTalk && <button type="button" onClick={onTalk} data-companion-way="talk">{t("companion.ways.backToTalk")}</button>}
      {onFlow && <button type="button" onClick={onFlow} data-companion-way="flow">{t("companion.ways.openFlow")}</button>}
      {onConsole && <button type="button" onClick={onConsole} data-companion-way="console">{t("companion.ways.openConsole")}</button>}
    </div>
  );
}
