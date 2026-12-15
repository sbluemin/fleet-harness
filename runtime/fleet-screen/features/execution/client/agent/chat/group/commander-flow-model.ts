import type { ConsoleLocale } from "@fleet-console/i18n";
import { resolveLocalizedText } from "@fleet-console/i18n/translate";

import type {
  ConversationParticipant,
  ConversationSpeaker,
  GroupTimelineEntry,
  GroupTimelineSnapshot,
} from "../../../../shared/conversation/types.js";
import { getGroupT } from "./group-chat-i18n.js";
import { deliveryFailure } from "./group-relay.js";
import { ledgerTarget, speakerKey } from "./speaker-mark.js";

/**
 * 지휘관 Inner Loop Flow 투영 모델 — `GroupTimelineSnapshot` 을 n8n 스타일 노드·베지어 와이어 그래프와
 * 컴팩트 스레드(Quiet Thread) 스텝으로 결정론적 투영한다.
 *
 * - 백엔드 저장/전송 계약을 건드리지 않고 기존 스냅숏에서 순수 계산한다.
 * - `member-joined`·`member-left`·5분 시각선·단순 보드 메타 줄 등 IM 잡음은 걷어낸다.
 * - 모든 오류(`session-error`·전언 `deliveryFailure`·실패 `plugin-notice`·`undelivered`·`cliFailure`)는
 *   절대 접지 않고 그래프 단절 와이어·노드 및 오류 카드로 즉시 승격한다.
 */

export type FlowNodeStatus = "done" | "live" | "error" | "await" | "dim";
export type FlowEdgeStatus = "done" | "live" | "error" | "await" | "dim";

export interface FlowNode {
  readonly id: string;
  readonly role: "trigger" | "commander" | "branch" | "checkpoint" | "merge";
  readonly speaker: ConversationSpeaker | null;
  readonly title: string;
  readonly subtitle: string;
  readonly meta: string;
  readonly status: FlowNodeStatus;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly ledgerObjectiveId: string | null;
  readonly detailTitle?: string;
  readonly detailBody?: string;
  readonly entryId?: string;
}

export interface FlowEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly status: FlowEdgeStatus;
  readonly label: string;
  readonly path: string;
  readonly midX: number;
  readonly midY: number;
  readonly detailTitle?: string;
  readonly detailBody?: string;
  readonly ledgerObjectiveId?: string | null;
}

export interface FlowErrorItem {
  readonly id: string;
  readonly entryId?: string;
  readonly severity: "error" | "warn";
  readonly speaker: ConversationSpeaker | null;
  readonly code: string;
  readonly title: string;
  readonly detail: string;
  readonly at: number | null;
  readonly ledgerObjectiveId: string | null;
}

export interface FlowThreadStep {
  readonly id: string;
  readonly entryId?: string;
  readonly actor: ConversationSpeaker;
  readonly target?: ConversationSpeaker | null;
  readonly summary: string;
  readonly meta: string;
  readonly status: FlowNodeStatus;
  readonly ledgerObjectiveId: string | null;
  readonly detailBody?: string;
}

export type FlowMessageEntry = Extract<GroupTimelineEntry, { kind: "message" }>;

export interface FlowBranchReport {
  readonly id: string;
  readonly speaker: ConversationSpeaker;
  readonly kind: "member" | "consult" | "missing";
  readonly status: FlowNodeStatus;
  readonly summary: string;
  readonly body: string;
  readonly meta: string;
  readonly ledgerObjectiveId: string | null;
}

export type FlowPostStageItem =
  | {
      readonly kind: "note";
      readonly id: string;
      readonly entry: FlowMessageEntry;
    }
  | {
      readonly kind: "reports";
      readonly id: string;
      readonly reports: readonly FlowBranchReport[];
    };

export interface FlowLoop {
  readonly id: string;
  readonly triggerEntryId?: string;
  readonly prompt: string;
  readonly triggerSpeaker: ConversationSpeaker | null;
  readonly triggerMessage?: FlowMessageEntry;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly durationLabel: string;
  readonly status: "live" | "error" | "await" | "done";
  readonly hasErrors: boolean;
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly miniActors: readonly ConversationSpeaker[];
  readonly soloCommanderReply: boolean;
  readonly steps: readonly FlowThreadStep[];
  readonly errors: readonly FlowErrorItem[];
  /** 분기 위임이 시작되기 전에 지휘관이 남긴 계획·안내 발화(오케스트레이션 카드 위 지시 단계에 표시). */
  readonly preDelegationNotes: readonly FlowMessageEntry[];
  /** 위임 이후 도착한 중간 지휘관 발화와 구성원 보고의 실제 시점 순 단계 목록(최종 `outcome` 제외). */
  readonly postStages: readonly FlowPostStageItem[];
  /** 최종 `outcome` 외에 루프 중간에 지휘관이 남긴 실제 진행·배정 본문(중복 없음). */
  readonly commanderNotes: readonly FlowMessageEntry[];
  /** 실제로 보고·회신이 도착한 분기의 요약·원문 목록(진행 중 미도착 분기나 directMemberOutcome은 제외). */
  readonly branchReports: readonly FlowBranchReport[];
  readonly outcome: FlowMessageEntry | null;
  readonly checkpointPassedText?: string;
}

export interface CommanderFlowModel {
  readonly loops: readonly FlowLoop[];
  readonly pendingPrompts: readonly FlowMessageEntry[];
  readonly activeCount: number;
  readonly errorCount: number;
}

export interface BuildCommanderFlowOptions {
  readonly language: ConsoleLocale | undefined;
  /** 현재 활성 승인/결정 체크포인트 존재 여부 (최신 루프에 aurora 체크포인트 노드를 세운다). */
  readonly awaitingCheckpoint?: boolean;
  /** 실시간 참여자별 활동 문구 (objectiveId → "파일 읽는 중" 등). */
  readonly activityPhrases?: ReadonlyMap<string, string>;
}

const NODE_H = 64;
const BRANCH_H = 66;
const TRIGGER_W = 148;
const COMMANDER_W = 152;
const BRANCH_W = 198;
const CHECKPOINT_W = 186;
const MERGE_W = 148;
const GAP_LEAD = 48;
const GAP_CLI = 96;
const GAP_BRANCH = 94;
const GAP_MERGE = 76;
const PAD_X = 12;
const PAD_Y = 14;
const BRANCH_GAP_Y = 14;

/** 마크다운 서식을 가볍게 걷은 한 줄 요약. 식별자 속 밑줄(_)은 보존한다. */
function conciseLine(text: string, max = 72): string {
  const first = text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s?)/u, "").trim())
    .find((line) => line.length > 0 && !line.startsWith("```") && !line.startsWith("<"))
    ?? "";
  const cleaned = first.replace(/[*`~]+/gu, "").replace(/\s+/gu, " ").trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1)}…`;
}

function formatDuration(startMs: number | null, endMs: number | null, language: ConsoleLocale | undefined): string {
  if (startMs === null || endMs === null || endMs <= startMs) return "";
  const sec = Math.max(1, Math.round((endMs - startMs) / 1000));
  if (sec < 60) return language === "ko" ? `${sec}초` : `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return language === "ko"
    ? (rem > 0 ? `${min}분 ${rem}초` : `${min}분`)
    : (rem > 0 ? `${min}m ${rem}s` : `${min}m`);
}

const CLOCK_FORMAT_OPTIONS: Readonly<Intl.DateTimeFormatOptions> = {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
};
const clockFormatters = new Map<string, Intl.DateTimeFormat>();

function getClockFormatter(
  locale: string,
  options: Readonly<Intl.DateTimeFormatOptions>,
): Intl.DateTimeFormat {
  const key = `${locale}|${options.hour ?? ""}|${options.minute ?? ""}|${String(options.hour12 ?? "")}`;
  let formatter = clockFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    clockFormatters.set(key, formatter);
  }
  return formatter;
}

function formatClock(at: number | null, language: ConsoleLocale | undefined): string {
  if (at === null) return "";
  const locale = language === "ko" ? "ko-KR" : "en-US";
  if (!Number.isFinite(at)) return new Date(at).toLocaleTimeString(locale, CLOCK_FORMAT_OPTIONS);
  return getClockFormatter(locale, CLOCK_FORMAT_OPTIONS).format(at);
}

function cubicPath(x1: number, y1: number, x2: number, y2: number): { readonly path: string; readonly midX: number; readonly midY: number } {
  const dx = Math.max(30, (x2 - x1) * 0.52);
  return {
    path: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
    midX: Math.round((x1 + x2) / 2),
    midY: Math.round((y1 + y2) / 2),
  };
}

interface ParsedPluginNotice {
  readonly severity: "error" | "info";
  readonly memberSpeaker: ConversationSpeaker | null;
  readonly summary: string;
  readonly detail: string;
  readonly code: string;
}

/** 호스트가 작성한 첫 줄 머리말만으로 구성원 턴 실패 알림(`memberFailureTurn`)인지 판별한다. */
function isFailurePluginNotice(text: string): boolean {
  const header = text.trim().split("\n", 1)[0] ?? "";
  return /실패로 끝났습니다|ended in failure/iu.test(header);
}

/**
 * `objectives/host/prompts.ts` 가 보낸 `plugin-notice` 를 실패 오류와 일반 알림으로 분류한다.
 * 구성원 실패 턴(`memberFailureTurn`)만 오류 카드로 승격하고, 미보고 정지 등 일반 알림은 채팅창에 노출하지 않는다.
 */
export function classifyPluginNotice(
  text: string,
  participants: readonly ConversationParticipant[],
  fallbackRecipient: ConversationSpeaker,
): ParsedPluginNotice {
  const trimmed = text.trim();
  const header = trimmed.split("\n", 1)[0] ?? "";
  const isFailure = isFailurePluginNotice(trimmed);

  // 「role」(objectiveId) 또는 "role" (objectiveId) 패턴에서 구성원을 찾는다.
  const memberMatch = /(?:구성원\s*「([^」]+)」|member\s+"([^"]+)")\s*\(([^)]+)\)/iu.exec(header);
  const roleHint = memberMatch?.[1] ?? memberMatch?.[2] ?? null;
  const idHint = memberMatch?.[3]?.trim() ?? null;
  const matchedParticipant = participants.find((p) =>
    (idHint && p.speaker.objectiveId === idHint) || (roleHint && p.speaker.name === roleHint),
  );
  const memberSpeaker: ConversationSpeaker | null = matchedParticipant?.speaker
    ?? (roleHint ? { kind: "member", name: roleHint, ...(idHint ? { objectiveId: idHint } : {}) } : fallbackRecipient);

  const reasonMatch = /^(?:사유|Reason)\s*:\s*(.+)$/im.exec(trimmed);
  const errorDataMatch = /<error-data>\s*([\s\S]*?)\s*<\/error-data>/iu.exec(trimmed);

  const rawBody = errorDataMatch?.[1]?.trim() ?? "";
  const detailLines = [
    reasonMatch?.[1]?.trim(),
    rawBody ? conciseLine(rawBody.replace(/^---\s*\w+\s*---$/gmu, "").trim(), 220) : "",
  ].filter((part): part is string => Boolean(part));

  const fallbackDetail = conciseLine(trimmed, 200);
  const detail = detailLines.length > 0 ? detailLines.join(" · ") : fallbackDetail;
  const summary = reasonMatch?.[1]?.trim()
    ? conciseLine(reasonMatch[1].trim(), 48)
    : rawBody
      ? conciseLine(rawBody.replace(/^---\s*\w+\s*---$/gmu, "").trim(), 48)
      : conciseLine(trimmed, 48);

  return {
    severity: isFailure ? "error" : "info",
    memberSpeaker,
    summary,
    detail,
    code: isFailure ? "member_turn_failed" : "plugin_notice",
  };
}

interface RawLoopBucket {
  readonly id: string;
  readonly triggerEntryId?: string;
  readonly triggerSpeaker: ConversationSpeaker | null;
  readonly triggerMessage?: FlowMessageEntry;
  readonly openerKind: "decision-answer" | "message" | "auto" | "live";
  readonly startedAt: number | null;
  readonly entries: GroupTimelineEntry[];
}

interface CachedClosedLoop {
  readonly language: ConsoleLocale | undefined;
  readonly rootObjectiveId: string | null;
  readonly commanderSignature: string;
  readonly participantsSignature: string;
  readonly bucketId: string;
  readonly openerKind: RawLoopBucket["openerKind"];
  readonly entries: readonly GroupTimelineEntry[];
  readonly loop: FlowLoop;
}

/**
 * 닫힌 과거 루프(`!isLatest`) 투영 캐시.
 * 원장(`reduceConversationJournal` · `composeGroupTimeline`)이 변경 엔트리를 항상 새 객체로 교체하므로
 * 버킷의 첫 엔트리 참조를 약한 키로 삼고 전 원소 `===` 및 언어·참여자 서명을 검증해 재사용한다.
 */
const closedLoopCache = new WeakMap<GroupTimelineEntry, CachedClosedLoop>();

interface BranchAccumulator {
  readonly key: string;
  speaker: ConversationSpeaker;
  readonly kind: "member" | "consult" | "missing";
  delegatedText: string;
  reportedText: string;
  latestMessage: FlowMessageEntry | null;
  hasOutgoing: boolean;
  hasReturn: boolean;
  outgoingFailed: string | null;
  returnFailed: string | null;
  errorText: string | null;
  streaming: boolean;
  startedAt: number | null;
  endedAt: number | null;
  entryId?: string;
}

function isLoopOpener(entry: GroupTimelineEntry): boolean {
  if (entry.kind === "message" && entry.pending === true) return false;
  if (entry.kind === "message" && entry.speaker.kind === "human") return true;
  if (entry.kind === "message" && entry.speaker.kind === "commodore" && Boolean(entry.via)) return true;
  if (entry.kind === "decision-answer") return true;
  return false;
}

function isCommanderSpeaker(speaker: ConversationSpeaker, rootObjectiveId: string | null): boolean {
  return speaker.kind === "commander"
    || speaker.kind === "objectiveRecord"
    || (rootObjectiveId !== null && speaker.objectiveId === rootObjectiveId);
}

/**
 * 스냅숏 전체를 Inner Loop 목록과 각 루프의 결정론적 n8n 플로우 그래프로 투영한다.
 */
export function buildCommanderFlow(
  snapshot: GroupTimelineSnapshot,
  options: BuildCommanderFlowOptions,
): CommanderFlowModel {
  const t = getGroupT(options.language);
  const locale = options.language ?? "en";
  const commander: ConversationSpeaker = snapshot.participants.find((p) => p.speaker.kind === "commander")?.speaker
    ?? snapshot.participants.find((p) => p.speaker.objectiveId === snapshot.rootObjectiveId)?.speaker
    ?? { kind: "commander", name: t("group.commander"), ...(snapshot.rootObjectiveId ? { objectiveId: snapshot.rootObjectiveId } : {}) };

  const workingKeys = new Set(snapshot.working.map((speaker) => speakerKey(speaker)));
  const buckets: RawLoopBucket[] = [];
  const pendingPrompts: FlowMessageEntry[] = [];

  for (const entry of snapshot.entries) {
    // IM 잡음(합류·제거)과 실패 외 plugin-notice(미보고 정지·휴식 알림 등)는 채팅창에 표시하지 않는다.
    if (entry.kind === "member-joined" || entry.kind === "member-left") continue;
    if (entry.kind === "plugin-notice" && (entry.text.trim().length === 0 || !isFailurePluginNotice(entry.text))) continue;

    // 아직 발송되지 않은 예약 메시지는 진행 중인 루프를 끊지 않고 별도 대기 큐로 분리한다.
    if (entry.kind === "message" && entry.pending === true) {
      pendingPrompts.push(entry);
      continue;
    }

    if (isLoopOpener(entry)) {
      if (entry.kind === "decision-answer") {
        buckets.push({
          id: entry.id,
          triggerEntryId: entry.id,
          triggerSpeaker: { kind: "human", name: t("group.you") },
          openerKind: "decision-answer",
          startedAt: entry.at,
          entries: [entry],
        });
      } else if (entry.kind === "message") {
        buckets.push({
          id: entry.id,
          triggerEntryId: entry.id,
          triggerSpeaker: entry.speaker,
          triggerMessage: entry,
          openerKind: "message",
          startedAt: entry.at,
          entries: [entry],
        });
      }
      continue;
    }

    // 첫 사람/사령관 지시 전 자율 개시 활동이 있으면 자율 루프를 연다.
    if (buckets.length === 0) {
      // 단순 메타 board-action(실패가 아닌 경우)만 있고 다른 활동이 없으면 뒤의 실활동과 합치되, 첫 실항목으로 루프를 연다.
      if (entry.kind === "board-action" && !entry.status?.failed) {
        continue;
      }
      buckets.push({
        id: `loop:auto:${entry.id}`,
        triggerEntryId: entry.id,
        triggerSpeaker: commander,
        openerKind: "auto",
        startedAt: entry.at,
        entries: [],
      });
    }

    buckets[buckets.length - 1]!.entries.push(entry);
  }

  // 아직 지시나 응답 줄이 없지만 현재 작업 중·결정 대기·CLI 차단 상태라면 즉시 활성 루프를 만든다.
  const needsSyntheticLoop = buckets.length === 0
    && (snapshot.working.length > 0 || Boolean(options.awaitingCheckpoint) || Boolean(snapshot.cliFailure));
  if (needsSyntheticLoop) {
    buckets.push({
      id: "loop:live",
      triggerSpeaker: commander,
      openerKind: "live",
      startedAt: null,
      entries: [],
    });
  }

  const commanderSignature = JSON.stringify(commander);
  const participantsSignature = snapshot.participants.map((p) => JSON.stringify(p.speaker)).join("\u001f");

  const loops: FlowLoop[] = buckets.map((bucket, bucketIndex) => {
    const isLatest = bucketIndex === buckets.length - 1;
    const cacheKey = !isLatest ? bucket.entries[0] : undefined;
    if (cacheKey) {
      const cached = closedLoopCache.get(cacheKey);
      if (
        cached
        && cached.language === options.language
        && cached.rootObjectiveId === snapshot.rootObjectiveId
        && cached.commanderSignature === commanderSignature
        && cached.participantsSignature === participantsSignature
        && cached.bucketId === bucket.id
        && cached.openerKind === bucket.openerKind
        && cached.entries.length === bucket.entries.length
        && cached.entries.every((entry, idx) => entry === bucket.entries[idx])
      ) {
        return cached.loop;
      }
    }

    let prompt: string;
    let checkpointPassedText: string | undefined;
    if (bucket.openerKind === "decision-answer") {
      const opener = bucket.entries[0];
      const summary = opener?.kind === "decision-answer"
        ? opener.answers
            .map((item) => (item.declined ? t("group.decision.declined") : item.answer))
            .filter(Boolean)
            .join(" · ")
        : "";
      prompt = summary || t("group.decision.answered");
      checkpointPassedText = prompt;
    } else if (bucket.openerKind === "message" && bucket.triggerMessage) {
      const fallback = bucket.triggerMessage.via ? t(`group.via.${bucket.triggerMessage.via}`) : t("group.flow.trigger");
      prompt = conciseLine(bucket.triggerMessage.text, 160) || fallback;
    } else if (bucket.openerKind === "live") {
      prompt = snapshot.cliFailurePrompt
        ? conciseLine(snapshot.cliFailurePrompt, 160)
        : t("group.flow.autonomous");
    } else {
      prompt = t("group.flow.autonomous");
    }
    const branches = new Map<string, BranchAccumulator>();
    const errors: FlowErrorItem[] = [];
    const steps: FlowThreadStep[] = [];
    const commanderMessages: { readonly entry: FlowMessageEntry; readonly index: number }[] = [];
    const reportEvents: {
      readonly id: string;
      readonly index: number;
      readonly speaker: ConversationSpeaker;
      readonly kind: "member" | "consult" | "missing";
      readonly body: string;
      readonly at: number | null;
      readonly sourceMessage: FlowMessageEntry | null;
    }[] = [];
    let firstWorkAt: number | null = null;
    let firstWorkIndex: number | null = null;
    let endedAt: number | null = bucket.startedAt;
    let commanderError: FlowErrorItem | null = null;

    const noteTime = (at: number | null) => {
      if (at === null) return;
      if (endedAt === null || at > endedAt) endedAt = at;
    };

    const ensureBranch = (
      speaker: ConversationSpeaker,
      kind: BranchAccumulator["kind"],
      at: number | null,
      entryId?: string,
      entryIndex?: number,
    ): BranchAccumulator => {
      if (entryIndex !== undefined && (firstWorkIndex === null || entryIndex < firstWorkIndex)) {
        firstWorkIndex = entryIndex;
      }
      const key = kind === "consult" ? "consult:commodore" : speakerKey(speaker);
      const existing = branches.get(key);
      if (existing) {
        if (at !== null) {
          if (existing.startedAt === null || at < existing.startedAt) existing.startedAt = at;
          if (existing.endedAt === null || at > existing.endedAt) existing.endedAt = at;
        }
        return existing;
      }
      if (at !== null && (firstWorkAt === null || at < firstWorkAt)) firstWorkAt = at;
      const created: BranchAccumulator = {
        key,
        speaker,
        kind,
        delegatedText: "",
        reportedText: "",
        latestMessage: null,
        hasOutgoing: false,
        hasReturn: false,
        outgoingFailed: null,
        returnFailed: null,
        errorText: null,
        streaming: false,
        startedAt: at,
        endedAt: at,
        ...(entryId ? { entryId } : {}),
      };
      branches.set(key, created);
      return created;
    };

    for (let entryIndex = 0; entryIndex < bucket.entries.length; entryIndex += 1) {
      const entry = bucket.entries[entryIndex]!;
      noteTime(entry.at);

      if (entry.kind === "message") {
        // 트리거 자체의 전달 오류 확인
        if (entry === bucket.triggerMessage) {
          if (entry.undelivered || entry.deliveryNote) {
            errors.push({
              id: `err:${entry.id}`,
              entryId: entry.id,
              severity: "warn",
              speaker: entry.speaker,
              code: "undelivered",
              title: t("group.flow.error.undelivered"),
              detail: entry.deliveryNote || t("group.undelivered"),
              at: entry.at,
              ledgerObjectiveId: null,
            });
          }
          continue;
        }

        if (isCommanderSpeaker(entry.speaker, snapshot.rootObjectiveId)) {
          if (entry.streaming || entry.text.trim().length > 0 || Boolean(entry.attachments?.length)) {
            commanderMessages.push({ entry, index: entryIndex });
          }
          continue;
        }

        if (entry.speaker.kind === "member") {
          const branch = ensureBranch(entry.speaker, "member", entry.at, entry.id, entryIndex);
          branch.hasOutgoing = true;
          branch.latestMessage = entry;
          if (entry.text.trim().length > 0) branch.reportedText = entry.text;
          if (entry.streaming) branch.streaming = true;
          else {
            branch.hasReturn = true;
            if (entry.text.trim().length > 0) {
              reportEvents.push({
                id: entry.id,
                index: entryIndex,
                speaker: entry.speaker,
                kind: "member",
                body: entry.text.trim(),
                at: entry.at,
                sourceMessage: entry,
              });
            }
          }
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: entry.speaker,
            target: entry.recipient ?? null,
            summary: conciseLine(entry.text, 90) || (entry.streaming ? t("group.streaming") : t("group.flow.memberDone")),
            meta: entry.streaming ? t("group.flow.running") : formatClock(entry.at, options.language),
            status: entry.streaming ? "live" : "done",
            ledgerObjectiveId: ledgerTarget(entry.speaker, snapshot.participants),
            detailBody: entry.text,
          });
          continue;
        }

        if (entry.speaker.kind === "commodore") {
          const branch = ensureBranch(entry.speaker, "consult", entry.at, entry.id, entryIndex);
          branch.hasReturn = true;
          if (entry.text.trim().length > 0) {
            branch.reportedText = entry.text;
            reportEvents.push({
              id: entry.id,
              index: entryIndex,
              speaker: entry.speaker,
              kind: "consult",
              body: entry.text.trim(),
              at: entry.at,
              sourceMessage: entry,
            });
          }
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: entry.speaker,
            target: commander,
            summary: conciseLine(entry.text, 90) || t("group.flow.consultDone"),
            meta: formatClock(entry.at, options.language),
            status: "done",
            ledgerObjectiveId: null,
            detailBody: entry.text,
          });
        }
        continue;
      }

      if (entry.kind === "delegation") {
        const failure = deliveryFailure(entry);
        const fromCommander = isCommanderSpeaker(entry.sender, snapshot.rootObjectiveId);
        const isConsult = entry.via === "consult" || entry.via === "consult-reply";

        if (isConsult) {
          const commodoreSpeaker = entry.via === "consult"
            ? (entry.recipients[0] ?? { kind: "commodore" as const, name: t("group.commodore") })
            : entry.sender;
          const branch = ensureBranch(commodoreSpeaker, "consult", entry.at, entry.id, entryIndex);
          if (entry.via === "consult") {
            branch.hasOutgoing = true;
            if (entry.text.trim()) branch.delegatedText = entry.text;
            if (failure !== null) branch.outgoingFailed = failure || t("group.delegation.failed");
          } else {
            branch.hasReturn = true;
            const replyBody = entry.noAdvice ? t("group.consult.noAdvice") : entry.text;
            branch.reportedText = replyBody;
            if (replyBody.trim().length > 0) {
              reportEvents.push({
                id: entry.id,
                index: entryIndex,
                speaker: commodoreSpeaker,
                kind: "consult",
                body: replyBody.trim(),
                at: entry.at,
                sourceMessage: null,
              });
            }
            if (failure !== null) branch.returnFailed = failure || t("group.delegation.failed");
          }
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: entry.sender,
            target: entry.recipients[0] ?? null,
            summary: failure !== null
              ? (failure || t("group.delegation.failed"))
              : entry.noAdvice
                ? t("group.consult.noAdvice")
                : conciseLine(entry.text, 90) || t(entry.via === "consult" ? "group.relay.consultAsk" : "group.relay.consultReply"),
            meta: failure !== null ? t("group.delegation.failed") : formatClock(entry.at, options.language),
            status: failure !== null ? "error" : "done",
            ledgerObjectiveId: ledgerTarget(entry.sender, snapshot.participants),
            detailBody: entry.text || entry.result,
          });
        } else if (fromCommander) {
          const targets: readonly ConversationSpeaker[] = entry.recipients.length > 0
            ? entry.recipients
            : [{ kind: "member", name: t("group.flow.missingMember") }];
          for (const recipient of targets) {
            const missing = entry.recipients.length === 0;
            const branch = ensureBranch(recipient, missing ? "missing" : "member", entry.at, entry.id, entryIndex);
            branch.hasOutgoing = true;
            if (entry.text.trim()) branch.delegatedText = entry.text;
            if (failure !== null) {
              branch.outgoingFailed = failure || t("group.delegation.failed");
              branch.errorText = branch.outgoingFailed;
            }
          }
          const primaryTarget = targets[0]!;
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: entry.sender,
            target: primaryTarget,
            summary: failure !== null
              ? (failure || t("group.delegation.failed"))
              : conciseLine(entry.text, 90) || t("group.flow.edge.delegate"),
            meta: failure !== null ? t("group.delegation.failed") : formatClock(entry.at, options.language),
            status: failure !== null ? "error" : "done",
            ledgerObjectiveId: ledgerTarget(primaryTarget, snapshot.participants) ?? ledgerTarget(entry.sender, snapshot.participants),
            detailBody: entry.text || entry.result,
          });
        } else {
          // 구성원 → 지휘관 보고 (또는 구성원 → 다른 구성원)
          const branch = ensureBranch(entry.sender, "member", entry.at, entry.id, entryIndex);
          branch.hasReturn = true;
          if (entry.text.trim()) {
            branch.reportedText = entry.text;
            reportEvents.push({
              id: entry.id,
              index: entryIndex,
              speaker: entry.sender,
              kind: "member",
              body: entry.text.trim(),
              at: entry.at,
              sourceMessage: null,
            });
          }
          if (failure !== null) {
            branch.returnFailed = failure || t("group.delegation.failed");
            branch.errorText = branch.returnFailed;
          }
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: entry.sender,
            target: entry.recipients[0] ?? commander,
            summary: failure !== null
              ? (failure || t("group.delegation.failed"))
              : conciseLine(entry.text, 90) || t("group.flow.edge.report"),
            meta: failure !== null ? t("group.delegation.failed") : formatClock(entry.at, options.language),
            status: failure !== null ? "error" : "done",
            ledgerObjectiveId: ledgerTarget(entry.sender, snapshot.participants),
            detailBody: entry.text || entry.result,
          });
        }

        if (failure !== null) {
          const toName = entry.recipients.map((r) => r.name).join(", ") || t("group.flow.missingMember");
          errors.push({
            id: `err:${entry.id}`,
            entryId: entry.id,
            severity: "error",
            speaker: entry.sender,
            code: "delivery_failed",
            title: t("group.flow.error.delivery", { from: entry.sender.name, to: toName }),
            detail: failure || t("group.delegation.failed"),
            at: entry.at,
            ledgerObjectiveId: ledgerTarget(entry.sender, snapshot.participants),
          });
        }
        continue;
      }

      if (entry.kind === "session-error") {
        const isTurnFail = entry.code === "turn_failed";
        const item: FlowErrorItem = {
          id: `err:${entry.id}`,
          entryId: entry.id,
          severity: "error",
          speaker: entry.speaker,
          code: entry.code,
          title: t(isTurnFail ? "group.flow.error.turnFailed" : "group.flow.error.session", { name: entry.speaker.name }),
          detail: entry.durationMs !== undefined
            ? `${entry.code} · ${formatDuration(0, entry.durationMs, options.language)}`
            : entry.code,
          at: entry.at,
          ledgerObjectiveId: ledgerTarget(entry.speaker, snapshot.participants),
        };
        errors.push(item);

        if (isCommanderSpeaker(entry.speaker, snapshot.rootObjectiveId)) {
          commanderError = item;
        } else {
          const branch = ensureBranch(entry.speaker, "member", entry.at, entry.id, entryIndex);
          branch.hasOutgoing = true;
          branch.errorText = item.detail;
        }
        steps.push({
          id: entry.id,
          entryId: entry.id,
          actor: entry.speaker,
          summary: `${item.title} (${entry.code})`,
          meta: formatClock(entry.at, options.language),
          status: "error",
          ledgerObjectiveId: item.ledgerObjectiveId,
        });
        continue;
      }

      if (entry.kind === "plugin-notice" && entry.text.trim().length > 0) {
        const parsed = classifyPluginNotice(entry.text, snapshot.participants, entry.recipient);
        if (parsed.severity === "error") {
          const targetSpeaker = parsed.memberSpeaker ?? entry.recipient;
          const targetLedger = ledgerTarget(targetSpeaker, snapshot.participants)
            ?? ledgerTarget(entry.recipient, snapshot.participants);
          errors.push({
            id: `err:${entry.id}`,
            entryId: entry.id,
            severity: "error",
            speaker: targetSpeaker,
            code: parsed.code,
            title: t("group.flow.error.notice", { name: targetSpeaker.name }),
            detail: parsed.detail,
            at: entry.at,
            ledgerObjectiveId: targetLedger,
          });
          if (!isCommanderSpeaker(targetSpeaker, snapshot.rootObjectiveId)) {
            const branch = ensureBranch(targetSpeaker, "member", entry.at, entry.id, entryIndex);
            branch.hasOutgoing = true;
            branch.errorText = parsed.summary;
          }
          steps.push({
            id: entry.id,
            entryId: entry.id,
            actor: targetSpeaker,
            summary: parsed.summary,
            meta: formatClock(entry.at, options.language),
            status: "error",
            ledgerObjectiveId: targetLedger,
            detailBody: entry.text,
          });
        }
        continue;
      }

      if (entry.kind === "board-action" && entry.status?.failed) {
        const actText = resolveLocalizedText(entry.action, locale);
        const statusText = resolveLocalizedText(entry.status.text, locale);
        errors.push({
          id: `err:${entry.id}`,
          entryId: entry.id,
          severity: "error",
          speaker: entry.speaker,
          code: "board_action_failed",
          title: `${entry.speaker.name} · ${actText}`,
          detail: statusText || conciseLine(entry.text, 160),
          at: entry.at,
          ledgerObjectiveId: null,
        });
      }
    }

    // 최신 루프에서 현재 작업 중인 구성원은 첫 메시지가 오기 전이라도 실시간 실행 노드로 즉시 세운다.
    if (isLatest) {
      for (const workingSpeaker of snapshot.working) {
        if (workingSpeaker.kind === "member") {
          const branch = ensureBranch(workingSpeaker, "member", endedAt);
          branch.hasOutgoing = true;
        }
      }
    }

    // 최종 Outcome 선택:
    // - 분기가 있는 루프에서 분기가 아직 진행 중(`anyBranchLive`)이거나 결정 체크포인트 대기(`loopAwaiting`)라면
    //   아직 통합 착지에 도달하지 않았으므로 어떤 지휘관 발화도 최종 착지(`outcome`)로 승격하지 않고 중간 진행 본문으로 유지한다.
    // - 분기가 모두 끝난 뒤에는 마지막 보고 이후에 도착한 최종 지휘관 발화(또는 루프 완결 시 마지막 지휘관 발화)만 한 번 착지로 둔다.
    // - 분기가 없는 단일 응답·직접 @member 멘션은 기존 동작을 그대로 유지한다.
    const lastCommanderItem = commanderMessages[commanderMessages.length - 1] ?? null;
    const lastCommanderMsg = lastCommanderItem?.entry ?? null;
    const directMemberTarget = bucket.triggerMessage?.recipient?.kind === "member" ? bucket.triggerMessage.recipient : null;
    const directMemberOutcome = !lastCommanderMsg && directMemberTarget
      ? (branches.get(speakerKey(directMemberTarget))?.latestMessage ?? null)
      : null;

    const branchList = [...branches.values()];
    const hasBranches = branchList.length > 0;
    const anyBranchLive = isLatest && branchList.some((b) => b.streaming || workingKeys.has(speakerKey(b.speaker)));
    const commanderLive = isLatest && (workingKeys.has(speakerKey(commander)) || commanderMessages.some((m) => m.entry.streaming));
    const loopLive = commanderLive || anyBranchLive;
    const loopAwaiting = isLatest && Boolean(options.awaitingCheckpoint);
    const cliBlocked = isLatest && Boolean(snapshot.cliFailure);

    const lastReportIndex = reportEvents.length > 0 ? reportEvents[reportEvents.length - 1]!.index : -1;
    const canLandDelegated = !anyBranchLive && !loopAwaiting;
    let outcome: FlowMessageEntry | null = null;
    if (lastCommanderItem) {
      if (!hasBranches) {
        outcome = lastCommanderItem.entry;
      } else if (canLandDelegated) {
        const afterDelegation = firstWorkIndex === null || lastCommanderItem.index > firstWorkIndex;
        const afterAllReports = lastCommanderItem.index > lastReportIndex;
        if (afterDelegation && afterAllReports) {
          outcome = lastCommanderItem.entry;
        } else if (!loopLive && lastReportIndex === -1 && afterDelegation) {
          outcome = lastCommanderItem.entry;
        }
      }
    } else if (directMemberOutcome) {
      outcome = directMemberOutcome;
    }

    const preDelegationNotes: FlowMessageEntry[] = [];
    const postCommanderEntries: { readonly entry: FlowMessageEntry; readonly index: number }[] = [];
    for (const item of commanderMessages) {
      if (item.entry === outcome) continue;
      if (hasBranches && firstWorkIndex !== null && item.index < firstWorkIndex) {
        preDelegationNotes.push(item.entry);
      } else {
        postCommanderEntries.push(item);
      }
    }

    const commanderNotes: FlowMessageEntry[] = [...preDelegationNotes, ...postCommanderEntries.map((item) => item.entry)];

    // 분기별 최종 보고 상태 요약 + 위임 이후 실제 시점 순서대로 중간 발화·보고를 엮는다(앞뒤 뒤바뀜/순간이동 방지).
    const branchStatusMap = new Map<string, { readonly status: FlowNodeStatus; readonly meta: string; readonly ledgerObjectiveId: string | null }>();
    const branchReports: FlowBranchReport[] = [];
    for (let index = 0; index < branchList.length; index += 1) {
      const acc = branchList[index]!;
      const live = isLatest && (acc.streaming || workingKeys.has(speakerKey(acc.speaker)));
      const status: FlowNodeStatus = acc.errorText !== null || acc.outgoingFailed !== null || acc.returnFailed !== null
        ? "error"
        : live
          ? "live"
          : "done";
      const meta = formatDuration(acc.startedAt, acc.endedAt, options.language)
        || formatClock(acc.endedAt, options.language)
        || t(acc.kind === "consult" ? "group.flow.consultDone" : "group.flow.memberDone");
      const ledgerId = ledgerTarget(acc.speaker, snapshot.participants);
      branchStatusMap.set(acc.key, { status, meta, ledgerObjectiveId: ledgerId });

      if (!acc.hasReturn) continue;
      if (outcome && acc.latestMessage === outcome) continue;
      const body = acc.reportedText.trim();
      if (body.length === 0) continue;
      branchReports.push({
        id: `${bucket.id}:rep:${index}`,
        speaker: acc.speaker,
        kind: acc.kind,
        status,
        summary: conciseLine(body, 96),
        body,
        meta,
        ledgerObjectiveId: ledgerId,
      });
    }

    type ChronoPostEvent =
      | { readonly kind: "note"; readonly index: number; readonly entry: FlowMessageEntry }
      | { readonly kind: "report"; readonly index: number; readonly report: FlowBranchReport; readonly speakerKey: string };

    const chronoEvents: ChronoPostEvent[] = [];
    for (const item of postCommanderEntries) {
      chronoEvents.push({ kind: "note", index: item.index, entry: item.entry });
    }
    for (const ev of reportEvents) {
      if (outcome && ev.sourceMessage === outcome) continue;
      const bKey = ev.kind === "consult" ? "consult:commodore" : speakerKey(ev.speaker);
      const info = branchStatusMap.get(bKey);
      chronoEvents.push({
        kind: "report",
        index: ev.index,
        speakerKey: bKey,
        report: {
          id: ev.id,
          speaker: ev.speaker,
          kind: ev.kind,
          status: info?.status ?? "done",
          summary: conciseLine(ev.body, 96),
          body: ev.body,
          meta: formatClock(ev.at, options.language) || info?.meta || t(ev.kind === "consult" ? "group.flow.consultDone" : "group.flow.memberDone"),
          ledgerObjectiveId: info?.ledgerObjectiveId ?? ledgerTarget(ev.speaker, snapshot.participants),
        },
      });
    }
    chronoEvents.sort((a, b) => a.index - b.index);

    const postStages: FlowPostStageItem[] = [];
    let pendingReports: { readonly speakerKey: string; readonly report: FlowBranchReport }[] = [];
    const flushPendingReports = () => {
      if (pendingReports.length === 0) return;
      // 같은 연속 보고 묶음 안에서 동일 구성원이 여러 번 보낸 경우 최신 보고로 합쳐 중복을 막는다.
      const deduped: FlowBranchReport[] = [];
      const seenIdx = new Map<string, number>();
      for (const item of pendingReports) {
        const prevIdx = seenIdx.get(item.speakerKey);
        if (prevIdx !== undefined) {
          deduped[prevIdx] = item.report;
        } else {
          seenIdx.set(item.speakerKey, deduped.length);
          deduped.push(item.report);
        }
      }
      postStages.push({
        kind: "reports",
        id: `reports:${deduped.map((r) => r.id).join(",")}`,
        reports: deduped,
      });
      pendingReports = [];
    };

    for (const ev of chronoEvents) {
      if (ev.kind === "report") {
        pendingReports.push({ speakerKey: ev.speakerKey, report: ev.report });
      } else {
        flushPendingReports();
        postStages.push({
          kind: "note",
          id: `note:${ev.entry.id}`,
          entry: ev.entry,
        });
      }
    }
    flushPendingReports();

    const commanderPreSummary = commanderMessages.length > 0
      ? conciseLine(commanderMessages[0]!.entry.text, 44)
      : "";

    const loopStatus: FlowLoop["status"] = cliBlocked || errors.some((e) => e.severity === "error")
      ? "error"
      : loopLive
        ? "live"
        : loopAwaiting
          ? "await"
          : "done";

    // ── 결정론적 n8n 노드·베지어 와이어 배치 ──────────────────────────────
    const nodes: FlowNode[] = [];
    const edges: FlowEdge[] = [];

    const branchCount = branchList.length;
    const branchesBlockH = branchCount > 0 ? branchCount * BRANCH_H + (branchCount - 1) * BRANCH_GAP_Y : NODE_H;
    const totalH = Math.max(NODE_H + PAD_Y * 2, branchesBlockH + PAD_Y * 2);
    const centerY = Math.round((totalH - NODE_H) / 2);

    // Col 0: Trigger
    const triggerX = PAD_X;
    const triggerNode: FlowNode = {
      id: `${bucket.id}:trigger`,
      role: "trigger",
      speaker: bucket.triggerSpeaker,
      title: bucket.triggerSpeaker?.kind === "commodore"
        ? bucket.triggerSpeaker.name
        : bucket.triggerSpeaker?.kind === "commander"
          ? t("group.flow.autonomous")
          : t("group.flow.trigger"),
      subtitle: conciseLine(prompt, 36) || t("group.flow.trigger"),
      meta: formatClock(bucket.startedAt, options.language),
      status: "done",
      x: triggerX,
      y: centerY,
      w: TRIGGER_W,
      h: NODE_H,
      ledgerObjectiveId: null,
      detailTitle: bucket.triggerSpeaker?.name ?? t("group.flow.trigger"),
      detailBody: bucket.triggerMessage?.text ?? prompt,
      ...(bucket.triggerEntryId ? { entryId: bucket.triggerEntryId } : {}),
    };
    nodes.push(triggerNode);

    // Col 1: Commander Orchestration Node
    const cmdX = triggerX + TRIGGER_W + (cliBlocked ? GAP_CLI : GAP_LEAD);
    const cmdActivity = commander.objectiveId ? options.activityPhrases?.get(commander.objectiveId) : undefined;
    const cmdStatus: FlowNodeStatus = cliBlocked || commanderError !== null
      ? "error"
      : commanderLive
        ? "live"
        : loopAwaiting && !hasBranches
          ? "await"
          : "done";
    const cmdSub = cliBlocked
      ? t(snapshot.cliFailure === "missing" ? "group.flow.cliMissing" : "group.flow.cliSignedOut")
      : commanderError
        ? commanderError.detail
        : commanderLive
          ? (cmdActivity || t("group.streaming"))
          : commanderPreSummary || (hasBranches ? t("group.flow.dispatching") : (outcome ? conciseLine(outcome.text, 40) : t("group.flow.done")));
    const cmdNode: FlowNode = {
      id: `${bucket.id}:cmd`,
      role: "commander",
      speaker: commander,
      title: commander.name,
      subtitle: cmdSub,
      meta: cliBlocked
        ? t("group.flow.blocked")
        : commanderError
          ? t("group.flow.interrupted")
          : commanderLive
            ? t("group.flow.running")
            : formatDuration(bucket.startedAt, firstWorkAt ?? endedAt, options.language) || t("group.flow.done"),
      status: cmdStatus,
      x: cmdX,
      y: centerY,
      w: COMMANDER_W,
      h: NODE_H,
      ledgerObjectiveId: ledgerTarget(commander, snapshot.participants),
      detailTitle: commander.name,
      detailBody: lastCommanderMsg?.text ?? commanderError?.detail ?? "",
    };
    nodes.push(cmdNode);

    const leadWire = cubicPath(triggerNode.x + triggerNode.w, triggerNode.y + triggerNode.h / 2, cmdNode.x, cmdNode.y + cmdNode.h / 2);
    edges.push({
      id: `${bucket.id}:e-lead`,
      from: triggerNode.id,
      to: cmdNode.id,
      status: cliBlocked ? "error" : commanderLive && !hasBranches ? "live" : "done",
      label: cliBlocked ? t("group.flow.edge.cli") : "",
      ...leadWire,
      ledgerObjectiveId: cmdNode.ledgerObjectiveId,
    });

    let lastColRight = cmdX + COMMANDER_W;

    // Col 2: Parallel Member & Consultation Branches
    if (hasBranches) {
      const branchX = cmdX + COMMANDER_W + GAP_BRANCH;
      const startY = Math.round((totalH - branchesBlockH) / 2);
      const branchNodes: { readonly node: FlowNode; readonly acc: BranchAccumulator }[] = [];

      branchList.forEach((acc, index) => {
        const by = startY + index * (BRANCH_H + BRANCH_GAP_Y);
        const live = isLatest && (acc.streaming || workingKeys.has(speakerKey(acc.speaker)));
        const activityPhrase = acc.speaker.objectiveId ? options.activityPhrases?.get(acc.speaker.objectiveId) : undefined;
        const bStatus: FlowNodeStatus = acc.errorText !== null || acc.outgoingFailed !== null || acc.returnFailed !== null
          ? "error"
          : live
            ? "live"
            : "done";

        const sub = acc.errorText
          ? conciseLine(acc.errorText, 44)
          : live
            ? (activityPhrase || (acc.reportedText ? conciseLine(acc.reportedText, 44) : t("group.streaming")))
            : acc.reportedText
              ? conciseLine(acc.reportedText, 44)
              : acc.delegatedText
                ? conciseLine(acc.delegatedText, 44)
                : t(acc.kind === "consult" ? "group.flow.consultDone" : "group.flow.memberDone");

        const dur = live
          ? t("group.flow.running")
          : bStatus === "error"
            ? t("group.flow.interrupted")
            : formatDuration(acc.startedAt, acc.endedAt, options.language) || t("group.flow.done");

        const bNode: FlowNode = {
          id: `${bucket.id}:b:${index}`,
          role: "branch",
          speaker: acc.speaker,
          title: acc.speaker.name,
          subtitle: sub,
          meta: dur,
          status: bStatus,
          x: branchX,
          y: by,
          w: BRANCH_W,
          h: BRANCH_H,
          ledgerObjectiveId: ledgerTarget(acc.speaker, snapshot.participants),
          detailTitle: acc.speaker.name,
          detailBody: [acc.delegatedText, acc.reportedText, acc.errorText].filter(Boolean).join("\n\n"),
          ...(acc.entryId ? { entryId: acc.entryId } : {}),
        };
        nodes.push(bNode);
        branchNodes.push({ node: bNode, acc });

        // Outgoing wire: Commander → Branch
        const outWire = cubicPath(cmdNode.x + cmdNode.w, cmdNode.y + cmdNode.h / 2, bNode.x, bNode.y + bNode.h / 2);
        const outFailed = acc.outgoingFailed !== null;
        edges.push({
          id: `${bucket.id}:e-out:${index}`,
          from: cmdNode.id,
          to: bNode.id,
          status: outFailed ? "error" : live ? "live" : "done",
          label: outFailed
            ? t("group.flow.edge.failed")
            : acc.kind === "consult"
              ? t("group.flow.edge.consult")
              : t("group.flow.edge.delegate"),
          ...outWire,
          detailTitle: `${commander.name} → ${acc.speaker.name}`,
          detailBody: acc.outgoingFailed || acc.delegatedText || sub,
          ledgerObjectiveId: bNode.ledgerObjectiveId ?? cmdNode.ledgerObjectiveId,
        });
      });

      lastColRight = branchX + BRANCH_W;

      // Col 3: Checkpoint or Merge Landing Node
      const tailX = branchX + BRANCH_W + GAP_MERGE;
      if (loopAwaiting) {
        const cpNode: FlowNode = {
          id: `${bucket.id}:checkpoint`,
          role: "checkpoint",
          speaker: commander,
          title: t("group.flow.checkpoint"),
          subtitle: t("group.flow.checkpointSub"),
          meta: t("group.flow.awaiting"),
          status: "await",
          x: tailX,
          y: centerY,
          w: CHECKPOINT_W,
          h: BRANCH_H,
          ledgerObjectiveId: cmdNode.ledgerObjectiveId,
        };
        nodes.push(cpNode);
        for (const { node, acc } of branchNodes) {
          const w = cubicPath(node.x + node.w, node.y + node.h / 2, cpNode.x, cpNode.y + cpNode.h / 2);
          edges.push({
            id: `${bucket.id}:e-cp:${node.id}`,
            from: node.id,
            to: cpNode.id,
            status: acc.errorText ? "dim" : "await",
            label: branchNodes.length === 1 ? t("group.flow.edge.await") : "",
            ...w,
            ledgerObjectiveId: cpNode.ledgerObjectiveId,
          });
        }
        lastColRight = tailX + CHECKPOINT_W;
      } else {
        const mergeWaiting = anyBranchLive || (commanderLive && !outcome);
        const mergeHalted = !mergeWaiting && errors.some((e) => e.severity === "error") && !outcome;
        const mergeStatus: FlowNodeStatus = mergeWaiting || mergeHalted
          ? "dim"
          : outcome
            ? (outcome.streaming ? "live" : "done")
            : "dim";
        const mergeNode: FlowNode = {
          id: `${bucket.id}:merge`,
          role: "merge",
          speaker: commander,
          title: t("group.flow.merge"),
          subtitle: mergeWaiting
            ? t("group.flow.mergeWait")
            : mergeHalted
              ? t("group.flow.mergeStop")
              : outcome
                ? (outcome.streaming ? t("group.streaming") : t("group.flow.mergeDone"))
                : t("group.flow.mergeWait"),
          meta: mergeWaiting
            ? t("group.flow.waiting")
            : mergeHalted
              ? t("group.flow.interrupted")
              : outcome
                ? (outcome.streaming ? t("group.flow.running") : t("group.flow.done"))
                : t("group.flow.waiting"),
          status: mergeStatus,
          x: tailX,
          y: centerY,
          w: MERGE_W,
          h: NODE_H,
          ledgerObjectiveId: cmdNode.ledgerObjectiveId,
          detailTitle: commander.name,
          detailBody: outcome?.text ?? "",
        };
        nodes.push(mergeNode);

        for (const { node, acc } of branchNodes) {
          const w = cubicPath(node.x + node.w, node.y + node.h / 2, mergeNode.x, mergeNode.y + mergeNode.h / 2);
          const retFailed = acc.returnFailed !== null;
          const isDim = acc.errorText !== null || (isLatest && (acc.streaming || workingKeys.has(speakerKey(acc.speaker))));
          edges.push({
            id: `${bucket.id}:e-in:${node.id}`,
            from: node.id,
            to: mergeNode.id,
            status: retFailed ? "error" : isDim ? "dim" : (outcome?.streaming ? "live" : "done"),
            label: retFailed
              ? t("group.flow.edge.failed")
              : isDim
                ? ""
                : acc.hasReturn
                  ? t(acc.kind === "consult" ? "group.flow.edge.reply" : "group.flow.edge.report")
                  : "",
            ...w,
            detailTitle: `${acc.speaker.name} → ${commander.name}`,
            detailBody: acc.returnFailed || acc.reportedText || "",
            ledgerObjectiveId: node.ledgerObjectiveId,
          });
        }
        lastColRight = tailX + MERGE_W;
      }
    } else if (loopAwaiting) {
      const cpX = cmdX + COMMANDER_W + GAP_BRANCH;
      const cpNode: FlowNode = {
        id: `${bucket.id}:checkpoint`,
        role: "checkpoint",
        speaker: commander,
        title: t("group.flow.checkpoint"),
        subtitle: t("group.flow.checkpointSub"),
        meta: t("group.flow.awaiting"),
        status: "await",
        x: cpX,
        y: centerY,
        w: CHECKPOINT_W,
        h: BRANCH_H,
        ledgerObjectiveId: cmdNode.ledgerObjectiveId,
      };
      nodes.push(cpNode);
      const w = cubicPath(cmdNode.x + cmdNode.w, cmdNode.y + cmdNode.h / 2, cpNode.x, cpNode.y + cpNode.h / 2);
      edges.push({
        id: `${bucket.id}:e-cp`,
        from: cmdNode.id,
        to: cpNode.id,
        status: "await",
        label: t("group.flow.edge.await"),
        ...w,
        ledgerObjectiveId: cmdNode.ledgerObjectiveId,
      });
      lastColRight = cpX + CHECKPOINT_W;
    }

    const totalW = lastColRight + PAD_X;

    // 과거 루프 리본용 중복 없는 참여자 체인
    const seenActors = new Set<string>();
    const miniActors: ConversationSpeaker[] = [];
    for (const candidate of [commander, ...branchList.map((b) => b.speaker)]) {
      const key = speakerKey(candidate);
      if (seenActors.has(key)) continue;
      seenActors.add(key);
      miniActors.push(candidate);
    }

    const durationLabel = loopLive
      ? t("group.flow.running")
      : loopStatus === "error"
        ? t("group.flow.interrupted")
        : loopAwaiting
          ? t("group.flow.awaiting")
          : formatDuration(bucket.startedAt, endedAt, options.language) || formatClock(endedAt ?? bucket.startedAt, options.language);

    const built: FlowLoop = {
      id: bucket.id,
      ...(bucket.triggerEntryId ? { triggerEntryId: bucket.triggerEntryId } : {}),
      prompt,
      triggerSpeaker: bucket.triggerSpeaker,
      ...(bucket.triggerMessage ? { triggerMessage: bucket.triggerMessage } : {}),
      startedAt: bucket.startedAt,
      endedAt,
      durationLabel,
      status: loopStatus,
      hasErrors: errors.length > 0 || cliBlocked,
      width: totalW,
      height: totalH,
      nodes,
      edges,
      miniActors,
      // miniActors는 키로 합쳐지므로 분기 원본과 실제 표시할 발화자의 이름·역할도 확인한다.
      soloCommanderReply: !hasBranches && outcome !== null && commander.kind === "commander"
        && commander.name.trim().length > 0
        && commanderMessages.every(({ entry }) => entry.speaker.kind === "commander"
          && entry.speaker.name === commander.name && speakerKey(entry.speaker) === speakerKey(commander)),
      steps,
      errors,
      preDelegationNotes,
      postStages,
      commanderNotes,
      branchReports,
      outcome,
      ...(checkpointPassedText ? { checkpointPassedText } : {}),
    };

    if (cacheKey) {
      closedLoopCache.set(cacheKey, {
        language: options.language,
        rootObjectiveId: snapshot.rootObjectiveId,
        commanderSignature,
        participantsSignature,
        bucketId: bucket.id,
        openerKind: bucket.openerKind,
        entries: bucket.entries,
        loop: built,
      });
    }

    return built;
  });

  return {
    loops,
    pendingPrompts,
    activeCount: snapshot.working.length,
    errorCount: loops.reduce((sum, loop) => sum + loop.errors.length, 0) + (snapshot.cliFailure ? 1 : 0),
  };
}
