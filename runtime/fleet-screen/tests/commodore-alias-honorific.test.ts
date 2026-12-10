import { createTranslator } from "@fleet-console/i18n/translate";
import { describe, expect, it } from "vitest";

import { CORE_MESSAGES, type CoreMessageKey } from "../core/client/src/i18n/messages/index.js";
import { commodoreEn, commodoreKo } from "../features/commodore/client/i18n/index.js";

// 사령관 이름 자리({name})는 사람이 정한 별칭 · Theater 이름 · 기본값 '사령관'이 그대로 들어온다.
// 고정 문구가 호칭을 다시 붙이면 "보드 사령관 사령관에게 지시"처럼 겹치므로, 호칭은 이름 쪽에만 둔다.
const NAME_KEYS = [
  "commandBoard.card.dispatching",
  "commandBoard.card.instructHeading",
  "commandBoard.card.promptAria",
  "commandBoard.card.sendAria",
  "commandBoard.toast.sent",
  "commandBoard.toast.sentNew",
  "commanderTab.chatPill.commodore",
] as const satisfies readonly CoreMessageKey[];

const ALIASES = ["보드 사령관", "사령관", "콘솔 통합 사령관", "fleet-harness", "Board Commodore", "Commodore"];

describe("commodore alias honorific", () => {
  for (const locale of ["ko", "en"] as const) {
    const t = createTranslator(CORE_MESSAGES, locale);

    it(`${locale}: 별칭을 자르지 않고 그대로 보이며 호칭이 겹치지 않는다`, () => {
      for (const key of NAME_KEYS) {
        for (const alias of ALIASES) {
          const text = t(key, { name: alias, title: "목표" });
          expect(text, `${key} ← ${alias}`).toContain(alias);
          expect(text, `${key} ← ${alias}`).not.toMatch(/사령관\s*사령관|Commodore\s+Commodore/);
        }
      }
    });

    it(`${locale}: 이름 자리 바로 뒤에 고정 호칭을 붙이지 않는다`, () => {
      for (const key of NAME_KEYS) {
        expect(CORE_MESSAGES[locale][key], key).not.toMatch(/\{name\}\s*(사령관|Commodore)/);
      }
    });
  }

  it("사이드바 사령관 표식도 {theater} 자리의 별칭 뒤에 고정 호칭을 붙이지 않는다", () => {
    const t = createTranslator({ en: commodoreEn, ko: commodoreKo }, "ko");
    for (const alias of ALIASES) {
      const text = t("commodore.mark.open", { theater: alias });
      expect(text, alias).toContain(alias);
      expect(text, alias).not.toMatch(/사령관\s*사령관/);
    }
    expect(t("commodore.mark.open", { theater: "보드 사령관" })).toBe("보드 사령관 대화 열기");
  });

  it("ko: 카드 인스펙터 헤더와 전송 버튼이 별칭 뒤에 조사만 붙인다", () => {
    const t = createTranslator(CORE_MESSAGES, "ko");
    expect(t("commandBoard.card.instructHeading", { name: "보드 사령관" })).toBe("보드 사령관에게 지시");
    expect(t("commandBoard.card.sendAria", { name: "보드 사령관" })).toBe("보드 사령관에게 지시 보내기");
    expect(t("commanderTab.chatPill.commodore", { name: "보드 사령관" })).toBe("보드 사령관 대화 열기");
  });
});
