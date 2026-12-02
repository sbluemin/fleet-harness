import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";
import type { AgentConversationEntry } from "../../../../shared/chat-renderer.js";
import type { ConversationSpeaker, GroupTimelineEntry } from "@fleet-console/protocol/features/execution/shared/conversation/types";
import { deliveryFailure } from "./group-relay.js";
import { speakerKey } from "./speaker-mark.js";

/**
 * 사령관 1:1 대화의 인라인 디스패치 플로우(Outer-Loop Flow) 투영 모델.
 *
 * `AgentConversationEntry[]` 스트림에서 보드 행위(`board-action`)를 목표별로 누적 통합한다:
 * - 같은 목표에 대한 여러 턴의 행위는 중복 카드로 쌓지 않고, 그 목표의 최신 턴 위치의 카드 1개에
 *   시간순으로 append 한다(이전 턴에 다른 미갱신 목표가 같이 있었으면 그 목표만 이전 자리에 남긴다).
 * - 자문(`consult`)·동료 연락(`sent`/`received`)·사람 질문/답변(`ask`/`ask-answered`)·
 *   경고 노트(`note[warn]`)·자율 기상 맥락(`note[wake]`)을 시간순으로 구조화한다.
 *
 * 불변식:
 * - 순수 함수 — React·DOM·전역 상태에 의존하지 않는다.
 * - 이월된 과거 턴 항목까지 모든 원본 `entry.id` 를 `entryIds` 에 보존해 `reveal` 점프가
 *   통합 카드와 해당 과거 단계 칩을 바로 찾아 펼칠 수 있다.
 * - 복구되지 않은 오류(`unrecoveredErrors`)나 진행 중(`isLive`) 그룹은 `forceOpen = true` 로 절대 자동 접지 않는다.
 */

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
  readonly actionKey: string | null;
  readonly tone: DispatchTone;
  readonly reason: string;
  readonly statusText: string | null;
  readonly errorText: string | null;
  readonly failed: boolean;
  readonly recovered: boolean;
  readonly recoveredAfterMs: number | null;
  /** 이 목표에 병합된 턴 순번(0부터). 최신 턴보다 앞선 단계는 `isEarlier = true` 다. */
  readonly turnIndex: number;
  readonly isEarlier: boolean;
  readonly sourceEntry: BoardActionEntry;
}

export interface DispatchObjectiveNode {
  readonly key: string;
  readonly targetId: string | null;
  readonly title: string;
  readonly steps: readonly DispatchStep[];
  readonly turnCount: number;
  /** 목표의 실제 현재 상태(보드의 지금 상태). 과거 액션명과 분리해 중복 배지를 없앤다. */
  readonly liveStatus: DispatchLiveStatus | null;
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
  | { readonly kind: "alert-note"; readonly id: string; readonly entry: NoteEntry; readonly anchor: AgentConversationEntry }
  | { readonly kind: "wake-divider"; readonly id: string; readonly entry: NoteEntry; readonly anchor: AgentConversationEntry };

const DONE_ACTIONS = new Set(["complete", "criteria_approve", "restore"]);
const ACTIVE_ACTIONS = new Set(["commence", "plan", "steer", "hand_off", "extend", "message", "create", "followup", "followup_retry"]);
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
  const hub = taggedEntries[0]!.entry.speaker;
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

  const unrecoveredErrors: DispatchErrorRecord[] = [];
  const recoveredErrors: DispatchErrorRecord[] = [];
  const targets: DispatchObjectiveNode[] = [];

  for (const bucket of orderedBuckets) {
    const distinctStages: number[] = [];
    const stageToTurn = new Map<number, number>();
    for (const { sourceStageIdx } of bucket.items) {
      if (!stageToTurn.has(sourceStageIdx)) {
        stageToTurn.set(sourceStageIdx, distinctStages.length);
        distinctStages.push(sourceStageIdx);
      }
    }
    const maxTurnIndex = Math.max(0, distinctStages.length - 1);

    const resolvedSteps = bucket.items.map(({ entry, sourceStageIdx }) => {
      const action = resolveLocalizedText(entry.action, locale).trim();
      const status = entry.status ? resolveLocalizedText(entry.status.text, locale).trim() : null;
      const failed = entry.status?.failed === true;
      const actionKey = entry.actionKey ?? null;
      const turnIndex = stageToTurn.get(sourceStageIdx) ?? 0;
      return {
        entry,
        action,
        actionKey,
        status,
        failed,
        turnIndex,
        reason: entry.text.trim(),
      };
    });

    const openableEntry = [...bucket.items].reverse().find(({ entry }) => Boolean(entry.target?.id || entry.objectiveId))?.entry ?? null;
    const title = bucket.title || resolvedSteps[0]?.action || "";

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
        turnIndex: current.turnIndex,
        isEarlier: current.turnIndex < maxTurnIndex,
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
      turnCount: distinctStages.length,
      liveStatus,
      finalLabel: lastStep.action,
      finalTone: hasUnrecoveredFailure ? "fail" : (liveStatus?.tone ?? lastStep.tone),
      hasFailure,
      hasUnrecoveredFailure,
      openableEntry,
    });
  }

  return {
    id: `dispatch:${taggedEntries[0]!.entry.id}`,
    entryIds,
    hub,
    startedAt,
    endedAt,
    targets,
    totalSteps: taggedEntries.length,
    unrecoveredErrors,
    recoveredErrors,
    isLive: false,
    forceOpen: unrecoveredErrors.length > 0,
    defaultExpanded: unrecoveredErrors.length > 0,
  };
}

type StageItem =
  | { readonly kind: "raw-dispatch"; readonly stageIdx: number; readonly entries: readonly BoardActionEntry[] }
  | Exclude<DispatchTimelineItem, { kind: "dispatch-group" }>;

/**
 * 사령관 대화 엔트리 목록을 인라인 디스패치 플로우 항목으로 투영한다.
 * 같은 목표의 행위는 이전 턴의 카드를 중복으로 남기지 않고 최신 턴의 단일 카드로 append 통합한다.
 */
export function buildDispatchTimeline(
  entries: readonly AgentConversationEntry[],
  locale: ConsoleLocale,
  isWorking: boolean,
): readonly DispatchTimelineItem[] {
  const staged: StageItem[] = [];
  let boardBuffer: BoardActionEntry[] = [];

  const flushBoard = () => {
    if (boardBuffer.length === 0) return;
    staged.push({ kind: "raw-dispatch", stageIdx: staged.length, entries: boardBuffer });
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
          staged.push({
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
        staged.push({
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
      staged.push({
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
      staged.push({ kind: "alert-note", id: `alert:${entry.id}`, entry, anchor: entry });
      continue;
    }

    // 자율 기상 맥락 구분선(기준 제안·검토 대기·루틴 등)
    if (entry.kind === "note" && entry.tone === "wake") {
      staged.push({ kind: "wake-divider", id: `wake:${entry.id}`, entry, anchor: entry });
      continue;
    }

    staged.push({ kind: "entry", id: entry.id, entry, anchor: entry });
  }

  flushBoard();

  // 목표별 최신 디스패치 그룹을 찾아, 같은 목표의 이전 턴 행위를 최신 카드 1개로 forward-append 한다.
  const lastStageByTarget = new Map<string, number>();
  for (const item of staged) {
    if (item.kind !== "raw-dispatch") continue;
    for (const entry of item.entries) {
      const { key } = boardEntryTarget(entry, locale);
      if (key !== "general") lastStageByTarget.set(key, item.stageIdx);
    }
  }

  const carriedByTarget = new Map<string, TaggedBoardEntry[]>();
  const rawItems: DispatchTimelineItem[] = [];

  for (const item of staged) {
    if (item.kind !== "raw-dispatch") {
      rawItems.push(item);
      continue;
    }

    const stayingByKey = new Map<string, TaggedBoardEntry[]>();
    const stayingKeyOrder: string[] = [];

    for (const entry of item.entries) {
      const { key } = boardEntryTarget(entry, locale);
      const tagged: TaggedBoardEntry = { entry, sourceStageIdx: item.stageIdx };
      if (key !== "general" && lastStageByTarget.get(key) !== item.stageIdx) {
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

    // anchor 는 이 턴의 첫 머무는 항목을 사용해 시각 구분선 위치가 최신 턴과 맞도록 한다.
    const anchor = stayingByKey.get(stayingKeyOrder[0]!)![0]!.entry;
    const group = buildDispatchGroup(merged, locale);
    rawItems.push({ kind: "dispatch-group", id: group.id, group, anchor });
  }

  // 마지막 디스패치 그룹의 라이브 상태 및 기본 펼침 여부를 확정한다.
  let lastGroupIndex = -1;
  for (let i = rawItems.length - 1; i >= 0; i -= 1) {
    if (rawItems[i]!.kind === "dispatch-group") {
      lastGroupIndex = i;
      break;
    }
  }
  if (lastGroupIndex < 0) return rawItems;

  const lastItem = rawItems[rawItems.length - 1];
  const trailingStreamingMessage =
    lastItem?.kind === "entry" && lastItem.entry.kind === "message" && lastItem.entry.streaming;

  return rawItems.map((item, idx): DispatchTimelineItem => {
    if (item.kind !== "dispatch-group") return item;
    const isLatestGroup = idx === lastGroupIndex;
    // 도구 실행 직후 답장 스트리밍이 시작되더라도 같은 턴이 끝날 때까지 isLive 를 유지해 급접힘 점프를 막는다.
    const isLive = isWorking && (idx === rawItems.length - 1 || (trailingStreamingMessage && idx === rawItems.length - 2));
    const forceOpen = item.group.unrecoveredErrors.length > 0 || isLive;
    const defaultExpanded = forceOpen || isLatestGroup;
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
