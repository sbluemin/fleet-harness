import { useMemo } from "react";
import type { OpenUIOpenPort, OpenUIOpenTarget, OpenUIResolvedEntity } from "../../execution/shared/chat-renderer.js";
import { commodoreAvatarKey } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { useAvatarToneOf } from "../../workspace/client/avatar-accent.js";
import { finishedObjectives, readTheater } from "./board.js";
import { openReferencedObjective, useCommodoreObjectiveIndex } from "./commodore-reference-input.js";
import { readCommodoreList, useCommodoreList } from "./commodore-list.js";
import { commodoreLanguage, openAsks } from "./commodore-state.js";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function cleanLabel(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && !UUID_RE.test(trimmed) ? trimmed : null;
}

/** 사령관 대화의 열기 포트 — 같은 소유자의 목표와 목록에 있는 사령관만 받고 mission:N은 받지 않는다. */
export function useCommodoreOpenUIPort(theaterId: string, openObjective?: (id: string) => void, openCommodore?: (id: string) => void): OpenUIOpenPort {
  // 목록 도착·삭제·아바타 변경 때 렌더 판정도 갱신하고, 클릭 시에는 캐시된 목록이 아닌 현재 목록을 다시 확인한다.
  const index = useCommodoreObjectiveIndex(theaterId);
  const commodores = useCommodoreList();
  const toneOf = useAvatarToneOf();
  return useMemo(() => {
    const accepts = (target: OpenUIOpenTarget) => target.kind === "commodore"
      ? !!openCommodore && readCommodoreList().some((candidate) => candidate.commodoreId === target.id)
      : target.kind === "objective" && (readTheater(theaterId).objectives.some((candidate) => candidate.id === target.id)
        || finishedObjectives(theaterId).some((candidate) => candidate.id === target.id));
    const resolve = (target: OpenUIOpenTarget): OpenUIResolvedEntity | null => {
      const ko = commodoreLanguage() === "ko";
      if (target.kind === "commodore") {
        const found = readCommodoreList().find((candidate) => candidate.commodoreId === target.id);
        if (!found) return null;
        const theaters = Array.isArray(found.theaters) ? found.theaters : [];
        const theaterLabels = [...new Set(
          theaters.map((item) => cleanLabel(item?.label)).filter((label): label is string => label !== null),
        )];
        const defaultTitle = ko ? "사령관" : "Commodore";
        const alias = cleanLabel(found.alias);
        const title = alias ?? theaterLabels[0] ?? cleanLabel(found.label) ?? defaultTitle;
        const phase = found.run?.phase;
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
        const badge = phase === "turn"
          ? (ko ? "작업 중" : "Running")
          : phase === "error"
            ? (ko ? "오류" : "Error")
            : theaters.length === 0
              ? (ko ? "Theater 미연결" : "No Theater")
              : undefined;
        const badgeTone = phase === "turn"
          ? "warn" as const
          : phase === "error"
            ? "bad" as const
            : theaters.length === 0
              ? "warn" as const
              : undefined;
        const asks = openAsks(target.id).length;
        const avatarState = phase === "error" || phase === "retrying"
          ? "error" as const
          : asks > 0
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
      if (target.kind === "objective") {
        const live = readTheater(theaterId).objectives.find((candidate) => candidate.id === target.id);
        const obj = live ?? finishedObjectives(theaterId).find((candidate) => candidate.id === target.id);
        if (!obj) return null;
        const defaultTitle = ko ? "목표" : "Objective";
        const title = cleanLabel(obj.title) ?? defaultTitle;
        const missions = Array.isArray(obj.missions) ? obj.missions : [];
        const doneCount = missions.filter((m) => Boolean(m.done)).length;
        const subtitle = missions.length > 0
          ? (ko ? `목표 · 임무 ${doneCount}/${missions.length}` : `Objective · ${doneCount}/${missions.length} missions`)
          : (title === defaultTitle ? "" : defaultTitle);
        const badge = obj.done
          ? (ko ? "완료" : "Done")
          : obj.awaitingReview
            ? (ko ? "검토 대기" : "Review")
            : obj.awaitingHandoff
              ? (ko ? "인계 대기" : "Handoff")
              : obj.waiting
                ? (ko ? "확인 대기" : "Waiting")
                : obj.running
                  ? (ko ? "진행 중" : "Running")
                  : obj.planning
                    ? (ko ? "구상 중" : "Planning")
                    : obj.stopped
                      ? (ko ? "중지됨" : "Stopped")
                      : undefined;
        const badgeTone = obj.done
          ? "good" as const
          : obj.awaitingReview || obj.awaitingHandoff || obj.waiting
            ? "wait" as const
            : obj.running || obj.planning
              ? "warn" as const
              : undefined;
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
        if (target.kind === "commodore") openCommodore?.(target.id);
        else if (target.kind === "objective") {
          if (openObjective) openObjective(target.id); else openReferencedObjective(theaterId, target.id);
        }
      },
    };
  }, [theaterId, openObjective, openCommodore, index, commodores, toneOf]);
}
