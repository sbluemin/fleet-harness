import { objectiveProgress } from "@fleet-console/protocol/features/objectives/shared/types";
import type { ExecutionMode } from "@fleet-console/protocol/features/objectives/shared/types";
import { createElement, useMemo } from "react";
import type {
  AdmiralCommodoreObjectiveSummary,
  AdmiralCommodoreSummary,
  AdmiralDelegation,
  AdmiralTaskforceSummary,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type {
  OpenUIOpenPort,
  OpenUIOpenTarget,
  OpenUIResolvedEntity,
} from "../../execution/shared/chat-renderer.js";
import type { OpenUIEntityAvatarRenderer } from "@fleet-console/markdown/openui";
import { getState } from "../../../core/client/src/integration/store.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { useAvatarToneOf } from "../../workspace/client/avatar-accent.js";
import { renderOpenUIEntityAvatar } from "../../execution/client/agent/openui-boundary.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { readCommodoreList, useCommodoreList } from "../../commodore/client/commodore-list.js";
import { readTaskforces, useTaskforces } from "../../commodore/client/taskforce/state.js";
import { openTaskforce, TaskforceStack } from "../../commodore/client/taskforce/taskforce.js";
import { findAnyObjective, findFinishedObjective } from "../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { readAdmiralSnapshot, useAdmiralSnapshot } from "./admiral-state.js";
import { liveObjectiveEntityState, objectiveEntityBadge } from "../../objectives/client/objective-status-chip.js";
import type { AdmiralNavigationOverrides } from "./admiral-nav-context.js";
import type { AdmiralLanguage } from "./i18n.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanLabel(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UUID_RE.test(trimmed) ? trimmed : null;
}

export interface NormalizedDelegationObjective {
  readonly executionMode?: ExecutionMode | undefined;
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly title: string | null;
  readonly status?: "open" | "done" | "archived";
  readonly archived?: boolean;
  readonly missionsDone?: number;
  readonly missionsTotal?: number;
  readonly updatedAt?: number;
}

/** 위임에 명시적으로 연결된 목표만 한 번씩 표시한다. */
/** 대체한 후속 위임이 retryOf 사슬로 이 위임을 다시 맡았으면 재시도 성공, 아니면 대체됨이다. */
export function delegationRecoveryStatus(
  delegation: Pick<AdmiralDelegation, "id" | "recoveredBy">,
  lookup: (id: string) => Pick<AdmiralDelegation, "retryOf"> | undefined,
): "recovered" | "superseded" | null {
  if (!delegation.recoveredBy) return null;
  const seen = new Set<string>();
  let cursor = lookup(delegation.recoveredBy)?.retryOf;
  while (cursor && !seen.has(cursor)) {
    if (cursor === delegation.id) return "recovered";
    seen.add(cursor);
    cursor = lookup(cursor)?.retryOf;
  }
  return "superseded";
}

export function delegationObjectives(
  delegation: Pick<AdmiralDelegation, "objectives" | "objectiveId" | "objectiveTitle" | "objectiveExecutionMode">,
): readonly NormalizedDelegationObjective[] {
  const out: NormalizedDelegationObjective[] = [];
  const seen = new Set<string>();
  if (Array.isArray(delegation.objectives)) {
    for (const item of delegation.objectives) {
      if (!item?.objectiveId || seen.has(item.objectiveId)) continue;
      seen.add(item.objectiveId);
      out.push({
        objectiveId: item.objectiveId,
        ...(item.commodoreId ? { commodoreId: item.commodoreId } : {}),
        executionMode: item.executionMode,
        title: cleanLabel(item.title),
        status: item.status,
        ...(item.archived ? { archived: true } : {}),
        missionsDone: item.missionsDone,
        missionsTotal: item.missionsTotal,
        updatedAt: item.updatedAt,
      });
    }
  }
  if (!out.length && delegation.objectiveId) {
    out.push({ objectiveId: delegation.objectiveId, title: cleanLabel(delegation.objectiveTitle), executionMode: delegation.objectiveExecutionMode });
  }
  return out;
}

interface ObjectiveLookup {
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly commodoreLabel?: string | null;
  readonly title?: string | null;
  readonly summary?: AdmiralCommodoreObjectiveSummary;
  readonly liveObjective?: ReturnType<typeof findAnyObjective>;
}

function findAdmiralCommodore(
  commodoreId: string,
  commodores: readonly AdmiralCommodoreSummary[] | undefined,
): AdmiralCommodoreSummary | undefined {
  return commodores?.find((item) => item.commodoreId === commodoreId);
}

function resolveObjectiveLookup(objectiveId: string): ObjectiveLookup | null {
  const state = readAdmiralSnapshot().state;
  const liveObjective = findAnyObjective(objectiveId) ?? findFinishedObjective(objectiveId);
  const record = getState().objectiveRecords.find((candidate) => candidate.id === objectiveId);

  let summary: AdmiralCommodoreObjectiveSummary | undefined;
  let commodoreId: string | undefined = liveObjective?.commodoreId ?? record?.commodoreId;
  let commodoreLabel: string | null | undefined;
  let fallbackTitle: string | null | undefined;

  if (state?.commodores) {
    for (const commodore of state.commodores) {
      const match = commodore.objectives.find((item) => item.objectiveId === objectiveId);
      if (match) {
        summary = match;
        commodoreId ??= commodore.commodoreId;
        commodoreLabel ??= cleanLabel(commodore.alias) ?? cleanLabel(commodore.label);
        fallbackTitle ??= cleanLabel(match.title);
        break;
      }
    }
  }

  if (state?.delegations) {
    for (const delegation of state.delegations) {
      const match = delegationObjectives(delegation).find((item) => item.objectiveId === objectiveId);
      if (match) {
        if (!summary && match.status !== undefined && match.missionsDone !== undefined && match.missionsTotal !== undefined) {
          summary = {
            objectiveId: match.objectiveId,
            title: match.title ?? "",
            status: match.status,
            ...(match.archived ? { archived: true } : {}),
            missionsDone: match.missionsDone,
            missionsTotal: match.missionsTotal,
            updatedAt: match.updatedAt ?? delegation.updatedAt,
          };
        }
        commodoreId ??= delegation.commodoreId;
        commodoreLabel ??= cleanLabel(delegation.commodoreAlias);
        fallbackTitle ??= match.title;
        break;
      }
    }
  }

  if (!liveObjective && !record && !summary && !fallbackTitle && !commodoreId) {
    return null;
  }

  if (commodoreId && !commodoreLabel) {
    const listRow = readCommodoreList().find((item) => item.commodoreId === commodoreId);
    const admiralRow = findAdmiralCommodore(commodoreId, state?.commodores);
    commodoreLabel = cleanLabel(listRow?.alias)
      ?? cleanLabel(admiralRow?.alias)
      ?? cleanLabel(listRow?.label)
      ?? cleanLabel(admiralRow?.label);
  }

  return {
    objectiveId,
    ...(commodoreId ? { commodoreId } : {}),
    ...(commodoreLabel ? { commodoreLabel } : {}),
    title: cleanLabel(liveObjective?.title) ?? fallbackTitle ?? cleanLabel(record?.title) ?? null,
    ...(summary ? { summary } : {}),
    ...(liveObjective ? { liveObjective } : {}),
  };
}

function findAdmiralTaskforce(
  taskforceId: string,
  taskforces: readonly AdmiralTaskforceSummary[] | undefined,
): AdmiralTaskforceSummary | undefined {
  return taskforces?.find((item) => item.taskforceId === taskforceId);
}

/** 제독 OpenUI 엔티티 아바타 렌더러 — `taskforce:<uuid>`에 실제 성원 스택 아바타를 그린다. */
export const renderAdmiralOpenUIEntityAvatar: OpenUIEntityAvatarRenderer = (target, resolved) => {
  if (target.kind === "taskforce") {
    const live = readTaskforces().find((item) => item.id === target.id);
    const admiralRow = findAdmiralTaskforce(target.id, readAdmiralSnapshot().state?.taskforces);
    const memberIds = live?.members ?? admiralRow?.members.map((m) => m.commodoreId) ?? [];
    if (memberIds.length > 0) {
      return createElement(TaskforceStack, { members: memberIds, size: 32 });
    }
    return null;
  }
  return renderOpenUIEntityAvatar(target, resolved);
};

/**
 * 제독 대화와 활동 보고의 OpenUI·인라인 링크 열기 포트.
 * 제독이 관할하는 실제 사령관(`commodore:<uuid>`), 태스크포스(`taskforce:<uuid>`), 목표(`objective:<uuid>`)만 허용하고
 * 라이브 이름·상태·아바타 톤을 해석한다. 단일 목표 표면이 아니므로 `mission:N`은 받지 않는다.
 */
export function useAdmiralOpenUIPort(
  language: AdmiralLanguage,
  overrides: AdmiralNavigationOverrides | null,
): OpenUIOpenPort {
  const admiralSnap = useAdmiralSnapshot();
  const commodores = useCommodoreList();
  const taskforces = useTaskforces();
  const consoleState = useConsoleState();
  const toneOf = useAvatarToneOf();
  const openObjective = overrides?.openObjective;
  const openCommodore = overrides?.openCommodore;
  const openTaskforceOverride = overrides?.openTaskforce;

  return useMemo(() => {
    const ko = language === "ko";

    const accepts = (target: OpenUIOpenTarget): boolean => {
      if (target.kind === "commodore") {
        const listHit = readCommodoreList().some((item) => item.commodoreId === target.id);
        if (listHit) return true;
        const admiralState = readAdmiralSnapshot().state;
        return Boolean(admiralState?.commodores.some((item) => item.commodoreId === target.id));
      }
      if (target.kind === "taskforce") {
        if (readTaskforces().some((item) => item.id === target.id)) return true;
        return Boolean(readAdmiralSnapshot().state?.taskforces?.some((item) => item.taskforceId === target.id));
      }
      if (target.kind === "objective") {
        return resolveObjectiveLookup(target.id) !== null;
      }
      return false;
    };

    const resolve = (target: OpenUIOpenTarget): OpenUIResolvedEntity | null => {
      if (target.kind === "commodore") {
        const listRow = readCommodoreList().find((item) => item.commodoreId === target.id);
        const admiralRow = findAdmiralCommodore(target.id, readAdmiralSnapshot().state?.commodores);
        if (!listRow && !admiralRow) return null;

        const theaters = Array.isArray(listRow?.theaters) && listRow.theaters.length > 0
          ? listRow.theaters
          : Array.isArray(admiralRow?.theaters)
            ? admiralRow.theaters
            : [];
        const theaterLabels = [...new Set(
          theaters.map((item) => cleanLabel(item?.label)).filter((label): label is string => label !== null),
        )];
        const defaultTitle = ko ? "사령관" : "Commodore";
        const alias = cleanLabel(listRow?.alias) ?? cleanLabel(admiralRow?.alias);
        const title = alias
          ?? theaterLabels[0]
          ?? cleanLabel(listRow?.label)
          ?? cleanLabel(admiralRow?.label)
          ?? defaultTitle;

        let subtitle: string;
        if (theaterLabels.length > 0) {
          const shownTheaters = alias ? theaterLabels : theaterLabels.filter((label) => label !== title);
          if (shownTheaters.length > 0) {
            const head = shownTheaters.slice(0, 2).join(" · ");
            const listText = shownTheaters.length > 2 ? `${head} +${shownTheaters.length - 2}` : head;
            subtitle = alias ? listText : `${defaultTitle} · ${listText}`;
          } else {
            subtitle = title === defaultTitle ? "" : defaultTitle;
          }
        } else {
          subtitle = title === defaultTitle ? "" : defaultTitle;
        }

        const phase = listRow?.run?.phase ?? admiralRow?.phase;
        const openAsks = admiralRow?.openAsks ?? 0;
        const badge = phase === "error"
          ? (ko ? "오류" : "Error")
          : openAsks > 0
            ? (ko ? "확인 대기" : "Waiting")
            : phase === "turn"
              ? (ko ? "작업 중" : "Running")
              : phase === "retrying"
                ? (ko ? "재시도 중" : "Retrying")
                : theaters.length === 0
                  ? (ko ? "Theater 미연결" : "No Theater")
                  : undefined;
        const badgeTone = phase === "error"
          ? "bad" as const
          : openAsks > 0
            ? "wait" as const
            : phase === "turn" || phase === "retrying"
              ? "warn" as const
              : theaters.length === 0
                ? "warn" as const
                : undefined;

        const avatarState = phase === "error" || phase === "retrying"
          ? "error" as const
          : openAsks > 0
            ? "decision" as const
            : phase === "turn"
              ? "running" as const
              : "idle" as const;

        return {
          title,
          subtitle,
          ...(badge ? { badge } : {}),
          ...(badgeTone ? { badgeTone } : {}),
          avatarTone: toneOf(commodoreAvatarKey(target.id)),
          avatarState,
        };
      }

      if (target.kind === "taskforce") {
        const liveRow = readTaskforces().find((item) => item.id === target.id);
        const admiralRow = findAdmiralTaskforce(target.id, readAdmiralSnapshot().state?.taskforces);
        if (!liveRow && !admiralRow) return null;

        const defaultTitle = ko ? "태스크포스" : "TaskForce";
        const title = cleanLabel(liveRow?.name) ?? cleanLabel(admiralRow?.name) ?? defaultTitle;
        const memberNames = admiralRow?.members.length
          ? admiralRow.members.map((m) => cleanLabel(m.label)).filter((label): label is string => label !== null)
          : (liveRow?.members ?? []).map((memberId) => {
              const row = readCommodoreList().find((item) => item.commodoreId === memberId);
              return cleanLabel(row?.alias) ?? cleanLabel(row?.label);
            }).filter((label): label is string => label !== null);
        const subtitle = memberNames.length > 0
          ? memberNames.slice(0, 3).join(" · ") + (memberNames.length > 3 ? ` +${memberNames.length - 3}` : "")
          : defaultTitle;

        const openAsks = admiralRow?.openAsks ?? 0;
        const chainPaused = liveRow?.chainPaused ?? admiralRow?.chainPaused ?? false;
        const judgingCount = liveRow?.judging.length ?? admiralRow?.judgingCount ?? 0;
        const badge = openAsks > 0
          ? (ko ? "확인 대기" : "Waiting")
          : chainPaused
            ? (ko ? "일시정지" : "Paused")
            : judgingCount > 0
              ? (ko ? "논의 중" : "Discussing")
              : undefined;
        const badgeTone = openAsks > 0 || chainPaused
          ? "wait" as const
          : judgingCount > 0
            ? "warn" as const
            : undefined;

        return {
          title,
          subtitle,
          ...(badge ? { badge } : {}),
          ...(badgeTone ? { badgeTone } : {}),
        };
      }

      if (target.kind === "objective") {
        const lookup = resolveObjectiveLookup(target.id);
        if (!lookup) return null;

        const defaultTitle = ko ? "목표" : "Objective";
        const title = lookup.title ?? defaultTitle;
        const live = lookup.liveObjective;
        const summary = lookup.summary;

        const { done: missionsDone, total: missionsTotal } = live && Array.isArray(live.missions) ? objectiveProgress(live)
          : { done: summary?.missionsDone ?? 0, total: summary?.missionsTotal ?? 0 };
        const countWord = (live?.executionMode ?? summary?.executionMode) === "voyage" ? (ko ? "기준" : "criteria") : ko ? "임무" : "missions";

        const parts: string[] = [];
        if (lookup.commodoreLabel) parts.push(lookup.commodoreLabel);
        if (missionsTotal > 0) {
          parts.push(ko ? `${countWord} ${missionsDone}/${missionsTotal}` : `${missionsDone}/${missionsTotal} ${countWord}`);
        } else if (parts.length === 0 && title !== defaultTitle) {
          parts.push(defaultTitle);
        }
        const subtitle = parts.join(" · ");

        // 라이브·끝난 목표가 있으면 그 보관 여부와 작업 상태를, 없으면 제독 요약을 읽는다. 보관 우선은 해석기가 정한다.
        const { badge, badgeTone } = live
          ? objectiveEntityBadge(live, liveObjectiveEntityState(live), language)
          : summary
            ? objectiveEntityBadge(
              { archived: summary.archived || summary.status === "archived" },
              summary.status === "done" ? "done" : "running",
              language,
            )
            : {};

        return {
          title,
          subtitle,
          ...(badge ? { badge } : {}),
          ...(badgeTone ? { badgeTone } : {}),
        };
      }

      return null;
    };

    return {
      accepts,
      resolve,
      open: (target) => {
        if (!accepts(target)) return;
        if (target.kind === "commodore") {
          if (openCommodore) openCommodore(target.id);
          else openCommodoreConversation(target.id);
          return;
        }
        if (target.kind === "taskforce") {
          if (openTaskforceOverride) openTaskforceOverride(target.id);
          else openTaskforce(target.id);
          return;
        }
        if (target.kind === "objective") {
          const lookup = resolveObjectiveLookup(target.id);
          if (openObjective) {
            openObjective(target.id, lookup?.commodoreId ?? null);
          } else {
            openObjectiveDetail({
              objectiveId: target.id,
              ...(lookup?.commodoreId ? { commodoreId: lookup.commodoreId } : {}),
            });
          }
        }
      },
    };
  }, [
    language,
    openObjective,
    openCommodore,
    openTaskforceOverride,
    admiralSnap.state?.commodores,
    admiralSnap.state?.taskforces,
    admiralSnap.state?.delegations,
    commodores,
    taskforces,
    consoleState.objectiveRecords,
    toneOf,
  ]);
}
