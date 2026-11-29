import { describe, expect, it } from "vitest";

import { NAME_LIMIT, cleanName } from "../shell/names";

describe("cleanName", () => {
  it("collapses inner whitespace and trims the ends", () => {
    expect(cleanName("  Desk   Mac \n")).toBe("Desk Mac");
  });

  it("refuses a blank name", () => {
    expect(cleanName("")).toBeNull();
    expect(cleanName("   \t ")).toBeNull();
  });

  it("keeps the native 48 UTF-16 unit cap", () => {
    expect(NAME_LIMIT).toBe(48);
    expect(cleanName("가".repeat(48))).toBe("가".repeat(48));
    expect(cleanName("가".repeat(49))).toBeNull();
  });
});
