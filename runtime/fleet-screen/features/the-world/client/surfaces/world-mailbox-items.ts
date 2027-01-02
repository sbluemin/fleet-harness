import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";

import { normalizeWorldObjectiveId } from "../../shared/world-theater-aggregation.js";
import type { WorldQuestBoardData, WorldQuestMissionSummary } from "../../shared/world-types.js";
import { summarizeWorldDecisionCounts } from "../standup/standup-status-adapter.js";
import { hasSafeHttpLink } from "./world-inline-markdown.js";

export interface WorldMailboxItem {
  readonly key: string;
  readonly kind: "completed" | "report";
  readonly title: string;
  readonly summary: string;
  readonly commodoreId?: string | undefined;
  readonly commodoreName: string;
  readonly commodoreTone: IdentityTone;
  readonly actorId?: string | undefined;
  readonly villageId?: string | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveId?: string | undefined;
  readonly mergedPrCount?: number | undefined;
  readonly openPrCount?: number | undefined;
  readonly evidenceCount?: number | undefined;
  readonly openFollowupCount?: number | undefined;
  readonly at: number;
}

function normalizeMailboxMissionId(rawId: string): string {
  const trimmed = rawId.trim();
  if (trimmed.startsWith("objectives:")) {
    return trimmed.slice("objectives:".length);
  }
  return normalizeWorldObjectiveId(trimmed);
}

export function mailboxMissionKey(missionId: string): string {
  return `mission:${normalizeMailboxMissionId(missionId)}`;
}

export function resolveMailboxMissionKey(
  mission: Pick<WorldQuestMissionSummary, "id" | "objectiveId">,
): string {
  const rawObjectiveId = mission.objectiveId?.trim();
  if (rawObjectiveId) {
    return mailboxMissionKey(rawObjectiveId);
  }
  return mailboxMissionKey(mission.id);
}

export function isMailboxMissionRead(
  mission: Pick<WorldQuestMissionSummary, "id" | "objectiveId" | "doneAt" | "activityAt">,
  readKeySet: ReadonlySet<string>,
  consoleReadWatermarks?: ReadonlyMap<string, number>,
): boolean {
  const canonicalKey = resolveMailboxMissionKey(mission);
  if (readKeySet.has(canonicalKey)) return true;

  const rawObjectiveId = mission.objectiveId?.trim();
  const normalizedObjectiveId = rawObjectiveId
    ? normalizeMailboxMissionId(rawObjectiveId)
    : normalizeMailboxMissionId(mission.id);

  // 기존 라이브 클러스터(`mission:objectives:<id>`), `/finished`(`mission:objective:<id>`), 구 raw `mission.id` 저장 키 호환
  if (readKeySet.has(`mission:objectives:${normalizedObjectiveId}`)) return true;
  if (readKeySet.has(`mission:objective:${normalizedObjectiveId}`)) return true;
  if (readKeySet.has(`mission:${mission.id}`)) return true;
  const normalizedMissionId = normalizeMailboxMissionId(mission.id);
  if (readKeySet.has(`mission:${normalizedMissionId}`)) return true;
  if (readKeySet.has(`mission:objectives:${normalizedMissionId}`)) return true;
  if (readKeySet.has(`mission:objective:${normalizedMissionId}`)) return true;

  // 콘솔 목표 상세 패널의 목표 ID 기반 읽음 워터마크 연동 (완료 시점 이상을 읽은 경우만 인정)
  if (consoleReadWatermarks && consoleReadWatermarks.size > 0) {
    const watermark = consoleReadWatermarks.get(normalizedObjectiveId) ?? 0;
    const completedAt = mission.doneAt ?? mission.activityAt ?? 0;
    if (watermark > 0 && watermark >= completedAt) {
      return true;
    }
  }
  return false;
}

export function mailboxReportKey(reportKey: string): string {
  return `report:${reportKey}`;
}

export interface WorldMailboxCounts {
  /** 권한 승인 대기 건수 (승인 카드 · 승인 드로어 처리 — 상단 HUD `승인 대기`와 동일 기준) */
  readonly approvals: number;
  /** 확인 필요 건수 (사령관 질문 · 목표 검토 대기 — 상단 HUD `확인 필요` · 아침 점호와 동일 기준) */
  readonly attention: number;
  /** 전체 결재 대기 건수 (승인 대기 + 확인 필요 — 우체통이 아닌 승인/확인 필요 HUD 전담) */
  readonly pendingDecisions: number;
  /** 안 읽은 소식 건수 (완료 보고 · 명시 사령관 보고 중 미읽음 — 3D 금색 봉투 · 접근 안내 · HUD 우체통 단일 기준) */
  readonly unreadNews: number;
  /** 전체 주의 필요 합계 (`pendingDecisions + unreadNews`) */
  readonly total: number;
}

const EXPLICIT_REPORT_TAG_RE =
  /^\[(보고|리포트|브리핑|요약|완료|결과|report|summary|briefing|status|update|done|completed)\]/i;
const OPENUI_BLOCK_FENCE_RE = /^`{3,}\s*openui-lang\b/im;
const EXPLICIT_REPORT_HEADING_RE = /^#{1,6}\s+\S/m;
const EXPLICIT_REPORT_PREFIX_KO_RE =
  /^(?:[^\n:：]{0,18}?(?:완료\s*보고|진행\s*보고|상태\s*보고|결과\s*보고|작업\s*보고|보고서|리포트|브리핑|보고|요약))\s*[:：\-—]/m;
const EXPLICIT_REPORT_PREFIX_EN_RE =
  /^(?:(?:final|status|progress|task|daily|mission)?\s*(?:report|summary|briefing|update|recap))\s*[:\-—]/im;
const STRUCTURED_LIST_OR_TABLE_RE = /^(?:[-*•]\s+\S|\d+[.)]\s+\S|\|.+\|)/;
const STRUCTURED_KV_LINE_RE = /^[^:\n]{1,24}:\s+\S+/;

/**
 * 사령관 발화가 우체통에 적재할 '명시 보고'인지 판정한다.
 * - 일반 1줄 채팅 응답은 대화 피드(`world-chat-log`)에만 남기고 우체통에는 적재하지 않는다.
 * - 허용 기준: ① 안전한 http/https 링크 포함 ② OpenUI 카드 블록 포함 ③ 보고/리포트/요약 형식·헤더·태그 ④ 구조화된 다중 줄 요약.
 */
export function isExplicitMailboxReport(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) return false;
  if (OPENUI_BLOCK_FENCE_RE.test(trimmed)) return true;
  if (hasSafeHttpLink(trimmed)) return true;
  if (
    EXPLICIT_REPORT_TAG_RE.test(trimmed)
    || EXPLICIT_REPORT_HEADING_RE.test(trimmed)
    || EXPLICIT_REPORT_PREFIX_KO_RE.test(trimmed)
    || EXPLICIT_REPORT_PREFIX_EN_RE.test(trimmed)
  ) {
    return true;
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length >= 2) {
    if (lines.some((line) => STRUCTURED_LIST_OR_TABLE_RE.test(line))) {
      return true;
    }
    const kvCount = lines.filter((line) => STRUCTURED_KV_LINE_RE.test(line)).length;
    if (kvCount >= 2) {
      return true;
    }
  }
  return lines.length >= 3 && trimmed.length >= 120;
}

/**
 * 우체통 계층별 카운트 계산기 (HUD 배지 · 3D 금색 봉투 · 접근 안내 · 우체통 화면 공통 기준).
 * - `approvals`: 권한 승인 대기(`pendingApprovalsCount`) — 상단 HUD `승인 대기`와 동일 기준.
 * - `attention`: 질문(`asks`) + 검토 대기(`reviewMissions`) — 상단 HUD `확인 필요` · 아침 점호와 동일 기준.
 * - `pendingDecisions`: `approvals + attention` — 액션 처리로 해소되는 전체 결재 대기 합계(우체통 미읽음과 분리).
 * - `unreadNews`: 완료 작전(`completedMissions`) 및 사령관 명시 보고(`reportItems`) 중 미읽음 건수 — 3D 금색 봉투·접근 안내·HUD 우체통 단일 기준.
 */
export function computeMailboxCounts(
  questData: WorldQuestBoardData,
  readKeys: readonly string[],
  reportItems?: readonly WorldMailboxItem[],
  consoleReadWatermarks?: ReadonlyMap<string, number>,
): WorldMailboxCounts {
  const readSet = new Set(readKeys);
  const decisionSummary = summarizeWorldDecisionCounts(questData);
  const approvals = decisionSummary.approvalsCount;
  const attention = decisionSummary.attentionCount;
  const pendingDecisions = decisionSummary.totalPendingDecisions;
  let unreadNews = 0;
  for (const mission of questData.completedMissions) {
    if (!isMailboxMissionRead(mission, readSet, consoleReadWatermarks)) {
      unreadNews += 1;
    }
  }
  if (reportItems) {
    for (const item of reportItems) {
      if (!readSet.has(mailboxReportKey(item.key))) {
        unreadNews += 1;
      }
    }
  }
  return {
    approvals,
    attention,
    pendingDecisions,
    unreadNews,
    total: pendingDecisions + unreadNews,
  };
}
