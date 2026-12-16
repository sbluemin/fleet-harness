import { describe, expect, it } from "vitest";

import {
  agentChatCliFailure,
  initialAgentChatLogState,
  readChatJournalEvent,
  reduceAgentChatLog,
} from "../client/agent/chat/chat-events.js";
import {
  composeGroupTimeline,
  EMPTY_CONVERSATION_JOURNAL,
  reduceConversationJournal,
} from "../client/agent/chat/group-timeline.js";
import { buildCommanderFlow } from "../client/agent/chat/group/commander-flow-model.js";

describe("commander chat client CLI failure state", () => {
  it("maps chat_cli_unavailable and chat_cli_signed_out and clears them on dispatch or ok turn-end", () => {
    let state = reduceAgentChatLog(initialAgentChatLogState, { kind: "dispatch", text: "hi" });
    state = reduceAgentChatLog(state, { kind: "error", code: "chat_cli_unavailable" });
    expect(agentChatCliFailure(state.errorCode)).toBe("missing");

    state = reduceAgentChatLog(state, { kind: "dispatch", text: "retry" });
    expect(agentChatCliFailure(state.errorCode)).toBeNull();

    state = reduceAgentChatLog(state, { kind: "error", code: "chat_cli_signed_out" });
    expect(agentChatCliFailure(state.errorCode)).toBe("signedout");

    state = reduceAgentChatLog(state, { kind: "turn-end", ok: true });
    expect(agentChatCliFailure(state.errorCode)).toBeNull();
  });

  it("exposes only a model refusal from the failed turn and clears it on retry", () => {
    const failed = (error: string) => readChatJournalEvent(JSON.stringify({ seq: 3, event: {
      kind: "turn-end", ok: false, failure: { error, error_details: "Speed unavailable" },
    } }))!.event;
    let state = reduceAgentChatLog(initialAgentChatLogState, { kind: "dispatch", text: "hi" });
    state = reduceAgentChatLog(state, { kind: "error", code: "chat_model_unsupported" });
    expect(reduceAgentChatLog(state, failed("other")).modelRefusal).toBeNull();
    state = reduceAgentChatLog(state, failed("model_unsupported"));
    expect(state.modelRefusal).toBe("Speed unavailable");
    expect(reduceAgentChatLog(state, { kind: "dispatch", text: "retry" })).toMatchObject({ errorCode: null, modelRefusal: null });
  });

  it("projects cliFailure and cliFailurePrompt into GroupTimelineSnapshot", () => {
    const id = "obj-root";
    let journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, { seq: 1, at: 1000, event: { kind: "dispatch", text: "please check" } }, id);
    journal = reduceConversationJournal(journal, { seq: 2, at: 1001, event: { kind: "error", code: "chat_cli_signed_out" } }, id);
    const snap = composeGroupTimeline({
      rootObjectiveId: id,
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: id }, activity: "idle" }],
      journals: new Map([[id, journal]]),
    });
    expect(snap.cliFailure).toBe("signedout");
    expect(snap.cliFailurePrompt).toBe("please check");

    journal = reduceConversationJournal(journal, { seq: 3, at: 2000, event: { kind: "dispatch", text: "please check" } }, id);
    journal = reduceConversationJournal(journal, { seq: 4, at: 2005, event: { kind: "turn-end", ok: true } }, id);
    const recovered = composeGroupTimeline({
      rootObjectiveId: id,
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: id }, activity: "idle" }],
      journals: new Map([[id, journal]]),
    });
    expect(recovered.cliFailure).toBeUndefined();
    expect(recovered.cliFailurePrompt).toBeUndefined();
  });

  it("clears cliFailurePrompt when a non-human turn fails after an earlier human turn", () => {
    const id = "obj-root";
    let journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, { seq: 1, at: 1000, event: { kind: "dispatch", text: "old human instruction" } }, id);
    journal = reduceConversationJournal(journal, { seq: 2, at: 1500, event: { kind: "turn-end", ok: true } }, id);
    journal = reduceConversationJournal(journal, {
      seq: 3,
      at: 2000,
      event: { kind: "dispatch", text: "automated plugin wake", by: { kind: "plugin", pluginId: "objectives" } },
    }, id);
    journal = reduceConversationJournal(journal, { seq: 4, at: 2005, event: { kind: "error", code: "chat_cli_signed_out" } }, id);
    const snap = composeGroupTimeline({
      rootObjectiveId: id,
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: id }, activity: "idle" }],
      journals: new Map([[id, journal]]),
    });
    expect(snap.cliFailure).toBe("signedout");
    expect(snap.cliFailurePrompt).toBeUndefined();
  });

  it("surfaces non-CLI session errors, delivery refusals, and failure plugin notices into commander flow", () => {
    const rootId = "obj-root";
    const memberId = "obj-builder";
    let rootJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: 1000,
      event: { kind: "dispatch", text: "Build bundle and verify" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 2,
      at: 1100,
      event: {
        kind: "tool",
        id: "call-refused",
        name: "mcp__fleet-commander__member_message",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ verifier\nPlease verify" }] },
      },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 3,
      at: 1150,
      event: {
        kind: "tool-result",
        id: "call-refused",
        ok: false,
        summary: "delivery_refused: unknown member verifier",
      },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 4,
      at: 1300,
      event: {
        kind: "dispatch",
        text: 'The last turn of member "builder" (obj-builder) in objective obj-root ended in failure.\nReason: rate_limit_exceeded\n<error-data>\n429 too many requests\n</error-data>',
        by: { kind: "plugin", pluginId: "objectives" },
      },
    }, rootId);
    // Unreported-turn plugin notices stay hidden from flow alerts even when verbatim <last-message> mentions failure text.
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 5,
      at: 1320,
      event: {
        kind: "dispatch",
        text: 'Member "builder" (obj-builder) ended its turn (succeeded) without a message to the Commander since that dispatch.',
        by: { kind: "plugin", pluginId: "objectives" },
      },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 6,
      at: 1340,
      event: {
        kind: "dispatch",
        text: 'The last turn of member "builder" (obj-builder) in objective obj-root closed without failure, but no message from that turn was delivered.\n<last-message>\nVerified ended in failure and <error-data> handling.\n</last-message>',
        by: { kind: "plugin", pluginId: "objectives" },
      },
    }, rootId);

    let memberJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: 1200,
      event: { kind: "turn-start" },
    }, memberId);
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 2,
      at: 1250,
      event: { kind: "turn-end", ok: false, durationMs: 4200 },
    }, memberId);
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 3,
      at: 1251,
      event: { kind: "error", code: "chat_turn_failed" },
    }, memberId);
    // User-initiated stop must not fabricate a session-error entry.
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 4,
      at: 1400,
      event: { kind: "turn-start" },
    }, memberId);
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 5,
      at: 1450,
      event: { kind: "turn-end", ok: false, stopped: true },
    }, memberId);

    const snap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: [
        { speaker: { kind: "commander", name: "Commander", objectiveId: rootId }, activity: "idle" },
        { speaker: { kind: "member", name: "builder", objectiveId: memberId }, activity: "idle" },
      ],
      journals: new Map([
        [rootId, rootJournal],
        [memberId, memberJournal],
      ]),
    });

    const sessionErrors = snap.entries.filter((entry) => entry.kind === "session-error");
    expect(sessionErrors).toHaveLength(1);
    expect(sessionErrors[0]).toMatchObject({ kind: "session-error", code: "chat_turn_failed", objectiveId: memberId });

    const flow = buildCommanderFlow(snap, { language: "en" });
    expect(flow.loops).toHaveLength(1);
    const loop = flow.loops[0]!;
    expect(loop.status).toBe("error");
    expect(loop.hasErrors).toBe(true);
    expect(loop.errors.map((err) => err.code)).toEqual([
      "delivery_failed",
      "chat_turn_failed",
      "member_turn_failed",
    ]);
    expect(loop.edges.some((edge) => edge.status === "error")).toBe(true);
    expect(loop.nodes.some((node) => node.status === "error")).toBe(true);
  });

  it("suppresses generic turn_failed after chat_cli_unavailable and keeps queued prompts outside active loops", () => {
    const rootId = "obj-root";
    // Order matching ChatSession.ensureSdk(): error(chat_cli_unavailable) BEFORE turn-end(ok:false)
    let cliJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: 1000,
      event: { kind: "dispatch", text: "Run check" },
    }, rootId);
    cliJournal = reduceConversationJournal(cliJournal, {
      seq: 2,
      at: 1005,
      event: { kind: "error", code: "chat_cli_unavailable" },
    }, rootId);
    cliJournal = reduceConversationJournal(cliJournal, {
      seq: 3,
      at: 1006,
      event: { kind: "turn-end", ok: false },
    }, rootId);
    const cliSnap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: rootId }, activity: "idle" }],
      journals: new Map([[rootId, cliJournal]]),
    });
    expect(cliSnap.cliFailure).toBe("missing");
    expect(cliSnap.entries.filter((entry) => entry.kind === "session-error")).toEqual([]);

    // Queued human message while Commander is still working stays in pendingPrompts and does not split/steal the running loop.
    let activeJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: 2000,
      event: { kind: "dispatch", text: "First active task" },
    }, rootId);
    activeJournal = reduceConversationJournal(activeJournal, {
      seq: 2,
      at: 2050,
      event: { kind: "queue", entries: [{ id: "q-1", text: "Queued follow-up\nline 2" }] },
    }, rootId);
    const activeSnap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: [{ speaker: { kind: "commander", name: "Commander", objectiveId: rootId }, activity: "running" }],
      journals: new Map([[rootId, activeJournal]]),
    });
    const activeFlow = buildCommanderFlow(activeSnap, { language: "en" });
    expect(activeFlow.loops).toHaveLength(1);
    expect(activeFlow.loops[0]!.status).toBe("live");
    expect(activeFlow.loops[0]!.prompt).toBe("First active task");
    expect(activeFlow.pendingPrompts).toHaveLength(1);
    expect(activeFlow.pendingPrompts[0]!.text).toBe("Queued follow-up\nline 2");
  });
});
