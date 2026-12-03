import { PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId, type PopupDismissReason } from "@fleet-console/ui/popup-layer";
import { useEffect, useId, useRef, useState, type PointerEvent, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import { MobileIcon } from "./mobile-icons.js";
import { openedByKeyboard } from "./mobile-input-modality.js";

const DRAG_START = 6;
const DRAG_CLOSE = 110;

/**
 * 하단 시트 공통 골격. 스크림·손잡이 끌어내리기·머리(제목 가운데, 오른쪽 닫기)·스크롤 본문·발을 소유하고,
 * 시트 종류마다 본문과 발만 채운다. 시트에서 다른 시트를 열면(`pushMobileSheet`) 쌓이고, 닫기·스크림·끌어내리기는
 * 앞 시트로 돌아간다 — 동작을 끝내는 버튼은 `closeMobileSheets`로 모두 닫는다.
 */
export function MobileSheet({ title, ariaLabel, labelledBy, onClose, full = false, footer, children, className, focusInputOnTouch = true, dismissible = true, scrimDismissible = true, describedBy }: {
  readonly title?: string;
  readonly ariaLabel?: string;
  /** 제목 없이 여는 시트가 질문을 가리키는 자리 — 확인 시트가 질문 한 문장을 가리킨다. */
  readonly labelledBy?: string;
  readonly dismissible?: boolean;
  readonly scrimDismissible?: boolean;
  readonly describedBy?: string;
  /** 닫기·스크림·끌어내리기·뒤로가 부른다. 호출자는 보통 `popMobileSheet`를 넘긴다. */
  readonly onClose: () => void;
  readonly full?: boolean;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  /** 터치로 열 때 첫 입력칸에 포커스를 줄지. 글을 쓰러 여는 시트는 기본(true)이고, 목록을 고르는 시트(폴더)는 false라 키보드가 목록을 가리지 않는다. */
  readonly focusInputOnTouch?: boolean;
}) {
  const t = useT();
  const layerId = usePopupLayerId();
  const [leaving, setLeaving] = useState(false);
  const [dragY, setDragY] = useState<number | null>(null);
  const dragRef = useRef<{ pointerId: number; startY: number; moved: boolean } | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const leaveTimerRef = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const titleId = useId();
  const dismissibleRef = useRef(dismissible); dismissibleRef.current = dismissible;
  const clearLeaveTimer = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };
  const finish = () => {
    if (!dismissibleRef.current) return;
    if (leaveTimerRef.current !== null) return;
    setLeaving(true);
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null;
      if (dismissibleRef.current) closeRef.current();
      else setLeaving(false);
    }, 220);
  };
  const closeImmediately = () => {
    clearLeaveTimer();
    closeRef.current();
  };

  useEffect(() => clearLeaveTimer, []);

  // 열리면 첫 입력(없으면 첫 버튼)으로, 닫히면 연 손가락이 있던 곳으로 초점을 돌려 준다.
  // (뒤로 가기의 history 항목은 시트 하나하나가 아니라 호스트가 쌓인 시트 전체에 대해 하나만 든다.)
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // 입력칸은 터치로 열어도 포커스를 받는다(글을 쓰러 연 시트). 버튼으로는 키보드로 열었을 때만 옮긴다(PR-0c).
    const target = openedByKeyboard() ? "input, textarea, button:not(.mobile-sheet-close)" : focusInputOnTouch ? "input, textarea" : null;
    if (target) panelRef.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    return () => { opener?.focus?.({ preventScroll: true }); };
  }, []);

  // Esc·막 누름은 220ms 닫힘 애니메이션을 유지하고, 서버 전환·정지 덮개의 일괄 닫기(`dismissAllLayers` → "blur")는 즉시 닫는다.
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: panelRef,
    outsidePolicy: "topmost",
    dismissOnOutsidePointer: scrimDismissible,
    dismissOnEscape: true,
    enabled: dismissible,
    onDismiss: (reason: PopupDismissReason) => {
      if (reason === "blur") {
        closeImmediately();
        return;
      }
      finish();
    },
  });

  // `aria-modal="true"` 시트가 하드웨어 키보드 Tab을 시트 안에 가둔다.
  // 첫 초점(터치 시 입력칸만, 키보드 시 첫 조작 요소)과 닫힘 시 opener 복귀는 위 효과가 그대로 소유한다(PR-0c).
  usePopupFocus({
    open: true,
    layerId,
    containerRef: panelRef,
    autoFocus: false,
    trapTab: true,
    restoreFocus: false,
  });

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!dismissibleRef.current) return;
    dragRef.current = { pointerId: event.pointerId, startY: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientY - drag.startY;
    if (!drag.moved && Math.abs(delta) < DRAG_START) return;
    drag.moved = true;
    setDragY(Math.max(0, delta));
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.moved && event.clientY - drag.startY > DRAG_CLOSE) { setDragY(null); finish(); return; }
    setDragY(null);
  };

  return (
    <PopupPortal open layerId={layerId} mode="modal" blocking>
      <div className={`mobile-sheet-scrim${leaving ? " is-leaving" : ""}`} role="presentation" aria-hidden="true" />
      <div
        ref={panelRef}
        className={`mobile-sheet${full ? " is-full" : ""}${leaving ? " is-leaving" : ""}${dragY !== null ? " is-dragging" : ""}${className ? ` ${className}` : ""}`}
        style={dragY !== null ? { transform: `translateY(${dragY}px)` } : undefined}
        role="dialog"
        data-host-surface="mobile-sheet"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : title ? titleId : labelledBy}
        aria-describedby={describedBy}
      >
        <div className="mobile-sheet-handle" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}><i /></div>
        {title ? <div className="mobile-sheet-title">
          <span id={titleId}>{title}</span>
          <button type="button" className="mobile-sheet-close" disabled={!dismissible} onClick={finish} aria-label={t("mobile.sheet.close")}><MobileIcon name="x" size={20} /></button>
        </div> : null}
        <div className="mobile-sheet-body">{children}</div>
        {footer ? <div className="mobile-sheet-foot">{footer}</div> : null}
      </div>
    </PopupPortal>
  );
}
