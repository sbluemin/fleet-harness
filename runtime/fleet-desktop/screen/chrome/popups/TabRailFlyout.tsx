/**
 * Unpinned vertical tab rail hover flyout rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`) mode.
 *
 * Sits directly over the left edge of the page at 237px width without pushing page layout.
 * Outer portal wrapper has `pointer-events: none`; only the flyout rail accepts pointer input.
 */

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type TransitionEvent,
} from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { POPUP_LAYER_SLOT_DEFAULT_Z } from "../../../bridge/popups.js";
import { AgentGlyph, GlobeGlyph, PinGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { deriveTabStripModel, type TabRowModel } from "../model.js";
import { moveVerticalTabFocus, revealActiveTabInStrip } from "../TabStrip.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";
import { computeRailFlyoutRect, useChromePopupPool } from "./pool-context.js";

const RAIL_COLLAPSE_FALLBACK_MS = 220;

export interface TabRailFlyoutProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly keyboardTabId: string | null;
  readonly autoCollapsed: boolean;
  readonly railRect: ViewportRect | null;
  /** True while the CSS collapse transition is running before unmounting the `rail` slot view. */
  readonly closing?: boolean;
  readonly onCollapseComplete?: () => void;
  readonly onPointerEnter: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerLeave: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (x: number, y: number, tabId?: string) => void;
  readonly onClose: () => void;
}

function FlyoutTabFavicon({ src }: { readonly src: string | null }): ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = src !== null && failedSrc !== src;
  return (
    <span className="fc-tab-icon">
      {showImage ? (
        <img src={src} alt="" draggable={false} onError={() => setFailedSrc(src)} />
      ) : (
        <GlobeGlyph />
      )}
    </span>
  );
}

export function TabRailFlyout({
  state,
  t,
  actions,
  railRect,
  keyboardTabId,
  autoCollapsed,
  closing = false,
  onCollapseComplete,
  onPointerEnter,
  onPointerLeave,
  onContextMenu,
  onClose,
}: TabRailFlyoutProps): ReactElement | null {
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const pool = poolCtx?.pool ?? null;
  const hostRect = poolCtx?.hostRect ?? null;
  const stripRect = poolCtx?.stripRect ?? null;
  const collapseDoneRef = useRef(false);
  const model = useMemo(() => deriveTabStripModel(state, t, undefined, autoCollapsed), [state, t, autoCollapsed]);
  const hidden = model.horizontal || model.pinned;

  // Pre-expand `rail` slot before first paint and keep expanded throughout collapse transition.
  useLayoutEffect(() => {
    if (!pool) return;
    if (hidden) {
      pool.setSlotRect("rail", null);
      return;
    }
    const nextRect = computeRailFlyoutRect({
      railRect,
      hostRect,
      stripRect,
    });
    pool.setSlotRect("rail", nextRect, {
      zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.rail,
      inputMode: "passive",
    });
  }, [pool, hidden, railRect, hostRect, stripRect]);

  // Park `rail` slot ONLY on unmount (after collapse transition completes).
  // Depend strictly on the stable `pool` instance so geometry updates never park the slot.
  useEffect(() => {
    if (!pool) return;
    return () => {
      pool.setSlotRect("rail", null);
    };
  }, [pool]);

  // Wait for CSS collapse transition before notifying parent to unmount and shrink the `rail` view.
  useEffect(() => {
    if (!closing) {
      collapseDoneRef.current = false;
      return;
    }
    if (!onCollapseComplete) return;
    collapseDoneRef.current = false;
    const win = poolCtx?.hostDocument?.defaultView ?? flyoutRef.current?.ownerDocument.defaultView;
    const reducedMotion = win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
    const delayMs = reducedMotion ? 0 : RAIL_COLLAPSE_FALLBACK_MS;
    const timer = setTimeout(() => {
      if (collapseDoneRef.current) return;
      collapseDoneRef.current = true;
      onCollapseComplete();
    }, delayMs);
    return () => {
      clearTimeout(timer);
    };
  }, [closing, onCollapseComplete, poolCtx]);

  // Keep the active tab scrolled into view when the vertical flyout opens or active tab changes.
  useLayoutEffect(() => {
    if (hidden) return;
    const scrollEl = scrollRef.current;
    const tabsEl = tabsRef.current;
    if (!scrollEl || !tabsEl) return;
    revealActiveTabInStrip(scrollEl, tabsEl, false, false);
    if (typeof ResizeObserver !== "function") return;
    const scrollObserver = new ResizeObserver(() => revealActiveTabInStrip(scrollEl, tabsEl, false, false));
    scrollObserver.observe(scrollEl);
    return () => {
      scrollObserver.disconnect();
    };
  }, [hidden, keyboardTabId, model.tabs, state.chrome?.activeTabId, state.spaceId]);

  if (hidden) return null;

  const top = railRect?.y ?? 52;
  const left = railRect?.x ?? 0;
  const height = railRect && railRect.height > 0 ? railRect.height : undefined;

  const handleTransitionEnd = (event: TransitionEvent<HTMLDivElement>): void => {
    if (!closing || !onCollapseComplete || collapseDoneRef.current) return;
    if (event.target !== flyoutRef.current) return;
    collapseDoneRef.current = true;
    onCollapseComplete();
  };

  const handleTabClick = (tab: TabRowModel): void => {
    if (!tab.active) {
      void actions.selectTab({ surface: state.surface, tabId: tab.id });
    }
  };

  const handleTabMouseDown = (event: MouseEvent<HTMLDivElement>, tab: TabRowModel): void => {
    if (event.button === 1 && !tab.closeLocked) {
      event.preventDefault();
      void actions.closeTab({ surface: state.surface, tabId: tab.id });
    }
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>, tab: TabRowModel): void => {
    moveVerticalTabFocus(event);
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      handleTabClick(tab);
    }
  };

  return (
    <ChromePopupPortal
      name="rail-flyout"
      tier="popover"
      slot="rail"
      mode="passive"
      interactive={false}
      lang={state.lang}
      surfaceRef={flyoutRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape={!closing}
      onDismiss={onClose}
    >
      <div
        ref={flyoutRef}
        className={`fc-rail is-open fc-rail-flyout${closing ? " is-closing" : ""}${model.viewLocked ? " is-viewing" : ""}`}
        role="group"
        aria-label={model.groupLabel}
        style={{
          position: "fixed",
          left: `${left}px`,
          top: `${top}px`,
          height: height !== undefined ? `${height}px` : undefined,
          bottom: height === undefined ? "0px" : undefined,
          pointerEvents: closing ? "none" : "auto",
        }}
        onTransitionEnd={handleTransitionEnd}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onContextMenu={(event) => {
          event.preventDefault();
          // Convert from content-sized `rail` slot coordinates into host screen CSS coordinates.
          const offset = poolCtx?.pool.mode === "view-pool" ? poolCtx.pool.getSlotOffset("rail") : { x: 0, y: 0 };
          const tabEl = (event.target as Element | null)?.closest?.("[data-id]");
          const tabId = tabEl?.getAttribute("data-id") ?? undefined;
          onContextMenu(event.clientX + offset.x, event.clientY + offset.y, tabId);
        }}
      >
        <button
          className={`fc-row fc-rail-pin${state.pinned ? " is-set" : ""}`}
          type="button"
          title={model.pinLabel}
          aria-label={model.pinLabel}
          aria-pressed={state.pinned}
          onClick={() => {
            void actions.setStripPrefs({ surface: state.surface, pinned: true });
            onClose();
          }}
        >
          <span className="fc-glyph">
            <PinGlyph />
          </span>
          <span className="fc-label">{model.pinLabel}</span>
        </button>
        <div className="fc-rail-divider" role="separator" />

        <div ref={scrollRef} className="fc-scroll">
          <div
            ref={tabsRef}
            className="fc-tabs"
            role="tablist"
            aria-orientation="vertical"
            aria-label={model.listLabel}
            hidden={model.tabs.length === 0}
          >
            {model.tabs.map((tab, index) => {
              const hasStatus = tab.isWorking || tab.isAgent;
              return (
                <div
                  key={tab.id}
                  className={`fc-tab${tab.id === keyboardTabId ? " is-keyboard-focused" : ""}${tab.active ? " is-active" : ""}${tab.loading ? " is-loading" : ""}${tab.isAgent ? " is-agent" : ""}${tab.isWorking ? " is-working" : ""}${tab.activeActor ? " has-operator" : ""}`}
                  role="tab"
                  tabIndex={0}
                  data-id={tab.id}
                  aria-selected={tab.active}
                  aria-label={[tab.title, tab.disambiguator, tab.activeActor ? t("tab.workingBy", { actor: tab.activeActor }) : null].filter(Boolean).join(" · ")}
                  title={tab.tooltip}
                  onMouseDown={(event) => handleTabMouseDown(event, tab)}
                  onClick={() => handleTabClick(tab)}
                  onKeyDown={(event) => handleTabKeyDown(event, tab)}
                >
                  <FlyoutTabFavicon src={tab.favicon} />
                  <span className="fc-tab-title">
                    <span className="fc-tab-position" aria-hidden="true">{index + 1} / {model.tabs.length}</span>
                    {tab.title}
                  </span>
                  {tab.activeActor && (
                    <span
                      className="fc-tab-operator"
                      style={{ "--fc-op-hue": String(tab.operatorHueDeg) } as CSSProperties}
                      title={t("tab.workingBy", { actor: tab.activeActor })}
                    >
                      <span className="fc-tab-operator-avatar" aria-hidden="true">
                        {tab.operatorInitial}
                      </span>
                      <span className="fc-tab-operator-name">{tab.activeActor}</span>
                    </span>
                  )}
                  <span className="fc-tab-tail">
                    {tab.disambiguator && <span className="fc-tab-disambiguator">{tab.disambiguator}</span>}
                    {(hasStatus || !model.viewLocked) && (
                      <span className={`fc-tab-action-slot${hasStatus ? " has-status" : ""}${tab.closeLocked ? " is-close-locked" : ""}`}>
                        {hasStatus && (
                          <span className="fc-tab-status-group">
                            {tab.isWorking && <span className="fc-tab-pulse" aria-hidden="true" />}
                            {tab.isAgent && (
                              <span
                                className="fc-tab-agent"
                                role="img"
                                title={tab.activeActor ? t("tab.workingBy", { actor: tab.activeActor }) : t("space.agentTab")}
                                aria-label={tab.activeActor ? t("tab.workingBy", { actor: tab.activeActor }) : t("space.agentTab")}
                              >
                                <AgentGlyph />
                              </span>
                            )}
                          </span>
                        )}
                        {!model.viewLocked && (
                          <button
                            className="fc-tab-close"
                            type="button"
                            disabled={tab.closeLocked}
                            title={tab.closeTitle}
                            aria-label={t("closeTab")}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!tab.closeLocked) {
                                void actions.closeTab({ surface: state.surface, tabId: tab.id });
                              }
                            }}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>

          {!model.newTabHidden && (
            <button
              className="fc-row fc-new"
              type="button"
              disabled={model.newTabDisabled}
              title={model.newTabLabel}
              aria-label={model.newTabLabel}
              onClick={() => {
                void actions.newTab({ surface: state.surface });
              }}
            >
              <span className="fc-glyph">+</span>
            </button>
          )}
        </div>
      </div>
    </ChromePopupPortal>
  );
}
