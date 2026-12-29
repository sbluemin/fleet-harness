import { SwarmGlyph } from "../../../../../objectives/client/swarm-glyph.js";
import type { ConversationParticipant, ConversationSpeaker, GroupTimelineEntry, GroupTimelineSnapshot } from "../../../../shared/conversation/types.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { commodoreAvatarKey, mongleBase, mongleStateOf, objectiveRecordAvatarKey, type MongleRole, type MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { ObjectiveCluster } from "../../../../../objectives/shared/objective-clusters.js";
import * as React from "react";

import { reuseEqual, reuseRows } from "../../../../../../core/client/src/runtime/reuse-equal.js";

import { useConsoleState } from "../../../../../../core/client/src/hooks/use-store.js";
import type { ConsoleState } from "../../../../../../core/client/src/integration/types.js";
import { KeyedAvatar, objectiveRecordMongleState } from "../../../../../commodore/client/avatars/avatars.js";
import { resolveMongleLook, useAvatarBook } from "../../../../../commodore/client/avatars/avatar-events.js";
import { useConversationClusters, useConversationSubject } from "../../../../../workbench/client/conversation/conversation-slots.js";
import { AdmiralAvatar } from "../../../../../admiral/client/admiral-avatar.js";
import { getGroupT } from "./group-chat-i18n.js";

/**
 * 발화자 표식 — 그룹 대화의 말풍선·위임 줄·진행 줄·구성원 탭이 같은 표식을 쓴다.
 *
 * Objective 이 있는 발화자는 사이드바와 같은 몽글 아바타로 선다 — 같은 지휘관·구성원이 목록과 대화에서 다른 얼굴이면 사람이 둘을
 * 잇지 못한다. 사람과 Objective 이 없는 발화자만 첫 글자 칩이고, 구성원 톤(`{number, tone}`)은 이름 잉크가 그대로 쓴다.
 */
const TONES = new Set(["teal", "amber", "plum", "moss", "cerulean", "rose", "indigo", "crimson"]);

export function speakerTone(speaker: ConversationSpeaker): string | null {
  const tone = speaker.mark?.tone;
  return (speaker.kind === "member" || speaker.kind === "commodore") && tone && TONES.has(tone) ? tone : speaker.kind === "member" ? "teal" : null;
}

/** 같은 발화자를 가리키는 좌표 — 정지 대상의 키. 사람에게는 Objective 이 없다. */
export function speakerKey(speaker: ConversationSpeaker): string {
  return speaker.commodoreId ? `commodore:${speaker.commodoreId}` : speaker.objectiveId ?? `${speaker.kind}:${speaker.name}`;
}


/**
 * 사령관 표식이 쓸 사령관 UUID — 가운데 칸에 Objective 이 없는 플러그인 대화(사령관 기록)는 대화 subject 가 없으므로 그 대화가 직접 준다.
 */
export const ConversationCommodoreContext = React.createContext<string | null>(null);

/** 사령관 발화자의 얼굴 열쇠 — 대화 subject 의 사령관, 없으면 대화가 준 사령관. 둘 다 없으면 null(첫 글자 칩). */
export function useCommodoreSpeakerKey(): string | null {
  const subject = useConversationSubject();
  const given = React.useContext(ConversationCommodoreContext);
  const commodoreId = subject?.commodoreId ?? given;
  return commodoreId ? commodoreAvatarKey(commodoreId) : null;
}

/**
 * 발화자의 몽글 아바타 — 지휘관·일반 Objective 은 안테나, 구성원은 베이스만, 사령관은 별 배지. 사람과 Objective 이 없는 발화자는
 * 중립 첫 글자다. 모습은 Console 아바타 책에서 읽는다. 사령관은 카드·목록과 같은 사령관 UUID 열쇠(`commodoreAvatarKey`)다.
 *
 * `acting` 이면 작업 중인 Objective 표식이 사이드바와 같은 축(`useObjectiveMongleActivity`)으로 지금 하는 일(생각·읽기·편집…)을
 * 연기한다. 진행 줄만 켠다 — 지난 말풍선 표식은 그 말의 자리라 연기하지 않는다. 사령관은 Objective 이 없어 기본 리듬이다.
 */
const MARK_PX = { sm: 16, md: 22, lg: 32 } as const;

export function SpeakerMark({ speaker, size = "md", state = "idle", acting = false }: {
  readonly speaker: ConversationSpeaker;
  readonly size?: keyof typeof MARK_PX;
  readonly state?: MongleState;
  readonly acting?: boolean;
}) {
  const commodoreKey = useCommodoreSpeakerKey();
  const sizeClass = size === "md" ? " group-chat-mark" : ` group-chat-mark is-${size}`;
  if (speaker.kind === "commodore" && speaker.commodoreId === "admiral") {
    return <AdmiralAvatar state={state === "running" ? "working" : state === "error" ? "attention" : "idle"} hat="crown" size={MARK_PX[size]} decorative className={sizeClass.trim()} />;
  }
  const key = speaker.kind === "commodore" ? (speaker.commodoreId ? commodoreAvatarKey(speaker.commodoreId) : commodoreKey) : speaker.kind !== "human" && speaker.objectiveId ? objectiveRecordAvatarKey(speaker.objectiveId) : null;
  if (key) {
    const role: MongleRole = speaker.kind === "commodore" ? "commodore" : speaker.kind === "member" ? "member" : "commander";
    const activityObjectiveId = acting && speaker.kind !== "commodore" ? speaker.objectiveId : null;
    return <KeyedAvatar avatarKey={key} role={role} state={state} activityObjectiveId={activityObjectiveId} size={MARK_PX[size]} label={speaker.name} decorative className={sizeClass.trim()} placement="transcript" />;
  }
  const letter = Array.from(speaker.name.trim())[0] ?? "?";
  const tone = speakerTone(speaker);
  if (tone) return <span className={`cluster-member-glyph is-tone-${tone}${sizeClass}`} aria-hidden="true">{letter}</span>;
  return <span className={`cluster-member-glyph is-neutral${sizeClass}`} aria-hidden="true">{letter}</span>;
}

/**
 * 참여자의 지금 얼굴 — 구성원 탭과 말풍선의 최신 표식이 같은 기준으로 고른다. Objective 이 있는 참여자는 다른 표면과 같은
 * Console 공개 활동 축(지휘관은 구성원 활동을 끌어올린 팀 값)과 묶음의 검토 대기·결정 요청·임무 완료로, 사령관과 Objective 이
 * 없는 참여자는 그룹 스냅숏의 참여자 활동으로 고른다.
 */
export function participantMongleState(
  speaker: ConversationSpeaker,
  activity: ConversationParticipant["activity"] | undefined,
  state: Pick<ConsoleState, "objectiveRecords" | "nestedObjectiveRecords" | "objectiveRecordRuntime">,
  clusters: readonly ObjectiveCluster[],
): MongleState {
  if (speaker.kind !== "commodore" && speaker.kind !== "human" && speaker.objectiveId) return objectiveRecordMongleState(speaker.objectiveId, state, clusters);
  return mongleStateOf({ activity: activity === undefined || activity === "unknown" ? null : activity });
}

/**
 * 발화자의 지금 상태를 보이는 표식 — 그 발화자의 가장 최근 말풍선 묶음 머리에만 선다. 지난 묶음의 표식은 그 말의 자리라
 * 쉼(idle)으로 둔다. Console 상태를 구독하므로 최신 머리 몇 개에만 쓴다.
 */
export function LiveSpeakerMark({ speaker, participants }: { readonly speaker: ConversationSpeaker; readonly participants: readonly ConversationParticipant[] }) {
  const state = useConsoleState();
  const clusters = useConversationClusters();
  const key = speakerKey(speaker);
  const activity = participants.find((participant) => speakerKey(participant.speaker) === key)?.activity;
  return <SpeakerMark speaker={speaker} state={participantMongleState(speaker, activity, state, clusters)} />;
}

/** 이름 잉크 vars의 단일 출처 — `SpeakerName` 인라인과 말풍선 행(`.group-chat-agent`)이 같은 값을 싣는다.
 * TF 테두리(`taskforce.css`)는 행 vars에서, 이름은 자기 인라인에서 같은 식으로 읽어 어긋나지 않는다. */
export function speakerNameStyle(tone: string | null): React.CSSProperties | undefined {
  return tone ? { "--speaker-name-ink": `var(--id-${tone})`, "--speaker-name-face": `var(--mongle-${tone})` } as React.CSSProperties : undefined;
}

/**
 * 발화자의 소속(사령관의 사이드바 섹션) — 대화가 준 경우에만 말풍선 머리 이름 앞에 그 이름 잉크의 칩으로 선다.
 * 주지 않는 대화(지휘관·구성원)는 이름만이다.
 */
export const ConversationSpeakerSection = React.createContext<((speaker: ConversationSpeaker) => string | null) | null>(null);

/** 발화자 이름 — 말풍선 머리의 사령관·지휘관만 자기 아바타 톤을 읽고, TF·구성원의 명시된 톤은 보존한다. */
export function SpeakerName({ speaker, className = "", avatarTone = false, section = null }: { readonly speaker: ConversationSpeaker; readonly className?: string; readonly avatarTone?: boolean; readonly section?: string | null }) {
  const book = useAvatarBook();
  const commodoreKey = useCommodoreSpeakerKey();
  const key = !avatarTone || speaker.mark?.tone ? null
    : speaker.kind === "commodore" ? (speaker.commodoreId ? commodoreAvatarKey(speaker.commodoreId) : commodoreKey)
      : speaker.kind === "commander" && speaker.objectiveId ? objectiveRecordAvatarKey(speaker.objectiveId) : null;
  const look = key ? resolveMongleLook(book, key) : null;
  const tone = look ? look.tone ?? mongleBase(look.base).tone : speakerTone(speaker);
  const style = speakerNameStyle(tone);
  const classes = `group-chat-name${tone ? ` is-tone-${tone}` : ` is-${speaker.kind}`}${look ? " is-avatar-tone" : ""}${section ? " has-section" : ""}${className ? ` ${className}` : ""}`;
  // 칩은 이름 앞(왼쪽)에, 이름 안에 서서 이름의 지금 잉크(테마·TF 혼합 포함)를 그대로 읽는다.
  const glyph = <SwarmGlyph mode={speaker.objectiveExecutionMode} referenceId={speaker.kind === "objectiveRecord" ? speaker.objectiveId : undefined} />;
  if (section) return <span className={classes} style={style}><span className="group-chat-section-tag" title={section}>{section}</span><span className="group-chat-name-text">{glyph}{speaker.name}</span></span>;
  return <span className={classes} style={style}>{glyph}{speaker.name}</span>;
}

/**
 * 역할 표지로만 쓰이는 사령관 이름. 원장·그룹 대화는 화면 언어를 모르는 「Commodore」를 싣고, 사령관 대화는 그 화면의
 * 「사령관」/「Commodore」를 싣는다. 이 글자가 아니면 사람이 지정한 별칭이라 그대로 둔다.
 */
const COMMODORE_ROLE_LABELS = new Set(["Commodore", "사령관"]);

/** 별칭이면 그대로, 역할 이름(또는 빈 이름)이면 이 화면 언어의 사령관으로. */
export function commodoreDisplayName(name: string, localized: string): string {
  const trimmed = name.trim();
  return trimmed && !COMMODORE_ROLE_LABELS.has(trimmed) ? trimmed : localized;
}

/**
 * 화면 언어로 발화자 이름을 고친다 — 역할 이름인 사령관은 이 화면의 「사령관」으로, 별칭이 있으면 그 별칭으로, 사람은 「사람」으로 부른다.
 * 스냅숏 하나를 한 번 고쳐 대화·진행 줄·구성원 탭이 같은 이름을 쓰게 한다. 플러그인 대화(SDK `ctx.chat.Conversation`)의 줄도
 * 같은 모양이라(노트 줄은 발화자가 없다) 같은 고침을 지난다.
 */
type LocalizableEntry = GroupTimelineEntry | { readonly kind: "note" };
type LocalizableSnapshot = Omit<GroupTimelineSnapshot, "entries"> & { readonly entries: readonly LocalizableEntry[] };

export function useLocalizedSnapshot<S extends LocalizableSnapshot>(snapshot: S, language: ConsoleLocale | undefined): S {
  // 대화의 주인은 소식마다 줄을 모두 새로 만든다. 그대로인 줄은 앞 객체를 써 그 말풍선을 다시 그리지 않는다.
  const last = React.useRef<S | null>(null);
  return React.useMemo(() => {
    const t = getGroupT(language);
    const names = { commodore: t("group.commodore"), commander: t("group.commander"), human: t("group.you") };
    const localized = (speaker: ConversationSpeaker): boolean =>
      speaker.kind === "commodore" || speaker.kind === "human" || (speaker.kind === "commander" && speaker.name.trim().toLowerCase() === "commander");
    const fix = (speaker: ConversationSpeaker): ConversationSpeaker => {
      if (speaker.kind === "human") {
        const name = names.human;
        return speaker.name === name ? speaker : { ...speaker, name };
      }
      if (speaker.kind === "commander") {
        if (speaker.name.trim().toLowerCase() !== "commander") return speaker;
        const name = names.commander;
        return speaker.name === name ? speaker : { ...speaker, name };
      }
      if (speaker.kind !== "commodore") return speaker;
      const name = commodoreDisplayName(speaker.name, names.commodore);
      return speaker.name === name ? speaker : { ...speaker, name };
    };
    const entries = snapshot.entries.map((entry): LocalizableEntry => {
      switch (entry.kind) {
        case "message": return localized(entry.speaker) ? { ...entry, speaker: fix(entry.speaker) } : entry;
        case "delegation": return localized(entry.sender) || entry.recipients.some(localized)
          ? { ...entry, sender: fix(entry.sender), recipients: entry.recipients.map(fix) } : entry;
        case "board-action": return { ...entry, speaker: fix(entry.speaker) };
        case "session-error": return localized(entry.speaker) ? { ...entry, speaker: fix(entry.speaker) } : entry;
        default: return entry;
      }
    });
    const participants = snapshot.participants.map((participant) => (localized(participant.speaker) ? { ...participant, speaker: fix(participant.speaker) } : participant));
    const working = snapshot.working.map(fix);
    const previous = last.current;
    last.current = {
      ...snapshot,
      entries: reuseRows(previous?.entries ?? [], entries),
      participants: reuseEqual(previous?.participants, participants),
      working: reuseEqual(previous?.working, working),
    };
    return last.current;
  }, [snapshot, language]);
}
