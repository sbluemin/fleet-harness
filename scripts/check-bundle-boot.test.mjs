import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const CHECK_SCRIPT = path.join(SCRIPTS_DIR, "check-bundle-boot.mjs");

const tempDirs = [];

function makeDistFixture(docs) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fleet-bundle-boot-test-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  for (const [htmlName, entryName, entryCode, srcPrefix = "/assets/"] of docs) {
    writeFileSync(
      path.join(dir, htmlName),
      `<!doctype html><html><body><div id="app"></div><script type="module" src="${srcPrefix}${entryName}"></script></body></html>`,
      "utf8",
    );
    writeFileSync(path.join(dir, "assets", entryName), entryCode, "utf8");
  }
  return dir;
}

function runCheck(args) {
  return spawnSync(process.execPath, [CHECK_SCRIPT, ...args], { encoding: "utf8" });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("shared check-bundle-boot script", () => {
  it("passes on a clean /console/ entry and fails on top-level TDZ ReferenceError", () => {
    const cleanDir = makeDistFixture([
      [
        "index.html",
        "entry.mjs",
        `
          const root = document.getElementById("app");
          if (root) throw new Error("smoke harness must not mount #app");
          export const ok = typeof window !== "undefined";
        `,
        "/console/assets/",
      ],
    ]);
    const pass = runCheck(["--dist", cleanDir]);
    assert.equal(pass.status, 0, pass.stderr);
    assert.match(pass.stdout, /Bundle boot smoke passed \(index\.html: assets\/entry\.mjs/);

    const tdzDir = makeDistFixture([
      [
        "index.html",
        "entry.mjs",
        `
          const broken = { id: LATER_MOBILE_CONST };
          const LATER_MOBILE_CONST = "mobile-tdz";
          export { broken };
        `,
        "/console/assets/",
      ],
    ]);
    const fail = runCheck(["--dist", tdzDir]);
    assert.notEqual(fail.status, 0);
    assert.match(fail.stderr, /ReferenceError/);
    assert.match(fail.stderr, /LATER_MOBILE_CONST/);
  });

  it("evaluates multiple Desktop HTML entries and allows only the #app mount-root guard with --allow-missing-root", () => {
    const cleanDesktopDir = makeDistFixture([
      [
        "index.html",
        "main.mjs",
        `
          const rootEl = document.getElementById("app");
          if (!rootEl) throw new Error("Desktop screen mount root #app is missing.");
        `,
      ],
      [
        "companion-overlay.html",
        "overlay.mjs",
        `
          if (document.getElementById("app") !== null) {
            throw new Error("should not mount");
          }
        `,
      ],
    ]);
    const pass = runCheck([
      "--dist",
      cleanDesktopDir,
      "--html",
      "index.html",
      "--html",
      "companion-overlay.html",
      "--allow-missing-root",
    ]);
    assert.equal(pass.status, 0, pass.stderr);
    assert.match(pass.stdout, /index\.html: assets\/main\.mjs/);
    assert.match(pass.stdout, /companion-overlay\.html: assets\/overlay\.mjs/);

    // Without --allow-missing-root, the missing-root throw still fails.
    const strictFail = runCheck(["--dist", cleanDesktopDir, "--html", "index.html"]);
    assert.notEqual(strictFail.status, 0);
    assert.match(strictFail.stderr, /Desktop screen mount root #app is missing/);
  });

  it("fails under --allow-missing-root on top-level TDZ in a secondary HTML entry or on non-mount-root errors", () => {
    const secondaryTdzDir = makeDistFixture([
      [
        "index.html",
        "main.mjs",
        `
          const rootEl = document.getElementById("app");
          if (!rootEl) throw new Error("Desktop screen mount root #app is missing.");
        `,
      ],
      [
        "companion-chat.html",
        "chat.mjs",
        `
          const value = LATER_DESKTOP_CONST;
          const LATER_DESKTOP_CONST = "desktop-tdz";
          export { value };
        `,
      ],
    ]);
    const tdzFail = runCheck([
      "--dist",
      secondaryTdzDir,
      "--html",
      "index.html",
      "--html",
      "companion-chat.html",
      "--allow-missing-root",
    ]);
    assert.notEqual(tdzFail.status, 0);
    assert.match(tdzFail.stderr, /ReferenceError/);
    assert.match(tdzFail.stderr, /LATER_DESKTOP_CONST/);

    const otherErrorDir = makeDistFixture([
      [
        "index.html",
        "main.mjs",
        `
          document.getElementById("app");
          throw new Error("unrelated top-level crash");
        `,
      ],
    ]);
    const otherFail = runCheck(["--dist", otherErrorDir, "--html", "index.html", "--allow-missing-root"]);
    assert.notEqual(otherFail.status, 0);
    assert.match(otherFail.stderr, /unrelated top-level crash/);
  });
});
