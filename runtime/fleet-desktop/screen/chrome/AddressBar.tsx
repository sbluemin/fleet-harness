/**
 * Fleet Browser address bar strip: navigation buttons, execution host mark,
 * URL combobox input, detach/reattach toggle, space button, more tools trigger,
 * and surface close button.
 *
 * Text is rendered exclusively as React text nodes (no `dangerouslySetInnerHTML`).
 * All actions go through injected `deps.actions`; no direct server fetch.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type RefObject,
} from "react";

import { isDomElement } from "@fleet-console/ui/popup-layer";

import type { ChromeBridgeClient, ChromeSnapshot, ChromeSuggestion } from "../../bridge/chrome.js";
import { HomeGlyph, MoreGlyph, ReloadGlyph } from "./icons.js";
import type { ChromeTranslator } from "./messages.js";
import {
  deriveAddressBarModel,
  deriveAddressBarOverflowLayout,
  splitDisplayUrl,
  type AddressBarOverflowLayout,
  type PageAreaSize,
  type PendingNavigationKind,
  type ResolvedSpaceAvatar,
} from "./model.js";
import { SpaceAvatar } from "./SpaceAvatar.js";
import { DOCK_CHROME_PAINT } from "./types.js";
import { SUGGESTIONS_LISTBOX_ID, suggestionOptionId } from "./popups/SuggestionsPopover.js";
import type { ChromePopoverRequest } from "./types.js";

const SUGGEST_DELAY_MS = 200;

export interface AddressBarSubmitHandle {
  readonly submitValue: (rawValue: string) => void;
  readonly focusInput: () => void;
}

export interface AddressBarProps {
  readonly state: ChromeSnapshot;
  readonly t: ChromeTranslator;
  readonly actions: ChromeBridgeClient;
  readonly activePopover: ChromePopoverRequest | null;
  readonly onPopoverChange: (next: ChromePopoverRequest | null) => void;
  readonly stripRef?: RefObject<HTMLDivElement | null>;
  readonly urlBoxRef?: RefObject<HTMLDivElement | null>;
  readonly spacesButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly moreButtonRef?: RefObject<HTMLButtonElement | null>;
  readonly suggestions?: readonly ChromeSuggestion[];
  readonly selectedSuggestionIndex?: number;
  readonly onSelectedSuggestionChange?: (index: number) => void;
  readonly submitApiRef?: RefObject<AddressBarSubmitHandle | null>;
  readonly overflow?: AddressBarOverflowLayout;
  readonly pageAreaSize?: PageAreaSize | null;
  readonly pendingNavKind?: PendingNavigationKind | null;
  readonly onNavigate?: (url: string) => void;
}

interface SpaceFaceSnapshot {
  readonly key: string;
  readonly spaceId: string;
  readonly kind: "commodore" | "default";
  readonly initial: string;
  readonly hue: number;
  readonly avatar: ResolvedSpaceAvatar | null;
}

export function AddressBar({
  state,
  t,
  actions,
  activePopover,
  onPopoverChange,
  stripRef,
  urlBoxRef,
  spacesButtonRef,
  moreButtonRef,
  suggestions = [],
  selectedSuggestionIndex = -1,
  onSelectedSuggestionChange,
  submitApiRef,
  overflow,
  pageAreaSize = null,
  pendingNavKind = null,
  onNavigate,
}: AddressBarProps): ReactElement {
  const spacesOpen = activePopover?.kind === "spaces";
  const menuOpen = activePopover?.kind === "menu";
  const model = useMemo(
    () => deriveAddressBarModel(state, t, spacesOpen, { pageAreaSize, pendingNavKind }),
    [state, t, spacesOpen, pageAreaSize, pendingNavKind],
  );
  const triggerNavigate = (url: string): void => {
    if (onNavigate) {
      onNavigate(url);
    } else {
      void actions.navigate({ surface: state.surface, url });
    }
  };
  const effectiveOverflow = useMemo(
    () =>
      overflow ?? deriveAddressBarOverflowLayout({
        stripWidthPx: null,
        leadingPx: model.leadingPx,
        trailingPx: model.trailingPx,
        showNav: !model.viewLocked,
        showClose: model.showClose,
        showViewMark: model.viewing && model.viewBadge !== null && model.viewPlace !== null,
      }),
    [overflow, model.leadingPx, model.trailingPx, model.viewLocked, model.showClose, model.viewing, model.viewBadge, model.viewPlace],
  );

  const inputRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const selectOnMouseUpRef = useRef(false);
  const downPosRef = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const composingRef = useRef(false);
  const suggestionsRequestedRef = useRef(false);
  const suggestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevTabCountRef = useRef<number>(state.chrome?.tabs.length ?? 0);

  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState("");
  const [localDraft, setLocalDraft] = useState<{ readonly forUrl: string; readonly value: string } | null>(() =>
    state.draft !== null ? { forUrl: model.urlValue, value: state.draft } : null,
  );
  const [submittedUrl, setSubmittedUrl] = useState<{
    readonly tabId: string | null;
    readonly forUrl: string;
    readonly value: string;
  } | null>(null);
  const prevPendingNavKindRef = useRef<PendingNavigationKind | null>(pendingNavKind);
  const activeTabId = state.chrome?.activeTabId ?? null;

  useEffect(() => {
    const prev = prevPendingNavKindRef.current;
    prevPendingNavKindRef.current = pendingNavKind;
    if (prev === "url" && pendingNavKind !== "url") {
      setSubmittedUrl(null);
    }
  }, [pendingNavKind]);

  useEffect(() => {
    if (submittedUrl && (submittedUrl.tabId !== activeTabId || submittedUrl.forUrl !== model.urlValue)) {
      setSubmittedUrl(null);
    }
  }, [submittedUrl, activeTabId, model.urlValue]);

  // Track previous space face so space switches animate out/in smoothly.
  const currentFace: SpaceFaceSnapshot = useMemo(() => {
    const avatar = model.spaceAvatar;
    const avatarKey = avatar
      ? `${avatar.commodoreId ?? ""}:${avatar.base}:${avatar.tone ?? ""}:${avatar.fallback ? "1" : "0"}`
      : "";
    return {
      key: `${model.spaceId}:${model.spaceKind}:${avatarKey}`,
      spaceId: model.spaceId,
      kind: model.spaceKind,
      initial: model.spaceInitialText,
      hue: model.spaceHueDeg,
      avatar,
    };
  }, [model.spaceId, model.spaceKind, model.spaceInitialText, model.spaceHueDeg, model.spaceAvatar]);
  const [faceHistory, setFaceHistory] = useState<{
    readonly current: SpaceFaceSnapshot;
    readonly leaving: SpaceFaceSnapshot | null;
    readonly animated: boolean;
  }>(() => ({ current: currentFace, leaving: null, animated: false }));

  if (faceHistory.current.spaceId !== currentFace.spaceId || faceHistory.current.kind !== currentFace.kind) {
    setFaceHistory({ current: currentFace, leaving: faceHistory.current, animated: true });
  } else if (faceHistory.current.key !== currentFace.key) {
    setFaceHistory((prev) => ({ ...prev, current: currentFace }));
  }

  useEffect(() => {
    if (!faceHistory.leaving) return;
    const timer = setTimeout(() => {
      setFaceHistory((prev) => (prev.leaving ? { ...prev, leaving: null } : prev));
    }, 360);
    return () => clearTimeout(timer);
  }, [faceHistory.leaving]);

  // Clear pending suggestion debounce on unmount.
  useEffect(() => {
    return () => {
      if (suggestTimerRef.current !== null) {
        clearTimeout(suggestTimerRef.current);
        suggestTimerRef.current = null;
      }
    };
  }, []);

  // Auto-focus address bar when a brand-new blank tab is opened.
  useEffect(() => {
    const count = state.chrome?.tabs.length ?? 0;
    const prev = prevTabCountRef.current;
    prevTabCountRef.current = count;
    const activeTab = state.chrome?.tabs.find((tab) => tab.id === state.chrome?.activeTabId) ?? null;
    if (
      count > prev
      && activeTab?.url === "about:blank"
      && !editing
      && !model.viewLocked
      && !model.agentLocked
      && model.available
    ) {
      inputRef.current?.focus();
    }
  }, [state.chrome, editing, model.viewLocked, model.agentLocked, model.available]);

  const activeSubmittedUrl =
    submittedUrl !== null
    && pendingNavKind === "url"
    && submittedUrl.tabId === activeTabId
    && submittedUrl.forUrl === model.urlValue
      ? submittedUrl.value
      : null;

  const effectiveEditing = editing && !model.viewLocked && !model.agentLocked;
  const shownInputValue = effectiveEditing
    ? editValue
    : localDraft !== null && localDraft.forUrl === model.urlValue
      ? localDraft.value
      : activeSubmittedUrl ?? model.urlValue;

  const showDisplay = !effectiveEditing && shownInputValue.length > 0;
  const displayParts = useMemo(
    () => (showDisplay ? splitDisplayUrl(shownInputValue) : null),
    [showDisplay, shownInputValue],
  );

  const clearSuggestTimer = (): void => {
    if (suggestTimerRef.current !== null) {
      clearTimeout(suggestTimerRef.current);
      suggestTimerRef.current = null;
    }
  };

  const closeSuggestions = (): void => {
    clearSuggestTimer();
    const wasRequested = suggestionsRequestedRef.current;
    suggestionsRequestedRef.current = false;
    if (wasRequested || activePopover?.kind === "suggestions") onPopoverChange(null);
  };

  const scheduleSuggestions = (value: string, immediate = false): void => {
    clearSuggestTimer();
    if (!value.trim() || value.length > 2048 || composingRef.current || model.viewLocked || model.agentLocked) {
      closeSuggestions();
      return;
    }
    const trigger = (): void => {
      suggestTimerRef.current = null;
      suggestionsRequestedRef.current = true;
      onPopoverChange({ kind: "suggestions", query: value });
    };
    if (immediate) trigger();
    else suggestTimerRef.current = setTimeout(trigger, SUGGEST_DELAY_MS);
  };

  const selectAllInput = (): void => {
    const el = inputRef.current;
    if (!el) return;
    el.setSelectionRange(0, el.value.length);
    el.scrollLeft = 0;
  };

  const submitUrl = (rawValue: string): void => {
    const target = rawValue.trim();
    setLocalDraft(null);
    setSubmittedUrl(target ? { tabId: activeTabId, forUrl: model.urlValue, value: target } : null);
    setEditing(false);
    selectOnMouseUpRef.current = false;
    downPosRef.current = null;
    closeSuggestions();
    void actions.setDraft({ surface: state.surface, value: null });
    inputRef.current?.blur();
    if (target) triggerNavigate(target);
  };

  if (submitApiRef) {
    submitApiRef.current = {
      submitValue: (rawValue: string) => {
        if (composingRef.current || model.viewLocked || model.agentLocked) return;
        submitUrl(rawValue);
      },
      focusInput: () => {
        inputRef.current?.focus({ preventScroll: true });
      },
    };
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (composingRef.current || model.viewLocked || model.agentLocked) return;
    if (
      activePopover?.kind === "suggestions"
      && selectedSuggestionIndex >= 0
      && suggestions[selectedSuggestionIndex]
    ) {
      submitUrl(suggestions[selectedSuggestionIndex]!.value);
      return;
    }
    submitUrl(shownInputValue);
  };

  const handleFormBlur = (event: React.FocusEvent<HTMLFormElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (next && formRef.current?.contains(next)) return;
    if (isDomElement(next) && next.closest('[data-fc-popup="suggestions"]')) return;
    setEditing(false);
    selectOnMouseUpRef.current = false;
    downPosRef.current = null;
    closeSuggestions();
  };

  const handleInputMouseDown = (event: MouseEvent<HTMLInputElement>): void => {
    if (event.button !== 0 || model.viewLocked || model.agentLocked) return;
    if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
      selectOnMouseUpRef.current = true;
      downPosRef.current = { x: event.clientX, y: event.clientY };
    }
  };

  const handleInputMouseUp = (event: MouseEvent<HTMLInputElement>): void => {
    if (!selectOnMouseUpRef.current) return;
    const pos = downPosRef.current;
    selectOnMouseUpRef.current = false;
    downPosRef.current = null;
    const el = event.currentTarget;
    const dragged =
      pos !== null
      && Math.hypot(event.clientX - pos.x, event.clientY - pos.y) >= 4
      && el.selectionStart !== el.selectionEnd;
    if (!dragged && event.detail <= 1) {
      event.preventDefault();
      selectAllInput();
    }
  };

  const handleInputFocus = (): void => {
    if (model.viewLocked || model.agentLocked) {
      inputRef.current?.blur();
      return;
    }
    const seed =
      localDraft !== null && localDraft.forUrl === model.urlValue
        ? localDraft.value
        : activeSubmittedUrl ?? model.urlValue;
    setEditValue(seed);
    setEditing(true);
    if (activePopover && activePopover.kind !== "suggestions") onPopoverChange(null);
    queueMicrotask(() => {
      selectAllInput();
    });
    if (seed.trim() && !composingRef.current) scheduleSuggestions(seed, true);
  };

  const handleInputChange = (value: string): void => {
    if (model.viewLocked || model.agentLocked) return;
    setEditing(true);
    setEditValue(value);
    setSubmittedUrl(null);
    setLocalDraft({ forUrl: model.urlValue, value });
    void actions.setDraft({ surface: state.surface, value });
    scheduleSuggestions(value);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setLocalDraft(null);
      setSubmittedUrl(null);
      setEditing(false);
      selectOnMouseUpRef.current = false;
      downPosRef.current = null;
      closeSuggestions();
      void actions.setDraft({ surface: state.surface, value: null });
      inputRef.current?.blur();
      return;
    }
    const listVisible = activePopover?.kind === "suggestions" && suggestions.length > 0;
    if (listVisible && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const next =
        event.key === "ArrowDown"
          ? (selectedSuggestionIndex + 1) % suggestions.length
          : (selectedSuggestionIndex <= 0 ? suggestions.length : selectedSuggestionIndex) - 1;
      onSelectedSuggestionChange?.(next);
    } else if (event.key === "Enter" && listVisible && selectedSuggestionIndex >= 0 && suggestions[selectedSuggestionIndex]) {
      event.preventDefault();
      submitUrl(suggestions[selectedSuggestionIndex]!.value);
    }
  };

  const handleDetachClick = (): void => {
    if (state.mode === "window") {
      void actions.reattach({ surface: state.surface });
    } else {
      void actions.detach({ surface: state.surface });
    }
  };

  const handleCloseClick = (): void => {
    void actions.requestHide({ surface: state.surface });
  };

  return (
    <div ref={stripRef} className="fc-strip">
      <span className="fc-pad fc-pad-lead" style={{ width: `${model.leadingPx}px` }} aria-hidden="true" />

      <div
        className="fc-strip-main"
        data-density={effectiveOverflow.density}
        data-url-shrink={effectiveOverflow.collapseReload ? "true" : undefined}
      >
        {!model.viewLocked && !effectiveOverflow.collapseBackForward && (
          <>
            <button
              {...(state.mode === "pane" ? { elementtiming: DOCK_CHROME_PAINT } : {})}
              className={`fc-icon${pendingNavKind === "back" ? " is-navigating" : ""}`}
              type="button"
              disabled={model.backDisabled}
              data-nav-pending={pendingNavKind === "back" ? "true" : undefined}
              title={model.navLockTitle ?? t("back")}
              aria-label={t("back")}
              onClick={() => triggerNavigate("back")}
            >
              ←
            </button>
            <button
              className={`fc-icon${pendingNavKind === "forward" ? " is-navigating" : ""}`}
              type="button"
              disabled={model.forwardDisabled}
              data-nav-pending={pendingNavKind === "forward" ? "true" : undefined}
              title={model.navLockTitle ?? t("forward")}
              aria-label={t("forward")}
              onClick={() => triggerNavigate("forward")}
            >
              →
            </button>
          </>
        )}

        {!model.viewLocked && !effectiveOverflow.collapseReload && (
          <button
            className={`fc-icon fc-reload${pendingNavKind !== null || model.reloading ? " is-loading" : ""}`}
            type="button"
            disabled={model.reloadDisabled}
            title={model.navLockTitle ?? t("reload")}
            aria-label={t("reload")}
            onClick={() => triggerNavigate("reload")}
          >
            <ReloadGlyph />
          </button>
        )}

        {model.viewing && model.viewBadge !== null && model.viewPlace !== null && (
          <span className="fc-view-mark" title={`${model.viewBadge} · ${model.viewPlace}`}>
            <span
              {...(state.mode === "pane" ? { elementtiming: DOCK_CHROME_PAINT } : {})}
              className="fc-view-mark-badge"
            >
              {model.viewBadge}
            </span>
            <span className="fc-view-mark-place">{model.viewPlace}</span>
          </span>
        )}

        <form
          ref={formRef}
          className={`fc-url${showDisplay ? " is-display" : ""}`}
          onSubmit={handleSubmit}
          onBlur={handleFormBlur}
        >
          <div ref={urlBoxRef} className="fc-url-box">
            <div className="fc-url-row">
              <span className="fc-url-display" aria-hidden="true">
                {displayParts && (
                  <>
                    <span
                      {...(state.mode === "pane" ? { elementtiming: DOCK_CHROME_PAINT } : {})}
                      className="fc-url-host"
                    >
                      {displayParts.host}
                    </span>
                    {displayParts.rest && <span className="fc-url-rest">{displayParts.rest}</span>}
                  </>
                )}
              </span>
              <input
                ref={inputRef}
                className="fc-url-input"
                type="text"
                autoComplete="off"
                spellCheck={false}
                inputMode="url"
                role="combobox"
                aria-autocomplete="list"
                aria-expanded={activePopover?.kind === "suggestions"}
                aria-controls={activePopover?.kind === "suggestions" && suggestions.length > 0 ? SUGGESTIONS_LISTBOX_ID : undefined}
                aria-activedescendant={
                  activePopover?.kind === "suggestions" && selectedSuggestionIndex >= 0 && selectedSuggestionIndex < suggestions.length
                    ? suggestionOptionId(selectedSuggestionIndex)
                    : undefined
                }
                aria-label={t("pageUrl")}
                placeholder={t("urlPlaceholder")}
                title={model.navLockTitle ?? undefined}
                value={shownInputValue}
                disabled={model.inputDisabled}
                readOnly={model.inputReadOnly}
                tabIndex={model.inputReadOnly ? -1 : 0}
                onMouseDown={handleInputMouseDown}
                onMouseUp={handleInputMouseUp}
                onFocus={handleInputFocus}
                onChange={(event) => handleInputChange(event.currentTarget.value)}
                onCompositionStart={() => {
                  composingRef.current = true;
                  closeSuggestions();
                }}
                onCompositionEnd={(event) => {
                  composingRef.current = false;
                  scheduleSuggestions(event.currentTarget.value);
                }}
                onKeyDown={handleInputKeyDown}
              />
            </div>
          </div>
        </form>

        {model.bgActiveAction && !effectiveOverflow.collapseBgChip && (
          <button
            className={`fc-bg-action-chip${effectiveOverflow.compactBgChip ? " is-compact" : ""}`}
            type="button"
            title={`${t("bgAction.working")} — ${model.bgActiveAction.actor} · ${model.bgActiveAction.summary}`}
            aria-label={`${t("bgAction.working")} — ${model.bgActiveAction.actor} · ${model.bgActiveAction.summary}`}
            onClick={() => {
              void actions.selectTab({ surface: state.surface, tabId: model.bgActiveAction!.tabId });
            }}
          >
            <span className="fc-bg-action-dot" aria-hidden="true" />
            {!effectiveOverflow.compactBgChip && (
              <span className="fc-bg-action-text">{t("bgAction.working")}</span>
            )}
            <span className="fc-bg-action-go" aria-hidden={effectiveOverflow.compactBgChip || undefined}>
              {effectiveOverflow.compactBgChip ? "→" : `→ ${t("bgAction.go")}`}
            </span>
          </button>
        )}

        {model.activeViewport && (
          <span
            className={`fc-viewport-chip${effectiveOverflow.compactViewportChip ? " is-compact" : ""}`}
            data-fc-viewport-chip="true"
            data-set-by={model.activeViewport.setBy}
            title={
              model.activeViewport.setBy === "agent"
                ? `${t("viewport.setByAgent", {
                    width: String(model.activeViewport.width),
                    height: String(model.activeViewport.height),
                  })} · ${model.activeViewport.scalePercent}%`
                : `${model.activeViewport.width}×${model.activeViewport.height} · ${model.activeViewport.scalePercent}%`
            }
          >
            <span className="fc-viewport-chip-text" data-fc-viewport-label="true">
              {`${model.activeViewport.width}×${model.activeViewport.height} · ${model.activeViewport.scalePercent}%`}
            </span>
            {model.activeViewport.canToggleScale && (
              <button
                className={`fc-viewport-scale${model.activeViewport.displayScale === "actual" ? " is-active" : ""}`}
                type="button"
                disabled={model.viewLocked || state.busy}
                data-fc-viewport-scale-toggle="true"
                aria-pressed={model.activeViewport.displayScale === "actual"}
                aria-label={
                  model.activeViewport.displayScale === "actual"
                    ? t("viewport.scaleFitTip", { percent: String(model.activeViewport.fitPercent) })
                    : t("viewport.scaleActual")
                }
                title={
                  model.activeViewport.displayScale === "actual"
                    ? t("viewport.scaleFitTip", { percent: String(model.activeViewport.fitPercent) })
                    : t("viewport.scaleActual")
                }
                onClick={() => {
                  const nextScale = model.activeViewport!.displayScale === "actual" ? "fit" : "actual";
                  void actions.setViewport({ surface: state.surface, displayScale: nextScale });
                }}
              >
                {model.activeViewport.displayScale === "actual"
                  ? t("viewport.scaleFitShort")
                  : t("viewport.scaleActualShort")}
              </button>
            )}
            <button
              className="fc-viewport-reset"
              type="button"
              disabled={model.viewLocked || state.busy}
              data-fc-viewport-reset="true"
              aria-label={t("preset.responsive")}
              title={t("preset.responsive")}
              onClick={() => {
                void actions.setViewport({ surface: state.surface, preset: "responsive" });
              }}
            >
              {effectiveOverflow.compactViewportChip ? "×" : t("preset.responsive")}
            </button>
          </span>
        )}

        {!effectiveOverflow.collapseDetach && (
          <button
            className="fc-icon fc-detach"
            type="button"
            title={model.detachLabel}
            aria-label={model.detachLabel}
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleDetachClick}
          >
            {model.detachGlyph}
          </button>
        )}

        {!effectiveOverflow.collapseSpaces && (
          <button
            ref={spacesButtonRef}
            className={`fc-icon fc-spaces-button${spacesOpen ? " is-open" : ""}${model.elsewhere ? " is-elsewhere" : ""}${model.needsYou ? " is-attention" : ""}${model.working ? " is-working" : ""}`}
            type="button"
            disabled={model.spaceDisabled}
            title={model.spacesTitle}
            aria-label={model.spacesLabel}
            aria-haspopup="dialog"
            aria-expanded={spacesOpen}
            onClick={() => onPopoverChange(spacesOpen ? null : { kind: "spaces" })}
          >
            <span className="fc-spaces-glyph">
              {faceHistory.leaving && (
                <span
                  key={`leave:${faceHistory.leaving.spaceId}:${faceHistory.leaving.kind}`}
                  className="fc-spaces-face is-leaving"
                  data-kind={faceHistory.leaving.kind}
                  style={{ "--fc-space-hue": String(faceHistory.leaving.hue) } as CSSProperties}
                >
                  <span className={`fc-space-mark${faceHistory.leaving.avatar ? " is-avatar" : ""}`}>
                    {faceHistory.leaving.avatar ? (
                      <SpaceAvatar avatar={faceHistory.leaving.avatar} size={22} />
                    ) : (
                      <HomeGlyph />
                    )}
                  </span>
                </span>
              )}
              <span
                key={`cur:${faceHistory.current.spaceId}:${faceHistory.current.kind}`}
                className={`fc-spaces-face${faceHistory.animated ? " is-entering" : ""}`}
                data-kind={faceHistory.current.kind}
                style={{ "--fc-space-hue": String(faceHistory.current.hue) } as CSSProperties}
              >
                <span className={`fc-space-mark${faceHistory.current.avatar ? " is-avatar" : ""}`}>
                  {faceHistory.current.avatar ? (
                    <SpaceAvatar avatar={faceHistory.current.avatar} size={22} />
                  ) : (
                    <HomeGlyph />
                  )}
                </span>
              </span>
            </span>
          </button>
        )}

        <button
          ref={moreButtonRef}
          className={`fc-icon fc-more-button${menuOpen ? " is-open" : ""}${effectiveOverflow.collapseSpaces && model.elsewhere ? " is-elsewhere" : ""}${effectiveOverflow.collapseSpaces && model.needsYou ? " is-attention" : ""}`}
          type="button"
          title={menuOpen ? "" : t("moreTools")}
          aria-label={t("moreTools")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => onPopoverChange(menuOpen ? null : { kind: "menu" })}
        >
          <MoreGlyph />
        </button>

        {model.showClose && (
          <button
            {...(state.mode === "pane" ? { elementtiming: DOCK_CHROME_PAINT } : {})}
            className={`fc-icon fc-close-view${model.winDockedCloseSep ? " is-win-docked" : ""}`}
            type="button"
            title={model.closeLabel}
            aria-label={model.closeLabel}
            onClick={handleCloseClick}
          >
            ×
          </button>
        )}
        {model.winDockedCloseSep && <span className="fc-win-caption-sep" aria-hidden="true" />}
      </div>

      <span className="fc-pad fc-pad-tail" style={{ width: `${model.trailingPx}px` }} aria-hidden="true" />

      {(pendingNavKind !== null || model.reloading) && (
        <div
          className="fc-nav-progress"
          role="progressbar"
          aria-label={t("nav.loading")}
          data-fc-nav-progress="true"
          data-fc-nav-phase={pendingNavKind ? "pending" : "loading"}
        />
      )}
    </div>
  );
}
