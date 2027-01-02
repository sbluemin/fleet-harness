import type { ConsoleLocale, LocalizedText } from "@fleet-console/i18n";
import type { AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { skippedMessageReasons, undeliveredMessageSeqs } from "@fleet-console/protocol/features/commodore/shared/contracts/delivery";
import { isAdmiralDelegationEntry, type CommodoreLiveEvent, type CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import { formatAdmiralAttentionReason, getAdmiralT } from "../../admiral/client/i18n.js";
import { ADMIRAL_SURFACE_ID, type AdmiralLiveStream } from "../../admiral/client/admiral-state.js";
import { actionWord, answerWords, errorWord, failureWord, messageImages, questionOptions, quotedMessageWords, reasonWord } from "../../commodore/client/commodore-chat.js";
import { getT as getCommodoreT } from "../../commodore/client/i18n/index.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../execution/shared/conversation/types.js";
import { formatCommodoreStepLabel } from "../../the-world/shared/commodore-status-projection.js";
import { FLEET_FEED_ADMIRAL_ID, type FleetFeedEntry, type FleetFeedSpeaker } from "../shared/feed.js";
import { feedText } from "./i18n.js";

/** 원장 세 가지(사령관의 기록, 목표의 대화, 제독의 기록)를 전체 채팅의 줄로 옮긴다. 읽고 모으는 일은 `feed-source.ts`가 한다. */

const ROLE_TONE = { number: 0 } as const;

export const admiralSpeaker = (locale: ConsoleLocale, tone: IdentityTone = "amber"): ConversationSpeaker =>
  ({ kind: "commodore", commodoreId: FLEET_FEED_ADMIRAL_ID, name: getAdmiralT(locale)("admiral.name"), mark: { ...ROLE_TONE, tone } });

export const commodoreSpeaker = ({ commodoreId, name, tone }: Pick<FleetFeedSpeaker, "commodoreId" | "name" | "tone">): ConversationSpeaker =>
  ({ kind: "commodore", ...(commodoreId ? { commodoreId } : {}), name, mark: { ...ROLE_TONE, tone } });

const identityOf = (speaker: FleetFeedSpeaker) => ({
  actorId: speaker.id,
  actorName: speaker.name,
  actorRole: speaker.role,
  actorTone: speaker.tone,
  ...(speaker.ownerCommodoreName ? { ownerCommodoreName: speaker.ownerCommodoreName } : {}),
  ...(speaker.executionMode ? { executionMode: speaker.executionMode } : {}),
  ...(speaker.objectiveTitle ? { objectiveTitle: speaker.objectiveTitle } : {}),
});

/** `peerOf`는 전한 말의 상대를 지금의 이름과 얼굴로 부른다. */
export function projectCommodoreEntries(
  owner: FleetFeedSpeaker,
  entries: readonly CommodoreTranscriptEntry[],
  live: readonly CommodoreLiveEvent[],
  peerOf: (commodoreId: string, alias: string) => ConversationSpeaker,
  locale: ConsoleLocale,
): readonly FleetFeedEntry[] {
  const t = getCommodoreT(locale);
  const text = feedText(locale);
  const commodoreId = owner.commodoreId ?? "";
  const speaker = commodoreSpeaker(owner);
  const identity = { ...identityOf(owner), speaker, commodoreId };
  const openUIOrigin = commodoreId ? { kind: "commodore" as const, id: commodoreId } : undefined;
  const undelivered = undeliveredMessageSeqs(entries);
  const skipped = skippedMessageReasons(entries);
  const out: FleetFeedEntry[] = [];
  const push = (entry: CommodoreTranscriptEntry, row: Omit<FleetFeedEntry, "id" | "at" | keyof typeof identity> & Partial<FleetFeedEntry>): void => {
    out.push({ id: `${owner.id}:seq:${entry.seq}`, at: entry.at, ...identity, ...row });
  };

  for (const entry of entries) {
    switch (entry.kind) {
      case "wake":
        push(entry, {
          channel: "system", kind: "system-wake", badge: text("badgeWake"),
          text: entry.reasons.map((reason) => reasonWord(t, reason)).filter(Boolean).join(" · ") || text("wakeText"),
        });
        break;
      case "message": {
        // 제독이 맡기며 한 말은 내가 한 말이 아니다.
        if (isAdmiralDelegationEntry(entry)) {
          const admiral = admiralSpeaker(locale);
          push(entry, {
            channel: "chat", kind: "peer", badge: text("badgeMission"), text: entry.text, targetName: owner.name,
            actorId: FLEET_FEED_ADMIRAL_ID, actorName: admiral.name, actorRole: "commodore", actorTone: "amber", speaker: admiral, recipients: [speaker],
          });
          break;
        }
        const words = quotedMessageWords(entry);
        const attachments = [...messageImages(commodoreId, entry), ...words.quotes.map((quote) => ({ quote }))];
        const skip = skipped.get(entry.seq);
        push(entry, {
          channel: "chat", kind: "player", targetName: owner.name, recipients: [speaker],
          text: referencePlainText(words.text, words.references?.map(({ id, label }) => ({ id, label }))),
          ...(words.references ? { markedText: words.text, references: words.references } : {}),
          ...(attachments.length ? { attachments } : {}),
          ...(skip ? { deliveryNote: t("commodore.message.skipped") } : undelivered.has(entry.seq) ? { undelivered: true as const } : {}),
        });
        break;
      }
      case "text": {
        const words = entry.text.trim();
        if (words) push(entry, { channel: "chat", kind: "speech", text: words, openUIOrigin, ...(entry.report ? { report: entry.report } : {}) });
        break;
      }
      case "sent":
        push(entry, {
          channel: "chat", kind: "peer", badge: text("badgeSent"), text: entry.text, targetName: entry.to.alias,
          recipients: [peerOf(entry.to.id, entry.to.alias)], messageId: entry.messageId, failed: !entry.ok,
          ...(entry.error ? { detail: errorWord(t, entry.error) } : {}),
        });
        break;
      case "received":
        push(entry, {
          channel: "chat", kind: "peer", badge: text("badgeReceived"), text: entry.text, targetName: owner.name,
          actorName: entry.from.alias, speaker: peerOf(entry.from.id, entry.from.alias), recipients: [speaker], messageId: entry.messageId, incoming: true,
        });
        break;
      case "tool": {
        const label = entry.action ? actionWord(t, entry.action) : entry.name;
        const plans = entry.action === "plan" || entry.action === "commence";
        push(entry, {
          channel: plans ? "system" : "action", kind: plans ? "system-wake" : "action", badge: label,
          text: (entry.title ?? entry.alias ?? entry.summary ?? "") || label, failed: entry.ok === false,
          ...(entry.error ? { detail: errorWord(t, entry.error) } : {}),
        });
        break;
      }
      case "ask": {
        const first = entry.questions[0]?.text ?? "";
        push(entry, {
          channel: "chat", kind: "ask", badge: text("badgeAsk"), askId: entry.askId,
          text: first ? `${entry.reason} — ${first}` : entry.reason, detail: entry.reason,
          questions: entry.questions.map((question) => ({ question: question.text, options: questionOptions(t, question) })),
          ...(entry.objective ? { objectiveTitle: entry.objective.title } : {}),
        });
        break;
      }
      case "ask-answered": {
        const summary = entry.answers.map((answer) => [...answer.selected, answer.text.trim()].filter(Boolean).join(" · ")).filter(Boolean).join(" / ");
        push(entry, {
          channel: "chat", kind: "player", badge: text("badgeAnswer"), targetName: owner.name, recipients: [speaker], askId: entry.askId,
          text: summary || text("answered"),
          answers: entry.answers.map((answer) => ({ question: answer.question, answer: answerWords(answer) })),
        });
        break;
      }
      case "result":
        if (entry.outcome === "error") push(entry, { channel: "system", kind: "system-error", badge: text("badgeTurnError"), text: failureWord(t, entry.error, entry.detail), failed: true });
        break;
      case "error":
        push(entry, { channel: "system", kind: "system-error", badge: text("badgeError"), text: failureWord(t, entry.code, entry.detail), failed: true });
        break;
      case "skipped":
        push(entry, { channel: "system", kind: "system-error", badge: text("badgeSkipped"), text: failureWord(t, entry.code, entry.detail), failed: true });
        break;
      // 턴의 비용, 세션 교대, 문맥 압축 같은 실행 기록은 말이 아니다.
      default:
        break;
    }
  }

  const lastAt = entries.at(-1)?.at ?? Date.now();
  live.forEach((event, index) => {
    const at = lastAt + 1 + index;
    if (event.kind === "text-delta") {
      const words = event.text.trim();
      if (words) out.push({ id: `${owner.id}:live:text:${index}`, at, ...identity, channel: "chat", kind: "speech", openUIOrigin, text: words, streaming: true });
    } else if (event.kind === "tool-start") {
      out.push({ id: `${owner.id}:live:tool:${index}`, at, ...identity, channel: "action", kind: "action", badge: formatCommodoreStepLabel(null, locale), text: event.name, streaming: true });
    }
  });
  return out;
}

const localized = (value: LocalizedText, locale: ConsoleLocale): string => typeof value === "function" ? value(locale) : value;

/** 지휘관은 목표에서 지은 이름으로, 그 밖에는 원장의 이름으로 부른다. */
function nameOf(speaker: ConversationSpeaker | undefined, known: FleetFeedSpeaker): string {
  const raw = speaker?.name.trim() ?? "";
  if (known.role === "commander" && known.name && (speaker?.kind === "commander" || !raw)) return known.name;
  return raw || known.name;
}

/** `speakers`는 목표 id로 찾는다. 명부에 없는 구성원의 말은 그 목표의 지휘관에게 붙인다. */
export function projectObjectiveEntries(
  speakers: ReadonlyMap<string, FleetFeedSpeaker>,
  commander: FleetFeedSpeaker,
  entries: readonly GroupTimelineEntry[],
  locale: ConsoleLocale,
): readonly FleetFeedEntry[] {
  const text = feedText(locale);
  const human = text("me");
  const rootObjectiveId = commander.rootObjectiveId;
  const out: FleetFeedEntry[] = [];
  const find = (speaker: ConversationSpeaker | undefined, objectiveId?: string): FleetFeedSpeaker => {
    const id = speaker?.objectiveId ?? objectiveId;
    return (id ? speakers.get(id) : undefined) ?? commander;
  };
  const named = (speaker: ConversationSpeaker, known: FleetFeedSpeaker): ConversationSpeaker => {
    const name = nameOf(speaker, known);
    return name === speaker.name ? speaker : { ...speaker, name };
  };
  // 시각이 없는 옛 줄은 적힌 순서를 지킨다.
  let clock = Date.now() - entries.length * 1_000;
  for (const entry of entries) {
    clock += 1_000;
    const at = entry.at ?? clock;
    const push = (known: FleetFeedSpeaker, row: Omit<FleetFeedEntry, "id" | "at" | keyof ReturnType<typeof identityOf>> & Partial<FleetFeedEntry>): void => {
      out.push({ id: `obj:${rootObjectiveId ?? commander.id}:${entry.id}`, at, ...identityOf(commander), ...identityOf(known), ...(rootObjectiveId ? { rootObjectiveId } : {}), ...row });
    };
    switch (entry.kind) {
      case "message": {
        const words = entry.text.trim();
        if (!words) break;
        const known = find(entry.speaker, entry.objectiveId);
        const speaks = entry.speaker.kind === "commander" || entry.speaker.kind === "commodore";
        if (entry.speaker.kind === "human") {
          const target = entry.recipient ? find(entry.recipient) : known;
          const recipient = named(entry.recipient ?? { kind: target.role === "member" ? "member" : "commander", name: target.name, ...(target.objectiveId ? { objectiveId: target.objectiveId } : {}) }, target);
          push(known, {
            channel: "chat", kind: "player", actorName: human, text: words, targetName: recipient.name, recipients: [recipient],
            ...(entry.references ? { markedText: entry.text, references: entry.references } : {}),
            ...(entry.attachments ? { attachments: entry.attachments } : {}), ...(entry.undelivered ? { undelivered: true as const } : {}),
          });
          break;
        }
        const speaker = named(entry.speaker, known);
        push(known, {
          channel: "chat", kind: "speech", actorName: speaker.name, text: words, speaker, streaming: entry.streaming,
          ...(speaks && rootObjectiveId ? { openUIOrigin: { kind: "objective" as const, id: rootObjectiveId } } : {}),
          ...(entry.attachments ? { attachments: entry.attachments } : {}),
        });
        break;
      }
      case "delegation": {
        const known = find(entry.sender);
        const speaker = named(entry.sender, known);
        const recipients = entry.recipients.map((one) => named(one, find(one)));
        push(known, {
          channel: "action", kind: "peer", actorName: speaker.name, speaker, recipients,
          targetName: recipients.map(({ name }) => name).filter(Boolean).join(", ") || undefined,
          badge: text(entry.received ? "badgeReport" : "badgeMission"), text: entry.text.trim() || entry.result, failed: entry.ok === false,
        });
        break;
      }
      case "board-action": {
        const known = find(entry.speaker);
        const speaker = named(entry.speaker, known);
        const action = localized(entry.action, locale);
        const label = entry.target?.label ? localized(entry.target.label, locale) : "";
        push(known, {
          channel: "system", kind: "system-wake", actorName: speaker.name, speaker, badge: action,
          text: [label, entry.text.trim()].filter(Boolean).join(" — ") || action, failed: entry.status?.failed,
        });
        break;
      }
      case "plugin-notice": {
        const known = find(entry.recipient);
        push(known, { channel: "system", kind: "system-wake", speaker: named(entry.recipient, known), badge: text("badgeNotice"), text: entry.text.trim() });
        break;
      }
      case "member-joined":
      case "member-left": {
        const known = find(entry.speaker);
        const name = entry.speaker.name || known.name;
        const joined = entry.kind === "member-joined";
        push(known, {
          channel: "system", kind: "system-info", actorName: name, actorRole: "member", speaker: entry.speaker,
          badge: text(joined ? "badgeJoined" : "badgeLeft"), text: text(joined ? "joined" : "left", { name }),
        });
        break;
      }
      case "decision-answer": {
        const recipient: ConversationSpeaker = { kind: "commander", name: commander.name, ...(commander.objectiveId ? { objectiveId: commander.objectiveId } : {}) };
        push(commander, {
          channel: "chat", kind: "player", actorName: human, targetName: commander.name, recipients: [recipient], badge: text("badgeDecision"),
          text: entry.answers.map((answer) => `${answer.question} → ${answer.declined ? text("deferred") : answer.answer}`).join(" / "),
        });
        break;
      }
      default:
        break;
    }
  }
  return out;
}

const RAW_CODE = /^[a-z][a-z0-9_-]*$/;

/** 내부 오류 코드를 콘솔과 제독의 안내 문구로 옮긴다. 이미 읽을 수 있는 문장은 그대로 둔다. */
export function feedErrorWords(code: string | null | undefined, detail: string | null | undefined, locale: ConsoleLocale): string | null {
  const t = getCommodoreT(locale);
  const rawCode = code?.trim() || undefined;
  const rawDetail = detail?.trim() || undefined;
  if (!rawCode && !rawDetail) return null;
  const words = (token: string): string | null => {
    const formatted = formatAdmiralAttentionReason(token, locale);
    if (formatted && formatted !== token) return formatted;
    return RAW_CODE.test(token) ? null : token;
  };
  if (rawCode === "admiral_turn_failed" || rawCode === "turn_failed") {
    return (rawDetail && rawDetail !== rawCode ? words(rawDetail) : null)
      ?? formatAdmiralAttentionReason(rawCode, locale) ?? failureWord(t, rawCode, rawDetail);
  }
  return (rawCode ? words(rawCode) : null) ?? (rawDetail ? words(rawDetail) : null) ?? failureWord(t, rawCode, rawDetail);
}

export function projectAdmiralEntries(
  entries: readonly AdmiralTranscriptEntry[],
  live: AdmiralLiveStream,
  tone: IdentityTone,
  locale: ConsoleLocale,
): readonly FleetFeedEntry[] {
  const text = feedText(locale);
  const t = getAdmiralT(locale);
  const speaker = admiralSpeaker(locale);
  const identity = { actorId: FLEET_FEED_ADMIRAL_ID, actorName: speaker.name, actorRole: "commodore" as const, actorTone: tone, speaker };
  const openUIOrigin = { kind: "admiral" as const, id: ADMIRAL_SURFACE_ID };
  const out: FleetFeedEntry[] = [];
  for (const entry of entries) {
    const base = { id: `admiral:seq:${entry.seq}`, at: entry.at, channel: "chat" as const, ...identity };
    if (entry.kind === "message") {
      const references = entry.references?.map(({ id, title }) => ({ id, label: title }));
      const words = referencePlainText(entry.text, references).trim();
      if (words) out.push({ ...base, kind: "player", targetName: speaker.name, recipients: [speaker], text: words });
    } else if (entry.kind === "text") {
      const words = entry.text.trim();
      if (words && !entry.reportDelegationIds?.length) out.push({ ...base, kind: "speech", openUIOrigin, text: words });
    } else if (entry.kind === "result" && entry.outcome === "error") {
      out.push({ ...base, kind: "system-error", badge: text("badgeTurnError"), text: feedErrorWords(entry.error, entry.detail, locale) ?? t("admiral.conversation.errorPrefix"), failed: true });
    } else if (entry.kind === "result" && entry.outcome === "cancelled") {
      out.push({ ...base, kind: "system-info", badge: text("badgeStopped"), text: t("admiral.conversation.turnCancelled") });
    }
  }
  const words = !live.reportDelegationIds?.length && !live.planId ? live.text.trim() : "";
  if (words) {
    out.push({
      id: "admiral:live:text", at: Math.max(Date.now(), (entries.at(-1)?.at ?? 0) + 1), channel: "chat", ...identity,
      kind: "speech", openUIOrigin, text: words, streaming: true,
    });
  }
  return out;
}
