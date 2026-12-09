import assert from "node:assert/strict";
import { test } from "node:test";
import { selectImpact } from "./verify-pr-impact.mjs";

const core = "@fleet-console/core";
const web = "@fleet-console/web";
const screen = "@fleet-console/screen";
const ui = "@fleet-console/ui";
const desktop = "@dotobokuri/fleet-desktop";
const mobile = "@dotobokuri/fleet-mobile";
const console = "@dotobokuri/fleet-console";
const projects = [
  ["fleet-core", core], ["fleet-screen", screen], ["fleet-screen/foundation/ui", ui],
  ["fleet-web", web, screen], ["fleet-console", console, web, core],
  ["fleet-desktop", desktop, console], ["fleet-mobile", mobile, screen],
].map(([dir, name, ...deps]) => ({ dir: `runtime/${dir}`, name, deps: new Set(deps) }));
const impact = (...files) => selectImpact(files.map((file) => ["M", file]), projects);

test("a nested source change reaches manifest consumers and Core's packaged Console tests", () => {
  const result = impact("runtime/fleet-screen/foundation/ui/src/selection.ts");
  assert.equal(result.mode, "affected");
  assert.deepEqual(result.packages, [console, desktop, mobile, core, screen, ui, web].sort());
  assert.deepEqual(impact("runtime/fleet-mobile/app/index.tsx").packages, [mobile]);
});

test("the gate skips only known docs and runs the full suite for shared or unresolved input", () => {
  assert.equal(impact("docs/ci.md").mode, "docs");
  for (const files of [
    [], ["runtime/fleet-protocol/lifecycle/index.ts"], ["docs/ci.md", "pnpm-lock.yaml"],
    ["runtime/fleet-core/features/example/shared/shape.ts"], ["scripts/unknown.mjs"],
  ]) assert.equal(impact(...files).mode, "all", JSON.stringify(files));
  assert.equal(selectImpact([["T", "docs/ci.md"]], projects).mode, "all");
});
