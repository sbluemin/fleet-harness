import type { SettingsSectionDescriptor } from "../../settings/shared/types.js";
import type { SidebarTopEntryDescriptor, StageViewDescriptor } from "../../workbench/shared/surface-contracts.js";

import { getModelsT } from "./i18n.js";
import { MobileModelsScreen, ModelsSidebarEntry, ModelsStage } from "./models-page.js";
import { installModelsPageNav, MODELS_SECTION_ID, MODELS_STAGE_ID } from "./models-page-nav.js";

/**
 * 모델 기능의 기여 묶음 — 사이드바 「플러그인」 바로 위 진입(placement last, 플러그인보다 먼저 등록), 데스크톱 스테이지 화면,
 * 폰의 모델 화면(설정 상세 주소를 빌려 쓰지만 설정 목록·검색에는 서지 않는다 — 「더보기」의 모델 카드와 `openModelsPage`가 연다). 등록은 사령관 기능 서술자가 한다.
 */
export const modelsSidebarEntry: SidebarTopEntryDescriptor = { id: "models", placement: "last", render: () => <ModelsSidebarEntry /> };
export const modelsStageView: StageViewDescriptor = { id: MODELS_STAGE_ID, render: () => <ModelsStage /> };
export const modelsSettingsSection: SettingsSectionDescriptor = {
  id: MODELS_SECTION_ID,
  title: (locale) => getModelsT(locale)("models.title"),
  group: "work",
  render: () => <MobileModelsScreen />,
  mobile: { only: true, group: "agent", order: -10 },
};

/** `fleet:open-models-page` 이벤트(사령관 설정의 「모델 페이지에서 담기」 등)를 받아 모델 페이지를 연다. */
export function installModels(): () => void {
  return installModelsPageNav();
}
