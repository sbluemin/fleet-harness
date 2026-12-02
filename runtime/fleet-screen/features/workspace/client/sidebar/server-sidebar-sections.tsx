import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { ConsoleRosterCommodore } from "@fleet-console/protocol/desktop/console-section";
import { commodoreAvatarKey, fallbackMongleBase } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { PopupPortal, usePopupDismiss, usePopupLayerId, usePopupViewportFit } from "@fleet-console/ui/popup-layer";
import { ChevronGlyph } from "@fleet-console/ui/react";

import { useT } from "../../../../core/client/src/i18n/index.js";
import {
  useOptionalScreenSlots,
  useOptionalScreenRuntime,
  useOptionalSlotValue,
  useSlotValue,
} from "../../../../core/client/src/runtime/screen-context.js";
import { useServerAttention, type ServerAttentionSnapshot } from "../../../../core/client/src/runtime/server-attention.js";
import {
  openAddServerModal,
  requestServerJump,
  serverStatusMessageKey,
  serverUrgentCount,
} from "../../../../core/client/src/runtime/server-navigation.js";
import { resolveServerMark, type ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { MongleAvatar } from "../components/mongle-avatar.js";
import { CommanderRosterRow } from "./console-roster.js";
import "../../../remote-access/client/console-sections.css";

const FOLDED_SERVERS_STORAGE_KEY = "fleet-console.server-sections-folded";
const EMPTY_MANAGED_TARGETS: readonly string[] = [];

function readFoldedServers(getItem: ((key: string) => string | null) | null): ReadonlySet<string> {
  if (!getItem) return new Set();
  try {
    const raw = getItem(FOLDED_SERVERS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 64) : []);
  } catch {
    return new Set();
  }
}

export function useFoldedServerSections(): readonly [ReadonlySet<string>, (id: string) => void] {
  const runtime = useOptionalScreenRuntime();
  const [folded, setFolded] = useState<ReadonlySet<string>>(() =>
    readFoldedServers(runtime ? (k) => runtime.storage.device.get(k) : null),
  );
  const toggle = useCallback((id: string) => {
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      if (runtime) {
        runtime.storage.device.set(FOLDED_SERVERS_STORAGE_KEY, JSON.stringify([...next]));
        runtime.storage.flush();
      }
      return next;
    });
  }, [runtime]);
  return [folded, toggle];
}

function ServerActionMenu({
  store,
  active,
  anchor,
  onClose,
  onStartRename,
  onStartForget,
}: {
  readonly store: ServerStore;
  readonly active: boolean;
  readonly anchor: DOMRect;
  readonly onClose: () => void;
  readonly onStartRename: () => void;
  readonly onStartForget: () => void;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const status = useSlotValue(store.connection.status);
  const managedTargets = useOptionalSlotValue(slots?.shell.managed?.targets ?? null, EMPTY_MANAGED_TARGETS);
  const isManaged = managedTargets.includes(store.id);
  const manage = slots?.connections.manage ?? null;
  const managed = slots?.shell.managed ?? null;
  const menuRef = useRef<HTMLDivElement | null>(null);
  const layerId = usePopupLayerId();
  usePopupViewportFit(menuRef, true);
  usePopupDismiss({ open: true, surfaceRef: menuRef, layerId, onDismiss: onClose });

  const switchTo = () => {
    runtime?.servers.select(store.id);
    onClose();
  };

  return (
    <PopupPortal open mode="modal" layerId={layerId}>
      <div
        ref={menuRef}
        className="theater-menu side-server-menu"
        role="menu"
        aria-label={t("screen.servers.moreActions")}
        style={{ position: "fixed", left: `${Math.max(8, Math.round(anchor.left))}px`, top: `${Math.round(anchor.bottom + 4)}px` }}
      >
        {!active ? (
          <button type="button" role="menuitem" className="theater-menu-item" onClick={switchTo}>
            <span className="theater-menu-label">{t("screen.servers.switchHere")}</span>
          </button>
        ) : null}
        {status === "closed" ? (
          <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { store.reopenByUser(); onClose(); }}>
            <span className="theater-menu-label">{t("screen.servers.reconnect")}</span>
          </button>
        ) : null}
        {status === "unauthorized" ? (
          <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); openAddServerModal(); }}>
            <span className="theater-menu-label">{t("screen.status.repairSubmit")}</span>
          </button>
        ) : null}
        {status === "incompatible" ? (
          <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { store.reopenByUser(); onClose(); }}>
            <span className="theater-menu-label">{t("screen.status.checkAgain")}</span>
          </button>
        ) : null}
        {manage !== null ? (
          <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { onClose(); onStartRename(); }}>
            <span className="theater-menu-label">{t("screen.servers.rename")}</span>
          </button>
        ) : null}
        {isManaged && managed !== null ? (
          <>
            <div className="theater-menu-separator" role="separator" />
            {status === "closed" ? (
              <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { void managed.run(store.id, "start"); onClose(); }}>
                <span className="theater-menu-label">{t("screen.servers.managedStart")}</span>
              </button>
            ) : (
              <>
                <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { void managed.run(store.id, "restart"); onClose(); }}>
                  <span className="theater-menu-label">{t("screen.servers.managedRestart")}</span>
                </button>
                <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { void managed.run(store.id, "stop"); onClose(); }}>
                  <span className="theater-menu-label">{t("screen.servers.managedStop")}</span>
                </button>
              </>
            )}
            {managed.openDetails ? (
              <button type="button" role="menuitem" className="theater-menu-item" onClick={() => { managed.openDetails?.(store.id); onClose(); }}>
                <span className="theater-menu-label">{t("screen.servers.managedDetails")}</span>
              </button>
            ) : null}
          </>
        ) : null}
        {manage !== null && store.kind !== "home" ? (
          <>
            <div className="theater-menu-separator" role="separator" />
            <button type="button" role="menuitem" className="theater-menu-item is-danger" onClick={() => { onClose(); onStartForget(); }}>
              <span className="theater-menu-label">{t("screen.servers.forget")}</span>
            </button>
          </>
        ) : null}
      </div>
    </PopupPortal>
  );
}

/**
 * 계약 6.1·6.2 기반 정식 Wide 사이드바 서버 머리글(`design.md` 4.2절).
 * 주소·출처는 일절 표시하지 않고 `mark`·`label`·선택 `detail`·상태·주의 배지만 사용한다.
 */
export function ServerSectionHead({
  store,
  active,
  folded,
  onToggleFold,
  count,
  compact,
  attention,
}: {
  readonly store: ServerStore;
  readonly active: boolean;
  readonly folded: boolean;
  readonly onToggleFold: () => void;
  readonly count: number | null;
  readonly compact: boolean;
  readonly attention?: ServerAttentionSnapshot | null;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const slots = useOptionalScreenSlots();
  const label = useSlotValue(store.connection.label);
  const detail = useSlotValue(store.connection.detail);
  const status = useSlotValue(store.connection.status);
  const access = useSlotValue(store.connection.access);
  useSlotValue(store.connection.mark);
  const mark = resolveServerMark(store.connection);
  const manage = slots?.connections.manage ?? null;

  const [editing, setEditing] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [nameInput, setNameInput] = useState(label);
  const [busy, setBusy] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<DOMRect | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);

  const urgent = !active && status === "open" && attention ? serverUrgentCount(attention) : 0;
  const unread = !active && status === "open" && attention ? attention.unread : 0;
  const working = !active && status === "open" && attention ? attention.working : 0;
  const isStopped = status === "closed" || status === "unauthorized" || status === "incompatible";

  const statusText = status !== "open" ? t(serverStatusMessageKey(status)) : null;
  const tooltipParts = [
    label,
    detail,
    statusText,
    access === "monitoring" ? t("screen.servers.readOnly") : null,
    urgent > 0 ? t("screen.servers.attentionUrgent", { count: String(urgent) }) : null,
    !active && compact ? t("screen.servers.switchHere") : null,
  ].filter(Boolean);
  const title = tooltipParts.join(" · ");

  const pinScroll = useRef<{ readonly list: HTMLElement; readonly top: number } | null>(null);
  useLayoutEffect(() => {
    const pin = pinScroll.current;
    if (!pin) return;
    pinScroll.current = null;
    pin.list.scrollTop = pin.top;
  });

  const handlePress = () => {
    if (compact) {
      if (!active) runtime?.servers.select(store.id);
      return;
    }
    onToggleFold();
  };

  if (editing && !compact) {
    return (
      <div className="side-console-head is-row is-editing" data-server-id={store.id} data-status={status}>
        <div className="side-console-plate">
          <form
            className="side-console-form"
            onSubmit={(event) => {
              event.preventDefault();
              const next = nameInput.trim();
              if (!next || !manage || busy) return;
              setBusy(true);
              void manage.rename(store.id, next).finally(() => {
                setBusy(false);
                setEditing(false);
              });
            }}
          >
            <input
              autoFocus
              aria-label={t("screen.servers.renameLabel")}
              value={nameInput}
              maxLength={80}
              disabled={busy}
              onChange={(event) => setNameInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.stopPropagation();
                  setEditing(false);
                }
              }}
            />
            <div>
              <button type="submit" disabled={busy || !nameInput.trim()}>{t("chrome.consoles.save")}</button>
              <button type="button" onClick={() => setEditing(false)}>{t("common.cancel")}</button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  if (confirmForget && !compact) {
    return (
      <div className="side-console-head is-row is-editing" data-server-id={store.id} data-status={status}>
        <div className="side-console-plate">
          <div className="side-console-form" role="alertdialog" aria-label={t("screen.servers.forgetConfirmTitle", { name: label })}>
            <p className="side-server-confirm-copy">{t("screen.servers.forgetConfirmTitle", { name: label })}</p>
            <div>
              <button
                type="button"
                className="is-danger"
                disabled={busy}
                onClick={() => {
                  if (!manage || busy) return;
                  setBusy(true);
                  void manage.forget(store.id).finally(() => {
                    setBusy(false);
                    setConfirmForget(false);
                  });
                }}
              >
                {t("screen.servers.forget")}
              </button>
              <button type="button" disabled={busy} onClick={() => setConfirmForget(false)}>{t("common.cancel")}</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`side-console-head is-row is-seam${active ? " is-active" : ""}${folded ? " is-folded" : ""}`}
      data-server-id={store.id}
      data-status={status}
    >
      <div className="side-console-plate">
        <button
          type="button"
          className="side-console-toggle"
          data-server-head={store.id}
          aria-expanded={compact ? undefined : !folded}
          aria-current={active ? "true" : undefined}
          title={title}
          onClick={handlePress}
        >
          <span className="side-server-mark-wrap" aria-hidden="true">
            <span className="screen-server-mark side-server-mark" data-tone={mark.tone}>{mark.letters}</span>
            <span className="side-server-status-dot" data-status={status} />
            {compact && (urgent > 0 || unread > 0) ? (
              <span className={`side-server-compact-dot${urgent > 0 ? " is-urgent" : ""}`} />
            ) : null}
          </span>
          <span className="side-console-name">
            <b>{label}</b>
            {detail !== null ? <small>{detail}</small> : null}
          </span>
          {access === "monitoring" ? (
            <span className="side-console-tag">{t("screen.servers.readOnly")}</span>
          ) : null}
          {urgent > 0 ? (
            <span className="screen-attention-pill is-urgent" aria-label={t("screen.servers.attentionUrgent", { count: String(urgent) })}>
              {urgent}
            </span>
          ) : unread > 0 ? (
            <span className="screen-attention-pill" aria-label={t("screen.servers.attentionUnread", { count: String(unread) })}>
              {unread}
            </span>
          ) : working > 0 ? (
            <span className="side-server-working-dot" aria-hidden="true" />
          ) : null}
          {statusText && !compact && isStopped ? (
            <span className="side-console-status">{statusText}</span>
          ) : null}
          {folded && count !== null && count > 0 && urgent === 0 && unread === 0 ? (
            <span className="side-console-count">{count}</span>
          ) : null}
          <ChevronGlyph direction="down" className="side-console-chevron" />
        </button>

        {!compact ? (
          <button
            ref={menuBtnRef}
            type="button"
            className="side-console-edit"
            aria-label={`${label}: ${t("screen.servers.moreActions")}`}
            aria-haspopup="menu"
            aria-expanded={menuAnchor !== null}
            title={t("screen.servers.moreActions")}
            onClick={() => {
              const rect = menuBtnRef.current?.getBoundingClientRect();
              if (rect) setMenuAnchor((prev) => (prev ? null : rect));
            }}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3.5 8h.01M8 8h.01M12.5 8h.01" />
            </svg>
          </button>
        ) : null}
      </div>

      {menuAnchor ? (
        <ServerActionMenu
          store={store}
          active={active}
          anchor={menuAnchor}
          onClose={() => setMenuAnchor(null)}
          onStartRename={() => { setNameInput(label); setEditing(true); }}
          onStartForget={() => setConfirmForget(true)}
        />
      ) : null}
    </div>
  );
}

export function ActiveServerSidebarSection({
  store,
  folded,
  onToggleFold,
  count,
  compact,
  children,
}: {
  readonly store: ServerStore;
  readonly folded: boolean;
  readonly onToggleFold: () => void;
  readonly count: number;
  readonly compact: boolean;
  readonly children: ReactNode;
}) {
  return (
    <li className="side-console is-active-server" data-server-section={store.id}>
      <ServerSectionHead
        store={store}
        active
        folded={folded}
        onToggleFold={onToggleFold}
        count={count}
        compact={compact}
      />
      {!compact && folded ? null : (
        <div className="side-console-own">
          <ol>{children}</ol>
        </div>
      )}
    </li>
  );
}

export function InactiveServerSidebarSection({
  store,
  folded,
  onToggleFold,
  compact,
}: {
  readonly store: ServerStore;
  readonly folded: boolean;
  readonly onToggleFold: () => void;
  readonly compact: boolean;
}) {
  const t = useT();
  const runtime = useOptionalScreenRuntime();
  const label = useSlotValue(store.connection.label);
  const status = useSlotValue(store.connection.status);
  const attention = useServerAttention(store);
  const roster = attention.roster;
  const rows = status === "unauthorized" || status === "incompatible" ? [] : roster?.commodores ?? [];
  const isStopped = status === "closed" || status === "unauthorized" || status === "incompatible";
  const dim = status === "closed" && rows.length > 0;

  const openCommodore = (commodore: ConsoleRosterCommodore, commanderId: string | null) => {
    if (!runtime) return;
    requestServerJump(runtime.servers, store, { commodoreId: commodore.id, commanderId });
  };

  const renderCommodore = (commodore: ConsoleRosterCommodore) => {
    const look = commodore.look ?? { base: fallbackMongleBase(commodoreAvatarKey(commodore.id)), tone: null };
    const tone = look.tone !== null && isIdentityTone(look.tone) ? look.tone : null;
    const preview = commodore.preview && commodore.preview.length > 0
      ? commodore.preview
      : t("sidebar.commodore.noConversation");
    const commanders = commodore.commanders ?? [];
    const moreCommanders = commodore.moreCommanders ?? 0;

    return (
      <li key={commodore.id} className="side-bar-theater-section" data-theater-id={commodore.id}>
        <div className="side-bar-theater-header is-card">
          <button
            type="button"
            className="side-bar-theater-activate"
            data-roster-commodore={commodore.id}
            data-server-id={store.id}
            title={commodore.name}
            onClick={() => openCommodore(commodore, null)}
          >
            <span className="side-bar-theater-anchor is-avatar" aria-hidden="true">
              <MongleAvatar base={look.base} tone={tone} role="commodore" state={commodore.run === "waiting" ? "awaiting" : commodore.run === "working" ? "running" : "idle"} size={32} label={commodore.name} decorative />
            </span>
            <span className="side-bar-theater-text">
              <span className="side-bar-theater-name">{commodore.name}</span>
              <span className="side-bar-theater-sub">{preview}</span>
            </span>
          </button>
        </div>
        {!compact && (commanders.length > 0 || moreCommanders > 0) ? (
          <div className="side-bar-commander-list" data-keep-objective-active="">
            <div className="commander-tab">
              <ol className="commander-tab-list side-bar-group-chips">
                {commanders.map((commander) => (
                  <CommanderRosterRow
                    key={commander.id}
                    commodoreId={commodore.id}
                    commander={commander}
                    blocked={isStopped}
                    onOpen={() => openCommodore(commodore, commander.id)}
                  />
                ))}
              </ol>
              {moreCommanders > 0 ? (
                <p className="side-console-more">{t("chrome.consoles.rosterMore", { count: String(moreCommanders) })}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </li>
    );
  };

  const emptyNote = isStopped
    ? null
    : attention.rosterStatus === "unsupported"
      ? t("screen.servers.rosterUnsupported")
      : attention.rosterStatus === "unavailable" && rows.length === 0
        ? t("screen.servers.rosterUnavailable")
        : attention.rosterStatus === "ok" && rows.length === 0
          ? t("screen.servers.emptyRoster")
          : null;

  return (
    <li
      className={`side-console${isStopped ? " is-blocked" : ""}${dim ? " is-dim" : ""}`}
      data-server-section={store.id}
      data-status={status}
    >
      <ServerSectionHead
        store={store}
        active={false}
        folded={!compact && folded}
        onToggleFold={onToggleFold}
        count={rows.length + (roster?.more ?? 0)}
        compact={compact}
        attention={attention}
      />
      {!compact && folded ? null : (
        <ol className="side-console-roster" aria-label={label}>
          {rows.map(renderCommodore)}
          {roster && roster.more > 0 && rows.length > 0 ? (
            <li className="side-console-more">{t("chrome.consoles.rosterMore", { count: String(roster.more) })}</li>
          ) : null}
          {!compact && rows.length === 0 ? (
            <li className="side-console-note">
              {emptyNote ? <p>{emptyNote}</p> : null}
              <div className="unified-machine-notice-actions">
                {status === "closed" ? (
                  <button type="button" className="side-console-enter" onClick={() => store.reopenByUser()}>
                    {t("screen.servers.reconnect")}
                  </button>
                ) : null}
                {status === "unauthorized" && runtime?.slots.connections.manage !== null ? (
                  <button type="button" className="side-console-enter" onClick={() => openAddServerModal()}>
                    {t("screen.status.repairSubmit")}
                  </button>
                ) : null}
                {status === "incompatible" ? (
                  <button type="button" className="side-console-enter" onClick={() => store.reopenByUser()}>
                    {t("screen.status.checkAgain")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="side-console-enter"
                  data-server-switch={store.id}
                  onClick={() => runtime?.servers.select(store.id)}
                >
                  {t("screen.servers.switchHere")}
                </button>
              </div>
            </li>
          ) : null}
        </ol>
      )}
    </li>
  );
}

export function SidebarAddServerRow({ compact }: { readonly compact: boolean }) {
  const t = useT();
  const slots = useOptionalScreenSlots();
  if (compact || !slots?.connections.manage) return null;

  return (
    <li className="side-console side-server-add-item">
      <button
        type="button"
        className="side-server-add-row"
        onClick={() => openAddServerModal()}
      >
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3.5v9M3.5 8h9" />
        </svg>
        <span>{t("screen.servers.addServer")}</span>
      </button>
    </li>
  );
}
