import type { AdmiralPlan, AdmiralPlanLine, AdmiralPlanShip } from "@fleet-console/protocol/features/admiral/shared/contracts";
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

/** 사람이 마지막으로 한 말부터의 이야기. 새로 말하면 앞의 이야기는 일지로 간다. */
export function deckRound(talk: readonly AdmiralPlanLine[]): readonly AdmiralPlanLine[] {
  const from = talk.findLastIndex((line) => line.by === "person");
  return talk.slice(Math.max(0, from));
}

/** 사람이 정할 것 하나. 제독이 질문을 따로 적지 않았으면 마지막 말의 물음을 쓴다. */
export function deckQuestion(plan: AdmiralPlan | null): string | null {
  if (!plan?.proposal?.options.length) return null;
  if (plan.proposal.question) return plan.proposal.question;
  const said = plan.talk.findLast((line) => line.by === "admiral")?.text ?? "";
  return said.split(/(?<=[.?!。？！])\s+/u).findLast((sentence) => /[?？]$/u.test(sentence)) ?? said;
}

/** 갑판 안에 크게 보이는 질문은 머리 위에서 되풀이하지 않는다. */
export function withoutQuestion(text: string, question: string | null): string {
  return question ? text.replace(question, "").trim() : text;
}
