import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkOldShellNodeFloor, judgeEnginesNodeRange, judgeTsupNodeTarget } from "./check-old-shell-node-floor.mjs";

function withFixture({ enginesNode, tsupConfig }, run) {
  const root = mkdtempSync(path.join(tmpdir(), "node-floor-fixture-"));
  try {
    const consoleDir = path.join(root, "runtime/fleet-console");
    const coreDir = path.join(root, "runtime/fleet-core");
    mkdirSync(consoleDir, { recursive: true });
    mkdirSync(coreDir, { recursive: true });
    const manifest = enginesNode === undefined
      ? { name: "@dotobokuri/fleet-console" }
      : { name: "@dotobokuri/fleet-console", engines: { node: enginesNode } };
    writeFileSync(path.join(consoleDir, "package.json"), JSON.stringify(manifest, null, 2));
    writeFileSync(path.join(coreDir, "tsup.config.ts"), tsupConfig);
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the repository itself satisfies the old-shell Node 22.23.1 floor", () => {
  const result = checkOldShellNodeFloor();
  assert.equal(result.ok, true, `expected ok, got: ${result.problems.join("; ")}`);
});

test("accepts engines.node <= 22.23.1 and tsup target <= node22", () => {
  assert.equal(judgeEnginesNodeRange(">=20.19.0").ok, true);
  assert.equal(judgeEnginesNodeRange(">=22.23.1").ok, true);
  assert.equal(judgeTsupNodeTarget("node20").ok, true);
  assert.equal(judgeTsupNodeTarget("node22").ok, true);
  assert.equal(judgeTsupNodeTarget("node22.23.1").ok, true);
});

test("fails when engines.node is raised above 22.23.1", () => {
  for (const raised of [">=22.23.2", ">=22.24.0", ">=24.0.0"]) {
    withFixture(
      {
        enginesNode: raised,
        tsupConfig: 'export default defineConfig([{ target: "node20" }]);\n',
      },
      (root) => {
        const result = checkOldShellNodeFloor(root);
        assert.equal(result.ok, false, `expected ${raised} to fail`);
        assert.match(result.problems[0], /22\.23\.1/);
      },
    );
  }
});

test("fails closed on unrecognized engines.node range formats", () => {
  for (const unsupported of ["^22.0.0", ">=22", ">=20.19.0 <24.0.0", "*", "22.23.1", ""]) {
    const result = judgeEnginesNodeRange(unsupported);
    assert.equal(result.ok, false, `expected format "${unsupported}" to fail closed`);
  }
});

test("fails when fleet-core tsup target is raised above node22 or cannot be statically judged", () => {
  for (const badConfig of [
    'export default defineConfig([{ target: "node24" }]);\n',
    'export default defineConfig([{ target: "node22.24" }]);\n',
    'export default defineConfig([{ target: ["node20", "node23"] }]);\n',
    'export default defineConfig([{ target: "es2022" }]);\n',
    "export default defineConfig([{}]);\n",
    "const t = process.env.TARGET; export default defineConfig([{ target: t }]);\n",
  ]) {
    withFixture(
      {
        enginesNode: ">=20.19.0",
        tsupConfig: badConfig,
      },
      (root) => {
        const result = checkOldShellNodeFloor(root);
        assert.equal(result.ok, false, `expected config to fail: ${badConfig.trim()}`);
      },
    );
  }
});
