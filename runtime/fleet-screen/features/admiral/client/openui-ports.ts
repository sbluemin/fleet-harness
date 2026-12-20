import { useMemo } from "react";
import type {
  AdmiralCommodoreObjectiveSummary,
  AdmiralCommodoreSummary,
  AdmiralDelegation,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import type {
  OpenUIOpenPort,
  OpenUIOpenTarget,
  OpenUIResolvedEntity,
} from "../../execution/shared/chat-renderer.js";
import { getState } from "../../../core/client/src/integration/store.js";
import { useConsoleState } from "../../../core/client/src/hooks/use-store.js";
import { useAvatarToneOf } from "../../workspace/client/avatar-accent.js";
import { openCommodoreConversation } from "../../commodore/client/commodore-conversation-nav.js";
import { readCommodoreList, useCommodoreList } from "../../commodore/client/commodore-list.js";
import { findAnyObjective, findFinishedObjective } from "../../objectives/client/objectives-state.js";
import { openObjectiveDetail } from "../../objectives/client/unified-detail-nav.js";
import { readAdmiralSnapshot, useAdmiralSnapshot } from "./admiral-state.js";
import type { AdmiralLanguage } from "./i18n.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanLabel(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UUID_RE.test(trimmed) ? trimmed : null;
}

export interface NormalizedDelegationObjective {
  readonly objectiveId: string;
  readonly title: string | null;
  readonly status?: "open" | "done" | "archived";
  readonly missionsDone?: number;
  readonly missionsTotal?: number;
  readonly updatedAt?: number;
}

/** 위임에 연결된 목표 전체를 정규화한다(신규 `objectives[]` 우선, 구버전 `objectiveId` 폴백). */
export function delegationObjectives(
  delegation: Pick<AdmiralDelegation, "objectives" | "objectiveId" | "objectiveTitle">,
): readonly NormalizedDelegationObjective[] {
  const out: NormalizedDelegationObjective[] = [];
  const seen = new Set<string>();
  if (Array.isArray(delegation.objectives)) {
    for (const item of delegation.objectives) {
      if (!item?.objectiveId || seen.has(item.objectiveId)) continue;
      seen.add(item.objectiveId);
      out.push({
        objectiveId: item.objectiveId,
        title: cleanLabel(item.title),
        status: item.status,
        missionsDone: item.missionsDone,
        missionsTotal: item.missionsTotal,
        updatedAt: item.updatedAt,
      });
    }
  }
  if (delegation.objectiveId && !seen.has(delegation.objectiveId)) {
    seen.add(delegation.objectiveId);
    out.unshift({
      objectiveId: delegation.objectiveId,
      title: cleanLabel(delegation.objectiveTitle),
    });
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

export interface AdmiralOpenUIPortOverrides {
  readonly openObjective?: (objectiveId: string, commodoreId?: string) => void;
  readonly openCommodore?: (commodoreId: string) => void;
}

/**
 * 제독 대화의 OpenUI·인라인 링크 열기 포트.
 * 제독이 관할하는 실제 사령관(`commodore:<uuid>`)과 목표(`objective:<uuid>`)만 허용하고
 * 라이브 이름·상태·아바타 톤을 해석한다. 단일 목표 표면이 아니므로 `mission:N`은 받지 않는다.
 */
export function useAdmiralOpenUIPort(
  language: AdmiralLanguage,
  overrides?: AdmiralOpenUIPortOverrides,
): OpenUIOpenPort {
  const admiralSnap = useAdmiralSnapshot();
  const commodores = useCommodoreList();
  const consoleState = useConsoleState();
  const toneOf = useAvatarToneOf();
  const openObjective = overrides?.openObjective;
  const openCommodore = overrides?.openCommodore;

  return useMemo(() => {
    const ko = language === "ko";

    const accepts = (target: OpenUIOpenTarget): boolean => {
      if (target.kind === "commodore") {
        const listHit = readCommodoreList().some((item) => item.commodoreId === target.id);
        if (listHit) return true;
        const admiralState = readAdmiralSnapshot().state;
        return Boolean(admiralState?.commodores.some((item) => item.commodoreId === target.id));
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

        return {
          title,
          subtitle,
          ...(badge ? { badge } : {}),
          ...(badgeTone ? { badgeTone } : {}),
          avatarTone: toneOf(commodoreAvatarKey(target.id)),
        };
      }

      if (target.kind === "objective") {
        const lookup = resolveObjectiveLookup(target.id);
        if (!lookup) return null;

        const defaultTitle = ko ? "목표" : "Objective";
        const title = lookup.title ?? defaultTitle;
        const live = lookup.liveObjective;
        const summary = lookup.summary;

        const liveMissions = live && Array.isArray(live.missions) ? live.missions : null;
        const missionsTotal = liveMissions ? liveMissions.length : (summary?.missionsTotal ?? 0);
        const missionsDone = liveMissions
          ? liveMissions.filter((m) => Boolean(m.done)).length
          : (summary?.missionsDone ?? 0);

        const parts: string[] = [];
        if (lookup.commodoreLabel) parts.push(lookup.commodoreLabel);
        if (missionsTotal > 0) {
          parts.push(ko ? `임무 ${missionsDone}/${missionsTotal}` : `${missionsDone}/${missionsTotal} missions`);
        } else if (parts.length === 0 && title !== defaultTitle) {
          parts.push(defaultTitle);
        }
        const subtitle = parts.join(" · ");

        let badge: string | undefined;
        let badgeTone: OpenUIResolvedEntity["badgeTone"];
        if (live) {
          const hasOpenHold = Array.isArray(live.personHolds) && live.personHolds.some((hold) => hold.settled === null);
          if (live.done) {
            badge = ko ? "완료" : "Done";
            badgeTone = "good";
          } else if (live.awaitingReview) {
            badge = ko ? "검토 대기" : "Review";
            badgeTone = "wait";
          } else if (live.awaitingHandoff) {
            badge = ko ? "인계 대기" : "Handoff";
            badgeTone = "wait";
          } else if (hasOpenHold) {
            badge = ko ? "확인 대기" : "Waiting";
            badgeTone = "wait";
          } else if (live.stoppedAt !== null) {
            badge = ko ? "중지됨" : "Stopped";
          } else if (live.planning) {
            badge = ko ? "구상 중" : "Planning";
            badgeTone = "warn";
          } else if (live.commenced) {
            badge = ko ? "진행 중" : "Running";
            badgeTone = "warn";
          }
        } else if (summary) {
          if (summary.status === "done") {
            badge = ko ? "완료" : "Done";
            badgeTone = "good";
          } else if (summary.status === "archived") {
            badge = ko ? "보관됨" : "Archived";
          } else {
            badge = ko ? "진행 중" : "Running";
            badgeTone = "warn";
          }
        }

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
        if (target.kind === "objective") {
          const lookup = resolveObjectiveLookup(target.id);
          if (openObjective) {
            openObjective(target.id, lookup?.commodoreId);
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
    admiralSnap.state?.commodores,
    admiralSnap.state?.delegations,
    commodores,
    consoleState.objectiveRecords,
    toneOf,
  ]);
}
