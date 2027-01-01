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

  it("renders markdown tables and OpenUI cards as readable text while preserving non-table pipes and code blocks", async () => {
    const richEntry = [
      "| 구간 | 항목 | 상태 |",
      "| --- | --- | --- |",
      "| 1구간 | 표지판 점검 | 완료 |",
      "",
      "```openui-lang",
      'root = Card("현장 점검", [Progress("표지판", 38, 48)])',
      "```",
    ].join("\n");
    const pipeProse = "파이프 명령은 ps | grep a | wc 로 확인하세요.";
    const pipeCode = "```sh\nps | grep a | wc\n```";

    const deps = {
      readCommodorePage: () => ({
        entries: [
          { seq: 1, at: 100, kind: "text", text: richEntry },
          { seq: 2, at: 200, kind: "message", text: pipeProse },
          { seq: 3, at: 300, kind: "text", text: pipeCode },
        ],
        hasMore: false,
      }),
      readAdmiralPage: () => null,
      readTaskforcePage: () => null,
    };

    const cardHits = await searchConversationHistory({ query: "표지판", commodoreIds: ["c1"] }, deps);
    expect(cardHits).toHaveLength(1);
    expect(cardHits[0]!.text).toContain("1구간 · 표지판 점검 · 완료");
    expect(cardHits[0]!.text).toContain("현장 점검 · 표지판 38/48");
    expect(cardHits[0]!.text).not.toContain("root = Card");
    expect(cardHits[0]!.text).not.toContain("| --- |");

    const pipeHits = await searchConversationHistory({ query: "ps | grep a | wc", commodoreIds: ["c1"] }, deps);
    expect(pipeHits.map((h) => h.seq)).toEqual([3, 2]);
    expect(pipeHits[0]!.text).toContain("ps | grep a | wc");
    expect(pipeHits[1]!.text).toContain("ps | grep a | wc");
  });
});
