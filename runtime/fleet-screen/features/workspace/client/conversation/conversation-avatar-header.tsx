import type { ReactNode } from "react";

import { objectiveRecordAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type { ConsoleState, ObjectiveRecord } from "../../../../core/client/src/integration/types.js";
import type { ObjectiveCluster } from "../../../objectives/shared/objective-clusters.js";
import type { ConversationPillTakeover } from "../../shared/conversation-pill.js";
import type { ConversationAvatarHeaderConfig, ConversationHeaderMember } from "../../shared/conversation-surfaces.js";
import { KeyedAvatar, objectiveRecordMongleState } from "../avatars.js";
import { ConversationPill } from "./pill-takeover.js";

/** 데스크톱 아바타 헤더의 대표(사령관·지휘관) 및 구성원 아바타 크기. */
const LEAD_AVATAR_SIZE = 48;
const MEMBER_AVATAR_SIZE = 32;
/** 구성원이 이 수 이상이면 아바타 간격을 좁혀 겹침 없이 한 줄에 담는다(툴팁은 overflow: visible 유지). */
const DENSE_MEMBER_THRESHOLD = 8;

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
  formatLedgerAria,
  formatCrewAria,
  onSelectMember,
}: {
  readonly rootId: string;
  readonly cluster: ObjectiveCluster | null;
  readonly nested: readonly ObjectiveRecord[];
  readonly state: Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">;
  readonly clusters: readonly ObjectiveCluster[];
  readonly activeMemberId: string | null;
  readonly formatLedgerAria: (name: string) => string;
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
    ariaLabel: member.hasSession ? formatLedgerAria(member.name) : formatCrewAria(member.name),
    onPress: () => onSelectMember(member),
  }));
}

export interface ConversationAvatarHeaderProps {
  readonly config: ConversationAvatarHeaderConfig;
  readonly title: string;
  /** 구성원 원장 보기 표시(`› 구성원명`) 등 이름 알약 안의 보조 표기. */
  readonly subtitle?: ReactNode;
  readonly label: string;
  readonly groupAriaLabel?: string;
  readonly takeover: ConversationPillTakeover | null;
  readonly leadChip?: ReactNode;
  readonly onPress: () => void;
  readonly onLeadPress?: () => void;
}

/**
 * 데스크톱·브라우저 대화의 낮은 아바타 헤더 — 모바일 초상 헤더(`.mobile-portrait-*`)와 같은 시각 어휘를 따른다:
 * 독립된 몽글 아바타가 위로 서고, 아래 둥근 이름 알약(`ConversationPill`)이 아바타 밑과 살짝 겹쳐 선다.
 * 지휘관 대화에서는 지휘관 아바타를 크게, 구성원 전원 아바타를 나란히 세워 호버·키보드 포커스마다 개별 이름을 드러낸다.
 */
export function ConversationAvatarHeader({
  config,
  title,
  subtitle = null,
  label,
  groupAriaLabel,
  takeover,
  leadChip,
  onPress,
  onLeadPress,
}: ConversationAvatarHeaderProps) {
  const members = config.members ?? [];
  const hasMembers = members.length > 0;
  const dense = members.length >= DENSE_MEMBER_THRESHOLD;
  const lead = config.lead;
  const leadAria = lead.ariaLabel ?? (lead.tooltip ? `${lead.tooltip} · ${label}` : label);
  const handleLeadPress = onLeadPress ?? onPress;

  return (
    <div
      className={`conversation-avatar-header${hasMembers ? " has-members" : ""}${dense ? " is-dense" : ""}`}
      data-avatar-header=""
    >
      <div
        className="conversation-avatar-stage"
        role={hasMembers ? "group" : undefined}
        aria-label={hasMembers ? groupAriaLabel : undefined}
      >
        <button
          type="button"
          className="conversation-avatar-item is-lead"
          aria-label={leadAria}
          onClick={handleLeadPress}
        >
          <span className="conversation-avatar-figure">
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
          </span>
          {lead.tooltip ? <span className="conversation-avatar-tip" aria-hidden="true">{lead.tooltip}</span> : null}
        </button>
        {members.map((member) => {
          const memberAria = member.ariaLabel ?? member.name;
          return (
            <button
              key={member.id}
              type="button"
              className={`conversation-avatar-item is-member${member.active ? " is-active" : ""}`}
              aria-label={memberAria}
              aria-pressed={member.active ? true : undefined}
              onClick={member.onPress}
            >
              <span className="conversation-avatar-figure">
                <KeyedAvatar
                  avatarKey={member.avatarKey}
                  role={member.role ?? "member"}
                  state={member.state}
                  activityObjectiveId={member.activityObjectiveId}
                  size={MEMBER_AVATAR_SIZE}
                  label={member.name}
                  decorative
                  className="conversation-avatar-member-mark"
                />
              </span>
              <span className="conversation-avatar-tip" aria-hidden="true">{member.name}</span>
            </button>
          );
        })}
      </div>
      <ConversationPill
        className="conversation-avatar-pill"
        takeover={takeover}
        onPress={onPress}
        label={label}
        lead={leadChip}
      >
        <span className="conversation-pill-title">{title}</span>
        {subtitle}
      </ConversationPill>
    </div>
  );
}
