import { createContext, useContext } from "react";
import type { OpenObjectiveDetailRequest } from "../../../objectives/client/unified-detail-nav.js";

/**
 * 목표와 상대를 이 대화가 선 창에서 여는 길. 제독 대화창과 월드의 대화 서랍이 넘긴다.
 * 휴대폰처럼 자체 탐색을 쓰는 화면은 각자의 경로를 따른다.
 */
export interface InPlaceNavigation {
  /** 지휘관이나 시작 전 목표의 대화로 간다. */
  readonly openObjective: (objectiveId: string, commodoreId?: string | null) => void;
  readonly openObjectiveDetail: (request: OpenObjectiveDetailRequest) => void;
  readonly openCommodore: (commodoreId: string) => void;
  /** `seq`가 있으면 그 말부터 보인다. */
  readonly openTaskforce: (taskforceId: string, seq?: number) => void;
}

export const InPlaceNavigationContext = createContext<InPlaceNavigation | null>(null);

/** 지휘관 대화 뒤에 그대로 남아 있는 화면. 앞의 누름과 Esc를 받지 않는다. */
export const BehindConversationContext = createContext(false);

/** 글줄 끝에 붙는 같은 표시. */
export function ObjectiveOpensMark({ className }: { readonly className?: string }) {
  return <span className={className} aria-hidden="true">{useContext(InPlaceNavigationContext) ? "›" : "↗"}</span>;
}

/** 목표를 여는 단추의 표시. 다른 화면으로 나가면 바깥 화살표, 이 창에서 바뀌면 꺾쇠다. */
export function ObjectiveOpensGlyph() {
  const here = useContext(InPlaceNavigationContext) !== null;
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={here ? 1.5 : 1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={here ? "m6 3.8 4.2 4.2L6 12.2" : "M6.5 3.5h6v6M12.5 3.5 5.5 10.5M3.5 6.5v6h6"} />
    </svg>
  );
}
