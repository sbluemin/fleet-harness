import type { AdmiralPlan, AdmiralPlanLine, AdmiralPlanShip, AdmiralTranscriptEntry } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { ADMIRAL_DECK_BRIDGE, ADMIRAL_DECK_WIDTH } from "@fleet-console/protocol/features/workspace/shared/companion-chat-placement";

export const crewIdOf = (ship: Pick<AdmiralPlanShip, "commodoreId" | "taskforceId">): string => ship.commodoreId ?? ship.taskforceId ?? "";

/** 한 진에 선 사령관 한 명과 그 진에서 맡은 일. */
export interface DeckColumn {
  readonly key: string;
  readonly crewId: string;
  readonly wave: number;
  readonly ships: readonly AdmiralPlanShip[];
  /** 앞 진에도 선다. 앞 진을 마치고 돌아와 잇는 것이라 흐리게 세운다. */
  readonly again: boolean;
}
export interface DeckWave { readonly wave: number; readonly columns: readonly DeckColumn[] }

export function deckWaves(ships: readonly AdmiralPlanShip[]): readonly DeckWave[] {
  const seen = new Set<string>();
  return [...new Set(ships.map((ship) => ship.wave))].sort((a, b) => a - b).map((wave) => {
    const byCrew = new Map<string, AdmiralPlanShip[]>();
    for (const ship of ships) {
      if (ship.wave !== wave) continue;
      const id = crewIdOf(ship);
      byCrew.set(id, [...byCrew.get(id) ?? [], ship]);
    }
    const columns = [...byCrew].map(([crewId, own]): DeckColumn => {
      const again = seen.has(crewId);
      return { key: again ? `${crewId}@${wave}` : crewId, crewId, wave, ships: own, again };
    });
    for (const { crewId } of columns) seen.add(crewId);
    return { wave, columns };
  });
}

export const heldShips = (plan: Pick<AdmiralPlan, "aside"> | null): readonly AdmiralPlanShip[] => plan?.aside.filter((ship) => ship.how !== "drop") ?? [];

const COLUMN = 108;
export const PLUS = 40;
export const HELD = 64;
/** 편성이 요구하는 갑판의 폭. */
export function deckWidth(plan: Pick<AdmiralPlan, "ships" | "aside"> | null): number {
  const waves = deckWaves(plan?.ships ?? []);
  const crew = waves.reduce((sum, { columns }) => sum + columns.length * COLUMN + 18, 0);
  return Math.max(ADMIRAL_DECK_WIDTH.min, Math.min(ADMIRAL_DECK_WIDTH.max, ADMIRAL_DECK_BRIDGE + PLUS + 28 + crew + heldShips(plan).length * HELD));
}

/** 1.374 이하의 서버는 입안에서 오간 말을 대화 기록과 사령관에게 물은 것으로 나눠 준다. 새 앱에서도 하던 이야기가 보이게 모은다. */
type OlderPlan = Omit<AdmiralPlan, "talk" | "consults"> & {
  readonly talk?: readonly AdmiralPlanLine[];
  readonly consults?: readonly { readonly id: string; readonly commodoreId: string; readonly status: string; readonly at: number; readonly approach?: string; readonly fallback?: string; readonly check?: string }[];
};

type ResultEntry = Extract<AdmiralTranscriptEntry, { readonly kind: "result" }>;
/** 마지막 말에 답하지 못하고 끝난 제독의 턴. 그 뒤에 제독이 말했거나 사람이 다시 말했으면 지난 일이다. */
export function deckFailure(plan: AdmiralPlan | null, transcript: readonly AdmiralTranscriptEntry[]): { readonly entry: ResultEntry; readonly said: string } | null {
  if (!plan) return null;
  const at = transcript.findLastIndex((entry) => entry.kind === "result" || entry.kind === "message" || (entry.kind === "text" && entry.planId === plan.id));
  const entry = transcript[at];
  if (entry?.kind !== "result" || entry.outcome !== "error") return null;
  const asked = transcript.slice(0, at).findLast((row) => row.kind === "message");
  // 입안과 무관한 대화의 실패는 그 대화에 보인다.
  return asked?.kind === "message" && asked.at >= plan.createdAt - 1_000 ? { entry, said: asked.text } : null;
}

export const isOlderPlan = (plan: AdmiralPlan): boolean => (plan as OlderPlan).talk === undefined;

export function deckTalk(plan: AdmiralPlan | null, transcript: readonly AdmiralTranscriptEntry[]): readonly AdmiralPlanLine[] {
  if (!plan) return [];
  const { id, talk, consults = [] } = plan as OlderPlan;
  if (talk) return talk;
  return [
    ...transcript.flatMap((entry): AdmiralPlanLine[] => (entry.kind === "message" || entry.kind === "text") && entry.planId === id
      ? [{ id: `t${entry.seq}`, at: entry.at, by: entry.kind === "message" ? "person" : "admiral", text: entry.text }] : []),
    ...consults.map((row): AdmiralPlanLine => ({
      id: row.id, at: row.at, by: "commodore", commodoreId: row.commodoreId,
      text: [row.approach, row.fallback, row.check].filter(Boolean).join("\n"),
      ...(row.status === "answered" ? {} : { status: row.status === "pending" ? "thinking" : "failed" }),
    })),
  ].sort((a, b) => a.at - b.at);
}

/** 사람이 마지막으로 한 말부터의 이야기. 새로 말하면 앞의 이야기는 일지로 간다. */
export function deckRound(talk: readonly AdmiralPlanLine[]): readonly AdmiralPlanLine[] {
  const from = talk.findLastIndex((line) => line.by === "person");
  return talk.slice(Math.max(0, from));
}

/** 사람이 정할 것 하나. 제독이 질문을 따로 적지 않았으면 마지막 말의 물음을 쓰고, 물음이 없으면 빈 글자다. 고를 것이 없을 때만 null이다. */
export function deckQuestion(plan: AdmiralPlan | null, talk: readonly AdmiralPlanLine[] = plan?.talk ?? []): string | null {
  if (!plan?.proposal?.options.length) return null;
  if (plan.proposal.question) return plan.proposal.question;
  const said = talk.findLast((line) => line.by === "admiral")?.text ?? "";
  return said.split(/(?<=[.?!。？！])\s+/u).findLast((sentence) => /[?？]$/u.test(sentence)) ?? "";
}

/**
 * 입안이 개시할 수 있는 상태인가.
 * 배가 하나 이상 있고 맡을 일이 모두 정해졌으며, 정할 질문이나 진행 중인 대화가 없고,
 * 제독이 마지막 말에 답까지 마쳤을 때만 참이다.
 */
export function deckReady(
  plan: AdmiralPlan | null | undefined,
  options: {
    readonly talk?: readonly AdmiralPlanLine[];
    readonly working?: boolean;
    readonly failed?: boolean;
  } = {},
): boolean {
  if (!plan || options.working || options.failed || plan.talking === true) return false;
  if (plan.ships.length === 0 || plan.ships.some((ship) => ship.goalOpen)) return false;
  const talk = options.talk ?? (isOlderPlan(plan) ? null : plan.talk);
  if (deckQuestion(plan, talk ?? []) !== null) return false;
  if (talk === null) return true;
  if (!talk.some((line) => line.by === "admiral")) return false;
  const round = deckRound(talk);
  const first = round[0];
  if (first?.by !== "person") return true;
  // 사람에게 직접 들은 말(또는 선택지)에는 제독의 답이 와야 준비가 끝난다.
  if (!first.to) return round.some((line) => line.by === "admiral");
  // 사령관에게 직접 물은 말은 바뀐 것이 없으면 제독이 덧붙이지 않고 끝날 수 있다.
  return round.some((line) => line.by === "admiral" || (line.by === "commodore" && line.status === undefined));
}

/** 갑판 안에 크게 보이는 질문은 머리 위에서 되풀이하지 않는다. */
export function withoutQuestion(text: string, question: string | null): string {
  return question ? text.replace(question, "").trim() : text;
}
