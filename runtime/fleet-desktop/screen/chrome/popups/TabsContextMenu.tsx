/**
 * Tab strip right-click context menu rendered on `@fleet-console/ui/popup-layer` in `modal` (`hold()`) mode.
 *
 * Clamps position inside the owner viewport, focuses the first enabled item on open,
 * supports ArrowUp/ArrowDown/Home/End navigation, and dismisses on Escape or outside press.
 */

import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import { DESKTOP_BROWSER_TAB_ALIAS_MAX } from "@fleet-console/protocol/desktop/browser-chrome";
import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import {
  AgentGlyph,
  PenGlyph,
  PinGlyph,
  PlusGlyph,
  PointerGlyph,
  TabsCollapseGlyph,
  TabsHorizontalGlyph,
  TabsVerticalGlyph,
} from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { isChromeViewLocked } from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { clampToViewport } from "./geometry.js";
import { useChromePopupPool } from "./pool-context.js";

export interface TabsContextMenuProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly at: { readonly x: number; readonly y: number };
  readonly tabId?: string;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

export function TabsContextMenu({
  state,
  t,
  actions,
  at,
  tabId,
  returnFocusTo,
  onClose,
}: TabsContextMenuProps): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({
    left: at.x,
    top: at.y,
  });

  const [aliasDraft, setAliasDraft] = useState<string | null>(null);
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const ready = state.chrome !== null && state.chrome.available && !state.busy;
  const horizontal = state.orientation === "horizontal";

  const targetTab = tabId ? (state.chrome?.tabs.find((candidate) => candidate.id === tabId) ?? null) : null;
  const targetSpace = targetTab
    ? (state.chrome?.spaces.find((candidate) => candidate.id === targetTab.spaceId) ?? null)
    : null;
  const matchedOperator = targetTab && targetSpace?.activeOperators
    ? (targetSpace.activeOperators.find((op) => op.tabId === targetTab.id) ?? null)
    : null;
  const stopParticipantId = targetTab?.activeParticipantId ?? matchedOperator?.participantId ?? null;
  const stopActor = targetTab?.activeActor ?? matchedOperator?.actor ?? null;
  const stopTarget =
    !viewLocked && targetTab && stopParticipantId && stopActor
      ? {
          participantId: stopParticipantId,
          actor: stopActor,
          spaceId: targetTab.spaceId,
        }
      : null;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    // Measure viewport size from the host screen window (not the content-sized slot view).
    const win = poolCtx?.hostDocument?.defaultView ?? el.ownerDocument.defaultView;
    const box = el.getBoundingClientRect();
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    if (vw > 0 && vh > 0 && box.width > 0 && box.height > 0) {
      setPos(clampToViewport(at.x, at.y, box.width, box.height, vw, vh, 8));
    } else {
      setPos({ left: at.x, top: at.y });
    }
  }, [poolCtx, at.x, at.y, horizontal, state.pinned, state.autoExpand, viewLocked, stopTarget?.participantId, aliasDraft !== null]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const el = menuRef.current;
    if (!el) return;
    const items = Array.from(el.querySelectorAll<HTMLElement>(".fc-menu-item:not(:disabled)"));
    if (items.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const active = el.ownerDocument.activeElement as HTMLElement | null;
      const index = active ? items.indexOf(active) : -1;
      const next = index < 0 ? (step > 0 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
      items[next]!.focus({ preventScroll: true });
    } else if (event.key === "Home") {
      event.preventDefault();
      items[0]!.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      items[items.length - 1]!.focus({ preventScroll: true });
    }
  };

  return (
    <ChromePopupPortal
      name="tabs-menu"
      tier="popover"
      primaryScope="full-pane"
      mode="modal"
      backdrop="transparent"
      lang={state.lang}
      surfaceRef={menuRef}
      returnFocusRef={returnFocusTo}
      autoFocus
      trapTab
      dismissOnOutsidePointer
      dismissOnEscape
      onDismiss={onClose}
    >
      <div
        ref={menuRef}
        className="fc-menu fc-tabs-menu"
        role="menu"
        aria-label={t("tabsMenu")}
        style={{
          position: "fixed",
          left: `${pos.left}px`,
          top: `${pos.top}px`,
          right: "auto",
          pointerEvents: "auto",
        }}
        onKeyDown={handleKeyDown}
      >
        {stopTarget && (
          <>
            <button
              className="fc-menu-item is-danger"
              type="button"
              role="menuitem"
              disabled={!ready}
              onClick={() => {
                void actions.setControl({
                  surface: state.surface,
                  control: "stop",
                  participantId: stopTarget.participantId,
                  spaceId: stopTarget.spaceId,
                });
                onClose();
              }}
            >
              <span className="fc-menu-glyph">
                <AgentGlyph size={14} />
              </span>
              <span className="fc-menu-body">
                <strong>{t("tabsMenu.stopAgent", { actor: stopTarget.actor })}</strong>
              </span>
            </button>
            <div className="fc-menu-sep" role="separator" />
          </>
        )}

        {!viewLocked && (
          <>
            <button
              className="fc-menu-item"
              type="button"
              role="menuitem"
              disabled={!ready}
              onClick={() => {
                void actions.newTab({ surface: state.surface });
                onClose();
              }}
            >
              <span className="fc-menu-glyph">
                <PlusGlyph />
              </span>
              <span className="fc-menu-body">
                <strong>{t("newTab")}</strong>
              </span>
            </button>
            {targetTab && (aliasDraft === null ? (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                disabled={!ready}
                onClick={() => setAliasDraft(targetTab.alias ?? "")}
              >
                <span className="fc-menu-glyph"><PenGlyph /></span>
                <span className="fc-menu-body">
                  <strong>{t(targetTab.alias ? "tabsMenu.editAlias" : "tabsMenu.alias")}</strong>
                </span>
              </button>
            ) : (
              <form
                className="fc-tab-alias"
                onSubmit={(event) => {
                  event.preventDefault();
                  void actions.setTabAlias({ surface: state.surface, tabId: targetTab.id, alias: aliasDraft.trim() });
                  onClose();
                }}
              >
                <label>
                  {t("tabsMenu.aliasLabel")}
                  <input
                    autoFocus
                    onKeyDown={(event) => { if (event.key !== "Escape" && event.key !== "Tab") event.stopPropagation(); }}
                    className="fc-dialog-input"
                    maxLength={DESKTOP_BROWSER_TAB_ALIAS_MAX}
                    value={aliasDraft}
                    onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => setAliasDraft(event.currentTarget.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="fc-menu-item"
                  disabled={!ready || aliasDraft.trim() === (targetTab.alias ?? "")}
                >
                  {t(aliasDraft.trim() || !targetTab.alias ? "tabsMenu.saveAlias" : "tabsMenu.removeAlias")}
                </button>
              </form>
            ))}
            <div className="fc-menu-sep" role="separator" />
          </>
        )}

        <button
          className="fc-menu-item"
          type="button"
          role="menuitem"
          onClick={() => {
            void actions.setStripPrefs({
              surface: state.surface,
              orientation: horizontal ? "vertical" : "horizontal",
            });
            onClose();
          }}
        >
          <span className="fc-menu-glyph">
            {horizontal ? <TabsVerticalGlyph /> : <TabsHorizontalGlyph />}
          </span>
          <span className="fc-menu-body">
            <strong>{t(horizontal ? "tabsMenu.vertical" : "tabsMenu.horizontal")}</strong>
          </span>
        </button>

        {!horizontal && (
          <>
            <button
              className="fc-menu-item"
              type="button"
              role="menuitem"
              onClick={() => {
                void actions.setStripPrefs({
                  surface: state.surface,
                  pinned: !state.pinned,
                });
                onClose();
              }}
            >
              <span className="fc-menu-glyph">
                {state.pinned ? <TabsCollapseGlyph /> : <PinGlyph />}
              </span>
              <span className="fc-menu-body">
                <strong>{t(state.pinned ? "tabsMenu.collapse" : "tabsMenu.expand")}</strong>
              </span>
            </button>

            <button
              className="fc-menu-item"
              type="button"
              role="menuitem"
              onClick={() => {
                void actions.setStripPrefs({
                  surface: state.surface,
                  autoExpand: !state.autoExpand,
                });
                onClose();
              }}
            >
              <span className="fc-menu-glyph">
                <PointerGlyph />
              </span>
              <span className="fc-menu-body">
                <strong>{t(state.autoExpand ? "tabsMenu.autoExpandOff" : "tabsMenu.autoExpandOn")}</strong>
              </span>
            </button>
          </>
        )}
      </div>
    </ChromePopupPortal>
  );
}
