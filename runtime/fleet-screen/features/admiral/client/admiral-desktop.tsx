import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { anchorElementAt, scrollMovesAnchor } from "@fleet-console/ui/anchored-scroll-dismissal";
import { getConsoleAreaRect, getFixedOrigin } from "@fleet-console/ui/console-area";
import { restoreContextMenuFocus, useContextMenuKeyboard } from "@fleet-console/ui/context-menu-keyboard";
import { PopupPortal, getOwnerWindow, usePopupDismiss, usePopupLayer, usePopupLayerId } from "@fleet-console/ui/popup-layer";

import { useOptionalScreenSlots, useOptionalSlotValue } from "../../../core/client/src/runtime/screen-context.js";
import type { DesktopOutAdmiral } from "../../../slots/index.js";
import type { AdmiralLanguage } from "./i18n.js";
import "./admiral-desktop.css";

/** 제독을 콘솔의 상단·첫 화면 아바타에서 바탕화면으로 꺼내고 넣는다. 데스크톱 앱이 아니면 아무것도 서지 않는다. */

const NOT_OUT: DesktopOutAdmiral = { out: false, away: false };
const HOVER_OPEN_MS = 110;
const HOVER_CLOSE_MS = 200;

const COPY = {
  ko: {
    takeOut: "바탕화면에 꺼내기",
    putBack: "바탕화면에서 넣기",
    menu: "제독 바탕화면 메뉴",
    picker: "제독 바탕화면 선택",
  },
  en: {
    takeOut: "Bring out to desktop",
    putBack: "Return to console",
    menu: "Admiral desktop actions",
    picker: "Admiral desktop action",
  },
} as const;

function copyFor(language: AdmiralLanguage) {
  return COPY[language === "ko" ? "ko" : "en"];
}

function readAdmiralSeat(element: Element | null | undefined) {
  if (!element) return undefined;
  const target = element.querySelector("canvas") ?? element;
  const rect = target.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return undefined;
  return { x: rect.left + rect.width / 2, y: rect.bottom, size: rect.width };
}

export function useAdmiralDesktop() {
  const companion = useOptionalScreenSlots()?.shell.companion;
  const state = useOptionalSlotValue(companion?.admiralOut ?? null, NOT_OUT);
  const setAdmiralOut = companion?.setAdmiralOut;
  const available = Boolean(setAdmiralOut && companion?.admiralOut);
  const toggle = useCallback((element?: Element | null) => {
    if (!setAdmiralOut) return;
    const seat = readAdmiralSeat(element);
    setAdmiralOut({ out: !state.out, ...(seat ? { seat } : {}) });
  }, [setAdmiralOut, state.out]);
  return {
    available,
    isOut: available && state.out,
    away: available && state.away,
    toggle,
  };
}

export function useAdmiralDesktopHover(enabled: boolean, blocked: boolean) {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, []);

  const close = useCallback(() => {
    clearTimers();
    setOpen(false);
  }, [clearTimers]);

  useEffect(() => {
    if (!enabled || blocked) close();
  }, [blocked, close, enabled]);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [close, open]);

  const scheduleOpen = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!enabled || blocked || event.pointerType === "touch") return;
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    if (open || openTimer.current !== null) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null;
      setOpen(true);
    }, HOVER_OPEN_MS);
  }, [blocked, enabled, open]);

  const keepOpen = useCallback((event: PointerEvent<HTMLElement>) => {
    if (!enabled || blocked || event.pointerType === "touch") return;
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  }, [blocked, enabled]);

  const scheduleClose = useCallback((event: PointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setOpen(false);
    }, HOVER_CLOSE_MS);
  }, []);

  return {
    open: enabled && !blocked && open,
    close,
    triggerProps: enabled
      ? {
          onPointerEnter: scheduleOpen,
          onPointerLeave: scheduleClose,
        }
      : {},
    pickerProps: {
      onPointerEnter: keepOpen,
      onPointerLeave: scheduleClose,
    },
  };
}

export function AdmiralDesktopHoverPicker({ open, isOut, language, placement = "header", pickerProps, onAction }: {
  readonly open: boolean;
  readonly isOut: boolean;
  readonly language: AdmiralLanguage;
  readonly placement?: "header" | "welcome";
  readonly pickerProps: {
    readonly onPointerEnter: (event: PointerEvent<HTMLElement>) => void;
    readonly onPointerLeave: (event: PointerEvent<HTMLElement>) => void;
  };
  readonly onAction: () => void;
}) {
  const copy = copyFor(language);
  const label = isOut ? copy.putBack : copy.takeOut;
  return (
    <div
      className={`admiral-desktop-picker is-${placement}`}
      role="group"
      aria-label={copy.picker}
      data-open={open || undefined}
      data-testid="admiral-desktop-hover-picker"
      inert={!open || undefined}
      {...pickerProps}
    >
      <button
        type="button"
        className="admiral-desktop-picker-btn"
        data-testid="admiral-desktop-hover-action"
        data-admiral-action={isOut ? "put-back" : "take-out"}
        onClick={(event) => {
          event.stopPropagation();
          onAction();
        }}
      >
        <span className="admiral-desktop-icon" aria-hidden="true"><DesktopIcon back={isOut} /></span>
        <span className="admiral-desktop-label">{label}</span>
      </button>
    </div>
  );
}

export function AdmiralDesktopMenu({ anchor, opener, isOut, language, onToggle, onClose }: {
  readonly anchor: DOMRect;
  readonly opener: HTMLElement | null;
  readonly isOut: boolean;
  readonly language: AdmiralLanguage;
  readonly onToggle: () => void;
  readonly onClose: () => void;
}) {
  const copy = copyFor(language);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const anchorElementRef = useRef<Element | null>(null);
  const returnFocusRef = useRef(opener);
  returnFocusRef.current = opener;
  const id = useId();
  const layerId = usePopupLayerId();
  const popup = usePopupLayer();
  const [position, setPosition] = useState({ left: anchor.left, top: anchor.bottom });

  useContextMenuKeyboard({
    open: true,
    menuSelector: `[data-admiral-menu="${CSS.escape(id)}"]`,
    returnFocusRef,
    focusFirst: false,
    onEscape: onClose,
  });

  useLayoutEffect(() => {
    const node = menuRef.current;
    if (!node) return;
    const win = getOwnerWindow(node) ?? window;
    const area = getConsoleAreaRect(win);
    const origin = getFixedOrigin(node);
    const rect = node.getBoundingClientRect();
    setPosition({
      left: Math.max(area.left + 8, Math.min(anchor.left, area.right - rect.width - 8)) - origin.x,
      top: Math.max(area.top + 8, Math.min(anchor.bottom, area.bottom - rect.height - 8)) - origin.y,
    });
  }, [anchor]);

  useEffect(() => {
    anchorElementRef.current = anchorElementAt(anchor, menuRef.current?.parentElement, popup?.screenDocument ?? document);
  }, [anchor, popup]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: menuRef,
    dismissOnOutsidePointer: true,
    dismissOnEscape: true,
    dismissOnBlur: true,
    dismissOnResize: true,
    dismissOnScroll: (event) => scrollMovesAnchor(event, anchor, anchorElementRef.current, menuRef.current),
    outsidePolicy: "cascade",
    onDismiss: (reason) => {
      onClose();
      if (reason === "escape") {
        restoreContextMenuFocus(returnFocusRef.current, menuRef.current?.ownerDocument ?? popup?.getPopupDocument() ?? null, popup?.screenDocument ?? document);
      }
    },
  });

  const label = isOut ? copy.putBack : copy.takeOut;
  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div
        className="admiral-desktop-menu-overlay"
        role="presentation"
        onPointerDown={(event) => event.stopPropagation()}
        onContextMenu={(event) => event.preventDefault()}
      >
        <div
          ref={menuRef}
          data-admiral-menu={id}
          data-testid="admiral-desktop-context-menu"
          role="menu"
          aria-label={copy.menu}
          className="admiral-desktop-menu"
          style={{ position: "fixed", ...position }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="admiral-desktop-menu-item"
            data-testid="admiral-desktop-menu-action"
            data-admiral-action={isOut ? "put-back" : "take-out"}
            onClick={() => {
              onClose();
              onToggle();
            }}
          >
            <span className="admiral-desktop-icon" aria-hidden="true"><DesktopIcon back={isOut} /></span>
            <span className="admiral-desktop-label">{label}</span>
          </button>
        </div>
      </div>
    </PopupPortal>
  );
}

function DesktopIcon({ back }: { readonly back: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 9.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-3" />
      <path d={back ? "M8.5 8.5 3 3m0 3.6V3h3.6" : "M3 3l5.5 5.5m0-3.6v3.6H4.9"} />
    </svg>
  );
}
