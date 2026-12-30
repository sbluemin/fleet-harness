import { closeMobileSheets } from "../../../core/client/src/chrome/mobile/mobile-store.js";
import { chooseMachine } from "../../../core/client/src/runtime/machine-choice.js";
import type { ServerStore } from "../../../core/client/src/runtime/server-store.js";
import { getViewModeSnapshot } from "../../../core/client/src/integration/view-mode-store.js";
import { pluginSettingsSectionId } from "../../settings/client/settings-entry.js";
import { closeSettingsModal, openSettingsSurface } from "../../settings/client/settings-door.js";
import { openStageView } from "../../workbench/client/conversation/stage-view-store.js";

/** 모델 페이지의 세 구역. */
export type ModelsPageSection = "pool" | "providers" | "runtimes";

/** 데스크톱 대화 스테이지의 모델 화면 id. 사이드바 「모델」 진입과 같은 값이다. */
export const MODELS_STAGE_ID = "models";
/** 모델 페이지를 등록한 기능(사령관)의 id와 폰 모델 화면의 상세 주소 id. 설정 목록·검색에는 세우지 않는다. */
export const MODELS_PLUGIN_ID = "commodore";
export const MODELS_SECTION_ID = "models";
export const MODELS_SETTINGS_SECTION_ID = pluginSettingsSectionId(MODELS_PLUGIN_ID, MODELS_SECTION_ID);

/**
 * 다른 브랜치·기능이 이 모듈을 가져오지 않고 모델 페이지를 여는 창 이벤트(`detail.section`, `detail.server`).
 * 모델 기능 install이 받아 `openModelsPage`로 넘긴다.
 */
export const OPEN_MODELS_PAGE_EVENT = "fleet:open-models-page";

/** 마지막 요청 — 바뀔 때만 새 객체를 만든다(구독 스냅숏은 같은 값이면 같은 참조여야 한다). */
let snapshot: { readonly section: ModelsPageSection; readonly revision: number } = { section: "pool", revision: 0 };
const listeners = new Set<() => void>();

/** 마지막으로 요청된 구역 — 페이지가 열려 있으면 그 탭으로 옮긴다. */
export function getRequestedModelsSection(): { readonly section: ModelsPageSection; readonly revision: number } {
  return snapshot;
}

export function subscribeModelsSection(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function request(section: ModelsPageSection): void {
  snapshot = { section, revision: snapshot.revision + 1 };
  for (const listener of listeners) listener();
}

/**
 * 모델 페이지를 연다. 설정 모달이 열려 있으면 닫고 대화 스테이지에 모델 화면을 세운다.
 * `section`을 주면 그 탭에서, `server`를 주면 그 머신을 고른 채로 시작한다. 주지 않으면 고르던 머신 그대로다.
 */
export function openModelsPage(section?: ModelsPageSection, server?: ServerStore | null): void {
  if (server) chooseMachine(server);
  request(section ?? "pool");
  if (getViewModeSnapshot().effective === "mobile") {
    // 시트(설정 시트·사령관 시트 등) 위에서 불러도 모델 화면이 맨 위에 서도록 떠 있는 시트를 걷고 옮긴다.
    closeMobileSheets();
    openSettingsSurface(MODELS_SETTINGS_SECTION_ID);
    return;
  }
  closeSettingsModal();
  openStageView(MODELS_STAGE_ID);
}

function isSection(value: unknown): value is ModelsPageSection {
  return value === "pool" || value === "providers" || value === "runtimes";
}

/** `fleet:open-models-page` 이벤트를 모델 페이지 열기로 잇는다. 해제 함수를 돌려준다. */
export function installModelsPageNav(target: Window = window): () => void {
  const onOpen = (event: Event) => {
    const detail = (event as CustomEvent<{ readonly section?: unknown; readonly server?: ServerStore | null } | null | undefined>).detail;
    openModelsPage(isSection(detail?.section) ? detail.section : undefined, detail?.server);
  };
  target.addEventListener(OPEN_MODELS_PAGE_EVENT, onOpen);
  return () => target.removeEventListener(OPEN_MODELS_PAGE_EVENT, onOpen);
}
