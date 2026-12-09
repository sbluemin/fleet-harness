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

test("release fragments do not widen workspace checks", () => {
  const fragment = ".changelog.d/feat-the-world.md";
  const source = "runtime/fleet-screen/features/the-world/client/the-world.css";
  assert.equal(selectImpact([["A", fragment]], []).mode, "docs");
  assert.deepEqual(selectImpact([["A", fragment], ["M", source]], projects), impact(source));
});

test("the gate still runs the full suite for shared or unresolved input", () => {
  const fragment = ".changelog.d/feat-the-world.md";
  assert.equal(impact("docs/ci.md").mode, "docs");
  for (const files of [
    [], [fragment, "runtime/fleet-protocol/lifecycle/index.ts"], [fragment, "pnpm-lock.yaml"],
    ["runtime/fleet-core/features/example/shared/shape.ts"], [fragment, "scripts/unknown.mjs"],
    [".changelog.d/AGENTS.md"], [".changelog.d/nested/note.md"], [".changelog.d/config.json"],
  ]) assert.equal(impact(...files).mode, "all", JSON.stringify(files));
  assert.equal(selectImpact([["T", fragment]], projects).mode, "all");
});
