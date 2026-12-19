/**
 * "More tools" dropdown menu (`⋮`) rendered on `@fleet-console/ui/popup-layer` in `modal` (`hold()`) mode.
 *
 * Supports all 3 chrome modes:
 * - View-only (`viewOnly && control !== true`): streaming quality radio group only.
 * - Managed (`viewOnly === null`): screenshot, annotate, open external, session profile + default pin,
 *   Chrome import, clear profile, viewport presets.
 * - Remote control (`viewOnly && control === true`): managed tools (minus local Chrome import) +
 *   streaming quality radio group.
 */

import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";

import type { ViewerCaptureQuality } from "@fleet-console/protocol/desktop/browser-remote";

import type { ChromeBridgeClient, ChromeSnapshot } from "../../../bridge/chrome.js";
import {
  CameraGlyph,
  CommentGlyph,
  EphemeralGlyph,
  EraseGlyph,
  ExternalGlyph,
  HomeGlyph,
  ImportGlyph,
  MonitorGlyph,
  PhoneGlyph,
  PinGlyph,
  ProfileGlyph,
  ReloadGlyph,
  TabletGlyph,
} from "../icons.js";
import type { ChromeTranslator } from "../messages.js";
import {
  activeTabOf,
  deriveAddressBarModel,
  isChromeViewLocked,
  shownSpaceOf,
  type AddressBarOverflowLayout,
  type PageAreaSize,
  type PendingNavigationKind,
} from "../model.js";
import { SpaceAvatar } from "../SpaceAvatar.js";
import { ChromePopupPortal } from "./ChromePopupPortal.js";
import { clampToViewport, type ViewportRect } from "./geometry.js";
import { useChromePopupPool } from "./pool-context.js";

const PERSISTENT_PROFILE = "default" as const;

export interface MoreMenuProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly stripRect: ViewportRect | null;
  readonly returnFocusTo?: RefObject<HTMLElement | null>;
  readonly overflow?: AddressBarOverflowLayout;
  readonly pageAreaSize?: PageAreaSize | null;
  readonly pendingNavKind?: PendingNavigationKind | null;
  readonly onNavigate?: (url: string) => void;
  readonly onClose: () => void;
  readonly onOpenSpaces?: () => void;
  readonly onToggleDetach?: () => void;
  readonly onAttachScreenshot: () => void;
  readonly onOpenAnnotate: () => void;
  readonly onChooseProfile: (profile: "default" | null) => void;
  readonly onOpenImport: () => void;
  readonly onOpenClearProfile: () => void;
}

export function MoreMenu({
  state,
  t,
  actions,
  stripRect,
  returnFocusTo,
  overflow,
  pageAreaSize = null,
  pendingNavKind = null,
  onNavigate,
  onClose,
  onOpenSpaces,
  onToggleDetach,
  onAttachScreenshot,
  onOpenAnnotate,
  onChooseProfile,
  onOpenImport,
  onOpenClearProfile,
}: MoreMenuProps): ReactElement {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const poolCtx = useChromePopupPool();
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number } | null>(null);

  const chrome = state.chrome;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const addressModel = deriveAddressBarModel(state, t, false, { pageAreaSize, pendingNavKind });
  const ready = chrome !== null && chrome.available && !state.busy;
  const tab = activeTabOf(state);
  const hasCapture = tab !== null && tab.url !== "about:blank";
  const effectiveViewport = tab?.viewport ?? chrome?.viewport ?? null;
  const viewportPreset = effectiveViewport?.preset ?? shownSpaceOf(state)?.viewportPreset ?? "responsive";
  const activeViewport = addressModel.activeViewport;
  const triggerNavigate = (url: string): void => {
    if (onNavigate) {
      onNavigate(url);
    } else {
      void actions.navigate({ surface: state.surface, url });
    }
  };
  const currentQuality: ViewerCaptureQuality = state.viewOnly?.viewerQuality ?? "balanced";
  const showCollapsedBackForward = !viewLocked && overflow?.collapseBackForward === true;
  const showCollapsedReload = !viewLocked && overflow?.collapseReload === true;
  const showCollapsedSpaces = overflow?.collapseSpaces === true;
  const showCollapsedDetach = overflow?.collapseDetach === true;
  const hasCollapsedControls =
    showCollapsedBackForward || showCollapsedReload || showCollapsedSpaces || showCollapsedDetach;

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    // Measure viewport size from the host screen window (not the content-sized slot view).
    const win = poolCtx?.hostDocument?.defaultView ?? el.ownerDocument.defaultView;
    const box = el.getBoundingClientRect();
    const vw = win?.innerWidth ?? 0;
    const vh = win?.innerHeight ?? 0;
    const menuWidth = box.width > 0 ? box.width : 260;
    const menuHeight = box.height > 0 ? box.height : 320;
    const anchorRight = stripRect && stripRect.width > 0 ? stripRect.x + stripRect.width - 8 : vw - 8;
    const anchorTop = stripRect ? stripRect.y + stripRect.height + 4 : 56;
    const rawLeft = anchorRight - menuWidth;

    if (vw > 0 && vh > 0) {
      setPos(clampToViewport(rawLeft, anchorTop, menuWidth, menuHeight, vw, vh, 8));
    } else {
      setPos({ left: Math.max(8, rawLeft), top: anchorTop });
    }
  }, [poolCtx, stripRect, viewLocked, state.viewOnly, hasCapture, hasCollapsedControls]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const el = menuRef.current;
    if (!el) return;
    const items = Array.from(
      el.querySelectorAll<HTMLElement>('.fc-menu-item:not(:disabled):not([aria-disabled="true"])'),
    );
    if (items.length === 0) return;

    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const active = el.ownerDocument.activeElement as HTMLElement | null;
      const currentItem = active
        ? (items.includes(active) ? active : active.closest<HTMLElement>(".fc-menu-item"))
        : null;
      const index = currentItem ? items.indexOf(currentItem) : -1;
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

  const renderQualitySection = (withSeparator: boolean): ReactElement => (
    <>
      {withSeparator && <div className="fc-menu-sep" role="separator" />}
      <div className="fc-menu-label">{t("viewerQuality")}</div>
      {(["low", "balanced", "high"] as const).map((quality) => (
        <button
          key={quality}
          className="fc-menu-item"
          type="button"
          role="menuitemradio"
          aria-checked={currentQuality === quality}
          onClick={() => {
            void actions.setViewerQuality({ surface: state.surface, quality });
            onClose();
          }}
        >
          <span className="fc-menu-glyph">
            <MonitorGlyph />
          </span>
          <span className="fc-menu-body">
            <strong>{t(`viewerQuality.${quality}`)}</strong>
            <span className="fc-help">{t(`viewerQuality.${quality}Help`)}</span>
          </span>
        </button>
      ))}
    </>
  );

  const fallbackTop = stripRect ? stripRect.y + stripRect.height + 4 : 56;

  return (
    <ChromePopupPortal
      name="menu"
      tier="popover"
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
        className="fc-menu"
        role="menu"
        aria-label={t("moreTools")}
        style={
          pos
            ? {
                position: "fixed",
                left: `${pos.left}px`,
                top: `${pos.top}px`,
                right: "auto",
                pointerEvents: "auto",
              }
            : {
                position: "fixed",
                right: "8px",
                top: `${fallbackTop}px`,
                pointerEvents: "auto",
              }
        }
        onKeyDown={handleMenuKeyDown}
      >
        {hasCollapsedControls && (
          <>
            {showCollapsedBackForward && (
              <>
                <button
                  className="fc-menu-item"
                  type="button"
                  role="menuitem"
                  data-fc-overflow-item="back"
                  disabled={addressModel.backDisabled}
                  title={addressModel.navLockTitle ?? undefined}
                  onClick={() => {
                    onClose();
                    triggerNavigate("back");
                  }}
                >
                  <span className="fc-menu-glyph" aria-hidden="true">←</span>
                  <span className="fc-menu-body">
                    <strong>{t("back")}</strong>
                  </span>
                </button>
                <button
                  className="fc-menu-item"
                  type="button"
                  role="menuitem"
                  data-fc-overflow-item="forward"
                  disabled={addressModel.forwardDisabled}
                  title={addressModel.navLockTitle ?? undefined}
                  onClick={() => {
                    onClose();
                    triggerNavigate("forward");
                  }}
                >
                  <span className="fc-menu-glyph" aria-hidden="true">→</span>
                  <span className="fc-menu-body">
                    <strong>{t("forward")}</strong>
                  </span>
                </button>
              </>
            )}

            {showCollapsedReload && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                data-fc-overflow-item="reload"
                disabled={addressModel.reloadDisabled}
                title={addressModel.navLockTitle ?? undefined}
                onClick={() => {
                  onClose();
                  triggerNavigate("reload");
                }}
              >
                <span className="fc-menu-glyph">
                  <ReloadGlyph />
                </span>
                <span className="fc-menu-body">
                  <strong>{t("reload")}</strong>
                </span>
              </button>
            )}

            {showCollapsedSpaces && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                data-fc-overflow-item="spaces"
                disabled={addressModel.spaceDisabled}
                title={addressModel.spacesLabel}
                onClick={() => {
                  if (onOpenSpaces) onOpenSpaces();
                  else onClose();
                }}
              >
                <span className={`fc-menu-glyph${addressModel.spaceAvatar ? " is-avatar" : ""}`}>
                  {addressModel.spaceAvatar ? (
                    <SpaceAvatar avatar={addressModel.spaceAvatar} size={20} />
                  ) : (
                    <HomeGlyph />
                  )}
                </span>
                <span className="fc-menu-body">
                  <strong>{t("spaces.title")}</strong>
                  <span className="fc-help">{addressModel.spaceDisplayName}</span>
                </span>
              </button>
            )}

            {showCollapsedDetach && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                data-fc-overflow-item="detach"
                onClick={() => {
                  onClose();
                  if (onToggleDetach) {
                    onToggleDetach();
                  } else if (state.mode === "window") {
                    void actions.reattach({ surface: state.surface });
                  } else {
                    void actions.detach({ surface: state.surface });
                  }
                }}
              >
                <span className="fc-menu-glyph" aria-hidden="true">{addressModel.detachGlyph}</span>
                <span className="fc-menu-body">
                  <strong>{addressModel.detachLabel}</strong>
                </span>
              </button>
            )}

            <div className="fc-menu-sep" role="separator" />
          </>
        )}

        {state.viewOnly && viewLocked ? (
          renderQualitySection(false)
        ) : (
          <>
            {hasCapture && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                disabled={!state.captureAvailable || state.busy}
                onClick={() => {
                  onClose();
                  onAttachScreenshot();
                }}
              >
                <span className="fc-menu-glyph">
                  <CameraGlyph />
                </span>
                <span className="fc-menu-body">
                  <strong>{t("attachScreenshot")}</strong>
                </span>
              </button>
            )}

            <button
              className="fc-menu-item"
              type="button"
              role="menuitem"
              disabled={!state.captureAvailable || tab === null}
              onClick={() => {
                onClose();
                onOpenAnnotate();
              }}
            >
              <span className="fc-menu-glyph">
                <CommentGlyph />
              </span>
              <span className="fc-menu-body">
                <strong>{t("annotate")}</strong>
              </span>
            </button>

            {tab && /^https?:\/\//iu.test(tab.url) && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  void actions.openExternal({ surface: state.surface });
                  onClose();
                }}
              >
                <span className="fc-menu-glyph">
                  <ExternalGlyph />
                </span>
                <span className="fc-menu-body">
                  <strong>{t("openExternal")}</strong>
                </span>
              </button>
            )}

            <div className="fc-menu-sep" role="separator" />
            <div className="fc-menu-label">{t("menu.session")}</div>

            {([null, PERSISTENT_PROFILE] as const).map((value) => {
              const checked = (chrome?.profile ?? null) === value;
              const isDefault = (chrome?.defaultProfile ?? null) === value;
              const choose = (): void => {
                if (!ready) return;
                onClose();
                onChooseProfile(value);
              };

              return (
                <div
                  key={value ?? "ephemeral"}
                  className="fc-menu-item"
                  role="menuitemradio"
                  tabIndex={ready ? 0 : -1}
                  title={t(value ? "profile.persistentTip" : "profile.ephemeralTip")}
                  aria-checked={checked}
                  aria-disabled={!ready}
                  onClick={choose}
                  onKeyDown={(event) => {
                    if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      choose();
                    }
                  }}
                >
                  <span className="fc-menu-glyph">
                    {value ? <ProfileGlyph /> : <EphemeralGlyph />}
                  </span>
                  <span className="fc-menu-body">
                    <strong>{t(value ? "profile.persistent" : "profile.ephemeral")}</strong>
                    <span className="fc-help">{t(value ? "profile.persistentHelp" : "profile.ephemeralHelp")}</span>
                  </span>
                  <span className="fc-menu-tail">
                    {isDefault ? (
                      <span className="fc-menu-default">{t("profile.default")}</span>
                    ) : (
                      <button
                        className="fc-menu-pin"
                        type="button"
                        aria-label={t("profile.makeDefault")}
                        data-tip={t("profile.makeDefault")}
                        onClick={(event) => {
                          event.stopPropagation();
                          void actions.setDefaultProfile({ surface: state.surface, profile: value });
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                      >
                        <PinGlyph size={12} />
                      </button>
                    )}
                  </span>
                </div>
              );
            })}

            {!state.viewOnly && (
              <button
                className="fc-menu-item"
                type="button"
                role="menuitem"
                disabled={state.importUnavailable || !ready}
                title={state.importUnavailable ? t("import.windowsPending") : undefined}
                onClick={() => {
                  onClose();
                  onOpenImport();
                }}
              >
                <span className="fc-menu-glyph">
                  <ImportGlyph />
                </span>
                <span className="fc-menu-body">
                  <strong>{t("import.title")}</strong>
                </span>
              </button>
            )}

            <button
              className="fc-menu-item"
              type="button"
              role="menuitem"
              disabled={!ready}
              onClick={() => {
                onClose();
                onOpenClearProfile();
              }}
            >
              <span className="fc-menu-glyph">
                <EraseGlyph />
              </span>
              <span className="fc-menu-body">
                <strong>{t("profile.clearItem")}</strong>
                <span className="fc-help">{t("profile.clearScope")}</span>
              </span>
            </button>

            <div className="fc-menu-sep" role="separator" />
            <div className="fc-menu-label">{t("viewport")}</div>

            {(["responsive", "mobile", "tablet"] as const).map((preset) => (
              <button
                key={preset}
                className="fc-menu-item"
                type="button"
                role="menuitemradio"
                disabled={!ready}
                aria-checked={viewportPreset === preset}
                onClick={() => {
                  void actions.setViewport({ surface: state.surface, preset });
                  onClose();
                }}
              >
                <span className="fc-menu-glyph">
                  {preset === "mobile" ? (
                    <PhoneGlyph />
                  ) : preset === "tablet" ? (
                    <TabletGlyph />
                  ) : (
                    <MonitorGlyph />
                  )}
                </span>
                <span className="fc-menu-body">
                  <strong>{t(`preset.${preset}`)}</strong>
                </span>
              </button>
            ))}

            {viewportPreset !== "responsive" && activeViewport && (
              <>
                <div className="fc-menu-sep" role="separator" />
                {(["fit", "actual"] as const).map((displayScale) => (
                  <button
                    key={displayScale}
                    className="fc-menu-item"
                    type="button"
                    role="menuitemradio"
                    data-fc-viewport-scale={displayScale}
                    disabled={!ready}
                    aria-checked={activeViewport.displayScale === displayScale}
                    onClick={() => {
                      void actions.setViewport({ surface: state.surface, displayScale });
                      onClose();
                    }}
                  >
                    <span className="fc-menu-glyph" aria-hidden="true">
                      {displayScale === "actual" ? "1:1" : "⤢"}
                    </span>
                    <span className="fc-menu-body">
                      <strong>
                        {displayScale === "actual"
                          ? t("viewport.menuActual")
                          : t("viewport.menuAutoFit", { percent: String(activeViewport.fitPercent) })}
                      </strong>
                    </span>
                  </button>
                ))}
              </>
            )}

            {state.viewOnly && renderQualitySection(true)}
          </>
        )}
      </div>
    </ChromePopupPortal>
  );
}
