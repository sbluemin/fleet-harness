import { useEffect, useState } from "react";
import { isCommodoreDeletionOpen, subscribeCommodoreDeletionComplete, subscribeCommodoreLifecycle, type CommodoreDeletionNotice } from "../../../../features/commodore/client/commodore-delete-events.js";
import { refreshCommodoreList, readZoneCommodore, setZoneCommodore } from "../../../../features/commodore/client/commodore-list.js";
import { forgetObjectiveOwner, objectiveIdsForRemovedOwner } from "../../../../features/objectives/client/objectives-state.js";
import { clearConversationStage, closeConversationSurface, getConversationSurface } from "../../../../features/workbench/client/conversation/conversation-surface-store.js";
import { forgetWorkbenchConversation } from "../../../../features/workbench/client/conversation/workbench/workbench-store.js";
import { closeTheaterInbox, readTheaterInbox } from "../../../../features/commodore/client/theaters/theater-inbox/store.js";
import { refreshAvatarBook } from "../../../../features/commodore/client/avatars/avatar-events.js";
import { getExpandedSurfaceState, closeExpandedSurface } from "../chrome/expanded-surface/store.js";
import { closePane, getPaneStoreSnapshot } from "../chrome/pane/pane-store.js";
import { Toast } from "../chrome/components/toast.js";
import { getState, setActiveObjective, selectObjective } from "./store.js";
import { getConversationSubject } from "../../../../features/workbench/client/conversation/conversation-slots.js";

/** 기능은 삭제 사실만 알리고, 호스트가 자기 화면·초점을 정리한다. */
export function CommodoreDeletionHost() {
  const [notice, setNotice] = useState<CommodoreDeletionNotice | null>(null);
  useEffect(() => {
    const offRemoved = subscribeCommodoreLifecycle((event) => {
      if (event.op === "removing") { prepareCommodoreRemovalStage(event.commodoreId); return; }
      if (event.op !== "removed" || isCommodoreDeletionOpen(event.commodoreId)) return;
      removeCommodoreViews(event.commodoreId);
    });
    const offComplete = subscribeCommodoreDeletionComplete((next) => {
      const done = () => {
        setNotice(next);
        focusRemainingCommodore(next.focusId);
      };
      if (next.elsewhere) done();
      else removeCommodoreViews(next.commodoreId, done);
    });
    return () => { offRemoved(); offComplete(); };
  }, []);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(null), 7000); return () => clearTimeout(timer); }, [notice]);
  return <Toast open={notice !== null} tone={notice?.warning ? "warn" : "info"} title={notice?.message ?? ""} message={notice?.warning} onDismiss={() => setNotice(null)} />;
}

/** 목표 레코드가 지워지기 전의 소유자를 판정한다. */
export function prepareCommodoreRemovalStage(id: string): void {
  const state = getState();
  const surface = getConversationSurface();
  const objectiveId = surface ? surface.params.objectiveId : state.activeObjectiveId;
  const subject = state.objectiveRecords.find((row) => row.id === objectiveId) ?? (surface === null ? getConversationSubject() : null);
  if (surface?.params.commodoreId !== id && subject?.commodoreId !== id) return;
  clearConversationStage(); setActiveObjective(null); selectObjective(null);
}

function removeCommodoreViews(id: string, done: () => void = () => {}) {
  forgetObjectiveOwner(id);
  const objectiveIds = objectiveIdsForRemovedOwner(id);
  const surface = getConversationSurface();
  const surfaceOwned = surface?.params.commodoreId === id || (typeof surface?.params.objectiveId === "string" && objectiveIds.has(surface.params.objectiveId));
  const inbox = readTheaterInbox();
  const inboxOwned = inbox?.theaterId === id;
  const stageOwned = surfaceOwned || (surface === null && getConversationSubject()?.commodoreId === id);
  if (stageOwned) {
    // 표면을 닫기 전에 기본 선택을 막는다. 이웃 섹션의 초점은 수신자 선택이 아니다.
    clearConversationStage(); setActiveObjective(null); selectObjective(null);
  } else if (surfaceOwned) closeConversationSurface();
  if (inboxOwned) closeTheaterInbox();
  for (const pane of getPaneStoreSnapshot().rail) if (pane.params.commodoreId === id || pane.params.workspaceId === id || pane.params.theaterId === id || objectiveIds.has(pane.params.objectiveId ?? "")) closePane(pane.paneId);
  for (const surface of getExpandedSurfaceState().instances) if (surface.params.commodoreId === id || surface.params.workspaceId === id || surface.params.theaterId === id || objectiveIds.has(surface.params.objectiveId ?? "")) closeExpandedSurface(surface.instanceId);
  forgetWorkbenchConversation(`session:commodore:commodore:${id}`);
  for (const objectiveId of objectiveIds) forgetWorkbenchConversation(`operation:${objectiveId}`);
  if (readZoneCommodore() === id) setZoneCommodore(null);
  void refreshCommodoreList(); void refreshAvatarBook();
  done();
}
function focusRemainingCommodore(id: string | null): void {
  requestAnimationFrame(() => {
    const next = id ? document.querySelector<HTMLElement>(`:is([data-theater-id="${CSS.escape(id)}"], [data-commodore-id="${CSS.escape(id)}"]) .side-bar-theater-activate`) : null;
    (next ?? document.querySelector<HTMLElement>(".side-bar-starter-primary, .side-bar-theater-activate"))?.focus({ preventScroll: true });
  });
}
