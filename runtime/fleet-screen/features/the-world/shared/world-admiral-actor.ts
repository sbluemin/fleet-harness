import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { isWorldAdmiralHat, type MongleState } from "@fleet-console/protocol/features/workspace/shared/avatars";
import { isIdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";

import type { WorldAdmiralStyle } from "./world-types.js";

export const DEFAULT_WORLD_ADMIRAL_STYLE: WorldAdmiralStyle = {
  tone: "amber", hat: "admiral", cape: "starlight", trail: "stardust",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseStyle(raw: unknown, fallback = DEFAULT_WORLD_ADMIRAL_STYLE): WorldAdmiralStyle {
  if (!isRecord(raw)) return fallback;
  const { tone, hat, cape, trail } = raw;
  return {
    tone: isIdentityTone(tone) ? tone : fallback.tone,
    hat: isWorldAdmiralHat(hat) ? hat : fallback.hat,
    cape: cape === "starlight" || cape === "hero" || cape === "forest" || cape === "aurora" || cape === "none"
      ? cape : fallback.cape,
    trail: trail === "stardust" || trail === "sakura" || trail === "rainbow" || trail === "none"
      ? trail : fallback.trail,
  };
}

interface DelegatedQuestions {
  readonly commodoreId: string;
  readonly count: number;
}

export interface WorldAdmiralSnapshot {
  readonly star: AdmiralStarState;
  readonly style: WorldAdmiralStyle;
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

/** 상태 조회보다 늦게 도착한 소켓 변경만 기록한다. */
export interface WorldAdmiralChanges {
  star?: AdmiralStarState;
  style?: WorldAdmiralStyle;
  fullState: boolean;
  readonly questions: Map<string, DelegatedQuestions | null>;
}

export function readWorldAdmiralSnapshot(raw?: unknown, changes?: WorldAdmiralChanges): WorldAdmiralSnapshot {
  const state = isRecord(raw) ? raw : {};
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
    style: changes?.style ?? parseStyle(state.style),
    questions,
  };
}

/** 대화 내용은 보관하지 않고 캐릭터와 질문 표시에 필요한 정보만 반영한다. */
export function applyWorldAdmiralEvent(
  current: WorldAdmiralSnapshot,
  event: unknown,
  changes?: WorldAdmiralChanges,
): WorldAdmiralSnapshot {
  if (!isRecord(event)) return current;
  switch (event.op) {
    case "state":
      if (!isRecord(event.state)) return current;
      if (changes) changes.fullState = true;
      return readWorldAdmiralSnapshot(event.state);
    case "style": {
      const style = parseStyle(event.style, current.style);
      if (changes) changes.style = style;
      return { ...current, style };
    }
    case "delegation":
    case "run":
    case "tasks":
    case "activity":
    case "cleared": {
      const star = parseStar(event.star, current.star);
      if (changes && isRecord(event.star)) changes.star = star;
      const row = event.delegation;
      if (event.op === "delegation" && isRecord(row) && typeof row.id === "string") {
        const questions = new Map(current.questions);
        updateQuestions(questions, row);
        changes?.questions.set(row.id, questions.get(row.id) ?? null);
        return { ...current, star, questions };
      }
      return current.star === star ? current : { ...current, star };
    }
    default:
      return current;
  }
}

const STAR_STATES: Record<AdmiralStarState, MongleState> = {
  idle: "idle", working: "running", complete: "done", attention: "decision",
};

export function projectWorldAdmiralActor(snapshot: WorldAdmiralSnapshot) {
  let count = 0;
  for (const item of snapshot.questions.values()) count += item.count;
  const star = count > 0 ? "attention" : snapshot.star;
  return {
    role: "admiral",
    actorKind: "admiral",
    baseId: 0,
    shape: "egg",
    quaker: null,
    tone: snapshot.style.tone,
    hat: snapshot.style.hat,
    admiralStyle: snapshot.style,
    admiralStarState: star,
    state: STAR_STATES[star],
    activity: null,
    workStep: null,
    askCount: star === "attention" ? Math.max(1, count) : 0,
    needsAttention: star === "attention",
  } as const;
}
