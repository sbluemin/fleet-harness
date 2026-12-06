import {
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { bindConsoleAreaElement, bindConsoleAreaPopupRoot } from "@fleet-console/ui/console-area";
import { setPopupLayerFallbackWarning } from "@fleet-console/ui/popup-layer";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";

import "../styles/theme.css";
import "../styles/layout.css";
import "../styles/components.css";
import "../../../../features/commodore/client/commodore.css";
import "../../../../features/objectives/client/objectives.css";
import "./companion-chat.css";

import type { DeviceStorage, ScreenHandle, ScreenSlots, ServerEventStream } from "../../../../slots/index.js";
import { installCommodoreBoard, readTheater, subscribeObjective } from "../../../../features/commodore/client/board.js";
import { CommodoreAvatar } from "../../../../features/commodore/client/commodore-avatar.js";
import { errorWord } from "../../../../features/commodore/client/commodore-chat.js";
import { CommodoreChatPane } from "../../../../features/commodore/client/commodore-chat-pane.js";
import { focusCommodoreComposer } from "../../../../features/commodore/client/commodore-composer-bridge.js";
import {
  installCommodoreList,
  readCommodoreList,
  refreshCommodoreList,
  subscribeCommodoreList,
  waitForInflightCommodoreListRefresh,
} from "../../../../features/commodore/client/commodore-list.js";
import {
  commodoreBoardOf,
  commodoreRevision,
  installCommodoreState,
  loadCommodore,
  loadTranscript,
  noteCommodoreLanguage,
  openAsks,
  readCommodore,
  subscribeCommodore,
  transcriptNeeded,
  useCommodore,
} from "../../../../features/commodore/client/commodore-state.js";
import type { CommodoreClientDeps } from "../../../../features/commodore/client/deps.js";
import { getT as getCommodoreT } from "../../../../features/commodore/client/i18n/index.js";
import type { CommodoreClientHost, CommodoreClientSnapshot } from "../../../../features/commodore/shared/contracts/client.js";
import {
  commodoreBoard as objectivesCommodoreBoard,
  installCommodoreHost,
} from "../../../../features/objectives/client/board-commodore.js";
import type { ObjectivesClientDeps } from "../../../../features/objectives/client/deps.js";
import { ObjectiveLinkOpenProvider } from "../../../../features/objectives/client/link-text.js";
import { installObjectiveState } from "../../../../features/objectives/client/objectives-state.js";
import type { CommodoreBoardClient } from "../../../../features/objectives/shared/commodore-board-client.js";
import {
  formatCommodoreStatusLabel,
  resolveCommodoreStatus,
} from "../../../../features/the-world/shared/commodore-status-projection.js";
import {
  AgentChatTranscript,
  AgentConversation,
  AgentDecisionCard,
  AgentLedger,
} from "../../../../features/execution/client/agent/index.js";
import {
  closeConversationSurface,
  getConversationSurface,
  openConversationSurface,
  subscribeConversationSurface,
} from "../../../../features/workspace/client/conversation/conversation-surface-store.js";
import { bindConsoleRouteBase } from "../integration/console-location.js";
import { createClientCapabilities } from "../integration/http-capabilities.js";
import { ScreenPopupLayerProvider } from "../integration/screen-popup-layer.js";
import { setActiveTheme } from "../integration/store.js";
import { bindViewModeLayoutPolicy } from "../integration/view-mode-store.js";
import { createLayoutPolicyStore } from "../runtime/layout-policy.js";
import { ScreenRuntimeProvider, useActiveServerStore, useSlotValue } from "../runtime/screen-context.js";
import { bindScreenRuntimeHost } from "../runtime/screen-runtime.js";
import { createScreenStorage } from "../runtime/screen-storage.js";
import { bindActiveServerController, createActiveServerController } from "../runtime/server-bucket.js";
import { createServerStoreRegistry, type ServerStore } from "../runtime/server-store.js";

export type CompanionChatTheme = "dark" | "light";
export type CompanionChatLocale = "en" | "ko";

export interface CompanionChatAnchor {
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
}

export interface CompanionChatTarget {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly displayLabel?: string | null;
  readonly anchor?: CompanionChatAnchor | null;
}

export interface CompanionChatOptions {
  readonly initialTarget: CompanionChatTarget;
  readonly initialTheme?: CompanionChatTheme;
  readonly initialLocale?: string;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null) => void) | null;
  readonly onSelectCommodore?: ((commodoreId: string, displayLabel: string | null) => void) | null;
}

export interface CompanionChatHandle extends ScreenHandle {
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
}

interface CompanionUiSnapshot {
  readonly open: boolean;
  readonly commodoreId: string | null;
  readonly displayLabel: string | null;
  readonly selectionNonce: number;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
}

interface CompanionUiStore {
  get(): CompanionUiSnapshot;
  subscribe(listener: () => void): () => void;
  setTarget(next: CompanionChatTarget): void;
  setTheme(theme: CompanionChatTheme): void;
  setLocale(locale: string): void;
  setConnection(next: "connecting" | "live" | "offline"): void;
}

const COMMODORE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function normalizeLocale(raw: string | undefined): CompanionChatLocale {
  return typeof raw === "string" && raw.toLowerCase().startsWith("ko") ? "ko" : "en";
}

function normalizeCommodoreId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return COMMODORE_UUID_RE.test(trimmed) ? trimmed : null;
}

function normalizeDisplayLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function createCompanionUiStore(initial: {
  readonly target: CompanionChatTarget;
  readonly theme: CompanionChatTheme;
  readonly locale: CompanionChatLocale;
}): CompanionUiStore {
  const initialId = normalizeCommodoreId(initial.target.commodoreId);
  let snapshot: CompanionUiSnapshot = {
    open: initial.target.open && initialId !== null,
    commodoreId: initialId,
    displayLabel: normalizeDisplayLabel(initial.target.displayLabel),
    selectionNonce: initial.target.open && initialId !== null ? 1 : 0,
    theme: initial.theme,
    locale: initial.locale,
    connection: "connecting",
  };
  const listeners = new Set<() => void>();
  const emit = (): void => {
    for (const listener of [...listeners]) listener();
  };

  return {
    get: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setTarget(next) {
      const nextId = normalizeCommodoreId(next.commodoreId);
      const nextOpen = next.open && nextId !== null;
      const nextLabel = normalizeDisplayLabel(next.displayLabel);
      // Every open selection bumps selectionNonce so re-clicking the same commodore still focuses the composer.
      const nextNonce = nextOpen ? snapshot.selectionNonce + 1 : snapshot.selectionNonce;
      if (
        snapshot.open === nextOpen
        && snapshot.commodoreId === nextId
        && snapshot.displayLabel === nextLabel
        && snapshot.selectionNonce === nextNonce
      ) {
        return;
      }
      snapshot = {
        ...snapshot,
        open: nextOpen,
        commodoreId: nextId,
        displayLabel: nextLabel,
        selectionNonce: nextNonce,
      };
      emit();
    },
    setTheme(theme) {
      if (snapshot.theme === theme) return;
      snapshot = { ...snapshot, theme };
      emit();
    },
    setLocale(locale) {
      const normalized = normalizeLocale(locale);
      if (snapshot.locale === normalized) return;
      snapshot = { ...snapshot, locale: normalized };
      emit();
    },
    setConnection(connection) {
      if (snapshot.connection === connection) return;
      snapshot = { ...snapshot, connection };
      emit();
    },
  };
}

interface CompanionSseHub {
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
  onReconnect(listener: () => void): () => void;
  connect(store: ServerStore | null): void;
  dispose(): void;
}

/**
 * Lightweight SSE consumer bound strictly to the home server's existing `/api/v1/objectives/events`
 * stream. Delivers `commodore` channel frames and theater-change list refreshes directly to
 * `installCommodoreList` / `installCommodoreState` without polling unrelated main-window resources.
 */
function createCompanionSseHub(
  onConnectionState: (state: "connecting" | "live" | "offline") => void,
): CompanionSseHub {
  const channelListeners = new Map<string, Set<(payload: unknown) => void>>();
  const reconnectListeners = new Set<() => void>();
  let activeStore: ServerStore | null = null;
  let activeStream: ServerEventStream | null = null;
  let streamCleanups: Array<() => void> = [];
  let statusCleanup: (() => void) | null = null;
  let hasOpenedOnce = false;
  let needsReconnectNotify = false;
  let disposed = false;

  const attachedChannels = new Set<string>();

  const attachChannel = (channel: string): void => {
    if (!activeStream || attachedChannels.has(channel)) return;
    attachedChannels.add(channel);
    const stream = activeStream;
    const off = stream.on(channel, (rawData) => {
      if (disposed || activeStream !== stream) return;
      let payload: unknown;
      try {
        payload = JSON.parse(rawData);
      } catch {
        return;
      }
      for (const listener of [...(channelListeners.get(channel) ?? [])]) {
        try {
          listener(payload);
        } catch {
          /* isolate individual channel listener errors */
        }
      }
    });
    streamCleanups.push(off);
  };

  const closeStream = (): void => {
    for (const cleanup of streamCleanups) {
      try { cleanup(); } catch { /* ignore */ }
    }
    streamCleanups = [];
    attachedChannels.clear();
    if (activeStream) {
      try { activeStream.close(); } catch { /* ignore */ }
      activeStream = null;
    }
  };

  const openStreamFor = (store: ServerStore): void => {
    if (disposed || activeStore !== store || activeStream !== null) return;
    const connStatus = store.connection.status.get();
    if (connStatus !== "open" && connStatus !== "reconnecting") return;

    const stream = store.events("/api/v1/objectives/events");
    activeStream = stream;
    for (const channel of channelListeners.keys()) {
      attachChannel(channel);
    }

    for (const ev of ["registered", "forgotten", "restored", "updated"] as const) {
      streamCleanups.push(
        stream.on(`theater:${ev}`, () => {
          if (disposed || activeStore !== store) return;
          void refreshCommodoreList(store).catch(() => undefined);
        }),
      );
    }

    const syncStreamState = (): void => {
      if (disposed || activeStream !== stream) return;
      const state = stream.state.get();
      if (state === "open") {
        onConnectionState("live");
        if (needsReconnectNotify) {
          needsReconnectNotify = false;
          for (const listener of [...reconnectListeners]) {
            try { listener(); } catch { /* ignore */ }
          }
        }
        hasOpenedOnce = true;
        return;
      }
      if (state === "connecting") {
        if (hasOpenedOnce) needsReconnectNotify = true;
        onConnectionState("connecting");
        return;
      }
      if (hasOpenedOnce) needsReconnectNotify = true;
      onConnectionState("offline");
    };

    streamCleanups.push(stream.state.subscribe(syncStreamState));
    syncStreamState();
  };

  return {
    subscribe(channel, listener) {
      let set = channelListeners.get(channel);
      if (!set) {
        set = new Set();
        channelListeners.set(channel, set);
      }
      set.add(listener);
      attachChannel(channel);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) channelListeners.delete(channel);
      };
    },
    onReconnect(listener) {
      reconnectListeners.add(listener);
      return () => { reconnectListeners.delete(listener); };
    },
    connect(store) {
      if (disposed || store === activeStore) return;
      statusCleanup?.();
      statusCleanup = null;
      closeStream();
      activeStore = store;
      hasOpenedOnce = false;
      needsReconnectNotify = false;
      if (!store) {
        onConnectionState("offline");
        return;
      }
      const handleStatus = (): void => {
        if (disposed || activeStore !== store) return;
        const status = store.connection.status.get();
        if (status === "open" || status === "reconnecting") {
          openStreamFor(store);
          if (status === "open") {
            void refreshCommodoreList(store).catch(() => undefined);
          }
        } else {
          if (hasOpenedOnce) needsReconnectNotify = true;
          closeStream();
          onConnectionState(status === "connecting" ? "connecting" : "offline");
        }
      };
      statusCleanup = store.subscribeStatus(() => handleStatus());
      handleStatus();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      statusCleanup?.();
      statusCleanup = null;
      closeStream();
      activeStore = null;
      channelListeners.clear();
      reconnectListeners.clear();
    },
  };
}

function blurFocusedElement(container: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return;
  if (container === null || container.contains(active)) {
    active.blur();
  }
}

function focusComposerElement(commodoreId: string, container: HTMLElement | null): boolean {
  if (focusCommodoreComposer(commodoreId)) return true;
  const editable = container?.querySelector<HTMLElement>('.objectives-commodore-composer-input[contenteditable="true"], textarea, input[type="text"]');
  if (editable && !editable.hasAttribute("disabled")) {
    editable.focus({ preventScroll: true });
    return true;
  }
  return false;
}

function hasOpenPopupInside(popupRoot: HTMLElement | null): boolean {
  if (!popupRoot) return false;
  return popupRoot.childElementCount > 0;
}

function applyCompanionChatTheme(theme: CompanionChatTheme, locale: CompanionChatLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    document.documentElement.dataset.viewMode = "desktop";
    document.documentElement.lang = locale;
  }
  setActiveTheme(theme);
  noteCommodoreLanguage(locale);
}

function parseExternalHttpUrl(rawHref: string | null | undefined): string | null {
  if (typeof rawHref !== "string" || rawHref.trim().length === 0) return null;
  try {
    const parsed = new URL(rawHref, typeof window !== "undefined" ? window.location.href : "https://localhost/");
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function companionStrings(locale: CompanionChatLocale) {
  if (locale === "ko") {
    return {
      closeLabel: "대화 닫기",
      openConsoleLabel: "콘솔 열기",
      switchCommodoreLabel: "사령관 전환",
      otherAttentionLabel: (count: number) => `확인 대기 사령관 ${count}명`,
      waitingTitle: "사령관을 선택하세요",
      waitingBody: "바탕화면의 3D 사령관을 클릭하면 이 창에서 바로 대화할 수 있습니다.",
      connectingTitle: "로컬 Fleet Console에 연결하는 중…",
      connectingBody: "연결이 열리면 선택한 사령관과의 대화가 자동으로 이어집니다.",
      disconnectedTitle: "로컬 Fleet Console 연결이 닫혀 있습니다",
      disconnectedBody: "다시 연결하거나 메인 창을 열어 상태를 확인하세요.",
      reconnectLabel: "다시 연결",
      statusConnecting: "연결 중…",
      statusOffline: "오프라인",
      statusWorking: "응답 중…",
      statusReady: "대화 가능",
      chatRegionLabel: "컴패니언 사령관 채팅",
    } as const;
  }
  return {
    closeLabel: "Close chat",
    openConsoleLabel: "Open Console",
    switchCommodoreLabel: "Switch Commodore",
    otherAttentionLabel: (count: number) => `${count} other Commodore${count === 1 ? "" : "s"} needing attention`,
    waitingTitle: "Select a Commodore",
    waitingBody: "Click a 3D Commodore on your desktop to chat here.",
    connectingTitle: "Connecting to local Fleet Console…",
    connectingBody: "Your conversation with the selected Commodore will resume once connected.",
    disconnectedTitle: "Local Fleet Console connection is closed",
    disconnectedBody: "Reconnect or open the main window to check its status.",
    reconnectLabel: "Reconnect",
    statusConnecting: "Connecting…",
    statusOffline: "Offline",
    statusWorking: "Working…",
    statusReady: "Ready",
    chatRegionLabel: "Companion Commodore chat",
  } as const;
}

interface SwitcherCommodoreItem {
  readonly commodoreId: string;
  readonly label: string;
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly needsAttention: boolean;
}

function useSwitcherRosterRevision(): number {
  const revRef = useRef(0);
  const subscribe = useCallback((onStoreChange: () => void) => {
    const bump = (): void => {
      revRef.current += 1;
      onStoreChange();
    };
    const offList = subscribeCommodoreList(bump);
    const offState = subscribeCommodore(bump);
    const offBoard = subscribeObjective(bump);
    return () => {
      offList();
      offState();
      offBoard();
    };
  }, []);
  return useSyncExternalStore(subscribe, () => revRef.current, () => revRef.current);
}

function buildSwitcherItems(locale: CompanionChatLocale): readonly SwitcherCommodoreItem[] {
  const t = getCommodoreT(locale);
  const list = readCommodoreList();
  const items: SwitcherCommodoreItem[] = list.map((row) => {
    const view = readCommodore(row.commodoreId).view;
    const run = view?.run ?? row.run;
    const openAsksCount = openAsks(row.commodoreId).length;
    const board = readTheater(row.commodoreId);
    const hasObjectiveAttention = board.objectives.some(
      (obj) => !obj.removed && (obj.inboxHolds.length > 0 || (!obj.done && (obj.awaitingReview || obj.awaitingHandoff))),
    );
    const hasActiveObjective = board.objectives.some((obj) => obj.running);
    const resolved = resolveCommodoreStatus({
      run,
      openAsksCount,
      hasActiveObjective,
      hasObjectiveAttention,
    });
    let statusText = formatCommodoreStatusLabel(resolved, locale);
    let statusTone: "idle" | "live" | "warn" | "error" = "idle";
    if (resolved.kind === "decision") {
      statusTone = "warn";
    } else if (resolved.kind === "running") {
      statusTone = "live";
    } else if (resolved.kind === "error") {
      statusText = run?.reason ? errorWord(t, run.reason) : statusText;
      statusTone = resolved.isRetrying ? "warn" : "error";
    }
    const label = view?.state.alias?.trim() || row.alias?.trim() || row.label?.trim() || row.commodoreId;
    return {
      commodoreId: row.commodoreId,
      label,
      statusText,
      statusTone,
      mongleState: resolved.mongleState,
      needsAttention: resolved.needsAttention,
    };
  });
  // Prioritize commodores needing attention at the top while preserving original order within each group.
  const attention: SwitcherCommodoreItem[] = [];
  const normal: SwitcherCommodoreItem[] = [];
  for (const item of items) {
    if (item.needsAttention) attention.push(item);
    else normal.push(item);
  }
  return [...attention, ...normal];
}

function CompanionCommodoreSwitcher({
  commodoreId,
  title,
  mongleState,
  statusText,
  statusTone,
  locale,
  onSelectCommodore,
}: {
  readonly commodoreId: string;
  readonly title: string;
  readonly mongleState: ReturnType<typeof resolveCommodoreStatus>["mongleState"];
  readonly statusText: string;
  readonly statusTone: "idle" | "live" | "warn" | "error";
  readonly locale: CompanionChatLocale;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  useSwitcherRosterRevision();
  const strings = companionStrings(locale);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const items = buildSwitcherItems(locale);
  const canSwitch = items.length > 1;
  const otherAttentionCount = items.filter(
    (item) => item.commodoreId !== commodoreId && item.needsAttention,
  ).length;

  useEffect(() => {
    setOpen(false);
  }, [commodoreId]);

  useEffect(() => {
    if (!open || typeof document === "undefined" || typeof window === "undefined") return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  if (!canSwitch) {
    return (
      <div className="companion-chat-identity">
        <CommodoreAvatar
          commodoreId={commodoreId}
          state={mongleState}
          size={24}
          label={title}
          decorative
          figure
        />
        <div className="companion-chat-titles">
          <h1 className="companion-chat-name" data-companion-chat-title="">{title}</h1>
          <p className="companion-chat-status" data-tone={statusTone}>{statusText}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="companion-chat-identity companion-chat-switcher">
      <button
        ref={triggerRef}
        type="button"
        className="companion-chat-switcher-trigger"
        data-companion-switcher-trigger="true"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={strings.switchCommodoreLabel}
        onClick={() => setOpen((prev) => !prev)}
      >
        <CommodoreAvatar
          commodoreId={commodoreId}
          state={mongleState}
          size={24}
          label={title}
          decorative
          figure
        />
        <div className="companion-chat-titles">
          <div className="companion-chat-name-row">
            <h1 className="companion-chat-name" data-companion-chat-title="">{title}</h1>
            <svg
              className="companion-chat-switcher-caret"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M4.25 6.25L8 10L11.75 6.25"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {otherAttentionCount > 0 ? (
              <span
                className="companion-chat-attention-dot"
                data-companion-switcher-attention="true"
                aria-label={strings.otherAttentionLabel(otherAttentionCount)}
                title={strings.otherAttentionLabel(otherAttentionCount)}
              />
            ) : null}
          </div>
          <p className="companion-chat-status" data-tone={statusTone}>{statusText}</p>
        </div>
      </button>
      {open ? (
        <div
          className="companion-chat-switcher-menu"
          role="listbox"
          aria-label={strings.switchCommodoreLabel}
          data-companion-switcher-menu="true"
        >
          {items.map((item) => {
            const isCurrent = item.commodoreId === commodoreId;
            return (
              <button
                key={item.commodoreId}
                type="button"
                role="option"
                aria-selected={isCurrent}
                className={`companion-chat-switcher-item${isCurrent ? " is-current" : ""}${item.needsAttention ? " is-attention" : ""}`}
                data-companion-switcher-item={item.commodoreId}
                data-needs-attention={item.needsAttention ? "true" : "false"}
                onClick={() => {
                  setOpen(false);
                  if (!isCurrent) {
                    onSelectCommodore(item.commodoreId, item.label);
                  }
                }}
              >
                <CommodoreAvatar
                  commodoreId={item.commodoreId}
                  state={item.mongleState}
                  size={20}
                  label={item.label}
                  decorative
                  figure
                />
                <span className="companion-chat-switcher-item-text">
                  <span className="companion-chat-switcher-item-name">{item.label}</span>
                  <span className="companion-chat-switcher-item-status" data-tone={item.statusTone}>
                    {item.statusText}
                  </span>
                </span>
                {item.needsAttention ? (
                  <span className="companion-chat-attention-dot" aria-hidden="true" />
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function CompanionCommodoreConversation({
  commodoreId,
  displayLabel,
  selectionNonce,
  locale,
  connection,
  serverStatus,
  containerRef,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly commodoreId: string;
  readonly displayLabel: string | null;
  readonly selectionNonce: number;
  readonly locale: CompanionChatLocale;
  readonly connection: "connecting" | "live" | "offline";
  readonly serverStatus: string;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  const t = getCommodoreT(locale);
  const strings = companionStrings(locale);
  const { view } = useCommodore(commodoreId);
  const hasView = view !== null;

  useEffect(() => {
    if (serverStatus !== "open" && serverStatus !== "reconnecting") return;
    void loadCommodore(commodoreId, !hasView);
    if (transcriptNeeded(commodoreId)) {
      void loadTranscript(commodoreId);
    }
  }, [commodoreId, selectionNonce, serverStatus, hasView]);

  // Synchronize conversation surface selection so CommodoreComposer's built-in focus & active checks work identically.
  useLayoutEffect(() => {
    openConversationSurface("commodore", {
      commodoreId,
      readOnly: false,
      focusComposer: true,
    });
    const raf = typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
      ? window.requestAnimationFrame(() => {
        focusComposerElement(commodoreId, containerRef.current);
      })
      : null;
    if (raf === null) {
      focusComposerElement(commodoreId, containerRef.current);
    }
    return () => {
      if (raf !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(raf);
      }
    };
  }, [commodoreId, selectionNonce, containerRef]);

  // When OS focuses the companion chat window, place focus in the composer unless user already focused a control inside.
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onWindowFocus = (): void => {
      const active = document.activeElement;
      if (!active || active === document.body || active === document.documentElement) {
        focusComposerElement(commodoreId, containerRef.current);
      }
    };
    window.addEventListener("focus", onWindowFocus);
    return () => window.removeEventListener("focus", onWindowFocus);
  }, [commodoreId, containerRef]);

  return (
    <CommodoreChatPane
      commodoreId={commodoreId}
      language={locale}
      displayLabel={displayLabel}
      autoLoad={false}
      Conversation={AgentConversation}
      Ledger={AgentLedger}
      renderFrame={(conversationNode, paneState) => {
        const run = paneState.view?.run;
        const openAsksCount = (paneState.view?.state.asks ?? []).filter((ask) => ask && !ask.settled).length;
        const resolvedStatus = resolveCommodoreStatus({ run, openAsksCount });

        let statusText: string = formatCommodoreStatusLabel(resolvedStatus, locale);
        let statusTone: "idle" | "live" | "warn" | "error" = "idle";
        if (connection === "connecting" || serverStatus === "connecting") {
          statusText = strings.statusConnecting;
        } else if (connection === "offline" || serverStatus === "closed") {
          statusText = strings.statusOffline;
          statusTone = "warn";
        } else if (resolvedStatus.kind === "decision") {
          statusTone = "warn";
        } else if (resolvedStatus.kind === "running") {
          statusTone = "live";
        } else if (resolvedStatus.kind === "error") {
          statusText = run?.reason ? errorWord(t, run.reason) : statusText;
          statusTone = resolvedStatus.isRetrying ? "warn" : "error";
        }

        return (
          <>
            <header className="companion-chat-head">
              <CompanionCommodoreSwitcher
                commodoreId={commodoreId}
                title={paneState.title}
                mongleState={paneState.mongleState}
                statusText={statusText}
                statusTone={statusTone}
                locale={locale}
                onSelectCommodore={onSelectCommodore}
              />
              <div className="companion-chat-actions">
                {onOpenMainWindow ? (
                  <button
                    type="button"
                    className="companion-chat-head-btn"
                    data-companion-chat-open-main="true"
                    onClick={() => onOpenMainWindow(commodoreId)}
                  >
                    {strings.openConsoleLabel}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="companion-chat-head-btn is-close"
                  data-companion-chat-close="true"
                  aria-label={strings.closeLabel}
                  title={strings.closeLabel}
                  onClick={onClose}
                >
                  ×
                </button>
              </div>
            </header>
            <div className="companion-chat-body">
              {conversationNode}
            </div>
          </>
        );
      }}
    />
  );
}

function CompanionChatApp({
  uiStore,
  sseHub,
  openExternal,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly uiStore: CompanionUiStore;
  readonly sseHub: CompanionSseHub;
  readonly openExternal: (url: string) => void;
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  const ui = useSyncExternalStore(uiStore.subscribe, uiStore.get, uiStore.get);
  const activeServer = useActiveServerStore();
  const shellRef = useRef<HTMLDivElement | null>(null);
  const popupRootRef = useRef<HTMLDivElement | null>(null);
  const consoleAreaReleaseRef = useRef<(() => void) | null>(null);
  const popupRootReleaseRef = useRef<(() => void) | null>(null);
  const strings = companionStrings(ui.locale);

  const bindShellRef = useCallback((node: HTMLDivElement | null) => {
    shellRef.current = node;
    consoleAreaReleaseRef.current?.();
    consoleAreaReleaseRef.current = node ? bindConsoleAreaElement(node) : null;
  }, []);

  const bindPopupRootRef = useCallback((node: HTMLDivElement | null) => {
    popupRootRef.current = node;
    popupRootReleaseRef.current?.();
    popupRootReleaseRef.current = node ? bindConsoleAreaPopupRoot(node) : null;
  }, []);

  useEffect(() => () => {
    consoleAreaReleaseRef.current?.();
    consoleAreaReleaseRef.current = null;
    popupRootReleaseRef.current?.();
    popupRootReleaseRef.current = null;
  }, []);

  useEffect(() => {
    sseHub.connect(activeServer);
  }, [activeServer, sseHub]);

  // Apply theme & locale synchronously before paint so light/dark switches never flash.
  useLayoutEffect(() => {
    applyCompanionChatTheme(ui.theme, ui.locale);
  }, [ui.theme, ui.locale]);

  // Release focus whenever chat closes or clears target so the hidden window never steals input.
  useEffect(() => {
    if (!ui.open || ui.commodoreId === null) {
      closeConversationSurface();
      blurFocusedElement(shellRef.current);
    }
  }, [ui.open, ui.commodoreId]);

  const handleClose = useCallback(() => {
    blurFocusedElement(shellRef.current);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!ui.open || typeof window === "undefined") return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (hasOpenPopupInside(popupRootRef.current)) return;
      event.preventDefault();
      handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [ui.open, handleClose]);

  const handleShellClick = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const anchor = target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement)) return;
    const externalUrl = parseExternalHttpUrl(anchor.getAttribute("href"));
    if (!externalUrl) return;
    event.preventDefault();
    openExternal(externalUrl);
  }, [openExternal]);

  const handleObjectiveLinkOpen = useCallback((href: string) => {
    const externalUrl = parseExternalHttpUrl(href);
    if (!externalUrl) return false;
    openExternal(externalUrl);
    return true;
  }, [openExternal]);

  return (
    <ObjectiveLinkOpenProvider value={handleObjectiveLinkOpen}>
      <div
        ref={bindShellRef}
        className="companion-chat-shell console-area"
        role="region"
        aria-label={strings.chatRegionLabel}
        data-companion-chat-root="true"
        data-open={ui.open ? "true" : "false"}
        data-commodore-id={ui.commodoreId ?? ""}
        onClick={handleShellClick}
      >
        {activeServer ? (
          <CompanionServerBody
            store={activeServer}
            ui={ui}
            containerRef={shellRef}
            onClose={handleClose}
            onOpenMainWindow={onOpenMainWindow}
            onSelectCommodore={onSelectCommodore}
          />
        ) : (
        <>
          <header className="companion-chat-head">
            <div className="companion-chat-identity">
              <div className="companion-chat-titles">
                <h1 className="companion-chat-name">{ui.displayLabel ?? strings.disconnectedTitle}</h1>
              </div>
            </div>
            <div className="companion-chat-actions">
              <button
                type="button"
                className="companion-chat-head-btn is-close"
                data-companion-chat-close="true"
                aria-label={strings.closeLabel}
                title={strings.closeLabel}
                onClick={handleClose}
              >
                ×
              </button>
            </div>
          </header>
          <section className="companion-chat-empty" data-companion-chat-state="no-connection">
            <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
            <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
            {onOpenMainWindow ? (
              <button
                type="button"
                className="companion-chat-action-btn"
                onClick={() => onOpenMainWindow(ui.commodoreId)}
              >
                {strings.openConsoleLabel}
              </button>
            ) : null}
          </section>
        </>
      )}
        <div className="console-area-popup-root" ref={bindPopupRootRef} />
      </div>
    </ObjectiveLinkOpenProvider>
  );
}

function CompanionServerBody({
  store,
  ui,
  containerRef,
  onClose,
  onOpenMainWindow,
  onSelectCommodore,
}: {
  readonly store: ServerStore;
  readonly ui: CompanionUiSnapshot;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly onClose: () => void;
  readonly onOpenMainWindow?: ((commodoreId: string | null) => void) | null;
  readonly onSelectCommodore: (commodoreId: string, displayLabel: string | null) => void;
}) {
  const status = useSlotValue(store.connection.status);
  const strings = companionStrings(ui.locale);

  if (!ui.open || ui.commodoreId === null) {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{strings.waitingTitle}</h1>
            </div>
          </div>
          <div className="companion-chat-actions">
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state="idle">
          <p className="companion-chat-empty-title">{strings.waitingTitle}</p>
          <p className="companion-chat-empty-body">{strings.waitingBody}</p>
        </section>
      </>
    );
  }

  if (status === "closed" || status === "unauthorized" || status === "incompatible") {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{ui.displayLabel ?? strings.disconnectedTitle}</h1>
              <p className="companion-chat-status" data-tone="warn">{strings.statusOffline}</p>
            </div>
          </div>
          <div className="companion-chat-actions">
            {onOpenMainWindow ? (
              <button
                type="button"
                className="companion-chat-head-btn"
                data-companion-chat-open-main="true"
                onClick={() => onOpenMainWindow(ui.commodoreId)}
              >
                {strings.openConsoleLabel}
              </button>
            ) : null}
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state={status}>
          <p className="companion-chat-empty-title">{strings.disconnectedTitle}</p>
          <p className="companion-chat-empty-body">{strings.disconnectedBody}</p>
          {status === "closed" || status === "incompatible" ? (
            <button
              type="button"
              className="companion-chat-action-btn"
              onClick={() => store.reopenByUser()}
            >
              {strings.reconnectLabel}
            </button>
          ) : null}
        </section>
      </>
    );
  }

  if (status === "connecting" && readCommodore(ui.commodoreId).view === null) {
    return (
      <>
        <header className="companion-chat-head">
          <div className="companion-chat-identity">
            <div className="companion-chat-titles">
              <h1 className="companion-chat-name">{ui.displayLabel ?? strings.connectingTitle}</h1>
              <p className="companion-chat-status">{strings.statusConnecting}</p>
            </div>
          </div>
          <div className="companion-chat-actions">
            <button
              type="button"
              className="companion-chat-head-btn is-close"
              data-companion-chat-close="true"
              aria-label={strings.closeLabel}
              title={strings.closeLabel}
              onClick={onClose}
            >
              ×
            </button>
          </div>
        </header>
        <section className="companion-chat-empty" data-companion-chat-state="connecting">
          <p className="companion-chat-empty-title">{strings.connectingTitle}</p>
          <p className="companion-chat-empty-body">{strings.connectingBody}</p>
        </section>
      </>
    );
  }

  return (
    <CompanionCommodoreConversation
      key={ui.commodoreId}
      commodoreId={ui.commodoreId}
      displayLabel={ui.displayLabel}
      selectionNonce={ui.selectionNonce}
      locale={ui.locale}
      connection={ui.connection}
      serverStatus={status}
      containerRef={containerRef}
      onClose={onClose}
      onOpenMainWindow={onOpenMainWindow}
      onSelectCommodore={onSelectCommodore}
    />
  );
}

/**
 * Write-free storage backend for independent companion chat documents: reads fall through to
 * any initial read-only `source` snapshot, while all runtime writes stay inside a per-mount
 * memory map and never touch `slots.shell.storage`, `localStorage`, or `sessionStorage`.
 */
function createWriteFreeStorageBackend(source: DeviceStorage | null): DeviceStorage {
  const overlay = new Map<string, string | null>();
  return {
    get(key: string): string | null {
      if (overlay.has(key)) return overlay.get(key) ?? null;
      if (!source) return null;
      try {
        return source.get(key);
      } catch {
        return null;
      }
    },
    set(key: string, value: string | null): void {
      overlay.set(key, value);
    },
  };
}

/**
 * Independent Desktop Companion chat mount (`@fleet-console/screen/companion-chat`).
 *
 * Reuses the existing Commodore conversation path (`commodore-state`, `commodore-list`,
 * `AgentConversation`, `CommodoreComposer`, `/api/v1/objectives/events` SSE) directly against the
 * home server connection without requiring the main Fleet Console window or settings writes.
 */
export function mountCompanionChat(
  root: HTMLElement,
  slots: ScreenSlots,
  options: CompanionChatOptions,
): CompanionChatHandle {
  const storage = createScreenStorage({
    backend: createWriteFreeStorageBackend(slots.shell.storage),
    sessionBackend: createWriteFreeStorageBackend(null),
  });
  const layoutPolicy = createLayoutPolicyStore(slots.shell.layout);
  const serverRegistry = createServerStoreRegistry({
    connections: slots.connections,
    screenStorage: storage,
  });
  const activeServerController = createActiveServerController(serverRegistry);

  const initialTheme: CompanionChatTheme = options.initialTheme === "light" ? "light" : "dark";
  const initialLocale: CompanionChatLocale = normalizeLocale(options.initialLocale);
  const uiStore = createCompanionUiStore({
    target: options.initialTarget,
    theme: initialTheme,
    locale: initialLocale,
  });

  const sseHub = createCompanionSseHub((next) => {
    uiStore.setConnection(next);
  });

  const cleanups: Array<() => void> = [];
  cleanups.push(() => sseHub.dispose());
  cleanups.push(() => activeServerController.dispose());
  cleanups.push(bindActiveServerController(activeServerController));
  cleanups.push(bindScreenRuntimeHost({ slots, storage }));
  setPopupLayerFallbackWarning(true);
  cleanups.push(() => setPopupLayerFallbackWarning(false));
  cleanups.push(bindConsoleRouteBase(slots.shell.routeBase));
  cleanups.push(bindViewModeLayoutPolicy(slots.shell.layout));

  // Apply initial theme and language synchronously before first paint.
  applyCompanionChatTheme(initialTheme, initialLocale);

  const baseCaps = createClientCapabilities(() => undefined, activeServerController);
  const consoleEvents = {
    subscribe: (channel: string, onEvent: (payload: unknown) => void) => sseHub.subscribe(channel, onEvent),
    onReconnect: (listener: () => void) => sseHub.onReconnect(listener),
  };

  const commodoreDeps: CommodoreClientDeps = {
    api: baseCaps.api,
    chat: {
      Transcript: AgentChatTranscript,
      Conversation: AgentConversation,
      DecisionCard: AgentDecisionCard,
      Ledger: AgentLedger,
    },
    rail: baseCaps.rail,
    consoleEvents,
    consoleState: {
      ...baseCaps.consoleState,
      getTheaters: () => readCommodoreList().flatMap((owner) =>
        owner.theaters
          .filter((theater) => theater.status === "available")
          .map((theater) => ({ id: theater.theaterId, label: theater.label }))),
      getViewedCommodoreId: () => uiStore.get().commodoreId,
      getConnection: () => uiStore.get().connection,
      subscribe: (listener) => uiStore.subscribe(listener),
    },
    experiments: {
      read: () => DEFAULT_EXPERIMENT_SETTINGS,
      subscribe: () => () => undefined,
      update: async () => false,
      saving: () => false,
      modelOptions: async () => [],
    },
    models: baseCaps.models,
    composer: baseCaps.composer,
    conversation: {
      isActive: () => true,
      subscribe: subscribeConversationSurface,
      open: (surfaceId, params) => openConversationSurface(surfaceId, params),
      close: (surfaceId) => closeConversationSurface(surfaceId),
      current: () => {
        const selection = getConversationSurface();
        return selection ? { surfaceId: selection.surfaceId, params: selection.params } : null;
      },
      subjectObjectiveId: () => null,
      ledgerObjectiveId: () => null,
      openLedger: () => undefined,
      subscribeLedger: () => () => undefined,
    },
    objectiveRecords: baseCaps.objectiveRecords,
    navigate: baseCaps.navigate,
  };

  const handleSelectCommodore = (commodoreId: string, displayLabel: string | null): void => {
    uiStore.setTarget({
      open: true,
      commodoreId,
      displayLabel,
    });
    options.onSelectCommodore?.(commodoreId, displayLabel);
  };

  const hostSnapshots = new Map<
    string,
    { readonly serverId: string | null; readonly revision: number; readonly value: CommodoreClientSnapshot }
  >();
  const commodoreHost: CommodoreClientHost = {
    read(commodoreId) {
      const serverId = activeServerController.active()?.id ?? null;
      const revision = commodoreRevision();
      const hit = hostSnapshots.get(commodoreId);
      if (hit?.revision === revision && hit.serverId === serverId) return hit.value;
      const view = readCommodore(commodoreId).view;
      const value: CommodoreClientSnapshot = {
        commodoreId: view?.commodoreId ?? commodoreId,
        ...commodoreBoardOf(commodoreId),
        view,
        asks: openAsks(commodoreId),
      };
      hostSnapshots.set(commodoreId, { serverId, revision, value });
      return value;
    },
    subscribe: (listener) => {
      const offState = subscribeCommodore(listener);
      const offList = subscribeCommodoreList(listener);
      return () => {
        offState();
        offList();
      };
    },
    ids: () => {
      const current = uiStore.get().commodoreId;
      const listed = readCommodoreList().map((row) => row.commodoreId);
      return current && !listed.includes(current) ? [current, ...listed] : listed;
    },
    waitForListRefresh: () => waitForInflightCommodoreListRefresh(),
    revision: commodoreRevision,
    load: (commodoreId) => loadCommodore(commodoreId),
    open(commodoreId) {
      if (options.onOpenMainWindow) {
        options.onOpenMainWindow(commodoreId);
        return true;
      }
      handleSelectCommodore(commodoreId, null);
      return true;
    },
    language: () => uiStore.get().locale,
    conversationActive: () => uiStore.get().open,
    subscribeConversation: (listener) => uiStore.subscribe(listener),
  };

  const objectivesDeps: ObjectivesClientDeps = {
    api: baseCaps.api,
    consoleEvents,
    consoleState: commodoreDeps.consoleState,
    objectiveRecords: baseCaps.objectiveRecords,
    preferences: baseCaps.preferences,
    runtime: baseCaps.runtime,
    rail: baseCaps.rail,
    conversation: commodoreDeps.conversation,
    models: baseCaps.models,
    navigate: baseCaps.navigate,
    navigation: baseCaps.navigation,
    composer: baseCaps.composer,
    surfaces: baseCaps.surfaces,
    notifications: baseCaps.notifications,
  };

  const openObjectiveInConsole = (): void => {
    options.onOpenMainWindow?.(uiStore.get().commodoreId);
  };
  const companionBoard: CommodoreBoardClient = {
    ...objectivesCommodoreBoard,
    openObjective: () => openObjectiveInConsole(),
    openObjectiveFromCluster: () => openObjectiveInConsole(),
    openObjectiveOnPhone: () => openObjectiveInConsole(),
    revealObjective: () => openObjectiveInConsole(),
  };

  cleanups.push(() => hostSnapshots.clear());
  cleanups.push(installCommodoreList(consoleEvents));
  cleanups.push(installCommodoreState(commodoreDeps));
  cleanups.push(installCommodoreHost(commodoreHost));
  cleanups.push(installObjectiveState(objectivesDeps, commodoreHost));
  cleanups.push(installCommodoreBoard(companionBoard));

  const runtimeValue = {
    slots,
    storage,
    servers: serverRegistry,
    serverAccess: activeServerController,
    layout: layoutPolicy,
  };

  const reactRoot: Root = createRoot(root);
  reactRoot.render(
    <StrictMode>
      <ScreenRuntimeProvider value={runtimeValue}>
        <ScreenPopupLayerProvider screenRoot={root} target="console-area">
          <CompanionChatApp
            uiStore={uiStore}
            sseHub={sseHub}
            openExternal={(url) => slots.shell.openExternal(url)}
            onClose={options.onClose}
            onOpenMainWindow={options.onOpenMainWindow ?? null}
            onSelectCommodore={handleSelectCommodore}
          />
        </ScreenPopupLayerProvider>
      </ScreenRuntimeProvider>
    </StrictMode>,
  );

  let unmounted = false;
  return {
    setTarget(next: CompanionChatTarget): void {
      if (unmounted) return;
      uiStore.setTarget(next);
    },
    setTheme(theme: CompanionChatTheme): void {
      if (unmounted) return;
      uiStore.setTheme(theme === "light" ? "light" : "dark");
    },
    setLocale(locale: string): void {
      if (unmounted) return;
      uiStore.setLocale(locale);
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      closeConversationSurface();
      reactRoot.unmount();
      for (let i = cleanups.length - 1; i >= 0; i -= 1) {
        try { cleanups[i]!(); } catch { /* ignore */ }
      }
      serverRegistry.disposeAll();
      layoutPolicy.dispose();
      storage.dispose();
    },
  };
}
