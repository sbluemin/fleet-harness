/**
 * Fleet Browser tab strip supporting vertical rail (collapsed 54px / pinned 237px)
 * and horizontal top strip (52px).
 *
 * Non-modal overlays that sit above the native page view (unpinned vertical rail hover
 * flyout and right-click context menu) emit popover requests to be rendered on the
 * popup layer in Mission #22.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../bridge/chrome.js";
import { AgentGlyph, GlobeGlyph, PinGlyph } from "./icons.js";
import type { ChromeTranslator } from "./messages.js";
import { deriveTabStripModel, type TabRowModel, type TabStripModel } from "./model.js";
import type { ChromePopoverRequest } from "./types.js";

const TIGHT_TAB_PX = 112;
const HOVER_LEAVE_MS = 160;

/**
 * Scrolls the tab strip container so the currently active tab stays visible
 * in both horizontal strips and overflowing vertical tab rails / flyouts.
 */
export function revealActiveTabInStrip(
  scrollEl: HTMLElement,
  tabsEl: HTMLElement,
  horizontal: boolean,
  animate: boolean,
): void {
  const activeEl = tabsEl.querySelector<HTMLElement>(".fc-tab.is-keyboard-focused, .fc-tab:focus-visible")
    ?? tabsEl.querySelector<HTMLElement>(".fc-tab.is-active");
  if (!activeEl) return;
  const view = scrollEl.getBoundingClientRect();
  const box = activeEl.getBoundingClientRect();
  const win = tabsEl.ownerDocument.defaultView;
  const reduced =
    typeof win?.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const behavior: ScrollBehavior = !animate || reduced ? "auto" : "smooth";

  if (horizontal) {
    if (!(view.width > 0 && box.width > 0)) return;
    const padEnd =
      win && typeof win.getComputedStyle === "function"
        ? Number.parseFloat(win.getComputedStyle(tabsEl).paddingInlineEnd) || 0
        : 0;
    const right = activeEl === tabsEl.lastElementChild ? box.right + padEnd : box.right;
    const delta =
      box.left < view.left - 0.5 ? box.left - view.left : right > view.right + 0.5 ? right - view.right : 0;
    if (delta === 0) return;
    if (typeof scrollEl.scrollBy === "function") {
      scrollEl.scrollBy({ left: delta, behavior });
    } else {
      scrollEl.scrollLeft += delta;
    }
    return;
  }

  if (!(view.height > 0 && box.height > 0)) return;
  const computed = win && typeof win.getComputedStyle === "function" ? win.getComputedStyle(tabsEl) : null;
  const padStart = computed ? Number.parseFloat(computed.paddingBlockStart) || 0 : 0;
  const padEnd = computed ? Number.parseFloat(computed.paddingBlockEnd) || 0 : 0;
  const top = activeEl === tabsEl.firstElementChild ? box.top - padStart : box.top;
  const bottom = activeEl === tabsEl.lastElementChild ? box.bottom + padEnd : box.bottom;
  const delta =
    top < view.top - 0.5 ? top - view.top : bottom > view.bottom + 0.5 ? bottom - view.bottom : 0;
  if (delta === 0) return;
  if (typeof scrollEl.scrollBy === "function") {
    scrollEl.scrollBy({ top: delta, behavior });
  } else {
    scrollEl.scrollTop += delta;
  }
}

export function moveVerticalTabFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
  const row = event.currentTarget;
  const list = row.parentElement;
  if (!list || list.getAttribute("aria-orientation") !== "vertical") return;
  event.preventDefault();
  const next = event.key === "ArrowDown"
    ? row.nextElementSibling ?? list.firstElementChild
    : row.previousElementSibling ?? list.lastElementChild;
  (next as HTMLElement | null)?.focus();
}

export interface TabStripProps {
  readonly onKeyboardFocus?: (tabId: string | null) => void;
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly activePopover: ChromePopoverRequest | null;
  readonly onPopoverChange: (next: ChromePopoverRequest | null) => void;
  readonly railRef?: RefObject<HTMLDivElement | null>;
  /** V1: True when a narrow pane temporarily auto-collapses a pinned vertical rail without mutating user prefs. */
  readonly autoCollapsed?: boolean;
  readonly onFlyoutPointerEnter?: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onFlyoutPointerLeave?: (event: PointerEvent<HTMLDivElement>) => void;
}

function TabFavicon({
  src,
  monogram,
  onError,
}: {
  readonly src: string | null;
  readonly monogram: string | null;
  readonly onError: () => void;
}): ReactElement {
  return (
    <span className="fc-tab-icon">
      {src !== null ? (
        <img src={src} alt="" draggable={false} onError={onError} />
      ) : monogram !== null ? (
        <span className="fc-tab-icon-monogram" data-length={Array.from(monogram).length} aria-hidden="true">
          {monogram}
        </span>
      ) : (
        <GlobeGlyph />
      )}
    </span>
  );
}

type TabControlsProps = Pick<TabStripProps, "state" | "actions"> & {
  readonly model: TabStripModel;
};

export function NewTabButton({ model, state, actions }: TabControlsProps): ReactElement | null {
  return !model.newTabHidden ? (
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
  ) : null;
}

export function TabRows({
  model,
  actions,
  state,
  t,
  renderFavicon,
  onKeyboardFocus,
  flyout,
}: TabControlsProps & Pick<TabStripProps, "t" | "onKeyboardFocus"> & {
  readonly renderFavicon: (tab: TabRowModel) => ReactElement;
  readonly flyout?: { readonly keyboardTabId: string | null };
}): ReactElement[] {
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

  return model.tabs.map((tab, index) => {
    const hasStatus = tab.isWorking || tab.isAgent;
    return (
      <div
        key={tab.id}
        className={`fc-tab${tab.id === flyout?.keyboardTabId ? " is-keyboard-focused" : ""}${tab.active ? " is-active" : ""}${tab.loading ? " is-loading" : ""}${tab.isAgent ? " is-agent" : ""}${tab.isWorking ? " is-working" : ""}${tab.activeActor ? " has-operator" : ""}`}
        role="tab"
        tabIndex={0}
        data-id={tab.id}
        aria-selected={tab.active}
        aria-label={[tab.title, tab.disambiguator, tab.activeActor ? t("tab.workingBy", { actor: tab.activeActor }) : null].filter(Boolean).join(" · ")}
        title={tab.tooltip}
        onFocus={flyout ? undefined : (event) => {
          if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) {
            onKeyboardFocus?.(tab.id);
          }
        }}
        onBlur={flyout ? undefined : () => onKeyboardFocus?.(null)}
        onMouseDown={(event) => handleTabMouseDown(event, tab)}
        onClick={() => handleTabClick(tab)}
        onKeyDown={(event) => handleTabKeyDown(event, tab)}
      >
        {renderFavicon(tab)}
        <span className="fc-tab-title">
          {flyout && <span className="fc-tab-position" aria-hidden="true">{index + 1} / {model.tabs.length}</span>}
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
  });
}

export function TabStrip({
  state,
  t,
  actions,
  activePopover,
  onPopoverChange,
  railRef,
  autoCollapsed = false,
  onKeyboardFocus,
  onFlyoutPointerEnter,
  onFlyoutPointerLeave,
}: TabStripProps): ReactElement {
  const [failedFavicons, setFailedFavicons] = useState<Readonly<Record<string, string>>>({});
  const model = useMemo(
    () => deriveTabStripModel(state, t, undefined, autoCollapsed, failedFavicons),
    [state, t, autoCollapsed, failedFavicons],
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const hoverLeaveRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [tight, setTight] = useState(false);

  const menuOpen = activePopover?.kind === "tabs-menu";

  // Clean up hover timer on unmount.
  useEffect(() => {
    return () => {
      if (hoverLeaveRef.current !== null) {
        clearTimeout(hoverLeaveRef.current);
        hoverLeaveRef.current = null;
      }
    };
  }, []);

  // Convert vertical mouse wheel to horizontal scroll in horizontal strip mode.
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl || !model.horizontal) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaX === 0 && event.deltaY !== 0) {
        scrollEl.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    };
    scrollEl.addEventListener("wheel", onWheel, { passive: false });
    return () => scrollEl.removeEventListener("wheel", onWheel);
  }, [model.horizontal]);

  // Keep horizontal tab strip minimum width floor & tight close-button collapse synchronized.
  useEffect(() => {
    const tabsEl = tabsRef.current;
    const scrollEl = scrollRef.current;
    if (!tabsEl || !scrollEl) return;

    const win = tabsEl.ownerDocument.defaultView;
    const syncHorizontalMetrics = (): void => {
      if (!model.horizontal) {
        tabsEl.style.minWidth = "";
        setTight(false);
        return;
      }
      if (win && typeof win.getComputedStyle === "function") {
        const children = Array.from(tabsEl.children) as HTMLElement[];
        const box = win.getComputedStyle(tabsEl);
        const gap = Number.parseFloat(box.columnGap) || 0;
        const edges = (Number.parseFloat(box.paddingInlineStart) || 0) + (Number.parseFloat(box.paddingInlineEnd) || 0);
        const floor =
          children.reduce((sum, tab) => sum + (Number.parseFloat(win.getComputedStyle(tab).minWidth) || 0), 0)
          + gap * Math.max(0, children.length - 1)
          + edges;
        tabsEl.style.minWidth = floor > 0 ? `${Math.ceil(floor)}px` : "";
      }
      const first = tabsEl.firstElementChild;
      const width = first ? first.getBoundingClientRect().width : TIGHT_TAB_PX;
      setTight(first !== null && width > 0 && width < TIGHT_TAB_PX);
    };

    const revealActive = (animate: boolean): void => {
      revealActiveTabInStrip(scrollEl, tabsEl, model.horizontal, animate);
    };

    syncHorizontalMetrics();
    revealActive(true);

    if (typeof ResizeObserver !== "function") return;
    const tabsObserver = new ResizeObserver(syncHorizontalMetrics);
    const scrollObserver = new ResizeObserver(() => revealActive(false));
    tabsObserver.observe(tabsEl);
    scrollObserver.observe(scrollEl);
    return () => {
      tabsObserver.disconnect();
      scrollObserver.disconnect();
    };
  }, [model.horizontal, model.pinned, model.tabs, state.chrome?.activeTabId, state.spaceId]);

  const handlePointerEnter = (event: PointerEvent<HTMLDivElement>): void => {
    if (onFlyoutPointerEnter) {
      onFlyoutPointerEnter(event);
      return;
    }
    if (event.pointerType === "touch" || model.horizontal || model.pinned || !state.autoExpand) return;
    if (hoverLeaveRef.current !== null) {
      clearTimeout(hoverLeaveRef.current);
      hoverLeaveRef.current = null;
    }
    if (activePopover === null) {
      onPopoverChange({ kind: "rail-flyout" });
    }
  };

  const handlePointerLeave = (event: PointerEvent<HTMLDivElement>): void => {
    if (onFlyoutPointerLeave) {
      onFlyoutPointerLeave(event);
      return;
    }
    if (event.pointerType === "touch" || model.horizontal || model.pinned) return;
    if (hoverLeaveRef.current !== null) clearTimeout(hoverLeaveRef.current);
    hoverLeaveRef.current = setTimeout(() => {
      hoverLeaveRef.current = null;
      if (activePopover?.kind === "rail-flyout") onPopoverChange(null);
    }, HOVER_LEAVE_MS);
  };

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const tabEl = (event.target as Element | null)?.closest?.("[data-id]");
    const tabId = tabEl?.getAttribute("data-id") ?? undefined;
    onPopoverChange({ kind: "tabs-menu", x: event.clientX, y: event.clientY, ...(tabId ? { tabId } : {}) });
  };

  const newTabButton = <NewTabButton model={model} state={state} actions={actions} />;

  return (
    <div
      ref={railRef}
      className={`fc-rail${model.horizontal ? " is-horizontal" : ""}${model.pinned ? " is-pinned is-open" : ""}${model.viewLocked ? " is-viewing" : ""}${menuOpen ? " is-menu-open" : ""}`}
      role="group"
      aria-label={model.groupLabel}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onContextMenu={handleContextMenu}
    >
      {!model.horizontal && (
        <>
          <button
            className={`fc-row fc-rail-pin${state.pinned ? " is-set" : ""}`}
            type="button"
            title={model.pinLabel}
            aria-label={model.pinLabel}
            aria-pressed={state.pinned}
            onClick={() => {
              void actions.setStripPrefs({ surface: state.surface, pinned: !state.pinned });
            }}
          >
            <span className="fc-glyph">
              <PinGlyph />
            </span>
            <span className="fc-label">{model.pinLabel}</span>
          </button>
          <div className="fc-rail-divider" role="separator" />
        </>
      )}

      <div ref={scrollRef} className="fc-scroll">
        <div
          ref={tabsRef}
          className={`fc-tabs${tight ? " is-tight" : ""}`}
          role="tablist"
          aria-orientation={state.orientation}
          aria-label={model.listLabel}
          hidden={model.tabs.length === 0}
        >
          <TabRows
            model={model}
            state={state}
            actions={actions}
            t={t}
            onKeyboardFocus={onKeyboardFocus}
            renderFavicon={(tab) => (
              <TabFavicon
                src={tab.favicon}
                monogram={tab.collapsedMonogram}
                onError={() => {
                  if (tab.favicon === null) return;
                  const failedSrc = tab.favicon;
                  setFailedFavicons((prev) => {
                    const next: Record<string, string> = { [tab.id]: failedSrc };
                    for (const other of state.chrome?.tabs ?? []) {
                      if (other.favicon && prev[other.id] === other.favicon) next[other.id] = other.favicon;
                    }
                    return next;
                  });
                }}
              />
            )}
          />
        </div>

        {!model.horizontal && newTabButton}
      </div>

      {model.horizontal && newTabButton}

      <span
        className="fc-pad fc-pad-lead"
        data-empty={model.leadingPx <= 0 ? "true" : undefined}
        style={{ width: `${model.leadingPx}px` }}
        aria-hidden="true"
      />
      <span
        className="fc-pad fc-pad-tail"
        style={{
          width: `${model.trailingPx}px`,
          minWidth: `${Math.max(40, model.trailingPx)}px`,
        }}
        aria-hidden="true"
      />
    </div>
  );
}
