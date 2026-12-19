import type { CommodoreAsk, CommodoreLiveEvent, CommodoreReport, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { stripCommodoreReportMarkers } from "@fleet-console/protocol/features/commodore/shared/report-markers";
import { CONVERSATION_REFERENCE_MARK } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type { Decision, Objective, ObjectiveActor, ObjectiveConsultation } from "@fleet-console/protocol/features/objectives/shared/types";
import { answeredText, askMarkdown, commodoreConversationLiveEntries, plainFirstLine } from "../../../commodore/client/commodore-chat.js";
import { getT as getCommodoreT } from "../../../commodore/client/i18n/index.js";
import type { ConversationSpeaker } from "../../../execution/shared/conversation/types.js";
import { actorName } from "../../../objectives/client/actors.js";
import { decisionAnswerText } from "../../../objectives/client/decisions.js";
import { getT } from "../../../objectives/client/i18n/index.js";

export function conversationDecisionText(decision: Decision, language: "en" | "ko") {
  const answer = decisionAnswerText(decision, getT(language)("objectives.decisions.declined"));
  const title = plainFirstLine(decision.question.header ?? "") || plainFirstLine(answer) || plainFirstLine(decision.question.text);
  return { title, answer };
}

interface ConversationLine {
  readonly id: string;
  readonly at: number;
  readonly speaker: ConversationSpeaker;
}

export interface ConversationDecision extends ConversationLine {
  readonly kind: "decision";
  readonly title: string;
  readonly answer: string;
  /** 질문·선택지·근거·연결 임무와 구성원은 결정 당시의 원본에서 읽는다. */
  readonly decision: Decision;
}

export type ObjectiveConversationItem =
  | { readonly kind: "date"; readonly id: string; readonly at: number }
  | ConversationDecision
  | (ConversationLine & {
      readonly kind: "message" | "ask" | "answer" | "consult" | "reply";
      readonly text: string;
      readonly streaming?: boolean;
      readonly consultation?: ObjectiveConsultation;
    });

function objectiveMessage(entry: Extract<CommodoreTranscriptEntry, { kind: "message" }>, id: string): string | null {
  const refs = entry.references ?? [];
  if (entry.threadObjectiveId !== id && entry.objective?.id !== id && !refs.some((ref) => !ref.kind && ref.id === id)) return null;
  // 상세 전송 시 자동으로 붙인 자기 목표 토큰만 걷는다. 본문 속 다른 참조와 줄바꿈은 그대로 둔다.
  let index = 0;
  return entry.text.replaceAll(CONVERSATION_REFERENCE_MARK, (_, offset: number) => {
    const ref = refs[index++];
    return !ref || (offset === 0 && !ref.kind && ref.id === id && entry.text.slice(1).trim()) ? "" : `@${ref.title}`;
  }).trim();
}

/** 입력과 응답의 인접성으로 귀속을 추측하지 않는다. 도중에 다른 입력이 섞이면 호스트는 턴 귀속을 거둔다. */
function addressedTo(id: string, entry: { readonly threadObjectiveId?: string; readonly report?: CommodoreReport }): boolean {
  if (entry.report) return entry.report.objectives.some((target) => target.id === id);
  return entry.threadObjectiveId === id;
}

/** 소유 사령관 기록의 목표 귀속 발화와 상세 원본의 자문·결정을 합친다. 메인 채팅/안 읽음 투영과는 독립이다. */
export function projectObjectiveConversation({ objective, entries, live, asks, name, language }: {
  readonly objective: Pick<Objective, "id" | "commodoreId" | "consultations" | "decisions">;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly live: readonly CommodoreLiveEvent[];
  readonly asks?: readonly CommodoreAsk[] | undefined;
  readonly name: string;
  readonly language: "en" | "ko";
}) {
  const { id, commodoreId } = objective;
  const t = getT(language);
  const ct = getCommodoreT(language);
  const owner: ConversationSpeaker = { kind: "commodore", commodoreId, name };
  const human: ConversationSpeaker = { kind: "human", name: actorName(t, "human") };
  const commander: ConversationSpeaker = { kind: "commander", objectiveId: id, name: actorName(t, "commander") };
  const speakerOf = (by: ObjectiveActor = "human"): ConversationSpeaker => {
    if (by === "human") return human;
    if (by === "commander") return commander;
    if (by.kind === "objectiveRecord") return { kind: by.kind, name: actorName(t, by), objectiveId: by.objectiveId };
    return by.commodoreId === commodoreId ? owner : { kind: by.kind, name: actorName(t, by), commodoreId: by.commodoreId };
  };
  const lines: Exclude<ObjectiveConversationItem, { kind: "date" }>[] = [];
  // 질문이 읽은 쪽 바깥인 경우에도 상태에 남은 목표 id로 답변을 찾는다.
  const targets = new Map(asks?.map((ask) => [ask.id, ask.objectiveId]));
  for (const entry of entries) {
    const base = { id: `c${entry.seq}`, at: entry.at };
    switch (entry.kind) {
      case "message": {
        const text = objectiveMessage(entry, id);
        if (text) lines.push({ ...base, kind: "message", speaker: human, text });
        break;
      }
      case "text": {
        if (!addressedTo(id, entry)) break;
        const text = stripCommodoreReportMarkers(entry.text);
        if (text.trim()) lines.push({ ...base, kind: "message", speaker: owner, text });
        break;
      }
      case "ask": {
        const target = entry.objective?.id ?? targets.get(entry.askId) ?? entry.threadObjectiveId;
        if (target) targets.set(entry.askId, target);
        if (target === id) lines.push({ ...base, kind: "ask", speaker: owner, text: askMarkdown(ct, entry, asks) });
        break;
      }
      case "ask-answered":
        if (targets.get(entry.askId) === id) lines.push({ ...base, kind: "answer", speaker: human, text: answeredText(entry) });
        break;
    }
  }
  for (const consultation of objective.consultations ?? []) {
    const { reply } = consultation;
    lines.push({ kind: "consult", id: `consult:${consultation.id}`, at: consultation.at, speaker: commander, text: consultation.question, consultation });
    if (reply) lines.push({
      kind: "reply", id: `reply:${consultation.id}`, at: reply.at, speaker: speakerOf(reply.by), consultation,
      text: reply.kind === "advice" ? reply.text : t("objectives.consultations.none"),
    });
  }
  for (const decision of objective.decisions ?? []) {
    const { title, answer } = conversationDecisionText(decision, language);
    lines.push({ kind: "decision", id: `decision:${decision.id}`, at: decision.at, speaker: speakerOf(decision.by), title, answer, decision });
  }
  lines.sort((a, b) => a.at - b.at);

  // 델타 자체에는 시각이 없다. 열린 깨움의 같은 턴만 메인과 같은 스트림 경계로 묶어 마지막에 놓는다.
  if (live.length) {
    const boundary = entries.findLast((entry) => entry.kind === "wake" || entry.kind === "result" || entry.kind === "session" || entry.kind === "error");
    if (boundary?.kind === "wake") {
      const deltas = live.filter((event) => event.kind === "text-delta" && addressedTo(id, event)
        && (!event.turnId || !boundary.turnId || event.turnId === boundary.turnId));
      for (const message of commodoreConversationLiveEntries(ct, entries, deltas, [], name, commodoreId)) {
        if (message.kind !== "message") continue;
        const at = Math.max(boundary.at, lines.at(-1)?.at ?? 0);
        lines.push({ kind: "message", id: message.id, at, speaker: owner, text: message.text, streaming: true });
      }
    }
  }

  const participants = new Map<string, ConversationSpeaker>();
  const items: ObjectiveConversationItem[] = [];
  const decisions: ConversationDecision[] = [];
  let day: string | undefined;
  for (const line of lines) {
    const { speaker, at } = line;
    participants.set(`${speaker.kind}:${speaker.commodoreId ?? speaker.objectiveId ?? ""}`, speaker);
    const date = new Date(at).toDateString();
    if (date !== day) items.push({ kind: "date", id: `date:${date}`, at });
    day = date;
    items.push(line);
    if (line.kind === "decision") decisions.push(line);
  }
  return { items, decisions, participants: [...participants.values()] };
}
