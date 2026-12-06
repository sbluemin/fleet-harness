import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHECK_SCRIPT = path.join(WEB_ROOT, "scripts", "check-bundle-boot.mjs");

const tempDirs: string[] = [];

function makeDistFixture(entryCode: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fleet-web-bundle-boot-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "assets"), { recursive: true });
  writeFileSync(
    path.join(dir, "index.html"),
    '<!doctype html><html><body><div id="app"></div><script type="module" src="/console/assets/entry.mjs"></script></body></html>',
    "utf8",
  );
  writeFileSync(path.join(dir, "assets", "entry.mjs"), entryCode, "utf8");
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("fleet-web bundle boot smoke script", () => {
  it("passes when the built entry evaluates cleanly without top-level exceptions", () => {
    const dir = makeDistFixture(`
      const root = document.querySelector("#app");
      if (root) throw new Error("smoke harness must not mount #app");
      export const ok = typeof window !== "undefined" && typeof matchMedia === "function";
    `);
    const output = execFileSync(process.execPath, [CHECK_SCRIPT, "--dist", dir], { encoding: "utf8" });
    expect(output).toContain("Bundle boot smoke passed");
  });

  it("fails immediately on top-level TDZ ReferenceError in the built bundle", () => {
    const dir = makeDistFixture(`
      const broken = { id: LATER_CONST };
      const LATER_CONST = "objective-fresh";
      export { broken };
    `);
    let stderr = "";
    let failed = false;
    try {
      execFileSync(process.execPath, [CHECK_SCRIPT, "--dist", dir], { encoding: "utf8", stdio: "pipe" });
    } catch (error) {
      failed = true;
      stderr = String((error as { stderr?: unknown }).stderr ?? "");
    }
    expect(failed).toBe(true);
    expect(stderr).toContain("ReferenceError");
    expect(stderr).toContain("LATER_CONST");
  });
});
