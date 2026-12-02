import fs from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  initialAgentChatLogState,
  readChatJournalEvent,
  reduceAgentChatLog,
  type AgentChatStreamEvent as AgentChatEvent,
} from "../client/agent/chat/chat-events.js";
import { createConversationStream } from "../shared/conversation/stream.js";

const CHAT_JOURNAL_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-journal-frames.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  readonly pluginOriginAuthored: { readonly seq: number; readonly event: unknown };
  readonly pluginOriginWithAttachment: { readonly seq: number; readonly event: unknown };
  readonly maskedWriteToolDetail: { readonly seq: number; readonly event: unknown };
};

// 프레임 적용은 새 수명 경계다. 기존 매핑 계약만으로는 숨은 탭·정정 뒤의 늦은 델타를 잡지 못한다.
describe("conversation stream lifecycle", () => {
  it("settles pending speech at anchors, hidden-page recovery and teardown without reviving cleared history", () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });
    vi.stubGlobal("document", page);
    let frame: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frame = callback; return 1; });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    let log = reduceAgentChatLog(initialAgentChatLogState, { kind: "turn-start", at: 1 });
    const stream = createConversationStream<AgentChatEvent>({
      delta: (event) => event.kind === "text-delta" ? { key: "objectiveRecord", text: event.text } : null,
      withText: (_event, text) => ({ kind: "text-delta", text }),
      apply: (events) => { log = events.reduce(reduceAgentChatLog, log); },
    });
    try {
      stream.push({ kind: "text-delta", text: "first " });
      stream.push({ kind: "text-delta", text: "answer" });
      frame?.(16);
      expect(log.turns.at(-1)?.draft).toBe("first answer");
      stream.push({ kind: "text-delta", text: " stale tail" });
      stream.push({ kind: "text", text: "corrected answer" });
      stream.push({ kind: "turn-end", ok: true });
      vi.runAllTimers();
      expect(log.turns.at(-1)).toMatchObject({ state: "done", draft: "", items: [{ type: "text", text: "corrected answer" }] });
      stream.push({ kind: "turn-start", at: 2 });
      stream.push({ kind: "text-delta", text: "background speech" });
      vi.advanceTimersByTime(100);
      expect(log.turns.at(-1)?.draft).toBe("background speech");
      stream.push({ kind: "text-delta", text: " after return" });
      page.visibilityState = "visible";
      page.dispatchEvent(new Event("visibilitychange"));
      expect(log.turns.at(-1)?.draft).toBe("background speech after return");
      stream.push({ kind: "text-delta", text: "x".repeat(120_000) });
      stream.dispose();
      expect(log.turns.at(-1)?.draft.length).toBeLessThanOrEqual(60_000);
      log = reduceAgentChatLog(log, { kind: "cleared" });
      stream.push({ kind: "text-delta", text: "old connection" });
      page.dispatchEvent(new Event("visibilitychange"));
      vi.runAllTimers();
      expect(log.turns).toEqual([]);
    } finally {
      stream.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe("chat journal wire contract", () => {
  it("parses a host-tagged plugin origin with humanInput metadata", () => {
    const parsed = readChatJournalEvent(JSON.stringify(CHAT_JOURNAL_VECTORS.pluginOriginAuthored));
    expect(parsed?.event).toMatchObject({
      by: {
        kind: "plugin",
        pluginId: "objectives",
        humanInput: {
          id: "10d824d9-7c30-4c0b-a15f-47f122e95b29",
          targetObjectiveId: "member",
          copy: true,
          act: "start",
          author: "commodore",
        },
      },
    });
    expect(parsed?.event).toEqual(CHAT_JOURNAL_VECTORS.pluginOriginAuthored.event);
  });

  it("parses a plugin origin dispatch carrying attachment preview coordinates", () => {
    const parsed = readChatJournalEvent(JSON.stringify(CHAT_JOURNAL_VECTORS.pluginOriginWithAttachment));
    expect(parsed?.event).toEqual(CHAT_JOURNAL_VECTORS.pluginOriginWithAttachment.event);
  });

  it("preserves bounded and masked toolDetail sections through the browser journal parser", () => {
    const parsed = readChatJournalEvent(JSON.stringify(CHAT_JOURNAL_VECTORS.maskedWriteToolDetail));
    expect(parsed?.event.kind).toBe("tool");
    const detail = parsed?.event.kind === "tool" ? parsed.event.toolDetail : undefined;
    expect(detail?.sections[0]?.kind).toBe("write");
    expect(detail?.sections[0]?.truncated).toBe(true);
    expect(JSON.stringify(detail)).toContain("[가림]");
    expect(JSON.stringify(detail)).not.toContain("private-value");
    expect(JSON.stringify(detail)).not.toContain("horse battery staple");
    expect(JSON.stringify(detail)).not.toContain("SYNTHETIC-PEM-BODY-XYZ");
    expect(JSON.stringify(detail)).not.toContain("fleet-chat-detail");
    expect(parsed?.event).toMatchObject({ change: { added: 0, removed: 0, written: 246 } });
  });
});
