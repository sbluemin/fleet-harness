import { describe, expect, it } from "vitest";
import type { CommodoreLiveEvent, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { prepareQuickCommodoreMessages } from "../../../core/client/src/app/companion-commodore-quick.js";
import { commodoreConversationEntries } from "../client/commodore-chat.js";
import { getT } from "../client/i18n/index.js";

describe("quick input for a Commodore", () => {
  it("shows the chat's words and keeps each bubble while its text settles", () => {
    const turn = { turnId: "t1", source: "wake", threadObjectiveId: "o1" } as const;
    const block = (blockId: string) => ({ blockId, objectives: [{ id: "o1", title: "Goal", state: "complete" as const }, { id: "o2", title: "Other" }] });
    const read = (entries: readonly CommodoreTranscriptEntry[], live: readonly CommodoreLiveEvent[] = []) =>
      prepareQuickCommodoreMessages(entries, commodoreConversationEntries(getT("en"), "c1", entries, [], [], undefined, [], "Bori"), null, { t: getT("en"), name: "Bori", commodoreId: "c1" })(live);
    const before: readonly CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1, kind: "text", turnId: "t0", source: "human", text: "Reply" },
      { seq: 2, at: 2, kind: "text", turnId: "t0", admiralDelegationId: "d1", text: "For the Admiral" },
      { seq: 3, at: 3, kind: "wake", ...turn, reasons: [] },
      { seq: 4, at: 4, kind: "text", ...turn, text: "First", report: block("b1") },
    ];
    const flowing = read(before, [{ kind: "text-delta", ...turn, text: "Second", report: block("b2") }]);
    const settled = read([...before, { seq: 5, at: 5, kind: "text", ...turn, text: "Second", report: block("b2") }]);
    expect(settled.map(({ entry }) => entry.text)).toEqual(["Reply", "First", "Second"]);
    expect(settled.at(-1)?.entry.report?.objectives.map(({ title }) => title)).toEqual(["Goal", "Other"]);
    expect(flowing.map(({ id, entry }) => ({ id, report: entry.report, speaker: entry.speaker }))).toEqual(settled.map(({ id, entry }) => ({ id, report: entry.report, speaker: entry.speaker })));

    const plain = read(before, [{ kind: "text-delta", ...turn, text: "Closing" }]);
    const closed = read([...before, { seq: 5, at: 5, kind: "text", ...turn, text: "Closing" }]);
    expect(plain.at(-1)?.id).toBe(closed.at(-1)?.id);
  });
});
