import type { ConsoleLocale } from "@fleet-console/i18n";
import type { Objective } from "@fleet-console/protocol/features/objectives/shared/types";
import { getT as getConsoleT } from "../../../core/client/src/i18n/index.js";
import type { OpenUIResolvedEntity } from "../../execution/shared/chat-renderer.js";

/**
 * 목표 상태 칩의 단일 해석기 — 사이드바·'@' 멘션·CMD+K·제독 작업 카드·태스크포스 방·플로우 보드·컴패니언·OpenUI 엔티티 카드가
 * 모두 여기서 톤과 라벨을 정한다. 보관은 작업 상태와 독립된 축이라 어떤 상태보다 먼저 「보관」으로 서고, 보관을 풀면 표면이 넘긴
 * 원래 상태 톤으로 돌아간다. 표면은 보관 여부를 따로 분기하지 않는다.
 */
export type CompactObjectiveTone = "archived" | "done" | "review" | "stalled" | "awaiting" | "running" | "unseen" | "idle";

export const COMPACT_STATUS_CHIP_KEY = {
  archived: "commanderTab.chip.archived",
  done: "commanderTab.chip.done",
  review: "commanderTab.chip.review",
  stalled: "commanderTab.chip.stalled",
  awaiting: "commanderTab.chip.awaiting",
  running: "commanderTab.chip.running",
  unseen: "commanderTab.chip.running",
  idle: "commanderTab.chip.idle",
} as const satisfies Record<CompactObjectiveTone, string>;

/** 보관 여부만 읽는다 — 라이브 목표·끝난 목표·제독 요약(`archived`) 모두 같은 모양이다. */
export interface ObjectiveArchiveState {
  readonly archived?: boolean | null;
}

/** 칩 톤 — 보관이면 「보관」, 아니면 표면이 자기 신호로 정한 원래 톤. */
export function objectiveChipTone(objective: ObjectiveArchiveState | null | undefined, own: CompactObjectiveTone): CompactObjectiveTone {
  return objective?.archived ? "archived" : own;
}

/**
 * 제독 요약처럼 작업 상태만 실린 목표의 칩 톤. 옛 스냅샷의 `status: "archived"`(끝나지 않은 채 보관)도 보관으로 읽는다.
 */
export function objectiveSummaryChipTone(summary: ObjectiveArchiveState & { readonly status?: "open" | "done" | "archived" }): CompactObjectiveTone {
  return objectiveChipTone(
    { archived: summary.archived || summary.status === "archived" },
    summary.status === "done" ? "done" : "running",
  );
}

/** 표면이 자기 문구로 상태를 적는 자리(머리말·부제) — 보관이면 칩과 같은 「보관」, 아니면 그 문구. */
export function objectiveStatusLabel(objective: ObjectiveArchiveState | null | undefined, own: string, locale: ConsoleLocale): string {
  return objective?.archived ? getConsoleT(locale)(COMPACT_STATUS_CHIP_KEY.archived) : own;
}

/** OpenUI 엔티티 카드가 읽는 목표의 작업 상태 — 보관은 여기 넣지 않고 `objectiveEntityBadge` 가 먼저 가린다. */
export type ObjectiveEntityState = "done" | "review" | "handoff" | "waiting" | "stopped" | "planning" | "running";

/** 라이브·끝난 `Objective` 의 OpenUI 작업 상태. */
export function liveObjectiveEntityState(objective: Objective): ObjectiveEntityState | undefined {
  if (objective.done) return "done";
  if (objective.awaitingReview) return "review";
  if (objective.awaitingHandoff) return "handoff";
  if (Array.isArray(objective.personHolds) && objective.personHolds.some((hold) => hold.settled === null)) return "waiting";
  if (objective.stoppedAt !== null) return "stopped";
  if (objective.planning) return "planning";
  if (objective.commenced) return "running";
  return undefined;
}

const ENTITY_BADGE: Record<Exclude<ObjectiveEntityState, "done">, { readonly ko: string; readonly en: string; readonly tone?: OpenUIResolvedEntity["badgeTone"] }> = {
  review: { ko: "검토 대기", en: "Review", tone: "wait" },
  handoff: { ko: "인계 대기", en: "Handoff", tone: "wait" },
  waiting: { ko: "확인 대기", en: "Waiting", tone: "wait" },
  stopped: { ko: "중지됨", en: "Stopped" },
  planning: { ko: "구상 중", en: "Planning", tone: "warn" },
  running: { ko: "진행 중", en: "Running", tone: "warn" },
};

/** OpenUI 엔티티 카드의 목표 배지 — 보관·완료는 칩과 같은 라벨을 쓴다. */
export function objectiveEntityBadge(
  objective: ObjectiveArchiveState | null | undefined,
  state: ObjectiveEntityState | undefined,
  locale: ConsoleLocale,
): Pick<OpenUIResolvedEntity, "badge" | "badgeTone"> {
  if (objective?.archived) return { badge: getConsoleT(locale)(COMPACT_STATUS_CHIP_KEY.archived) };
  if (state === "done") return { badge: getConsoleT(locale)(COMPACT_STATUS_CHIP_KEY.done), badgeTone: "good" };
  if (!state) return {};
  const entry = ENTITY_BADGE[state];
  return { badge: locale === "ko" ? entry.ko : entry.en, ...(entry.tone ? { badgeTone: entry.tone } : {}) };
}
