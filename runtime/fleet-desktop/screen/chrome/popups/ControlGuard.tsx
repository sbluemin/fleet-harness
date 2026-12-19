/**
 * Control guard overlay rendered on `@fleet-console/ui/popup-layer` in `passive` (`show()`, `interactive: true`) mode.
 *
 * Pointer-events boundary (chrome-dev §1):
 * - Outer portal layer is ALWAYS `pointer-events: none` so Console chat and the chrome strip
 *   remain interactive in both agent and user control modes.
 * - `holder === "agent"`: the page-area wrapper sets `pointer-events: auto` to block pointer
 *   input over the browser page only, renders the animated FX border/dots/halo, tracks the
 *   agent cursor (with zoom division + click ripple), and nudges the pill on blocked clicks.
 * - `holder === "user"`: the page-area wrapper sets `pointer-events: none` so the user clicks
 *   and types directly on the native page underneath; ONLY `.fc-guard-pill` sets `pointer-events: auto`.
 * - Sits at `tier="guard"` (z-index 50) above page dialogs/cards so Take over / Return / Stop
 *   remain reachable even when an agent-locked dialog is open.
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ChromeBridgeClient, ChromeControl, ChromeSnapshot } from "../../../bridge/chrome.js";
import { POPUP_LAYER_SLOT_DEFAULT_Z } from "../../../bridge/popups.js";
import { AgentGlyph, MoreGlyph, PointerGlyph } from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import {
  activeTabOf,
  computeEmulatedFrameInPage,
  deriveAgentTargetTabLabel,
  deriveControlHandoffModel,
  formatActiveActionStatus,
  formatControlActorsLabel,
  shownSpaceOf,
  spaceName,
} from "../model.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import type { ViewportRect } from "./geometry.js";
import { computeGuardSlotRect, useChromePopupPool } from "./pool-context.js";

/** Pointer glyph tip offset matching 18px rendered icon (guard.ts:6). */
const CURSOR_TIP_X = (3.2 * 18) / 16;
const CURSOR_TIP_Y = (2.6 * 18) / 16;
const HANDOFF_EXTEND_MS = 120_000;

function formatCountdown(seconds: number): string {
  const clamped = Math.max(0, seconds);
  return `${Math.floor(clamped / 60)}:${String(clamped % 60).padStart(2, "0")}`;
}

export interface ControlGuardProps {
  readonly state: ChromeSnapshot;
  readonly control: ChromeControl;
  readonly pillRef: RefObject<HTMLDivElement | null>;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly pageRect: ViewportRect | null;
  readonly viewportPan?: { readonly x: number; readonly y: number } | null;
}

const SPECTRUM_SIDES = ["top", "bottom", "left", "right"] as const;

export function ControlGuard({
  state,
  control,
  pillRef,
  t,
  actions,
  pageRect,
  viewportPan = null,
}: ControlGuardProps): ReactElement {
  const guardRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const pool = poolCtx?.pool ?? null;
  const hostRect = poolCtx?.hostRect ?? null;

  const [nudgeTick, setNudgeTick] = useState(0);
  const [cursorPlaced, setCursorPlaced] = useState(false);
  const [clickSeq, setClickSeq] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [expanded, setExpanded] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const detailsId = useId();
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  const agent = control.holder === "agent";
  const otherTabAgent = agent && control.targetScope === "other-tab";
  const blocksPage = agent && !otherTabAgent;
  const attention = !agent ? (control.attention ?? null) : null;
  const isAsked = !agent && Boolean(attention?.reason || control.reason);
  const hasCountdown = attention?.expiresAt !== undefined;
  const handoff = useMemo(() => deriveControlHandoffModel(state, control, t), [state, control, t]);
  const agentTarget = useMemo(
    () => (otherTabAgent ? deriveAgentTargetTabLabel(state, control, t) : { targetTabId: null, targetTabLabel: null }),
    [otherTabAgent, state, control, t],
  );

  // A new request must not inherit the previous request's minimized or open state.
  useLayoutEffect(() => {
    setExpanded(false);
    setMinimized(false);
  }, [isAsked, control.spaceId, attention?.requestedAt, attention?.tabId, attention?.reason, control.reason]);

  useLayoutEffect(() => {
    if (restoreFocus.current) {
      restoreFocus.current = false;
      disclosureRef.current?.focus();
    }
  }, [minimized, expanded]);

  useEffect(() => {
    if (!hasCountdown) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [hasCountdown]);

  // Keep `guard` slot topmost (zIndex 50): full `pageRect` in current-tab agent mode, tight `.fc-guard-pill` box in user and other-tab agent modes.
  useLayoutEffect(() => {
    if (!pool) return;

    const pushGuardRect = (measuredPillRect: ViewportRect | null): void => {
      const nextRect = computeGuardSlotRect({
        holder: control.holder,
        targetScope: control.targetScope,
        measuredPillRect,
        pageRect,
        hostRect,
      });
      pool.setSlotRect("guard", nextRect, {
        zIndex: POPUP_LAYER_SLOT_DEFAULT_Z.guard,
        inputMode: "passive",
      });
    };

    if (blocksPage) {
      pushGuardRect(null);
      return;
    }

    const measurePillAndPush = (): void => {
      const pill = pillRef.current;
      if (!pill) {
        pushGuardRect(null);
        return;
      }
      const box = pill.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        const offset = pool.mode === "view-pool" ? pool.getSlotOffset("guard") : { x: 0, y: 0 };
        pushGuardRect({
          x: box.left + offset.x,
          y: box.top + offset.y,
          width: box.width,
          height: box.height,
        });
      } else {
        pushGuardRect(null);
      }
    };

    pushGuardRect(null);
    measurePillAndPush();

    const pill = pillRef.current;
    const win = pill?.ownerDocument.defaultView;
    const ResizeCtor = win?.ResizeObserver ?? (typeof ResizeObserver === "function" ? ResizeObserver : null);
    if (!pill || !ResizeCtor) return;
    const observer = new ResizeCtor(measurePillAndPush);
    observer.observe(pill);
    return () => {
      observer.disconnect();
    };
  }, [
    pool,
    pillRef,
    hostRect,
    blocksPage,
    control.holder,
    control.targetScope,
    control.targetTabId,
    control.activeActor,
    control.activeActors,
    control.activeAction?.tool,
    control.activeAction?.summary,
    control.reason,
    attention?.expiresAt,
    attention?.tabTitle,
    expanded,
    minimized,
    handoff.isDifferentTab,
    handoff.requestedTabLabel,
    handoff.sameSiteOtherTabCount,
    agentTarget.targetTabLabel,
    pageRect,
  ]);

  // Park `guard` slot ONLY on unmount (depend strictly on stable `pool`).
  useEffect(() => {
    if (!pool) return;
    return () => {
      pool.setSlotRect("guard", null);
    };
  }, [pool]);

  const pointer = blocksPage ? control.pointer : null;
  const pointerSeq = pointer?.seq ?? null;
  const pointerKind = pointer?.kind ?? null;
  const lastSeqRef = useRef<number | null>(null);

  // Place cursor immediately on first appearance, then smoothly transition on subsequent updates.
  useEffect(() => {
    if (!pointer) {
      setCursorPlaced(false);
      lastSeqRef.current = null;
      setClickSeq(null);
      return;
    }
    const win = guardRef.current?.ownerDocument.defaultView;
    const raf = win?.requestAnimationFrame ?? (typeof requestAnimationFrame === "function" ? requestAnimationFrame : null);
    if (!raf) {
      setCursorPlaced(true);
      return;
    }
    const id = raf(() => setCursorPlaced(true));
    return () => {
      win?.cancelAnimationFrame?.(id);
    };
  }, [pointer !== null]);

  // Trigger cursor click scale + expanding ripple whenever a new click pointer seq arrives.
  useEffect(() => {
    if (pointerSeq === null) return;
    if (pointerSeq !== lastSeqRef.current) {
      lastSeqRef.current = pointerSeq;
      if (pointerKind === "click") {
        setClickSeq(pointerSeq);
      } else {
        setClickSeq(null);
      }
    }
  }, [pointerSeq, pointerKind]);

  const space = shownSpaceOf(state);
  const activeTab = activeTabOf(state);
  const displaySpaceName = spaceName(t, space);
  const secondsLeft = attention?.expiresAt !== undefined
    ? Math.max(0, Math.ceil((attention.expiresAt - now) / 1_000))
    : null;
  const isLowTime = secondsLeft !== null && secondsLeft <= 30;

  // C2/V1/V2: Show actual working actor(s) + 1-line current action in agent mode; keep handoff context behind the disclosure in user mode.
  const controlActors = control.activeActors && control.activeActors.length > 0
    ? control.activeActors
    : [control.activeActor, control.activeAction?.actor, pointer?.actor]
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value));
  const uniqueControlActors = [...new Set(controlActors)];
  const activeActorName = formatControlActorsLabel(uniqueControlActors, t) ?? displaySpaceName;
  const fullReason = attention?.reason ?? control.reason ?? "";
  const titleText = agent
    ? activeActorName
    : (fullReason || displaySpaceName);
  const statusText = otherTabAgent
    ? (control.activeAction
        ? (agentTarget.targetTabLabel
            ? t("control.otherTabAction", {
                tab: agentTarget.targetTabLabel,
                action: formatActiveActionStatus(control.activeAction, t),
              })
            : `${t("bgAction.working")} · ${formatActiveActionStatus(control.activeAction, t)}`)
        : (agentTarget.targetTabLabel
            ? t("control.otherTabIdle", { tab: agentTarget.targetTabLabel })
            : t("bgAction.working")))
    : agent
      ? formatActiveActionStatus(control.activeAction, t)
      : t("control.user");
  const detailsLabel = t(expanded ? "control.detailsCollapse" : "control.detailsExpand");

  const primaryText = t(agent ? "control.take" : "control.return");
  const stopText = t("control.stop");
  const pillAriaLabel = `${displaySpaceName} · ${t(otherTabAgent ? "bgAction.working" : agent ? "control.agent" : "control.user")}`;

  // Defect #2 fix: `control.ts` already divides pointer x/y by `state.zoom`.
  // Do NOT divide by zoom a second time here.
  const zoom = state.zoom > 0 && Number.isFinite(state.zoom) ? state.zoom : 1;
  const hasRect = pageRect !== null && pageRect.width > 0 && pageRect.height > 0;
  const roomPx = Math.max(120, (hasRect ? pageRect.width : 560) - 16);
  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const emulatedFrame = computeEmulatedFrameInPage(
    hasRect ? pageRect.width : 0,
    hasRect ? pageRect.height : 0,
    effectiveViewport,
    zoom,
    viewportPan,
  );

  const cursorX = pointer ? pointer.x * emulatedFrame.scale - emulatedFrame.panX : null;
  const cursorY = pointer ? pointer.y * emulatedFrame.scale - emulatedFrame.panY : null;
  const cursorActor = pointer
    ? pointer.actor || (space?.kind === "commodore" ? displaySpaceName : t("control.cursor.agent"))
    : "";

  const guardStyle: CSSProperties = {
    position: "fixed",
    ...(hasRect
      ? {
          left: `${pageRect.x}px`,
          top: `${pageRect.y}px`,
          width: `${pageRect.width}px`,
          height: `${pageRect.height}px`,
        }
      : {
          inset: "0px",
        }),
    pointerEvents: blocksPage ? "auto" : "none",
    ["--fc-guard-room" as string]: `${roomPx}px`,
    ...(cursorX !== null && cursorY !== null
      ? {
          ["--fc-guard-x" as string]: `${cursorX}px`,
          ["--fc-guard-y" as string]: `${cursorY}px`,
        }
      : {}),
  };

  const stageStyle: CSSProperties = hasRect
    ? {
        left: `${emulatedFrame.offsetX}px`,
        top: `${emulatedFrame.offsetY}px`,
        width: `${emulatedFrame.width}px`,
        height: `${emulatedFrame.height}px`,
      }
    : {
        inset: "0px",
      };

  const handleBlockedPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (!blocksPage) return;
    if (pillRef.current && pillRef.current.contains(event.target as Node)) return;
    setNudgeTick((prev) => prev + 1);
  };

  const collapseDetails = (): void => {
    // Restore after the passive layer has finished its own Escape handling.
    restoreFocus.current = true;
    setExpanded(false);
  };

  const handlePillKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (isAsked && expanded && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      collapseDetails();
    }
  };

  return (
    <ChromePopupPortal
      name="control-guard"
      tier="guard"
      slot="guard"
      mode="passive"
      interactive
      lang={state.lang}
      surfaceRef={guardRef}
      dismissOnOutsidePointer={false}
      dismissOnEscape={false}
      onPassiveEscape={isAsked && expanded ? collapseDetails : undefined}
    >
      <div
        ref={guardRef}
        className={`fc-guard ${agent ? "is-agent" : "is-user"}${otherTabAgent ? " is-other-tab" : ""}${isAsked ? " is-asked" : ""}${isLowTime ? " is-low-time" : ""}`}
        title={blocksPage ? t("control.locked") : undefined}
        style={guardStyle}
        onPointerDown={handleBlockedPointerDown}
      >
        {blocksPage && (
          <div className="fc-guard-stage" style={stageStyle}>
            <div className="fc-guard-fx" aria-hidden="true">
              <div className="fc-guard-dots" />
              <div className="fc-guard-halo" />
              {SPECTRUM_SIDES.map((side) => (
                <div key={`${side}-a`} className={`fc-guard-spectrum ${side}`} />
              ))}
              {SPECTRUM_SIDES.map((side) => (
                <div key={`${side}-b`} className={`fc-guard-spectrum ${side} b`} />
              ))}
              <div className="fc-guard-edge" />
              <div className="fc-guard-beam" />
              <div className="fc-guard-corner tl" />
              <div className="fc-guard-corner tr" />
              <div className="fc-guard-corner br" />
              <div className="fc-guard-corner bl" />
              <div
                key={clickSeq !== null ? `ripple-${clickSeq}` : "ripple-idle"}
                className={`fc-guard-ripple${clickSeq !== null ? " is-go" : ""}`}
              />
            </div>

            {pointer !== null && cursorX !== null && cursorY !== null && (
              <div
                className={`fc-guard-cursor is-shown${cursorPlaced ? " is-placed" : ""}${clickSeq !== null ? " is-click" : ""}`}
                aria-hidden="true"
                style={{
                  transform: `translate(${cursorX - CURSOR_TIP_X}px, ${cursorY - CURSOR_TIP_Y}px)`,
                }}
                onAnimationEnd={() => setClickSeq(null)}
              >
                <PointerGlyph size={18} />
                <span className="fc-guard-cursor-label">{cursorActor}</span>
              </div>
            )}
          </div>
        )}

        <div
          ref={pillRef}
          className={`fc-guard-pill${nudgeTick > 0 ? " is-nudge" : ""}${isAsked && expanded && !minimized ? " is-expanded" : ""}${isAsked && minimized ? " is-minimized" : ""}`}
          role="group"
          aria-label={pillAriaLabel}
          title=""
          style={{ pointerEvents: "auto" }}
          onAnimationEnd={() => setNudgeTick(0)}
          onKeyDown={handlePillKeyDown}
        >
          {isAsked && minimized ? (
            <>
              <span className="fc-guard-mark" aria-hidden="true">
                <PointerGlyph size={12} />
              </span>
              {secondsLeft !== null ? (
                <span className={`fc-guard-countdown${isLowTime ? " is-low" : ""}`}>
                  {formatCountdown(secondsLeft)}
                </span>
              ) : (
                <strong className="fc-guard-slim-title" title={fullReason}>
                  {titleText}
                </strong>
              )}
              {handoff.isDifferentTab && handoff.requestedTabId && (
                <button
                  className="fc-guard-button is-view-tab"
                  type="button"
                  onClick={() => {
                    void actions.selectTab({
                      surface: state.surface,
                      tabId: handoff.requestedTabId!,
                    });
                  }}
                >
                  {t("control.viewRequestedTab")}
                </button>
              )}
              <button
                className="fc-guard-button is-return-primary"
                type="button"
                onClick={() => {
                  void actions.setControl({
                    surface: state.surface,
                    control: "return",
                    outcome: "completed",
                  });
                }}
              >
                {t("control.returnCompleted")}
              </button>
              <button
                ref={disclosureRef}
                className="fc-guard-button is-expand"
                type="button"
                aria-expanded={false}
                onClick={() => {
                  restoreFocus.current = true;
                  setMinimized(false);
                }}
              >
                {t("control.expand")}
              </button>
            </>
          ) : isAsked ? (
            <>
              <div className="fc-guard-header">
                <strong className="fc-guard-title" title={fullReason}>{titleText}</strong>
                <button
                  ref={disclosureRef}
                  className="fc-guard-button is-details"
                  type="button"
                  title={detailsLabel}
                  aria-label={detailsLabel}
                  aria-expanded={expanded}
                  aria-controls={expanded ? detailsId : undefined}
                  onClick={() => setExpanded((prev) => !prev)}
                >
                  <MoreGlyph />
                </button>
              </div>

              {handoff.sameSiteScopeText && (
                <p className="fc-guard-scope" role="note">
                  {handoff.sameSiteScopeText}
                </p>
              )}

              {expanded && (
                <div id={detailsId} className="fc-guard-details">
                  <p className="fc-guard-detail-value">
                    {attention?.actor || displaySpaceName}
                    {handoff.requestedTabLabel && ` · ${t("control.detailTarget")}: ${handoff.requestedTabLabel}`}
                  </p>
                  <div className="fc-guard-actions">
                    {attention?.expiresAt !== undefined && (
                      <button
                        className="fc-guard-button is-extend"
                        type="button"
                        title={t("control.extendTitle")}
                        onClick={() => {
                          void actions.setControl({
                            surface: state.surface,
                            control: "extend",
                            extendMs: HANDOFF_EXTEND_MS,
                          });
                        }}
                      >
                        {t("control.extend")}
                      </button>
                    )}
                    <button
                      className="fc-guard-button is-minimize"
                      type="button"
                      title={t("control.minimizeTitle")}
                      onClick={() => {
                        restoreFocus.current = true;
                        setExpanded(false);
                        setMinimized(true);
                      }}
                    >
                      {t("control.minimize")}
                    </button>
                    <button
                      className="fc-guard-button is-stop"
                      type="button"
                      onClick={() => {
                        void actions.setControl({
                          surface: state.surface,
                          control: "stop",
                        });
                      }}
                    >
                      {stopText}
                    </button>
                  </div>
                </div>
              )}

              <div className="fc-guard-actions">
                <span className="fc-guard-state">
                  {statusText}
                  {handoff.isDifferentTab && ` · ${t("control.differentTab")}`}
                  {secondsLeft !== null && (
                    <span className={`fc-guard-countdown${isLowTime ? " is-low" : ""}`}>
                      {t("control.remaining", { time: formatCountdown(secondsLeft) })}
                    </span>
                  )}
                </span>
                {handoff.isDifferentTab && handoff.requestedTabId && (
                  <button
                    className="fc-guard-button is-view-tab"
                    type="button"
                    onClick={() => {
                      void actions.selectTab({
                        surface: state.surface,
                        tabId: handoff.requestedTabId!,
                      });
                    }}
                  >
                    {t("control.viewRequestedTab")}
                  </button>
                )}
                <button
                  className="fc-guard-button is-return-incomplete"
                  type="button"
                  onClick={() => {
                    void actions.setControl({
                      surface: state.surface,
                      control: "return",
                      outcome: "incomplete",
                    });
                  }}
                >
                  {t("control.returnIncomplete")}
                </button>
                <button
                  className="fc-guard-button is-return-primary"
                  type="button"
                  onClick={() => {
                    void actions.setControl({
                      surface: state.surface,
                      control: "return",
                      outcome: "completed",
                    });
                  }}
                >
                  {t("control.returnCompleted")}
                </button>
              </div>
            </>
          ) : (
            <>
              <span className="fc-guard-mark" aria-hidden="true">
                {agent ? <AgentGlyph size={12} /> : <PointerGlyph size={12} />}
              </span>
              <span className="fc-guard-who">
                <span className="fc-guard-title-row">
                  <strong className="fc-guard-title" title={attention?.reason ?? control.reason ?? ""}>
                    {titleText}
                  </strong>
                </span>
                <small className="fc-guard-status">{statusText}</small>
              </span>
              {otherTabAgent ? (
                agentTarget.targetTabId ? (
                  <button
                    className="fc-guard-button is-go-tab"
                    type="button"
                    onClick={() => {
                      void actions.selectTab({
                        surface: state.surface,
                        tabId: agentTarget.targetTabId!,
                      });
                    }}
                  >
                    {t("control.goToWorkingTab")}
                  </button>
                ) : null
              ) : (
                <button
                  className="fc-guard-button"
                  type="button"
                  onClick={() => {
                    void actions.setControl({
                      surface: state.surface,
                      control: agent ? "take" : "return",
                    });
                  }}
                >
                  {primaryText}
                </button>
              )}
              <button
                className="fc-guard-button is-stop"
                type="button"
                onClick={() => {
                  void actions.setControl({
                    surface: state.surface,
                    control: "stop",
                  });
                }}
              >
                {stopText}
              </button>
            </>
          )}
        </div>
      </div>
    </ChromePopupPortal>
  );
}
