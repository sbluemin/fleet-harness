import { useMemo, useSyncExternalStore } from "react";

import type { ConsoleLocale, Translate } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

import { useDeviceDisplaySettingsStore } from "../../../../features/settings/client/global-settings-store.js";
import { resolveConsoleLanguage } from "../../../../features/updates/client/whatsnew-i18n.js";
import type { ConsoleLanguagePreference } from "../integration/types.js";
import { LOCALE_STORAGE_KEY, type ScreenStorage } from "../runtime/screen-storage.js";
import { getScreenStorage } from "../runtime/screen-runtime.js";
import { CORE_MESSAGES, type CoreMessageKey } from "./messages/index.js";
import { MOBILE_MESSAGES } from "./mobile-messages.js";

const translators: Record<ConsoleLocale, Translate<CoreMessageKey>> = {
  en: createTranslator(CORE_MESSAGES, "en"),
  ko: createTranslator(CORE_MESSAGES, "ko"),
};

function parseStoredLocale(raw: string | null): ConsoleLocale | null {
  return raw === "en" || raw === "ko" ? raw : null;
}

/**
 * 화면 표시 언어 결정(지휘관 결정):
 * 기기 키 `fleet-console.locale` → 서버 전역 설정 언어 → `navigator.language`.
 */
export function resolveDeviceLocale(
  serverPreference?: ConsoleLanguagePreference | null,
  storage: ScreenStorage = getScreenStorage(),
): ConsoleLocale {
  const stored = parseStoredLocale(storage.device.get(LOCALE_STORAGE_KEY));
  if (stored !== null) return stored;
  if (serverPreference === "en" || serverPreference === "ko") return serverPreference;
  return resolveConsoleLanguage("auto");
}

/** 기기 표시 언어를 기록한다(`shell.setLocale` 구독자가 즉시 따라간다). */
export function setDeviceLocale(
  locale: ConsoleLocale,
  storage: ScreenStorage = getScreenStorage(),
): void {
  storage.device.set(LOCALE_STORAGE_KEY, locale);
}

/** 기기 표시 언어 고정을 해제해 서버 설정·시스템 언어 해석으로 되돌린다. */
export function clearDeviceLocale(
  storage: ScreenStorage = getScreenStorage(),
): void {
  storage.device.set(LOCALE_STORAGE_KEY, null);
}

function subscribeDeviceLocale(listener: () => void): () => void {
  return getScreenStorage().device.subscribe(LOCALE_STORAGE_KEY, listener);
}

function getStoredDeviceLocale(): ConsoleLocale | null {
  return parseStoredLocale(getScreenStorage().device.get(LOCALE_STORAGE_KEY));
}

export function useConsoleLocale(): ConsoleLocale {
  const deviceLocale = useSyncExternalStore(subscribeDeviceLocale, getStoredDeviceLocale, () => null);
  const displaySettings = useDeviceDisplaySettingsStore();
  if (deviceLocale !== null) return deviceLocale;
  return resolveConsoleLanguage(displaySettings.state?.language ?? "auto");
}

const mobileMessages = {
  en: { ...CORE_MESSAGES.en, ...MOBILE_MESSAGES.en },
  ko: { ...CORE_MESSAGES.ko, ...MOBILE_MESSAGES.ko },
};
const mobileTranslators: Record<ConsoleLocale, Translate<CoreMessageKey>> = {
  en: createTranslator(mobileMessages, "en"),
  ko: createTranslator(mobileMessages, "ko"),
};

export function useT(mobile = false): Translate<CoreMessageKey> {
  const locale = useConsoleLocale();
  return useMemo(() => getT(locale, mobile), [locale, mobile]);
}

export function getT(locale: ConsoleLocale, mobile = false): Translate<CoreMessageKey> {
  return (mobile ? mobileTranslators : translators)[locale];
}

export type { CoreMessageKey };
export { CORE_MESSAGES } from "./messages/index.js";
export { diagramHydratorLabels, markdownCopyOptions } from "./ui.js";
export { formatAbsoluteDateTime, formatDate, formatRelativeTime } from "@fleet-console/i18n/format";
export { renderMessage, translateServerError } from "./ui.js";
