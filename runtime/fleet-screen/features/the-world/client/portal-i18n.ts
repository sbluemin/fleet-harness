import type { ConsoleLocale } from "@fleet-console/i18n";

/**
 * 더 월드 진입점(사이드바 버튼 · 지연 로드/오류 베일) 전용 경량 다국어 사전.
 *
 * 본체 사전(`i18n/index.ts`, ~131 KB)이 메인 번들로 유입되지 않도록 진입 전 UI에 필요한
 * 최소 키만 분리한다.
 */
export type TheWorldPortalKey =
  | "portal.label"
  | "portal.title"
  | "portal.aria"
  | "portal.resumeTitle"
  | "portal.resumeAria"
  | "portal.exitTitle"
  | "portal.exitAria"
  | "portal.restLabel"
  | "portal.restTitle"
  | "portal.restAria"
  | "portal.companionLabel"
  | "portal.companionTitle"
  | "portal.companionAria"
  | "portal.companionGuideTitle"
  | "portal.companionGuideBody"
  | "portal.companionGuideEnter"
  | "portal.companionGuideDismiss"
  | "portal.companionGuideCloseAria"
  | "portal.continueInVillage"
  | "stage.loadingTitle"
  | "stage.loadingSub"
  | "stage.stepModule"
  | "stage.stepScene"
  | "stage.stepShaders"
  | "stage.stepBuildings"
  | "stage.stepOpening"
  | "stage.returnConsole"
  | "stage.errorTitle"
  | "stage.errorSub"
  | "stage.retry";

const EN: Readonly<Record<TheWorldPortalKey, string>> = {
  "portal.label": "The World",
  "portal.title": "Enter The World (⌘⇧W)",
  "portal.aria": "Enter The World",
  "portal.resumeTitle": "Return to The World (⌘⇧W)",
  "portal.resumeAria": "Return to The World",
  "portal.exitTitle": "Switch to Console (⌘⇧W)",
  "portal.exitAria": "Switch from The World to Fleet Console",
  "portal.restLabel": "Rest World",
  "portal.restTitle": "Rest World (unload 3D scene and free memory)",
  "portal.restAria": "Rest World",
  "portal.companionLabel": "Companion",
  "portal.companionTitle": "Enter Desktop Companion (moves Fleet Desktop to tray)",
  "portal.companionAria": "Enter Desktop Companion",
  "portal.companionGuideTitle": "Enter & return",
  "portal.companionGuideBody": "Use Companion on “The World” row to enter your desktop, and click the tray icon to return to Fleet Console.",
  "portal.companionGuideEnter": "Enter now",
  "portal.companionGuideDismiss": "Got it",
  "portal.companionGuideCloseAria": "Dismiss Companion entry guide",
  "portal.continueInVillage": "Continue chat in this village",
  "stage.loadingTitle": "Preparing Starlight Meadow",
  "stage.loadingSub": "Loading 3D villages and gathering Commodores…",
  "stage.stepModule": "Loading World module",
  "stage.stepScene": "Arranging villages and Commodores",
  "stage.stepShaders": "Preparing lighting and shaders",
  "stage.stepBuildings": "Building nearby landmarks",
  "stage.stepOpening": "Opening scene",
  "stage.returnConsole": "Return to Console",
  "stage.errorTitle": "Could not open The World",
  "stage.errorSub": "The 3D graphics context encountered an issue. You can retry or return safely to Console.",
  "stage.retry": "Retry",
};

const KO: Readonly<Record<TheWorldPortalKey, string>> = {
  "portal.label": "더 월드",
  "portal.title": "더 월드로 들어가기 (⌘⇧W)",
  "portal.aria": "더 월드로 들어가기",
  "portal.resumeTitle": "더 월드로 돌아가기 (⌘⇧W)",
  "portal.resumeAria": "더 월드로 돌아가기",
  "portal.exitTitle": "콘솔로 전환하기 (⌘⇧W)",
  "portal.exitAria": "더 월드에서 플릿 콘솔로 전환하기",
  "portal.restLabel": "월드 재우기",
  "portal.restTitle": "월드 재우기 (3D 씬·WebGL 완전 종료)",
  "portal.restAria": "월드 재우기",
  "portal.companionLabel": "컴패니언",
  "portal.companionTitle": "데스크톱 컴패니언 진입 (메인 창은 트레이로 이동)",
  "portal.companionAria": "데스크톱 컴패니언 진입",
  "portal.companionGuideTitle": "컴패니언 진입 · 복귀",
  "portal.companionGuideBody": "「더 월드」 행의 컴패니언 버튼으로 바탕화면에 들어가고, 트레이 아이콘을 누르면 Fleet Console로 돌아와요.",
  "portal.companionGuideEnter": "바로 들어가기",
  "portal.companionGuideDismiss": "확인",
  "portal.companionGuideCloseAria": "컴패니언 진입 안내 닫기",
  "portal.continueInVillage": "이 마을에서 대화 이어가기",
  "stage.loadingTitle": "별빛 초원을 준비하고 있어요",
  "stage.loadingSub": "3D 마을과 사령관들을 불러오는 중입니다…",
  "stage.stepModule": "월드 모듈을 불러오는 중",
  "stage.stepScene": "마을과 사령관을 배치하는 중",
  "stage.stepShaders": "빛과 화면을 준비하는 중",
  "stage.stepBuildings": "가까운 건물을 세우는 중",
  "stage.stepOpening": "장면을 여는 중",
  "stage.returnConsole": "콘솔로 돌아가기",
  "stage.errorTitle": "더 월드를 열지 못했어요",
  "stage.errorSub": "3D 그래픽 컨텍스트를 불러오는 중 문제가 발생했어요. 다시 시도하거나 콘솔로 돌아갈 수 있습니다.",
  "stage.retry": "다시 시도",
};

export function getPortalT(locale: ConsoleLocale | undefined): (key: TheWorldPortalKey) => string {
  const dict = locale === "en" ? EN : KO;
  return (key) => dict[key];
}
