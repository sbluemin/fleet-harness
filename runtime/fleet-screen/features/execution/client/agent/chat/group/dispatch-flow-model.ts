import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { AgentConversationEntry } from "../../../../shared/chat-renderer.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../../../shared/conversation/types.js";
import { deliveryFailure } from "./group-relay.js";
import { speakerKey } from "./speaker-mark.js";

export type BoardActionEntry = Extract<GroupTimelineEntry, { kind: "board-action" }>;
export type DelegationEntry = Extract<GroupTimelineEntry, { kind: "delegation" }>;
export type NoteEntry = Extract<AgentConversationEntry, { kind: "note" }>;

export type DispatchTone = "done" | "active" | "warn" | "fail" | "neutral";

export interface DispatchLiveStatus {
  readonly text: string;
  readonly tone: DispatchTone;
}

export interface DispatchStep {
  readonly id: string;
  readonly at: number | null;
  readonly action: string;
  readonly tone: DispatchTone;
  readonly reason: string;
  readonly statusText: string | null;
  readonly isEarlier: boolean;
}

export interface DispatchObjectiveNode {
  readonly key: string;
  readonly targetId: string | null;
  readonly title: string;
  readonly steps: readonly DispatchStep[];
  /** 목표의 실제 현재 상태(보드의 지금 상태). 과거 액션명과 분리해 중복 배지를 없앤다. */
  readonly liveStatus: DispatchLiveStatus | null;
  readonly openableEntry: BoardActionEntry | null;
}

export interface DispatchFlowGroup {
  readonly id: string;
  readonly entryIds: readonly string[];
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly targets: readonly DispatchObjectiveNode[];
}

export type DispatchExchange =
  | {
      readonly kind: "consult";
      readonly id: string;
      readonly entryIds: readonly string[];
      readonly at: number | null;
      readonly askedAt: number | null;
      readonly repliedAt: number | null;
      readonly commander: ConversationSpeaker;
      readonly commodore: ConversationSpeaker;
      readonly askEntry: DelegationEntry | null;
      readonly replyEntry: DelegationEntry | null;
      readonly questionText: string | null;
      readonly replyText: string | null;
      readonly noAdvice: boolean;
      readonly failureText: string | null;
      readonly openEntryId: string;
    }
  | {
      readonly kind: "ask";
      readonly id: string;
      readonly entryIds: readonly string[];
      readonly at: number | null;
      readonly targetId: string | null;
      readonly targetTitle: string | null;
      readonly statusText: string | null;
      readonly askEntry: BoardActionEntry | null;
      readonly answerEntry: BoardActionEntry | null;
      readonly askText: string | null;
      readonly answerText: string | null;
      readonly openableEntry: BoardActionEntry | null;
    };

export type DispatchTimelineItem =
  | { readonly kind: "entry"; readonly id: string; readonly entry: AgentConversationEntry; readonly anchor: AgentConversationEntry }
  | { readonly kind: "exchange"; readonly id: string; readonly exchange: DispatchExchange; readonly anchor: AgentConversationEntry }
  | { readonly kind: "alert-note"; readonly id: string; readonly entry: NoteEntry; readonly anchor: AgentConversationEntry };

const DONE_ACTIONS = new Set(["complete", "criteria_approve", "restore"]);
const ACTIVE_ACTIONS = new Set(["commence", "plan", "steer", "hand_off", "extend", "message", "create", "followup", "followup_retry", "promote", "criteria_edit"]);
const WARN_ACTIONS = new Set(["criteria_reject", "return", "stop", "reopen", "hand_to_person", "discard", "followup_discard", "followup_abandon", "archive", "purge", "remove"]);

function actionTone(actionKey: string | null): DispatchTone {
  if (!actionKey) return "neutral";
  if (DONE_ACTIONS.has(actionKey)) return "done";
  if (ACTIVE_ACTIONS.has(actionKey)) return "active";
  if (WARN_ACTIONS.has(actionKey)) return "warn";
  return "neutral";
}

function isAskAction(entry: BoardActionEntry): boolean {
  return entry.actionKey === "ask" || entry.actionKey === "ask-answered";
}

function isConsultEntry(entry: DelegationEntry): boolean {
  return entry.via === "consult" || entry.via === "consult-reply";
}

function consultCommander(entry: DelegationEntry): ConversationSpeaker {
  if (entry.via === "consult") return entry.sender;
  return entry.recipients[0] ?? entry.sender;
}

function consultCommodore(entry: DelegationEntry): ConversationSpeaker {
  if (entry.via === "consult") return entry.recipients[0] ?? entry.sender;
  return entry.sender;
}

const CONSULT_ENTRY_ID_PATTERN = /^consult:(.+):(?:ask|reply)$/;

function consultPairKey(entry: DelegationEntry): string | null {
  const correlation = entry.correlationId?.trim();
  if (correlation) return `corr:${correlation}`;
  const match = CONSULT_ENTRY_ID_PATTERN.exec(entry.id);
  return match ? `id:${match[1]!}` : null;
}

function buildConsultExchange(
  askEntry: DelegationEntry | null,
  replyEntry: DelegationEntry | null,
): { readonly exchange: Extract<DispatchExchange, { kind: "consult" }>; readonly anchor: DelegationEntry } {
  const primary = askEntry ?? replyEntry!;
  const latest = replyEntry ?? askEntry!;
  const commander = consultCommander(primary);
  const commodore = consultCommodore(primary);
  const entryIds = askEntry && replyEntry ? [askEntry.id, replyEntry.id] : [latest.id];
  const failureText = (askEntry ? deliveryFailure(askEntry) : null) ?? (replyEntry ? deliveryFailure(replyEntry) : null);
  return {
    anchor: latest,
    exchange: {
      kind: "consult",
      id: `exchange:${primary.id}`,
      entryIds,
      at: replyEntry?.at ?? askEntry?.at ?? null,
      askedAt: askEntry?.at ?? null,
      repliedAt: replyEntry?.at ?? null,
      commander,
      commodore,
      askEntry,
      replyEntry,
      questionText: askEntry?.text.trim() || null,
      replyText: replyEntry?.text.trim() || null,
      noAdvice: replyEntry?.noAdvice === true,
      failureText,
      openEntryId: latest.id,
    },
  };
}

interface TaggedBoardEntry {
  readonly entry: BoardActionEntry;
  readonly sourceStageIdx: number;
}

function boardEntryTarget(
  entry: BoardActionEntry,
  locale: ConsoleLocale,
): { readonly key: string; readonly targetId: string | null; readonly label: string } {
  const label = entry.target?.label !== undefined ? resolveLocalizedText(entry.target.label, locale).trim() : "";
  const targetId = entry.target?.id?.trim() || entry.objectiveId.trim() || null;
  const key = targetId ? `id:${targetId}` : label ? `label:${label}` : "general";
  return { key, targetId, label };
}

function buildDispatchGroup(
  taggedEntries: readonly TaggedBoardEntry[],
  locale: ConsoleLocale,
): DispatchFlowGroup {
  const entryIds = taggedEntries.map(({ entry }) => entry.id);
  let startedAt: number | null = null;
  let endedAt: number | null = null;

  interface Bucket {
    readonly key: string;
    readonly targetId: string | null;
    title: string;
    readonly items: TaggedBoardEntry[];
  }
  const buckets = new Map<string, Bucket>();
  const orderedBuckets: Bucket[] = [];

  for (const tagged of taggedEntries) {
    const { entry } = tagged;
    if (entry.at !== null) {
      if (startedAt === null || entry.at < startedAt) startedAt = entry.at;
      if (endedAt === null || entry.at > endedAt) endedAt = entry.at;
    }
    const { key, targetId, label } = boardEntryTarget(entry, locale);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { key, targetId, title: label, items: [] };
      buckets.set(key, bucket);
      orderedBuckets.push(bucket);
    } else if (label) {
      // 제목이 바뀌었거나 이전 턴에 비어 있었으면 최신 제목으로 갱신한다.
      bucket.title = label;
    }
    bucket.items.push(tagged);
  }

  const targets: DispatchObjectiveNode[] = [];

  for (const bucket of orderedBuckets) {

    const lastStage = bucket.items[bucket.items.length - 1]!.sourceStageIdx;

    const openableEntry = [...bucket.items].reverse().find(({ entry }) => Boolean(entry.target?.id || entry.objectiveId))?.entry ?? null;

    let liveStatus: DispatchLiveStatus | null = null;
    for (let i = bucket.items.length - 1; i >= 0; i -= 1) {
      const candidate = bucket.items[i]!.entry.targetState;
      if (candidate) {
        const text = resolveLocalizedText(candidate.text, locale).trim();
        if (text) {
          liveStatus = { text, tone: candidate.tone };
          break;
        }
      }
    }

    const steps: DispatchStep[] = bucket.items.map(({ entry, sourceStageIdx }) => {
      const action = resolveLocalizedText(entry.action, locale).trim();
      const statusText = entry.status ? resolveLocalizedText(entry.status.text, locale).trim() || null : null;
      const actionKey = entry.actionKey ?? null;
      return {
        id: entry.id,
        at: entry.at,
        action,
        tone: actionTone(actionKey),
        reason: entry.text.trim(),
        statusText,
        isEarlier: sourceStageIdx < lastStage,
      };
    });

    const title = bucket.title || steps[0]?.action || "";

    targets.push({
      key: bucket.key,
      targetId: bucket.targetId,
      title,
      steps,
      liveStatus,
      openableEntry,
    });
  }

  return {
    id: `dispatch:${taggedEntries[0]!.entry.id}`,
    entryIds,
    startedAt,
    endedAt,
    targets,
  };
}

/** 목표 상세에서 같은 목표의 단계를 최신 묶음에 시간순으로 모은다. */
export function buildDispatchGroups(entries: readonly AgentConversationEntry[], locale: ConsoleLocale): readonly DispatchFlowGroup[] {
  const stages: BoardActionEntry[][] = [];
  let stage: BoardActionEntry[] | undefined;
  const lastStageByTarget = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind !== "board-action" || isAskAction(entry)) {
      stage = undefined;
      continue;
    }
    if (entry.status?.failed) continue;
    if (!stage) {
      stage = [];
      stages.push(stage);
    }
    stage.push(entry);
    const { key } = boardEntryTarget(entry, locale);
    if (key !== "general") lastStageByTarget.set(key, stages.length - 1);
  }

  const groups: DispatchFlowGroup[] = [];
  const carriedByTarget = new Map<string, TaggedBoardEntry[]>();
  for (const [stageIdx, entries] of stages.entries()) {
    const stayingByKey = new Map<string, TaggedBoardEntry[]>();
    const stayingKeyOrder: string[] = [];

    for (const entry of entries) {
      const { key } = boardEntryTarget(entry, locale);
      const tagged: TaggedBoardEntry = { entry, sourceStageIdx: stageIdx };
      if (key !== "general" && lastStageByTarget.get(key) !== stageIdx) {
        let bucket = carriedByTarget.get(key);
        if (!bucket) {
          bucket = [];
          carriedByTarget.set(key, bucket);
        }
        bucket.push(tagged);
        continue;
      }
      let local = stayingByKey.get(key);
      if (!local) {
        local = [];
        stayingByKey.set(key, local);
        stayingKeyOrder.push(key);
      }
      local.push(tagged);
    }

    if (stayingKeyOrder.length === 0) continue;

    const merged: TaggedBoardEntry[] = [];
    for (const key of stayingKeyOrder) {
      const carried = carriedByTarget.get(key);
      if (carried) {
        merged.push(...carried);
        carriedByTarget.delete(key);
      }
      merged.push(...stayingByKey.get(key)!);
    }

    groups.push(buildDispatchGroup(merged, locale));
  }
  return groups;
}

type StageItem =
  | { readonly kind: "raw-consult"; readonly entry: DelegationEntry; readonly pairKey: string }
  | DispatchTimelineItem;

/** 사령관 대화에는 질문·자문·경고와 일반 대화만 표시한다. */
export function buildCommodoreTimeline(entries: readonly AgentConversationEntry[], locale: ConsoleLocale): readonly DispatchTimelineItem[] {
  const staged: StageItem[] = [];

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;

    if (entry.kind === "board-action" && !isAskAction(entry)) continue;

    // 사람에게 물음(ask) + 같은 askId 의 뒤따르는 사람이 답함(ask-answered)만 하나의 Q&A 카드로 묶는다.
    if (entry.kind === "board-action") {
      if (entry.actionKey === "ask") {
        const next = entries[index + 1];
        const pairedAnswer =
          next?.kind === "board-action" &&
          next.actionKey === "ask-answered" &&
          Boolean(entry.correlationId) &&
          next.correlationId === entry.correlationId
            ? next
            : null;
        if (pairedAnswer) index += 1;
        const targetId = entry.target?.id?.trim() || entry.objectiveId.trim() || null;
        const targetTitle = entry.target?.label !== undefined ? resolveLocalizedText(entry.target.label, locale).trim() || null : null;
        const statusText = entry.status ? resolveLocalizedText(entry.status.text, locale).trim() || null : null;
        staged.push({
          kind: "exchange",
          id: `exchange:${entry.id}`,
          anchor: entry,
          exchange: {
            kind: "ask",
            id: `exchange:${entry.id}`,
            entryIds: pairedAnswer ? [entry.id, pairedAnswer.id] : [entry.id],
            at: pairedAnswer?.at ?? entry.at,
            targetId,
            targetTitle,
            statusText,
            askEntry: entry,
            answerEntry: pairedAnswer,
            askText: entry.text.trim() || null,
            answerText: pairedAnswer?.text.trim() || null,
            openableEntry: targetId ? entry : null,
          },
        });
        continue;
      }
      // 짝 없는 ask-answered(페이지 경계 등)도 깔끔한 Q&A 카드로 남긴다.
      staged.push({
        kind: "exchange",
        id: `exchange:${entry.id}`,
        anchor: entry,
        exchange: {
          kind: "ask",
          id: `exchange:${entry.id}`,
          entryIds: [entry.id],
          at: entry.at,
          targetId: null,
          targetTitle: null,
          statusText: null,
          askEntry: null,
          answerEntry: entry,
          askText: null,
          answerText: entry.text.trim() || null,
          openableEntry: null,
        },
      });
      continue;
    }

    // 지휘관 자문(consult + consult-reply)만 Q&A 카드로 묶고, 동료 사령관 전언(sent / received)은 기존 RelayLine으로 통과시킨다.
    if (entry.kind === "delegation" && isConsultEntry(entry)) {
      const pairKey = consultPairKey(entry);
      if (pairKey) {
        staged.push({ kind: "raw-consult", entry, pairKey });
        continue;
      }
      const commander = consultCommander(entry);
      if (entry.via === "consult") {
        const next = entries[index + 1];
        const pairedReply =
          next?.kind === "delegation" &&
          next.via === "consult-reply" &&
          !consultPairKey(next) &&
          speakerKey(consultCommander(next)) === speakerKey(commander)
            ? next
            : null;
        if (pairedReply) index += 1;
        const { exchange, anchor } = buildConsultExchange(entry, pairedReply);
        staged.push({ kind: "exchange", id: exchange.id, anchor, exchange });
        continue;
      }
      const { exchange, anchor } = buildConsultExchange(null, entry);
      staged.push({ kind: "exchange", id: exchange.id, anchor, exchange });
      continue;
    }

    // 경고 노트(요청 한도, 턴 실패, 스킵 등)는 비절단 경고 카드로 승격한다.
    if (entry.kind === "note" && entry.tone === "warn") {
      staged.push({ kind: "alert-note", id: `alert:${entry.id}`, entry, anchor: entry });
      continue;
    }

    staged.push({ kind: "entry", id: entry.id, entry, anchor: entry });
  }

  const consultAskByKey = new Map<string, DelegationEntry>();
  const consultReplyByKey = new Map<string, DelegationEntry>();
  for (const item of staged) {
    if (item.kind === "raw-consult") {
      if (item.entry.via === "consult" && !consultAskByKey.has(item.pairKey)) {
        consultAskByKey.set(item.pairKey, item.entry);
      } else if (item.entry.via === "consult-reply") {
        consultReplyByKey.set(item.pairKey, item.entry);
      }
    }
  }

  const emittedConsultKeys = new Set<string>();
  const rawItems: DispatchTimelineItem[] = [];

  for (const item of staged) {
    if (item.kind === "raw-consult") {
      if (item.entry.via === "consult") {
        // 같은 자문의 답변이 타임라인에 이미 있으면 답변 시각 자리에 1쌍으로 통합해 세운다.
        if (consultReplyByKey.has(item.pairKey)) continue;
        if (emittedConsultKeys.has(item.pairKey)) continue;
        emittedConsultKeys.add(item.pairKey);
        const { exchange, anchor } = buildConsultExchange(item.entry, null);
        rawItems.push({ kind: "exchange", id: exchange.id, anchor, exchange });
        continue;
      }
      if (emittedConsultKeys.has(item.pairKey)) continue;
      emittedConsultKeys.add(item.pairKey);
      const pairedAsk = consultAskByKey.get(item.pairKey) ?? null;
      const { exchange, anchor } = buildConsultExchange(pairedAsk, item.entry);
      rawItems.push({ kind: "exchange", id: exchange.id, anchor, exchange });
      continue;
    }

    rawItems.push(item);
  }
  return rawItems;
}
