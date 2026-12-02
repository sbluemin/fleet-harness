import { FontPicker, type FontPickerProps } from "@fleet-console/font-picker/browser";
import { getConsoleAreaElement, getConsoleAreaRect } from "@fleet-console/ui/console-area";
import {
  getOwnerDocument,
  getOwnerWindow,
  PopupPortal,
  usePopupDismiss,
  usePopupLayerId,
} from "@fleet-console/ui/popup-layer";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";

interface FontMenuProps extends FontPickerProps {
  readonly label: string;
  readonly selectedLabel: string;
  /**
   * 저장이 끝나기를 기다리는 일시 상태. 여닫기는 막되 native `disabled`는 걸지 않는다 — 걸면 고른 뒤 돌아온
   * 포커스가 문서로 빠진다. 영구 사용 불가는 `disabled`가 맡는다.
   */
  readonly busy?: boolean;
}

/** 설정 행의 선택기는 작은 글자 버튼이고, 검색·목록은 열었을 때만 생긴다. */
export function FontMenu({ label, selectedLabel, busy = false, ...picker }: FontMenuProps) {
  const id = useId();
  const layerId = usePopupLayerId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ left: 0, top: 0, maxWidth: 0, maxHeight: 360 });
  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    // 저장 중(busy)에도 버튼은 포커스를 받는다 — 고른 직후 그대로 돌아온다.
    if (restoreFocus) {
      getOwnerWindow(trigger.current)?.focus?.();
      trigger.current?.focus();
    }
  }, []);

  const anchorRefs = useMemo(() => [trigger] as const, []);

  usePopupDismiss({
    open,
    layerId,
    surfaceRef: popup,
    anchorRefs,
    outsidePolicy: "topmost",
    dismissOnResize: true,
    dismissOnScroll: (event) => !(event.target instanceof Node && popup.current?.contains(event.target)),
    onDismiss: (reason) => close(reason === "escape"),
  });

  useLayoutEffect(() => {
    if (!open || !trigger.current || !popup.current) return;
    const place = () => {
      if (!trigger.current || !popup.current) return;
      const area = getConsoleAreaRect(getOwnerWindow(trigger.current));
      const inConsoleArea = getConsoleAreaElement()?.contains(popup.current) === true;
      const originX = inConsoleArea ? area.left : 0;
      const originY = inConsoleArea ? area.top : 0;
      const rect = trigger.current.getBoundingClientRect();
      const pane = trigger.current.closest(".rail-pane-body, .settings-pane")?.getBoundingClientRect();
      const leftLimit = Math.max(16, (pane ? pane.left - originX : 0) + 16);
      const rightLimit = Math.min(area.width - 16, (pane ? pane.right - originX : area.width) - 16);
      const maxWidth = Math.max(200, rightLimit - leftLimit);
      const width = Math.min(popup.current.getBoundingClientRect().width, maxWidth);
      const localBottom = rect.bottom - originY;
      const localTop = rect.top - originY;
      const below = area.height - localBottom - 22;
      const above = localTop - 22;
      const down = below >= Math.min(320, above);
      const maxHeight = Math.max(120, Math.min(360, down ? below : above));
      const height = Math.min(popup.current.scrollHeight, maxHeight);
      setPosition({ maxWidth, maxHeight, left: Math.max(leftLimit, Math.min((rect.right - originX) - width, rightLimit - width)), top: down ? localBottom + 6 : Math.max(16, localTop - height - 6) });
    };
    place();
    popup.current.querySelector<HTMLInputElement>("input[type=search]")?.focus();
    // 글꼴 목록을 불러오거나 검색해 내용 폭이 달라져도 앵커와 화면 안쪽에 붙인다.
    const observer = new ResizeObserver(place);
    observer.observe(popup.current);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const triggerDoc = getOwnerDocument(trigger.current);
    const ownerChanged = () => {
      // 포털은 부모의 inert를 상속하지 않는다. 연결 끊김·다른 모달로 부모가 잠기면 목록도 거둔다.
      if (!trigger.current?.isConnected || trigger.current.closest("[inert], [hidden]")) setOpen(false);
    };
    if (!triggerDoc?.body) {
      ownerChanged();
      return;
    }
    const ownerObserver = new MutationObserver(ownerChanged);
    ownerObserver.observe(triggerDoc.body, { attributes: true, attributeFilter: ["inert", "hidden"], subtree: true });
    ownerChanged();
    return () => ownerObserver.disconnect();
  }, [open]);

  return <>
    <button ref={trigger} type="button" className="settings-font-trigger" aria-label={`${label}: ${selectedLabel}`} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} disabled={picker.disabled} aria-disabled={(busy && !picker.disabled) || undefined} onClick={() => { if (!busy) setOpen(!open); }}>
      <span>{selectedLabel}</span><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
    </button>
    <PopupPortal open={open} layerId={layerId} mode="modal">
      <div ref={popup} id={id} role="dialog" aria-label={label} className="settings-font-popover" style={{ ...position, maxWidth: position.maxWidth || undefined }} onKeyDown={(event) => {
        // 팝오버 안의 컨트롤(검색, 목록, 접힌 묶음, 하단 동작) 사이는 Tab으로 오간다. 끝을 넘어설 때만 닫는다.
        if (event.key === "Tab") {
          const doc = getOwnerDocument(popup.current);
          const stops = [...(popup.current?.querySelectorAll<HTMLElement>("input, button, [tabindex]") ?? [])].filter((element) => element.tabIndex >= 0 && !(element as HTMLButtonElement).disabled);
          const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
          if (!edge || doc?.activeElement === edge) close(true);
        }
      }}>
        <FontPicker {...picker} presentation="choices" onSelectionChange={(next) => { picker.onSelectionChange(next); close(true); }} />
      </div>
    </PopupPortal>
  </>;
}
