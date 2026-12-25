import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

import { getConsoleAreaRect, getFixedOrigin, subscribeConsoleAreaResize } from "@fleet-console/ui/console-area";
import { PopupPortal, usePopupDismiss, usePopupLayerId } from "@fleet-console/ui/popup-layer";
import { useViewportFit } from "@fleet-console/ui/react";
import { objectiveRecordAvatarKey, type MongleRole } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useT } from "../../../../core/client/src/i18n/index.js";
import type { ConsoleState, ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import { ChevronGlyph } from "../../../../foundation/ui/react.js";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import type { ConversationPillTakeover } from "../../shared/conversation-pill.js";
import type { ConversationAvatarHeaderConfig, ConversationHeaderMember } from "../../shared/conversation-surfaces.js";
import { useAvatarAccent } from "../avatar-accent.js";
import { KeyedAvatar, objectiveRecordMongleState } from "../avatars.js";
import { ClusterRowAvatar } from "../sidebar/side-bar-cluster-row.js";
import { ConversationPill } from "./pill-takeover.js";
import { AvatarContextPill } from "./context-rail/avatar-context-pill.js";
import { useContextFlyout } from "./context-rail/store.js";

/** 데스크톱 아바타 헤더의 대표(사령관·지휘관·태스크포스) 무대 크기. */
const LEAD_AVATAR_SIZE = 80;

/** 첫 등장 전환 — 무대가 떠난 자리에서 제자리로 오르고, 이름표는 무대가 거의 닿을 무렵 피어난다. */
const ENTRANCE_RISE_MS = 720;
const ENTRANCE_PILL_DELAY_MS = 440;
const ENTRANCE_PILL_MS = 320;
/** `--ease-glide` 와 같은 곡선 — 천천히 떠올라 고르게 내려앉는다. Web Animations 는 CSS 변수를 읽지 못해 값으로 둔다. */
const ENTRANCE_EASING = "cubic-bezier(0.4, 0.14, 0.2, 1)";

function entranceReduced(doc: Document): boolean {
  if (doc.documentElement.dataset.reduceMotion === "on") return true;
  const win = doc.defaultView;
  return typeof win?.matchMedia === "function" && win.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 헤더가 처음 설 때 한 번 — `entranceFrom` 이 준 자리·크기에서 무대를 제자리로 옮기고(FLIP: transform 만 쓰고 배치는 건드리지 않는다),
 * 아래 이름표를 이어서 피워 낸다. 출발 자리는 마운트 때 한 번만 읽고 붙들어 둔다(개발 모드의 효과 재실행에도 같은 자리에서 다시 시작한다).
 */
function useAvatarHeaderEntrance(headerRef: RefObject<HTMLDivElement | null>, entranceFrom: ConversationAvatarHeaderConfig["entranceFrom"]): void {
  const readOrigin = useRef(entranceFrom);
  readOrigin.current = entranceFrom;
  const origin = useRef<DOMRectReadOnly | null | undefined>(undefined);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    if (origin.current === undefined) {
      try {
        origin.current = readOrigin.current?.() ?? null;
      } catch {
        origin.current = null;
      }
    }
    const from = origin.current;
    if (from === null || from.width <= 0 || from.height <= 0 || typeof header.animate !== "function" || entranceReduced(header.ownerDocument)) return;
    const stage = header.querySelector<HTMLElement>(":scope > .conversation-avatar-stage");
    if (!stage) return;
    const to = stage.getBoundingClientRect();
    if (to.width <= 0 || to.height <= 0) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const scale = from.width / to.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.01) return;
    const animations: Animation[] = [
      stage.animate(
        [{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: "none" }],
        { duration: ENTRANCE_RISE_MS, easing: ENTRANCE_EASING },
      ),
    ];
    const pill = header.querySelector<HTMLElement>(":scope > .conversation-pill");
    if (pill) {
      animations.push(pill.animate(
        [{ opacity: 0, transform: "translateY(-6px) scale(0.94)" }, { opacity: 1, transform: "none" }],
        { duration: ENTRANCE_PILL_MS, delay: ENTRANCE_PILL_DELAY_MS, easing: ENTRANCE_EASING, fill: "backwards" },
      ));
    }
    return () => {
      for (const animation of animations) animation.cancel();
    };
  }, [headerRef]);
}

export interface ResolvedObjectiveRosterMember {
  readonly id: string;
  readonly name: string;
  readonly hasSession: boolean;
}

/**
 * 목표 묶음 헤더에 세울 구성원 명단 — `cluster.conversation?.members` → `cluster.members`(비-pending, 명부 order 순)
 * → `nestedObjectiveRecords`(생성 순)에서 지휘관(`rootId`)을 제외하고 중복 없이 전원 수집한다.
 * 세션이 아직 없는 구성원도 누락 없이 포함한다.
 */
export function resolveObjectiveRosterMembers(
  rootId: string,
  cluster: ObjectiveCluster | null,
  nested: readonly Pick<ObjectiveRecord, "id" | "title" | "ts">[],
): readonly ResolvedObjectiveRosterMember[] {
  const nestedIds = new Set(nested.map((candidate) => candidate.id));
  const seen = new Set<string>([rootId]);
  const result: ResolvedObjectiveRosterMember[] = [];

  for (const member of cluster?.conversation?.members ?? []) {
    const id = member.objectiveId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = member.name.trim() || id.slice(0, 6);
    result.push({ id, name, hasSession: nestedIds.has(id) });
  }

  const sortedClusterMembers = [...(cluster?.members ?? [])]
    .filter((member) => !member.pending && Boolean(member.objectiveId))
    .sort((left, right) => (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER));
  for (const member of sortedClusterMembers) {
    const id = member.objectiveId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = (member.name?.trim() || member.label.trim()) || id.slice(0, 6);
    result.push({ id, name, hasSession: nestedIds.has(id) });
  }

  const sortedNested = [...nested].sort(
    (left, right) => left.ts.createdAt - right.ts.createdAt || left.id.localeCompare(right.id),
  );
  for (const candidate of sortedNested) {
    if (seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const name = candidate.title.trim() || candidate.id.slice(0, 6);
    result.push({ id: candidate.id, name, hasSession: true });
  }

  return result;
}

/** `ConversationColumn`의 목표 묶음에서 아바타 헤더 구성원 목록을 완성한다. */
export function buildObjectiveHeaderMembers({
  rootId,
  cluster,
  nested,
  state,
  clusters,
  activeMemberId,
  formatCrewAria,
  onSelectMember,
}: {
  readonly rootId: string;
  readonly cluster: ObjectiveCluster | null;
  readonly nested: readonly ObjectiveRecord[];
  readonly state: Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">;
  readonly clusters: readonly ObjectiveCluster[];
  readonly activeMemberId: string | null;
  readonly formatCrewAria: (name: string) => string;
  readonly onSelectMember: (member: ResolvedObjectiveRosterMember) => void;
}): readonly ConversationHeaderMember[] {
  return resolveObjectiveRosterMembers(rootId, cluster, nested).map((member) => ({
    id: member.id,
    name: member.name,
    avatarKey: objectiveRecordAvatarKey(member.id),
    role: "member",
    state: objectiveRecordMongleState(member.id, state, clusters),
    activityObjectiveId: member.hasSession ? member.id : null,
    active: activeMemberId === member.id,
    ariaLabel: formatCrewAria(member.name),
    onPress: () => onSelectMember(member),
  }));
}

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

export interface ConversationAvatarLeadTrigger {
  readonly label: string;
  readonly expanded?: boolean;
  readonly active?: boolean;
  readonly buttonRef?: RefObject<HTMLButtonElement | null>;
  readonly onPress: () => void;
  readonly badge?: ReactNode;
  readonly testAttr?: string;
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
  /** 단독 아바타 호스트 상호작용(컴패니언 프로필·전환 팝오버 등). */
  readonly leadTrigger?: ConversationAvatarLeadTrigger | undefined;
  /** 호스트 보조 배지(컴패니언 원격·WSL 서버 표시 등). */
  readonly hostAccessory?: ReactNode;
}

/**
 * 데스크톱·브라우저 대화의 부유 아바타 헤더 — 3화면 모두 대화 영역 정중앙 위에 부유하는 80×80 아바타 무대와
 * 30px 알칩(`margin-top: -14px`, 총 0..96px) 정체성을 공유한다.
 * - 사령관: 80×80 단독 아바타 + `AvatarContextPill`
 * - 지휘관 목표: 좌측 사이드바 `ClusterRowAvatar` 재사용(69px 지휘관 + 최대 3명 37px 미니) + `N명 ▾` 명단 팝오버
 * - 태스크포스: 좌측 사이드바 `TaskforceStack` 재사용(80×80 대각/역삼각/2×2) + `방 이름 · N명 ▾` 명단 팝오버 + 프로필·폭 컨트롤
 */
export function ConversationAvatarHeader({
  config,
  title,
  subtitle = null,
  controls = null,
  groupAriaLabel,
  takeover,
  externalOverlayOpen = false,
  onRosterOpen,
  leadTrigger,
  hostAccessory = null,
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
  useAvatarHeaderEntrance(headerRef, config.entranceFrom);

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
              ) : leadTrigger ? (
                <button
                  ref={leadTrigger.buttonRef}
                  type="button"
                  className={`conversation-avatar-lead-trigger${leadTrigger.active ? " is-active" : ""}`}
                  aria-haspopup="dialog"
                  aria-expanded={leadTrigger.expanded}
                  aria-label={leadTrigger.label}
                  title={leadTrigger.label}
                  {...(leadTrigger.testAttr ? { [leadTrigger.testAttr]: "true" } : {})}
                  onClick={leadTrigger.onPress}
                >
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
                </button>
              ) : (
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
              )}
            </span>
            {leadTrigger?.badge}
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
      {hostAccessory}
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
