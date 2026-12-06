import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

export const companionEn = {
  "companion.overlay.canvasAria": "Fleet Desktop Companion 3D Overlay",
  "companion.menu.aria": "Companion actions",
  "companion.menu.snooze": "Hide for now",
  "companion.menu.gatherToEdge": "Gather to edge",
  "companion.menu.resetPositions": "Reset positions",
  "companion.menu.stepAside": "Step aside",
} as const;

export type CompanionMessageKey = keyof typeof companionEn;

export const companionKo: Record<CompanionMessageKey, string> = {
  "companion.overlay.canvasAria": "Fleet 데스크톱 컴패니언 3D 오버레이",
  "companion.menu.aria": "컴패니언 메뉴",
  "companion.menu.snooze": "잠시 숨기기",
  "companion.menu.gatherToEdge": "가장자리로 모으기",
  "companion.menu.resetPositions": "배치 초기화",
  "companion.menu.stepAside": "비켜주기",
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
