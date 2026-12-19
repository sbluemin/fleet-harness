import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getOwnerDocument, usePopupDismiss } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, useViewportFit } from "@fleet-console/ui/react";
import { DESKTOP_BRAND_MARK_ATTRIBUTE } from "@fleet-console/protocol/desktop/brand";
import {
  parsePresenceTarget,
  type PresenceActivityMode,
  type PresenceDeviceKind,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import { useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useT, type CoreMessageKey } from "../../../../core/client/src/i18n/index.js";
import { findObjective, getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { ConsoleHelpMenu, useSideSubmenuGroup } from "../../../../core/client/src/chrome/components/command-band-system-cluster.js";
import { ConsoleUpdateNotice } from "../../../../core/client/src/chrome/components/update-notice-bubble.js";
import { SettingsButton } from "../../../../core/client/src/chrome/toolbar/settings-button.js";
import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import {
  useOptionalActiveServerStore,
  useOptionalScreenSlots,
  useOptionalServerRegistry,
  useOptionalServerStores,
  useOptionalSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import { getServerStorePresence, presenceDeviceName } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { PresenceActivityView, PresenceListSnapshot } from "../../../../connection/index.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ConnectionStatus } from "../../../../slots/index.js";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList, useCommodoreListFailed } from "../../../commodore/client/commodore-list.js";
import { readTaskforces, subscribeTaskforces } from "../../../commodore/client/taskforce/state.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "../../../objectives/client/objectives-state.js";
import { ConsoleGlyph, ConsoleManageIcon } from "../sidebar/sidebar-menu-icons.js";
import { ConsoleManagementPopover } from "../sidebar/unified-sidebar-sections.js";
import "./conversation-dock.css";

type ConsoleKind = "local" | "wsl" | "remote";

const SWITCH_PULSE_MS = 720;

function kindLabelKey(kind: ConsoleKind): CoreMessageKey {
  if (kind === "wsl") return "chrome.consoles.wslTag";
  if (kind === "remote") return "chrome.consoles.remote";
  return "chrome.consoles.local";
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

const EMPTY_PRESENCE_SNAPSHOT: PresenceListSnapshot = {
  supported: false,
  selfId: null,
  devices: [],
};

const SUBSCRIBE_NOOP = () => () => undefined;

function presenceSurfaceLabelKey(surface: PresenceSurface): CoreMessageKey {
  if (surface === "world") return "chrome.presence.surface.world";
  if (surface === "browser") return "chrome.presence.surface.browser";
  if (surface === "companion") return "chrome.presence.surface.companion";
  return "chrome.presence.surface.flow";
}

function presenceModeLabelKey(mode: PresenceActivityMode): CoreMessageKey {
  if (mode === "editing") return "chrome.presence.mode.editing";
  if (mode === "dragging") return "chrome.presence.mode.dragging";
  if (mode === "driving") return "chrome.presence.mode.driving";
  if (mode === "idle") return "chrome.presence.mode.idle";
  return "chrome.presence.mode.viewing";
}

/** Resolve only names already available on the server that supplied this row. */
function PresenceActivityDetail({ activity, store }: { activity: PresenceActivityView; store: ServerStore }) {
  const t = useT();
  const ref = useMemo(() => activity.target ? parsePresenceTarget(activity.target) : null, [activity.target]);
  const subscribe = useCallback((notify: () => void) => {
    if (ref?.kind === "objective") {
      const offBoard = subscribeObjectiveOrFinished(notify);
      const offRecords = subscribeServerConsoleState(store, notify);
      return () => { offBoard(); offRecords(); };
    }
    if (ref?.kind === "conversation") {
      return ref.scope === "group" ? subscribeTaskforces(notify) : subscribeCommodoreList(notify);
    }
    return () => {};
  }, [ref, store]);
  const name = useSyncExternalStore(subscribe, () => {
    if (ref?.kind === "objective") {
      return findAnyObjective(ref.objectiveId, store)?.title.trim()
        || findObjective(ref.objectiveId, getServerConsoleState(store))?.title.trim();
    }
    if (ref?.kind !== "conversation") return;
    if (ref.scope === "group") {
      return readTaskforces(store).find(row => row.id === ref.conversationId)?.name.trim();
    }
    const peer = readCommodoreList(store).find(row => row.commodoreId === ref.conversationId);
    return peer && commodoreSectionLabel(peer, "").trim();
  }, () => undefined);
  const target = ref && (name || t(`chrome.presence.target.${ref.kind}`));
  return (
    <span className="sidebar-emblem-presence-detail">
      <span>{t(presenceSurfaceLabelKey(activity.surface))}</span>
      {target && <><span>{" · "}</span><bdi className="sidebar-emblem-presence-target">{target}</bdi></>}
      <span>{` · ${t(presenceModeLabelKey(activity.mode))}`}</span>
    </span>
  );
}

function PresenceDeviceGlyph({ kind }: { readonly kind: PresenceDeviceKind }) {
  if (kind === "ios" || kind === "android") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <rect x="4.5" y="1.8" width="7" height="12.4" rx="1.6" />
        <path d="M7.2 12h1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "browser") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <circle cx="8" cy="8" r="5.6" />
        <path d="M2.6 8h10.8M8 2.4c1.7 1.5 2.4 3.4 2.4 5.6S9.7 12.1 8 13.6M8 2.4C6.3 3.9 5.6 5.8 5.6 8s.7 4.1 2.4 5.6" />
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

/** Read-only connected-device list below the active console header. Subscribes for the store lifetime. */
function SidebarEmblemPresenceSection({ store }: { readonly store: ServerStore | null }) {
  const t = useT();
  const client = useMemo(
    () => (store ? getServerStorePresence(store) : null),
    [store],
  );
  const snapshot = useSyncExternalStore(
    client ? client.subscribe : SUBSCRIBE_NOOP,
    client ? client.getSnapshot : () => EMPTY_PRESENCE_SNAPSHOT,
    () => EMPTY_PRESENCE_SNAPSHOT,
  );

  if (!store || !snapshot.supported || snapshot.devices.length === 0) {
    return null;
  }

  return (
    <div className="sidebar-emblem-presence" role="none">
      <ul className="sidebar-emblem-presence-list" aria-label={t("chrome.presence.devicesLabel")}>
        {snapshot.devices.map((device) => {
          const name = presenceDeviceName(device, t(`chrome.presence.kind.${device.kind}`));
          const stateLabel = t(device.state === "online" ? "chrome.presence.state.online" : "chrome.presence.state.away");
          return (
            <li
              key={device.id}
              className={`sidebar-emblem-presence-row${device.state === "away" ? " is-away" : ""}`}
              data-presence-kind={device.kind}
              data-presence-state={device.state}
              data-presence-self={device.isSelf ? "true" : undefined}
            >
              <span className="sidebar-emblem-presence-icon" aria-hidden="true">
                <PresenceDeviceGlyph kind={device.kind} />
              </span>
              <span className="sidebar-emblem-presence-body">
                <span className="sidebar-emblem-presence-title">
                  <span className="sidebar-emblem-presence-name">{name}</span>
                  {device.isSelf ? (
                    <span className="sidebar-emblem-presence-self">{t("chrome.presence.thisDevice")}</span>
                  ) : null}
                </span>
                {device.activity ? (
                  <PresenceActivityDetail
                    key={`${device.activity.surface}:${device.activity.target}:${device.activity.mode}`}
                    activity={device.activity}
                    store={store}
                  />
                ) : (
                  <span key={stateLabel} className="sidebar-emblem-presence-detail">{stateLabel}</span>
                )}
              </span>
              <span
                className="sidebar-emblem-presence-dot"
                data-presence-state={device.state}
                title={stateLabel}
                aria-label={stateLabel}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 사이드바 맨 위 줄 앰블럼 — favicon.svg 원본 벡터 경로를 그대로 쓴다. */
function FleetEmblemGlyph() {
  return (
    <svg className="sidebar-emblem-svg" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path className="sidebar-emblem-mast" d="M18.25 14.5H48.25L43.25 20L48.25 25.5H26V45.75L18.25 50Z" />
      <path className="sidebar-emblem-blade" d="M29 29.5H44.5L40.5 38H29Z" />
    </svg>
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

/** 지금 활성 콘솔 — 앰블럼(상태 점·메뉴 머리 줄)과 목록 실패 머신 바가 함께 읽는다. */
function useActiveConsole() {
  const t = useT();
  const state = useConsoleState();
  const slots = useOptionalScreenSlots();
  const store = useOptionalActiveServerStore();
  const label = useOptionalSlotValue(store?.connection.label ?? null, null);
  const connStatus = useOptionalSlotValue(store?.connection.status ?? null, null);
  const managed = useManagedServer(store);
  const homeStoreId = slots?.connections.home?.id ?? null;
  const isHome = store === null
    ? true
    : (homeStoreId !== null ? store.id === homeStoreId : store.kind === "home");
  const kind: ConsoleKind = store?.connection.accessPath === "loopback" ? "local" : store?.connection.accessPath === "wsl" ? "wsl" : "remote";
  return {
    store,
    id: store?.id ?? null,
    isHome,
    kind,
    managed,
    name: label?.trim() || state.consoleName.trim() || t("chrome.consoles.thisComputer"),
    dotConnection: dotConnectionFor(state.connection, connStatus, managed.lifecycle),
  };
}

/**
 * 사이드바 맨 위 줄 검색 왼쪽의 둥근 플릿 앰블럼 — 누르면 아래로 콘솔·도움말·설정 메뉴가 펼쳐진다.
 * 옛 하단 앱 메뉴 카드의 일(연결 상태 점, 새 버전 말풍선의 닻, Desktop 진입 전환 착지점, 콘솔 전환 펄스)을 넘겨받는다.
 * 로컬·WSL·원격 모두 메뉴 맨 위 머리글에 지금 콘솔과 연결 상태를 보여 주고, 비로컬일 때는 앰블럼에도 종류 표식을 둔다.
 * 메뉴는 `.conversation-side-actions` 기준으로 선다.
 */
export function SidebarEmblemMenu() {
  const t = useT();
  const active = useActiveConsole();
  const slots = useOptionalScreenSlots();
  const serverRegistry = useOptionalServerRegistry();
  const serverStores = useOptionalServerStores();
  const [profile, setProfile] = useState<{ id: string; anchor: DOMRect; opener: HTMLElement } | null>(null);
  const [open, setOpen] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const hostRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const prevActiveIdRef = useRef<string | null>(active.id);
  useViewportFit(menuRef, open);

  // 활성 콘솔이 바뀌면(사령관 심리스 클릭 등) 메뉴를 닫고 앰블럼에 짧은 중립 펄스를 준다.
  useEffect(() => {
    const prev = prevActiveIdRef.current;
    prevActiveIdRef.current = active.id;
    setProfile(null);
    if (prev === null || active.id === null || prev === active.id) return;
    setOpen(false);
    setPulsing(true);
    const timer = window.setTimeout(() => setPulsing(false), SWITCH_PULSE_MS);
    return () => window.clearTimeout(timer);
  }, [active.id]);

  const menuLabel = t("chrome.system.menu");
  const triggerLabel = t("chrome.system.menuCurrent", { name: active.name });
  const anchorRefs = useMemo(() => [hostRef] as const, []);
  usePopupDismiss({
    open,
    surfaceRef: menuRef,
    anchorRefs,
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
    const inside = (node: EventTarget | null) => node instanceof Node
      && (hostRef.current?.contains(node) === true || menuRef.current?.contains(node) === true);
    const handleKey = (event: KeyboardEvent) => {
      if (menuRef.current?.querySelector('[aria-expanded="true"]') || !inside(event.target)) return;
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

  // 로컬 정상이면 앰블럼에 아무것도 두지 않는다. 비로컬은 콘솔 종류 표식을 두고, 원격 연결 초록 점과 모든 콘솔의 끊김·재연결·중지 신호는 유지한다.
  const showKindBadge = active.kind !== "local";
  const showStatus = active.dotConnection !== "live" || active.kind === "remote";
  const sideSubmenus = useSideSubmenuGroup();

  const shellManaged = slots?.shell.managed ?? null;
  const openAddManaged = shellManaged?.openAddManaged ?? null;
  const homeStoreId = slots?.connections.home?.id ?? null;
  const homeStore = homeStoreId !== null
    ? (serverStores.find((entry) => entry.id === homeStoreId) ?? serverRegistry?.get(homeStoreId) ?? null)
    : null;
  const canReturnHome = !active.isHome && homeStore !== null && serverRegistry !== null;
  const canAddConsole = slots !== null && slots.connections.manage !== null;
  const canAddWslConsole = openAddManaged !== null;
  const hasAddSection = canAddConsole || canAddWslConsole;

  const handleManageThis = () => {
    const opener = triggerRef.current;
    if (!active.store || !opener) return;
    setOpen(false);
    setProfile({ id: active.store.id, anchor: opener.getBoundingClientRect(), opener });
  };

  const handleReturnHome = () => {
    if (!homeStore || !serverRegistry) return;
    setOpen(false);
    serverRegistry.select(homeStore.id);
  };

  const handleAddConsole = () => {
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
    openAddServerModal();
  };

  const handleAddWslConsole = () => {
    if (!openAddManaged) return;
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
    openAddManaged();
  };

  return (
    <>
      <span className="sidebar-emblem-host" ref={hostRef}>
        {/* 앰블럼은 Desktop 진입 화면의 착지점(선택 계약)이기도 하다 — 진입 전환이 닻을 찾느라 상한(2초)까지 기다리지 않게
            이 단추가 표식 닻을 진다. 워드마크 닻은 없다(표식만 있는 착지). */}
        <button
          ref={triggerRef}
          type="button"
          className={`conversation-round sidebar-emblem${pulsing ? " is-pulsing" : ""}`}
          aria-label={triggerLabel}
          title={triggerLabel}
          data-console-kind={active.kind}
          data-active-server-id={active.id ?? undefined}
          {...{ [DESKTOP_BRAND_MARK_ATTRIBUTE]: "" }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="sidebar-emblem-menu"
          onClick={() => setOpen((value) => !value)}
        >
          <FleetEmblemGlyph />
          {showStatus ? (
            <span
              className={`sidebar-emblem-status${showKindBadge ? " is-with-kind" : ""}`}
              data-connection={active.dotConnection}
              aria-hidden="true"
            />
          ) : null}
          {showKindBadge ? (
            <span
              className="sidebar-emblem-kind"
              data-console-kind={active.kind}
              data-connection={active.dotConnection}
              aria-hidden="true"
            >
              {t(kindLabelKey(active.kind))}
            </span>
          ) : null}
        </button>
        {/* 새 버전 말풍선은 메뉴 밖에서 앰블럼을 가리킨다. 메뉴가 열리면 물러선다. */}
        <ConsoleUpdateNotice suppressed={open || !!profile} onEscape={() => triggerRef.current?.focus({ preventScroll: true })} />
      </span>

      {profile && active.store && active.id === profile.id ? <ConsoleManagementPopover {...profile} store={active.store} onClose={() => setProfile(null)} /> : null}
      {/* 설정의 aria-labelledby 닻은 닫혀 있을 때도 남긴다. 닫힌 닻은 열린 오버레이가 아니므로 메뉴 역할은 열렸을 때만 단다.
          다시 열면 자식 메뉴는 닫힌 상태로 시작한다. */}
      <div key={String(open)} ref={menuRef} id="sidebar-emblem-menu" className="sidebar-emblem-menu" role={open ? "menu" : undefined} aria-label={menuLabel} hidden={!open}>
        <div className="sidebar-emblem-menu-head" role="none">
          <span className="sidebar-emblem-menu-head-dot" data-connection={active.dotConnection} aria-hidden="true" />
          <span className="sidebar-emblem-menu-head-text">{`${t(kindLabelKey(active.kind))} · ${active.name}`}</span>
        </div>
        <SidebarEmblemPresenceSection store={active.store} />
        {active.store ? (
          <button
            type="button"
            role="menuitem"
            className="sidebar-emblem-menu-item"
            data-action="manage-console"
            onClick={handleManageThis}
          >
            <ConsoleManageIcon />
            <span className="conversation-dock-label">{t("chrome.consoles.manageThis")}</span>
          </button>
        ) : null}
        {canReturnHome ? (
          <button
            type="button"
            role="menuitem"
            className="sidebar-emblem-menu-item"
            data-action="return-home"
            onClick={handleReturnHome}
          >
            <ConsoleKindGlyph kind="local" />
            <span className="conversation-dock-label">{t("chrome.consoles.home")}</span>
          </button>
        ) : null}
        {shellManaged?.chooseStartup && serverRegistry && serverStores.some(store => store.connection.accessPath === "wsl") ? (
          <button
            type="button"
            role="menuitem"
            className="sidebar-emblem-menu-item"
            data-action="choose-startup"
            onClick={() => {
              setOpen(false);
              triggerRef.current?.focus({ preventScroll: true });
              const current = serverRegistry.getActive();
              void shellManaged.chooseStartup?.().then(target => {
                if (target && serverRegistry.getActive() === current) serverRegistry.select(target);
              }).catch(() => undefined);
            }}
          >
            <ConsoleKindGlyph kind="wsl" />
            <span className="conversation-dock-label">{t("chrome.consoles.chooseStartup")}</span>
          </button>
        ) : null}
        {hasAddSection ? (
          <>
            <div className="sidebar-emblem-menu-sep" role="separator" />
            {canAddConsole ? (
              <button
                type="button"
                role="menuitem"
                className="sidebar-emblem-menu-item"
                data-action="add-console"
                onClick={handleAddConsole}
              >
                <ConsoleGlyph remote />
                <span className="conversation-dock-label">{t("chrome.hosts.add")}</span>
              </button>
            ) : null}
            {canAddWslConsole ? (
              <button
                type="button"
                role="menuitem"
                className="sidebar-emblem-menu-item"
                data-action="add-wsl-console"
                onClick={handleAddWslConsole}
              >
                <ConsoleKindGlyph kind="wsl" />
                <span className="conversation-dock-label">{t("chrome.hosts.addWsl")}</span>
              </button>
            ) : null}
          </>
        ) : null}
        <div className="sidebar-emblem-menu-sep" role="separator" />
        <ConsoleHelpMenu menuItem sideSubmenuGroup={sideSubmenus} />
        <div className="sidebar-emblem-settings" onClick={() => setOpen(false)}><SettingsButton menuItem /></div>
      </div>
    </>
  );
}

/**
 * 사령관 목록을 읽지 못했을 때만 「플러그인」 행과 사령관 목록 사이에 서는 한 줄 머신 바.
 * WSL·원격은 › 로 행 칩과 같은 머신 관리를 열고, 집 콘솔은 이름 없이 상태 문구만 알린다. 목록이 다시 읽히면 사라진다.
 */
export function SideBarRosterFailureBar() {
  const t = useT();
  const failed = useCommodoreListFailed();
  const active = useActiveConsole();

  const [machineCard, setMachineCard] = useState<{ id: string; anchor: DOMRect; opener: HTMLButtonElement } | null>(null);

  // 목록이 다시 읽혀 바가 사라지면 그 바에서 연 카드도 함께 닫는다 — 다음 실패 때 옛 닻으로 다시 뜨지 않게 한다.
  useEffect(() => {
    if (!failed) setMachineCard(null);
  }, [failed]);
  // 활성 콘솔이 바뀌면(사령관 심리스 클릭 등) 이 바에서 연 카드도 닫는다.
  useEffect(() => {
    setMachineCard(null);
  }, [active.id]);

  if (!failed || !active.store) return null;
  const store = active.store;

  const openProfile = (opener: HTMLButtonElement) => {
    setMachineCard({ id: store.id, anchor: opener.getBoundingClientRect(), opener });
  };

  const info = (
    <>
      <span className="sidebar-roster-failure-icon" aria-hidden="true">
        <ConsoleKindGlyph kind={active.kind} />
        <span className="sidebar-roster-failure-dot" />
      </span>
      <span className="sidebar-roster-failure-text">
        {active.kind !== "local" ? <span className="sidebar-roster-failure-name">{active.name}</span> : null}
        <span className="sidebar-roster-failure-sub">{t("chrome.consoles.rosterFailedShort")}</span>
      </span>
    </>
  );
  const label = t("chrome.consoles.rosterFailedBarAria", { machine: active.name });
  return (
    <div className="sidebar-roster-failure">
      {active.kind === "local" ? (
        <div className="sidebar-roster-failure-bar" data-console-kind={active.kind} title={t("chrome.consoles.rosterFailedHome")}>{info}</div>
      ) : (
        <button type="button" className="sidebar-roster-failure-bar" data-console-kind={active.kind}
          aria-label={label} title={label} aria-haspopup="dialog" onClick={(event) => openProfile(event.currentTarget)}>
          {info}
          <ChevronGlyph direction="right" className="sidebar-roster-failure-next" />
        </button>
      )}
      {machineCard && machineCard.id === store.id ? (
        <ConsoleManagementPopover
          anchor={machineCard.anchor} opener={machineCard.opener} store={store}
          onClose={() => setMachineCard(null)}
        />
      ) : null}
    </div>
  );
}
