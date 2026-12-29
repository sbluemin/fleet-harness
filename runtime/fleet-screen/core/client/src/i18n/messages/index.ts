import { chromeEn, chromeKo } from "./chrome.js";
import { commandBoardEn, commandBoardKo } from "./command-board.js";
import { commonEn, commonKo } from "./common.js";
import { pagesEn, pagesKo } from "./pages.js";
import { screenEn, screenKo } from "./screen.js";
import { theaterInboxEn, theaterInboxKo } from "./theater-inbox.js";
import { workbenchEn, workbenchKo } from "./workbench.js";

export const CORE_MESSAGES = {
  en: { ...commonEn, ...chromeEn, ...screenEn, ...commandBoardEn, ...workbenchEn, ...pagesEn, ...theaterInboxEn },
  ko: { ...commonKo, ...chromeKo, ...screenKo, ...commandBoardKo, ...workbenchKo, ...pagesKo, ...theaterInboxKo },
} as const;

export type CoreMessageKey = keyof typeof CORE_MESSAGES.en;
