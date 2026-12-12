import fs from "node:fs";

import { describe, expect, it } from "vitest";

import {
  initialAgentChatLogState,
  reduceAgentChatLog,
  splitAgentChatTurn,
  type AgentChatJournalEvent,
} from "../client/agent/chat/chat-events.js";

const CHAT_SESSION_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-session-journals.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  readonly chatBornLive: readonly AgentChatJournalEvent[];
  readonly chatBornRestored: readonly AgentChatJournalEvent[];
  readonly workflowActualModel: readonly AgentChatJournalEvent[];
  readonly workflowHugeTranscript: readonly AgentChatJournalEvent[];
  readonly workflowWide: readonly AgentChatJournalEvent[];
  readonly compactionMidLate: readonly AgentChatJournalEvent[];
  readonly compactionMidWatching: readonly AgentChatJournalEvent[];
  readonly compactionBoundariesLive: readonly AgentChatJournalEvent[];
  readonly compactionBoundariesLate: readonly AgentChatJournalEvent[];
  readonly acpReplayTools: readonly AgentChatJournalEvent[];
};

const fold = (entries: readonly AgentChatJournalEvent[]) =>
  entries.reduce(
    (log, entry) => reduceAgentChatLog(log, { ...entry.event, receivedAt: entry.at }),
    initialAgentChatLogState,
  );

describe("agent chat session journal contract", () => {
  it("folds live and resubscribed chat-born journals into identical turns", () => {
    expect(fold(CHAT_SESSION_VECTORS.chatBornRestored).turns).toEqual(
      fold(CHAT_SESSION_VECTORS.chatBornLive).turns,
    );
  });

  it("keeps a completed workflow closed when actual response models arrive after job-end", () => {
    const log = fold(CHAT_SESSION_VECTORS.workflowActualModel);
    expect(log.jobs).toHaveLength(1);
    expect(log.jobs[0]).toMatchObject({
      id: "wf-1",
      kind: "workflow",
      open: false,
      status: "completed",
      stages: [{
        agents: [
          { label: "codex-run", model: "claude-gateway--codex--gpt-6.3-astra" },
          { label: "pending-run", state: "start" },
        ],
      }],
    });
  });

  it("keeps a completed workflow closed after late model resolution from a huge transcript", () => {
    const log = fold(CHAT_SESSION_VECTORS.workflowHugeTranscript);
    expect(log.jobs[0]).toMatchObject({ id: "wf-huge", open: false, status: "completed" });
  });

  it("retains all 201 workflow agents when reducing a wide workflow journal", () => {
    const log = fold(CHAT_SESSION_VECTORS.workflowWide);
    expect(log.jobs[0]).toMatchObject({ id: "wf-wide", open: false, status: "completed" });
    expect(log.jobs[0]?.stages.flatMap((stage) => stage.agents)).toHaveLength(201);
  });

  it("keeps a mid-compaction resubscribe working until the compaction boundary finishes it", () => {
    expect(fold(CHAT_SESSION_VECTORS.compactionMidLate).turns.at(-1)).toMatchObject({
      state: "working",
      command: { name: "compact", phase: "compacting" },
    });
    expect(fold(CHAT_SESSION_VECTORS.compactionMidWatching).turns.at(-1)).toMatchObject({
      state: "done",
      command: { name: "compact", compact: { before: 342_000, after: 6_000 } },
    });
  });

  it("draws each compaction boundary once across live and resubscribed journals", () => {
    for (const entries of [
      CHAT_SESSION_VECTORS.compactionBoundariesLive,
      CHAT_SESSION_VECTORS.compactionBoundariesLate,
    ]) {
      const turns = fold(entries).turns;
      const inTurn = turns.flatMap((turn) => turn.items.filter((item) => item.type === "compact"));
      expect(inTurn).toEqual([
        expect.objectContaining({ compact: expect.objectContaining({ trigger: "auto", before: 150_000, after: 9_000 }) }),
        expect.objectContaining({ compact: expect.objectContaining({ trigger: "auto", before: 120_000, after: 8_000 }) }),
      ]);
      expect(turns.filter((turn) => turn.command)).toEqual([
        expect.objectContaining({ command: expect.objectContaining({ trigger: "manual", compact: expect.objectContaining({ before: 60_000 }) }) }),
      ]);
      expect(turns[0]?.state).toBe("done");
      expect(splitAgentChatTurn(turns[0]!).answer).toBe("replayed answer");
      expect(turns.at(-1)).toMatchObject({ state: "done", answer: "after" });
    }
  });

  it("reduces replayed ACP tools once with their final states and details", () => {
    const log = CHAT_SESSION_VECTORS.acpReplayTools.reduce(
      (state, { event }) => reduceAgentChatLog(state, event),
      initialAgentChatLogState,
    );
    expect(log.turns).toHaveLength(1);
    expect(log.turns[0]?.items.filter((item) => item.type === "tool")).toMatchObject([
      { id: "first", state: "fail", detail: "first.txt" },
      { id: "second", state: "ok", detail: "second.txt" },
    ]);
  });
});
