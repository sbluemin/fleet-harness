import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { getOwnerDocument, PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph, useViewportFit } from "@fleet-console/ui/react";
import { DESKTOP_BRAND_MARK_ATTRIBUTE } from "@fleet-console/protocol/desktop/brand";
import {
  parsePresenceTarget,
  type PresenceActivityMode,
  type PresenceSurface,
} from "@fleet-console/protocol/foundation/presence/contract";
import { useChromeState, useConsoleState } from "../../../../core/client/src/hooks/use-store.js";
import { useT, type CoreMessageKey } from "../../../../core/client/src/i18n/index.js";
import { findObjective, getServerConsoleState, subscribeServerConsoleState } from "../../../../core/client/src/integration/store.js";
import type { ConsoleState } from "../../../../core/client/src/integration/types.js";
import { ConsoleHelpMenu, useSideSubmenuGroup } from "../../../../core/client/src/chrome/components/command-band-system-cluster.js";
import { ConsoleUpdateNotice } from "../../../../core/client/src/chrome/components/update-notice-bubble.js";
import { SettingsButton } from "../../../../core/client/src/chrome/toolbar/settings-button.js";
import { ENABLED_MENU_ITEM_SELECTOR } from "../../../../core/client/src/chrome/components/use-menu-button-keyboard.js";
import { useFleetLead } from "../../../../core/client/src/runtime/fleet.js";
import { MachineScope } from "../../../../core/client/src/runtime/machine-scope.js";
import { useOptionalScreenSlots, useOptionalSlotValue } from "../../../../core/client/src/runtime/screen-context.js";
import { presenceDeviceName } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import type { PresenceActivityView } from "../../../../connection/index.js";
import { useManagedServer } from "../../../../core/client/src/runtime/managed-server.js";
import { useFleets } from "../../../../core/client/src/runtime/fleets.js";
import { openMachines } from "../machines/open-machines.js";
import { LinkIcon } from "../sidebar/sidebar-menu-icons.js";
import { openAddServerModal } from "../../../../core/client/src/runtime/server-navigation.js";
import type { ConnectionStatus } from "../../../../slots/index.js";
import { commodoreSectionLabel, readCommodoreList, subscribeCommodoreList, useCommodoreListFailed } from "../../../commodore/client/commodore-list.js";
import { readTaskforces, subscribeTaskforces } from "../../../commodore/client/taskforce/state.js";
import { findAnyObjective, subscribeObjectiveOrFinished } from "../../../objectives/client/objectives-state.js";
import { ConsoleManageIcon } from "../sidebar/sidebar-menu-icons.js";
import { DeskContext } from "../../../../core/client/src/app/console-desk-context.js";
import { useSideBarContentCompact } from "../sidebar/objective-records-side-bar-store.js";
import { PresenceDeviceGlyph, SidebarPresenceAvatars, useSidebarPresence, type SidebarPresenceRow } from "../sidebar/sidebar-presence-avatars.js";
import "./conversation-dock.css";

type ConsoleKind = "local" | "wsl" | "ssh" | "remote";

function ConsoleKindGlyph({ kind }: { readonly kind: ConsoleKind }) {
  if (kind === "wsl") {
    return (
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.2" />
        <path d="m4.8 6.4 2.2 1.8-2.2 1.8M8.4 10h2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === "remote" || kind === "ssh") {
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
  const mode = useSyncExternalStore(subscribe, () => ref?.kind === "objective" ? findAnyObjective(ref.objectiveId, store)?.executionMode ?? findObjective(ref.objectiveId, getServerConsoleState(store))?.executionMode : undefined, () => undefined);
  const target = ref && (name || t(`chrome.presence.target.${ref.kind}`));
  return (
    <span className="sidebar-emblem-presence-detail">
      <span>{t(presenceSurfaceLabelKey(activity.surface))}</span>
      {target && <><span>{" · "}</span><bdi className="sidebar-emblem-presence-target"><SwarmGlyph mode={mode} />{target}</bdi></>}
      <span>{` · ${t(presenceModeLabelKey(activity.mode))}`}</span>
    </span>
  );
}

/** Read-only connected-device list for the avatar popover. */
function SidebarEmblemPresenceSection({ store, rows }: {
  readonly store: ServerStore;
  readonly rows: readonly SidebarPresenceRow[];
}) {
  const t = useT();
  return (
    <div className="sidebar-emblem-presence" role="none">
      <ul className="sidebar-emblem-presence-list" aria-label={t("chrome.presence.devicesLabel")}>
        {rows.map(({ device, leaveAt }) => {
          const name = presenceDeviceName(device, t(`chrome.presence.kind.${device.kind}`));
          const stateLabel = t(device.state === "online" ? "chrome.presence.state.online" : "chrome.presence.state.away");
          return (
            <li
              key={device.id}
              className={`sidebar-emblem-presence-row${device.state === "away" ? " is-away" : ""}`}
              data-presence-leaving={leaveAt ? true : undefined}
              aria-hidden={leaveAt ? true : undefined}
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

/** 함대의 대표 — 앰블럼의 상태 점과 목록 실패 머신 바가 함께 읽는다. */
function useLeadConsole() {
  const t = useT();
  const state = useConsoleState();
  const store = useFleetLead();
  const label = useOptionalSlotValue(store?.connection.label ?? null, null);
  const connStatus = useOptionalSlotValue(store?.connection.status ?? null, null);
  const managed = useManagedServer(store);
  const kind: ConsoleKind = store?.connection.accessPath === "loopback" ? "local" : store?.connection.accessPath === "wsl" ? "wsl" : store?.connection.accessPath === "ssh" ? "ssh" : "remote";
  return {
    store,
    kind,
    name: label?.trim() || state.consoleName.trim() || t("chrome.consoles.thisComputer"),
    dotConnection: dotConnectionFor(state.connection, connStatus, managed.lifecycle),
  };
}

/**
 * 사이드바 맨 위 줄 검색 왼쪽의 둥근 플릿 앰블럼 — 누르면 아래로 콘솔·도움말·설정 메뉴가 펼쳐진다.
 * 연결 상태 점, 새 버전 말풍선의 닻, Desktop 진입 전환 착지점을 겸한다. 어느 대화를 열었든 함대의 대표를 말한다.
 * 접속 중인 기기는 왼쪽의 기기 아이콘이 보여 주므로 메뉴에서 되풀이하지 않고, 끊김은 앰블럼의 점으로 알린다.
 * 메뉴는 `.conversation-side-actions` 기준으로 선다.
 */
export function SidebarEmblemMenu() {
  const t = useT();
  const lead = useLeadConsole();
  const { objectiveRecordSearchOpen: searchOpen } = useChromeState();
  const slots = useOptionalScreenSlots();
  const onDesk = useContext(DeskContext) !== null;
  const compact = useSideBarContentCompact();
  const [menu, setMenu] = useState<"emblem" | "devices" | null>(null);
  const open = menu === "emblem";
  const rows = useSidebarPresence(lead.store);
  const devices = lead.store && rows.length > 0
    ? <SidebarEmblemPresenceSection store={lead.store} rows={rows} />
    : null;
  const hostRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const emblemLayerId = usePopupLayerId();
  const [deskMenuPos, setDeskMenuPos] = useState<{ readonly left: number; readonly top: number } | null>(null);
  useViewportFit(menuRef, open);

  // 바탕화면의 왼쪽 칸은 overflow: hidden과 투명 창 클릭 영역 때문에 좁은 열에서 메뉴가 잘린다.
  // 팝업 뿌리로 옮겨 두고 닻(넓은 열은 윗줄 오른쪽 끝, 좁은 열은 앰블럼 왼쪽) 아래에 고정 배치한다.
  useLayoutEffect(() => {
    if (!open || !onDesk) {
      setDeskMenuPos(null);
      return undefined;
    }
    const place = () => {
      const host = hostRef.current;
      const menuNode = menuRef.current;
      if (!host || !menuNode) return;
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(menuNode);
      const anchor = (compact ? host : host.closest<HTMLElement>(".conversation-side-actions") ?? host).getBoundingClientRect();
      const menuWidth = menuNode.offsetWidth || 236;
      const menuHeight = menuNode.offsetHeight;
      const preferredLeft = compact ? anchor.left - 7 : anchor.right - menuWidth;
      const preferredTop = compact ? anchor.bottom + 6 : anchor.bottom + 5;
      const winLeft = Math.max(area.left + 8, Math.min(preferredLeft, area.right - menuWidth - 8));
      const winTop = Math.max(area.top + 8, Math.min(preferredTop, area.bottom - menuHeight - 8));
      setDeskMenuPos((prev) => (prev && prev.left === winLeft - origin.x && prev.top === winTop - origin.y
        ? prev
        : { left: winLeft - origin.x, top: winTop - origin.y }));
    };
    place();
    const unsubResize = subscribeConsoleAreaResize(place);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (hostRef.current) observer?.observe(hostRef.current);
    if (menuRef.current) observer?.observe(menuRef.current);
    return () => {
      unsubResize();
      observer?.disconnect();
    };
  }, [compact, onDesk, open]);

  useEffect(() => {
    if (menu === "devices" && rows.length === 0) setMenu(null);
  }, [menu, rows.length]);

  // 단축키로 검색을 열면 바깥 누름이 없으므로 부모 메뉴도 명시적으로 닫는다.
  useEffect(() => {
    if (searchOpen) setMenu(null);
  }, [searchOpen]);

  const menuLabel = t("chrome.system.menu");
  const anchorRefs = useMemo(() => [hostRef] as const, []);
  usePopupDismiss({
    open,
    layerId: onDesk ? emblemLayerId : undefined,
    surfaceRef: menuRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason, event) => {
      if (reason === "outside") {
        const target = event?.target instanceof Element ? event.target : null;
        if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;
      }
      setMenu(null);
      if (reason === "escape") triggerRef.current?.focus({ preventScroll: true });
    },
  });

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      if (menuRef.current?.querySelector('[aria-expanded="true"]')) return;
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

  // 정상이면 앰블럼에 아무것도 두지 않는다. 끊김·재연결·중지만 점으로 알린다.
  const showStatus = lead.dotConnection !== "live";
  const { fleets } = useFleets();
  const sideSubmenus = useSideSubmenuGroup();

  // 함대가 둘 이상이면 함대를 고르는 이름줄의 메뉴에 있다.
  const canConnectFleet = slots !== null && slots.connections.manage !== null && fleets.length < 2;

  const handleManage = () => {
    setMenu(null);
    openMachines();
  };

  const handleConnectFleet = () => {
    setMenu(null);
    triggerRef.current?.focus({ preventScroll: true });
    openAddServerModal({ initialStep: "link" });
  };

  const menuStyle = onDesk && open
    ? {
        position: "fixed" as const,
        left: `${deskMenuPos?.left ?? 8}px`,
        top: `${deskMenuPos?.top ?? 8}px`,
        right: "auto" as const,
        bottom: "auto" as const,
        visibility: deskMenuPos === null ? ("hidden" as const) : undefined,
      }
    : undefined;

  const emblemMenuNode = (
    <div
      key={String(open)}
      ref={menuRef}
      id="sidebar-emblem-menu"
      className="sidebar-emblem-menu"
      data-compact={compact || undefined}
      role={open ? "menu" : undefined}
      aria-label={menuLabel}
      hidden={!open}
      style={menuStyle}
    >
      {canConnectFleet ? (
        <button
          type="button"
          role="menuitem"
          className="sidebar-emblem-menu-item"
          data-action="connect-fleet"
          onClick={handleConnectFleet}
        >
          <LinkIcon />
          <span className="conversation-dock-label">{t("fleet.connectMenu")}</span>
        </button>
      ) : null}
      {lead.store ? (
        <button
          type="button"
          role="menuitem"
          className="sidebar-emblem-menu-item"
          data-action="manage-console"
          onClick={handleManage}
        >
          <ConsoleManageIcon />
          <span className="conversation-dock-label">{t("fleet.machines")}</span>
        </button>
      ) : null}
      <div className="sidebar-emblem-menu-sep" role="separator" />
      <ConsoleHelpMenu menuItem sideSubmenuGroup={sideSubmenus} />
      <div className="sidebar-emblem-settings" onClick={() => setMenu(null)}><SettingsButton menuItem /></div>
    </div>
  );

  return (
    <>
      {devices && (
        <SidebarPresenceAvatars
          rows={rows}
          open={menu === "devices"}
          onOpenChange={(next) => setMenu(next ? "devices" : null)}
        >
          {devices}
        </SidebarPresenceAvatars>
      )}
      <span className="sidebar-emblem-host" ref={hostRef}>
        {/* 앰블럼은 Desktop 진입 화면의 착지점(선택 계약)이기도 하다 — 진입 전환이 닻을 찾느라 상한(2초)까지 기다리지 않게
            이 단추가 표식 닻을 진다. 워드마크 닻은 없다(표식만 있는 착지). */}
        <button
          ref={triggerRef}
          type="button"
          className="conversation-round sidebar-emblem"
          aria-label={menuLabel}
          title={menuLabel}
          {...{ [DESKTOP_BRAND_MARK_ATTRIBUTE]: "" }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="sidebar-emblem-menu"
          onClick={() => setMenu(open ? null : "emblem")}
        >
          <FleetEmblemGlyph />
          {showStatus ? (
            <span
              className={`sidebar-emblem-status`}
              data-connection={lead.dotConnection}
              aria-hidden="true"
            />
          ) : null}
        </button>
        {/* 새 버전 말풍선은 메뉴 밖에서 앰블럼을 가리킨다. 메뉴가 열리면 물러선다. */}
        <ConsoleUpdateNotice suppressed={menu !== null} onEscape={() => triggerRef.current?.focus({ preventScroll: true })} />
      </span>

      {/* 설정의 aria-labelledby 닻은 닫혀 있을 때도 남긴다. 닫힌 닻은 열린 오버레이가 아니므로 메뉴 역할은 열렸을 때만 단다.
          다시 열면 자식 메뉴는 닫힌 상태로 시작한다. 바탕화면에서는 열릴 때만 팝업 뿌리로 옮겨 칸 밖 잘림과 클릭 빠짐을 막는다. */}
      {onDesk ? (
        <>
          {!open ? <div id="sidebar-emblem-menu" className="sidebar-emblem-menu" aria-label={menuLabel} hidden /> : null}
          <PopupPortal open={open} layerId={emblemLayerId} mode="modal">{open ? emblemMenuNode : null}</PopupPortal>
        </>
      ) : emblemMenuNode}
    </>
  );
}

/**
 * 대표의 사령관 목록을 읽지 못했을 때만 「플러그인」 행과 사령관 목록 사이에 서는 한 줄 머신 바. 다른 머신은 목록 끝의 알림 줄이 말한다.
 * 링크로 연결한 함대는 › 로 머신 관리를 열고, 이 컴퓨터는 이름 없이 상태 문구만 알린다. 목록이 다시 읽히면 사라진다.
 */
export function SideBarRosterFailureBar() {
  return <MachineScope machine={useFleetLead()}><LeadRosterFailureBar /></MachineScope>;
}

function LeadRosterFailureBar() {
  const t = useT();
  const failed = useCommodoreListFailed();
  const lead = useLeadConsole();

  // 꺼졌거나 끊긴 머신은 흐린 행과 가운데 카드가 이미 말한다.
  if (!failed || !lead.store || (lead.kind !== "local" && lead.dotConnection === "offline")) return null;
  const store = lead.store;

  const info = (
    <>
      <span className="sidebar-roster-failure-icon" aria-hidden="true">
        <ConsoleKindGlyph kind={lead.kind} />
        <span className="sidebar-roster-failure-dot" />
      </span>
      <span className="sidebar-roster-failure-text">
        {lead.kind !== "local" ? <span className="sidebar-roster-failure-name">{lead.name}</span> : null}
        <span className="sidebar-roster-failure-sub">{t("chrome.consoles.rosterFailedShort")}</span>
      </span>
    </>
  );
  const label = t("chrome.consoles.rosterFailedBarAria", { machine: lead.name });
  return (
    <div className="sidebar-roster-failure">
      {lead.kind === "local" ? (
        <div className="sidebar-roster-failure-bar" data-console-kind={lead.kind} title={t("chrome.consoles.rosterFailedHome")}>{info}</div>
      ) : (
        <button type="button" className="sidebar-roster-failure-bar" data-console-kind={lead.kind}
          aria-label={label} title={label} onClick={openMachines}>
          {info}
          <ChevronGlyph direction="right" className="sidebar-roster-failure-next" />
        </button>
      )}
    </div>
  );
}
