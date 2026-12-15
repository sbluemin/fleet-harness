import type { SidebarTopEntryDescriptor, StageViewDescriptor } from "../../workspace/shared/surface-contracts.js";

import { ModelsSidebarEntry, ModelsStage } from "./models-page.js";
import { installModelsPageNav, MODELS_STAGE_ID } from "./models-page-nav.js";

/**
 * 모델 기능의 기여 묶음 — 사이드바 「플러그인」 바로 위 진입(placement last, 플러그인보다 먼저 등록)과 대화 스테이지 화면.
 * 등록은 사령관 기능 서술자가 한다.
 */
export const modelsSidebarEntry: SidebarTopEntryDescriptor = { id: "models", placement: "last", render: () => <ModelsSidebarEntry /> };
export const modelsStageView: StageViewDescriptor = { id: MODELS_STAGE_ID, render: () => <ModelsStage /> };

/** `fleet:open-models-page` 이벤트(사령관 설정의 「모델 페이지에서 담기」 등)를 받아 모델 페이지를 연다. */
export function installModels(): () => void {
  return installModelsPageNav();
}
