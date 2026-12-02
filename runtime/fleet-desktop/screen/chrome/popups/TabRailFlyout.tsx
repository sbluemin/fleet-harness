/**
 * Unpinned vertical tab rail hover flyout rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`) mode.
 *
 * Sits directly over the left edge of the page at 237px width without pushing page layout.
 * Outer portal wrapper has `pointer-events: none`; only the flyout rail accepts pointer input.
 */

import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { AgentGlyph, GlobeGlyph, PinGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { deriveTabStripModel, type TabRowModel } from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

export interface TabRailFlyoutProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly railRect: ViewportRect | null;
  readonly onPointerEnter: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onPointerLeave: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onContextMenu: (x: number, y: number) => void;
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
  onPointerEnter,
  onPointerLeave,
  onContextMenu,
  onClose,
}: TabRailFlyoutProps): ReactElement | null {
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const model = useMemo(() => deriveTabStripModel(state, t), [state, t]);

  if (model.horizontal || model.pinned) return null;

  const top = railRect?.y ?? 52;
  const left = railRect?.x ?? 0;
  const height = railRect && railRect.height > 0 ? railRect.height : undefined;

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
    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      handleTabClick(tab);
    }
  };

  return (
    <ChromePopupPortal
      name="rail-flyout"
      tier="popover"
      mode="passive"
      interactive={false}
      lang={state.lang}
      surfaceRef={flyoutRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape
      onDismiss={onClose}
    >
      <div
        ref={flyoutRef}
        className={`fc-rail is-open fc-rail-flyout${model.viewLocked ? " is-viewing" : ""}`}
        role="group"
        aria-label={model.groupLabel}
        style={{
          position: "fixed",
          left: `${left}px`,
          top: `${top}px`,
          height: height !== undefined ? `${height}px` : undefined,
          bottom: height === undefined ? "0px" : undefined,
          pointerEvents: "auto",
        }}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onContextMenu={(event) => {
          event.preventDefault();
          onContextMenu(event.clientX, event.clientY);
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

        <div className="fc-scroll">
          <div
            className="fc-tabs"
            role="tablist"
            aria-orientation="vertical"
            aria-label={model.listLabel}
            hidden={model.tabs.length === 0}
          >
            {model.tabs.map((tab) => (
              <div
                key={tab.id}
                className={`fc-tab${tab.active ? " is-active" : ""}${tab.loading ? " is-loading" : ""}${tab.isAgent ? " is-agent" : ""}`}
                role="tab"
                tabIndex={0}
                data-id={tab.id}
                aria-selected={tab.active}
                aria-label={tab.title}
                title={tab.tooltip}
                onMouseDown={(event) => handleTabMouseDown(event, tab)}
                onClick={() => handleTabClick(tab)}
                onKeyDown={(event) => handleTabKeyDown(event, tab)}
              >
                <FlyoutTabFavicon src={tab.favicon} />
                <span className="fc-tab-title">{tab.title}</span>
                {tab.isAgent && (
                  <span className="fc-tab-agent" role="img" aria-label={t("space.agentTab")}>
                    <AgentGlyph />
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
              </div>
            ))}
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
