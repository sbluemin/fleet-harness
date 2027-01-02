/**
 * All menus, popovers, dialogs, toasts, annotator, and control guard portal into the
 * contract `PopupLayerSlot` via `@fleet-console/ui/popup-layer`.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactElement,
} from "react";

import { PopupLayerProvider, usePopupLayer } from "@fleet-console/ui/popup-layer";

import type {
  ChromeBridgeClient,
  ChromeFindInPageResult,
  ChromeInfoNotice,
  ChromeSnapshot,
  ChromeSuggestion,
  ChromeSuggestSettings,
  ChromeWindowCommand,
} from "../../bridge/chrome.js";
import { AddressBar, type AddressBarSubmitHandle } from "./AddressBar.js";
import { CrossSpaceHandoffBanner } from "./CrossSpaceHandoffBanner.js";
import { FindBar, type FindBarHandle } from "./FindBar.js";
import { createChromeTranslator } from "./messages.js";
import {
  activeTabOf,
  backgroundActiveActionOf,
  computeEmulatedFrameInPage,
  deriveAddressBarOverflowLayout,
  deriveCrossSpaceHandoff,
  isAgentLocked,
  isChromeViewLocked,
  shouldAutoCollapseRail,
  spaceName,
  type PageAreaSize,
  type PendingNavigationKind,
} from "./model.js";
import { PageArea } from "./PageArea.js";
import {
  AnnotateOverlay,
  hasAnnotateDraftContent,
  type AnnotateDraft,
  type AnnotateElementInfo,
  type AnnotateMark,
} from "./popups/AnnotateOverlay.js";
import { ChromeToast } from "./popups/ChromeToast.js";
import { ControlGuard } from "./popups/ControlGuard.js";
import { useViewportRect } from "./popups/geometry.js";
import { MoreMenu } from "./popups/MoreMenu.js";
import { PageDialogCard, type PageDialogView } from "./popups/PageDialogCard.js";
import { PasswordPickerPopover, PasswordSaveCard } from "./popups/PasswordCards.js";
import { ChromePopupPoolProvider, guardPillInset } from "./popups/pool-context.js";
import { ChromeImportDialog, ClearProfileDialog, ProfileSwitchDialog } from "./popups/ProfileDialogs.js";
import { RemoteFileChooserCard, RemotePermissionCard, RemoteSelectCard } from "./popups/RemoteCards.js";
import { SpacesPopover } from "./popups/SpacesPopover.js";
import { SuggestionsPopover } from "./popups/SuggestionsPopover.js";
import { TabRailFlyout } from "./popups/TabRailFlyout.js";
import { TabsContextMenu } from "./popups/TabsContextMenu.js";
import { ViewportPanInputOverlay } from "./popups/ViewportPanInputOverlay.js";
import { TabStrip } from "./TabStrip.js";
import type { ChromePopupPool } from "../slots/popups.js";
import type {
  BrowserPresenceSurfaceLayer,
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

function sameChromeInfoNotice(
  a: ChromeInfoNotice | null,
  b: ChromeInfoNotice | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.text !== b.text) return false;
  const actA = a.action;
  const actB = b.action;
  if (actA === actB) return true;
  if (!actA || !actB) return false;
  return actA.label === actB.label && actA.defaultProfile === actB.defaultProfile;
}

export interface BrowserChromeProps {
  readonly state: ChromeSnapshot;
  readonly actions: ChromeBridgeClient;
  readonly popups: PopupLayerSlot | null;
  /** Optional 4-slot `E-chrome-split` (`view-pool`) pool for pane-bounded Chrome overlays. */
  readonly chromePool?: ChromePopupPool | null;
  readonly onPageAreaElement: (element: HTMLElement | null) => void;
  readonly remoteFrames?: RemoteFrameSource | null;
  readonly presenceLayer?: BrowserPresenceSurfaceLayer | null;
  readonly onPopoverChange?: (popover: ChromePopoverRequest | null) => void;
  readonly onModalChange?: (modal: ChromeLocalModalRequest | null) => void;
  readonly initialPopover?: ChromePopoverRequest | null;
  readonly initialModal?: ChromeLocalModalRequest | null;
  readonly initialSuggestions?: readonly ChromeSuggestion[];
  readonly previewPromptDialog?: PageDialogView | null;
  readonly initialAnnotateMarks?: readonly AnnotateMark[];
  readonly initialAnnotateHover?: AnnotateElementInfo | null;
  readonly subscribeCommand?: (listener: (command: ChromeWindowCommand) => void) => () => void;
}

interface BrowserChromeInnerProps extends BrowserChromeProps {
  readonly chromeRootEl: HTMLDivElement | null;
  readonly onChromeRootElement: (element: HTMLDivElement | null) => void;
}

function BrowserChromeInner({
  state,
  actions,
  chromePool = null,
  onPageAreaElement,
  remoteFrames,
  presenceLayer,
  onPopoverChange,
  onModalChange,
  initialPopover = null,
  initialModal = null,
  initialSuggestions,
  previewPromptDialog = null,
  initialAnnotateMarks,
  initialAnnotateHover = null,
  subscribeCommand,
  chromeRootEl,
  onChromeRootElement,
}: BrowserChromeInnerProps): ReactElement {
  const t = useMemo(() => createChromeTranslator(state.lang), [state.lang]);

  const [activePopover, setActivePopover] = useState<ChromePopoverRequest | null>(initialPopover);
  const [activeModal, setActiveModal] = useState<ChromeLocalModalRequest | null>(initialModal);
  const [suggestions, setSuggestions] = useState<readonly ChromeSuggestion[]>(initialSuggestions ?? []);
  const [selectedSuggestionIndex, setSelectedSuggestionIndex] = useState(-1);
  const [suggestSettingsOverride, setSuggestSettingsOverride] = useState<ChromeSuggestSettings | null>(null);
  const [localToast, setLocalToast] = useState<LocalToastState | null>(null);
  const [keyboardTabId, setKeyboardTabId] = useState<string | null>(null);
  const [flyoutClosing, setFlyoutClosing] = useState(false);
  const [prevFlyoutOpen, setPrevFlyoutOpen] = useState(false);
  const [closingToast, setClosingToast] = useState<{
    readonly noticeText: string | null;
    readonly info: ChromeInfoNotice | null;
  } | null>(null);
  const [lastVisibleToast, setLastVisibleToast] = useState<{
    readonly noticeText: string | null;
    readonly info: ChromeInfoNotice | null;
  } | null>(null);
  const [stripWidthPx, setStripWidthPx] = useState<number | null>(null);
  const [pageAreaSize, setPageAreaSize] = useState<PageAreaSize | null>(null);
  const [viewportPan, setViewportPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [pendingNavKind, setPendingNavKind] = useState<PendingNavigationKind | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findResult, setFindResult] = useState<ChromeFindInPageResult | null>(null);

  const chromeRootRef = useRef<HTMLDivElement | null>(null);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const urlBoxRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const pageAreaRef = useRef<HTMLElement | null>(null);
  const spacesButtonRef = useRef<HTMLButtonElement | null>(null);
  const guardPillRef = useRef<HTMLDivElement | null>(null);
  const moreButtonRef = useRef<HTMLButtonElement | null>(null);
  const submitApiRef = useRef<AddressBarSubmitHandle | null>(null);
  const findBarRef = useRef<FindBarHandle | null>(null);
  const findSeqRef = useRef(0);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const findQueryRef = useRef("");
  findQueryRef.current = findQuery;
  const hoverLeaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestSeqRef = useRef(0);
  const historyNavInFlightRef = useRef(false);
  const navSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const prevActiveTabIdRef = useRef<string | null>(state.chrome?.activeTabId ?? null);
  const stateNoticeRef = useRef<string | null>(state.notice);
  stateNoticeRef.current = state.notice;
  const annotateDraftsRef = useRef<Map<string, AnnotateDraft>>(new Map());
  const annotateSessionIdRef = useRef(0);
  const annotateOriginTabIdRef = useRef<string | null>(
    initialModal?.kind === "annotate" ? (state.chrome?.activeTabId ?? null) : null,
  );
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

  // Clear timers and navigation guard on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      historyNavInFlightRef.current = false;
      navSeqRef.current += 1;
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

  // Clear pending optimistic navigation state when the active tab changes.
  const currentActiveTabId = state.chrome?.activeTabId ?? null;
  useEffect(() => {
    if (prevActiveTabIdRef.current !== currentActiveTabId) {
      prevActiveTabIdRef.current = currentActiveTabId;
      navSeqRef.current += 1;
      historyNavInFlightRef.current = false;
      setPendingNavKind(null);
    }
  }, [currentActiveTabId]);

  const handleNavigate = useCallback(
    (url: string) => {
      const isHistoryStep = url === "back" || url === "forward";
      if (isHistoryStep && historyNavInFlightRef.current) return;
      const kind: PendingNavigationKind =
        url === "back" || url === "forward" || url === "reload" ? url : "url";
      historyNavInFlightRef.current = isHistoryStep;
      const seq = ++navSeqRef.current;
      setPendingNavKind(kind);
      void Promise.resolve(actions.navigate({ surface: state.surface, url }))
        .catch(() => undefined)
        .finally(() => {
          if (seq === navSeqRef.current) {
            historyNavInFlightRef.current = false;
            if (mountedRef.current) setPendingNavKind(null);
          }
        });
    },
    [actions, state.surface],
  );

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

  const horizontal = state.orientation === "horizontal";
  const railAutoCollapsed = shouldAutoCollapseRail(stripWidthPx, horizontal);
  const effectivePinned = state.pinned && !railAutoCollapsed;

  const handleFlyoutPointerEnter = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || horizontal || effectivePinned || !state.autoExpand) {
        return;
      }
      clearFlyoutLeaveTimer();
      if (activePopoverRef.current === null && activeModal === null) {
        handlePopoverChange({ kind: "rail-flyout" });
      }
    },
    [horizontal, effectivePinned, state.autoExpand, clearFlyoutLeaveTimer, activeModal, handlePopoverChange],
  );

  const handleFlyoutPointerLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || horizontal || effectivePinned) return;
      clearFlyoutLeaveTimer();
      hoverLeaveTimerRef.current = setTimeout(() => {
        hoverLeaveTimerRef.current = null;
        if (activePopoverRef.current?.kind === "rail-flyout") {
          handlePopoverChange(null);
        }
      }, HOVER_LEAVE_MS);
    },
    [horizontal, effectivePinned, clearFlyoutLeaveTimer, handlePopoverChange],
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

  // Prune stored annotation drafts for closed tabs.
  const openTabs = state.chrome?.tabs;
  useEffect(() => {
    const drafts = annotateDraftsRef.current;
    if (drafts.size === 0 || !openTabs) return;
    const openTabIds = new Set(openTabs.map((tab) => tab.id));
    for (const tabId of drafts.keys()) {
      if (!openTabIds.has(tabId)) {
        drafts.delete(tabId);
      }
    }
  }, [openTabs]);

  const handleAttachScreenshot = useCallback(() => {
    void Promise.resolve(actions.deliverAttachment({ surface: state.surface, kind: "screenshot", capture: true }))
      .then((result) => {
        if (!mountedRef.current) return;
        if (result?.delivered === true) {
          showLocalToast("info", t("deliveredChat"));
        } else if (!stateNoticeRef.current) {
          showLocalToast("error", t("attachFailed"));
        }
      })
      .catch(() => {
        if (!mountedRef.current || stateNoticeRef.current) return;
        showLocalToast("error", t("attachFailed"));
      });
  }, [actions, state.surface, showLocalToast, t]);

  const handleOpenAnnotate = useCallback(() => {
    annotateSessionIdRef.current += 1;
    annotateOriginTabIdRef.current = state.chrome?.activeTabId ?? null;
    handleModalChange({ kind: "annotate" });
  }, [state.chrome?.activeTabId, handleModalChange]);

  const handleAnnotateTabSwitch = useCallback(
    (sessionId: number, originTabId: string, draft: AnnotateDraft) => {
      if (annotateSessionIdRef.current !== sessionId) return;
      annotateSessionIdRef.current += 1;
      const originStillOpen = openTabs?.some((tab) => tab.id === originTabId) ?? false;
      if (originStillOpen && hasAnnotateDraftContent(draft)) {
        annotateDraftsRef.current.set(originTabId, draft);
        handleModalChange(null);
        showLocalToast("info", t("annotate.pausedOnTabSwitch"));
      } else {
        annotateDraftsRef.current.delete(originTabId);
        handleModalChange(null);
      }
    },
    [openTabs, handleModalChange, showLocalToast, t],
  );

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
                  : sources.reason === "machine_off"
                    ? "import.machineOff"
                    : "requestFailed";
          showLocalToast("error", t(messageKey));
        }
      })
      .catch(() => {
        showLocalToast("error", t("requestFailed"));
      });
  }, [actions, state.surface, handleModalChange, showLocalToast, t]);

  const activeTab = useMemo(() => activeTabOf(state), [state]);
  const viewing = state.viewOnly !== null;
  const viewLocked = isChromeViewLocked(state.viewOnly);
  const agentLocked = isAgentLocked(state);

  const runFind = useCallback(
    (text: string, options?: { readonly forward?: boolean; readonly findNext?: boolean }) => {
      const seq = ++findSeqRef.current;
      if (!text) {
        setFindResult(null);
        void Promise.resolve(actions.findInPage({ surface: state.surface, action: "stop" })).catch(() => undefined);
        return;
      }
      void Promise.resolve(
        actions.findInPage({
          surface: state.surface,
          action: "find",
          text,
          ...(options?.forward !== undefined ? { forward: options.forward } : {}),
          ...(options?.findNext !== undefined ? { findNext: options.findNext } : {}),
        }),
      )
        .then((res) => {
          if (mountedRef.current && seq === findSeqRef.current) {
            setFindResult(res ?? null);
          }
        })
        .catch(() => {
          if (mountedRef.current && seq === findSeqRef.current) {
            setFindResult(null);
          }
        });
    },
    [actions, state.surface],
  );

  const closeFindBar = useCallback(() => {
    findSeqRef.current += 1;
    setFindOpen(false);
    setFindResult(null);
    void Promise.resolve(actions.findInPage({ surface: state.surface, action: "stop" })).catch(() => undefined);
  }, [actions, state.surface]);

  const handleFindQueryChange = useCallback(
    (next: string) => {
      setFindQuery(next);
      runFind(next, { forward: true, findNext: false });
    },
    [runFind],
  );

  const handleFindStep = useCallback(
    (forward: boolean) => {
      const q = findQueryRef.current;
      if (!q) return;
      runFind(q, { forward, findNext: true });
    },
    [runFind],
  );

  // Close the find bar and clear highlights whenever the active tab/space changes or becomes locked/view-only.
  const canUseFind = !viewing && !agentLocked && activeTab !== null;
  const prevFindTabRef = useRef<string | null>(currentActiveTabId);
  const prevFindSpaceRef = useRef<string>(state.spaceId);
  useEffect(() => {
    const tabChanged = prevFindTabRef.current !== currentActiveTabId;
    const spaceChanged = prevFindSpaceRef.current !== state.spaceId;
    prevFindTabRef.current = currentActiveTabId;
    prevFindSpaceRef.current = state.spaceId;
    if (findOpenRef.current && (!canUseFind || tabChanged || spaceChanged)) {
      closeFindBar();
    }
  }, [canUseFind, currentActiveTabId, state.spaceId, closeFindBar]);

  // A create response and the active-tab snapshot can arrive in either order.
  // Only the renderer that requested this specific blank tab may take focus.
  const focusRequest = useRef(0);
  const [focusTab, setFocusTab] = useState<string | null>(null);
  useEffect(() => {
    const doc = chromeRootRef.current?.ownerDocument;
    const cancel = (): void => {
      focusRequest.current += 1;
      setFocusTab(null);
    };
    doc?.addEventListener("pointerdown", cancel, true);
    doc?.addEventListener("keydown", cancel, true);
    doc?.defaultView?.addEventListener("blur", cancel);
    return () => {
      focusRequest.current += 1;
      doc?.removeEventListener("pointerdown", cancel, true);
      doc?.removeEventListener("keydown", cancel, true);
      doc?.defaultView?.removeEventListener("blur", cancel);
    };
  }, [state.surface.connectionId, state.surface.surfaceId, state.spaceId]);

  const tabActions = useMemo<ChromeBridgeClient>(() => ({
    ...actions,
    async newTab(args) {
      const request = ++focusRequest.current;
      const id = await actions.newTab(args);
      if (id && request === focusRequest.current) setFocusTab(id);
      return id;
    },
  }), [actions]);

  useLayoutEffect(() => {
    if (!focusTab || activeTab?.id !== focusTab) return;
    setFocusTab(null);
    if (activeTab.url === "about:blank" && activeTab.spaceId === state.spaceId
      && state.chrome?.available && !viewLocked && !agentLocked) {
      submitApiRef.current?.focusInput();
    }
  }, [focusTab, activeTab, state.spaceId, state.chrome?.available, viewLocked, agentLocked]);

  useEffect(() => {
    if (!subscribeCommand) return;
    return subscribeCommand((command) => {
      if (command === "focus-address") {
        if (viewLocked || agentLocked || !state.chrome?.available) return;
        handlePopoverChange(null);
        submitApiRef.current?.focusInput();
        return;
      }
      if (command === "find-in-page") {
        if (!canUseFind) return;
        handlePopoverChange(null);
        if (findOpenRef.current) {
          findBarRef.current?.focusInput();
        } else {
          setFindOpen(true);
        }
        if (findQueryRef.current.length > 0) {
          runFind(findQueryRef.current, { forward: true, findNext: false });
        }
        return;
      }
      if (command === "find-next" || command === "find-prev") {
        if (!canUseFind || !findOpenRef.current || findQueryRef.current.length === 0) return;
        handleFindStep(command === "find-next");
        return;
      }
      if (command === "new-tab") {
        if (viewLocked || !state.chrome?.available || state.busy) return;
        handlePopoverChange(null);
        void tabActions.newTab({ surface: state.surface });
      }
    });
  }, [
    subscribeCommand,
    viewLocked,
    agentLocked,
    canUseFind,
    state.chrome?.available,
    state.busy,
    state.surface,
    handlePopoverChange,
    runFind,
    handleFindStep,
    tabActions,
  ]);

  const controlActions = useMemo<ChromeBridgeClient>(() => ({
    ...actions,
    async setControl(args) {
      const space = state.chrome?.spaces.find((item) => item.id === state.control?.spaceId);
      const scope = await actions.setControl(args);
      if (args.control === "return" && scope && space && mountedRef.current) {
        showLocalToast("info", t(scope === "tab" ? "control.returnedTab" : "control.returnedSpace", {
          name: spaceName(t, space),
        }));
      }
      return scope;
    },
  }), [actions, state.chrome, state.control, showLocalToast, t]);

  const incompleteBanner = state.incomplete && activeTab && !viewing ? (
    <div className="fc-incomplete" role="alert">
      <span>{t("page.incomplete")}</span>
      <button
        type="button"
        disabled={state.busy || agentLocked || pendingNavKind !== null || activeTab.loading}
        onClick={() => handleNavigate("reload")}
      >
        {t("page.retry")}
      </button>
    </div>
  ) : null;

  // Measure the address strip width so narrow panes/windows collapse secondary buttons into `⋮`
  // before any control can invade the native leading/trailing title-bar cutout spacers.
  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const measure = (): void => {
      const rectWidth = el.getBoundingClientRect().width;
      const measured = rectWidth > 0 ? rectWidth : el.clientWidth;
      const next = measured > 0 ? Math.round(measured) : null;
      setStripWidthPx((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    const win = el.ownerDocument.defaultView;
    win?.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      win?.removeEventListener("resize", measure);
    };
  }, [horizontal]);

  const hasBgChip = useMemo(() => backgroundActiveActionOf(state) !== null, [state]);

  const hasViewportChip = useMemo(() => {
    const vp = activeTab?.viewport ?? state.chrome?.viewport ?? null;
    return Boolean(vp && vp.width > 0 && vp.height > 0 && (vp.preset !== "responsive" || vp.setBy === "agent"));
  }, [activeTab?.viewport, state.chrome?.viewport]);

  const crossSpaceHandoff = useMemo(() => deriveCrossSpaceHandoff(state, t), [state, t]);

  const addressBarOverflow = useMemo(
    () =>
      deriveAddressBarOverflowLayout({
        stripWidthPx,
        leadingPx: horizontal ? 0 : state.leading,
        trailingPx: horizontal ? 0 : state.trailing,
        showNav: !viewLocked,
        showClose: viewing,
        showViewMark: viewing || state.machineName !== undefined,
        hasBgChip,
        hasViewportChip,
      }),
    [stripWidthPx, horizontal, state.leading, state.trailing, viewLocked, viewing, state.machineName, hasBgChip, hasViewportChip],
  );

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
  const localToastInfo = useMemo<ChromeInfoNotice | null>(
    () => (localToast?.kind === "info" ? { text: localToast.text } : null),
    [localToast],
  );
  const effectiveInfo = state.info ?? localToastInfo;

  // In view-pool mode, transition `rail` and `toast` synchronously into `.is-closing` without
  // unmounting for an intermediate render, keeping their slot views expanded until `transitionend`.
  const keyboardPreview = keyboardTabId !== null && activePopover === null && activeModal === null
    && state.chrome?.tabs.some((tab) => tab.id === keyboardTabId && tab.spaceId === state.spaceId) === true;
  const flyoutOpen = (activePopover?.kind === "rail-flyout" || keyboardPreview) && !horizontal && !effectivePinned;
  if (prevFlyoutOpen !== flyoutOpen) {
    setPrevFlyoutOpen(flyoutOpen);
    if (chromePool) {
      if (flyoutOpen) {
        if (flyoutClosing) setFlyoutClosing(false);
      } else if (!horizontal && !effectivePinned) {
        if (!flyoutClosing) setFlyoutClosing(true);
      } else if (flyoutClosing) {
        setFlyoutClosing(false);
      }
    } else if (flyoutClosing) {
      setFlyoutClosing(false);
    }
  } else if (flyoutClosing && (!chromePool || horizontal || effectivePinned)) {
    setFlyoutClosing(false);
  }

  const toastVisible = effectiveNotice !== null || effectiveInfo !== null;
  const currentToastPayload = toastVisible
    ? { noticeText: effectiveNotice, info: effectiveInfo }
    : null;
  if (
    currentToastPayload?.noticeText !== lastVisibleToast?.noticeText
    || !sameChromeInfoNotice(currentToastPayload?.info ?? null, lastVisibleToast?.info ?? null)
  ) {
    if (currentToastPayload !== null) {
      setLastVisibleToast(currentToastPayload);
      if (closingToast !== null) setClosingToast(null);
    } else {
      const exiting = lastVisibleToast;
      setLastVisibleToast(null);
      if (chromePool && exiting !== null) {
        setClosingToast(exiting);
      } else if (closingToast !== null) {
        setClosingToast(null);
      }
    }
  } else if (!chromePool && closingToast !== null) {
    setClosingToast(null);
  }

  const flyoutRendered = flyoutOpen || (chromePool !== null && flyoutClosing && !horizontal && !state.pinned);
  const toastRendered = toastVisible || (chromePool !== null && closingToast !== null);

  const effectiveViewport = activeTab?.viewport ?? state.chrome?.viewport ?? null;
  const needsViewportPanOverlay =
    state.viewOnly === null
    && !hasInteractiveOverlay
    && activePasswordSave === null
    && activePasswordPicker === null
    && activePageDialog === null
    && !agentLocked
    && effectiveViewport !== null
    && effectiveViewport.preset !== "responsive"
    && effectiveViewport.displayScale === "actual"
    && (viewportPan.x > 0 || viewportPan.y > 0);

  const hasAnyPoolOverlay =
    activePopover !== null
    || activeModal !== null
    || activePasswordSave !== null
    || activePasswordPicker !== null
    || activePageDialog !== null
    || remoteSelectPopup !== null
    || remoteFileChooser !== null
    || remotePermissionPrompt !== null
    || toastRendered
    || flyoutRendered
    || state.control !== null
    || needsViewportPanOverlay;

  const needsPageRect =
    activeModal !== null
    || activePageDialog !== null
    || activePasswordSave !== null
    || remoteSelectPopup !== null
    || remoteFileChooser !== null
    || remotePermissionPrompt !== null
    || state.control !== null
    || toastRendered
    || needsViewportPanOverlay;

  const layoutRevision = [
    state.orientation,
    state.pinned,
    state.mode,
    activePopover?.kind ?? "",
    activeModal?.kind ?? "",
    activePasswordSave?.id ?? "",
    activePasswordPicker ? "pw-pick" : "",
    activePageDialog ? "dlg" : "",
    remoteSelectPopup ? "rsel" : "",
    remoteFileChooser ? "rfile" : "",
    remotePermissionPrompt ? "rperm" : "",
    state.control?.holder ?? "",
    state.control?.targetScope ?? "",
    state.control?.targetTabId ?? "",
    crossSpaceHandoff?.spaceId ?? "",
    findOpen && canUseFind ? "find" : "",
    incompleteBanner ? "incomplete" : "",
    toastRendered ? "toast" : "",
    flyoutRendered ? "flyout" : "",
    needsViewportPanOverlay ? `pan:${viewportPan.x},${viewportPan.y}` : "",
  ].join(":");

  const surfaceRect = useViewportRect(
    chromeRootRef,
    activePopover?.kind === "spaces"
      || (chromePool !== null && hasAnyPoolOverlay),
    layoutRevision,
  );
  const stripRect = useViewportRect(
    stripRef,
    activePopover?.kind === "menu"
      || activePopover?.kind === "spaces"
      || (chromePool !== null && hasAnyPoolOverlay),
    layoutRevision,
  );
  const urlBoxRect = useViewportRect(
    urlBoxRef,
    activePopover?.kind === "suggestions" || activePasswordPicker !== null,
    layoutRevision,
  );
  const railRect = useViewportRect(
    railRef,
    flyoutRendered || activePopover?.kind === "suggestions",
    layoutRevision,
  );
  const pageRect = useViewportRect(pageAreaRef, needsPageRect, layoutRevision);
  const showGuard = state.control !== null && activePopover?.kind !== "spaces";
  const guardPill = useViewportRect(guardPillRef, showGuard && activeModal?.kind === "annotate", layoutRevision);

  const effectiveSuggestSettings = suggestSettingsOverride ?? state.suggest;
  const hostDocument = (chromeRootEl ?? chromeRootRef.current)?.ownerDocument ?? null;

  const tabStrip = (
    <TabStrip
      state={state}
      t={t}
      actions={tabActions}
      activePopover={activePopover}
      onPopoverChange={handlePopoverChange}
      railRef={railRef}
      {...(horizontal ? {} : { autoCollapsed: railAutoCollapsed, onKeyboardFocus: setKeyboardTabId })}
      onFlyoutPointerEnter={handleFlyoutPointerEnter}
      onFlyoutPointerLeave={handleFlyoutPointerLeave}
    />
  );

  const addressBar = (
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
      overflow={addressBarOverflow}
      pageAreaSize={pageAreaSize}
      pendingNavKind={pendingNavKind}
      onNavigate={handleNavigate}
    />
  );

  const findBar = findOpen && canUseFind ? (
    <FindBar
      query={findQuery}
      result={findResult}
      t={t}
      handleRef={findBarRef}
      onQueryChange={handleFindQueryChange}
      onStep={handleFindStep}
      onClose={closeFindBar}
    />
  ) : null;

  const handoffBanner = crossSpaceHandoff && (
    <CrossSpaceHandoffBanner
      state={state}
      handoff={crossSpaceHandoff}
      t={t}
      actions={actions}
      onOpenSpaces={() => handlePopoverChange({ kind: "spaces" })}
    />
  );

  const pageArea = (
    <PageArea
      state={state}
      t={t}
      actions={actions}
      onPageAreaElement={handlePageAreaRef}
      onOuterSizeChange={setPageAreaSize}
      onPanChange={setViewportPan}
      remoteFrames={remoteFrames}
      presenceLayer={presenceLayer}
    />
  );

  return (
    <ChromePopupPoolProvider
      pool={chromePool}
      hostDocument={hostDocument}
      screenRoot={chromeRootEl ?? chromeRootRef.current}
      hostRect={surfaceRect}
      stripRect={stripRect}
      pageRect={pageRect}
      railRect={railRect}
    >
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
          {tabStrip}
          {addressBar}
          {findBar}
          {incompleteBanner}
          {handoffBanner}
          {pageArea}
        </>
      ) : (
        <>
          {addressBar}
          {findBar}
          {incompleteBanner}
          {handoffBanner}
          <div className="fc-chrome-body">
            {tabStrip}
            {pageArea}
          </div>
        </>
      )}

      {/* ---- Popup layer overlays (Menus & Popovers) ---- */}

      {flyoutRendered && (
        <TabRailFlyout
          keyboardTabId={keyboardTabId}
          autoCollapsed={railAutoCollapsed}
          state={state}
          t={t}
          actions={tabActions}
          railRect={railRect}
          closing={!flyoutOpen && flyoutClosing}
          onCollapseComplete={() => setFlyoutClosing(false)}
          onPointerEnter={handleFlyoutPointerEnter}
          onPointerLeave={handleFlyoutPointerLeave}
          onContextMenu={(x, y, tabId) => {
            clearFlyoutLeaveTimer();
            setFlyoutClosing(false);
            handlePopoverChange({ kind: "tabs-menu", x, y, ...(tabId ? { tabId } : {}) });
          }}
          onClose={() => {
            setKeyboardTabId(null);
            closePopover();
          }}
        />
      )}

      {activePopover?.kind === "tabs-menu" && (
        <TabsContextMenu
          state={state}
          t={t}
          actions={tabActions}
          at={{ x: activePopover.x, y: activePopover.y }}
          tabId={activePopover.tabId}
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
          returnFocusTo={addressBarOverflow.collapseSpaces ? moreButtonRef : spacesButtonRef}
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
          overflow={addressBarOverflow}
          pageAreaSize={pageAreaSize}
          pendingNavKind={pendingNavKind}
          onNavigate={handleNavigate}
          onClose={closePopover}
          onOpenSpaces={() => handlePopoverChange({ kind: "spaces" })}
          onAttachScreenshot={handleAttachScreenshot}
          onOpenAnnotate={handleOpenAnnotate}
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

      {activeModal?.kind === "annotate" && (() => {
        const sessionId = annotateSessionIdRef.current;
        const sessionTabId = annotateOriginTabIdRef.current;
        return (
          <AnnotateOverlay
            state={state}
            t={t}
            actions={actions}
            pageRect={pageRect}
            viewportPan={viewportPan}
            returnFocusTo={moreButtonRef}
            guardInset={showGuard ? guardPillInset(guardPill?.height) : 0}
            originTabId={sessionTabId}
            initialDraft={
              sessionTabId !== null
                ? (annotateDraftsRef.current.get(sessionTabId) ?? null)
                : null
            }
            initialMarks={initialAnnotateMarks}
            initialHover={initialAnnotateHover}
            onClear={() => {
              if (annotateSessionIdRef.current !== sessionId) return;
              if (sessionTabId !== null) {
                annotateDraftsRef.current.delete(sessionTabId);
              }
            }}
            onTabSwitch={(originTabId, draft) => handleAnnotateTabSwitch(sessionId, originTabId, draft)}
            onTabMismatch={() => {
              if (annotateSessionIdRef.current !== sessionId) return;
              showLocalToast("error", t("annotate.tabChanged"));
            }}
            onClose={() => {
              if (annotateSessionIdRef.current !== sessionId) return;
              annotateSessionIdRef.current += 1;
              if (sessionTabId !== null) {
                annotateDraftsRef.current.delete(sessionTabId);
              }
              handleModalChange(null);
            }}
            onDelivered={() => {
              if (sessionTabId !== null) {
                annotateDraftsRef.current.delete(sessionTabId);
              }
              if (annotateSessionIdRef.current !== sessionId) return;
              annotateSessionIdRef.current += 1;
              handleModalChange(null);
              showLocalToast("info", t("deliveredChat"));
            }}
            onDeliverFailed={() => {
              if (annotateSessionIdRef.current !== sessionId) return;
              if (!stateNoticeRef.current) {
                showLocalToast("error", t("attachFailed"));
              }
            }}
          />
        );
      })()}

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

      {toastRendered && (
        <ChromeToast
          state={state}
          actions={actions}
          noticeText={toastVisible ? effectiveNotice : (closingToast?.noticeText ?? null)}
          info={toastVisible ? effectiveInfo : (closingToast?.info ?? null)}
          pageRect={pageRect}
          closing={!toastVisible && closingToast !== null}
          onCollapseComplete={() => setClosingToast(null)}
          onDismissLocal={clearLocalToast}
        />
      )}

      {showGuard && (
        <ControlGuard
          pillRef={guardPillRef}
          state={state}
          control={state.control}
          t={t}
          actions={controlActions}
          pageRect={pageRect}
          viewportPan={viewportPan}
        />
      )}

      {needsViewportPanOverlay && pageRect !== null && pageRect.width > 0 && pageRect.height > 0 && effectiveViewport !== null && (() => {
        const frame = computeEmulatedFrameInPage(
          pageRect.width,
          pageRect.height,
          effectiveViewport,
          state.zoom,
          viewportPan,
        );
        if (frame.width < 1 || frame.height < 1) return null;
        return (
          <ViewportPanInputOverlay
            state={state}
            actions={actions}
            frameRect={{
              x: Math.round(pageRect.x + frame.offsetX),
              y: Math.round(pageRect.y + frame.offsetY),
              width: Math.round(frame.width),
              height: Math.round(frame.height),
            }}
            viewportWidth={effectiveViewport.width}
            viewportHeight={effectiveViewport.height}
            panX={viewportPan.x}
            panY={viewportPan.y}
          />
        );
      })()}
    </div>
    </ChromePopupPoolProvider>
  );
}

export function BrowserChrome(props: BrowserChromeProps): ReactElement {
  const existingLayer = usePopupLayer();
  const [chromeRootEl, setChromeRootEl] = useState<HTMLDivElement | null>(null);

  if (props.popups !== null && existingLayer?.slot === props.popups) {
    return (
      <BrowserChromeInner
        {...props}
        chromeRootEl={chromeRootEl}
        onChromeRootElement={setChromeRootEl}
      />
    );
  }

  return (
    <PopupLayerProvider slot={props.popups} screenRoot={chromeRootEl}>
      <BrowserChromeInner
        {...props}
        chromeRootEl={chromeRootEl}
        onChromeRootElement={setChromeRootEl}
      />
    </PopupLayerProvider>
  );
}
