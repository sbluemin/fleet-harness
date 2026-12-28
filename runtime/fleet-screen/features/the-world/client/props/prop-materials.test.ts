import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PROP_MATERIALS } from "./prop-finish.js";

it("packs material kinds in the order the shader reads", () => {
  const packer = readFileSync(new URL("../../../../../../scripts/pack-world-prop.py", import.meta.url), "utf8");
  const [, list = ""] = /^KINDS = \(([^)]*)\)/m.exec(packer) ?? [];
  expect([...list.matchAll(/"(\w+)"/g)].map(match => match[1])).toEqual([...PROP_MATERIALS]);
});
