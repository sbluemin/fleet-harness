/**
 * Browser spaces grid overlay rendered on `@fleet-console/ui/popup-layer` in `modal` (`hold()`) mode.
 *
 * Covers the chrome surface below the address bar strip (rail + page area), filters empty
 * idle commodore spaces (keeping default, current, driving, and user-attention spaces),
 * focuses the current tile on open, supports arrow-key navigation across tiles, and restores
 * focus to the Spaces trigger button on close.
 */

import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { AgentGlyph, GlobeGlyph, HomeGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import { isSafeFaviconSrc, spaceHue, spaceInitial, spaceName, tabCountLabel } from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

const TILE_ICONS = 4;

export interface SpacesPopoverProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly surfaceRect: ViewportRect | null;
  readonly stripRect: ViewportRect | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}

function TileFavicon({ src }: { readonly src: string | null }): ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeSrc = isSafeFaviconSrc(src) ? src : null;
  const showImage = safeSrc !== null && failedSrc !== safeSrc;
  return (
    <span className="fc-tab-icon">
      {showImage ? (
        <img src={safeSrc} alt="" draggable={false} onError={() => setFailedSrc(safeSrc)} />
      ) : (
        <GlobeGlyph />
      )}
    </span>
  );
}

export function SpacesPopover({
  state,
  t,
  actions,
  surfaceRect,
  stripRect,
  returnFocusTo,
  onClose,
}: SpacesPopoverProps): ReactElement {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const currentTileRef = useRef<HTMLButtonElement | null>(null);
  const chrome = state.chrome;

  const tiles = useMemo(() => {
    if (!chrome) return [];
    return chrome.spaces
      .map((space) => {
        const tabs = chrome.tabs.filter((tab) => tab.spaceId === space.id);
        const current = space.id === state.spaceId;
        const needsYou = space.control === "user";
        return { space, tabs, current, needsYou };
      })
      .filter(({ space, tabs, current, needsYou }) => {
        if (space.kind === "commodore" && tabs.length === 0 && !current && !space.driving && !needsYou) {
          return false;
        }
        return true;
      });
  }, [chrome, state.spaceId]);

  const handleGridKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const grid = gridRef.current;
    if (!grid) return;
    const buttons = Array.from(grid.querySelectorAll<HTMLButtonElement>(".fc-space-tile:not(:disabled)"));
    if (buttons.length === 0) return;

    const step =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? 1
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? -1
          : 0;

    if (step !== 0) {
      const active = grid.ownerDocument.activeElement as HTMLButtonElement | null;
      const index = active ? buttons.indexOf(active) : -1;
      if (index < 0) return;
      event.preventDefault();
      buttons[(index + step + buttons.length) % buttons.length]!.focus({ preventScroll: true });
    } else if (event.key === "Home") {
      event.preventDefault();
      buttons[0]!.focus({ preventScroll: true });
    } else if (event.key === "End") {
      event.preventDefault();
      buttons[buttons.length - 1]!.focus({ preventScroll: true });
    }
  };

  const left = surfaceRect?.x ?? 0;
  const top = stripRect ? stripRect.y + stripRect.height : (surfaceRect?.y ?? 0) + 52;
  const width = surfaceRect && surfaceRect.width > 0 ? surfaceRect.width : undefined;
  const surfaceBottom = surfaceRect && surfaceRect.height > 0 ? surfaceRect.y + surfaceRect.height : undefined;
  const height = surfaceBottom !== undefined ? Math.max(0, surfaceBottom - top) : undefined;

  return (
    <ChromePopupPortal
      name="spaces"
      tier="popover"
      mode="modal"
      backdrop="transparent"
      lang={state.lang}
      surfaceRef={panelRef}
      initialFocusRef={currentTileRef}
      returnFocusRef={returnFocusTo}
      autoFocus
      trapTab
      dismissOnOutsidePointer
      dismissOnEscape
      onDismiss={onClose}
    >
      <div
        className="fc-spaces-screen"
        style={{
          position: "fixed",
          left: `${left}px`,
          top: `${top}px`,
          width: width !== undefined ? `${width}px` : "100%",
          height: height !== undefined ? `${height}px` : undefined,
          bottom: height === undefined ? "0px" : undefined,
          pointerEvents: "auto",
        }}
      >
        <div ref={panelRef} className="fc-spaces-panel" role="dialog" aria-label={t("spaces.title")}>
          <div className="fc-spaces-head">
            <h2>{t("spaces.title")}</h2>
          </div>

          <div ref={gridRef} className="fc-spaces-grid" role="list" onKeyDown={handleGridKeyDown}>
            {tiles.map(({ space, tabs, current, needsYou }) => {
              const name = spaceName(t, space);
              const count = tabCountLabel(t, tabs.length);
              const ariaLabel = `${t("spaces.tile", { name, tabs: count })}${current ? ` · ${t("spaces.current")}` : ""}${needsYou ? ` · ${t("control.needsYou")}` : space.driving ? ` · ${t("space.driving")}` : ""}`;
              const disabled = chrome !== null && !chrome.available && state.viewOnly === null;

              return (
                <div key={space.id} className="fc-spaces-cell" role="listitem">
                  <button
                    ref={current ? currentTileRef : undefined}
                    className={`fc-space-tile${current ? " is-current" : ""}${tabs.length === 0 ? " is-no-tabs" : ""}`}
                    type="button"
                    disabled={disabled}
                    aria-label={ariaLabel}
                    aria-current={current ? "true" : undefined}
                    data-kind={space.kind}
                    data-space-id={space.id}
                    style={{ "--fc-space-hue": String(spaceHue(space.id)) } as CSSProperties}
                    onClick={() => {
                      void actions.selectSpace({ surface: state.surface, spaceId: space.id });
                      onClose();
                    }}
                  >
                    <span className="fc-tile-top">
                      <span className="fc-space-mark">
                        {space.kind === "commodore" ? (
                          <span className="fc-space-initial">{spaceInitial(name)}</span>
                        ) : (
                          <HomeGlyph />
                        )}
                      </span>
                      <span className="fc-tile-name">{name}</span>
                      {space.driving && !needsYou && (
                        <span
                          className="fc-tile-agent"
                          role="img"
                          title={t("space.driving")}
                          aria-label={t("space.driving")}
                        >
                          <AgentGlyph />
                        </span>
                      )}
                      {current && <span className="fc-tile-current">{t("spaces.current")}</span>}
                    </span>

                    <span className="fc-tile-foot">
                      {needsYou && (
                        <span className="fc-tile-attention" title={space.attention?.reason ?? ""}>
                          {t("control.needsYou")}
                        </span>
                      )}
                      <span className="fc-tile-icons">
                        {tabs.slice(0, TILE_ICONS).map((tab) => (
                          <TileFavicon key={tab.id} src={tab.favicon} />
                        ))}
                        {tabs.length > TILE_ICONS && (
                          <span className="fc-tile-more">{`+${tabs.length - TILE_ICONS}`}</span>
                        )}
                      </span>
                      <span className="fc-tile-count">{count}</span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </ChromePopupPortal>
  );
}
