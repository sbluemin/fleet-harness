import type { WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  areAdmiralStylesEqual,
  DEFAULT_ADMIRAL_STYLE,
  sanitizeAdmiralStyle,
  type AdmiralEvent,
  type AdmiralStarState,
  type AdmiralStateView,
  type AdmiralStyle,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { MongleActivity, MongleState } from "@fleet-console/protocol/features/commodore/shared/avatars";

import { outfitAdmiralStyle } from "../../character/props/prop-outfit.js";
import { resolveAdmiralWorkKind } from "../../character/motion/admiral-work-motion.js";

export { DEFAULT_ADMIRAL_STYLE };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface DelegatedQuestions {
  readonly commodoreId: string;
  readonly count: number;
}

export interface WorldAdmiralSnapshot {
  readonly star: AdmiralStarState;
  /** 제독이 직접 일하는 중이면 지금 단계나 도구의 이름. */
  readonly step: string | null;
  readonly style: AdmiralStyle;
  readonly questions: ReadonlyMap<string, DelegatedQuestions>;
}

function updateQuestions(questions: Map<string, DelegatedQuestions>, row: unknown): void {
  if (!isRecord(row) || typeof row.id !== "string") return;
  if (row.excludedAt !== undefined || !Array.isArray(row.openAsks) || !row.openAsks.length) {
    questions.delete(row.id);
  } else if (typeof row.commodoreId === "string") {
    questions.set(row.id, { commodoreId: row.commodoreId, count: row.openAsks.length });
  }
}

function parseStar(raw: unknown, fallback: AdmiralStarState): AdmiralStarState {
  const value = isRecord(raw) ? raw.state : null;
  return value === "idle" || value === "working" || value === "complete" || value === "attention"
    ? value : fallback;
}

function parseStep(raw: unknown, fallback: string | null): string | null {
  if (!isRecord(raw)) return fallback;
  return typeof raw.step === "string" ? raw.step : null;
}

/** 상태 조회보다 늦게 도착한 소켓 변경만 기록한다. */
export interface WorldAdmiralChanges {
  star?: AdmiralStarState;
  step?: string | null;
  style?: AdmiralStyle;
  fullState: boolean;
  readonly questions: Map<string, DelegatedQuestions | null>;
}

export function readWorldAdmiralSnapshot(
  raw?: Partial<AdmiralStateView> | unknown,
  changes?: WorldAdmiralChanges,
): WorldAdmiralSnapshot {
  const state = isRecord(raw) ? raw as Partial<AdmiralStateView> : {};
  const questions = new Map<string, DelegatedQuestions>();
  if (Array.isArray(state.delegations)) {
    for (const row of state.delegations) updateQuestions(questions, row);
  }
  for (const [id, item] of changes?.questions ?? []) {
    if (item) questions.set(id, item);
    else questions.delete(id);
  }
  return {
    star: changes?.star ?? parseStar(state.star, "idle"),
    step: changes?.step !== undefined ? changes.step : parseStep(state.run, null),
    style: changes?.style ?? sanitizeAdmiralStyle(state.style, DEFAULT_ADMIRAL_STYLE),
    questions,
  };
}

/** 대화 내용은 보관하지 않고 캐릭터와 질문 표시에 필요한 정보만 반영한다. */
export function applyWorldAdmiralEvent(
  current: WorldAdmiralSnapshot,
  event: AdmiralEvent | unknown,
  changes?: WorldAdmiralChanges,
): WorldAdmiralSnapshot {
  if (!isRecord(event)) return current;
  switch (event.op) {
    case "state":
      if (!isRecord(event.state)) return current;
      if (changes) changes.fullState = true;
      return readWorldAdmiralSnapshot(event.state);
    case "style": {
      const style = sanitizeAdmiralStyle(event.style, current.style);
      if (changes) changes.style = style;
      return areAdmiralStylesEqual(current.style, style) ? current : { ...current, style };
    }
    case "delegation":
    case "run":
    case "tasks":
    case "activity":
    case "cleared": {
      const star = parseStar(event.star, current.star);
      const step = parseStep(event.run, current.step);
      if (changes && isRecord(event.star)) changes.star = star;
      if (changes && isRecord(event.run)) changes.step = step;
      const row = event.delegation;
      if (event.op === "delegation" && isRecord(row) && typeof row.id === "string") {
        const questions = new Map(current.questions);
        updateQuestions(questions, row);
        changes?.questions.set(row.id, questions.get(row.id) ?? null);
        return { ...current, star, step, questions };
      }
      return current.star === star && current.step === step ? current : { ...current, star, step };
    }
    default:
      return current;
  }
}

const STAR_STATES: Record<AdmiralStarState, MongleState> = {
  idle: "idle", working: "running", complete: "done", attention: "decision",
};

export function projectWorldAdmiralActor(snapshot: WorldAdmiralSnapshot, outfit?: WorldOutfit) {
  const style = outfitAdmiralStyle(snapshot.style, outfit);
  let count = 0;
  for (const item of snapshot.questions.values()) count += item.count;
  const star = count > 0 ? "attention" : snapshot.star;
  const activity: MongleActivity | null = star === "working" ? resolveAdmiralWorkKind(snapshot.step) : null;
  return {
    role: "admiral",
    actorKind: "admiral",
    baseId: 0,
    shape: "egg",
    quaker: null,
    tone: style.tone,
    hat: style.hat,
    admiralStyle: style,
    ...(outfit ? { outfit } : {}),
    admiralStarState: star,
    state: STAR_STATES[star],
    activity,
    workStep: null,
    askCount: star === "attention" ? Math.max(1, count) : 0,
    needsAttention: star === "attention",
  } as const;
}
