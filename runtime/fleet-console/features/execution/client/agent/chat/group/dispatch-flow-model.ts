import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { AgentConversationEntry } from "../../../../shared/chat-renderer.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "../../../../shared/conversation/types.js";
import { deliveryFailure } from "./group-relay.js";
import { speakerKey } from "./speaker-mark.js";

/**
 * 사령관 1:1 대화의 인라인 디스패치 플로우(Outer-Loop Flow) 투영 모델.
 *
 * `AgentConversationEntry[]` 스트림에서 말풍선 사이의 연속 보드 행위(`board-action`)를
 * 목표별 노드와 단계로 묶어 하나의 디스패치 플로우 그룹으로 만들고, 자문(`consult`)·동료 연락(`sent`/`received`)·
 * 사람 질문/답변(`ask`/`ask-answered`)·경고 노트(`note[warn]`)를 시간순을 깨지 않으면서 구조화된 항목으로 분리한다.
 *
 * 불변식:
 * - 순수 함수 — React·DOM·전역 상태에 의존하지 않는다.
 * - 모든 원본 `entry.id` 를 `entryIds` 에 보존해 `reveal` 점프가 접힌 리본 안의 항목도 찾아 펼칠 수 있다.
 * - 복구되지 않은 오류(`unrecoveredErrors`)나 진행 중(`isLive`) 그룹은 `forceOpen = true` 로 절대 자동 접지 않는다.
 */

export type BoardActionEntry = Extract<GroupTimelineEntry, { kind: "board-action" }>;
export type DelegationEntry = Extract<GroupTimelineEntry, { kind: "delegation" }>;
export type NoteEntry = Extract<AgentConversationEntry, { kind: "note" }>;

export type DispatchTone = "done" | "active" | "warn" | "fail" | "neutral";

export interface DispatchStep {
  readonly id: string;
  readonly at: number | null;
  readonly action: string;
  readonly actionKey: string | null;
  readonly tone: DispatchTone;
  readonly reason: string;
  readonly statusText: string | null;
  readonly errorText: string | null;
  readonly failed: boolean;
  readonly recovered: boolean;
  readonly recoveredAfterMs: number | null;
  readonly sourceEntry: BoardActionEntry;
}

export interface DispatchObjectiveNode {
  readonly key: string;
  readonly targetId: string | null;
  readonly title: string;
  readonly steps: readonly DispatchStep[];
  readonly finalLabel: string;
  readonly finalTone: DispatchTone;
  readonly hasFailure: boolean;
  readonly hasUnrecoveredFailure: boolean;
  readonly openableEntry: BoardActionEntry | null;
}

export interface DispatchErrorRecord {
  readonly id: string;
  readonly targetKey: string;
  readonly targetId: string | null;
  readonly targetTitle: string;
  readonly action: string;
  readonly message: string;
  readonly at: number | null;
  readonly recovered: boolean;
  readonly recoveredAfterMs: number | null;
  readonly openableEntry: BoardActionEntry | null;
}

export interface DispatchFlowGroup {
  readonly id: string;
  readonly entryIds: readonly string[];
  readonly hub: ConversationSpeaker;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly targets: readonly DispatchObjectiveNode[];
  readonly totalSteps: number;
  readonly unrecoveredErrors: readonly DispatchErrorRecord[];
  readonly recoveredErrors: readonly DispatchErrorRecord[];
  readonly isLive: boolean;
  readonly forceOpen: boolean;
  readonly defaultExpanded: boolean;
}

export type DispatchExchange =
  | {
      readonly kind: "consult";
      readonly id: string;
      readonly entryIds: readonly string[];
      readonly at: number | null;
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
      readonly kind: "peer";
      readonly id: string;
      readonly entryIds: readonly string[];
      readonly at: number | null;
      readonly direction: "sent" | "received";
      readonly sender: ConversationSpeaker;
      readonly recipient: ConversationSpeaker;
      readonly text: string;
      readonly failureText: string | null;
      readonly sourceEntry: DelegationEntry;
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
  | { readonly kind: "dispatch-group"; readonly id: string; readonly group: DispatchFlowGroup; readonly anchor: AgentConversationEntry }
  | { readonly kind: "exchange"; readonly id: string; readonly exchange: DispatchExchange; readonly anchor: AgentConversationEntry }
  | { readonly kind: "alert-note"; readonly id: string; readonly entry: NoteEntry; readonly anchor: AgentConversationEntry };

const DONE_ACTIONS = new Set(["complete", "criteria_approve", "restore"]);
const ACTIVE_ACTIONS = new Set(["commence", "plan", "steer", "hand_off", "extend", "add", "message", "create", "followup", "followup_retry"]);
const WARN_ACTIONS = new Set(["criteria_reject", "stop", "reopen", "hand_to_person", "discard", "followup_discard", "followup_abandon", "archive", "purge", "remove"]);

function actionTone(actionKey: string | null, failed: boolean): DispatchTone {
  if (failed) return "fail";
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

function buildDispatchGroup(
  rawEntries: readonly BoardActionEntry[],
  locale: ConsoleLocale,
): DispatchFlowGroup {
  const hub = rawEntries[0]!.speaker;
  const entryIds = rawEntries.map((entry) => entry.id);
  let startedAt: number | null = null;
  let endedAt: number | null = null;

  interface Bucket {
    readonly key: string;
    readonly targetId: string | null;
    title: string;
    readonly entries: BoardActionEntry[];
  }
  const buckets = new Map<string, Bucket>();
  const orderedBuckets: Bucket[] = [];

  for (const entry of rawEntries) {
    if (entry.at !== null) {
      if (startedAt === null || entry.at < startedAt) startedAt = entry.at;
      if (endedAt === null || entry.at > endedAt) endedAt = entry.at;
    }
    const resolvedLabel = entry.target?.label !== undefined ? resolveLocalizedText(entry.target.label, locale).trim() : "";
    const targetId = entry.target?.id?.trim() || entry.objectiveId.trim() || null;
    const key = targetId ? `id:${targetId}` : resolvedLabel ? `label:${resolvedLabel}` : "general";
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { key, targetId, title: resolvedLabel, entries: [] };
      buckets.set(key, bucket);
      orderedBuckets.push(bucket);
    } else if (!bucket.title && resolvedLabel) {
      bucket.title = resolvedLabel;
    }
    bucket.entries.push(entry);
  }

  const unrecoveredErrors: DispatchErrorRecord[] = [];
  const recoveredErrors: DispatchErrorRecord[] = [];
  const targets: DispatchObjectiveNode[] = [];

  for (const bucket of orderedBuckets) {
    const resolvedSteps = bucket.entries.map((entry) => {
      const action = resolveLocalizedText(entry.action, locale).trim();
      const status = entry.status ? resolveLocalizedText(entry.status.text, locale).trim() : null;
      const failed = entry.status?.failed === true;
      const actionKey = entry.actionKey ?? null;
      return {
        entry,
        action,
        actionKey,
        status,
        failed,
        reason: entry.text.trim(),
      };
    });

    const openableEntry = [...bucket.entries].reverse().find((entry) => Boolean(entry.target?.id || entry.objectiveId)) ?? null;
    const title = bucket.title || resolvedSteps[0]?.action || "";

    const steps: DispatchStep[] = resolvedSteps.map((current, index) => {
      let recovered = false;
      let recoveredAfterMs: number | null = null;
      if (current.failed) {
        const matchKey = current.actionKey ?? current.action;
        for (let next = index + 1; next < resolvedSteps.length; next += 1) {
          const later = resolvedSteps[next]!;
          if (later.failed) continue;
          if ((later.actionKey ?? later.action) === matchKey) {
            recovered = true;
            if (current.entry.at !== null && later.entry.at !== null && later.entry.at >= current.entry.at) {
              recoveredAfterMs = later.entry.at - current.entry.at;
            }
            break;
          }
        }
      }
      const errorText = current.failed ? (current.status || current.action) : null;
      const statusText = !current.failed ? current.status : null;
      const step: DispatchStep = {
        id: current.entry.id,
        at: current.entry.at,
        action: current.action,
        actionKey: current.actionKey,
        tone: actionTone(current.actionKey, current.failed),
        reason: current.reason,
        statusText,
        errorText,
        failed: current.failed,
        recovered,
        recoveredAfterMs,
        sourceEntry: current.entry,
      };
      if (current.failed && errorText) {
        const record: DispatchErrorRecord = {
          id: current.entry.id,
          targetKey: bucket.key,
          targetId: bucket.targetId,
          targetTitle: title,
          action: current.action,
          message: errorText,
          at: current.entry.at,
          recovered,
          recoveredAfterMs,
          openableEntry,
        };
        if (recovered) recoveredErrors.push(record);
        else unrecoveredErrors.push(record);
      }
      return step;
    });

    const lastStep = steps[steps.length - 1]!;
    const hasFailure = steps.some((step) => step.failed);
    const hasUnrecoveredFailure = steps.some((step) => step.failed && !step.recovered);

    targets.push({
      key: bucket.key,
      targetId: bucket.targetId,
      title,
      steps,
      finalLabel: lastStep.action,
      finalTone: hasUnrecoveredFailure ? "fail" : lastStep.tone,
      hasFailure,
      hasUnrecoveredFailure,
      openableEntry,
    });
  }

  return {
    id: `dispatch:${rawEntries[0]!.id}`,
    entryIds,
    hub,
    startedAt,
    endedAt,
    targets,
    totalSteps: rawEntries.length,
    unrecoveredErrors,
    recoveredErrors,
    isLive: false,
    forceOpen: unrecoveredErrors.length > 0,
    defaultExpanded: unrecoveredErrors.length > 0,
  };
}

/**
 * 사령관 대화 엔트리 목록을 인라인 디스패치 플로우 항목으로 투영한다.
 */
export function buildDispatchTimeline(
  entries: readonly AgentConversationEntry[],
  locale: ConsoleLocale,
  isWorking: boolean,
): readonly DispatchTimelineItem[] {
  const rawItems: DispatchTimelineItem[] = [];
  let boardBuffer: BoardActionEntry[] = [];

  const flushBoard = () => {
    if (boardBuffer.length === 0) return;
    const anchor = boardBuffer[0]!;
    const group = buildDispatchGroup(boardBuffer, locale);
    rawItems.push({ kind: "dispatch-group", id: group.id, group, anchor });
    boardBuffer = [];
  };

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;

    if (entry.kind === "board-action" && !isAskAction(entry)) {
      boardBuffer.push(entry);
      continue;
    }

    flushBoard();

    // 사람에게 물음(ask) + 같은 askId 의 뒤따르는 사람이 답함(ask-answered)만 하나의 Q&A 카드로 묶는다.
    if (entry.kind === "board-action" && isAskAction(entry)) {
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
        rawItems.push({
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
      rawItems.push({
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

    // 지휘관 자문(consult + consult-reply) 및 동료 사령관 전언(sent / received)
    if (entry.kind === "delegation") {
      if (isConsultEntry(entry)) {
        const commander = consultCommander(entry);
        const commodore = consultCommodore(entry);
        if (entry.via === "consult") {
          const next = entries[index + 1];
          const pairedReply =
            next?.kind === "delegation" &&
            next.via === "consult-reply" &&
            speakerKey(consultCommander(next)) === speakerKey(commander)
              ? next
              : null;
          if (pairedReply) index += 1;
          const failureText = deliveryFailure(entry) ?? (pairedReply ? deliveryFailure(pairedReply) : null);
          rawItems.push({
            kind: "exchange",
            id: `exchange:${entry.id}`,
            anchor: entry,
            exchange: {
              kind: "consult",
              id: `exchange:${entry.id}`,
              entryIds: pairedReply ? [entry.id, pairedReply.id] : [entry.id],
              at: pairedReply?.at ?? entry.at,
              commander,
              commodore,
              askEntry: entry,
              replyEntry: pairedReply,
              questionText: entry.text.trim() || null,
              replyText: pairedReply?.text.trim() || null,
              noAdvice: pairedReply?.noAdvice === true,
              failureText,
              openEntryId: pairedReply?.id ?? entry.id,
            },
          });
          continue;
        }
        rawItems.push({
          kind: "exchange",
          id: `exchange:${entry.id}`,
          anchor: entry,
          exchange: {
            kind: "consult",
            id: `exchange:${entry.id}`,
            entryIds: [entry.id],
            at: entry.at,
            commander,
            commodore,
            askEntry: null,
            replyEntry: entry,
            questionText: null,
            replyText: entry.text.trim() || null,
            noAdvice: entry.noAdvice === true,
            failureText: deliveryFailure(entry),
            openEntryId: entry.id,
          },
        });
        continue;
      }

      const direction = entry.received ? "received" : "sent";
      const recipient = entry.recipients[0] ?? entry.sender;
      rawItems.push({
        kind: "exchange",
        id: `exchange:${entry.id}`,
        anchor: entry,
        exchange: {
          kind: "peer",
          id: `exchange:${entry.id}`,
          entryIds: [entry.id],
          at: entry.at,
          direction,
          sender: entry.sender,
          recipient,
          text: entry.text.trim(),
          failureText: deliveryFailure(entry),
          sourceEntry: entry,
        },
      });
      continue;
    }

    // 경고 노트(요청 한도, 턴 실패, 스킵 등)는 비절단 경고 카드로 승격한다.
    if (entry.kind === "note" && entry.tone === "warn") {
      rawItems.push({ kind: "alert-note", id: `alert:${entry.id}`, entry, anchor: entry });
      continue;
    }

    rawItems.push({ kind: "entry", id: entry.id, entry, anchor: entry });
  }

  flushBoard();

  // 마지막 디스패치 그룹의 라이브 상태 및 기본 펼침 여부를 확정한다.
  let lastGroupIndex = -1;
  for (let i = rawItems.length - 1; i >= 0; i -= 1) {
    if (rawItems[i]!.kind === "dispatch-group") {
      lastGroupIndex = i;
      break;
    }
  }
  if (lastGroupIndex < 0) return rawItems;

  return rawItems.map((item, idx): DispatchTimelineItem => {
    if (item.kind !== "dispatch-group") return item;
    const isLatestGroup = idx === lastGroupIndex;
    const isLive = isWorking && idx === rawItems.length - 1;
    const forceOpen = item.group.unrecoveredErrors.length > 0 || isLive;
    const isRichLatest = isLatestGroup && (item.group.totalSteps >= 2 || item.group.targets.length >= 2 || item.group.recoveredErrors.length > 0);
    const defaultExpanded = forceOpen || isRichLatest;
    if (isLive === item.group.isLive && forceOpen === item.group.forceOpen && defaultExpanded === item.group.defaultExpanded) {
      return item;
    }
    return {
      ...item,
      group: {
        ...item.group,
        isLive,
        forceOpen,
        defaultExpanded,
      },
    };
  });
}
