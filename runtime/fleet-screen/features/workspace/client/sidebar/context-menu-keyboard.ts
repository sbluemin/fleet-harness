import { useEffect, type RefObject } from "react";
import { getOwnerWindow, isDomHTMLElement, usePopupLayer, usePopupRoot } from "@fleet-console/ui/popup-layer";

const MENU_ITEM_SELECTOR = 'button[role^="menuitem"]:not(:disabled)';
// accent 섹션 판별은 data 마커로만 한다 — 접근 이름 문구는 다듬을 수 있는 표현이라 근거로 삼으면 조용히 깨진다.
const ACCENT_OPTION_ATTRIBUTE = "data-accent-option";

function isInputElement(target: unknown): target is HTMLInputElement {
  return isDomHTMLElement(target) && target.tagName === "INPUT";
}

function isButtonElement(target: unknown): target is HTMLButtonElement {
  return isDomHTMLElement(target) && target.tagName === "BUTTON";
}

/** 메뉴 안의 입력 폼은 Escape를 스스로 처리한다(이름 입력 취소). 메뉴가 먼저 닫아 버리지 않는다. */
function editableTarget(target: EventTarget | null): boolean {
  return isDomHTMLElement(target)
    && (target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT");
}

function focusCrossDocument(target: HTMLElement | null, currentWin: Window | null, preventScroll = false): void {
  if (!target || !target.isConnected) return;
  const targetWin = getOwnerWindow(target);
  if (targetWin && currentWin && targetWin !== currentWin) {
    targetWin.focus?.();
  }
  if (preventScroll) target.focus({ preventScroll: true });
  else target.focus();
}

/** 화면 문서 또는 팝업 문서에 포커스가 있을 때만 원래 열기 요소로 포커스를 되돌린다(창 이탈 blur는 제외). */
export function restoreContextMenuFocus(
  target: HTMLElement | null,
  popupDoc: Document | null = null,
  screenDoc: Document | null = typeof document !== "undefined" ? document : null,
): void {
  if (!target || !target.isConnected) return;
  const targetDoc = target.ownerDocument;
  const appHasFocus = Boolean(screenDoc?.hasFocus?.() || popupDoc?.hasFocus?.() || targetDoc?.hasFocus?.());
  if (!appHasFocus) return;
  focusCrossDocument(target, popupDoc?.defaultView ?? null);
}

interface ContextMenuKeyboardOptions {
  readonly open: boolean;
  readonly menuSelector: string;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
  readonly focusFirst?: boolean;
  readonly onEscape: () => void;
}

export function useContextMenuKeyboard({
  open,
  menuSelector,
  returnFocusRef,
  focusFirst = false,
  onEscape,
}: ContextMenuKeyboardOptions): void {
  const popup = usePopupLayer();
  const popupRoot = usePopupRoot();

  useEffect(() => {
    if (!open) return;
    const screenDoc = popup?.screenDocument ?? (typeof document !== "undefined" ? document : null);
    const popupDoc = popupRoot?.ownerDocument ?? popup?.getPopupDocument() ?? null;
    const searchDocs: Document[] = [];
    if (popupDoc) searchDocs.push(popupDoc);
    if (screenDoc && screenDoc !== popupDoc) searchDocs.push(screenDoc);
    if (searchDocs.length === 0) return;

    let cancelled = false;
    let focusFrame: number | null = null;
    let focusFrameWin: Window | null = null;
    let cleanupMenu: (() => void) | null = null;

    const findMenu = (): HTMLElement | null => {
      for (const doc of searchDocs) {
        const found = doc.querySelector<HTMLElement>(menuSelector);
        if (found) return found;
      }
      return null;
    };

    const attach = () => {
      const menu = findMenu();
      if (!menu) return false;
      const menuDoc = menu.ownerDocument;
      const menuWin = menuDoc.defaultView ?? window;
      const items = () => Array.from(menu.querySelectorAll<HTMLButtonElement>(MENU_ITEM_SELECTOR));
      const setCurrent = (nextIndex: number, focus: boolean) => {
        const currentItems = items();
        for (const [index, item] of currentItems.entries()) item.tabIndex = index === nextIndex ? 0 : -1;
        if (focus) currentItems[nextIndex]?.focus();
      };
      if (!menu.contains(menuDoc.activeElement)) {
        // 포인터로 열면 카드가 키 입력을 받되 행은 고르지 않는다. ↓는 첫 항목부터 시작한다.
        const initialIndex = focusFirst ? 0 : -1;
        setCurrent(initialIndex, false);
        menu.tabIndex = -1;
        if (!focusFirst) menu.dataset.menuPointerIdle = "";
        focusFrameWin = menuWin;
        focusFrame = menuWin.requestAnimationFrame(() => {
          if (cancelled || !menu.isConnected || menu.contains(menuDoc.activeElement)) return;
          if (screenDoc && menuDoc !== screenDoc) menuWin.focus?.();
          if (initialIndex >= 0) setCurrent(initialIndex, true);
          else menu.focus({ preventScroll: true });
        });
      }
      const handlePointerMove = () => { delete menu.dataset.menuPointerIdle; };

      const handleKeyDown = (event: KeyboardEvent) => {
        // Escape는 항목이 없어도 닫는다 — 머신 카드처럼 menuitem 없이 폼·설명만 든 메뉴가 여기 걸린다.
        if (event.key === "Escape") {
          if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
          if (editableTarget(event.target)) return;
          event.preventDefault();
          event.stopPropagation();
          const returnFocus = returnFocusRef.current;
          onEscape();
          focusCrossDocument(returnFocus, menuWin);
          return;
        }
        const currentItems = items();
        if (currentItems.length === 0) return;
        const active = menuDoc.activeElement;
        if (event.key === "Enter" && isButtonElement(active) && menu.contains(active)) {
          event.preventDefault();
          event.stopPropagation();
          active.click();
          return;
        }
        // 스와치는 한 줄로 서므로 좌우 화살표는 그 줄 안에서만 돈다 — 줄 밖(새 그룹·그룹 해제)으로
        // 새지 않는다. 위아래는 메뉴 전체를 계속 훑는다.
        const onSwatch = isDomHTMLElement(active) && active.hasAttribute(ACCENT_OPTION_ATTRIBUTE);
        const horizontal = onSwatch && (event.key === "ArrowRight" || event.key === "ArrowLeft");
        const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
        const edge = event.key === "Home" || event.key === "End";
        if (!horizontal && !vertical && !edge) return;
        event.preventDefault();
        event.stopPropagation();
        const ring = horizontal ? currentItems.filter((item) => item.hasAttribute(ACCENT_OPTION_ATTRIBUTE)) : currentItems;
        const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
        const ringIndex = ring.findIndex((item) => item === active);
        const nextInRing = event.key === "Home" ? 0 : event.key === "End" ? ring.length - 1 : forward
          ? (ringIndex + 1) % ring.length
          : ringIndex <= 0 ? ring.length - 1 : ringIndex - 1;
        setCurrent(currentItems.indexOf(ring[nextInRing]!), true);
      };
      const handleFocusIn = (event: FocusEvent) => {
        if (!isInputElement(event.target)) return;
        for (const item of items()) item.tabIndex = -1;
      };
      const contentObserver = new MutationObserver(() => {
        const currentItems = items();
        if (isInputElement(menuDoc.activeElement) && menu.contains(menuDoc.activeElement)) {
          for (const item of currentItems) item.tabIndex = -1;
          return;
        }
        const currentIndex = currentItems.findIndex((item) => item.tabIndex === 0);
        if (currentItems.length > 0) setCurrent(currentIndex, false);
      });

      menu.addEventListener("keydown", handleKeyDown);
      menu.addEventListener("focusin", handleFocusIn);
      menu.addEventListener("pointermove", handlePointerMove);
      contentObserver.observe(menu, { childList: true, subtree: true });
      cleanupMenu = () => {
        menu.removeEventListener("keydown", handleKeyDown);
        menu.removeEventListener("focusin", handleFocusIn);
        menu.removeEventListener("pointermove", handlePointerMove);
        delete menu.dataset.menuPointerIdle;
        contentObserver.disconnect();
      };
      return true;
    };

    const observers: MutationObserver[] = [];
    if (!attach()) {
      for (const doc of searchDocs) {
        if (!doc.body) continue;
        const observer = new MutationObserver(() => {
          if (!attach()) return;
          for (const activeObserver of observers) activeObserver.disconnect();
        });
        observer.observe(doc.body, { childList: true, subtree: true });
        observers.push(observer);
      }
    }
    return () => {
      cancelled = true;
      if (focusFrame !== null) (focusFrameWin ?? window).cancelAnimationFrame(focusFrame);
      for (const observer of observers) observer.disconnect();
      cleanupMenu?.();
    };
  }, [focusFirst, menuSelector, onEscape, open, popup, popupRoot, returnFocusRef]);
}
