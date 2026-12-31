import { createContext, useContext, type ReactNode } from "react";

/**
 * 제독 대화(`AdmiralConversationBody`)·활동 패널(`AdmiralActivityPanel`)·질문 도크(`useAdmiralDecisionDock`)가
 * 더 월드 등 호스트 표면 안에서 열릴 때 위임 사령관·목표·태스크포스 드릴다운을 호스트로 위임하기 위한 컨텍스트.
 *
 * 콘솔 기본 제독 탭에서는 Provider 없이 `null`을 유지해 기존 네비게이션을 그대로 사용한다.
 */
export interface AdmiralActivityHostControls {
  readonly open: boolean;
  readonly toggle: () => void;
  readonly setOpen: (open: boolean) => void;
}

export interface AdmiralNavigationOverrides {
  readonly createFirstCommodore?: { label: string; open: () => void } | undefined;
  readonly openCommodore?: ((commodoreId: string, options?: { readonly askId?: string | undefined; readonly objectiveId?: string | undefined }) => void) | undefined;
  readonly openObjective?: ((objectiveId: string, commodoreId?: string | null) => void) | undefined;
  readonly openTaskforce?: ((taskforceId: string) => void) | undefined;
  /** 작전을 이 화면의 활동 패널에서 펼친다. 없으면 콘솔의 패널을 편다. */
  readonly openOperation?: ((taskId: string) => void) | undefined;
  /** 하던 입안이나 방금 첫 줄을 보낸 입안을 제독이 선 자리에서 잇는다. */
  readonly openPlanning?: (() => void) | undefined;
  /** 첫 화면 가운데의 제독에 갈래를 단다. */
  readonly welcomeSeat?: ((avatar: ReactNode) => ReactNode) | undefined;
  readonly activityPanel?: AdmiralActivityHostControls | undefined;
}

export const AdmiralNavigationContext = createContext<AdmiralNavigationOverrides | null>(null);

export const useAdmiralNavigation = (): AdmiralNavigationOverrides | null => useContext(AdmiralNavigationContext);
