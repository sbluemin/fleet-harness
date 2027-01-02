import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  safeLstat,
  ensureSafeDirectory,
} from "../../src/fs-store/secure-fs.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-secure-fs-"));
  tempDirs.push(dir);
  return dir;
}

describe("safeLstat", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("존재하는 파일의 stat을 반환한다", () => {
    const dir = makeTempDir();
    const file = path.join(dir, "test.txt");
    fs.writeFileSync(file, "hello");

    const stat = safeLstat(file);
    expect(stat).not.toBeNull();
    expect(stat?.isFile()).toBe(true);
  });

  it("없는 경로는 null을 반환한다", () => {
    expect(safeLstat("/nonexistent/path/xyz")).toBeNull();
  });
});

describe("ensureSafeDirectory", () => {
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("없는 디렉터리를 생성한다", () => {
    const base = makeTempDir();
    const target = path.join(base, "new-dir");

    ensureSafeDirectory(target);

    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  it("심볼릭링크를 디렉터리로 오용하면 throw한다", () => {
    if (process.platform === "win32") return; // Windows 심링크 생략
    const base = makeTempDir();
    const target = path.join(base, "safe-dir");
    const symlink = path.join(base, "sym-dir");
    fs.mkdirSync(target);
    fs.symlinkSync(target, symlink);

    expect(() => ensureSafeDirectory(symlink)).toThrow(/Unsafe/);
  });
});
