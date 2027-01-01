import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type Ref } from "react";
import type { CompanionDeskPins } from "../../../../slots/index.js";

export type DeskSide = keyof CompanionDeskPins;

/** 손잡이를 떠난 뒤 단추를 접기까지. 선과 단추 사이를 건너는 동안 사라지지 않는다. */
const LEAVE_MS = 220;

const ARROWS: Readonly<Record<DeskSide, string>> = {
  left: "M12.6 8H3.6M7.2 4.3 3.5 8l3.7 3.7",
  // 가운데 칸은 옆으로 빠지지 않고 제독에게 작아지며 돌아간다.
  center: "M13.2 2.8 9.5 6.5M9.4 3.4v3.2h3.2M2.8 13.2l3.7-3.7M6.6 12.6V9.4H3.4",
  right: "M3.4 8h9M8.8 4.3 12.5 8l-3.7 3.7",
};

/**
 * 칸 바깥의 손잡이. 평소에는 흐린 선 하나이고, 커서가 가까이 오면 닫기와 고정이 나온다. 선을 끌면 크기가 바뀐다.
 * 고정한 칸은 선이 이어지고, 풀면 가운데가 벌어진다. 칸 안에는 아무것도 더하지 않는다.
 */
export function DeskEdge({ side, open, pinned, near, at, labels, grip, edgeRef, onNear, onSettled, onClose, onPin }: {
  readonly side: DeskSide;
  readonly open: boolean;
  readonly pinned: boolean;
  readonly near: boolean;
  /** 칸의 그 가장자리. 가운데 칸은 오른쪽 위 모서리다. */
  readonly at: { readonly left?: number; readonly right?: number; readonly top?: number };
  readonly labels: { readonly group: string; readonly close: string; readonly pin: string };
  /** 선을 끄는 동안의 처리기. */
  readonly grip: {
    readonly onPointerDown: (event: ReactPointerEvent) => void;
    readonly onPointerMove?: (event: ReactPointerEvent) => void;
    readonly onLostPointerCapture?: () => void;
  };
  readonly edgeRef: Ref<HTMLDivElement>;
  readonly onNear: (near: boolean) => void;
  /** 단추가 튀어나와 자리를 잡았다. 누를 수 있는 자리를 다시 잰다. */
  readonly onSettled: () => void;
  readonly onClose: () => void;
  readonly onPin: () => void;
}) {
  const zoneRef = useRef<HTMLDivElement | null>(null);
  const leaving = useRef<number | undefined>(undefined);
  /** 누르기 시작한 단추. 손가락으로 선을 눌러 단추가 나온 그 한 번이 단추까지 누르지 않게 한다. */
  const pressed = useRef<EventTarget | null>(null);
  const stay = (): void => {
    window.clearTimeout(leaving.current);
    onNear(true);
  };
  const leave = (): void => {
    window.clearTimeout(leaving.current);
    leaving.current = window.setTimeout(() => onNear(false), LEAVE_MS);
  };
  useEffect(() => () => window.clearTimeout(leaving.current), []);
  // 투명한 자리로 나가면 뒤 앱이 커서를 받아 떠났다는 알림이 오지 않을 때가 있다. 다른 곳에서 커서를 보면 접는다.
  useEffect(() => {
    if (!near) return undefined;
    const away = (event: PointerEvent): void => {
      if (event.target instanceof Node && zoneRef.current?.contains(event.target) || zoneRef.current?.querySelector(":focus-visible")) return;
      leave();
    };
    window.addEventListener("pointermove", away);
    window.addEventListener("pointerdown", away);
    return () => {
      window.removeEventListener("pointermove", away);
      window.removeEventListener("pointerdown", away);
    };
  }, [near]); // eslint-disable-line react-hooks/exhaustive-deps -- `leave`는 타이머와 `onNear`만 쓴다.
  const button = (act: "close" | "pin", label: string, run: () => void, glyph: React.JSX.Element) => (
    <button
      type="button"
      className="desk-edge-button"
      data-act={act}
      data-testid={`desk-${side}-${act}`}
      {...(near ? { "data-desk-hit": "" } : {})}
      aria-label={`${labels.group}, ${label}`}
      aria-pressed={act === "pin" ? pinned : undefined}
      // 월드와 대화가 쥔 초점을 가져오지 않는다.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => { pressed.current = event.currentTarget; }}
      onClick={(event) => {
        if (event.detail > 0 && pressed.current !== event.currentTarget) return;
        run();
      }}
    >
      {glyph}
      <span className="desk-edge-label" aria-hidden="true" {...(near ? { "data-desk-hit": "" } : {})}>{label}</span>
    </button>
  );
  return (
    <div
      ref={edgeRef}
      className="desk-edge"
      data-side={side}
      data-near={near || undefined}
      data-pinned={pinned || undefined}
      data-testid={`desk-edge-${side}`}
      role="group"
      aria-label={labels.group}
      inert={!open || undefined}
      style={at}
    >
      <div
        ref={zoneRef}
        className="desk-edge-zone"
        onPointerEnter={(event) => { if (event.pointerType !== "touch") stay(); }}
        onPointerLeave={(event) => { if (event.pointerType !== "touch") leave(); }}
        onPointerDownCapture={() => { pressed.current = null; stay(); }}
        onFocus={(event) => { if (event.target.matches(":focus-visible")) stay(); }}
        onBlur={leave}
        onTransitionEnd={(event) => { if (event.propertyName === "translate") onSettled(); }}
      >
        <span className="desk-edge-hit" {...(open ? { "data-desk-hit": "" } : {})} />
        {side === "center" && near && <span className="desk-edge-reach" data-desk-hit="" />}
        {button("close", labels.close, onClose, <svg viewBox="0 0 16 16" aria-hidden="true"><path d={ARROWS[side]} /></svg>)}
        {side === "center" ? (
          <svg className="desk-edge-arc" viewBox="0 0 60 60" aria-hidden="true" {...grip}>
            <path className="desk-edge-arc-hit" d="M32.4 3.1A27 27 0 0 1 56.9 27.6" />
            <path />
            <path />
          </svg>
        ) : <span className="desk-edge-line" aria-hidden="true" {...grip}><i /><i /></span>}
        {button("pin", labels.pin, onPin, (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path className="desk-edge-pin-head" d="M5.7 2.6h4.6l-.7 1v2.6l1.9 2.5H4.5l1.9-2.5V3.6z" />
            <path d="M8 8.9v4.5" />
          </svg>
        ))}
      </div>
    </div>
  );
}
