import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { useViewportFit } from "@fleet-console/ui/react";
import type { MongleRole } from "@fleet-console/protocol/features/commodore/shared/avatars";
import { useT } from "../../../../core/client/src/i18n/index.js";
import { ChevronGlyph } from "../../../../foundation/ui/react.js";
import type { ConversationPillTakeover } from "../../shared/conversation-pill.js";
import type { ConversationAvatarHeaderConfig, ConversationHeaderMember } from "../../shared/conversation-surfaces.js";
import { useAvatarAccent } from "../../../commodore/client/avatars/avatar-accent.js";
import { KeyedAvatar } from "../../../commodore/client/avatars/avatars.js";
import { ClusterRowAvatar } from "../sidebar/side-bar-cluster-row.js";
import { ConversationPill } from "./pill-takeover.js";
import { AvatarContextPill } from "./context-rail/avatar-context-pill.js";
import { useContextFlyout } from "./context-rail/store.js";

/** 데스크톱 아바타 헤더의 대표(사령관·지휘관·태스크포스) 무대 크기. */
const LEAD_AVATAR_SIZE = 80;

function roleLabelOf(role: MongleRole | undefined, t: ReturnType<typeof useT>): string {
  if (role === "commander") return t("conversation.pill.roleCommander");
  if (role === "commodore") return t("conversation.pill.roleCommodore");
  return t("conversation.pill.roleMember");
}

function ConversationRosterPopover({ title, subtitle, entries, anchorRef, triggerRef, onClose }: {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly entries: readonly ConversationHeaderMember[];
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onClose: () => void;
}) {
  const t = useT();
  const layerId = usePopupLayerId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const anchorRefs = useMemo(() => [triggerRef] as const, [triggerRef]);

  useLayoutEffect(() => {
    const popover = popoverRef.current;
    const anchor = anchorRef.current;
    if (!popover || !anchor) return;
    const place = () => {
      const area = getConsoleAreaRect();
      const origin = getFixedOrigin(popover);
      const pill = anchor.querySelector<HTMLElement>(".conversation-pill-host") ?? anchor;
      const pillRect = pill.getBoundingClientRect();
      const maxWidth = Math.max(200, Math.min(350, area.width - 24));
      popover.style.width = `${Math.round(maxWidth)}px`;
      const width = popover.getBoundingClientRect().width || maxWidth;
      const center = pillRect.left + pillRect.width / 2;
      const left = Math.max(area.left + 12, Math.min(center - width / 2, area.right - 12 - width));
      const top = Math.min(pillRect.bottom + 8, Math.max(area.top + 8, area.bottom - 180));
      popover.style.left = `${Math.round(left - origin.x)}px`;
      popover.style.top = `${Math.round(top - origin.y)}px`;
      const maxPopoverHeight = Math.max(160, Math.min(420, Math.round(area.bottom - top - 16)));
      popover.style.maxHeight = `${maxPopoverHeight}px`;
      if (listRef.current) {
        listRef.current.style.maxHeight = `${Math.max(100, maxPopoverHeight - 62)}px`;
      }
    };
    place();
    const unsubResize = subscribeConsoleAreaResize(place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(anchor);
    return () => {
      unsubResize();
      observer?.disconnect();
    };
  }, [anchorRef]);

  useViewportFit(popoverRef, true);
  usePopupDismiss({
    open: true,
    layerId,
    surfaceRef: popoverRef,
    anchorRefs,
    outsidePolicy: "topmost",
    onDismiss: (reason) => {
      onClose();
      if (reason === "escape") triggerRef.current?.focus({ preventScroll: true });
    },
  });

  return (
    <PopupPortal open layerId={layerId} mode="modal">
      <div
        ref={popoverRef}
        className="conversation-roster-popover"
        role="dialog"
        aria-label={title}
      >
        <header className="conversation-roster-head">
          <div className="conversation-roster-head-copy">
            <strong className="conversation-roster-title">{title}</strong>
            {subtitle ? <span className="conversation-roster-sub">{subtitle}</span> : null}
          </div>
          <button
            type="button"
            className="conversation-roster-close"
            aria-label={t("conversation.pill.rosterClose")}
            onClick={() => {
              onClose();
              triggerRef.current?.focus({ preventScroll: true });
            }}
          >
            ✕
          </button>
        </header>
        <div ref={listRef} className="conversation-roster-list" role="list">
          {entries.map((entry) => {
            const roleLabel = roleLabelOf(entry.role, t);
            const interactive = typeof entry.onPress === "function";
            const rowContent = (
              <>
                <span className="conversation-roster-avatar" aria-hidden="true">
                  <KeyedAvatar
                    avatarKey={entry.avatarKey}
                    role={entry.role ?? "member"}
                    state={entry.state}
                    activityObjectiveId={entry.activityObjectiveId}
                    size={28}
                    label=""
                    decorative
                  />
                </span>
                <span className="conversation-roster-meta">
                  <span className="conversation-roster-name">{entry.name}</span>
                  <span className="conversation-roster-role">{roleLabel}</span>
                </span>
                {entry.active ? <span className="conversation-roster-active-dot" aria-hidden="true" /> : null}
              </>
            );
            if (!interactive) {
              return (
                <div key={entry.id} role="listitem" className={`conversation-roster-row${entry.active ? " is-selected" : ""}`}>
                  {rowContent}
                </div>
              );
            }
            return (
              <button
                key={entry.id}
                type="button"
                role="listitem"
                className={`conversation-roster-row is-interactive${entry.active ? " is-selected" : ""}`}
                aria-label={entry.ariaLabel ?? entry.name}
                aria-pressed={entry.active ? true : undefined}
                onClick={() => {
                  onClose();
                  entry.onPress?.();
                }}
              >
                {rowContent}
              </button>
            );
          })}
        </div>
      </div>
    </PopupPortal>
  );
}

export interface ConversationAvatarHeaderProps {
  readonly config: ConversationAvatarHeaderConfig;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  /** 이름 알약 오른쪽 컨트롤(태스크포스 프로필 수정·대화 폭 전환 등). */
  readonly controls?: ReactNode;
  readonly groupAriaLabel?: string;
  readonly takeover: ConversationPillTakeover | null;
  /** 상위 표면에서 프로필 팝오버 등이 열릴 때 명단 팝오버를 상호 배타적으로 닫는다. */
  readonly externalOverlayOpen?: boolean;
  readonly onRosterOpen?: () => void;
}

/** 제독을 쓸 수 없는 서버의 사령관·시작 전 목표·태스크포스 머리. */
export function ConversationAvatarHeader({
  config,
  title,
  subtitle = null,
  controls = null,
  groupAriaLabel,
  takeover,
  externalOverlayOpen = false,
  onRosterOpen,
}: ConversationAvatarHeaderProps) {
  const t = useT();
  const members = config.members ?? [];
  const lead = config.lead;
  const stage = config.stage;
  const roster = config.roster;
  const leadAccent = useAvatarAccent(lead && (config.titleTone || config.section) ? lead.key : null);
  const rosterEntries = useMemo<readonly ConversationHeaderMember[]>(() => {
    if (roster?.leadEntry) return [roster.leadEntry, ...members];
    return members;
  }, [roster?.leadEntry, members]);
  const hasRoster = !config.context && !takeover && rosterEntries.length > 0;
  const rosterCount = roster?.count ?? (lead ? 1 + members.length : members.length);
  const triggerMode = roster?.triggerMode ?? (stage ? "pill" : "chip");
  const [rosterOpen, setRosterOpen] = useState(false);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const rosterTriggerRef = useRef<HTMLButtonElement | null>(null);
  const { flyout: contextRailFlyout, set: setContextFlyout } = useContextFlyout();

  const closeRoster = useCallback(() => setRosterOpen(false), []);
  const toggleRoster = useCallback(() => {
    setRosterOpen((open) => {
      const next = !open;
      if (next) {
        setContextFlyout(null);
        onRosterOpen?.();
      }
      return next;
    });
  }, [onRosterOpen]);

  useEffect(() => {
    if (contextRailFlyout !== null || externalOverlayOpen || !hasRoster) setRosterOpen(false);
  }, [contextRailFlyout, externalOverlayOpen, hasRoster]);

  const countText = t(rosterCount === 1 ? "conversation.pill.rosterCount_one" : "conversation.pill.rosterCount_other", { count: rosterCount });
  const rosterAria = t("conversation.pill.rosterAria", { count: rosterCount });
  const rosterDialogTitle = t("conversation.pill.rosterTitle", { count: rosterCount });
  const rosterSubtitle = roster?.subtitle ?? (stage ? t("conversation.pill.rosterSubtitleTaskforce") : t("conversation.pill.rosterSubtitleObjective"));

  const hasMembers = members.length > 0;
  const stageLayout = stage ? "stage" : hasMembers ? "cluster" : "single";

  const pillControls = triggerMode === "chip" && hasRoster ? (
    <>
      <button
        ref={rosterTriggerRef}
        type="button"
        className="conversation-avatar-roster-chip"
        aria-expanded={rosterOpen}
        aria-label={rosterAria}
        onClick={toggleRoster}
      >
        <span className="conversation-avatar-roster-count">{countText}</span>
        <ChevronGlyph direction="down" className="conversation-avatar-roster-chev" />
      </button>
      {controls}
    </>
  ) : controls;

  const leadAvatar = !stage && lead && !hasMembers ? (
    <KeyedAvatar
      avatarKey={lead.key}
      role={lead.role}
      state={lead.state ?? "idle"}
      activityObjectiveId={lead.activityObjectiveId}
      size={LEAD_AVATAR_SIZE}
      label={lead.label}
      decorative
      figure={lead.role === "commodore"}
      className="conversation-pill-mark"
    />
  ) : null;

  return (
    <div
      ref={headerRef}
      className={`conversation-avatar-header${hasMembers ? " has-members" : ""}`}
      style={leadAccent}
      data-avatar-header=""
      data-avatar-layout={stageLayout}
    >
      <div
        className="conversation-avatar-stage"
        role={hasMembers || Boolean(stage) ? "group" : undefined}
        aria-label={hasMembers || Boolean(stage) ? groupAriaLabel : undefined}
      >
        {stage ? (
          <div className="conversation-avatar-item is-stage">
            {stage}
          </div>
        ) : lead ? (
          <div className="conversation-avatar-item is-lead">
            <span className="conversation-avatar-figure">
              {hasMembers ? (
                <ClusterRowAvatar
                  variant="header"
                  lead={{
                    key: lead.key,
                    role: lead.role,
                    state: lead.state ?? "idle",
                    label: lead.label,
                    activityObjectiveId: lead.activityObjectiveId,
                    figure: lead.role === "commodore",
                  }}
                  members={members}
                  size={LEAD_AVATAR_SIZE}
                  decorative
                />
              ) : leadAvatar}
            </span>
            {lead.tooltip ? <span className="conversation-avatar-tip" aria-hidden="true">{lead.tooltip}</span> : null}
          </div>
        ) : null}
      </div>
      {config.context && !takeover && (lead || stage) ? (
        <AvatarContextPill
          key={config.context.id}
          session={config.context}
          avatarKey={lead?.key ?? null}
          section={config.section}
          titleTone={config.titleTone}
        />
      ) : (
        <ConversationPill
          className="conversation-avatar-pill"
          takeover={takeover}
          onPress={triggerMode === "pill" && hasRoster ? toggleRoster : undefined}
          expanded={triggerMode === "pill" && hasRoster ? rosterOpen : undefined}
          buttonRef={triggerMode === "pill" && hasRoster ? rosterTriggerRef : undefined}
          label={triggerMode === "pill" && hasRoster ? rosterAria : undefined}
          controls={pillControls}
        >
          {config.section ? (
            <span className="group-chat-section-tag conversation-avatar-section-tag" title={config.section}>
              {config.section}
            </span>
          ) : null}
          <span className={`conversation-pill-title${config.titleTone ? " is-avatar-tone" : ""}`}>{title}</span>
          {subtitle}
          {triggerMode === "pill" && hasRoster ? (
            <>
              <span className="conversation-pill-sub conversation-avatar-roster-count">· {countText}</span>
              <ChevronGlyph direction="down" className="conversation-avatar-roster-chev" />
            </>
          ) : null}
        </ConversationPill>
      )}
      {rosterOpen && hasRoster ? (
        <ConversationRosterPopover
          title={rosterDialogTitle}
          subtitle={rosterSubtitle}
          entries={rosterEntries}
          anchorRef={headerRef}
          triggerRef={rosterTriggerRef}
          onClose={closeRoster}
        />
      ) : null}
    </div>
  );
}
