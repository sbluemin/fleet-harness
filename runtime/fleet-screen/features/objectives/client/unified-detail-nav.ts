import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { findAnyObjective, loadObjective, openObjectiveOnPhone } from "./objectives-state.js";

export interface OpenObjectiveDetailRequest {
  readonly objectiveId: string;
  readonly commodoreId?: string;
  readonly missionId?: string;
  readonly section?: "brief" | "members" | "criteria" | "missions" | "evidence" | "followup";
  readonly opener?: HTMLElement | null;
}

export type ObjectiveDetailOpener = (request: OpenObjectiveDetailRequest) => void;

let registeredOpener: ObjectiveDetailOpener | null = null;

/**
 * 데스크톱 사령관 우측 공용 목표 상세 패널 열기 핸들러를 등록한다.
 * `objectives`가 `commodore`를 직접 import하지 않도록 순환 의존성 없는 단일 브리지를 둔다.
 */
export function registerObjectiveDetailOpener(opener: ObjectiveDetailOpener): () => void {
  registeredOpener = opener;
  return () => {
    if (registeredOpener === opener) registeredOpener = null;
  };
}

/**
 * 어느 진입점(좌측 사이드바·세션 상시 임무 그래프·컨텍스트 레일·OpenUI 링크·보드 액션)에서든
 * 대상 목표의 공용 상세(데스크톱: 사령관 우측 목표 패널 직행, 모바일: 폰 상세)로 이동한다.
 */
export function openObjectiveDetail(request: OpenObjectiveDetailRequest): void {
  if (getViewModeSnapshot().effective === "mobile") {
    openObjectiveOnPhone(request.objectiveId);
    return;
  }
  const cached = findAnyObjective(request.objectiveId);
  const resolvedCommodoreId = request.commodoreId ?? cached?.commodoreId;
  if (!cached) {
    void loadObjective(request.objectiveId).then((loaded) => {
      if (!loaded) return;
      if (!resolvedCommodoreId) {
        registeredOpener?.({ ...request, commodoreId: loaded.commodoreId });
      }
    }).catch(() => undefined);
  }
  if (resolvedCommodoreId || !registeredOpener) {
    registeredOpener?.({ ...request, ...(resolvedCommodoreId ? { commodoreId: resolvedCommodoreId } : {}) });
  }
}
