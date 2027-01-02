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

import { resolveDuplicateTabNumbers } from "@fleet-console/protocol/desktop/browser-chrome";
import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import { AgentGlyph, GlobeGlyph, HomeGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import {
  deriveSpaceOperators,
  hostOf,
  isChromeViewLocked,
  isSafeFaviconSrc,
  operatorHue,
  operatorInitial,
  orderSpaceTileTabs,
  resolveSpaceAvatar,
  spaceHue,
  spaceName,
  tabCountLabel,
} from "../model.js";
import { SpaceAvatar } from "../SpaceAvatar.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";

const TILE_TABS_LIMIT = 3;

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
  const [expandedSpaces, setExpandedSpaces] = useState<ReadonlySet<string>>(new Set());
  const chrome = state.chrome;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const duplicateNumbers = useMemo(
    () => resolveDuplicateTabNumbers(chrome?.tabs ?? []),
    [chrome?.tabs],
  );

  const tiles = useMemo(() => {
    if (!chrome) return [];
    return chrome.spaces
      .map((space) => {
        const rawTabs = chrome.tabs.filter((tab) => tab.spaceId === space.id);
        const current = space.id === state.spaceId;
        const needsYou = space.control === "user";
        const attentionTabId = needsYou ? (space.attention?.tabId ?? null) : null;
        const tabs = orderSpaceTileTabs(rawTabs, attentionTabId);
        const operators = space.kind === "commodore" ? deriveSpaceOperators(space, rawTabs) : [];
        return { space, tabs, current, needsYou, attentionTabId, operators };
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
      anchorRefs={returnFocusTo ? [returnFocusTo] : undefined}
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
            {tiles.map(({ space, tabs, current, needsYou, attentionTabId, operators }) => {
              const expanded = expandedSpaces.has(space.id);
              const remaining = tabs.length - TILE_TABS_LIMIT;
              const name = spaceName(t, space);
              const avatar = resolveSpaceAvatar(space);
              const count = tabCountLabel(t, tabs.length);
              const ariaLabel = `${t("spaces.tile", { name, tabs: count })}${current ? ` · ${t("spaces.current")}` : ""}${needsYou ? ` · ${t("control.needsYou")}` : space.driving ? ` · ${t("space.driving")}` : ""}`;
              const disabled = chrome !== null && !chrome.available && state.viewOnly === null;

              const statusKey = needsYou
                ? "spaces.status.needsYou"
                : space.driving
                  ? "spaces.status.working"
                  : null;
              const statusTone = needsYou ? "is-needs-you" : space.driving ? "is-working" : null;

              return (
                <div
                  key={space.id}
                  className={`fc-spaces-cell${current ? " is-current" : ""}${needsYou ? " is-needs-you" : ""}`}
                  role="listitem"
                  data-kind={space.kind}
                  style={{ "--fc-space-hue": String(spaceHue(space.id)) } as CSSProperties}
                >
                  <div className="fc-space-card">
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
                        <span className={`fc-space-mark${avatar ? " is-avatar" : ""}`}>
                          {avatar ? (
                            <SpaceAvatar avatar={avatar} size={24} />
                          ) : (
                            <HomeGlyph />
                          )}
                        </span>
                        <span className="fc-tile-name">{name}</span>
                        {current && <span className="fc-tile-current">{t("spaces.current")}</span>}
                      </span>

                      <span className="fc-tile-meta">
                        {statusKey && statusTone && (
                          <span className={`fc-tile-status ${statusTone}`} title={space.attention?.reason ?? ""}>
                            {space.driving && !needsYou && <AgentGlyph size={10} />}
                            {t(statusKey)}
                          </span>
                        )}
                        <span className="fc-tile-count">{count}</span>
                      </span>
                    </button>

                    {operators.length > 0 && (
                      <div className="fc-tile-operators">
                        {operators.map((op) => (
                          <div key={op.participantId} className="fc-tile-operator-row">
                            <span
                              className="fc-tile-operator-chip"
                              style={{ "--fc-op-hue": String(operatorHue(op.participantId)) } as CSSProperties}
                            >
                              <span className="fc-tab-operator-avatar" aria-hidden="true">
                                {operatorInitial(op.actor)}
                              </span>
                              <span className="fc-tile-operator-name">{op.actor}</span>
                            </span>
                            {!viewLocked && (
                              <button
                                className="fc-tile-operator-stop"
                                type="button"
                                disabled={disabled || state.busy}
                                aria-label={t("spaces.stopOperatorAria", { actor: op.actor })}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void actions.setControl({
                                    surface: state.surface,
                                    control: "stop",
                                    participantId: op.participantId,
                                    spaceId: space.id,
                                  });
                                }}
                              >
                                {t("spaces.stopOperator")}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {tabs.length > 0 && (
                      <div className="fc-tile-tabs">
                        {(expanded ? tabs : tabs.slice(0, TILE_TABS_LIMIT)).map((tab) => {
                          const tabTitle = tab.title || hostOf(tab.url) || t("newTab");
                          const dupNum = duplicateNumbers.get(tab.id);
                          const disambiguator = dupNum !== undefined ? t("tab.disambiguator", { n: String(dupNum) }) : null;
                          const host = hostOf(tab.url);
                          const tipHost = host && host !== tabTitle ? ` — ${host}` : "";
                          const isAttentionTab = attentionTabId !== null && tab.id === attentionTabId;
                          const tabOperator =
                            tab.activeActor
                              ? {
                                  actor: tab.activeActor,
                                  participantId:
                                    tab.activeParticipantId
                                    ?? operators.find((op) => op.tabId === tab.id)?.participantId
                                    ?? null,
                                }
                              : null;
                          const showTabOperator =
                            tabOperator !== null
                            && !(
                              tabs.length === 1
                              && operators.length === 1
                              && (tabOperator.participantId
                                ? operators[0]!.participantId === tabOperator.participantId
                                : operators[0]!.actor === tabOperator.actor)
                            );
                          return (
                            <div
                              key={tab.id}
                              className={`fc-tile-tab-item${isAttentionTab ? " is-attention" : ""}`}
                            >
                              <button
                                type="button"
                                className={`fc-tile-tab-row${isAttentionTab ? " is-attention" : ""}`}
                                disabled={disabled}
                                title={`${tabTitle}${disambiguator ? ` · ${disambiguator}` : ""}${tipHost}`}
                                onClick={() => {
                                  void actions.selectTab({ surface: state.surface, tabId: tab.id });
                                  onClose();
                                }}
                              >
                                <TileFavicon src={tab.favicon} />
                                <span className="fc-tile-tab-title">{tabTitle}</span>
                                {isAttentionTab && (
                                  <span className="fc-tile-tab-attention">{t("spaces.status.needsYou")}</span>
                                )}
                                {showTabOperator && tabOperator && (
                                  <span
                                    className="fc-tile-tab-actor"
                                    style={{ "--fc-op-hue": String(operatorHue(tabOperator.participantId ?? tabOperator.actor)) } as CSSProperties}
                                    title={t("tab.workingBy", { actor: tabOperator.actor })}
                                  >
                                    <span className="fc-tab-operator-avatar" aria-hidden="true">
                                      {operatorInitial(tabOperator.actor)}
                                    </span>
                                    <span className="fc-tile-tab-actor-name">{tabOperator.actor}</span>
                                  </span>
                                )}
                                {disambiguator && <span className="fc-tab-disambiguator">{disambiguator}</span>}
                                <span className="fc-tile-tab-go" aria-hidden="true">→</span>
                              </button>
                            </div>
                          );
                        })}
                        {remaining > 0 && (
                          <button
                            type="button"
                            className="fc-tile-more"
                            aria-expanded={expanded}
                            onClick={() => {
                              setExpandedSpaces((previous) => {
                                const next = new Set(previous);
                                if (expanded) next.delete(space.id);
                                else next.add(space.id);
                                return next;
                              });
                            }}
                          >
                            {expanded
                              ? t("spaces.collapseTabs")
                              : t(remaining === 1 ? "spaces.moreTab" : "spaces.moreTabs", { count: String(remaining) })}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </ChromePopupPortal>
  );
}
