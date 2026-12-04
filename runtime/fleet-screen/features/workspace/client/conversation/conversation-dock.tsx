import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { PopupPortal, getOwnerDocument, usePopupDismiss, usePopupFocus, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ConfirmDialog, FeatureErrorBoundary, useViewportFit } from "@fleet-console/ui/react";
import { DESKTOP_BRAND_MARK_ATTRIBUTE } from "@fleet-console/protocol/desktop/brand";
import type { SidebarFooterEntryContext, SidebarFooterEntryDescriptor } from "../../shared/surface-contracts.js";
import { useFeatureRegistry } from "../../../../core/client/src/integration/feature-registry.js";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useT, type CoreMessageKey } from "../../../../core/client/src/i18n/index.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { ConsoleHelpMenu, useSideSubmenuGroup } from "../../../../core/client/src/chrome/components/command-band-system-cluster.js";
import { ConsoleUpdateNotice } from "../../../../core/client/src/chrome/components/update-notice-bubble.js";
import { SettingsButton } from "../../../../core/client/src/chrome/toolbar/settings-button.js";
import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenRuntime,
  useOptionalScreenSlots,
  useOptionalServerStores,
  useOptionalSlotValue,
  useSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { openAddServerModal, serverStatusMessageKey } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { ConnectionStatus } from "../../../../slots/index.js";
import { ArchiveMenuItem } from "../archive/archive-entry.js";
import { useSideBarState } from "../sidebar/objective-records-side-bar-store.js";
import "./conversation-dock.css";

type ConsoleKind = "local" | "wsl" | "remote";

const EMPTY_MANAGED_TARGETS: readonly string[] = [];
const SWITCH_PULSE_MS = 720;

function kindLabelKey(kind: ConsoleKind): CoreMessageKey {
  if (kind === "wsl") return "chrome.consoles.wslTag";
  if (kind === "remote") return "chrome.consoles.remote";
  return "chrome.consoles.local";
}

function kindPathKey(kind: ConsoleKind): CoreMessageKey {
  if (kind === "wsl") return "chrome.consoles.path.wsl";
  if (kind === "remote") return "chrome.consoles.path.remote";
  return "chrome.consoles.path.loopback";
}

function kindTagClass(kind: ConsoleKind): string {
  if (kind === "wsl") return "conversation-dock-kind-tag is-wsl";
  if (kind === "remote") return "conversation-dock-kind-tag is-remote";
  return "conversation-dock-kind-tag";
}

function ConsoleKindGlyph({ kind }: { readonly kind: ConsoleKind }) {
  if (kind === "wsl") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.2" />
        <path d="m4.8 6.4 2.2 1.8-2.2 1.8M8.4 10h2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "remote") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <circle cx="8" cy="8" r="5.8" />
        <path d="M2.6 8h10.8M8 2.2c1.8 1.6 2.5 3.6 2.5 5.8S9.8 12.2 8 13.8M8 2.2C6.2 3.8 5.5 5.8 5.5 8s.7 4.2 2.5 5.8" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
      <rect x="2" y="2.6" width="12" height="8.2" rx="1.6" />
      <path d="M5.4 13.4h5.2M8 10.8v2.6" strokeLinecap="round" />
    </svg>
  );
}

function ChevronUpGlyph({ className }: { readonly className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M4.5 9.5 8 6l3.5 3.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M8 3.2v9.6M3.2 8h9.6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 기존 호환 바닥 기여(sidebarFooterEntries · commandBandEntries)를 보존한다.
 * 플러그인 전용 채우기·잘라내기 경로는 상단 이동에 따라 걷고, 남은 호환 기여가 있을 때만 렌더한다.
 */
function SidebarFooterEntries({ popoverAnchorRef }: SidebarFooterEntryContext) {
  const registry = useFeatureRegistry();
  const entries = useMemo<readonly SidebarFooterEntryDescriptor[]>(
    () => [
      ...registry.sidebarFooterEntries,
      ...registry.commandBandEntries.map((entry) => ({
        id: entry.id,
        render: (_context: SidebarFooterEntryContext) => entry.render(),
      })),
    ],
    [registry.sidebarFooterEntries, registry.commandBandEntries],
  );
  if (entries.length === 0) return null;
  return (
    <div className="sidebar-footer-entries">
      {entries.map((entry) => {
        const Render = entry.render;
        return (
          <FeatureErrorBoundary key={entry.id} fallback={null}>
            <Render popoverAnchorRef={popoverAnchorRef} />
          </FeatureErrorBoundary>
        );
      })}
    </div>
  );
}

function dotConnectionFor(
  connection: ConsoleState["connection"],
  connStatus: ConnectionStatus | null,
  lifecycle: ReturnType<typeof useManagedServer>["lifecycle"],
): ConsoleState["connection"] {
  if (
    connection === "offline"
    || connStatus === "closed"
    || connStatus === "unauthorized"
    || connStatus === "incompatible"
    || lifecycle === "stopped"
    || lifecycle === "failed"
  ) {
    return "offline";
  }
  if (
    connection === "connecting"
    || connStatus === "connecting"
    || connStatus === "reconnecting"
    || lifecycle === "starting"
    || lifecycle === "stopping"
  ) {
    return "connecting";
  }
  return "live";
}

function ConsoleMenuRow({
  store,
  isCurrent,
  isHome,
  onSelect,
}: {
  readonly store: ServerStore;
  readonly isCurrent: boolean;
  readonly isHome: boolean;
  readonly onSelect: (store: ServerStore, isManagedStopped: boolean) => void;
}) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const connStatus = useSlotValue(store.connection.status);
  const managed = useManagedServer(store);
  const shellManaged = slots?.shell.managed ?? null;
  const [starting, setStarting] = useState(false);

  const kind: ConsoleKind = isHome ? "local" : managed.isManaged ? "wsl" : "remote";
  const kindLabel = t(kindLabelKey(kind));
  const pathLabel = detail?.trim() || t(kindPathKey(kind));
  const isManagedStopped = managed.isManaged && !managed.canCreate;
  const canStart = managed.isManaged && shellManaged !== null && managed.actions.includes("start");
  const isUnreachable = !managed.isManaged && (
    connStatus === "closed"
    || connStatus === "unauthorized"
    || connStatus === "incompatible"
    || connStatus === "reconnecting"
  );
  const isDim = !isCurrent && (isManagedStopped || isUnreachable);

  const metaText = isCurrent
    ? `${t("chrome.consoles.menu.currentLocation")} · ${pathLabel}`
    : managed.isManaged && managed.label !== null
      ? `${pathLabel} · ${t(managed.label)}`
      : connStatus !== "open"
        ? `${pathLabel} · ${t(serverStatusMessageKey(connStatus))}`
        : `${pathLabel} · ${t("chrome.consoles.menu.switch")}`;

  return (
    <div
      className={`conversation-dock-console-row${isCurrent ? " is-current" : ""}${isDim ? " is-dim" : ""}`}
      data-server-id={store.id}
      data-console-kind={kind}
      data-connection-status={connStatus}
      data-lifecycle={managed.lifecycle ?? undefined}
    >
      <button
        type="button"
        className="conversation-dock-console-btn"
        role="menuitemradio"
        aria-checked={isCurrent}
        data-server-switch={store.id}
        onClick={() => onSelect(store, isManagedStopped)}
      >
        <ConsoleKindGlyph kind={kind} />
        <span className="conversation-dock-row-main">
          <span className="conversation-dock-row-title">
            <span className="conversation-dock-row-name">{label || store.id}</span>
            <span className={kindTagClass(kind)}>{kindLabel}</span>
          </span>
          <span className="conversation-dock-row-meta">{metaText}</span>
        </span>
        {isCurrent ? <span className="conversation-dock-check" aria-hidden="true">✓</span> : null}
      </button>
      {canStart ? (
        <button
          type="button"
          className="conversation-dock-inline-btn"
          data-server-action="start"
          disabled={starting}
          onClick={(event) => {
            event.stopPropagation();
            if (starting) return;
            setStarting(true);
            void shellManaged.run(store.id, "start").finally(() => setStarting(false));
          }}
        >
          {t("screen.servers.managedStart")}
        </button>
      ) : null}
    </div>
  );
}

/**
 * 원격 콘솔에서 「이 콘솔 관리」를 눌렀을 때 여는 관리 대화상자.
 * 호스트명·출처·지문은 노출하지 않고 이름 바꾸기·연결 복구·잊기만 기존 ServerManagement 계약으로 수행한다.
 */
function RemoteConsoleManageDialog({
  store,
  openerRef,
  onClose,
}: {
  readonly store: ServerStore;
  readonly openerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const layerId = usePopupLayerId();
  const slots = useOptionalScreenSlots();
  const manage = slots?.connections.manage ?? null;
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const connStatus = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  const cardRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(label);
  const [busy, setBusy] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(label);
  }, [label]);

  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: cardRef,
    outsidePolicy: "topmost",
    onDismiss: () => {
      if (!confirmForget) onClose();
    },
  });

  usePopupFocus({
    open: true,
    layerId,
    containerRef: cardRef,
    initialFocusRef: inputRef,
    returnFocusRef: openerRef,
    trapTab: true,
    restoreFocus: true,
  });

  if (!manage) return null;

  const pathLabel = detail?.trim() || t("chrome.consoles.path.remote");
  const statusSummary = [
    pathLabel,
    t(serverStatusMessageKey(connStatus)),
    ...(access === "monitoring" ? [t("screen.servers.readOnly")] : []),
  ].join(" · ");
  const trimmed = draft.trim();
  const canSave = !busy && trimmed.length > 0 && trimmed !== label;

  const handleRename = () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    void manage.rename(store.id, trimmed)
      .then(() => { onClose(); })
      .catch(() => { setError(t("chrome.consoles.editFailed")); })
      .finally(() => { setBusy(false); });
  };

  return (
    <>
      <PopupPortal open layerId={layerId} mode="modal" blocking>
        <div className="conversation-dock-manage-overlay" role="presentation">
          <div className="conversation-dock-manage-scrim" role="presentation" aria-hidden="true" />
          <div
            ref={cardRef}
            className="conversation-dock-manage-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            data-server-id={store.id}
          >
            <div className="conversation-dock-manage-head">
              <h2 id={titleId} className="conversation-dock-manage-title">
                <span>{label || store.id}</span>
                <span className={kindTagClass("remote")}>{t("chrome.consoles.remote")}</span>
              </h2>
              <button
                type="button"
                className="conversation-dock-manage-close"
                aria-label={t("common.close")}
                onClick={onClose}
              >
                ×
              </button>
            </div>
            <p className="conversation-dock-manage-meta">{statusSummary}</p>

            <form
              className="conversation-dock-manage-form"
              onSubmit={(event) => {
                event.preventDefault();
                handleRename();
              }}
            >
              <label className="conversation-dock-manage-field">
                <span>{t("screen.servers.renameLabel")}</span>
                <input
                  ref={inputRef}
                  type="text"
                  value={draft}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              {error ? <p className="conversation-dock-manage-error" role="alert">{error}</p> : null}
              <div className="conversation-dock-manage-actions">
                {connStatus === "closed" ? (
                  <button
                    type="button"
                    className="conversation-dock-manage-action"
                    disabled={busy}
                    onClick={() => { store.reopenByUser(); onClose(); }}
                  >
                    {t("screen.servers.reconnect")}
                  </button>
                ) : null}
                {connStatus === "unauthorized" ? (
                  <button
                    type="button"
                    className="conversation-dock-manage-action"
                    disabled={busy}
                    onClick={() => { onClose(); openAddServerModal(); }}
                  >
                    {t("screen.status.repairSubmit")}
                  </button>
                ) : null}
                {connStatus === "incompatible" ? (
                  <button
                    type="button"
                    className="conversation-dock-manage-action"
                    disabled={busy}
                    onClick={() => { store.reopenByUser(); onClose(); }}
                  >
                    {t("screen.status.checkAgain")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="conversation-dock-manage-action is-danger"
                  disabled={busy}
                  onClick={() => setConfirmForget(true)}
                >
                  {t("screen.servers.forget")}
                </button>
                <span className="conversation-dock-manage-spacer" />
                <button type="button" className="conversation-dock-manage-action" onClick={onClose}>
                  {t("common.cancel")}
                </button>
                <button type="submit" className="conversation-dock-manage-action is-primary" disabled={!canSave}>
                  {t("chrome.consoles.save")}
                </button>
              </div>
            </form>
          </div>
        </div>
      </PopupPortal>
      {confirmForget ? (
        <ConfirmDialog
          question={t("screen.servers.forgetConfirmTitle", { name: label || store.id })}
          cancelLabel={t("common.cancel")}
          confirmLabel={t("screen.servers.forget")}
          danger
          busy={busy}
          error={error}
          onCancel={() => setConfirmForget(false)}
          onConfirm={() => {
            setBusy(true);
            setError(null);
            void manage.forget(store.id)
              .then(() => { setConfirmForget(false); onClose(); })
              .catch(() => { setError(t("chrome.consoles.editFailed")); })
              .finally(() => { setBusy(false); });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * 사이드바 바닥 일체형 앱 메뉴 — 현재 활성 콘솔(이름·종류·경로)을 평면 행으로 보여 주고,
 * 펼친 메뉴에서 현재 콘솔 관리, 로컬·WSL·원격 콘솔 전환, 콘솔 추가와 보관함·도움말·설정을 연결한다.
 */
export function ConversationSideBarBottom({ connection }: { readonly connection: ConsoleState["connection"] }) {
  const t = useT();
  const state = useConsoleState();
  const compact = useSideBarState().compact;
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const serverStores = useOptionalServerStores();
  const activeServerStore = useOptionalActiveServerStore();
  const activeLabel = useOptionalSlotValue(activeServerStore?.connection.label ?? null, null);
  const activeDetail = useOptionalSlotValue(activeServerStore?.connection.detail ?? null, null);
  const activeConnStatus = useOptionalSlotValue(activeServerStore?.connection.status ?? null, null);
  const activeAccess = useOptionalSlotValue(activeServerStore?.connection.access ?? null, null);
  const activeManaged = useManagedServer(activeServerStore);
  const shellManaged = slots?.shell.managed ?? null;
  const manage = slots?.connections.manage ?? null;
  const managedTargets = useOptionalSlotValue(shellManaged?.targets ?? null, EMPTY_MANAGED_TARGETS);
  const homeStoreId = slots?.connections.home?.id ?? null;

  const [open, setOpen] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const [manageRemoteId, setManageRemoteId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverAnchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevActiveIdRef = useRef<string | null>(activeServerStore?.id ?? null);
  useViewportFit(menuRef, open);

  const activeId = activeServerStore?.id ?? null;
  const activeIsHome = activeServerStore === null
    ? true
    : (homeStoreId !== null ? activeServerStore.id === homeStoreId : activeServerStore.kind === "home");
  const activeKind: ConsoleKind = activeIsHome ? "local" : activeManaged.isManaged ? "wsl" : "remote";
  const activeName = activeLabel?.trim() || state.consoleName.trim() || window.location.hostname || "Fleet Console";
  const activeKindLabel = t(kindLabelKey(activeKind));
  const activePath = activeDetail?.trim() || t(kindPathKey(activeKind));

  // 활성 콘솔이 바뀌면(메뉴 전환 또는 사령관 심리스 클릭) 메뉴를 닫고 하단 행에 짧은 중립 펄스를 준다.
  useEffect(() => {
    const prev = prevActiveIdRef.current;
    prevActiveIdRef.current = activeId;
    if (prev === null || activeId === null || prev === activeId) return;
    setOpen(false);
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), SWITCH_PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  const { localStores, remoteStores } = useMemo(() => {
    const local: ServerStore[] = [];
    const remote: ServerStore[] = [];
    for (const store of serverStores) {
      const isHome = homeStoreId !== null ? store.id === homeStoreId : store.kind === "home";
      if (isHome || managedTargets.includes(store.id)) {
        if (isHome) local.unshift(store);
        else local.push(store);
      } else {
        remote.push(store);
      }
    }
    return { localStores: local, remoteStores: remote };
  }, [serverStores, homeStoreId, managedTargets]);

  const canAddConsole = manage !== null || shellManaged?.openAddManaged != null;
  const hasConsoleSwitcher = serverStores.length > 1 || canAddConsole;
  const canManageManaged = activeServerStore !== null && activeManaged.isManaged && shellManaged?.openDetails != null;
  const canManageRemote = activeServerStore !== null && !activeIsHome && !activeManaged.isManaged && manage !== null;
  const canManageActive = canManageManaged || canManageRemote;

  const manageRemoteStore = useMemo(
    () => (manageRemoteId ? serverStores.find((store) => store.id === manageRemoteId) ?? null : null),
    [manageRemoteId, serverStores],
  );
  useEffect(() => {
    if (manageRemoteId !== null && manageRemoteStore === null) {
      setManageRemoteId(null);
    }
  }, [manageRemoteId, manageRemoteStore]);

  const label = t("chrome.system.menu");
  const triggerTitle = t(
    hasConsoleSwitcher ? "chrome.consoles.menu.triggerTitleSwitch" : "chrome.consoles.menu.triggerTitleSingle",
    { name: activeName, kind: activeKindLabel, path: activePath },
  );
  const dockAnchorRefs = useMemo(() => [rootRef] as const, []);
  usePopupDismiss({
    open,
    surfaceRef: menuRef,
    anchorRefs: dockAnchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        const target = event?.target instanceof Element ? event.target : null;
        if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;
      }
      setOpen(false);
      if (reason === "escape") triggerRef.current?.focus({ preventScroll: true });
    },
  });

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR)?.focus();
    });
    const doc = getOwnerDocument(menuRef.current) ?? document;
    const handleKey = (event: KeyboardEvent) => {
      if (menuRef.current?.querySelector('[aria-expanded="true"]') || (event.target instanceof Node && !rootRef.current?.contains(event.target))) return;
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const target = event.target;
      if (
        target instanceof Element
        && menuRef.current?.contains(target) === true
        && target.closest(ENABLED_MENU_ITEM_SELECTOR) === null
      ) return;
      const items = [...(menuRef.current?.querySelectorAll<HTMLElement>(ENABLED_MENU_ITEM_SELECTOR) ?? [])];
      if (items.length === 0) return;
      event.preventDefault();
      const currentIndex = items.findIndex((item) => item === doc.activeElement);
      const nextIndex = event.key === "Home" || (event.key === "ArrowDown" && currentIndex === items.length - 1)
        ? 0
        : event.key === "End" || (event.key === "ArrowUp" && currentIndex <= 0)
          ? items.length - 1
          : event.key === "ArrowDown" ? currentIndex + 1 : currentIndex - 1;
      items[nextIndex]?.focus();
    };
    doc.addEventListener("keydown", handleKey);
    return () => {
      window.cancelAnimationFrame(frame);
      doc.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  const dotConnection = dotConnectionFor(connection, activeConnStatus, activeManaged.lifecycle);
  // 로컬·WSL이 정상 연결된 동안에는 상태 점을 두지 않는다. 원격 연결 시 초록 점, 끊김·재연결·중지는 모든 콘솔에서 상태 점으로 알린다.
  const showStatus = dotConnection !== "live" || activeKind === "remote";
  const sideSubmenus = useSideSubmenuGroup();

  const activePathMeta = [
    activePath,
    ...(activeAccess === "monitoring" ? [t("screen.servers.readOnly")] : []),
    ...(activeManaged.label !== null
      ? [t(activeManaged.label)]
      : activeConnStatus !== null && activeConnStatus !== "open"
        ? [t(serverStatusMessageKey(activeConnStatus))]
        : []),
  ].join(" · ");

  const handleSelectConsole = (store: ServerStore, isManagedStopped: boolean) => {
    if (store.id === activeId) {
      setOpen(false);
      return;
    }
    if (isManagedStopped) {
      setOpen(false);
      shellManaged?.openDetails?.(store.id);
      return;
    }
    setOpen(false);
    runtime?.servers.select(store.id);
  };

  const handleManageActive = () => {
    if (!activeServerStore) return;
    setOpen(false);
    if (canManageManaged) {
      shellManaged?.openDetails?.(activeServerStore.id);
    } else if (canManageRemote) {
      setManageRemoteId(activeServerStore.id);
    }
  };

  return (
    <div className={`conversation-dock${compact ? " is-compact" : ""}`} role="group" aria-label={t("conversation.side.systemAria")}>
      <div className="conversation-dock-host" ref={rootRef}>
        {/* 앱 메뉴 문은 Desktop 진입 화면의 착지점(선택 계약)이기도 하다 — 엠블럼·워드마크를 걷은 뒤에도 진입 전환이 닻을 찾느라
            상한(2초)까지 기다리지 않게 이 문이 표식 닻을 진다. 워드마크 닻은 없다(표식만 있는 착지). */}
        <button
          ref={triggerRef}
          type="button"
          className={`conversation-dock-avatar conversation-dock-trigger${pulsing ? " is-pulsing" : ""}`}
          aria-label={triggerTitle}
          title={triggerTitle}
          data-console-kind={activeKind}
          data-active-server-id={activeId ?? undefined}
          {...{ [DESKTOP_BRAND_MARK_ATTRIBUTE]: "" }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="conversation-host-menu"
          onClick={() => setOpen((value) => !value)}
        >
          <span className="conversation-dock-icon" aria-hidden="true">
            <ConsoleKindGlyph kind={activeKind} />
            {showStatus ? <span className="conversation-dock-status" data-connection={dotConnection} aria-hidden="true" /> : null}
          </span>
          <span className="conversation-dock-body">
            <span className="conversation-dock-row1">
              <span className="conversation-dock-name">{activeName}</span>
            </span>
            <span className="conversation-dock-sub">{`${activeKindLabel} · ${activePath}`}</span>
          </span>
          <ChevronUpGlyph className="conversation-dock-chevron" />
        </button>

        {/* 설정의 aria-labelledby 닻은 닫혀 있을 때도 남긴다. 닫힌 닻은 열린 오버레이가 아니므로 메뉴 역할은 열렸을 때만 단다.
            다시 열면 자식 메뉴는 닫힌 상태로 시작한다. */}
        <div key={String(open)} ref={menuRef} id="conversation-host-menu" className="conversation-dock-menu" role={open ? "menu" : undefined} aria-label={label} hidden={!open}>
          {open ? (
            <>
              <div className="conversation-dock-current" data-active-server-id={activeId ?? undefined}>
                <div className="conversation-dock-current-top">
                  <span className="conversation-dock-current-kicker">{t("chrome.consoles.menu.currentKicker")}</span>
                  {canManageActive ? (
                    <button
                      type="button"
                      className="conversation-dock-manage-btn"
                      data-menu-action="manage"
                      onClick={handleManageActive}
                    >
                      {t("chrome.consoles.manageThis")}
                    </button>
                  ) : null}
                </div>
                <div className="conversation-dock-current-name">
                  <ConsoleKindGlyph kind={activeKind} />
                  <span className="conversation-dock-current-title">{activeName}</span>
                  <span className={kindTagClass(activeKind)}>{activeKindLabel}</span>
                </div>
                <div className="conversation-dock-current-path">{activePathMeta}</div>
              </div>

              {hasConsoleSwitcher ? (
                <div className="conversation-dock-console-list">
                  {localStores.length > 0 ? (
                    <>
                      <div className="conversation-dock-group-label">{t("chrome.consoles.menu.switchLocal")}</div>
                      {localStores.map((store) => (
                        <ConsoleMenuRow
                          key={store.id}
                          store={store}
                          isCurrent={store.id === activeId}
                          isHome={homeStoreId !== null ? store.id === homeStoreId : store.kind === "home"}
                          onSelect={handleSelectConsole}
                        />
                      ))}
                    </>
                  ) : null}

                  {remoteStores.length > 0 || canAddConsole ? (
                    <>
                      <div className="conversation-dock-group-label">{t("chrome.consoles.menu.switchRemote")}</div>
                      {remoteStores.map((store) => (
                        <ConsoleMenuRow
                          key={store.id}
                          store={store}
                          isCurrent={store.id === activeId}
                          isHome={false}
                          onSelect={handleSelectConsole}
                        />
                      ))}
                      {canAddConsole ? (
                        <button
                          type="button"
                          role="menuitem"
                          className="conversation-dock-action-row"
                          data-menu-action="add-console"
                          onClick={() => {
                            setOpen(false);
                            if (manage !== null) openAddServerModal();
                            else shellManaged?.openAddManaged?.();
                          }}
                        >
                          <PlusGlyph />
                          <span className="conversation-dock-row-main">
                            <span className="conversation-dock-row-title">
                              <span className="conversation-dock-row-name">{t("chrome.hosts.add")}</span>
                            </span>
                            <span className="conversation-dock-row-meta">
                              {t(shellManaged?.openAddManaged ? "chrome.consoles.menu.addHintWithManaged" : "chrome.consoles.menu.addHintRemote")}
                            </span>
                          </span>
                        </button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}

              <div className="conversation-dock-divider" role="separator" />
            </>
          ) : null}

          <ArchiveMenuItem onBeforeOpen={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }); }} />
          <ConsoleHelpMenu menuItem sideSubmenuGroup={sideSubmenus} />
          <div className="conversation-dock-settings" onClick={() => setOpen(false)}><SettingsButton menuItem /></div>
        </div>

        {/* 새 버전 말풍선은 메뉴 밖에서 이 버튼을 가리킨다. 메뉴 안에 두면 닫힌 메뉴와 함께 숨는다. */}
        <ConsoleUpdateNotice suppressed={open} onEscape={() => triggerRef.current?.focus({ preventScroll: true })} />
      </div>
      <span className="conversation-dock-popover-anchor" ref={popoverAnchorRef} aria-hidden="true" />
      <SidebarFooterEntries popoverAnchorRef={popoverAnchorRef} />
      {manageRemoteStore ? (
        <RemoteConsoleManageDialog
          store={manageRemoteStore}
          openerRef={triggerRef}
          onClose={() => setManageRemoteId(null)}
        />
      ) : null}
    </div>
  );
}
