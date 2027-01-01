import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { PresenceDeviceKind } from "@fleet-console/protocol/foundation/presence/contract";
import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { useViewportFit } from "@fleet-console/ui/react";
import type { PresenceDeviceView } from "../../../../connection/index.js";
import { DeskContext } from "../../../../core/client/src/app/console-desk-context.js";
import { focusToolbarItemQuietly, ToolbarTipLayer } from "../../../../core/client/src/chrome/toolbar/toolbar-tip.js";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { getServerStorePresence, presenceDeviceName } from "../../../../core/client/src/runtime/server-presence.js";
import type { ServerStore } from "../../../../core/client/src/runtime/server-store.js";
import { useSideBarContentCompact } from "./objective-records-side-bar-store.js";
import "./sidebar-presence-avatars.css";

export function PresenceDeviceGlyph({ kind }: { readonly kind: PresenceDeviceKind }) {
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

const subscribeNone = () => () => {};
const noSnapshot = () => null;
const FADE_MS = 160;

export interface SidebarPresenceRow {
  readonly device: PresenceDeviceView;
  readonly leaveAt?: number;
}

/** Keep a departing device in its slot, but never carry a row across stores or negotiation boundaries. */
export function useSidebarPresence(store: ServerStore | null): readonly SidebarPresenceRow[] {
  const client = useMemo(() => store && getServerStorePresence(store), [store]);
  const snapshot = useSyncExternalStore(client?.subscribe ?? subscribeNone, client?.getSnapshot ?? noSnapshot, noSnapshot);
  const [list, setList] = useState<{ client: typeof client; rows: SidebarPresenceRow[] }>({ client, rows: [] });

  useLayoutEffect(() => {
    const rows: SidebarPresenceRow[] = snapshot?.supported ? snapshot.devices.map(device => ({ device })) : [];
    const fade = snapshot?.supported && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const leaveAt = performance.now() + FADE_MS;
    setList(previous => {
      if (!fade || previous.client !== client) return { client, rows };
      const live = new Set(rows.map(row => row.device.id));
      const merged = [...rows];
      previous.rows.forEach((row, index) => {
        if (!live.has(row.device.id)) merged.splice(index, 0, row.leaveAt ? row : { ...row, leaveAt });
      });
      return { client, rows: merged };
    });
  }, [client, snapshot]);

  // Other devices can keep sending activity during a fade. Never restart its clock.
  const deadline = list.rows.reduce((time, row) => Math.min(time, row.leaveAt ?? Infinity), Infinity);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => {
      const now = Math.max(deadline, performance.now());
      setList(previous => ({ ...previous, rows: previous.rows.filter(row => !row.leaveAt || row.leaveAt > now) }));
    }, deadline - performance.now());
    return () => window.clearTimeout(timer);
  }, [deadline]);

  return snapshot?.supported && list.client === client ? list.rows : [];
}

const DIAMETER = 28;
const STEP = 23; // 28px circle minus the 5px overlap.
const MAX_AVATARS = 4;

export function SidebarPresenceAvatars({ rows, open, onOpenChange, children }: {
  readonly rows: readonly SidebarPresenceRow[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  const t = useT();
  const onDesk = useContext(DeskContext) !== null;
  const compact = useSideBarContentCompact();
  const hostRef = useRef<HTMLSpanElement>(null);
  const stackRef = useRef<HTMLSpanElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const layerId = usePopupLayerId();
  const label = t("chrome.presence.devicesLabel");
  const [capacity, setCapacity] = useState(1);
  const [deskPopupPos, setDeskPopupPos] = useState<{ readonly left: number; readonly top: number } | null>(null);

  // Flex gives this lane only the space left by the window cutout and the fixed controls.
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || compact) return;
    const measure = () => {
      const width = host.getBoundingClientRect().width;
      setCapacity(Math.max(1, 1 + Math.floor((width - DIAMETER - 2) / STEP)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [compact]);

  useLayoutEffect(() => {
    if (!open || !onDesk) {
      setDeskPopupPos(null);
      return undefined;
    }
    const place = () => {
      const host = hostRef.current;
      const popup = popupRef.current;
      if (!host || !popup) return;
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(popup);
      const anchor = (compact ? host : host.closest<HTMLElement>(".conversation-side-actions") ?? host).getBoundingClientRect();
      const sidebar = compact ? host.closest<HTMLElement>(".objective-records-side-bar")?.getBoundingClientRect() : null;
      const popupWidth = popup.offsetWidth || 252;
      const popupHeight = popup.offsetHeight;
      const preferredLeft = compact ? (sidebar ? sidebar.right + 6 : anchor.right + 16) : anchor.right - popupWidth;
      const preferredTop = compact ? anchor.top : anchor.bottom + 5;
      const winLeft = Math.max(area.left + 8, Math.min(preferredLeft, area.right - popupWidth - 8));
      const winTop = Math.max(area.top + 8, Math.min(preferredTop, area.bottom - popupHeight - 8));
      setDeskPopupPos((prev) => (prev && prev.left === winLeft - origin.x && prev.top === winTop - origin.y
        ? prev
        : { left: winLeft - origin.x, top: winTop - origin.y }));
    };
    place();
    const unsubResize = subscribeConsoleAreaResize(place);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(place) : null;
    if (hostRef.current) observer?.observe(hostRef.current);
    if (popupRef.current) observer?.observe(popupRef.current);
    return () => {
      unsubResize();
      observer?.disconnect();
    };
  }, [compact, onDesk, open]);

  useViewportFit(popupRef, open);
  useLayoutEffect(() => {
    if (open) popupRef.current?.focus({ preventScroll: true });
  }, [open]);
  usePopupDismiss({
    open,
    layerId: onDesk ? layerId : undefined,
    surfaceRef: popupRef,
    anchorRefs: [stackRef],
    outsidePolicy: "topmost",
    onDismiss: reason => {
      onOpenChange(false);
      if (reason === "escape") {
        const button = trigger.current?.isConnected && !trigger.current.disabled
          ? trigger.current
          : stackRef.current?.querySelector<HTMLButtonElement>("button:enabled");
        if (button) focusToolbarItemQuietly(button);
      }
    },
  });

  const slots = compact ? 2 : capacity;
  const ordered = [...rows].sort((a, b) => Number(b.device.isSelf) - Number(a.device.isSelf));
  const iconSlots = ordered.length > slots ? slots - 1 : slots;
  const visible = ordered.slice(0, Math.min(MAX_AVATARS, iconSlots));
  const more = ordered.slice(visible.length).filter(row => !row.leaveAt).length;
  const buttonProps = {
    type: "button",
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-haspopup": "dialog",
    "data-toolbar-tip": "",
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      trigger.current = event.currentTarget;
      onOpenChange(!open);
    },
  } as const;
  const moreLabel = `${label} +${more}`;

  return (
    <span className="sidebar-presence-avatars" ref={hostRef} data-compact={compact}>
      <span className="sidebar-presence-stack" ref={stackRef} role="group" aria-label={label}>
        {visible.map(({ device, leaveAt }) => {
          const kind = t(`chrome.presence.kind.${device.kind}`);
          const name = presenceDeviceName(device, kind);
          const tip = [
            name, !name.includes(kind) && kind, device.isSelf && t("chrome.presence.thisDevice"),
            t(`chrome.presence.state.${device.state}`),
          ].filter(Boolean).join(" · ");
          return (
            <button
              key={device.id}
              {...buttonProps}
              className="sidebar-presence-avatar"
              aria-label={tip}
              title={tip}
              data-device-kind={device.kind}
              data-presence-state={device.state}
              data-presence-self={device.isSelf || undefined}
              data-presence-leaving={leaveAt ? true : undefined}
              disabled={leaveAt !== undefined}
              aria-hidden={leaveAt ? true : undefined}
            >
              <PresenceDeviceGlyph kind={device.kind} />
              <span className="sidebar-emblem-presence-dot" data-presence-state={device.state} aria-hidden="true" />
            </button>
          );
        })}
        {more > 0 && (
          <button
            {...buttonProps}
            className="sidebar-presence-avatar sidebar-presence-more"
            data-overflow={more}
            aria-label={moreLabel}
            title={moreLabel}
          >+{more}</button>
        )}
      </span>
      <ToolbarTipLayer rootRef={stackRef} />
      {(() => {
        const popover = open ? (
          <div
            id={id}
            ref={popupRef}
            className="sidebar-presence-popover"
            role="dialog"
            tabIndex={-1}
            aria-label={label}
            style={onDesk ? {
              position: "fixed",
              left: `${deskPopupPos?.left ?? 8}px`,
              top: `${deskPopupPos?.top ?? 8}px`,
              right: "auto",
              bottom: "auto",
              visibility: deskPopupPos === null ? "hidden" : undefined,
            } : undefined}
          >
            <div className="sidebar-emblem-menu-head">{label}</div>
            {children}
          </div>
        ) : null;
        return onDesk ? <PopupPortal open={open} layerId={layerId} mode="modal">{popover}</PopupPortal> : popover;
      })()}
    </span>
  );
}
