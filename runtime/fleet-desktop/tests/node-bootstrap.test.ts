import path from "node:path";

import { describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({ execFile: execFileMock }));

import { bootstrapNodeRuntime, createNodeBootstrapDependencies, createPowerShellExtractionCommand, downloadVerifiedNodeArchive, extractWindowsZipArchive, isManagedNodeRuntimeValid, reconcileNodeRuntime, resolveWindowsTarExecutable, satisfiesNodeEngine } from "../src/runtime/node-bootstrap.js";

const manifest = { version: "22.23.1", source: "https://node.invalid", targets: { "darwin-arm64": { archive: "node.tar.gz", sha256: "good" }, "win32-x64": { archive: "node.zip", sha256: "good" } } };

function dependencies() {
  return {
    download: vi.fn(async () => undefined),
    extract: vi.fn(async () => undefined),
    fileSystem: { mkdir: vi.fn(async () => undefined), readFile: vi.fn(async () => new Uint8Array([1])), rename: vi.fn(async () => undefined), rm: vi.fn(async () => undefined), stat: vi.fn(async () => undefined), writeFile: vi.fn(async () => undefined) },
    hash: () => "good",
  };
}

describe("Node runtime bootstrap", () => {
  it("downloads, verifies, extracts, and promotes the pinned runtime", async () => {
    const injected = dependencies();
    const destination = path.resolve("/runtime/node");
    const staging = `${destination}.staging`;
    const archive = path.join(staging, "node.tar.gz");
    await expect(bootstrapNodeRuntime({ destination, manifest, platform: "darwin", architecture: "arm64", dependencies: injected })).resolves.toEqual({ nodePath: path.join(destination, "bin", "node"), version: "22.23.1" });
    expect(injected.download).toHaveBeenCalledWith("https://node.invalid/node.tar.gz", archive);
    expect(injected.extract).toHaveBeenCalledWith(archive, staging, "darwin");
    expect(injected.fileSystem.rename).toHaveBeenCalledWith(staging, destination);
  });

  it("reports a checksum failure even if partial output cannot be removed", async () => {
    const injected = dependencies();
    injected.hash = () => "bad";
    injected.fileSystem.rm.mockResolvedValueOnce(undefined).mockRejectedValue(new Error("locked"));
    await expect(bootstrapNodeRuntime({ destination: "/runtime/node", manifest, platform: "darwin", architecture: "arm64", dependencies: injected })).rejects.toThrow("node_runtime_checksum_mismatch");
    expect(injected.fileSystem.rm).toHaveBeenLastCalledWith("/runtime/node.staging");
  });

  it("accepts the trusted manifest only when it satisfies the installed Console engine", () => {
    expect(satisfiesNodeEngine("22.23.1", ">=22.12.0")).toBe(true);
    expect(satisfiesNodeEngine("22.11.0", ">=22.12.0")).toBe(false);
    expect(satisfiesNodeEngine("22.23.1", "^22.12.0")).toBe(false);
  });

  it("restores an interrupted Node rollback before any download when node is missing", async () => {
    // 교체 중 종료: node 부재(stat 실패)+rollback 존재(stat 성공) → 다운로드 전에 rollback을 복원한다.
    const stat = vi.fn(async (target: string) => { if (target === "/runtime/node") throw new Error("missing"); });
    const fileSystem = { stat, rename: vi.fn(async () => undefined), rm: vi.fn(async () => undefined) };
    await expect(reconcileNodeRuntime("/runtime/node", fileSystem)).resolves.toBeUndefined();
    expect(fileSystem.rename).toHaveBeenCalledWith("/runtime/node.rollback", "/runtime/node");
    expect(fileSystem.rm).not.toHaveBeenCalled();
  });

  it("escapes apostrophes in every PowerShell literal path", () => {
    const command = createPowerShellExtractionCommand("C:\\Users\\O'Brien\\node.zip", "C:\\Users\\O'Brien\\runtime");
    expect(command).toContain("-LiteralPath 'C:\\Users\\O''Brien\\node.zip'");
    expect(command).toContain("Join-Path 'C:\\Users\\O''Brien\\runtime' 'extract'");
    expect(command).toContain("-Destination 'C:\\Users\\O''Brien\\runtime'");
  });

  it("prefers Windows System32 tar.exe for zip extraction and falls back to PowerShell after partial cleanup", async () => {
    const tarPath = resolveWindowsTarExecutable({ SystemRoot: "D:\\Windows" });
    expect(tarPath).toBe("D:\\Windows\\System32\\tar.exe");

    const executeSuccess = vi.fn(async () => undefined);
    const cleanupSuccess = vi.fn(async () => undefined);
    await extractWindowsZipArchive("C:\\staging\\node.zip", "C:\\staging", {
      execute: executeSuccess,
      exists: async (target) => target === path.join("C:\\staging", "node.exe"),
      cleanupPartial: cleanupSuccess,
      env: { SystemRoot: "C:\\Windows" },
    });
    expect(executeSuccess).toHaveBeenCalledTimes(1);
    expect(executeSuccess).toHaveBeenCalledWith(
      "C:\\Windows\\System32\\tar.exe",
      ["-xf", "C:\\staging\\node.zip", "-C", "C:\\staging", "--strip-components=1"],
      { windowsHide: true },
    );
    expect(cleanupSuccess).not.toHaveBeenCalled();

    const executeFallback = vi.fn()
      .mockRejectedValueOnce(new Error("tar_missing"))
      .mockResolvedValueOnce(undefined);
    const cleanupFallback = vi.fn(async () => undefined);
    await extractWindowsZipArchive("C:\\staging\\node.zip", "C:\\staging", {
      execute: executeFallback,
      exists: async () => false,
      cleanupPartial: cleanupFallback,
      env: { SystemRoot: "C:\\Windows" },
    });
    expect(cleanupFallback).toHaveBeenCalledWith("C:\\staging", "C:\\staging\\node.zip");
    expect(executeFallback).toHaveBeenCalledTimes(2);
    expect(executeFallback).toHaveBeenNthCalledWith(
      2,
      "powershell",
      ["-NoProfile", "-NonInteractive", "-Command", createPowerShellExtractionCommand("C:\\staging\\node.zip", "C:\\staging")],
      { windowsHide: true },
    );
  });
});
