export type SideBarObjectiveAction = "rename";

interface SideBarObjectiveActionRequest {
  readonly objectiveId: string;
  /** 한 목표가 여러 목록에 보이면 메뉴를 연 줄만 동작을 받는다. */
  readonly origin: HTMLElement | null;
  readonly action: SideBarObjectiveAction;
}

type ObjectiveActionListener = (request: SideBarObjectiveActionRequest) => boolean;

const listeners = new Set<ObjectiveActionListener>();

/**
 * 현재 마운트된 사이드바·목표 패널 행에 즉시 동작을 전달한다.
 * 받을 행이 없으면 요청을 보관하지 않는다 — 뒤늦게 마운트된 다른 화면의 행이 엉뚱하게 포커스를 가져가지 않게 한다.
 */
export function requestSideBarObjectiveAction(objectiveId: string, action: SideBarObjectiveAction, origin: HTMLElement | null): boolean {
  const request: SideBarObjectiveActionRequest = { objectiveId, action, origin };
  for (const listener of listeners) {
    if (listener(request)) return true;
  }
  return false;
}

export function subscribeSideBarObjectiveAction(listener: ObjectiveActionListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
