import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { DESKTOP_PACKAGE_PATHS, setDesktopVersion } from "./set-desktop-version.mjs";

test("targets both fleet-desktop and fleet-desktop-newer package manifests", () => {
  const suffixes = DESKTOP_PACKAGE_PATHS.map((p) => p.replace(/\\/g, "/"));
  assert.ok(suffixes.some((p) => p.endsWith("/runtime/fleet-desktop/package.json")));
  assert.ok(suffixes.some((p) => p.endsWith("/runtime/fleet-desktop-newer/package.json")));
  assert.equal(suffixes.length, 2);
});

test("writes the same version into both desktop manifests and rejects invalid versions", () => {
  const root = mkdtempSync(path.join(tmpdir(), "fleet-set-desktop-ver-"));
  try {
    const legacy = path.join(root, "fleet-desktop.json");
    const newer = path.join(root, "fleet-desktop-newer.json");
    writeFileSync(legacy, '{\n  "name": "@dotobokuri/fleet-desktop",\n  "version": "0.94.0"\n}\n');
    writeFileSync(newer, '{\n  "name": "@dotobokuri/fleet-desktop-newer",\n  "version": "0.94.0"\n}\n');

    setDesktopVersion("0.95.2", [legacy, newer]);
    assert.equal(JSON.parse(readFileSync(legacy, "utf8")).version, "0.95.2");
    assert.equal(JSON.parse(readFileSync(newer, "utf8")).version, "0.95.2");

    assert.throws(() => setDesktopVersion("v0.95.2", [legacy, newer]), /Usage:/);
    assert.throws(() => setDesktopVersion("", [legacy, newer]), /Usage:/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
