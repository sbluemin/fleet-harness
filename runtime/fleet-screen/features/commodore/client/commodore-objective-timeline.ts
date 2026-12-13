import type { Translate } from "@fleet-console/i18n";
import {
  CONVERSATION_REFERENCE_MARK,
  referencePlainText,
} from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type {
  CommodoreAsk,
  CommodoreLiveEvent,
  CommodoreTranscriptEntry,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import type { ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import {
  commodoreBoardActionFromTool,
  commodoreConversationEntries,
  commodoreConversationLiveEntries,
  isCreatedCommodoreTool,
  objectiveTarget,
  type CommodoreObjectiveIndex,
} from "./commodore-chat.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

type T = Translate<CommodoreMessageKey>;

export type ObjectivePanelTimelineItem =
  | {
      readonly kind: "time";
      readonly id: string;
      readonly at: number;
    }
  | {
      readonly kind: "main-ref";
      readonly id: string;
      readonly seq: number;
      readonly at: number;
      readonly excerpt: string;
    }
  | {
      readonly kind: "consult";
      readonly id: string;
      readonly at: number;
      readonly role: "ask" | "reply";
      readonly text: string;
      readonly noAdvice?: true;
    };

export interface ObjectivePanelTimeline {
  readonly objectiveId: string;
  readonly items: readonly ObjectivePanelTimelineItem[];
  /** 이 목표에 귀속된 보드 행위 엔트리(누적 DispatchFlowBlock 투영용). */
  readonly boardActions: readonly Extract<AgentConversationEntry, { kind: "board-action" }>[];
  /** 이 목표 패널의 실제 활동 항목(자문 질문/답변, 보드 동작 흐름) 중 최신 시각(ms). 없으면 0. */
  readonly latestActivityAt: number;
}

export interface CommodoreObjectiveSplitProjection {
  /** 메인 채팅 확정 엔트리(사람↔사령관, 깨움 응답, 결정 요청·답변, 목표 무관 보드 행위·노트; 자문 제외). */
  readonly confirmedMainEntries: readonly AgentConversationEntry[];
  /** 메인 채팅 최종 엔트리(확정 + 라이브 스트리밍). */
  readonly mainEntries: readonly AgentConversationEntry[];
  /** 목표 id → 해당 목표 펼침 본문 타임라인 및 안 읽음 기준 시각. */
  readonly byObjective: ReadonlyMap<string, ObjectivePanelTimeline>;
}

interface MutableObjectiveBucket {
  readonly items: ObjectivePanelTimelineItem[];
  readonly boardActions: Extract<AgentConversationEntry, { kind: "board-action" }>[];
  latestActivityAt: number;
}

const PANEL_TIME_GAP_MS = 2 * 60_000;

/** 목표 생성·단순 메타 수정은 패널 안 읽음 점(•)을 켜지 않는다(타임라인 흐름 카드에는 유지). */
const PASSIVE_UNREAD_ACTIONS: ReadonlySet<string> = new Set([
  "add",
  "edit",
  "edit_title",
  "edit_brief",
  "edit_due",
]);

function formatMainRefExcerpt(
  text: string,
  plainRefs: readonly { readonly id: string; readonly label: string }[],
  selfObjectiveId: string,
): string {
  const pieces = text.split(CONVERSATION_REFERENCE_MARK);
  let stripped = "";
  for (let i = 0; i < pieces.length; i += 1) {
    stripped += pieces[i] ?? "";
    if (i < plainRefs.length) {
      const ref = plainRefs[i]!;
      if (ref.id !== selfObjectiveId) stripped += `@${ref.label}`;
    }
  }
  const normalized = stripped.replace(/\s+/g, " ").trim()
    || referencePlainText(text, plainRefs).replace(/\s+/g, " ").trim();
  return normalized.length > 72 ? `${normalized.slice(0, 71)}…` : normalized;
}

function resolveObjectiveTitle(t: T, index: CommodoreObjectiveIndex, objectiveId: string): string {
  const resolved = objectiveTarget(t, index, objectiveId, undefined);
  return resolved.label || objectiveId;
}

/**
 * 사령관 기록을 메인 채팅과 오른쪽 목표 패널 타임라인으로 분리한다.
 * - 사령관 응답(`text`)·라이브 스트리밍·결정 요청(`ask`/`ask-answered`)·사람 메시지는 모두 메인 채팅에 유지한다.
 * - 기존 기록에 `threadObjectiveId`가 남은 사람 메시지도 메인 채팅에 해당 목표 언급 토큰을 붙여 투영하고,
 *   목표 패널에는 `main-ref` 1줄만 남긴다.
 * - 목표 패널 타임라인에는 자문 질문·답변(`objective.consults`), 목표 보드 동작 흐름(`DispatchFlowBlock`),
 *   메인 채팅 언급 참조(`main-ref`)만 둔다(`consult_answer` 도구는 보드 동작 줄로 중복 생성하지 않는다).
 * - 자문은 메인 채팅에서 제외한다.
 */
export function projectCommodoreObjectiveSplit(input: {
  readonly t: T;
  readonly commodoreId: string;
  readonly entries: readonly CommodoreTranscriptEntry[];
  readonly live: readonly CommodoreLiveEvent[];
  readonly objectives: readonly Objective[];
  readonly asks?: readonly CommodoreAsk[] | undefined;
  readonly finished?: readonly Objective[] | null | undefined;
  readonly name?: string | undefined;
  readonly clearedAt?: number | null | undefined;
}): CommodoreObjectiveSplitProjection {
  const {
    t,
    commodoreId,
    entries,
    live,
    objectives,
    asks,
    finished = null,
    name = t("commodore.name"),
    clearedAt = null,
  } = input;

  const index: CommodoreObjectiveIndex = { live: objectives, finished };
  const commodore: ConversationSpeaker = { kind: "commodore", commodoreId, name };

  const buckets = new Map<string, MutableObjectiveBucket>();
  const bucketOf = (objectiveId: string): MutableObjectiveBucket => {
    let bucket = buckets.get(objectiveId);
    if (!bucket) {
      bucket = { items: [], boardActions: [], latestActivityAt: 0 };
      buckets.set(objectiveId, bucket);
    }
    return bucket;
  };

  const mainTranscript: CommodoreTranscriptEntry[] = [];

  // 1) 원본 기록을 순회하며 목표 대상 보드 쓰기 도구는 목표 타임라인으로, 나머지는 메인 채팅으로 투영한다.
  for (const entry of entries) {
    if (entry.kind === "message") {
      const refIds = new Set<string>();
      if (entry.objective?.id && !entry.objective.id.startsWith("commodore:")) refIds.add(entry.objective.id);
      for (const ref of entry.references ?? []) {
        if (ref.kind !== "commodore" && !ref.id.startsWith("commodore:")) refIds.add(ref.id);
      }
      const legacyThreadObjId = entry.threadObjectiveId && !entry.threadObjectiveId.startsWith("commodore:")
        ? entry.threadObjectiveId
        : undefined;
      if (legacyThreadObjId) refIds.add(legacyThreadObjId);

      // 기존 기록의 패널 입력(`threadObjectiveId`)은 메인 채팅에 목표 언급 토큰을 붙여 자연스럽게 투영한다.
      if (
        legacyThreadObjId
        && entry.objective?.id !== legacyThreadObjId
        && !(entry.references ?? []).some((ref) => ref.kind !== "commodore" && ref.id === legacyThreadObjId)
      ) {
        const title = resolveObjectiveTitle(t, index, legacyThreadObjId);
        const baseText = entry.references?.length
          ? entry.text
          : entry.text.split(CONVERSATION_REFERENCE_MARK).join("");
        mainTranscript.push({
          ...entry,
          text: `${CONVERSATION_REFERENCE_MARK} ${baseText}`,
          references: [{ id: legacyThreadObjId, title }, ...(entry.references ?? [])],
        });
      } else {
        mainTranscript.push(entry);
      }

      if (refIds.size > 0) {
        const plainRefs = [
          ...(entry.objective ? [{ id: entry.objective.id, label: entry.objective.title }] : []),
          ...(entry.references ?? []).map((ref) => ({
            id: ref.kind === "commodore" ? `commodore:${ref.id}` : ref.id,
            label: ref.title,
          })),
        ];
        for (const refId of refIds) {
          const excerpt = formatMainRefExcerpt(entry.text, plainRefs, refId);
          const bucket = bucketOf(refId);
          bucket.items.push({ kind: "main-ref", id: `ref:${entry.seq}:${refId}`, seq: entry.seq, at: entry.at, excerpt });
        }
      }
      continue;
    }

    // 목표 대상 보드 쓰기 도구는 해당 목표의 DispatchFlowBlock으로 모으고,
    // consult_answer·archive·remove 및 목표 무관 보드 행위(새 사령관 생성 등)는 중복 생성 없이 메인 규칙에 맡긴다.
    if (entry.kind === "tool") {
      if (
        entry.action
        && entry.ok !== false
        && entry.action !== "consult_answer"
        && entry.action !== "archive"
        && entry.action !== "remove"
        && entry.objectiveId
        && !isCreatedCommodoreTool(entry)
        && !entry.objectiveId.startsWith("commodore:")
      ) {
        const boardAction = commodoreBoardActionFromTool(t, commodoreId, index, commodore, entry);
        if (boardAction) {
          const bucket = bucketOf(entry.objectiveId);
          bucket.boardActions.push(boardAction);
          if (!PASSIVE_UNREAD_ACTIONS.has(entry.action)) {
            bucket.latestActivityAt = Math.max(bucket.latestActivityAt, entry.at);
          }
        }
        continue;
      }
      mainTranscript.push(entry);
      continue;
    }

    // 사령관 응답(text)·결정 요청(ask/ask-answered)·깨움·세션·오류·동료 연락 등은 모두 메인 채팅에 유지한다.
    mainTranscript.push(entry);
  }

  // 2) 메인 채팅 투영 (자문은 목표 패널 전용이므로 메인 채팅에서는 제외)
  const confirmedMainEntries = commodoreConversationEntries(
    t,
    commodoreId,
    mainTranscript,
    [],
    objectives,
    asks,
    finished,
    name,
    Number.POSITIVE_INFINITY,
  );

  // 3) 라이브 스트리밍은 턴 기원·단일 목표 여부와 무관하게 항상 메인 채팅에 투영한다.
  const mainEntries = commodoreConversationLiveEntries(
    t,
    entries,
    live,
    confirmedMainEntries,
    name,
    commodoreId,
  );

  // 4) 보드의 자문 기록(`objective.consults`)을 `clearedAt` 경계에 맞춰 각 목표 타임라인의 시각 자리에 합친다.
  const seenConsultObjectives = new Set<string>();
  for (const objective of [...objectives, ...(finished ?? [])]) {
    if (seenConsultObjectives.has(objective.id)) continue;
    seenConsultObjectives.add(objective.id);
    const consultItems: Extract<ObjectivePanelTimelineItem, { kind: "consult" }>[] = [];
    for (const consult of objective.consults ?? []) {
      if (clearedAt === null || consult.at > clearedAt) {
        consultItems.push({
          kind: "consult",
          id: `consult:${objective.id}:${consult.id}:ask`,
          at: consult.at,
          role: "ask",
          text: consult.question,
        });
      }
      if (!consult.reply) continue;
      const { text, at } = consult.reply;
      if (clearedAt !== null && at <= clearedAt) continue;
      consultItems.push({
        kind: "consult",
        id: `consult:${objective.id}:${consult.id}:reply`,
        at,
        role: "reply",
        text: text ?? "",
        ...(text === null ? { noAdvice: true as const } : {}),
      });
    }
    if (consultItems.length === 0) continue;
    consultItems.sort((a, b) => (a.at - b.at) || (a.role === b.role ? 0 : a.role === "ask" ? -1 : 1));
    const bucket = bucketOf(objective.id);
    for (const item of consultItems) {
      bucket.latestActivityAt = Math.max(bucket.latestActivityAt, item.at);
    }
    const merged: ObjectivePanelTimelineItem[] = [];
    let nextConsult = 0;
    let lastTimeAt: number | null = null;
    const appendConsult = (item: Extract<ObjectivePanelTimelineItem, { kind: "consult" }>) => {
      if (lastTimeAt === null || Math.abs(item.at - lastTimeAt) >= PANEL_TIME_GAP_MS) {
        merged.push({ kind: "time", id: `time:${item.id}`, at: item.at });
        lastTimeAt = item.at;
      }
      merged.push(item);
    };
    for (const existing of bucket.items) {
      while (nextConsult < consultItems.length && consultItems[nextConsult]!.at < existing.at) {
        appendConsult(consultItems[nextConsult++]!);
      }
      if (existing.kind === "time") lastTimeAt = existing.at;
      merged.push(existing);
    }
    while (nextConsult < consultItems.length) {
      appendConsult(consultItems[nextConsult++]!);
    }
    bucket.items.splice(0, bucket.items.length, ...merged);
  }

  const byObjective = new Map<string, ObjectivePanelTimeline>();
  for (const [objectiveId, bucket] of buckets) {
    byObjective.set(objectiveId, {
      objectiveId,
      items: bucket.items,
      boardActions: bucket.boardActions,
      latestActivityAt: bucket.latestActivityAt,
    });
  }

  return {
    confirmedMainEntries,
    mainEntries,
    byObjective,
  };
}

/** 목표별 안 읽음 여부 — 완료되지 않은 목표에 읽음 기준선 이후의 새 자문·보드 동작 흐름이 있는가. */
export function hasObjectiveUnread(
  timeline: ObjectivePanelTimeline | undefined,
  readWatermark: number,
  isDone: boolean,
): boolean {
  if (!timeline || isDone) return false;
  return timeline.latestActivityAt > readWatermark;
}
