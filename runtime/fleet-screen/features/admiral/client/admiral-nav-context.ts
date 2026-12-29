import { createContext, useContext, useMemo, type ReactNode } from "react";
import { jumpToAdmiralTarget } from "./machines.js";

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
  /** 하던 입안이나 방금 첫 줄을 보낸 입안을 제독이 선 자리에서 잇는다. */
  readonly openPlanning?: (() => void) | undefined;
  /** 첫 화면 가운데의 제독에 갈래를 단다. */
  readonly welcomeSeat?: ((avatar: ReactNode) => ReactNode) | undefined;
  readonly activityPanel?: AdmiralActivityHostControls | undefined;
}

export const AdmiralNavigationContext = createContext<AdmiralNavigationOverrides | null>(null);

export function useAdmiralNavigation(): AdmiralNavigationOverrides | null {
  const overrides = useContext(AdmiralNavigationContext);
  return useMemo(() => overrides && {
    ...overrides,
    // 다른 머신의 것은 부르는 자리가 월드든 별도 창이든 그 머신으로 건너가 연다.
    ...(overrides.openCommodore ? { openCommodore: (id, options) => { if (!jumpToAdmiralTarget({ commodoreId: id, objectiveId: options?.objectiveId }, true)) overrides.openCommodore!(id, options); } } satisfies AdmiralNavigationOverrides : {}),
    ...(overrides.openObjective ? { openObjective: (id, owner) => { if (!jumpToAdmiralTarget({ objectiveId: id, commodoreId: owner }, true)) overrides.openObjective!(id, owner); } } satisfies AdmiralNavigationOverrides : {}),
    ...(overrides.openTaskforce ? { openTaskforce: (id) => { if (!jumpToAdmiralTarget({ taskforceId: id }, true)) overrides.openTaskforce!(id); } } satisfies AdmiralNavigationOverrides : {}),
  }, [overrides]);
}
