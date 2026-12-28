import { SWING_STATIONS, SWING_STATION_S } from "./place.js";

/** 단계별 코스. 자리는 모두 출발 발판에서 잰 거리 s와 월드 높이 y의 두 값으로 정한다. */

export const FOREST_SWING_ACTIVITY_ID = "forest-swing" as const;
export const FOREST_SWING_RIDE_ID = "forest-swing:ride" as const;

export type SwingStage = 1 | 2 | 3;
export type VineKind = "green" | "snap" | "glow";

export interface SwingDeck {
  readonly type: "deck";
  readonly station: number;
  readonly s: number;
  readonly y: number;
}
export interface SwingVine {
  readonly type: "vine";
  readonly kind: VineKind;
  readonly s: number;
  /** 가만히 늘어졌을 때 앉는 고리의 높이. */
  readonly seatY: number;
  /** 쉬고 있을 때 흔들리는 각도(rad)와 위상. */
  readonly sway: number;
  readonly phase: number;
}
export interface SwingRaft {
  readonly type: "raft";
  readonly s: number;
  readonly y: number;
  readonly range: number;
  readonly period: number;
}
export type SwingNode = SwingDeck | SwingVine | SwingRaft;

export interface SwingStageSpec {
  readonly stage: SwingStage;
  readonly nodes: readonly SwingNode[];
  /** 떨어져도 되는 횟수. 이보다 더 떨어지면 도전이 끝난다. */
  readonly leaves: number;
  /** 완벽 기준 시간(초). 한 번도 떨어지지 않고 이 안에 종을 울린다. 3단계에는 완벽 보상이 없어 쓰지 않는다. */
  readonly parSec: number;
  readonly catchR: number;
  /** 갈색 덩굴이 버티는 시간(초). */
  readonly snapSec: number;
  /** 놓았을 때 날아갈 길을 보여 주는 시간(초). */
  readonly previewSec: number;
}

/** 달꽃 덩굴이 빛나는 주기와 그중 빛나는 시간(초). */
export const GLOW_PERIOD = 3.8;
export const GLOW_ON = 2.3;

type Step = readonly [offset: number, seatY: number, kind: VineKind] | readonly [offset: number, y: number, kind: "raft"];

function build(legs: readonly (readonly Step[])[], sway: number): readonly SwingNode[] {
  const deck = (station: number): SwingDeck => ({
    type: "deck", station, s: SWING_STATION_S[station]!, y: SWING_STATIONS[station]!.deckY,
  });
  const nodes: SwingNode[] = [deck(0)];
  legs.forEach((steps, leg) => {
    const s0 = SWING_STATION_S[leg]!;
    for (const [offset, y, kind] of steps) {
      if (kind === "raft") nodes.push({ type: "raft", s: s0 + offset, y, range: 1.7, period: 5.2 });
      else nodes.push({ type: "vine", kind, s: s0 + offset, seatY: y, sway, phase: nodes.length * 1.7 });
    }
    nodes.push(deck(leg + 1));
  });
  return nodes;
}

export const SWING_STAGES: Readonly<Record<SwingStage, SwingStageSpec>> = {
  1: {
    stage: 1, leaves: 5, parSec: 15, catchR: 1.7, snapSec: 0, previewSec: 1.1,
    nodes: build([
      [[5.6, 6.8, "green"], [12.6, 7.0, "green"], [19.6, 7.3, "green"]],
      [[5.6, 8.0, "green"], [12.6, 8.2, "green"], [19.6, 8.6, "green"]],
    ], 0.06),
  },
  2: {
    stage: 2, leaves: 4, parSec: 35, catchR: 1.45, snapSec: 3.4, previewSec: 0.5,
    nodes: build([
      [[5.6, 6.8, "green"], [12.9, 7.0, "snap"], [20.0, 7.3, "green"]],
      [[5.6, 8.0, "green"], [14.2, 8.0, "raft"], [20.4, 8.8, "snap"]],
      [[5.6, 9.6, "snap"], [13.0, 9.9, "green"], [20.2, 10.4, "snap"]],
    ], 0.16),
  },
  3: {
    stage: 3, leaves: 4, parSec: 70, catchR: 1.35, snapSec: 2.9, previewSec: 0,
    nodes: build([
      [[5.6, 6.8, "glow"], [13.2, 7.0, "glow"], [20.2, 7.3, "snap"]],
      [[5.6, 8.0, "glow"], [14.3, 8.0, "raft"], [20.2, 8.8, "glow"]],
      [[5.6, 9.6, "snap"], [13.2, 9.9, "glow"], [20.4, 10.4, "snap"]],
      [[5.4, 12.0, "glow"], [12.2, 13.2, "snap"], [18.6, 14.4, "glow"]],
    ], 0.2),
  },
};

export const GLOW_OFFSET = (index: number): number => index * 1.1;
