import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { checkPackageBoundary } from "./check-package-boundary.mjs";

const BASE_MANIFESTS = {
  "runtime/fleet-protocol/package.json": JSON.stringify({
    name: "@fleet-console/protocol",
    exports: {
      "./api/contract": "./api/contract.ts",
      "./desktop": "./desktop/index.ts",
      "./desktop/brand": "./desktop/brand.ts",
      "./lifecycle": "./lifecycle/index.ts",
    },
  }),
  "runtime/fleet-protocol/foundation/lifecycle/package.json": JSON.stringify({
    name: "@fleet-console/lifecycle",
    exports: { ".": "./index.ts" },
  }),
  "runtime/fleet-openui/package.json": JSON.stringify({
    name: "@fleet-console/openui",
    exports: { "./actions": "./actions.ts" },
  }),
  "runtime/fleet-core/package.json": JSON.stringify({
    name: "@fleet-console/core",
    exports: { ".": "./index.ts" },
  }),
  "runtime/fleet-core/foundation/process/package.json": JSON.stringify({
    name: "@fleet-console/process",
    exports: { ".": { import: "./dist/index.js" } },
  }),
  "runtime/fleet-screen/package.json": JSON.stringify({
    name: "@fleet-console/screen",
    exports: { "./entry": "./entry.ts" },
  }),
  "runtime/fleet-web/package.json": JSON.stringify({
    name: "@fleet-console/web",
    exports: { ".": "./src/main.ts" },
  }),
  "runtime/fleet-desktop/package.json": JSON.stringify({
    name: "@dotobokuri/fleet-desktop",
  }),
  "runtime/fleet-console/package.json": JSON.stringify({
    name: "@dotobokuri/fleet-console",
    exports: { "./cli": "./dist/cli.mjs" },
  }),
};

function withFixture(files, run) {
  const root = mkdtempSync(path.join(tmpdir(), "pkg-boundary-fixture-"));
  try {
    for (const [rel, content] of Object.entries({ ...BASE_MANIFESTS, ...files })) {
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("R1: fleet-protocol fails on npm, non-Node-only Node built-in, outside workspace, and screen importing Node-only protocol", () => {
  withFixture(
    {
      "runtime/fleet-protocol/api/contract.ts": [
        'import { z } from "zod";',
        'import fs from "node:fs";',
        'import { x } from "@fleet-console/core";',
        "export { z, fs, x };",
      ].join("\n"),
      "runtime/fleet-protocol/foundation/lifecycle/index.ts": 'import fs from "node:fs"; export const ok = fs;',
      "runtime/fleet-protocol/desktop/index.ts": 'import path from "node:path"; export const p = path;',
      "runtime/fleet-protocol/desktop/brand.ts": "export const BRAND = 'fleet';",
      "runtime/fleet-screen/entry.ts": [
        'import { p } from "@fleet-console/protocol/desktop";',
        'import { ok } from "@fleet-console/lifecycle";',
        'import { BRAND } from "@fleet-console/protocol/desktop/brand";',
        "export { p, ok, BRAND };",
      ].join("\n"),
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R1", from: "runtime/fleet-protocol/api/contract.ts", to: "node:fs" },
          { rule: "R1", from: "runtime/fleet-protocol/api/contract.ts", to: "runtime/fleet-core/index.ts" },
          { rule: "R1", from: "runtime/fleet-protocol/api/contract.ts", to: "zod" },
          { rule: "R1", from: "runtime/fleet-screen/entry.ts", to: "runtime/fleet-protocol/desktop/index.ts" },
          { rule: "R1", from: "runtime/fleet-screen/entry.ts", to: "runtime/fleet-protocol/foundation/lifecycle/index.ts" },
        ],
      );
    },
  );
});

test("R2: fleet-core fails when importing fleet-screen or fleet-mobile via workspace specifier or relative path, and allows protocol and openui", () => {
  withFixture(
    {
      "runtime/fleet-core/index.ts": [
        'import { a } from "@fleet-console/protocol/api/contract";',
        'import { b } from "@fleet-console/openui/actions";',
        'import { c } from "@fleet-console/screen/entry";',
        'import { d } from "../fleet-screen/local.js";',
        'import { m } from "../fleet-mobile/local.js";',
        "export { a, b, c, d, m };",
      ].join("\n"),
      "runtime/fleet-screen/local.ts": "export const d = 1;",
      "runtime/fleet-mobile/local.ts": "export const m = 1;",
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R2", from: "runtime/fleet-core/index.ts", to: "runtime/fleet-mobile/local.ts" },
          { rule: "R2", from: "runtime/fleet-core/index.ts", to: "runtime/fleet-screen/entry.ts" },
          { rule: "R2", from: "runtime/fleet-core/index.ts", to: "runtime/fleet-screen/local.ts" },
        ],
      );
    },
  );
});

test("R3: fleet-screen fails when importing nested fleet-core package, fleet-console, or fleet-mobile, and allows openui and pure protocol", () => {
  withFixture(
    {
      "runtime/fleet-screen/entry.ts": [
        'import { a } from "@fleet-console/protocol/api/contract";',
        'import { b } from "@fleet-console/openui/actions";',
        'import { c } from "@fleet-console/process";',
        'import { d } from "@dotobokuri/fleet-console/cli";',
        'import { m } from "../fleet-mobile/local.js";',
        "export { a, b, c, d, m };",
      ].join("\n"),
      "runtime/fleet-mobile/local.ts": "export const m = 1;",
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R3", from: "runtime/fleet-screen/entry.ts", to: "runtime/fleet-console/dist/cli.mjs" },
          { rule: "R3", from: "runtime/fleet-screen/entry.ts", to: "runtime/fleet-core/foundation/process/dist/index.js" },
          { rule: "R3", from: "runtime/fleet-screen/entry.ts", to: "runtime/fleet-mobile/local.ts" },
        ],
      );
    },
  );
});

test("R4: entry points (fleet-web, desktop renderer) allow screen/protocol/self and fail on core", () => {
  withFixture(
    {
      "runtime/fleet-web/src/main.ts": [
        'import { a } from "@fleet-console/screen/entry";',
        'import { b } from "@fleet-console/protocol/api/contract";',
        'import { c } from "@fleet-console/core";',
        "export { a, b, c };",
      ].join("\n"),
      "runtime/fleet-desktop/screen/app.ts": [
        'import { a } from "@fleet-console/screen/entry";',
        'import { c } from "@fleet-console/process";',
        "export { a, c };",
      ].join("\n"),
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R4", from: "runtime/fleet-desktop/screen/app.ts", to: "runtime/fleet-core/foundation/process/dist/index.js" },
          { rule: "R4", from: "runtime/fleet-web/src/main.ts", to: "runtime/fleet-core/index.ts" },
        ],
      );
    },
  );
});

test("fleet-mobile (including web/ and src/web/, without package.json) forbids screen, core, openui, Node-only protocol, and undeclared exports", () => {
  withFixture(
    {
      "runtime/fleet-screen/local.ts": "export const local = 1;",
      "runtime/fleet-mobile/web/main.ts": [
        'import { ok } from "@fleet-console/protocol/api/contract";',
        'import { screenEntry } from "@fleet-console/screen/entry";',
        'import { local } from "../../fleet-screen/local.js";',
        'import { core } from "@fleet-console/core";',
        'import { openui } from "@fleet-console/openui/actions";',
        'import { nodeProto } from "@fleet-console/protocol/desktop";',
        'import { undeclared } from "@fleet-console/protocol/api/undeclared";',
        "export { ok, screenEntry, local, core, openui, nodeProto, undeclared };",
      ].join("\n"),
      "runtime/fleet-mobile/src/web/entry.ts": 'import { a } from "@fleet-console/screen/entry"; export { a };',
      "runtime/fleet-mobile/helper.ts": 'import { a } from "@fleet-console/screen/entry"; export { a };',
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "exports", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-protocol/api/undeclared" },
          { rule: "R1", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-protocol/desktop/index.ts" },
          { rule: "R4", from: "runtime/fleet-mobile/helper.ts", to: "runtime/fleet-screen/entry.ts" },
          { rule: "R4", from: "runtime/fleet-mobile/src/web/entry.ts", to: "runtime/fleet-screen/entry.ts" },
          { rule: "R4", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-core/index.ts" },
          { rule: "R4", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-screen/entry.ts" },
          { rule: "R4", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-screen/local.ts" },
          { rule: "R6", from: "runtime/fleet-mobile/web/main.ts", to: "runtime/fleet-openui/actions.ts" },
        ],
      );
    },
  );
});

test("R5: Desktop main process allows fleet-protocol (including Node-only) and self, and fails on fleet-core and fleet-screen", () => {
  withFixture(
    {
      "runtime/fleet-desktop/src/main.ts": [
        'import { ok } from "@fleet-console/lifecycle";',
        'import { p } from "@fleet-console/protocol/desktop";',
        'import { badCore } from "@fleet-console/process";',
        'import { badScreen } from "@fleet-console/screen/entry";',
        "export { ok, p, badCore, badScreen };",
      ].join("\n"),
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R5", from: "runtime/fleet-desktop/src/main.ts", to: "runtime/fleet-core/foundation/process/dist/index.js" },
          { rule: "R5", from: "runtime/fleet-desktop/src/main.ts", to: "runtime/fleet-screen/entry.ts" },
        ],
      );
    },
  );
});

test("Desktop bridge allows browser-safe fleet-protocol and self, and fails on fleet-screen and Node-only protocol", () => {
  withFixture(
    {
      "runtime/fleet-protocol/desktop/index.ts": 'import path from "node:path"; export const p = path;',
      "runtime/fleet-desktop/bridge/actions.ts": [
        'import { b } from "@fleet-console/protocol/api/contract";',
        'import { p } from "@fleet-console/protocol/desktop";',
        'import { a } from "@fleet-console/screen/entry";',
        "export { a, b, p };",
      ].join("\n"),
      "runtime/fleet-desktop/preload/index.ts": 'import { a } from "@fleet-console/screen/entry"; export { a };',
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R1", from: "runtime/fleet-desktop/bridge/actions.ts", to: "runtime/fleet-protocol/desktop/index.ts" },
          { rule: "R5", from: "runtime/fleet-desktop/bridge/actions.ts", to: "runtime/fleet-screen/entry.ts" },
          { rule: "R5", from: "runtime/fleet-desktop/preload/index.ts", to: "runtime/fleet-screen/entry.ts" },
        ],
      );
    },
  );
});

test("R6: fleet-openui allows npm only, forbids workspace and Node built-ins, and forbids protocol and Desktop main from importing it", () => {
  withFixture(
    {
      "runtime/fleet-openui/actions.ts": [
        'import { marked } from "marked";',
        'import fs from "node:fs";',
        'import { a } from "@fleet-console/protocol/api/contract";',
        "export { marked, fs, a };",
      ].join("\n"),
      "runtime/fleet-protocol/api/contract.ts": 'import { x } from "@fleet-console/openui/actions"; export { x };',
      "runtime/fleet-desktop/src/main.ts": 'import { y } from "@fleet-console/openui/actions"; export { y };',
      "runtime/fleet-core/index.ts": 'import { z } from "@fleet-console/openui/actions"; export { z };',
      "runtime/fleet-screen/entry.ts": 'import { w } from "@fleet-console/openui/actions"; export { w };',
    },
    (root) => {
      const result = checkPackageBoundary({ rootDir: root, allowlist: [] });
      assert.equal(result.ok, false);
      assert.deepEqual(
        result.unexpected.map(({ rule, from, to }) => ({ rule, from, to })),
        [
          { rule: "R6", from: "runtime/fleet-desktop/src/main.ts", to: "runtime/fleet-openui/actions.ts" },
          { rule: "R6", from: "runtime/fleet-openui/actions.ts", to: "node:fs" },
          { rule: "R6", from: "runtime/fleet-openui/actions.ts", to: "runtime/fleet-protocol/api/contract.ts" },
          { rule: "R6", from: "runtime/fleet-protocol/api/contract.ts", to: "runtime/fleet-openui/actions.ts" },
        ],
      );
    },
  );
});

test("allowlist admits listed violations and fails when an allowlist entry becomes stale", () => {
  const entry = {
    rule: "R5",
    from: "runtime/fleet-desktop/src/main.ts",
    to: "runtime/fleet-core/foundation/process/dist/index.js",
    owner: "desktop",
  };
  withFixture(
    {
      "runtime/fleet-desktop/src/main.ts": 'import { x } from "@fleet-console/process"; export { x };',
    },
    (root) => {
      const allowed = checkPackageBoundary({ rootDir: root, allowlist: [entry] });
      assert.equal(allowed.ok, true);
      assert.equal(allowed.unexpected.length, 0);
      assert.equal(allowed.stale.length, 0);
    },
  );

  withFixture(
    {
      "runtime/fleet-desktop/src/main.ts": "export const clean = 1;",
    },
    (root) => {
      const staleResult = checkPackageBoundary({ rootDir: root, allowlist: [entry] });
      assert.equal(staleResult.ok, false);
      assert.deepEqual(staleResult.stale, [entry]);
    },
  );
});
