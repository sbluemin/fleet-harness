/**
 * Top-level Fleet Browser React chrome surface mounted inside `PageSlot`'s `host` element
 * (or inside `browser-window.html` for a detached browser window).
 *
 * All menus, popovers, dialogs, toasts, annotator, and control guard portal into the
 * contract `PopupLayerSlot` via `@fleet-console/ui/popup-layer`.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactElement,
} from "react";

import { PopupLayerProvider, usePopupLayer } from "@fleet-console/ui/popup-layer";

import type {
  ChromeBridgeClient,
  ChromeSnapshot,
  ChromeSuggestion,
  ChromeSuggestSettings,
} from "../../bridge/chrome.js";
import { AddressBar, type AddressBarSubmitHandle } from "./AddressBar.js";
import { createChromeTranslator } from "./messages.js";
import { activeTabOf, isAgentLocked, isChromeViewLocked } from "./model.js";
import { PageArea } from "./PageArea.js";
import {
  AnnotateOverlay,
  type AnnotateElementInfo,
  type AnnotateMark,
} from "./popups/AnnotateOverlay.js";
import { ChromeToast } from "./popups/ChromeToast.js";
import { ControlGuard } from "./popups/ControlGuard.js";
import { useViewportRect } from "./popups/geometry.js";
import { MoreMenu } from "./popups/MoreMenu.js";
import { PageDialogCard, type PageDialogView } from "./popups/PageDialogCard.js";
import { PasswordPickerPopover, PasswordSaveCard } from "./popups/PasswordCards.js";
import { ChromeImportDialog, ClearProfileDialog, ProfileSwitchDialog } from "./popups/ProfileDialogs.js";
import { RemoteFileChooserCard, RemotePermissionCard, RemoteSelectCard } from "./popups/RemoteCards.js";
import { SpacesPopover } from "./popups/SpacesPopover.js";
import { SuggestionsPopover } from "./popups/SuggestionsPopover.js";
import { TabRailFlyout } from "./popups/TabRailFlyout.js";
import { TabsContextMenu } from "./popups/TabsContextMenu.js";
import { TabStrip } from "./TabStrip.js";
import type {
  ChromeLocalModalRequest,
  ChromePopoverRequest,
  PopupLayerSlot,
  RemoteFrameSource,
} from "./types.js";
import "./chrome.css";

const HOVER_LEAVE_MS = 160;
const LOCAL_TOAST_MS = 4500;

interface LocalToastState {
  readonly kind: "error" | "info";
  readonly text: string;
}

export interface BrowserChromeProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  readonly popups: PopupLayerSlot | null;
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly onPopoverChange?: (popover: ChromePopoverRequest | null) => void;
  readonly onModalChange?: (modal: ChromeLocalModalRequest | null) => void;
  readonly initialPopover?: ChromePopoverRequest | null;
  readonly initialModal?: ChromeLocalModalRequest | null;
  readonly initialSuggestions?: readonly ChromeSuggestion[];
  readonly previewPromptDialog?: PageDialogView | null;
  readonly initialAnnotateMarks?: readonly AnnotateMark[];
  readonly initialAnnotateHover?: AnnotateElementInfo | null;
}

interface BrowserChromeInnerProps extends BrowserChromeProps {
  readonly onChromeRootElement: (element: HTMLDivElement | null) => void;
}

function BrowserChromeInner({
  state,
  actions,
  onPageAreaElement,
  remoteFrames,
  onPopoverChange,
  onModalChange,
  initialPopover = null,
  initialModal = null,
  initialSuggestions,
  previewPromptDialog = null,
  initialAnnotateMarks,
  initialAnnotateHover = null,
  onChromeRootElement,
}: BrowserChromeInnerProps): ReactElement {
  const t = useMemo(() => createChromeTranslator(state.lang), [state.lang]);

  const [activePopover, setActivePopover] = useState<ChromePopoverRequest | null>(initialPopover);
  const [activeModal, setActiveModal] = useState<ChromeLocalModalRequest | null>(initialModal);
  const [suggestions, setSuggestions] = useState<readonly ChromeSuggestion[]>(initialSuggestions ?? []);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const [suggestSettingsOverride, setSuggestSettingsOverride] = useState<ChromeSuggestSettings | null>(null);
  const [localToast, setLocalToast] = useState<LocalToastState | null>(null);

  const chromeRootRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const urlBoxRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const pageAreaRef = useRef<HTMLElement | null>(null);
  const spacesButtonRef = useRef<HTMLButtonElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const submitApiRef = useRef<AddressBarSubmitHandle | null>(null);
  const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestSeqRef = useRef(0);
  const activePopoverRef = useRef<ChromePopoverRequest | null>(activePopover);
  activePopoverRef.current = activePopover;

  const handleChromeRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      chromeRootRef.current = node;
      onChromeRootElement(node);
    },
    [onChromeRootElement],
  );

  const handlePageAreaRef = useCallback(
    (node: HTMLElement | null) => {
      pageAreaRef.current = node;
      onPageAreaElement(node);
    },
    [onPageAreaElement],
  );

  const handlePopoverChange = useCallback(
    (next: ChromePopoverRequest | null) => {
      setActivePopover(next);
      onPopoverChange?.(next);
    },
    [onPopoverChange],
  );

  const handleModalChange = useCallback(
    (next: ChromeLocalModalRequest | null) => {
      setActiveModal(next);
      onModalChange?.(next);
    },
    [onModalChange],
  );

  const closePopover = useCallback(() => {
    handlePopoverChange(null);
  }, [handlePopoverChange]);

  const showLocalToast = useCallback((kind: "error" | "info", text: string) => {
    if (localToastTimerRef.current !== null) {
      clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = null;
    }
    setLocalToast({ kind, text });
    localToastTimerRef.current = setTimeout(() => {
      localToastTimerRef.current = null;
      setLocalToast(null);
    }, LOCAL_TOAST_MS);
  }, []);

  const clearLocalToast = useCallback(() => {
    if (localToastTimerRef.current !== null) {
      clearTimeout(localToastTimerRef.current);
      localToastTimerRef.current = null;
    }
    setLocalToast(null);
  }, []);

  // Clear timers on unmount.
  useEffect(() => {
    return () => {
      if (hoverLeaveTimerRef.current !== null) {
        clearTimeout(hoverLeaveTimerRef.current);
        hoverLeaveTimerRef.current = null;
      }
      if (localToastTimerRef.current !== null) {
        clearTimeout(localToastTimerRef.current);
        localToastTimerRef.current = null;
      }
    };
  }, []);

  // Dismiss rail flyout automatically if rail becomes pinned, horizontal, or autoExpand is turned off.
  useEffect(() => {
    if (
      activePopover?.kind === "rail-flyout"
      && (state.orientation === "horizontal" || state.pinned || !state.autoExpand)
    ) {
      handlePopoverChange(null);
    }
  }, [activePopover, state.orientation, state.pinned, state.autoExpand, handlePopoverChange]);

  // Fetch live address/search suggestions whenever the suggestions query changes.
  const suggestQuery = activePopover?.kind === "suggestions" ? activePopover.query : null;
  useEffect(() => {
    setSelectedSuggestionIndex(-1);
    if (suggestQuery === null || !suggestQuery.trim()) {
      if (!initialSuggestions) setSuggestions([]);
      return;
    }

    const seq = ++suggestSeqRef.current;
    let cancelled = false;

    void Promise.resolve(actions.suggest({ surface: state.surface, query: suggestQuery }))
      .then((result) => {
        if (cancelled || seq !== suggestSeqRef.current) return;
        if (!result) return;
        setSuggestions(result.suggestions);
        if (result.settings !== null) setSuggestSettingsOverride(result.settings);
      })
      .catch(() => {
        if (cancelled || seq !== suggestSeqRef.current) return;
        setSuggestions([]);
      });

    return () => {
      cancelled = true;
    };
  }, [actions, state.surface, suggestQuery, initialSuggestions]);

  // Coordinated pointer hover between collapsed TabStrip and portaled TabRailFlyout.
  const clearFlyoutLeaveTimer = useCallback(() => {
    if (hoverLeaveTimerRef.current !== null) {
      clearTimeout(hoverLeaveTimerRef.current);
      hoverLeaveTimerRef.current = null;
    }
  }, []);

  const handleFlyoutPointerEnter = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || state.orientation === "horizontal" || state.pinned || !state.autoExpand) {
        return;
      }
      clearFlyoutLeaveTimer();
      if (activePopoverRef.current === null && activeModal === null) {
        handlePopoverChange({ kind: "rail-flyout" });
      }
    },
    [state.orientation, state.pinned, state.autoExpand, clearFlyoutLeaveTimer, activeModal, handlePopoverChange],
  );

  const handleFlyoutPointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || state.orientation === "horizontal" || state.pinned) return;
      clearFlyoutLeaveTimer();
      hoverLeaveTimerRef.current = setTimeout(() => {
        hoverLeaveTimerRef.current = null;
        if (activePopoverRef.current?.kind === "rail-flyout") {
          handlePopoverChange(null);
        }
      }, HOVER_LEAVE_MS);
    },
    [state.orientation, state.pinned, clearFlyoutLeaveTimer, handlePopoverChange],
  );

  const handlePickSuggestion = useCallback((value: string) => {
    submitApiRef.current?.submitValue(value);
  }, []);

  const handleSetSuggestEnabled = useCallback(
    (enabled: boolean) => {
      submitApiRef.current?.focusInput();
      const base = suggestSettingsOverride ?? state.suggest ?? {
        enabled: false,
        prompted: false,
        saving: false,
        failed: false,
      };
      setSuggestSettingsOverride({ ...base, saving: true, failed: false });
      void Promise.resolve(actions.setSuggestEnabled({ surface: state.surface, enabled }))
        .then((nextSettings) => {
          setSuggestSettingsOverride({
            enabled: nextSettings ? nextSettings.enabled : enabled,
            prompted: nextSettings ? nextSettings.prompted : true,
            saving: false,
            failed: false,
          });
          const currentQuery = activePopoverRef.current?.kind === "suggestions" ? activePopoverRef.current.query : null;
          if (enabled && currentQuery && currentQuery.trim()) {
            const seq = ++suggestSeqRef.current;
            void Promise.resolve(actions.suggest({ surface: state.surface, query: currentQuery }))
              .then((res) => {
                if (seq !== suggestSeqRef.current || !res) return;
                setSuggestions(res.suggestions);
                if (res.settings !== null) setSuggestSettingsOverride(res.settings);
              })
              .catch(() => undefined);
          }
        })
        .catch(() => {
          setSuggestSettingsOverride({ ...base, saving: false, failed: true });
        });
    },
    [actions, state.surface, state.suggest, suggestSettingsOverride],
  );

  const handleAttachScreenshot = useCallback(() => {
    void Promise.resolve(actions.captureScreenshot({ surface: state.surface }))
      .then((shot) => {
        if (!shot || !shot.data) return null;
        return actions.deliverAttachment({
          surface: state.surface,
          kind: "screenshot",
          pngBase64: shot.data,
        });
      })
      .then((result) => {
        if (result?.delivered) showLocalToast("info", t("deliveredChat"));
      })
      .catch(() => {
        showLocalToast("error", t("requestFailed"));
      });
  }, [actions, state.surface, showLocalToast, t]);

  const handleChooseProfile = useCallback(
    (profile: "default" | null) => {
      const currentProfile = state.chrome?.profile ?? null;
      const openTabs = state.chrome?.tabs.length ?? 0;
      if (profile === currentProfile) return;
      if (openTabs > 0) {
        handleModalChange({ kind: "switch-profile", profile });
      } else {
        void actions.setProfile({ surface: state.surface, profile });
      }
    },
    [actions, state.surface, state.chrome?.profile, state.chrome?.tabs.length, handleModalChange],
  );

  const handleOpenImport = useCallback(() => {
    void Promise.resolve(actions.listImportSources({ surface: state.surface }))
      .then((sources) => {
        if (sources && sources.available && sources.profiles.length > 0) {
          handleModalChange({ kind: "import-chrome", sources });
        } else if (sources) {
          const messageKey =
            sources.reason === "chrome_required"
              ? "import.chromeRequired"
              : sources.reason === "no_profiles"
                ? "import.noProfiles"
                : sources.reason === "access_denied"
                  ? "import.accessDenied"
                  : "requestFailed";
          showLocalToast("error", t(messageKey));
        }
      })
      .catch(() => {
        showLocalToast("error", t("requestFailed"));
      });
  }, [actions, state.surface, handleModalChange, showLocalToast, t]);

  const activeTab = useMemo(() => activeTabOf(state), [state]);
  const horizontal = state.orientation === "horizontal";
  const viewing = state.viewOnly !== null;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);

  // Determine active surface card according to legacy bar.ts priority:
  // popover/local modal > local password prompt > local password picker > page dialog > remote cards.
  const hasInteractiveOverlay = activePopover !== null || activeModal !== null;
  const localPasswordPrompt = !hasInteractiveOverlay ? state.passwordPrompt : null;
  const localPasswordPicker =
    !hasInteractiveOverlay && !localPasswordPrompt && state.passwordPicker && state.passwordPicker.usernames.length > 0
      ? state.passwordPicker
      : null;
  const activePageDialog: PageDialogView | null =
    !hasInteractiveOverlay && !localPasswordPrompt && !localPasswordPicker && !viewLocked && activeTab
      ? (activeTab.dialog ?? previewPromptDialog)
      : null;

  const remoteControl = !hasInteractiveOverlay && !localPasswordPrompt && !localPasswordPicker && !activePageDialog && state.viewOnly?.control === true
    ? state.viewOnly
    : null;
  const remoteSelectPopup = remoteControl?.selectPopup ?? null;
  const remoteFileChooser = !remoteSelectPopup ? (remoteControl?.fileChooser ?? null) : null;
  const remotePermissionPrompt =
    !remoteSelectPopup && !remoteFileChooser ? (remoteControl?.permissionPrompts?.[0] ?? null) : null;
  const remotePasswordPrompt =
    !remoteSelectPopup && !remoteFileChooser && !remotePermissionPrompt
      ? (remoteControl?.passwordPrompt ?? null)
      : null;
  const remotePasswordPicker =
    remotePasswordPrompt?.kind === "pick" && remotePasswordPrompt.usernames.length > 0
      ? {
          id: remotePasswordPrompt.id,
          tabId: remotePasswordPrompt.tabId,
          origin: remotePasswordPrompt.origin,
          usernames: remotePasswordPrompt.usernames,
          origins: remotePasswordPrompt.origins,
        }
      : null;
  const remotePasswordSave =
    remotePasswordPrompt?.kind === "save-prompt"
      ? {
          id: remotePasswordPrompt.id,
          tabId: remotePasswordPrompt.tabId,
          mode: remotePasswordPrompt.mode,
          origin: remotePasswordPrompt.origin,
          username: remotePasswordPrompt.username,
          maskedLength: 8,
          hasPassword: true,
          canReveal: false,
        }
      : null;

  const activePasswordPicker = localPasswordPicker ?? remotePasswordPicker;
  const activePasswordSave = localPasswordPrompt ?? remotePasswordSave;

  const effectiveNotice = state.notice ?? (localToast?.kind === "error" ? localToast.text : null);
  const effectiveInfo = state.info ?? (localToast?.kind === "info" ? { text: localToast.text } : null);

  const needsPageRect =
    activeModal !== null
    || activePageDialog !== null
    || activePasswordSave !== null
    || remoteSelectPopup !== null
    || remoteFileChooser !== null
    || remotePermissionPrompt !== null
    || state.control !== null
    || effectiveNotice !== null
    || effectiveInfo !== null;

  const layoutRevision = `${state.orientation}:${state.pinned}:${state.mode}:${activePopover?.kind ?? ""}:${activeModal?.kind ?? ""}`;
  const surfaceRect = useViewportRect(chromeRootRef, activePopover?.kind === "spaces", layoutRevision);
  const stripRect = useViewportRect(
    stripRef,
    activePopover?.kind === "menu" || activePopover?.kind === "spaces",
    layoutRevision,
  );
  const urlBoxRect = useViewportRect(
    urlBoxRef,
    activePopover?.kind === "suggestions" || activePasswordPicker !== null,
    layoutRevision,
  );
  const railRect = useViewportRect(railRef, activePopover?.kind === "rail-flyout", layoutRevision);
  const pageRect = useViewportRect(pageAreaRef, needsPageRect, layoutRevision);

  const effectiveSuggestSettings = suggestSettingsOverride ?? state.suggest;
  const hostDocument = chromeRootRef.current?.ownerDocument ?? null;

  return (
    <div
      ref={handleChromeRootRef}
      className="fc-chrome"
      lang={state.lang}
      data-orientation={state.orientation}
      data-mode={state.mode}
      data-platform={state.platform}
      data-view-only={viewing ? "true" : "false"}
      data-view-locked={viewLocked ? "true" : "false"}
      data-remote-control={state.viewOnly?.control === true ? "true" : "false"}
      data-agent-locked={agentLocked ? "true" : "false"}
    >
      {horizontal ? (
        <>
          <TabStrip
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
            railRef={railRef}
            onFlyoutPointerEnter={handleFlyoutPointerEnter}
            onFlyoutPointerLeave={handleFlyoutPointerLeave}
          />
          <AddressBar
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
            stripRef={stripRef}
            urlBoxRef={urlBoxRef}
            spacesButtonRef={spacesButtonRef}
            moreButtonRef={moreButtonRef}
            suggestions={suggestions}
            selectedSuggestionIndex={selectedSuggestionIndex}
            onSelectedSuggestionChange={setSelectedSuggestionIndex}
            submitApiRef={submitApiRef}
          />
          <PageArea
            state={state}
            t={t}
            actions={actions}
            onPageAreaElement={handlePageAreaRef}
            remoteFrames={remoteFrames}
          />
        </>
      ) : (
        <>
          <AddressBar
            state={state}
            t={t}
            actions={actions}
            activePopover={activePopover}
            onPopoverChange={handlePopoverChange}
            stripRef={stripRef}
            urlBoxRef={urlBoxRef}
            spacesButtonRef={spacesButtonRef}
            moreButtonRef={moreButtonRef}
            suggestions={suggestions}
            selectedSuggestionIndex={selectedSuggestionIndex}
            onSelectedSuggestionChange={setSelectedSuggestionIndex}
            submitApiRef={submitApiRef}
          />
          <div className="fc-chrome-body">
            <TabStrip
              state={state}
              t={t}
              actions={actions}
              activePopover={activePopover}
              onPopoverChange={handlePopoverChange}
              railRef={railRef}
              onFlyoutPointerEnter={handleFlyoutPointerEnter}
              onFlyoutPointerLeave={handleFlyoutPointerLeave}
            />
            <PageArea
              state={state}
              t={t}
              actions={actions}
              onPageAreaElement={handlePageAreaRef}
              remoteFrames={remoteFrames}
            />
          </div>
        </>
      )}

      {/* ---- Popup layer overlays (Menus & Popovers) ---- */}

      {activePopover?.kind === "rail-flyout" && (
        <TabRailFlyout
          state={state}
          t={t}
          actions={actions}
          railRect={railRect}
          onPointerEnter={handleFlyoutPointerEnter}
          onPointerLeave={handleFlyoutPointerLeave}
          onContextMenu={(x, y) => {
            clearFlyoutLeaveTimer();
            handlePopoverChange({ kind: "tabs-menu", x, y });
          }}
          onClose={closePopover}
        />
      )}

      {activePopover?.kind === "tabs-menu" && (
        <TabsContextMenu
          state={state}
          t={t}
          actions={actions}
          at={{ x: activePopover.x, y: activePopover.y }}
          onClose={closePopover}
        />
      )}

      {activePopover?.kind === "spaces" && (
        <SpacesPopover
          state={state}
          t={t}
          actions={actions}
          surfaceRect={surfaceRect}
          stripRect={stripRect}
          returnFocusTo={spacesButtonRef}
          onClose={closePopover}
        />
      )}

      {activePopover?.kind === "suggestions" && (
        <SuggestionsPopover
          state={state}
          t={t}
          urlBoxRect={urlBoxRect}
          suggestions={suggestions}
          selectedIndex={selectedSuggestionIndex}
          settings={effectiveSuggestSettings}
          hostDocument={hostDocument}
          onPick={handlePickSuggestion}
          onSetSuggestEnabled={handleSetSuggestEnabled}
        />
      )}

      {activePopover?.kind === "menu" && (
        <MoreMenu
          state={state}
          t={t}
          actions={actions}
          stripRect={stripRect}
          returnFocusTo={moreButtonRef}
          onClose={closePopover}
          onAttachScreenshot={handleAttachScreenshot}
          onOpenAnnotate={() => handleModalChange({ kind: "annotate" })}
          onChooseProfile={handleChooseProfile}
          onOpenImport={handleOpenImport}
          onOpenClearProfile={() => handleModalChange({ kind: "clear-profile" })}
        />
      )}

      {/* ---- Popup layer overlays (Dialogs & Remote/Password Cards) ---- */}

      {activeModal?.kind === "switch-profile" && (
        <ProfileSwitchDialog
          state={state}
          targetProfile={activeModal.profile}
          t={t}
          actions={actions}
          pageRect={pageRect}
          returnFocusTo={moreButtonRef}
          onClose={() => handleModalChange(null)}
        />
      )}

      {activeModal?.kind === "clear-profile" && (
        <ClearProfileDialog
          state={state}
          t={t}
          actions={actions}
          pageRect={pageRect}
          returnFocusTo={moreButtonRef}
          onClose={() => handleModalChange(null)}
        />
      )}

      {activeModal?.kind === "import-chrome" && (
        <ChromeImportDialog
          state={state}
          sources={activeModal.sources}
          t={t}
          actions={actions}
          pageRect={pageRect}
          returnFocusTo={moreButtonRef}
          onClose={() => handleModalChange(null)}
        />
      )}

      {activeModal?.kind === "annotate" && (
        <AnnotateOverlay
          state={state}
          t={t}
          actions={actions}
          pageRect={pageRect}
          returnFocusTo={moreButtonRef}
          initialMarks={initialAnnotateMarks}
          initialHover={initialAnnotateHover}
          onClose={() => handleModalChange(null)}
          onDelivered={() => {
            handleModalChange(null);
            showLocalToast("info", t("deliveredChat"));
          }}
          onDeliverFailed={() => {
            showLocalToast("error", t("requestFailed"));
          }}
        />
      )}

      {activePasswordSave !== null && (
        <PasswordSaveCard
          state={state}
          prompt={activePasswordSave}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}

      {activePasswordPicker !== null && (
        <PasswordPickerPopover
          state={state}
          picker={activePasswordPicker}
          t={t}
          actions={actions}
          urlBoxRect={urlBoxRect}
          hostDocument={hostDocument}
        />
      )}

      {activePageDialog !== null && activeTab !== null && (
        <PageDialogCard
          state={state}
          tab={activeTab}
          dialog={activePageDialog}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}

      {remoteSelectPopup !== null && (
        <RemoteSelectCard
          state={state}
          popup={remoteSelectPopup}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}

      {remoteFileChooser !== null && (
        <RemoteFileChooserCard
          state={state}
          prompt={remoteFileChooser}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}

      {remotePermissionPrompt !== null && (
        <RemotePermissionCard
          state={state}
          prompt={remotePermissionPrompt}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}

      {/* ---- Popup layer overlays (Toast & Control Guard) ---- */}

      {(effectiveNotice !== null || effectiveInfo !== null) && (
        <ChromeToast
          state={state}
          actions={actions}
          noticeText={effectiveNotice}
          info={effectiveInfo}
          pageRect={pageRect}
          onDismissLocal={clearLocalToast}
        />
      )}

      {state.control !== null && (
        <ControlGuard
          state={state}
          control={state.control}
          t={t}
          actions={actions}
          pageRect={pageRect}
        />
      )}
    </div>
  );
}

export function BrowserChrome(props: BrowserChromeProps): ReactElement {
  const existingLayer = usePopupLayer();
  const [chromeRootEl, setChromeRootEl] = useState<HTMLDivElement | null>(null);

  if (props.popups !== null && existingLayer?.slot === props.popups) {
    return <BrowserChromeInner {...props} onChromeRootElement={setChromeRootEl} />;
  }

  return (
    <PopupLayerProvider slot={props.popups} screenRoot={chromeRootEl}>
      <BrowserChromeInner {...props} onChromeRootElement={setChromeRootEl} />
    </PopupLayerProvider>
  );
}
