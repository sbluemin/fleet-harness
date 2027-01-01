import { describe, expect, it } from "vitest";

import {
  createConversationHistorySearchHandler,
  searchConversationHistory,
  type ConversationSearchPage,
} from "../core/host/transport/conversation-history-search.js";

describe("conversation history search", () => {
  it("searches person-facing lines across commodore, admiral, and taskforce while excluding thinking/tool lines", async () => {
    const commodorePages: Record<string, ConversationSearchPage[]> = {
      c1: [
        {
          entries: [
            { seq: 11, at: 100, kind: "thinking", text: "항구 비밀 생각" },
            { seq: 12, at: 101, kind: "tool", text: "항구 도구 출력" },
            { seq: 13, at: 102, kind: "message", text: "이전 문맥" },
            { seq: 14, at: 103, kind: "text", text: "항구 점검 보고서입니다." },
            { seq: 15, at: 104, kind: "message", text: "다음 문맥" },
          ],
          hasMore: true,
        },
        {
          entries: [
            { seq: 2, at: 50, kind: "message", text: "오래된 항구 기록" },
          ],
          hasMore: false,
        },
      ],
    };
    const c1Read = (before?: number): ConversationSearchPage =>
      before === undefined ? commodorePages.c1![0]! : commodorePages.c1![1]!;

    const hits = await searchConversationHistory(
      { query: "항구", commodoreIds: ["c1", "missing"], taskforceIds: ["tf1"], includeAdmiral: true, limit: 16 },
      {
        readCommodorePage: (id, { before }) => (id === "c1" ? c1Read(before) : null),
        readAdmiralPage: () => ({
          entries: [
            { seq: 5, at: 200, kind: "message", text: "제독에게 항구 일정 물어보기" },
            { seq: 6, at: 201, kind: "thinking", text: "항구 내부 추론" },
          ],
          hasMore: false,
        }),
        readTaskforcePage: (id) => (id === "tf1"
          ? {
            entries: [
              { seq: 1, at: 300, speaker: { kind: "person" }, text: "단체방 항구 합동 점검" },
            ],
            hasMore: false,
          }
          : null),
      },
    );

    // Recent pages across all rooms are visited before older pages of c1.
    expect(hits.map((h) => `${h.kind}:${h.id}:${h.seq}`)).toEqual([
      "commodore:c1:14",
      "admiral:admiral:5",
      "taskforce:tf1:1",
      "commodore:c1:2",
    ]);
    expect(hits[0]).toMatchObject({
      person: false,
      previous: "이전 문맥",
      next: "다음 문맥",
    });
    expect(hits.some((h) => h.text.includes("비밀 생각") || h.text.includes("도구 출력") || h.text.includes("내부 추론"))).toBe(false);
  });

  it("enforces POST, authorization, and query validation on the HTTP handler", async () => {
    const calls: { status: number; body: unknown }[] = [];
    const writeJson = (_res: unknown, status: number, body: unknown) => { calls.push({ status, body }); };
    const handler = createConversationHistorySearchHandler(
      { readCommodorePage: () => null, readAdmiralPage: () => null, readTaskforcePage: () => null },
      {
        http: { writeJson, readJsonBody: async () => ({ query: "   " }) } as never,
        security: { validateHost: () => true, isTerminalAuthorized: () => false } as never,
      },
    );
    await handler({ req: { method: "GET" } as never, res: {} as never, pathname: "/api/v1/conversations/history-search" });
    await handler({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/conversations/history-search" });

    const authed = createConversationHistorySearchHandler(
      { readCommodorePage: () => null, readAdmiralPage: () => null, readTaskforcePage: () => null },
      {
        http: { writeJson, readJsonBody: async () => ({ query: "   " }) } as never,
        security: { validateHost: () => true, isTerminalAuthorized: () => true } as never,
      },
    );
    await authed({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/conversations/history-search" });

    expect(calls).toEqual([
      { status: 405, body: { error: "method_not_allowed" } },
      { status: 401, body: { error: "unauthorized" } },
      { status: 400, body: { error: "invalid_search" } },
    ]);
  });
});
