import fs from "node:fs";

import { describe, expect, it } from "vitest";

import {
  chatOriginLabel,
  readChatJournalEvent,
  type AgentChatOrigin,
} from "../client/agent/chat/chat-events.js";

const CHAT_MODE_VECTORS = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-mode-frames.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  readonly sendMessageRejected: unknown;
  readonly sendMessageUnknownTarget: unknown;
  readonly sendMessageResolvedRecipient: unknown;
  readonly sendMessageAddressResolved: unknown;
  readonly pluginOriginDispatch: unknown;
  readonly attachmentOnlyDispatch: unknown;
  readonly legacyReplaySendWithRecipient: unknown;
  readonly legacyReplaySendAddress: unknown;
};

describe("agent chat mode socket wire contract", () => {
  it("parses SendMessage tool-result recipients and plugin origin labels from live socket frames", () => {
    expect(readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.sendMessageRejected))?.event).toMatchObject({
      kind: "tool-result",
      id: "call-2",
      recipientObjectiveId: "obj-dormant",
      ok: false,
      summary: "no such session",
    });
    const unknownTarget = readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.sendMessageUnknownTarget))?.event;
    expect(unknownTarget).toMatchObject({ kind: "tool-result", id: "call-4", ok: true });
    expect(unknownTarget).not.toHaveProperty("recipientObjectiveId");
    expect(readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.sendMessageResolvedRecipient))?.event).toMatchObject({
      kind: "tool-result",
      id: "call-5",
      recipientObjectiveId: "obj-commander",
    });
    expect(readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.sendMessageAddressResolved))?.event).toMatchObject({
      kind: "tool-result",
      id: "address-live",
      recipientObjectiveId: "obj-commander",
    });

    const journalEvent = readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.pluginOriginDispatch))?.event;
    expect(journalEvent).toMatchObject({ kind: "dispatch", by: { kind: "plugin", pluginId: "fleet-todo" } });
    const origin = (journalEvent as { readonly by?: AgentChatOrigin } | undefined)?.by;
    expect(origin && chatOriginLabel(origin)).toBe("fleet-todo");
  });

  it("parses an attachment-only dispatch frame without text", () => {
    expect(readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.attachmentOnlyDispatch))?.event).toMatchObject({
      kind: "dispatch",
      queueId: "receipt-1",
      text: "",
      attachments: [{ id: "att-1" }],
    });
  });

  it("preserves resolved recipients and omits unresolved addresses during legacy replay", () => {
    expect(readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.legacyReplaySendWithRecipient))?.event).toMatchObject({
      kind: "tool-result",
      id: "send-1",
      recipientObjectiveId: "obj-verifier",
    });
    const sendAddress = readChatJournalEvent(JSON.stringify(CHAT_MODE_VECTORS.legacyReplaySendAddress))?.event;
    expect(sendAddress).toMatchObject({ kind: "tool-result", id: "send-address", ok: true });
    expect(sendAddress).not.toHaveProperty("recipientObjectiveId");
  });
});
