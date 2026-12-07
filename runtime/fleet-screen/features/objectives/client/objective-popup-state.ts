import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { registerConnectionSwitchReset } from "../../../core/client/src/runtime/store-classification.js";
import { findAnyObjective, loadObjective, openObjectiveOnPhone } from "./objectives-state.js";

/** 목표·구성원 팝업과 폰 상세의 본문 탭. 증거는 별도 뷰어를 연다. */
export const DETAIL_TABS = ["goal", "crew"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
/** 합쳐진 옛 탭 — 임무는 구성원 아래로, 결정사항과 옛 결과물 탭은 목표 아래로 갔다. 증거는 뷰어가 연다. */
const MERGED_TABS: Readonly<Record<string, DetailTab>> = { missions: "crew", decisions: "goal", results: "goal" };
export const detailTabOf = (value: string | undefined): DetailTab => (DETAIL_TABS as readonly string[]).includes(value ?? "") ? value as DetailTab : MERGED_TABS[value ?? ""] ?? "goal";

/** 목표·임무 팝업은 대화 이동과 독립적이다. 우측 사이드바의 선택·열림은 바꾸지 않는다. */
export type ObjectivePopupRequest = { readonly objectiveId: string; readonly tab: DetailTab; readonly missionId?: string; readonly opener: HTMLElement | null };
let popupRequest: ObjectivePopupRequest | null = null;
const popupListeners = new Set<() => void>();
const notifyPopup = () => { for (const listener of popupListeners) listener(); };

export function subscribeObjectivePopup(listener: () => void): () => void {
  popupListeners.add(listener);
  return () => { popupListeners.delete(listener); };
}

export function getObjectivePopupRequest(): ObjectivePopupRequest | null {
  return popupRequest;
}

export function resetObjectivePopup(): void {
  popupRequest = null;
  notifyPopup();
}

registerConnectionSwitchReset("objectives:popup", () => {
  if (popupRequest !== null) resetObjectivePopup();
});

export function openObjectivePopup(objectiveId: string, tab: DetailTab = "goal", missionId?: string, opener?: HTMLElement): void {
  if (getViewModeSnapshot().effective === "mobile") { openObjectiveOnPhone(objectiveId); return; }
  const nextRequest: ObjectivePopupRequest = { objectiveId, tab, ...(missionId ? { missionId } : {}), opener: opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null) };
  popupRequest = nextRequest;
  notifyPopup();
  if (!findAnyObjective(objectiveId)) {
    void loadObjective(objectiveId).catch(() => {
      if (popupRequest === nextRequest) resetObjectivePopup();
    });
  }
}
