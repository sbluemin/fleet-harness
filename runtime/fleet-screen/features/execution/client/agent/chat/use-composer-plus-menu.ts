import * as React from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";

import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";

export function useComposerPlusMenu(
  menuOpen: boolean,
  setMenuOpen: (open: boolean) => void,
  menuRef: React.RefObject<HTMLDivElement | null>,
  plusRef: React.RefObject<HTMLButtonElement | null>,
  plusAnchorRefs: readonly React.RefObject<HTMLElement | null>[],
) {
  usePopupDismiss({
    open: menuOpen,
    surfaceRef: menuRef,
    anchorRefs: plusAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      setMenuOpen(false);
      if (reason === "escape") plusRef.current?.focus();
    },
  });
  React.useEffect(() => {
    if (!menuOpen) return;
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR)?.focus();
    });
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab") { setMenuOpen(false); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const at = items.findIndex((item) => item === doc.activeElement);
      const next = event.key === "Home" || (event.key === "ArrowDown" && at === items.length - 1)
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && at <= 0)
          ? items.length - 1
          : event.key === "ArrowDown" ? at + 1 : at - 1;
      items[next]?.focus();
    };
    doc.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      doc.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, menuRef, setMenuOpen]);
}
