import { describe, expect, it } from "vitest";

import { getT } from "../features/quota/client/i18n/index.js";
import { creditBalanceText } from "../features/quota/client/quota-panel.js";

describe("quota credit balance chip", () => {
  it("formats the decimal balance per locale", () => {
    expect(creditBalanceText({ unlimited: false, balance: "54012.3456000000" }, "ko", getT("ko"))).toBe("크레딧 54,012.35");
    expect(creditBalanceText({ unlimited: false, balance: "0" }, "en", getT("en"))).toBe("Credits 0");
  });

  it("names unlimited credits instead of a number", () => {
    expect(creditBalanceText({ unlimited: true }, "ko", getT("ko"))).toBe("크레딧 무제한");
    expect(creditBalanceText({ unlimited: true }, "en", getT("en"))).toBe("Unlimited credits");
  });
});
