import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

/** 사이드바 「모델」 진입과 모델 페이지(라우팅 풀 · 공급자 연결) 문구. 풀 본문의 기존 문구는 사령관 카탈로그(commodore.pool.*)를 그대로 쓴다. */
const MODELS_EN = {
  "models.title": "Models",
  "models.entryAria": "Models · {n} in the routing pool",
  "models.lede": "The routing pool commanders delegate from. Shared by every Commodore.",
  "models.scope": "Shared by every Commodore",
  "models.tabsAria": "Model sections",
  "models.tab.pool": "Routing pool",
  "models.tab.providers": "Provider connections",
  "models.stat.pool": "Models in the pool",
  "models.stat.usable": "Usable now",
  "models.stat.providers": "Connected providers",
  "models.poolHead": "Models in the pool",
  "models.poolNote": "Turn on every effort you want to allow. Pick one speed.",
  "models.poolColModel": "{n} models",
  "models.poolColEfforts": "Allowed efforts · multi",
  "models.poolColSpeed": "Speed",
  "models.poolBaseHint": "LOW and MEDIUM are always included when supported. ‘—’ means unsupported.",
  "models.effortUnsupportedAria": "{effort} not supported by {name}",
  "models.speedStandardOnly": "Standard speed only",
  "models.speedMenuAria": "{name} speed options",
  "models.dropHint": "Drag a model here.",
  "models.dragHint": "Drag into position or click to add",
  "models.effortGroupAria": "{name} delegation efforts",
  "models.effortOnAria": "{effort} on — turn off",
  "models.effortOffAria": "{effort} off — turn on",
  "models.effortFixed": "{effort} always included",
  "models.speedGroupAria": "{name} speed",
  "models.filterAria": "Filter by provider",
  "models.filterAll": "All",
  "models.providersHead": "Provider connections",
  "models.providersNote": "Only models from signed-in providers can go into the pool.",
  "models.providersUsage": "Usage limits can be checked from the quota popover.",
  "models.helpOpen": "How routing works",
  "models.mobileRow": "Models",
  "models.mobilePoolCount": "{n} in the pool",
  "models.mobilePoolEmpty": "Pool empty",
  "models.movedNotice": "Provider sign-in and the routing pool moved to Models.",
  "models.movedOpen": "Open Models",
} as const;

export type ModelsMessageKey = keyof typeof MODELS_EN;

const MODELS_KO: Record<ModelsMessageKey, string> = {
  "models.title": "모델",
  "models.entryAria": "모델 · 라우팅 풀 {n}개",
  "models.lede": "지휘관이 위임에 쓰는 라우팅 풀이에요. 모든 사령관이 함께 써요.",
  "models.scope": "모든 사령관 공통",
  "models.tabsAria": "모델 구역",
  "models.tab.pool": "라우팅 풀",
  "models.tab.providers": "공급자 연결",
  "models.stat.pool": "풀에 담긴 모델",
  "models.stat.usable": "지금 쓸 수 있는 모델",
  "models.stat.providers": "연결된 공급자",
  "models.poolHead": "풀에 담긴 모델",
  "models.poolNote": "추가로 허용할 강도를 모두 켜세요. 속도는 하나만 고릅니다.",
  "models.poolColModel": "모델 {n}개",
  "models.poolColEfforts": "허용 강도 · 복수 선택",
  "models.poolColSpeed": "속도",
  "models.poolBaseHint": "LOW와 MEDIUM은 지원하는 모델에 항상 포함돼요. ‘—’는 미지원이에요.",
  "models.effortUnsupportedAria": "{name}은 {effort} 강도를 지원하지 않아요",
  "models.speedStandardOnly": "일반 속도만 지원",
  "models.speedMenuAria": "{name} 속도 선택",
  "models.dropHint": "모델을 여기로 끌어 놓으세요.",
  "models.dragHint": "원하는 위치로 끌거나 눌러서 추가하세요",
  "models.effortGroupAria": "{name} 위임 강도",
  "models.effortOnAria": "{effort} 켜짐 — 끄기",
  "models.effortOffAria": "{effort} 꺼짐 — 켜기",
  "models.effortFixed": "{effort}는 늘 포함해요",
  "models.speedGroupAria": "{name} 속도",
  "models.filterAria": "공급자로 거르기",
  "models.filterAll": "전체",
  "models.providersHead": "공급자 연결",
  "models.providersNote": "로그인한 공급자의 모델만 풀에 담을 수 있어요.",
  "models.providersUsage": "사용 한도는 쿼터 팝오버에서 확인할 수 있어요.",
  "models.helpOpen": "라우팅이 동작하는 방식",
  "models.mobileRow": "모델",
  "models.mobilePoolCount": "풀 {n}개",
  "models.mobilePoolEmpty": "풀 비어 있음",
  "models.movedNotice": "공급자 로그인과 라우팅 풀은 모델로 옮겼어요.",
  "models.movedOpen": "모델 열기",
};

const translators: Record<ConsoleLocale, Translate<ModelsMessageKey>> = {
  en: createTranslator({ en: MODELS_EN, ko: MODELS_KO }, "en"),
  ko: createTranslator({ en: MODELS_EN, ko: MODELS_KO }, "ko"),
};

export function getModelsT(locale: ConsoleLocale | undefined): Translate<ModelsMessageKey> {
  return translators[locale ?? "en"];
}
