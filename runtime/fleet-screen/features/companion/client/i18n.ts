import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

export const companionEn = {
  "companion.overlay.canvasAria": "Fleet Desktop Companion 3D Overlay",
  "companion.menu.aria": "Companion actions",
  "companion.menu.openChat": "Open chat",
  "companion.menu.openPlan": "Plan an operation",
  "companion.menu.openConsole": "Open in Console",
  "companion.menu.sizeSection": "Size",
  "companion.menu.sizeAuto": "Auto",
  "companion.menu.sizeAutoValue": "Auto ({size})",
  "companion.menu.sizeSmall": "Small",
  "companion.menu.sizeMedium": "Medium",
  "companion.menu.sizeLarge": "Large",
  "companion.menu.motionSection": "Motion",
  "companion.menu.batterySaverActive": "Battery saver active",
  "companion.menu.motionCalm": "Calm",
  "companion.menu.motionLively": "Lively",
  "companion.menu.motionStill": "Still",
  "companion.menu.stillOnBattery": "Stop on battery",
  "companion.menu.hideOnFullScreen": "Hide in full screen",
  "companion.menu.displaySection": "Switch display",
  "companion.admiral": "Admiral",
  "companion.questions": "Questions: {count}",
  "companion.openQuestions": "{name}: answer. {questions}",
  "companion.menu.snooze": "Hide for now",
  "companion.menu.resetPosition": "Reset position",
} as const;

export type CompanionMessageKey = keyof typeof companionEn;

export const companionKo: Record<CompanionMessageKey, string> = {
  "companion.overlay.canvasAria": "Fleet 데스크톱 컴패니언 3D 오버레이",
  "companion.menu.aria": "컴패니언 메뉴",
  "companion.menu.openChat": "대화 열기",
  "companion.menu.openPlan": "작전 입안",
  "companion.menu.openConsole": "콘솔에서 열기",
  "companion.menu.sizeSection": "크기",
  "companion.menu.sizeAuto": "자동",
  "companion.menu.sizeAutoValue": "자동 ({size})",
  "companion.menu.sizeSmall": "작게",
  "companion.menu.sizeMedium": "보통",
  "companion.menu.sizeLarge": "크게",
  "companion.menu.motionSection": "움직임",
  "companion.menu.batterySaverActive": "배터리 절전 중",
  "companion.menu.motionCalm": "차분하게",
  "companion.menu.motionLively": "활발하게",
  "companion.menu.motionStill": "가만히",
  "companion.menu.stillOnBattery": "배터리 사용 시 멈춤",
  "companion.menu.hideOnFullScreen": "전체 화면에서 숨기기",
  "companion.menu.displaySection": "모니터 전환",
  "companion.admiral": "제독",
  "companion.questions": "질문 {count}건",
  "companion.openQuestions": "{name}: {questions} 답변 열기",
  "companion.menu.snooze": "잠시 숨기기",
  "companion.menu.resetPosition": "위치 초기화",
};

const COMPANION_MESSAGES: Record<ConsoleLocale, Record<CompanionMessageKey, string>> = {
  en: companionEn,
  ko: companionKo,
};

const translators: Record<ConsoleLocale, Translate<CompanionMessageKey>> = {
  en: createTranslator(COMPANION_MESSAGES, "en"),
  ko: createTranslator(COMPANION_MESSAGES, "ko"),
};

export function resolveCompanionLocale(locale: string | null | undefined): ConsoleLocale {
  return typeof locale === "string" && locale.toLowerCase().startsWith("ko") ? "ko" : "en";
}

export function getCompanionT(locale: string | null | undefined): Translate<CompanionMessageKey> {
  return translators[resolveCompanionLocale(locale)];
}
