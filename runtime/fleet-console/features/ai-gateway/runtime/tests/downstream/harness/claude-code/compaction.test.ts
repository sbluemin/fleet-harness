import { describe, expect, it } from "vitest";

import {
  CLAUDE_COMPACT_CONTINUATION_MARKER,
  CLAUDE_COMPACT_PROMPT_MARKER,
  readClaudeCompactRequest,
  readClaudeCompactContinuation,
  stripClaudeCompactBlock,
} from "../../../../src/index.js";

describe("Claude Code compact request shapes", () => {
  it("classifies and strips only the private compact prompt block", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "keep this" }] },
      { role: "assistant", content: [{ type: "text", text: "kept" }] },
      {
        role: "user",
        content: [
          { type: "text", text: "boundary" },
          { type: "text", text: `${CLAUDE_COMPACT_PROMPT_MARKER}\n\nYour task is to create a detailed summary of the conversation so far.\n\nREMINDER: Do NOT call any tools.` },
        ],
      },
    ];
    const request = readClaudeCompactRequest(messages);
    expect(request).toEqual({ messageIndex: 2, blockIndex: 1 });
    expect(stripClaudeCompactBlock(messages, request!)).toEqual([
      messages[0],
      messages[1],
      { role: "user", content: [{ type: "text", text: "boundary" }] },
    ]);
  });

  it("does not classify quoted compact prompts or replacement summaries without proof", () => {
    const messages = [{ role: "user", content: `I saw this message: "${CLAUDE_COMPACT_PROMPT_MARKER}"` }];
    expect(readClaudeCompactRequest(messages)).toBeUndefined();
    expect(readClaudeCompactContinuation([{ role: "user", content: `${CLAUDE_COMPACT_CONTINUATION_MARKER}\n\nSummary:\nlegacy` }])).toBeUndefined();
  });
});
