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
    // Paired chat_turn_failed + member_turn_failed for the same member incident deduplicates to the richer notice.
    expect(loop.errors.map((err) => err.code)).toEqual([
      "delivery_failed",
      "member_turn_failed",
    ]);
    expect(loop.errors.every((err) => !/\b(?:unknown|member_turn_failed|forbidden_target|turn_failed)\b/.test(`${err.title} ${err.detail}`))).toBe(true);
    expect(loop.edges.some((edge) => edge.status === "error")).toBe(true);
    expect(loop.nodes.some((node) => node.status === "error")).toBe(true);
  });

  it("groups same-cause recovered bursts chronologically, distinguishes input errors from missing recipients, and keeps unrecovered failures visible", () => {
    const rootId = "obj-root-recovery";
    const memberIds = ["m1", "m2", "m3", "m4", "m5", "m6"] as const;
    const baseAt = Date.UTC(2026, 11, 25, 12, 7, 0);
    const participants = [
      { speaker: { kind: "commander" as const, name: "지휘관", objectiveId: rootId }, activity: "idle" as const },
      ...memberIds.map((id, i) => ({
        speaker: { kind: "member" as const, name: `구성원 ${i + 1}`, objectiveId: id },
        activity: "idle" as const,
      })),
    ];

    let seq = 1;
    let rootJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: seq++,
      at: baseAt,
      event: { kind: "dispatch", text: "전체 점검 진행" },
    }, rootId);

    // 6 members interrupted together at 12:07:21 with raw "unknown" failure notices.
    for (let i = 0; i < memberIds.length; i += 1) {
      const id = memberIds[i]!;
      rootJournal = reduceConversationJournal(rootJournal, {
        seq: seq++,
        at: baseAt + 21_000,
        event: {
          kind: "dispatch",
          text: `목표 ${rootId} 구성원 「구성원 ${i + 1}」(${id})의 직전 턴은 실패로 끝났습니다. 연속 실패 1회입니다.\n\n<error-data>\n--- error ---\nunknown\n</error-data>`,
          by: { kind: "plugin", pluginId: "objectives" },
        },
      }, rootId);
    }

    // m1 has invalid arguments delivery failure (no recipient) — must NOT be labeled '없는 수신자'/'대상 미존재'.
    let m1Journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt + 231_000,
      event: {
        kind: "tool",
        id: "call-bad-args",
        name: "mcp__fleet-member__message_commander",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "" }] },
      },
    }, "m1");
    m1Journal = reduceConversationJournal(m1Journal, {
      seq: 2,
      at: baseAt + 231_500,
      event: { kind: "tool-result", id: "call-bad-args", ok: false, summary: "invalid arguments:" },
    }, "m1");
    // Plain assistant text alone must NOT recover m1's delivery failure (only a confirmed report to Commander does).
    m1Journal = reduceConversationJournal(m1Journal, {
      seq: 3,
      at: baseAt + 240_000,
      event: { kind: "text", text: "혼잣말만 남김" },
    }, "m1");

    // m2 tries forbidden_target toward m1, then later delivers a confirmed report to Commander.
    let m2Journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt + 1_255_000,
      event: {
        kind: "tool",
        id: "call-forbid",
        name: "mcp__fleet-member__message_commander",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ 구성원 1\n직접 전달 시도" }] },
      },
    }, "m2");
    m2Journal = reduceConversationJournal(m2Journal, {
      seq: 2,
      at: baseAt + 1_255_500,
      event: { kind: "tool-result", id: "call-forbid", ok: false, summary: "forbidden_target" },
    }, "m2");
    m2Journal = reduceConversationJournal(m2Journal, {
      seq: 3,
      at: baseAt + 1_260_000,
      event: {
        kind: "tool",
        id: "call-ok-report",
        name: "mcp__fleet-member__message_commander",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ commander\n지휘관에게 정상 보고합니다." }] },
      },
    }, "m2");
    m2Journal = reduceConversationJournal(m2Journal, {
      seq: 4,
      at: baseAt + 1_260_500,
      event: { kind: "tool-result", id: "call-ok-report", ok: true, summary: "" },
    }, "m2");

    // m3..m5 recover by reporting; m6 NEVER recovers (stays an unrecovered failure).
    const journals = new Map([
      [rootId, rootJournal],
      ["m1", m1Journal],
      ["m2", m2Journal],
    ]);
    for (const id of ["m3", "m4", "m5"] as const) {
      let j = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
        seq: 1,
        at: baseAt + 1_265_000,
        event: {
          kind: "tool",
          id: `call-rep-${id}`,
          name: "mcp__fleet-member__message_commander",
          detail: "",
          toolDetail: { sections: [{ kind: "message", text: "→ commander\n복구 후 정상 보고" }] },
        },
      }, id);
      j = reduceConversationJournal(j, {
        seq: 2,
        at: baseAt + 1_265_500,
        event: { kind: "tool-result", id: `call-rep-${id}`, ok: true, summary: "" },
      }, id);
      journals.set(id, j);
    }
    journals.set("m6", EMPTY_CONVERSATION_JOURNAL);

    rootJournal = reduceConversationJournal(rootJournal, {
      seq: seq++,
      at: baseAt + 1_300_000,
      event: { kind: "text", text: "현재 진행을 정리합니다." },
    }, rootId);
    journals.set(rootId, rootJournal);

    const flow = buildCommanderFlow(composeGroupTimeline({ rootObjectiveId: rootId, participants, journals }), { language: "ko" });
    const loop = flow.loops[0]!;

    // Active errors: ONLY m1's unrecovered delivery input error + m6's unrecovered turn interruption.
    expect(loop.status).toBe("error");
    expect(loop.errors).toHaveLength(2);
    const m1DeliveryErr = loop.errors.find((err) => err.code === "delivery_failed");
    const m6TurnErr = loop.errors.find((err) => err.code === "member_turn_failed");
    expect(m1DeliveryErr?.speaker?.objectiveId).toBe("m1");
    expect(m1DeliveryErr?.detail).not.toContain("invalid arguments");
    expect(m6TurnErr?.speaker?.objectiveId).toBe("m6");
    expect(m6TurnErr?.detail).not.toContain("unknown");
    // Input-argument error with empty recipients must not fabricate a synthetic missing-recipient branch node.
    expect(loop.nodes.filter((node) => node.role === "branch")).toHaveLength(memberIds.length);

    // Recovered incidents sit chronologically inside postStages BEFORE the 12:28 reports & commander note.
    const recoveredStages = loop.postStages.filter((stage) => stage.kind === "recovered");
    expect(recoveredStages.length).toBeGreaterThanOrEqual(1);
    const allRecovered = recoveredStages.flatMap((stage) => stage.incidents);
    // m1..m5 recovered turns grouped into ONE incident of count 5.
    const groupedTurn = allRecovered.find((inc) => inc.kind === "turn");
    expect(groupedTurn?.count).toBe(5);
    expect(groupedTurn?.detail).not.toContain("unknown");
    // m2's forbidden_target recovered after confirmed report to Commander without leaking raw codes.
    const m2Rec = allRecovered.find((inc) => inc.kind === "delivery");
    expect(m2Rec?.speakers.map((speaker) => speaker.objectiveId)).toEqual(["m2"]);
    expect(m2Rec?.detail).not.toContain("forbidden_target");
    // First stage in postStages is the earlier recovered incident, NOT piled after the final reports.
    expect(loop.postStages[0]?.kind).toBe("recovered");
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
