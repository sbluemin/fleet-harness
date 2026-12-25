import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { getOwnerWindow, PopupPortal, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import "./commodore-plugins-stage.css";

export function StagePopup({ label, icon, triggerKey, triggerClass = "commodore-stage-icon", surfaceClass, children }: {
  readonly label: string;
  readonly icon: ReactNode;
  readonly triggerClass?: string;
  readonly surfaceClass?: string;
  readonly triggerKey: string;
  readonly children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const layerId = usePopupLayerId();
  const anchor = useRef<HTMLButtonElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const anchorRefs = useMemo(() => [anchor], []);
  const close = () => setOpen(false);
  usePopupDismiss({
    open, layerId, surfaceRef, anchorRefs, outsidePolicy: "topmost",
    dismissOnResize: true, dismissOnBlur: true,
    dismissOnScroll: (event) => event.target === anchor.current?.closest(".commodore-plugins-stage-scroll, .models-stage-scroll"),
    onDismiss: close,
  });
  useLayoutEffect(() => {
    const menu = surfaceRef.current;
    if (!open || !menu || !anchor.current) return;
    const area = getConsoleAreaRect(getOwnerWindow(menu));
    const origin = getFixedOrigin(menu);
    const rect = anchor.current.getBoundingClientRect();
    const right = rect.right - origin.x;
    const bottom = rect.bottom - origin.y + 6;
    const above = rect.top - origin.y - 6;
    menu.style.maxWidth = `${area.width - 16}px`;
    menu.style.left = `${Math.max(8, Math.min(right, area.width - 8) - menu.offsetWidth)}px`;
    const flip = bottom + menu.offsetHeight > area.height - 8 && above > area.height - bottom;
    menu.style.maxHeight = `${(flip ? above : area.height - bottom) - 8}px`;
    menu.style.top = `${flip ? above - menu.offsetHeight : bottom}px`;
  }, [open]);
  usePopupFocus({ open, layerId, containerRef: surfaceRef, autoFocus: true, trapTab: true, returnFocusRef: anchor });
  return <>
    <button type="button" ref={anchor} className={triggerClass} data-trigger-key={triggerKey} aria-label={label} title={label} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)}>{icon}</button>
    <PopupPortal open={open} layerId={layerId} mode="modal">
      {open ? <div ref={surfaceRef} role="dialog" aria-label={label} className={`commodore-stage-popup ${surfaceClass ?? ""}`}>{children(close)}</div> : null}
    </PopupPortal>
  </>;
}
