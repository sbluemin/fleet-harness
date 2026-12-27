import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { SwarmGlyph } from "../../../objectives/client/swarm-glyph.js";
import type { ConsoleLocale } from "@fleet-console/i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { useOptionalActiveServerStore } from "../../../../core/client/src/runtime/screen-context.js";
import { MongleAvatar } from "../../../workspace/client/components/mongle-avatar.js";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import type {
  WorldActorSpec,
  WorldQuestAskSummary,
  WorldQuestBoardData,
  WorldQuestMissionSummary,
  WorldSnapshot,
  WorldTrophyHallSection,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import { normalizeWorldObjectiveId } from "../../shared/world-theater-aggregation.js";
import type { TheWorldClientDeps, WorldSurfaceObjectiveDetailHandler } from "../deps.js";
import { playDistrictHover, playDistrictSelect } from "../engine/world-audio.js";
import { pickActivityText } from "../activities/activity-contract.js";
import { WORLD_REGION_SITES, type WorldRegionSite } from "../engine/world-layout.js";
import type { CollectionInvitation } from "../props/collection-clues.js";
import { getWorldT } from "../i18n/index.js";
import {
  activateChat,
  markMailboxRead,
  resolveWorldActorEffectiveHat,
  setAmbientChatCollapsed,
  useMailboxReadKeys,
  useWorldWeatherMode,
} from "../world-store.js";
import {
  getWorldPresenceSurface,
  WORLD_MAILBOX_MAIN_TARGET,
} from "../world-presence.js";
import { summarizeWorldDecisionCounts } from "../standup/standup-status-adapter.js";
import { WorldIcon } from "./world-icons.js";
import { hasSafeHttpLink, WorldInlineMarkdown } from "./world-inline-markdown.js";
import { useWorldPanelDismiss } from "./world-panel-controls.js";
import { indexCommodoreActors, formatRelativeTime } from "./world-panel-data.js";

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

export interface WorldMailboxProps {
  readonly open: boolean;
  readonly locale: ConsoleLocale | undefined;
  readonly questData: WorldQuestBoardData;
  readonly snapshot: WorldSnapshot;
  readonly deps?: TheWorldClientDeps | undefined;
  readonly reportItems?: readonly WorldMailboxItem[] | undefined;
  readonly consoleReadWatermarks?: ReadonlyMap<string, number> | undefined;
  readonly onAnswerAsk?: ((ask: WorldQuestAskSummary, answerText: string) => Promise<boolean> | boolean | void) | undefined;
  readonly invitation?: CollectionInvitation | null;
  readonly onVisitRegion?: (region: WorldRegionSite) => void;
  readonly onWarpToVillage?: ((village: WorldVillageSpec) => void) | undefined;
  readonly onOpenDialogue?: ((actorId: string) => void) | undefined;
  readonly onOpenWarRoom?: (() => void) | undefined;
  readonly onOpenGazette?: (() => void) | undefined;
  readonly onOpenAttention?: (() => void) | undefined;
  readonly onOpenApprovals?: (() => void) | undefined;
  readonly onOpenTrophyHall?: ((commodoreId?: string | null, section?: WorldTrophyHallSection | null) => void) | undefined;
  readonly onOpenObjectiveDetail?: WorldSurfaceObjectiveDetailHandler | undefined;
  readonly onClose: () => void;
}

type MailboxFilter = "all" | "unread";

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
 * 우체통 계층별 카운트 계산기 (HUD 배지 · 3D 금색 봉투 · 접근 안내 · 우체통 모달 공통 기준).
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

/**
 * 읽지 않은 완료 소식·사령관 보고 건수 계산기 (3D 금색 봉투 · 접근 안내 · HUD 우체통 기준).
 */
export function computeMailboxUnreadCount(
  questData: WorldQuestBoardData,
  readKeys: readonly string[],
  reportItems?: readonly WorldMailboxItem[],
  consoleReadWatermarks?: ReadonlyMap<string, number>,
): number {
  return computeMailboxCounts(questData, readKeys, reportItems, consoleReadWatermarks).unreadNews;
}

/**
 * 다크 크리스탈 Starlight Glass 「함대 우체통」 모달 (`React.memo`).
 *
 * - 섹션 1: 결재 대기 편지 (사령관 Pending Asks 1클릭 응답 + 실행 승인 바로가기)
 * - 섹션 2: 사령관 최근 보고 & 완료 소식 (전체/미확인 필터 · 읽음 처리 · 마을 이동 · 대화)
 */
export const WorldMailbox = memo(function WorldMailbox({
  open,
  locale,
  questData,
  snapshot,
  deps: _deps,
  reportItems,
  consoleReadWatermarks,
  onAnswerAsk: _onAnswerAsk,
  invitation,
  onVisitRegion,
  onWarpToVillage,
  onOpenDialogue,
  onOpenWarRoom,
  onOpenGazette,
  onOpenAttention: _onOpenAttention,
  onOpenApprovals: _onOpenApprovals,
  onOpenTrophyHall,
  onOpenObjectiveDetail,
  onClose,
}: WorldMailboxProps) {
  const t = getWorldT(locale);
  const readKeys = useMailboxReadKeys();
  const readKeySet = useMemo(() => new Set(readKeys), [readKeys]);
  const [filter, setFilter] = useState<MailboxFilter>("all");

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const serverStore = useOptionalActiveServerStore();

  useEffect(() => {
    if (!open || !serverStore) return;
    const panelEl = panelRef.current;
    const doc = panelEl?.ownerDocument;
    if (!panelEl || !doc) return;
    // 우체통(`mailbox:main`)은 활동 전용 타깃 — 포인터/앵커는 등록하지 않는다.
    const panel = getWorldPresenceSurface(serverStore, doc).registerTarget({
      surface: "world",
      target: WORLD_MAILBOX_MAIN_TARGET,
      element: panelEl,
    });
    return () => {
      panel.dispose();
    };
  }, [open, serverStore]);

  useWorldPanelDismiss(open, panelRef, backdropRef, onClose, "blur-editable");

  const actorById = useMemo(() => {
    const map = new Map<string, WorldActorSpec>();
    for (const actor of snapshot.actors) {
      map.set(actor.id, actor);
    }
    return map;
  }, [snapshot.actors]);
  const weatherMode = useWorldWeatherMode();

  const actorByCommodoreId = useMemo(() => indexCommodoreActors(snapshot.actors), [snapshot.actors]);

  const villageByCommodoreId = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      map.set(v.commodoreId, v);
    }
    return map;
  }, [snapshot.villages]);

  const villageById = useMemo(() => {
    const map = new Map<string, WorldVillageSpec>();
    for (const v of snapshot.villages) {
      map.set(v.id, v);
    }
    return map;
  }, [snapshot.villages]);

  const newsEntries = useMemo<readonly { readonly item: WorldMailboxItem; readonly unread: boolean }[]>(() => {
    const list: { readonly item: WorldMailboxItem; readonly unread: boolean }[] = [];
    for (const mission of questData.completedMissions) {
      list.push({
        item: {
          key: resolveMailboxMissionKey(mission),
          kind: "completed",
          executionMode: mission.executionMode,
          title: mission.title,
          summary: mission.progressTotal > 0
            ? t("theWorld.mailbox.completedSummaryProgress", {
                done: mission.progressDone,
                total: mission.progressTotal,
              })
            : t("theWorld.mailbox.completedSummaryDefault"),
          commodoreId: mission.commodoreId ?? undefined,
          commodoreName: mission.commodoreName,
          commodoreTone: mission.commodoreTone,
          actorId: mission.commodoreActorId ?? undefined,
          objectiveId: mission.objectiveId ?? undefined,
          mergedPrCount: mission.mergedPrCount ?? 0,
          openPrCount: mission.openPrCount ?? 0,
          evidenceCount: mission.evidenceCount ?? 0,
          openFollowupCount: mission.openFollowupCount ?? 0,
          at: mission.doneAt ?? mission.activityAt,
        },
        unread: !isMailboxMissionRead(mission, readKeySet, consoleReadWatermarks),
      });
    }
    if (reportItems) {
      for (const item of reportItems) {
        const key = mailboxReportKey(item.key);
        list.push({
          item: {
            ...item,
            key,
            title: item.title || t("theWorld.mailbox.reportTitle", { name: item.commodoreName }),
          },
          unread: !readKeySet.has(key),
        });
      }
    }
    list.sort((a, b) => b.item.at - a.item.at);
    return list;
  }, [consoleReadWatermarks, questData.completedMissions, readKeySet, reportItems, t]);

  // 초대장은 우체통 안의 필터와 읽음 처리에만 포함한다. 업무 알림과 보고 목록에는 보내지 않는다.
  const unreadInvitation = invitation && !readKeySet.has(invitation.key) ? invitation.key : null;
  const unreadNewsKeys = useMemo(() => {
    const keys = newsEntries.filter((entry) => entry.unread).map((entry) => entry.item.key);
    if (unreadInvitation) keys.unshift(unreadInvitation);
    return keys;
  }, [newsEntries, unreadInvitation]);

  const visibleNewsEntries = useMemo(
    () => (filter === "unread" ? newsEntries.filter((entry) => entry.unread) : newsEntries),
    [filter, newsEntries],
  );

  const unreadNewsCount = unreadNewsKeys.length;
  const isEmpty = !invitation && newsEntries.length === 0;
  const isUnreadFilterEmpty = !isEmpty && filter === "unread" && unreadNewsCount === 0;

  if (!open) return null;

  const handleOpenRecentChat = () => {
    playDistrictSelect();
    onClose();
    setAmbientChatCollapsed(false);
    activateChat();
  };

  const findVillage = (commodoreId?: string, villageId?: string): WorldVillageSpec | null => {
    if (villageId) {
      const byId = villageById.get(villageId);
      if (byId) return byId;
    }
    if (commodoreId) {
      return villageByCommodoreId.get(commodoreId) ?? null;
    }
    return null;
  };

  const findActor = (commodoreId?: string, actorId?: string): WorldActorSpec | null => {
    if (actorId) {
      const byId = actorById.get(actorId);
      if (byId) return byId;
    }
    if (commodoreId) {
      return actorByCommodoreId.get(commodoreId) ?? null;
    }
    return null;
  };

  const markAllLabel = t("theWorld.mailbox.markAllRead");
  const warpBtnLabel = t("theWorld.mailbox.warpVillage");
  const warpUnreadBtnLabel = t("theWorld.mailbox.readAndWarpVillage");
  const talkBtnLabel = t("theWorld.questBoard.openDialogue");

  return (
    <div
      ref={backdropRef}
      className="the-world-panel-backdrop"
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
        ref={panelRef}
        className="the-world-panel the-world-mailbox-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("theWorld.mailbox.title")}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="the-world-crest" aria-hidden="true" />

        <header className="the-world-panel-head">
          <div className="the-world-dialogue-speaker">
            <div className="the-world-qb-emblem" aria-hidden="true">
              <WorldIcon name="mail" size={22} tone="amber" />
            </div>
            <div className="the-world-dialogue-meta">
              <div className="the-world-dialogue-name-row">
                <h2 className="the-world-dialogue-name">{t("theWorld.mailbox.title")}</h2>
                <div className="the-world-mailbox-badges">
                  {!isEmpty ? (
                    <span
                      className={`the-world-dialogue-badge${unreadNewsCount > 0 ? " is-unread" : " is-clear"}`}
                      data-mailbox-badge="unread-news"
                    >
                      {t("theWorld.mailbox.unreadNewsBadge", { count: unreadNewsCount })}
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="the-world-dialogue-sub">{t("theWorld.mailbox.subtitle")}</div>
            </div>
          </div>

          <div className="the-world-dialogue-controls">
            {unreadNewsKeys.length > 0 ? (
              <button
                type="button"
                className="the-world-btn"
                aria-label={markAllLabel}
                onClick={() => {
                  playDistrictSelect();
                  markMailboxRead(unreadNewsKeys);
                }}
              >
                <WorldIcon name="sparkle" size={13} tone="teal" />
                <span>{markAllLabel}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="the-world-btn"
              data-world-modal-close="true"
              aria-label={t("theWorld.panel.closeAria")}
              onClick={onClose}
            >
              <WorldIcon name="close" size={14} />
            </button>
          </div>
        </header>

        {!isEmpty ? (
          <div className="the-world-mailbox-toolbar">
            <div
              className="the-world-wr-sort"
              role="group"
              aria-label={t("theWorld.mailbox.filterAria")}
            >
              <button
                type="button"
                className={`the-world-wr-sort-btn${filter === "all" ? " is-active" : ""}`}
                aria-pressed={filter === "all"}
                onClick={() => {
                  playDistrictHover();
                  setFilter("all");
                }}
              >
                <span>{t("theWorld.mailbox.filterAll")}</span>
              </button>
              <button
                type="button"
                className={`the-world-wr-sort-btn${filter === "unread" ? " is-active" : ""}`}
                aria-pressed={filter === "unread"}
                onClick={() => {
                  playDistrictHover();
                  setFilter("unread");
                }}
              >
                <span>{t("theWorld.mailbox.filterUnread")}</span>
              </button>
            </div>
            <div className="the-world-mailbox-toolbar-actions">
              <button
                type="button"
                className="the-world-btn"
                aria-label={t("theWorld.mailbox.recentChatAria")}
                onClick={handleOpenRecentChat}
              >
                <WorldIcon name="chat" size={12} tone="cerulean" />
                <span>{t("theWorld.mailbox.recentChatBtn")}</span>
              </button>
            </div>
          </div>
        ) : null}

        <div className="the-world-panel-body the-world-mailbox-body">
          {isEmpty ? (
            <div className="the-world-mailbox-empty">
              <div className="the-world-mailbox-empty-icon" aria-hidden="true">
                <WorldIcon name="mail" size={28} tone="teal" />
              </div>
              <p className="the-world-mailbox-empty-title">{t("theWorld.mailbox.emptyTitle")}</p>
              <p className="the-world-mailbox-empty-desc">{t("theWorld.mailbox.emptyDesc")}</p>
              <div className="the-world-empty-actions">
                <button
                  type="button"
                  className="the-world-btn"
                  aria-label={t("theWorld.mailbox.recentChatAria")}
                  onClick={handleOpenRecentChat}
                >
                  <WorldIcon name="chat" size={13} tone="cerulean" />
                  <span>{t("theWorld.mailbox.recentChatBtn")}</span>
                </button>
                {onOpenWarRoom ? (
                  <button
                    type="button"
                    className="the-world-btn"
                    onClick={() => {
                      playDistrictSelect();
                      onClose();
                      onOpenWarRoom();
                    }}
                  >
                    <WorldIcon name="warRoom" size={13} tone="teal" />
                    <span>{t("theWorld.mailbox.openWarRoomBtn")}</span>
                  </button>
                ) : null}
                {onOpenGazette ? (
                  <button
                    type="button"
                    className="the-world-btn"
                    onClick={() => {
                      playDistrictSelect();
                      onClose();
                      onOpenGazette();
                    }}
                  >
                    <WorldIcon name="gazette" size={13} tone="amber" />
                    <span>{t("theWorld.mailbox.openGazetteBtn")}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : isUnreadFilterEmpty ? (
            <div className="the-world-mailbox-empty">
              <div className="the-world-mailbox-empty-icon" aria-hidden="true">
                <WorldIcon name="sparkle" size={26} tone="amber" />
              </div>
              <p className="the-world-mailbox-empty-title">{t("theWorld.mailbox.unreadEmptyTitle")}</p>
              <p className="the-world-mailbox-empty-desc">{t("theWorld.mailbox.unreadEmptyDesc")}</p>
              <div className="the-world-empty-actions">
                <button
                  type="button"
                  className="the-world-btn is-active"
                  onClick={() => {
                    playDistrictHover();
                    setFilter("all");
                  }}
                >
                  <span>{t("theWorld.mailbox.showAllBtn")}</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {invitation && (filter === "all" || unreadInvitation) && (
                <RegionInvitation invitation={invitation} locale={locale} unread={!!unreadInvitation}
                  visit={region => {
                    onClose();
                    onVisitRegion?.(region);
                  }} />
              )}
              {/* 도착 보고 & 완료 소식 */}
              {visibleNewsEntries.length > 0 ? (
                <section className="the-world-mailbox-section">
                  <div className="the-world-mailbox-list">
                    {visibleNewsEntries.map(({ item, unread }) => {
                      const village = findVillage(item.commodoreId, item.villageId);
                      const actor = findActor(item.commodoreId, item.actorId);
                      return (
                        <article
                          key={item.key}
                          className={`the-world-mailbox-item${unread ? " is-unread" : ""}`}
                          data-mailbox-item-key={item.key}
                          data-mailbox-unread={unread ? "true" : "false"}
                          tabIndex={unread ? 0 : undefined}
                          aria-label={unread ? t("theWorld.mailbox.markReadAria", { title: item.title }) : undefined}
                          onClick={() => {
                            if (unread) {
                              playDistrictHover();
                              markMailboxRead([item.key]);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (!unread || e.target !== e.currentTarget) return;
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              playDistrictHover();
                              markMailboxRead([item.key]);
                            }
                          }}
                        >
                          <div className="the-world-mailbox-item-main">
                            <div className="the-world-mailbox-item-head">
                              {unread ? <span className="the-world-mailbox-unread-dot" aria-hidden="true" /> : null}
                              {actor ? (
                                <MongleAvatar
                                  base={actor.baseId}
                                  tone={actor.tone}
                                  role={actor.role}
                                  state={actor.state}
                                  activity={actor.activity}
                                  hat={resolveWorldActorEffectiveHat(actor, weatherMode)}
                                  size={20}
                                  label={item.commodoreName}
                                  decorative
                                />
                              ) : (
                                <span className="the-world-tone-dot" data-tone={item.commodoreTone} />
                              )}
                              <span className="the-world-mailbox-item-title"><SwarmGlyph mode={item.executionMode} />{item.title}</span>
                              <span className={`the-world-mailbox-kind-pill is-${item.kind}`}>
                                {t(item.kind === "completed" ? "theWorld.mailbox.kindCompleted" : "theWorld.mailbox.kindReport")}
                              </span>
                              <span className="the-world-mailbox-item-time">
                                {formatRelativeTime(item.at, t)}
                              </span>
                            </div>
                            <p className="the-world-mailbox-item-summary">
                              {item.kind === "completed" ? (
                                <>
                                  <strong className="the-world-mailbox-item-sender">{item.commodoreName}</strong>
                                  {" · "}
                                </>
                              ) : null}
                              <WorldInlineMarkdown text={item.summary} />
                            </p>
                            {item.kind === "completed" && (
                              (item.mergedPrCount ?? 0) > 0
                              || (item.openPrCount ?? 0) > 0
                              || (item.evidenceCount ?? 0) > 0
                              || (item.openFollowupCount ?? 0) > 0
                            ) ? (
                              <div className="the-world-deliverable-badges" data-mailbox-deliverable-badges="true">
                                {(item.mergedPrCount ?? 0) > 0 ? (
                                  <span className="the-world-deliverable-badge is-merged">
                                    {t("theWorld.deliverables.badgeMergedPr", { count: item.mergedPrCount ?? 0 })}
                                  </span>
                                ) : null}
                                {(item.openPrCount ?? 0) > 0 ? (
                                  <span className="the-world-deliverable-badge is-open-pr">
                                    {t("theWorld.deliverables.badgeOpenPr", { count: item.openPrCount ?? 0 })}
                                  </span>
                                ) : null}
                                {(item.evidenceCount ?? 0) > 0 ? (
                                  <span className="the-world-deliverable-badge is-evidence">
                                    {t("theWorld.deliverables.badgeSealedReport", { count: item.evidenceCount ?? 0 })}
                                  </span>
                                ) : null}
                                {(item.openFollowupCount ?? 0) > 0 ? (
                                  <span className="the-world-deliverable-badge is-followup">
                                    {t("theWorld.deliverables.badgeFollowups", { count: item.openFollowupCount ?? 0 })}
                                  </span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>

                          <div className="the-world-mailbox-item-actions">
                            {item.kind === "completed" && item.objectiveId && onOpenObjectiveDetail ? (() => {
                              const hasDeliverables =
                                (item.mergedPrCount ?? 0) > 0
                                || (item.openPrCount ?? 0) > 0
                                || (item.evidenceCount ?? 0) > 0;
                              const hasOnlyFollowups = !hasDeliverables && (item.openFollowupCount ?? 0) > 0;
                              const detailSection = hasOnlyFollowups ? "followup" : "evidence";
                              const detailIntent = hasOnlyFollowups ? "followup" : "results";
                              return (
                                <button
                                  type="button"
                                  className="the-world-btn is-active"
                                  data-mailbox-item-detail={item.objectiveId}
                                  data-world-detail-opener={`mailbox:${item.key}`}
                                  aria-label={t(
                                    hasOnlyFollowups
                                      ? "theWorld.mailbox.openItemFollowupAria"
                                      : "theWorld.mailbox.openItemResultAria",
                                    { title: item.title },
                                  )}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (unread) markMailboxRead([item.key]);
                                    onOpenObjectiveDetail({
                                      objectiveId: item.objectiveId!,
                                      commodoreId: item.commodoreId ?? null,
                                      section: detailSection,
                                      intent: detailIntent,
                                      openerKey: `mailbox:${item.key}`,
                                      fallbackSelector: ".the-world-mailbox-modal [data-world-modal-close]",
                                      returnToWorld: true,
                                    });
                                  }}
                                >
                                  <WorldIcon name={hasOnlyFollowups ? "sparkle" : "inspect"} size={12} tone="amber" />
                                  <span>
                                    {t(
                                      hasOnlyFollowups
                                        ? "theWorld.mailbox.openItemFollowupBtn"
                                        : "theWorld.mailbox.openItemResultBtn",
                                    )}
                                  </span>
                                </button>
                              );
                            })() : item.kind === "completed" && onOpenTrophyHall ? (
                              <button
                                type="button"
                                className="the-world-btn is-active"
                                data-mailbox-item-trophy={item.commodoreId ?? ""}
                                aria-label={t("theWorld.mailbox.openItemTrophyAria", { title: item.title })}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unread) markMailboxRead([item.key]);
                                  playDistrictSelect();
                                  onClose();
                                  onOpenTrophyHall(item.commodoreId ?? null, null);
                                }}
                              >
                                <WorldIcon name="trophy" size={12} tone="brass" />
                                <span>{t("theWorld.deliverables.openTrophyHallShort")}</span>
                              </button>
                            ) : null}
                            {village && onWarpToVillage ? (
                              <button
                                type="button"
                                className="the-world-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unread) markMailboxRead([item.key]);
                                  playDistrictSelect();
                                  onClose();
                                  onWarpToVillage(village);
                                }}
                              >
                                <WorldIcon name="compass" size={12} tone="cerulean" />
                                <span>{unread ? warpUnreadBtnLabel : warpBtnLabel}</span>
                              </button>
                            ) : null}
                            {item.actorId && onOpenDialogue ? (
                              <button
                                type="button"
                                className="the-world-btn"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (unread) markMailboxRead([item.key]);
                                  playDistrictSelect();
                                  onClose();
                                  onOpenDialogue(item.actorId!);
                                }}
                              >
                                <WorldIcon name="chat" size={12} tone="amber" />
                                  <span>{talkBtnLabel}</span>
                                </button>
                              ) : null}
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </>
            )}
          </div>
        </section>
      </div>
    );
  });

function RegionInvitation({ invitation, locale, unread, visit }: {
  invitation: CollectionInvitation;
  locale: ConsoleLocale | undefined;
  unread: boolean;
  visit: (region: WorldRegionSite) => void;
}) {
  const t = getWorldT(locale);
  const site = WORLD_REGION_SITES.find(s => s.id === invitation.region)!;
  const place = t(`theWorld.region.${site.id}`);
  const set = pickActivityText(invitation.from, locale);
  const read = () => markMailboxRead([invitation.key]);
  return (
    <article className={`the-world-mailbox-item${unread ? " is-unread" : ""}`} data-mailbox-item-key={invitation.key}
      data-mailbox-unread={unread} onClick={unread ? read : undefined}>
      <div className="the-world-mailbox-item-main">
        <div className="the-world-mailbox-item-head">
          {unread && <span className="the-world-mailbox-unread-dot" aria-hidden="true" />}
          <WorldIcon name="mail" size={19} tone="amber" />
          <span className="the-world-mailbox-item-title">
            {locale === "en" ? `An invitation from ${place}` : `${place}에서 온 초대장`}
          </span>
        </div>
        <p className="the-world-mailbox-item-summary">
          {locale === "en"
            ? `You completed the ${set} set! Come visit us in ${place}.`
            : `‘${set}’ 세트를 완성하셨군요! ${place}에서 기다릴게요.`}
        </p>
      </div>
      <div className="the-world-mailbox-item-actions">
        {unread && <button type="button" className="the-world-btn" onClick={event => {
          event.stopPropagation();
          read();
        }}>{t("theWorld.mailbox.markRead")}</button>}
        <button type="button" className="the-world-btn is-active" onClick={event => {
          event.stopPropagation();
          if (unread) read();
          visit(site);
        }}>
          <WorldIcon name="compass" size={14} tone="teal" />
          {t("theWorld.collection.visit", { place })}
        </button>
      </div>
    </article>
  );
}
