import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(import.meta.dirname, "mobile.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

function ruleProps(selector: string): Map<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  const props = new Map<string, string>();
  for (const decl of match?.[1]?.split(";") ?? []) {
    const colon = decl.indexOf(":");
    if (colon > 0) props.set(decl.slice(0, colon).trim(), decl.slice(colon + 1).trim());
  }
  return props;
}

describe("phone usage screen width", () => {
  it("lets the list shrink to the settings detail column so long window names cannot push it past the screen", () => {
    // .mobile-settings-detail is a grid with an implicit auto column; a grid item at min-width:auto widens that
    // column to its min-content, which the nowrap .quota-m-meter-label makes wider than a 360px phone.
    expect(ruleProps(".quota-m").get("min-width")).toBe("0");
    expect(ruleProps(".quota-m-meter-label").get("white-space")).toBe("nowrap");
  });
});
