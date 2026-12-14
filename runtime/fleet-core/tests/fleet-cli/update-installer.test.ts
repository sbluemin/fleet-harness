import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { resolvePathBinary } from "@fleet-console/process";
import { readFleetCliRelease } from "../../cli/release.js";
import { stopRunningConsoleBeforeUpdate } from "../../cli/update/stop-console.js";
import { checkUpdateStatus } from "../../cli/update/check.js";
import { __installerTestHooks, runFleetUpdate } from "../../cli/update/installer.js";
import { classifyUpdateInstallation } from "../../features/updates/host/installation.js";
import type { UpdateCommandIo } from "../../cli/update/dispatcher.js";

interface StringWriter {
  write(chunk: string): boolean;
  toString(): string;
}

const fsMock = vi.hoisted(() => ({
  accessSync: vi.fn<typeof fs.accessSync>(),
}));

vi.mock("node:child_process", () => ({
  execFileSync: vi.fn(),
  spawn: vi.fn(),
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  fsMock.accessSync.mockImplementation(actual.accessSync);
  return {
    ...actual,
    accessSync: fsMock.accessSync,
  };
});

vi.mock("../../cli/release.js", () => ({
  readFleetCliRelease: vi.fn(),
}));

vi.mock("../../cli/update/check.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../cli/update/check.js")>(),
  checkUpdateStatus: vi.fn(),
}));

vi.mock("../../features/updates/host/installation.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../features/updates/host/installation.js")>(),
  classifyUpdateInstallation: vi.fn(),
}));

vi.mock("@fleet-console/process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@fleet-console/process")>();
  return {
    ...actual,
    resolvePathBinary: vi.fn(),
  };
});

vi.mock("../../cli/update/stop-console.js", () => ({
  resolveSiblingConsoleCliPath: vi.fn().mockReturnValue(undefined),
  stopRunningConsoleBeforeUpdate: vi.fn().mockResolvedValue(undefined),
}));

const mockedExecFileSync = vi.mocked(execFileSync);
const mockedClassifyUpdateInstallation = vi.mocked(classifyUpdateInstallation);
const mockedCheckUpdateStatus = vi.mocked(checkUpdateStatus);
const mockedReadFleetCliRelease = vi.mocked(readFleetCliRelease);
const mockedResolvePathBinary = vi.mocked(resolvePathBinary);
const mockedSpawn = vi.mocked(spawn);
const originalAccessSync = fsMock.accessSync.getMockImplementation();
const RELEASE_1_3_0 = {
  schema: 1,
  package: "@dotobokuri/fleet-console",
  version: "1.3.0",
  tag: "v1.3.0",
  tarball: { name: "fleet-console-1.3.0.tgz", size: 1, sha256: "0".repeat(64) },
} as const;

describe("update installer process invocation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fsMock.accessSync.mockImplementation(originalAccessSync!);
    mockedReadFleetCliRelease.mockReturnValue({ channel: "stable", version: "1.2.0" });
    mockedCheckUpdateStatus.mockResolvedValue({ status: "unavailable" });
    mockedClassifyUpdateInstallation.mockReturnValue({ protected: false, verified: true, role: null, homeSource: false });
  });

  it("does not install when the release check confirms Fleet is current", async () => {
    const io = createIo();
    mockedResolvePathBinary.mockReturnValue({ bin: "npm", prefixArgs: [] });
    mockedExecFileSync.mockReturnValue(`${fs.realpathSync(new URL("../../../fleet-console", import.meta.url))}\n`);
    mockedCheckUpdateStatus.mockResolvedValue({ status: "current", latest: "1.2.0" });

    await expect(runFleetUpdate(io)).resolves.toBe(0);

    expect(io.stdout.toString()).toBe("Fleet is already on the latest version (v1.2.0).\n");
    expect(mockedCheckUpdateStatus).toHaveBeenCalledWith({ channel: "stable", version: "1.2.0" }, { forceRefresh: true });
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it("prints permission guidance when the global install location is not writable", async () => {
    const io = createIo();
    fsMock.accessSync.mockImplementation(() => {
      throw new Error("not writable");
    });
    mockedResolvePathBinary.mockReturnValue({ bin: "npm", prefixArgs: [] });
    mockedExecFileSync.mockReturnValue(`${fs.realpathSync(new URL("../../../fleet-console", import.meta.url))}\n`);
    mockedCheckUpdateStatus.mockResolvedValue({ status: "update", latest: "1.3.0", release: RELEASE_1_3_0 });

    try {
      await expect(runFleetUpdate(io)).resolves.toBe(0);
    } finally {
      fsMock.accessSync.mockImplementation(originalAccessSync!);
    }
    expect(io.stdout.toString()).toBe(
      [
        "Fleet's global install location is not writable, so no installer was run.",
        "Run one of these commands manually:",
        "npm i -g https://github.com/sbluemin/fleet-harness/releases/download/v1.3.0/fleet-console-1.3.0.tgz",
        "pnpm add -g https://github.com/sbluemin/fleet-harness/releases/download/v1.3.0/fleet-console-1.3.0.tgz",
        "",
      ].join("\n"),
    );
    expect(mockedSpawn).not.toHaveBeenCalled();
  });
});

describe("update installer on a Fleet Desktop install", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedReadFleetCliRelease.mockReturnValue({ channel: "stable", version: "1.2.0" });
    mockedCheckUpdateStatus.mockResolvedValue({ status: "update", latest: "1.3.0", release: RELEASE_1_3_0 });
    mockedClassifyUpdateInstallation.mockReturnValue({ protected: true, verified: false, role: null, homeSource: false });
  });

  it("does not stop the managed Console, invoke a package manager or suggest global install commands", async () => {
    const io = createIo();

    // The CLI does not know the current lease and must not
    // offer a global install that would leave the running Console unchanged.
    await expect(runFleetUpdate(io)).resolves.toBe(1);

    expect(`${io.stdout}\n${io.stderr}`).not.toMatch(/\b(?:npm|pnpm) (?:i|install|add) (?:-g|--global)\b/);
    expect(stopRunningConsoleBeforeUpdate).not.toHaveBeenCalled();
    expect(mockedExecFileSync).not.toHaveBeenCalled();
    expect(mockedResolvePathBinary).not.toHaveBeenCalled();
    expect(mockedSpawn).not.toHaveBeenCalled();
  });
});

function createIo(): UpdateCommandIo & { readonly stderr: StringWriter } {
  return {
    stderr: createStringWriter(),
    stdout: createStringWriter(),
  };
}

function createStringWriter(): StringWriter {
  let value = "";
  return {
    write(chunk: string): boolean {
      value += chunk;
      return true;
    },
    toString(): string {
      return value;
    },
  };
}
