import { describe, expect, it, vi } from "vitest";

import { reportShellChrome } from "../core/client/src/chrome/mobile/mobile-chrome.js";
import { closeMobileSheets, popMobileSheet, pushMobileSheet } from "../core/client/src/chrome/mobile/mobile-store.js";
import { reportMobileChrome } from "../core/client/src/integration/mobile-appearance-store.js";

vi.mock("../core/client/src/integration/mobile-appearance-store.js", () => ({ reportMobileChrome: vi.fn() }));

describe("drawer status bar", () => {
  it("uses the drawer's own face, switching to the scrim only while a bottom sheet covers it", () => {
    try {
      pushMobileSheet({ kind: "drawer" });
      reportShellChrome();
      expect(reportMobileChrome).toHaveBeenLastCalledWith("bg", "surface");
      pushMobileSheet({ kind: "create" });
      reportShellChrome();
      expect(reportMobileChrome).toHaveBeenLastCalledWith("scrim", "surface");
      popMobileSheet();
      reportShellChrome();
      expect(reportMobileChrome).toHaveBeenLastCalledWith("bg", "surface");
    } finally {
      closeMobileSheets();
    }
    reportShellChrome();
    expect(reportMobileChrome).toHaveBeenLastCalledWith("bg", "bg");
  });
});
