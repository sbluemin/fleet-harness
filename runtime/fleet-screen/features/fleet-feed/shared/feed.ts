import type { MongleRole } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import type { ConversationReference } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { AgentChatTranscriptAttachment } from "../../execution/shared/chat-renderer.js";
import type { ConversationMessageReport, ConversationSpeaker } from "../../execution/shared/conversation/types.js";

/**
 * 전체 채팅의 자료. 사령관·지휘관·구성원·제독의 말을 한 줄로 옮긴 모양과, 무엇을 볼지 고르는 순수 함수다.
 * 모으는 일은 `client/feed-source.ts`가 하고, 콘솔의 대화 화면과 더 월드(머리 위 말풍선, 비치는 말)가 같은 줄을 읽는다.
 */

/** 제독의 말에 서는 사람 id. 더 월드의 제독 캐릭터와 같다. */
export const FLEET_FEED_ADMIRAL_ID = "admiral";

export type FleetFeedKind = "player" | "speech" | "peer" | "system-wake" | "system-info" | "system-error" | "action" | "ask";

/** 모으는 데 쓰는 사람. 어디에 서 있는지(3D 좌표)는 모른다. */
export interface FleetFeedSpeaker {
  readonly id: string;
  readonly name: string;
  readonly role: MongleRole;
  readonly tone: IdentityTone;
  readonly commodoreId?: string | undefined;
  readonly objectiveId?: string | undefined;
  readonly rootObjectiveId?: string | undefined;
  readonly objectiveTitle?: string | undefined;
  readonly ownerCommodoreName?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
}

export interface FleetFeedEntry {
  readonly id: string;
  readonly at: number;
  readonly channel: "chat" | "system" | "action";
  readonly kind: FleetFeedKind;
  readonly actorId: string;
  readonly actorName: string;
  readonly actorRole: MongleRole;
  readonly actorTone: IdentityTone;
  readonly ownerCommodoreName?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveTitle?: string | undefined;
  readonly targetName?: string | undefined;
  readonly badge?: string | undefined;
  readonly text: string;
  readonly detail?: string | undefined;
  /** 원본 대화가 OpenUI를 허용한 답만 발화 당시의 탐색 범위를 갖는다. */
  readonly openUIOrigin?: { readonly kind: "commodore" | "objective" | "admiral"; readonly id: string } | undefined;
  readonly streaming?: boolean | undefined;
  readonly failed?: boolean | undefined;
  readonly askId?: string | undefined;
  /** 아래는 대화 화면이 말풍선을 원본과 같이 그리는 데 쓴다. */
  readonly speaker?: ConversationSpeaker | undefined;
  readonly recipients?: readonly ConversationSpeaker[] | undefined;
  /** 이 말이 나온 사령관의 기록. 첨부와 파일 링크를 그 사령관의 머신에서 읽는다. */
  readonly commodoreId?: string | undefined;
  /** 이 말이 나온 목표. 월드에 서 있지 않은 구성원의 말을 지휘관 머리 위에 띄울 때도 쓴다. */
  readonly rootObjectiveId?: string | undefined;
  /** 참조 표식이 든 원문. 없으면 `text`가 원문이다. */
  readonly markedText?: string | undefined;
  readonly references?: readonly ConversationReference[] | undefined;
  readonly attachments?: readonly AgentChatTranscriptAttachment[] | undefined;
  readonly report?: ConversationMessageReport | undefined;
  readonly deliveryNote?: string | undefined;
  readonly undelivered?: true | undefined;
  /** 사령관끼리 전한 말. 보낸 기록과 받은 기록이 같은 값을 갖는다. */
  readonly messageId?: string | undefined;
  /** 받은 쪽의 기록이다. */
  readonly incoming?: true | undefined;
  readonly questions?: readonly { readonly question: string; readonly options: string }[] | undefined;
  readonly answers?: readonly { readonly question: string; readonly answer: string }[] | undefined;
}

/** 볼 것. 저장된 값이 이 이름을 쓰므로 바꾸지 않는다. */
export const FLEET_FEED_VIEWS = ["all", "chat", "action", "system"] as const;
export type FleetFeedView = (typeof FLEET_FEED_VIEWS)[number];

/** 종류별로 켜고 끄는 것. 저장된 값이 이 이름을 쓰므로 바꾸지 않는다. */
export const FLEET_FEED_TOPICS = [
  "commodoreSpeech", "playerWhisper", "crewSpeech", "peerMail", "asks", "tools", "systemWake", "systemError",
] as const;
export type FleetFeedTopic = (typeof FLEET_FEED_TOPICS)[number];

export type FleetFeedFilters = Readonly<Record<FleetFeedView, Readonly<Record<FleetFeedTopic, boolean>>>>;

const only = (...topics: readonly FleetFeedTopic[]): Readonly<Record<FleetFeedTopic, boolean>> =>
  Object.fromEntries(FLEET_FEED_TOPICS.map((topic) => [topic, topics.includes(topic)])) as Record<FleetFeedTopic, boolean>;
const TALK = only("commodoreSpeech", "playerWhisper", "crewSpeech", "peerMail", "asks");

export const DEFAULT_FLEET_FEED_FILTERS: FleetFeedFilters = {
  all: TALK,
  chat: TALK,
  action: only("peerMail", "tools", "systemWake", "systemError"),
  system: only("asks", "systemWake", "systemError"),
};

/** 저장된 값에서 아는 것만 읽는다. 모르는 값은 기본값으로 채운다. */
export function readFleetFeedFilters(saved: unknown): FleetFeedFilters {
  const source = saved && typeof saved === "object" ? saved as Partial<Record<string, unknown>> : {};
  return Object.fromEntries(FLEET_FEED_VIEWS.map((view) => {
    const row = source[view] && typeof source[view] === "object" ? source[view] as Partial<Record<string, unknown>> : {};
    return [view, Object.fromEntries(FLEET_FEED_TOPICS.map((topic) => [
      topic, typeof row[topic] === "boolean" ? row[topic] : DEFAULT_FLEET_FEED_FILTERS[view][topic],
    ]))];
  })) as unknown as FleetFeedFilters;
}

/** 켜져 있던 것은 끄고, 꺼져 있던 것은 켠다. */
export function toggleFleetFeedTopic(filters: FleetFeedFilters, view: FleetFeedView, topic: FleetFeedTopic): FleetFeedFilters {
  return { ...filters, [view]: { ...filters[view], [topic]: !filters[view][topic] } };
}

export function fleetFeedTopicOf(entry: Pick<FleetFeedEntry, "kind" | "actorRole">): FleetFeedTopic {
  switch (entry.kind) {
    case "player": return "playerWhisper";
    case "speech": return entry.actorRole === "commodore" ? "commodoreSpeech" : "crewSpeech";
    case "peer": return "peerMail";
    case "ask": return "asks";
    case "action": return "tools";
    case "system-wake":
    case "system-info": return "systemWake";
    case "system-error": return "systemError";
  }
}

/** 이 화면에서 볼 줄인가. 대화에서 난 오류와 멈춤은 알림으로 숨기지 않고 대화와 함께 보인다. */
export function inFleetFeedView(entry: FleetFeedEntry, topics: Readonly<Record<FleetFeedTopic, boolean>>): boolean {
  if (topics[fleetFeedTopicOf(entry)]) return true;
  return entry.channel === "chat" && (entry.kind === "system-error" || entry.kind === "system-info") && topics.commodoreSpeech;
}

/** 말이나 이름으로 찾는다. 빈 검색어는 모두 고른다. */
export function matchesFleetFeedQuery(entry: FleetFeedEntry, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  if (!wanted) return true;
  return [
    entry.text, entry.actorName, entry.ownerCommodoreName, entry.objectiveTitle, entry.targetName, entry.badge,
    ...(entry.recipients ?? []).map(({ name }) => name),
  ].some((value) => value !== undefined && value.toLowerCase().includes(wanted));
}

/** 볼 것과 찾는 말을 함께 적용한다. 더 월드와 콘솔이 이것만 쓴다. */
export function selectFleetFeed(
  entries: readonly FleetFeedEntry[],
  { filters, view, query = "" }: { readonly filters: FleetFeedFilters; readonly view: FleetFeedView; readonly query?: string },
): readonly FleetFeedEntry[] {
  const topics = filters[view];
  return entries.filter((entry) => inFleetFeedView(entry, topics) && matchesFleetFeedQuery(entry, query));
}

/** 여러 사람에게 한꺼번에 보낸 말은 받은 기록마다 한 줄씩 남는다. 이만큼 안에 같은 말이면 한 번 말한 것이다. */
const SAME_WORDS_MS = 15_000;

/**
 * 대화 화면에 세울 줄. 한 번 일어난 일을 한 번만 보인다.
 * - 사령관끼리 전한 말은 보낸 기록 하나만 남긴다. 보낸 쪽 기록이 없으면 받은 기록을 그대로 둔다.
 * - 여럿에게 한꺼번에 보낸 내 말은 한 말풍선으로 모으고 받는 이를 모두 적는다.
 * - 답한 질문은 그 질문에 붙인다.
 */
export function foldFleetFeed(entries: readonly FleetFeedEntry[]): readonly FleetFeedEntry[] {
  const sent = new Set(entries.flatMap((entry) => entry.kind === "peer" && entry.messageId && !entry.incoming ? [entry.messageId] : []));
  const asked = new Map<string, number>();
  const spoken = new Map<string, number>();
  const rows: FleetFeedEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === "peer" && entry.incoming && entry.messageId && sent.has(entry.messageId)) continue;
    if (entry.kind === "ask" && entry.askId) asked.set(entry.askId, rows.length);
    if (entry.kind === "player") {
      const ask = entry.askId === undefined ? undefined : asked.get(entry.askId);
      if (ask !== undefined) {
        rows[ask] = { ...rows[ask]!, answers: entry.answers ?? [{ question: "", answer: entry.text }] };
        continue;
      }
      const words = entry.markedText ?? entry.text;
      const at = spoken.get(words);
      const first = at === undefined ? undefined : rows[at]!;
      const heard = new Set((first?.recipients ?? []).map(recipientKey));
      // 같은 사람에게 같은 말을 또 했으면 두 번 말한 것이다.
      const again = (entry.recipients ?? []).some((one) => heard.has(recipientKey(one)));
      if (first && !again && entry.at - first.at <= SAME_WORDS_MS && !entry.attachments?.length && !first.attachments?.length) {
        rows[at!] = { ...first, recipients: [...(first.recipients ?? []), ...(entry.recipients ?? [])] };
        continue;
      }
      spoken.set(words, rows.length);
    }
    rows.push(entry);
  }
  return rows;
}

const recipientKey = ({ kind, commodoreId, objectiveId, name }: ConversationSpeaker): string => commodoreId ?? objectiveId ?? `${kind}:${name}`;

/** 새 말로 셀 줄. 내가 한 말과 기계의 알림은 세지 않는다. */
export const isFleetFeedReply = (entry: Pick<FleetFeedEntry, "kind" | "streaming">): boolean =>
  !entry.streaming && (entry.kind === "speech" || entry.kind === "peer" || entry.kind === "ask");
