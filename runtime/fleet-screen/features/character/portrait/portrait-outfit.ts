import { WORLD_PROP_SLOTS, worldBasicProp, type WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";

import type { PropBody, RenderOutfit } from "../props/prop-outfit.js";
import type { createPropPainter } from "./admiral-prop-painter.js";

export type PropPainter = Awaited<ReturnType<typeof createPropPainter>>;

/** 위가 막힌 자리(대화 머리의 큰 얼굴)는 이만큼 내려앉는다. `companion-partner.css`가 읽는다. */
export type PortraitClearance = "high" | "medium" | undefined;

export function portraitClearance(outfit: WorldOutfit | null | undefined): PortraitClearance {
  return outfit?.halo ? "high" : outfit?.head ? "medium" : undefined;
}

/**
 * 작은 사령관 아바타가 입을 옷. 소품을 그리는 코드는 여기를 거쳐서만 불러온다. 옷이 없는 자리(따로 떼어 낸 브라우저 창 등)에
 * three와 소품 목록이 딸려 가지 않게 하려는 것이다.
 */
export interface PortraitOutfit {
  /** 같으면 같은 모습이다. */
  readonly key: string;
  /** 머리 위로 솟은 만큼 자리를 비워 달라는 표시. */
  readonly clearance: PortraitClearance;
  readonly paint: (gl: WebGL2RenderingContext, body: PropBody) => Promise<PropPainter>;
}

/**
 * 모델로 된 소품만 그린다. 기본 모자는 `hat`으로 오고, 기본 망토는 앞을 보는 얼굴에서 몸에 가려지며, 기본 자취는 작은 제독도
 * 그리지 않는다. 그릴 것이 없으면 `undefined`다.
 */
export function portraitOutfit(outfit: RenderOutfit): PortraitOutfit | undefined {
  if (!WORLD_PROP_SLOTS.some((slot) => outfit[slot] && !worldBasicProp(outfit[slot]))) return undefined;
  return {
    key: JSON.stringify(outfit),
    clearance: portraitClearance(outfit),
    paint: async (gl, body) => (await import("./admiral-prop-painter.js")).createPropPainter(gl, outfit, body),
  };
}
