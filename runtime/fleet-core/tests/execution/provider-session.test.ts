import { describe, expect, it } from "vitest";

import { mergeCapturedAgentSession, readCapturedProviderSession, readProviderSession } from "../../features/execution/host/agent/provider-session.js";

describe("readProviderSession", () => {
  it("omits an empty transcriptPath instead of passing it through", () => {
    expect(readProviderSession({
      session: {
        harness: "claude-code",
        id: "provider-session",
        capturedAt: "2026-06-16T00:00:00.000Z",
        transcriptPath: "",
      },
    })).toEqual({
      harness: "claude-code",
      id: "provider-session",
      capturedAt: "2026-06-16T00:00:00.000Z",
    });
  });

  it("rejects array session values", () => {
    expect(readProviderSession({ session: [] })).toBeUndefined();
  });

  it("does not let an external capture create or transfer the Console's default-profile binding", () => {
    const session = { harness: "claude-code", id: "fixture", source: "chat-mode", defaultClaudeProfile: true,
      transcriptPath: "/fixture/workspace/fixture.jsonl", capturedAt: "2026-06-16T00:00:00.000Z" } as const;
    expect(readProviderSession({ session })).toMatchObject({ defaultClaudeProfile: true });
    expect(mergeCapturedAgentSession(undefined, session)).not.toHaveProperty("defaultClaudeProfile");
    expect(mergeCapturedAgentSession({ session }, { ...session, id: "other" })).not.toHaveProperty("defaultClaudeProfile");
    expect(mergeCapturedAgentSession({ session }, { ...session, transcriptPath: "/fixture/other.jsonl" })).not.toHaveProperty("defaultClaudeProfile");
    expect(mergeCapturedAgentSession({ session }, session)).toMatchObject({ defaultClaudeProfile: true });
  });

  it("preserves Codex capture metadata without allowing Claude resume", () => {
    const session = {
      harness: "codex",
      id: "codex-session",
      transcriptPath: "/secret/codex.jsonl",
      capturedAt: "2026-06-16T00:00:00.000Z",
    };

    expect(readProviderSession({ session })).toBeUndefined();
    expect(readCapturedProviderSession(session)).toEqual(session);
  });
});
