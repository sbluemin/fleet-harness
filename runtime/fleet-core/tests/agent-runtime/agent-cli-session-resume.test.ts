import { randomUUID } from "node:crypto";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";

describe("Claude SDK session coordinates and resume", () => {
  it("projects resume sessions without pinning a competing sessionId", async () => {
    const resumeSessionId = randomUUID();
    const session = await prepareClaudeSession({
      cliId: "claude",
      cwd: path.resolve("workspace-resume"),
      origin: { kind: "resume", sessionId: resumeSessionId },
    });

    expect(session.sessionId).toBe(resumeSessionId);
    expect(session.coordinate).toEqual({ kind: "resume", sessionId: resumeSessionId });
    expect(session.sdk.request.resume).toBe(resumeSessionId);
    expect(session.sdk.request.sessionId).toBeUndefined();
    expect(session.sdk.request.forkSession).toBeUndefined();
  });

  it("pins a valid preferred UUID for new sessions and falls back to a fresh UUID when invalid", async () => {
    const preferred = randomUUID();
    const pinned = await prepareClaudeSession({
      cliId: "claude",
      cwd: path.resolve("workspace-new"),
      origin: { kind: "new", preferredSessionId: preferred },
      disableAutoMemory: false,
    });

    expect(pinned.sessionId).toBe(preferred);
    expect(pinned.sdk.request.sessionId).toBe(preferred);
    expect(pinned.sdk.request.resume).toBeUndefined();
    expect(pinned.sdk.options.autoMemoryEnabled).toBe(true);

    const fallback = await prepareClaudeSession({
      cliId: "claude",
      cwd: path.resolve("workspace-new"),
      origin: { kind: "new", preferredSessionId: "not-a-uuid" },
    });
    expect(fallback.sessionId).not.toBe("not-a-uuid");
    expect(fallback.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });

  it("forks from an existing session with a fresh pinned sessionId and propagates auto-memory policy", async () => {
    const from = randomUUID();
    const forked = await prepareClaudeSession({
      cliId: "claude",
      cwd: path.resolve("workspace-fork"),
      origin: { kind: "fork", from },
      disableAutoMemory: true,
    });

    expect(forked.coordinate).toEqual({ kind: "fork", from, sessionId: forked.sessionId });
    expect(forked.sessionId).not.toBe(from);
    expect(forked.sdk.request.resume).toBe(from);
    expect(forked.sdk.request.sessionId).toBe(forked.sessionId);
    expect(forked.sdk.request.forkSession).toBe(true);
    expect(forked.sdk.options.autoMemoryEnabled).toBe(false);
  });
});
