import type { InPlaceNavigation } from "../../../../features/workspace/client/conversation/in-place-navigation.js";

/** 지금 열린 제독 대화창에서 목표와 상대를 여는 길. */
export interface CompanionNavigation extends Pick<InPlaceNavigation, "openObjective" | "openObjectiveDetail"> {
  /** 이 창이 아직 모르는 상대면 `false`다. */
  readonly openCommodore: (commodoreId: string) => boolean;
}

let bound: CompanionNavigation | null = null;

export function bindCompanionNavigation(next: CompanionNavigation): () => void {
  bound = next;
  return () => { if (bound === next) bound = null; };
}

/** 대화가 서 있지 않으면 `null`이다. 화면 조각 밖에서 목표를 여는 공용 연결만 쓴다. */
export function companionNavigation(): CompanionNavigation | null {
  return bound;
}
