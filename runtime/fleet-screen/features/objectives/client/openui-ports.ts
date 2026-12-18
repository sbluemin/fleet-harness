import { openObjectiveDetail } from "./unified-detail-nav.js";
import type { OpenUIOpenPort, OpenUIOpenTarget, OpenUIResolvedEntity } from "../../execution/shared/chat-renderer.js";
import { missionTitle, type Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { goToObjective } from "./fresh-conversation.js";
import { findAnyObjective, findFinishedObjective, viewedCommodoreId } from "./objectives-state.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanLabel(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UUID_RE.test(trimmed) ? trimmed : null;
}

/** 기록 토큰과 같은 착지 — 완료로 보관된 목표는 읽어 둔 끝난 목표에서 완료를 읽는다. */
function openListedObjective(theaterId: string, objectiveId: string): void {
  const live = findAnyObjective(objectiveId);
  goToObjective(objectiveId, theaterId, !!(live ?? findFinishedObjective(objectiveId))?.done);
}

const isKoreanLocale = () => typeof document !== "undefined" && /^ko\b/i.test(document.documentElement.lang);

/** 목표가 하나로 정해진 표면에서만 mission:N을 해석한다. 사령관 대화의 포트는 Console 의 commodore 기능이 따로 둔다. */
export function objectiveOpenUIPort(theaterId: string, objective?: Objective, openObjective?: (id: string) => void): OpenUIOpenPort {
  const resolveParent = () => (objective ? findAnyObjective(objective.id) ?? objective : undefined);
  const mission = (number: number) => resolveParent()?.missions[number - 1];
  const resolveObjective = (id: string) => findAnyObjective(id) ?? findFinishedObjective(id);
  const accepts = (target: OpenUIOpenTarget) => {
    if (target.kind === "objective") {
      const ownerId = objective?.commodoreId ?? viewedCommodoreId();
      return Boolean(ownerId) && resolveObjective(target.id)?.commodoreId === ownerId;
    }
    return target.kind === "mission" && !!mission(target.number);
  };
  const resolve = (target: OpenUIOpenTarget): OpenUIResolvedEntity | null => {
    const ko = isKoreanLocale();
    if (target.kind === "objective") {
      const obj = resolveObjective(target.id);
      if (!obj) return null;
      const defaultTitle = ko ? "목표" : "Objective";
      const title = cleanLabel(obj.title) ?? defaultTitle;
      const missions = Array.isArray(obj.missions) ? obj.missions : [];
      const doneCount = missions.filter((m) => Boolean(m.done)).length;
      const subtitle = missions.length > 0
        ? (ko ? `목표 · 임무 ${doneCount}/${missions.length}` : `Objective · ${doneCount}/${missions.length} missions`)
        : (title === defaultTitle ? "" : defaultTitle);
      const hasOpenHold = Array.isArray(obj.personHolds) && obj.personHolds.some((hold) => hold.settled === null);
      const badge = obj.done
        ? (ko ? "완료" : "Done")
        : obj.awaitingReview
          ? (ko ? "검토 대기" : "Review")
          : obj.awaitingHandoff
            ? (ko ? "인계 대기" : "Handoff")
            : hasOpenHold
              ? (ko ? "확인 대기" : "Waiting")
              : obj.stoppedAt !== null
                ? (ko ? "중지됨" : "Stopped")
                : obj.planning
                  ? (ko ? "구상 중" : "Planning")
                  : obj.commenced
                    ? (ko ? "진행 중" : "Running")
                    : undefined;
      const badgeTone = obj.done
        ? "good" as const
        : obj.awaitingReview || obj.awaitingHandoff || hasOpenHold
          ? "wait" as const
          : obj.stoppedAt === null && (obj.planning || obj.commenced)
            ? "warn" as const
            : undefined;
      return {
        title,
        subtitle,
        ...(badge ? { badge } : {}),
        ...(badgeTone ? { badgeTone } : {}),
      };
    }
    if (target.kind === "mission") {
      const parent = resolveParent();
      const found = parent?.missions[target.number - 1];
      if (!found) return null;
      const baseSubtitle = ko ? `임무 #${target.number}` : `Mission #${target.number}`;
      const title = cleanLabel(missionTitle(found)) ?? baseSubtitle;
      const assigned = Boolean(found.member && found.member.trim().length > 0);
      const memberRecord = assigned && Array.isArray(parent?.members)
        ? parent.members.find((item) => item.id === found.member || item.role === found.member)
        : undefined;
      const memberLabel = cleanLabel(memberRecord?.role) ?? cleanLabel(found.member);
      const subtitle = memberLabel ? `${baseSubtitle} · ${memberLabel}` : (title === baseSubtitle ? "" : baseSubtitle);
      const prereqs = Array.isArray(found.prerequisites) ? found.prerequisites : [];
      const waitingOnPrereq = !found.done && prereqs.length > 0
        && prereqs.some((id) => parent?.missions.some((m) => m.id === id && !m.done));
      const badge = found.done
        ? (ko ? "완료" : "Done")
        : waitingOnPrereq
          ? (ko ? "대기 중" : "Waiting")
          : assigned
            ? (ko ? "진행 중" : "Running")
            : (ko ? "대기" : "Queued");
      const badgeTone = found.done
        ? "good" as const
        : waitingOnPrereq
          ? "wait" as const
          : assigned
            ? "warn" as const
            : undefined;
      return {
        title,
        subtitle,
        badge,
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
      if (target.kind === "objective") { if (openObjective) openObjective(target.id); else openListedObjective(theaterId, target.id); }
      else if (target.kind === "mission" && objective) {
        const found = mission(target.number);
        if (!found) return;
        openObjectiveDetail({ objectiveId: objective.id, commodoreId: objective.commodoreId, section: "missions", missionId: found.id });
      }
    },
  };
}
