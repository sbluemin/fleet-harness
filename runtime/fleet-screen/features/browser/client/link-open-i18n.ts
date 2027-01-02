import type { ConsoleLocale } from "@fleet-console/i18n";
import { createTranslator } from "@fleet-console/i18n/translate";

import { browserEn, browserKo } from "./i18n.js";

/**
 * 링크 선택 카드의 말. 카드는 Session 안(채팅·CLI·Shell)과 Session 밖 Console이 함께 쓰므로
 * 브라우저 기능이 소유한다. 일시 중지·Desktop 전용 안내는 브라우저 공용 말을 그대로 빌린다.
 */
const linkOpenEn = {
  "terminal.link.cardAria": "Choose where to open this link",
  "terminal.link.withCommodore": "Open with this Commodore",
  "terminal.link.withCommodoreHelp": "Open a new tab you can mention with @ in this chat",
  "terminal.link.objectiveRecordBrowser": "Fleet Browser",
  "terminal.link.objectiveRecordBrowserHelp": "Open in the default space",
  "terminal.link.webBrowser": "My Browser",
  "terminal.link.webBrowserHelp": "Opens in this computer's default browser",
} as const;

const linkOpenKo: Record<keyof typeof linkOpenEn, string> = {
  "terminal.link.cardAria": "이 링크를 어디서 열지 고르기",
  "terminal.link.withCommodore": "이 사령관과 열기",
  "terminal.link.withCommodoreHelp": "새 탭을 열고 이 대화에서 @로 지정해요",
  "terminal.link.objectiveRecordBrowser": "플릿 브라우저",
  "terminal.link.objectiveRecordBrowserHelp": "기본 스페이스에서 혼자 열어요",
  "terminal.link.webBrowser": "내 브라우저",
  "terminal.link.webBrowserHelp": "이 컴퓨터의 기본 브라우저에서 열어요",
};

const messages = {
  en: { ...linkOpenEn, "terminal.browser.shared": browserEn["terminal.browser.shared"], "terminal.browser.desktopOnly": browserEn["terminal.browser.desktopOnly"], "terminal.browser.viewerLink": browserEn["terminal.browser.viewerLink"], "terminal.browser.unmanaged": browserEn["terminal.browser.unmanaged"], "terminal.browser.managerDisconnected": browserEn["terminal.browser.managerDisconnected"], "terminal.browser.machineOff": browserEn["terminal.browser.machineOff"] },
  ko: { ...linkOpenKo, "terminal.browser.shared": browserKo["terminal.browser.shared"], "terminal.browser.desktopOnly": browserKo["terminal.browser.desktopOnly"], "terminal.browser.viewerLink": browserKo["terminal.browser.viewerLink"], "terminal.browser.unmanaged": browserKo["terminal.browser.unmanaged"], "terminal.browser.managerDisconnected": browserKo["terminal.browser.managerDisconnected"], "terminal.browser.machineOff": browserKo["terminal.browser.machineOff"] },
};
const translators = { en: createTranslator(messages, "en"), ko: createTranslator(messages, "ko") };

export function getLinkOpenT(locale: ConsoleLocale | undefined) { return translators[locale ?? "en"]; }
