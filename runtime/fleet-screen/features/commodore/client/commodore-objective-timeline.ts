import type { Translate } from "@fleet-console/i18n";
import { referencePlainText } from "@fleet-console/protocol/features/execution/shared/conversation/references";
import type {
  CommodoreAsk,
  CommodoreLiveEvent,
  CommodoreRunTurn,
  CommodoreTranscriptEntry,
  CommodoreTurnSource,
} from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import type { AgentConversationEntry } from "../../execution/shared/chat-renderer.js";
import type { ConversationSpeaker } from "../../execution/shared/conversation/types.js";
import type { CommodoreBoardObjective as Objective } from "../../objectives/shared/commodore-board-client.js";
import {
  answeredText,
  askMarkdown,
  commodoreBoardActionFromTool,
  commodoreConversationEntries,
  commodoreConversationLiveEntries,
  isCreatedCommodoreTool,
  objectiveTarget,
  plainFirstLine,
  type CommodoreObjectiveIndex,
} from "./commodore-chat.js";
import type { CommodoreMessageKey } from "./i18n/index.js";

type T = Translate<CommodoreMessageKey>;

/** 메인 채팅에 1줄 '결정 필요' 알림을 남기는 깨움/범위 코드. */
export const DECISION_WAKE_CODES: ReadonlySet<string> = new Set([
  "review",
  "criteria",
  "stalled",
  "resume-failed",
  "member-failed",
  "followup-failed",
]);

/** 1단계 소급 복원에서 사람 기원으로 판정하는 이유 코드. */
const HUMAN_TRIGGER_CODES: ReadonlySet<string> = new Set([
  "message",
  "answered",
  "returned",
  "retry",
]);

/** 1단계 소급 복원에서 세션 수명주기 보조 토큰(독립 깨움 사유로 보지 않음). */
const LIFECYCLE_TOKENS: ReadonlySet<string> = new Set([
  "rotated",
  "restart",
  "started",
]);

function reasonBaseCode(token: string): string {
  const idx = token.indexOf(":");
  return idx >= 0 ? token.slice(0, idx) : token;
}

export type ObjectivePanelTimelineItem =
  | {
      readonly kind: "time";
      readonly id: string;
      readonly at: number;
    }
  | {
      readonly kind: "reply";
      readonly id: string;
      readonly seq: number;
      readonly at: number;
      readonly text: string;
      readonly needsDecision: boolean;
    }
  | {
      readonly kind: "human";
      readonly id: string;
      readonly seq: number;
      readonly at: number;
      readonly text: string;
    }
  | {
      readonly kind: "board-actions";
      readonly id: string;
      readonly at: number;
      readonly entries: readonly Extract<AgentConversationEntry, { kind: "board-action" }>[];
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
  /** 이 목표의 결정 필요 턴별 최대 seq 목록(안 읽음 숫자 배지 계산). */
  readonly decisionTurnSeqs: readonly number[];
  /** 이 목표의 일반 진행 턴별 최대 seq 목록(안 읽음 점 계산). */
  readonly updateTurnSeqs: readonly number[];
  /** 이 목표에 속한 모든 타임라인 항목 중 최대 seq(읽음 처리 기준선). */
  readonly maxSeq: number;
}

export interface MainDecisionAlertSpec {
  readonly id: string;
  readonly at: number;
  readonly maxSeq: number;
  readonly primaryObjectiveId: string;
  readonly objectiveIds: readonly string[];
  readonly title: string;
  readonly summary: string;
}

export interface LiveAttribution {
  readonly target: "main" | "objectives";
  readonly objectiveIds: readonly string[];
  readonly streamingText: string;
  readonly streamingTool: string | null;
}

export interface CommodoreObjectiveSplitProjection {
  /** 정화된 메인 채팅 엔트리(사람↔사령관 + 1줄 결정 필요 알림 + 목표 무관 보드 행위·노트). */
  readonly mainEntries: readonly AgentConversationEntry[];
  /** 메인에 배치된 1줄 결정 필요 알림 메타 목록. */
  readonly alerts: readonly MainDecisionAlertSpec[];
  /** 목표 id → 해당 목표 펼침 본문 타임라인 및 안 읽음 메타. */
  readonly byObjective: ReadonlyMap<string, ObjectivePanelTimeline>;
  /** 라이브 스트리밍 귀속(메인 또는 특정 목표들). */
  readonly live: LiveAttribution;
  /** 메인 채팅이 현재 턴의 작업 중 표시를 띄워야 하는가. */
  readonly mainWorking: boolean;
}

interface TurnSegment {
  readonly wake?: Extract<CommodoreTranscriptEntry, { kind: "wake" }>;
  readonly wakeScope?: Extract<CommodoreTranscriptEntry, { kind: "wake-scope" }>;
  readonly entries: CommodoreTranscriptEntry[];
  readonly leadingPendingPanelObjectiveIds: Set<string>;
  readonly leadingPendingMainMessage: boolean;
}

interface ClassifiedTurn {
  readonly segment: TurnSegment;
  readonly source: CommodoreTurnSource;
  readonly threadObjectiveId?: string;
  readonly steeredToMainAtSeq?: number;
  readonly objectiveIds: readonly string[];
  readonly needsDecision: boolean;
  readonly decisionObjectiveIds: readonly string[];
  readonly maxSeq: number;
  readonly at: number;
}

function segmentTranscript(entries: readonly CommodoreTranscriptEntry[]): {
  readonly turns: readonly TurnSegment[];
  readonly turnIndexBySeq: ReadonlyMap<number, number>;
  readonly panelMessageBySeq: ReadonlyMap<number, string>;
} {
  const turns: TurnSegment[] = [];
  const turnIndexBySeq = new Map<number, number>();
  const panelMessageBySeq = new Map<number, string>();
  const pendingPanelObjectives = new Set<string>();
  let pendingMainMessage = false;
  let current: TurnSegment | null = null;

  const openLeadingTurn = () => {
    current = {
      entries: [],
      leadingPendingPanelObjectiveIds: new Set(pendingPanelObjectives),
      leadingPendingMainMessage: pendingMainMessage,
    };
    pendingPanelObjectives.clear();
    pendingMainMessage = false;
    turns.push(current);
  };

  for (const entry of entries) {
    if (entry.kind === "message") {
      if (entry.threadObjectiveId) {
        panelMessageBySeq.set(entry.seq, entry.threadObjectiveId);
        if (current === null) pendingPanelObjectives.add(entry.threadObjectiveId);
      } else if (current === null) {
        pendingMainMessage = true;
      }
      if (current !== null) {
        current.entries.push(entry);
        turnIndexBySeq.set(entry.seq, turns.length - 1);
      }
      continue;
    }

    if (entry.kind === "wake") {
      current = {
        wake: entry,
        entries: [entry],
        leadingPendingPanelObjectiveIds: new Set(pendingPanelObjectives),
        leadingPendingMainMessage: pendingMainMessage,
      };
      pendingPanelObjectives.clear();
      pendingMainMessage = false;
      turns.push(current);
      turnIndexBySeq.set(entry.seq, turns.length - 1);
      continue;
    }

    if (entry.kind === "wake-scope") {
      if (current === null) openLeadingTurn();
      const target = current!;
      turns[turns.length - 1] = { ...target, wakeScope: entry };
      current = turns[turns.length - 1]!;
      current.entries.push(entry);
      turnIndexBySeq.set(entry.seq, turns.length - 1);
      continue;
    }

    if (entry.kind === "session") {
      current = null;
      continue;
    }

    if (
      entry.kind === "text"
      || entry.kind === "thinking"
      || entry.kind === "tool"
      || entry.kind === "ask"
      || entry.kind === "result"
      || entry.kind === "delivered"
    ) {
      if (current === null) openLeadingTurn();
      current!.entries.push(entry);
      turnIndexBySeq.set(entry.seq, turns.length - 1);
      if (entry.kind === "result") {
        current = null;
      }
      continue;
    }
  }

  return { turns, turnIndexBySeq, panelMessageBySeq };
}

function classifyTurn(
  segment: TurnSegment,
  panelMessageBySeq: ReadonlyMap<number, string>,
): ClassifiedTurn {
  // 여는 메타는 wake(없으면 첫 메타 기록) 기준 — 중도 steer가 앞선 출력의 기원을 덮어쓰지 않게 한다.
  let metaSource: CommodoreTurnSource | undefined = segment.wake?.source;
  let metaThreadObjectiveId: string | undefined = segment.wake?.threadObjectiveId;

  for (const entry of segment.entries) {
    if (metaSource === undefined && "source" in entry && entry.source) {
      metaSource = entry.source;
    }
    if (metaThreadObjectiveId === undefined && "threadObjectiveId" in entry && entry.threadObjectiveId) {
      metaThreadObjectiveId = entry.threadObjectiveId;
    }
  }

  const reasons = segment.wake?.reasons ?? [];
  const reasonCodes = reasons.map(reasonBaseCode);
  const hasHumanTrigger = reasonCodes.some((code) => HUMAN_TRIGGER_CODES.has(code));
  const hasNonHumanWakeReason = reasonCodes.some((code) => !HUMAN_TRIGGER_CODES.has(code) && !LIFECYCLE_TOKENS.has(code));

  // 2단계 메타 우선 → 1단계 소급 복원 폴백
  let source: CommodoreTurnSource;
  if (metaSource !== undefined) {
    source = metaSource;
  } else if (segment.wake) {
    if (hasHumanTrigger) {
      source = hasNonHumanWakeReason ? "mixed" : "human";
    } else {
      source = "wake";
    }
  } else {
    // 페이지 경계 앞쪽 잘린 턴: 2단계 메타가 없으면 메인 유지(보수 분류)
    source = "human";
  }

  // 목표 패널 입력 턴 소급 판정: 2단계 threadObjectiveId가 없어도 직전 미소비 메시지가 모두 단일 패널 목표 것이면 그 목표로 귀속
  let threadObjectiveId = metaThreadObjectiveId;
  if (
    threadObjectiveId === undefined
    && source === "human"
    && !segment.leadingPendingMainMessage
    && segment.leadingPendingPanelObjectiveIds.size === 1
  ) {
    threadObjectiveId = [...segment.leadingPendingPanelObjectiveIds][0];
  }

  // 중도 steer로 메인 메시지(또는 다른 목표 패널 메시지)가 주입된 첫 지점 — 이후 출력이 여는 스레드에 묶이지 않게 기록한다.
  let steeredToMainAtSeq: number | undefined;
  for (const entry of segment.entries) {
    if (entry.kind !== "delivered") continue;
    for (const seq of entry.seqs) {
      const msgObjective = panelMessageBySeq.get(seq);
      if (!msgObjective || (threadObjectiveId !== undefined && msgObjective !== threadObjectiveId)) {
        steeredToMainAtSeq = entry.seq;
        break;
      }
    }
    if (steeredToMainAtSeq !== undefined) break;
  }

  // 귀속 목표 ID 수집
  const objectiveIdSet = new Set<string>();
  const addId = (id: string | undefined) => {
    if (id && !id.startsWith("commodore:")) objectiveIdSet.add(id);
  };

  if (threadObjectiveId) addId(threadObjectiveId);
  if (segment.wakeScope) {
    for (const woke of segment.wakeScope.woke) addId(woke.id);
  }
  for (const entry of segment.entries) {
    if (entry.kind === "tool" && entry.ok !== false && !isCreatedCommodoreTool(entry)) {
      addId(entry.objectiveId);
    } else if (entry.kind === "ask") {
      addId(entry.objective?.id);
    }
  }

  // 결정 필요 판정: ask, hand_to_person, 또는 깨움/범위 코드가 DECISION_WAKE_CODES
  const decisionObjSet = new Set<string>();
  let needsDecision = false;

  if (reasonCodes.some((code) => DECISION_WAKE_CODES.has(code))) {
    needsDecision = true;
  }
  if (segment.wakeScope) {
    for (const woke of segment.wakeScope.woke) {
      if (woke.codes.some((code) => DECISION_WAKE_CODES.has(reasonBaseCode(code)))) {
        needsDecision = true;
        addId(woke.id);
        decisionObjSet.add(woke.id);
      }
    }
  }
  for (const entry of segment.entries) {
    if (entry.kind === "ask") {
      needsDecision = true;
      if (entry.objective?.id) decisionObjSet.add(entry.objective.id);
    } else if (entry.kind === "tool" && entry.ok !== false && entry.action === "hand_to_person") {
      needsDecision = true;
      if (entry.objectiveId && !entry.objectiveId.startsWith("commodore:")) {
        decisionObjSet.add(entry.objectiveId);
      }
    }
  }

  const objectiveIds = [...objectiveIdSet];
  const decisionObjectiveIds = decisionObjSet.size > 0
    ? [...decisionObjSet]
    : objectiveIds;

  const maxSeq = segment.entries.reduce((max, entry) => Math.max(max, entry.seq), segment.wake?.seq ?? 0);
  const lastContent = [...segment.entries].reverse().find(
    (entry) => entry.kind === "text" || entry.kind === "ask" || entry.kind === "tool" || entry.kind === "wake",
  );
  const at = lastContent?.at ?? segment.wake?.at ?? segment.entries[0]?.at ?? 0;

  return {
    segment,
    source,
    ...(threadObjectiveId ? { threadObjectiveId } : {}),
    ...(steeredToMainAtSeq !== undefined ? { steeredToMainAtSeq } : {}),
    objectiveIds,
    needsDecision,
    decisionObjectiveIds,
    maxSeq,
    at,
  };
}

/** 턴이 메인 채팅에서 빠져 목표 패널로 귀속되는가. */
function isObjectivePanelTurn(turn: ClassifiedTurn): boolean {
  if (turn.source === "mixed") return false;
  if (turn.threadObjectiveId) return true;
  if (turn.source === "wake" && turn.objectiveIds.length > 0) return true;
  return false;
}

/**
 * 개별 출력 기록(`text`·`ask`)의 실제 귀속 목표 목록(`null`이면 메인 채팅).
 * 중도 메인 `steer`로 `session.ts`가 `threadObjectiveId`를 비우거나 `source`를 `"mixed"`로 바꾼 뒤의 출력은
 * 여는 턴의 스레드에 묶지 않고 기록 자체의 유효 귀속을 따른다.
 */
function resolveTurnEntryTargets(
  turn: ClassifiedTurn,
  entry: Extract<CommodoreTranscriptEntry, { kind: "text" | "ask" }>,
): readonly string[] | null {
  if (entry.source !== undefined) {
    if (entry.source === "mixed") return null;
    if (entry.source === "human") {
      return entry.threadObjectiveId ? [entry.threadObjectiveId] : null;
    }
    if (entry.threadObjectiveId) return [entry.threadObjectiveId];
    return turn.objectiveIds.length > 0 ? turn.objectiveIds : null;
  }
  if (turn.steeredToMainAtSeq !== undefined && entry.seq > turn.steeredToMainAtSeq) {
    return null;
  }
  if (!isObjectivePanelTurn(turn)) return null;
  return turn.threadObjectiveId ? [turn.threadObjectiveId] : turn.objectiveIds;
}

function summarizeDecisionTurn(t: T, turn: ClassifiedTurn): string {
  for (const entry of turn.segment.entries) {
    if (entry.kind === "ask" && entry.reason.trim()) {
      return plainFirstLine(entry.reason);
    }
  }
  for (const entry of turn.segment.entries) {
    if (entry.kind === "tool" && entry.ok !== false && entry.action === "hand_to_person" && entry.summary?.trim()) {
      return plainFirstLine(entry.summary);
    }
  }
  for (const entry of turn.segment.entries) {
    if (entry.kind === "text" && entry.text.trim()) {
      const line = plainFirstLine(entry.text);
      if (line) return line;
    }
  }
  return t("commodore.panel.decisionFallback");
}

function resolveObjectiveTitle(t: T, index: CommodoreObjectiveIndex, objectiveId: string): string {
  const resolved = objectiveTarget(t, index, objectiveId, undefined);
  return resolved.label || objectiveId;
}

function objectiveIdOfAsk(entry: Extract<CommodoreTranscriptEntry, { kind: "ask" }>): string | undefined {
  const id = entry.objective?.id;
  return id && !id.startsWith("commodore:") ? id : undefined;
}

function formatAlertTitle(t: T, index: CommodoreObjectiveIndex, objectiveIds: readonly string[]): string {
  const primaryId = objectiveIds[0]!;
  const primaryTitle = resolveObjectiveTitle(t, index, primaryId);
  return objectiveIds.length > 1
    ? t("commodore.panel.otherObjectives", { title: primaryTitle, n: objectiveIds.length - 1 })
    : primaryTitle;
}

function hasResolutionBetween(
  resolutionSeqs: readonly number[] | undefined,
  earlierSeq: number,
  laterSeq: number,
): boolean {
  if (!resolutionSeqs || resolutionSeqs.length === 0) return false;
  return resolutionSeqs.some((seq) => seq > earlierSeq && seq < laterSeq);
}

/**
 * 같은 목표에 대해 해결(답변·패널 메시지) 없이 겹친 결정 알림을 최신/대표 1줄로 병합한다.
 * 다중 목표 알림에서 일부 목표가 별도 결정 알림과 겹치면 해당 목표만 빼고 남은 목표는 유지한다.
 */
function deduplicateDecisionAlerts(
  rawAlerts: readonly MainDecisionAlertSpec[],
  resolutionSeqsByObjective: ReadonlyMap<string, readonly number[]>,
  t: T,
  index: CommodoreObjectiveIndex,
): readonly MainDecisionAlertSpec[] {
  if (rawAlerts.length <= 1) return rawAlerts;
  const sorted = [...rawAlerts].sort((a, b) => (a.at - b.at) || (a.maxSeq - b.maxSeq));
  const latestCoveredSeqByObjective = new Map<string, number>();
  const keptReversed: MainDecisionAlertSpec[] = [];

  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const candidate = sorted[i]!;
    const keptIds = candidate.objectiveIds.filter((id) => {
      const laterSeq = latestCoveredSeqByObjective.get(id);
      if (laterSeq === undefined) return true;
      return hasResolutionBetween(resolutionSeqsByObjective.get(id), candidate.maxSeq, laterSeq);
    });
    if (keptIds.length === 0) continue;
    for (const id of keptIds) {
      if (!latestCoveredSeqByObjective.has(id)) {
        latestCoveredSeqByObjective.set(id, candidate.maxSeq);
      } else {
        // 별도 이전 주기의 알림을 남기는 경우에도 더 앞선 중복과 비교할 최신 기준을 갱신한다.
        latestCoveredSeqByObjective.set(id, candidate.maxSeq);
      }
    }
    const primaryObjectiveId = keptIds[0]!;
    keptReversed.push({
      ...candidate,
      primaryObjectiveId,
      objectiveIds: keptIds,
      title: formatAlertTitle(t, index, keptIds),
    });
  }

  return keptReversed.reverse();
}

/** 라이브 스트리밍 사건과 진행 중 턴(`run.turn`)을 메인 채팅 또는 목표 패널로 귀속한다. */
export function resolveCommodoreLiveAttribution(
  entries: readonly CommodoreTranscriptEntry[],
  live: readonly CommodoreLiveEvent[],
  runTurn?: CommodoreRunTurn,
): LiveAttribution {
  const boundary = entries.findLast(
    (entry) => entry.kind === "wake" || entry.kind === "result" || entry.kind === "session" || entry.kind === "error",
  );
  const activeTurnOpen = boundary?.kind === "wake" || runTurn !== undefined;
  const streamingText = activeTurnOpen
    ? live.filter((event) => event.kind === "text-delta").map((event) => event.text).join("")
    : "";
  const lastToolStart = activeTurnOpen
    ? [...live].reverse().find((event): event is Extract<CommodoreLiveEvent, { kind: "tool-start" }> => event.kind === "tool-start")
    : undefined;
  const streamingTool = lastToolStart?.name ?? null;

  if (!activeTurnOpen) {
    return { target: "main", objectiveIds: [], streamingText: "", streamingTool: null };
  }

  // 1순위: 라이브 실행 턴 메타(`view.run.turn`)
  if (runTurn) {
    if (runTurn.source === "mixed") {
      return { target: "main", objectiveIds: [], streamingText, streamingTool };
    }
    if (runTurn.threadObjectiveId) {
      return { target: "objectives", objectiveIds: [runTurn.threadObjectiveId], streamingText, streamingTool };
    }
    if (runTurn.source === "wake") {
      const ids = (runTurn.objectiveIds ?? []).filter((id) => id && !id.startsWith("commodore:"));
      if (ids.length > 0) {
        return { target: "objectives", objectiveIds: ids, streamingText, streamingTool };
      }
    }
    if (runTurn.source === "human") {
      return { target: "main", objectiveIds: [], streamingText, streamingTool };
    }
  }

  // 2순위: 라이브 사건 자체의 메타
  const liveMeta = [...live].reverse().find((event) => event.source !== undefined || event.threadObjectiveId !== undefined);
  if (liveMeta) {
    if (liveMeta.source === "mixed") {
      return { target: "main", objectiveIds: [], streamingText, streamingTool };
    }
    if (liveMeta.threadObjectiveId) {
      return { target: "objectives", objectiveIds: [liveMeta.threadObjectiveId], streamingText, streamingTool };
    }
    if (liveMeta.source === "human") {
      return { target: "main", objectiveIds: [], streamingText, streamingTool };
    }
  }

  // 3순위: 기록 끝의 열린 wake/wake-scope 소급 판정
  if (boundary?.kind === "wake") {
    const { turns, panelMessageBySeq } = segmentTranscript(entries);
    const lastTurn = turns.at(-1);
    if (lastTurn && lastTurn.wake?.seq === boundary.seq) {
      const classified = classifyTurn(lastTurn, panelMessageBySeq);
      if (classified.steeredToMainAtSeq !== undefined) {
        return { target: "main", objectiveIds: [], streamingText, streamingTool };
      }
      if (isObjectivePanelTurn(classified)) {
        const ids = classified.threadObjectiveId ? [classified.threadObjectiveId] : classified.objectiveIds;
        if (ids.length > 0) {
          return { target: "objectives", objectiveIds: ids, streamingText, streamingTool };
        }
      }
    }
  }

  return { target: "main", objectiveIds: [], streamingText, streamingTool };
}

interface MutableObjectiveBucket {
  readonly items: ObjectivePanelTimelineItem[];
  readonly boardActions: Extract<AgentConversationEntry, { kind: "board-action" }>[];
  readonly decisionTurnSeqs: number[];
  readonly updateTurnSeqs: number[];
  maxSeq: number;
  lastTimeAt: number | null;
}

const PANEL_TIME_GAP_MS = 2 * 60_000;

/**
 * 사령관 기록을 정화된 메인 채팅(사람↔사령관 + 1줄 결정 필요 알림)과 목표별 타임라인으로 분리한다.
 * - 원장(`commodoreChatEntries`), 읽기 전용 기록, 컴패니언, 더 월드 서랍, 모바일 경로에는 영향을 주지 않는다.
 * - 2단계 메타(`turnId`·`source`·`threadObjectiveId`)와 1단계 소급 복원을 모두 지원한다.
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
  readonly runTurn?: CommodoreRunTurn | undefined;
  readonly readWatermarks?: ReadonlyMap<string, number> | undefined;
  readonly onOpenAlert?: ((objectiveId: string, maxSeq: number) => void) | undefined;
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
    runTurn,
    readWatermarks,
    onOpenAlert,
  } = input;

  const index: CommodoreObjectiveIndex = { live: objectives, finished };
  const commodore: ConversationSpeaker = { kind: "commodore", commodoreId, name };
  const { turns, turnIndexBySeq, panelMessageBySeq } = segmentTranscript(entries);
  const classifiedTurns = turns.map((segment) => classifyTurn(segment, panelMessageBySeq));

  // 각 askId의 목표 귀속 맵 — 목표에 매인 확인 질문(`entry.objective?.id`)은 턴 기원과 무관하게 해당 목표로 이동한다.
  const askObjectiveMap = new Map<string, readonly string[]>();
  for (const entry of entries) {
    if (entry.kind !== "ask") continue;
    const askObjId = objectiveIdOfAsk(entry);
    if (askObjId) {
      askObjectiveMap.set(entry.askId, [askObjId]);
      continue;
    }
    const tIdx = turnIndexBySeq.get(entry.seq);
    if (tIdx === undefined) continue;
    const targets = resolveTurnEntryTargets(classifiedTurns[tIdx]!, entry);
    if (targets && targets.length > 0) {
      askObjectiveMap.set(entry.askId, targets);
    }
  }

  // 목표별 사람 응답(패널 메시지·확인 질문 답변) 시퀀스 — 결정 알림 중복 병합 시 주기 경계 판정에 사용한다.
  const resolutionSeqsByObjective = new Map<string, number[]>();
  const recordResolution = (objectiveId: string, seq: number) => {
    let list = resolutionSeqsByObjective.get(objectiveId);
    if (!list) {
      list = [];
      resolutionSeqsByObjective.set(objectiveId, list);
    }
    list.push(seq);
  };
  for (const entry of entries) {
    if (entry.kind === "message" && entry.threadObjectiveId) {
      recordResolution(entry.threadObjectiveId, entry.seq);
    } else if (entry.kind === "ask-answered") {
      const targetIds = askObjectiveMap.get(entry.askId);
      if (targetIds) {
        for (const id of targetIds) recordResolution(id, entry.seq);
      }
    } else if (entry.kind === "wake-scope") {
      for (const item of entry.woke) {
        if (!item.id || item.id.startsWith("commodore:")) continue;
        if (item.codes.some((code) => code === "answered" || code === "returned")) {
          recordResolution(item.id, entry.seq);
        }
      }
    }
  }

  const buckets = new Map<string, MutableObjectiveBucket>();
  const bucketOf = (objectiveId: string): MutableObjectiveBucket => {
    let bucket = buckets.get(objectiveId);
    if (!bucket) {
      bucket = { items: [], boardActions: [], decisionTurnSeqs: [], updateTurnSeqs: [], maxSeq: 0, lastTimeAt: null };
      buckets.set(objectiveId, bucket);
    }
    return bucket;
  };
  const pushTimeIfNeeded = (bucket: MutableObjectiveBucket, id: string, at: number) => {
    if (bucket.lastTimeAt === null || Math.abs(at - bucket.lastTimeAt) >= PANEL_TIME_GAP_MS) {
      bucket.items.push({ kind: "time", id: `time:${id}`, at });
      bucket.lastTimeAt = at;
    }
  };

  // 메인에 남길 원본 transcript 항목을 추리고, 결정 필요 알림 삽입 지점을 기록한다.
  const mainTranscript: CommodoreTranscriptEntry[] = [];
  const rawAlerts: MainDecisionAlertSpec[] = [];
  const emittedAlertTurn = new Set<number>();
  const emittedDecisionTurnByObj = new Set<string>();

  // 1) 모든 원본 항목을 순회하며 목표별 타임라인 구축 + 메인 항목 필터링
  for (const entry of entries) {
    if (entry.kind === "message") {
      if (entry.threadObjectiveId) {
        const bucket = bucketOf(entry.threadObjectiveId);
        pushTimeIfNeeded(bucket, `m${entry.seq}`, entry.at);
        bucket.items.push({ kind: "human", id: `c${entry.seq}`, seq: entry.seq, at: entry.at, text: entry.text });
        bucket.maxSeq = Math.max(bucket.maxSeq, entry.seq);
        continue;
      }
      // 메인 대화 유지 + [@목표] 언급 참조 1줄을 해당 목표 타임라인에 추가
      mainTranscript.push(entry);
      const refIds = new Set<string>();
      if (entry.objective?.id && !entry.objective.id.startsWith("commodore:")) refIds.add(entry.objective.id);
      for (const ref of entry.references ?? []) {
        if (ref.kind !== "commodore" && !ref.id.startsWith("commodore:")) refIds.add(ref.id);
      }
      if (refIds.size > 0) {
        const plainRefs = [
          ...(entry.objective ? [{ id: entry.objective.id, label: entry.objective.title }] : []),
          ...(entry.references ?? []).map((ref) => ({ id: ref.kind === "commodore" ? `commodore:${ref.id}` : ref.id, label: ref.title })),
        ];
        const cleanText = referencePlainText(entry.text, plainRefs).replace(/\s+/g, " ").trim();
        const excerpt = cleanText.length > 72 ? `${cleanText.slice(0, 71)}…` : cleanText;
        for (const refId of refIds) {
          const bucket = bucketOf(refId);
          bucket.items.push({ kind: "main-ref", id: `ref:${entry.seq}:${refId}`, seq: entry.seq, at: entry.at, excerpt });
        }
      }
      continue;
    }

    if (entry.kind === "ask-answered") {
      const targetIds = askObjectiveMap.get(entry.askId);
      if (targetIds && targetIds.length > 0) {
        const text = answeredText(entry);
        for (const objectiveId of targetIds) {
          const bucket = bucketOf(objectiveId);
          pushTimeIfNeeded(bucket, `aa${entry.seq}`, entry.at);
          bucket.items.push({ kind: "human", id: `c${entry.seq}`, seq: entry.seq, at: entry.at, text });
          bucket.maxSeq = Math.max(bucket.maxSeq, entry.seq);
        }
        continue;
      }
      mainTranscript.push(entry);
      continue;
    }

    // 목표에 매인 확인 질문(`ask`)은 턴 기원(`human`/`mixed`/`wake`)과 무관하게 해당 목표 타임라인으로 이동하고,
    // 메인 채팅에는 전체 질문 카드 대신 실제 발생 시각 자리에 결정 필요 1줄 알림만 남긴다(목표 없는 일반 질문만 메인 유지).
    if (entry.kind === "ask") {
      const askObjId = objectiveIdOfAsk(entry);
      const tIdx = turnIndexBySeq.get(entry.seq);
      const turn = tIdx !== undefined ? classifiedTurns[tIdx] : undefined;
      const turnTargets = turn ? resolveTurnEntryTargets(turn, entry) : null;
      const askTargets = askObjId ? [askObjId] : (turnTargets && turnTargets.length > 0 ? turnTargets : null);
      if (!askTargets || askTargets.length === 0) {
        mainTranscript.push(entry);
        continue;
      }
      const md = askMarkdown(t, entry, asks);
      const effectiveMaxSeq = Math.max(entry.seq, turn?.maxSeq ?? entry.seq);
      for (const objectiveId of askTargets) {
        const bucket = bucketOf(objectiveId);
        pushTimeIfNeeded(bucket, `a${entry.seq}`, entry.at);
        bucket.items.push({
          kind: "reply",
          id: `c${entry.seq}`,
          seq: entry.seq,
          at: entry.at,
          text: md,
          needsDecision: true,
        });
        const decisionKey = tIdx !== undefined ? `${tIdx}:${objectiveId}` : `ask:${entry.seq}:${objectiveId}`;
        if (!emittedDecisionTurnByObj.has(decisionKey)) {
          emittedDecisionTurnByObj.add(decisionKey);
          bucket.decisionTurnSeqs.push(effectiveMaxSeq);
        }
        bucket.maxSeq = Math.max(bucket.maxSeq, effectiveMaxSeq);
      }
      const summary = plainFirstLine(entry.reason)
        || plainFirstLine(entry.questions[0]?.text ?? "")
        || t("commodore.panel.decisionFallback");
      rawAlerts.push({
        id: `alert:${entry.seq}`,
        at: entry.at,
        maxSeq: effectiveMaxSeq,
        primaryObjectiveId: askTargets[0]!,
        objectiveIds: askTargets,
        title: formatAlertTitle(t, index, askTargets),
        summary,
      });
      continue;
    }

    // 목표 대상 보드 쓰기 도구는 턴 기원과 무관하게 해당 목표의 DispatchFlowBlock으로 모으고,
    // 목표와 무관한 보드 행위(새 사령관 생성 등)만 메인에 남긴다.
    if (entry.kind === "tool") {
      if (entry.action && entry.ok !== false && entry.action !== "consult_answer" && entry.objectiveId && !isCreatedCommodoreTool(entry) && !entry.objectiveId.startsWith("commodore:")) {
        const boardAction = commodoreBoardActionFromTool(t, commodoreId, index, commodore, entry);
        if (boardAction) {
          const bucket = bucketOf(entry.objectiveId);
          bucket.boardActions.push(boardAction);
          bucket.maxSeq = Math.max(bucket.maxSeq, entry.seq);
        }
        continue;
      }
      // 목표 무관 보드 행위는 메인 유지
      mainTranscript.push(entry);
      continue;
    }

    const turnIdx = turnIndexBySeq.get(entry.seq);
    if (turnIdx === undefined) {
      // 세션, 오류, 건너뜀, 동료 사령관 연락 등은 메인 유지
      mainTranscript.push(entry);
      continue;
    }

    const turn = classifiedTurns[turnIdx]!;

    // 중도 메인 steer의 delivered 기록은 메인 채팅 메시지 전달 표식 계산을 위해 메인에도 보존한다.
    if (entry.kind === "delivered") {
      if (entry.seqs.some((seq) => !panelMessageBySeq.has(seq))) {
        mainTranscript.push(entry);
      }
      continue;
    }

    // 개별 text/ask는 중도 steer에 따른 유효 귀속을 우선 판정한다.
    if (entry.kind === "text") {
      const entryTargets = resolveTurnEntryTargets(turn, entry);
      if (!entryTargets || entryTargets.length === 0) {
        mainTranscript.push(entry);
        continue;
      }
      if (entry.text.trim()) {
        const entrySource = entry.source ?? turn.source;
        for (const objectiveId of entryTargets) {
          const bucket = bucketOf(objectiveId);
          pushTimeIfNeeded(bucket, `t${entry.seq}`, entry.at);
          const needsDecisionHere = entrySource === "wake" && turn.needsDecision && turn.decisionObjectiveIds.includes(objectiveId);
          bucket.items.push({
            kind: "reply",
            id: `c${entry.seq}`,
            seq: entry.seq,
            at: entry.at,
            text: entry.text,
            needsDecision: needsDecisionHere,
          });
          bucket.maxSeq = Math.max(bucket.maxSeq, entry.seq);
        }
      }
      continue;
    }

    if (!isObjectivePanelTurn(turn)) {
      mainTranscript.push(entry);
      continue;
    }

    // 목표 패널 귀속 턴: 메인에서는 빼고 각 목표 타임라인으로 배치
    const targetIds = turn.threadObjectiveId ? [turn.threadObjectiveId] : turn.objectiveIds;

    if (entry.kind === "wake") {
      // 안 읽음 카운터 및 결정 필요 메인 1줄 알림 생성(빈/무응답 깨움은 안 읽음 점을 만들지 않음)
      if (turn.source === "wake") {
        const hasVisibleContent = turn.segment.entries.some(
          (item) => (item.kind === "text" && item.text.trim().length > 0 && resolveTurnEntryTargets(turn, item) !== null)
            || (item.kind === "ask" && (objectiveIdOfAsk(item) !== undefined || resolveTurnEntryTargets(turn, item) !== null))
            || (item.kind === "tool" && item.ok !== false && item.action && item.action !== "consult_answer"),
        );
        if (hasVisibleContent) {
          for (const objectiveId of targetIds) {
            const bucket = bucketOf(objectiveId);
            const isDecisionHere = turn.needsDecision && turn.decisionObjectiveIds.includes(objectiveId);
            if (isDecisionHere) {
              const decisionKey = `${turnIdx}:${objectiveId}`;
              if (!emittedDecisionTurnByObj.has(decisionKey)) {
                emittedDecisionTurnByObj.add(decisionKey);
                bucket.decisionTurnSeqs.push(turn.maxSeq);
              }
            } else {
              bucket.updateTurnSeqs.push(turn.maxSeq);
            }
            bucket.maxSeq = Math.max(bucket.maxSeq, turn.maxSeq);
          }
        }
        if (turn.needsDecision && hasVisibleContent && !emittedAlertTurn.has(turnIdx) && turn.decisionObjectiveIds.length > 0) {
          emittedAlertTurn.add(turnIdx);
          rawAlerts.push({
            id: `alert:${entry.seq}`,
            at: turn.at,
            maxSeq: turn.maxSeq,
            primaryObjectiveId: turn.decisionObjectiveIds[0]!,
            objectiveIds: turn.decisionObjectiveIds,
            title: formatAlertTitle(t, index, turn.decisionObjectiveIds),
            summary: summarizeDecisionTurn(t, turn),
          });
        }
      }
      continue;
    }

    if (entry.kind === "result") {
      // 턴 실패/취소 노트는 메인에 유지
      if (entry.outcome === "error" || entry.outcome === "cancelled") {
        mainTranscript.push(entry);
      }
      continue;
    }
  }

  // 2) 메인 채팅 투영 (자문은 목표에 속하므로 메인 채팅 분리 모드에서는 제외)
  const confirmedMain = commodoreConversationEntries(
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

  // 같은 목표의 중복 결정 알림을 병합하고, 실제 발생 시각(`at`) 기준으로 메인 메시지 흐름 속에 정확히 끼워 넣는다.
  const alerts = deduplicateDecisionAlerts(rawAlerts, resolutionSeqsByObjective, t, index);
  const alertEntries: Extract<AgentConversationEntry, { kind: "objective-alert" }>[] = alerts.map((alert) => {
    const seen = alert.objectiveIds.every((id) => (readWatermarks?.get(id) ?? 0) >= alert.maxSeq);
    return {
      kind: "objective-alert",
      id: alert.id,
      at: alert.at,
      objectiveId: alert.primaryObjectiveId,
      objectiveIds: alert.objectiveIds,
      badge: t("commodore.panel.decisionBadge"),
      title: alert.title,
      summary: alert.summary,
      actionLabel: t("commodore.panel.viewInObjective"),
      seen,
      ...(onOpenAlert ? { onOpen: () => onOpenAlert(alert.primaryObjectiveId, alert.maxSeq) } : {}),
    };
  });

  const mergedMain: AgentConversationEntry[] = [];
  let nextAlert = 0;
  for (const entry of confirmedMain) {
    while (nextAlert < alertEntries.length && entry.at !== null && (alertEntries[nextAlert]!.at ?? 0) < entry.at) {
      mergedMain.push(alertEntries[nextAlert++]!);
    }
    mergedMain.push(entry);
  }
  while (nextAlert < alertEntries.length) {
    mergedMain.push(alertEntries[nextAlert++]!);
  }

  // 3) 라이브 스트리밍 귀속
  const liveAttribution = resolveCommodoreLiveAttribution(entries, live, runTurn);
  const mainEntries = liveAttribution.target === "main"
    ? commodoreConversationLiveEntries(t, entries, live, mergedMain, name, commodoreId)
    : mergedMain;

  const mainWorking = liveAttribution.target === "main";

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
    consultItems.sort((a, b) => a.at - b.at);
    const bucket = bucketOf(objective.id);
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
      decisionTurnSeqs: bucket.decisionTurnSeqs,
      updateTurnSeqs: bucket.updateTurnSeqs,
      maxSeq: bucket.maxSeq,
    });
  }

  return {
    mainEntries,
    alerts,
    byObjective,
    live: liveAttribution,
    mainWorking,
  };
}

/** 목표별 안 읽음 상태 계산 — 확인 필요(숫자 배지) vs 진행(점). */
export function computeObjectiveUnread(
  timeline: ObjectivePanelTimeline | undefined,
  readWatermark: number,
  isDone: boolean,
): { readonly decisionCount: number; readonly hasProgressUpdate: boolean } {
  if (!timeline) return { decisionCount: 0, hasProgressUpdate: false };
  const decisionCount = timeline.decisionTurnSeqs.filter((seq) => seq > readWatermark).length;
  const hasProgressUpdate = !isDone && timeline.updateTurnSeqs.some((seq) => seq > readWatermark);
  return { decisionCount, hasProgressUpdate };
}
