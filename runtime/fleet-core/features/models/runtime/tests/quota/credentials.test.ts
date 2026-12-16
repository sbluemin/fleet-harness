import { execFile as nodeExecFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { describe, expect, it, vi } from "vitest";

import { readBoundedFile, resolveClaudeCredentials, type CredentialResolverDeps } from "../../src/quota/credentials.js";

function deps(overrides: Partial<CredentialResolverDeps> = {}): CredentialResolverDeps {
  return {
    platform: "linux",
    home: "/isolated/account",
    version: async () => "2.1.346",
    readBounded: vi.fn(async () => JSON.stringify({ claudeAiOauth: { accessToken: "claude-token" } })),
    keychain: vi.fn(async () => ""),
    ...overrides,
  };
}

describe("credential resolvers", () => {
  it("uses the macOS keychain first using the exact canonical home suffix", async () => {
    const keychain = vi.fn(async () => JSON.stringify({
      claudeAiOauth: {
        accessToken: "secret",
        expiresAt: 9_000,
        subscriptionType: "max",
        rateLimitTier: "default_claude_max_20x",
      },
    }));
    const readBounded = vi.fn(async () => "");
    const result = await resolveClaudeCredentials(deps({ platform: "darwin", keychain, readBounded }));
    expect(keychain).toHaveBeenCalledWith("Claude Code-credentials-2b89d95c");
    expect(readBounded).not.toHaveBeenCalled();
    expect(result).toEqual({
      accessToken: "secret",
      expiresAt: 9_000,
      subscriptionType: "max",
      rateLimitTier: "default_claude_max_20x",
      method: "keychain",
    });
  });

  it("falls back to CLAUDE_CONFIG_DIR on macOS when keychain lookup fails", async () => {
    const readBounded = vi.fn(async () => JSON.stringify({ accessToken: "fallback" }));
    const result = await resolveClaudeCredentials(deps({
      platform: "darwin",
      home: "/custom/claude",
      keychain: vi.fn(async () => { throw new Error("denied"); }),
      readBounded,
    }));
    expect(readBounded).toHaveBeenCalledWith(path.join("/custom/claude", ".credentials.json"), 65_536);
    expect(result?.method).toBe("file");
  });

  it("never spawns security on win32 and uses path.join with the home directory", async () => {
    const keychain = vi.fn(async () => "");
    const readBounded = vi.fn(async () => JSON.stringify({ claudeAiOauth: { accessToken: "win-token" } }));
    await resolveClaudeCredentials(deps({
      platform: "win32",
      home: "/isolated/account",
      keychain,
      readBounded,
    }));
    expect(keychain).not.toHaveBeenCalled();
    expect(readBounded).toHaveBeenCalledWith(path.join("/isolated/account", ".credentials.json"), 65_536);
  });

  it("treats missing and malformed files as signed-out inputs", async () => {
    await expect(resolveClaudeCredentials(deps({ readBounded: vi.fn(async () => { throw new Error("missing"); }) }))).resolves.toBeNull();
  });

  it("treats a bounded reader's oversized-file result as signed out", async () => {
    const readBounded = vi.fn(async () => null);
    const result = await resolveClaudeCredentials(deps({ readBounded }));
    expect(result).toBeNull();
    expect(readBounded).toHaveBeenCalledWith(
      path.join("/isolated/account", ".credentials.json"),
      65_536,
    );
  });

  it("bounds injected results and macOS keychain output", async () => {
    const oversized = "x".repeat(65_537);
    const fileFallback = vi.fn(async () => JSON.stringify({ accessToken: "fallback" }));
    await expect(resolveClaudeCredentials(deps({
      platform: "darwin",
      keychain: vi.fn(async () => oversized),
      readBounded: fileFallback,
    }))).resolves.toMatchObject({ accessToken: "fallback", method: "file" });
    expect(fileFallback).toHaveBeenCalledOnce();
  });

});

describe.skipIf(process.platform === "win32")("bounded credential reads on POSIX paths", () => {
  it("rejects a writer-less FIFO instead of blocking on open", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quota-fifo-"));
    const fifoPath = path.join(dir, "auth.json");
    try {
      await promisify(nodeExecFile)("mkfifo", [fifoPath]);
      const result = await Promise.race([
        readBoundedFile(fifoPath, 65_536),
        new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 2_000)),
      ]);
      expect(result).toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("reads a regular credential file through the default bounded reader", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quota-file-"));
    const filePath = path.join(dir, "auth.json");
    try {
      await fs.writeFile(filePath, JSON.stringify({ tokens: { access_token: "value" } }), "utf8");
      await expect(readBoundedFile(filePath, 65_536))
        .resolves.toBe(JSON.stringify({ tokens: { access_token: "value" } }));
      await expect(readBoundedFile(filePath, 4)).resolves.toBeNull();
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
