import fs from "node:fs";

import type { CommodoreState, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { describe, expect, it } from "vitest";

import {
  commodoreChatEntries,
  commodoreCliFailure,
  commodoreConsultationCutoff,
  commodoreConversationEntries,
  failureWord,
} from "../client/commodore-chat.js";
import {
  computeObjectiveUnread,
  projectCommodoreObjectiveSplit,
  resolveCommodoreLiveAttribution,
} from "../client/commodore-objective-timeline.js";
import { getT } from "../client/i18n/index.js";
import { buildDispatchTimeline } from "../../execution/client/agent/chat/group/dispatch-flow-model.js";

const COMMODORE_CLEAR_VECTOR = JSON.parse(
  fs.readFileSync(
    new URL(
      "../../../../fleet-protocol/features/commodore/shared/vectors/commodore-clear-state.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { readonly state: CommodoreState };

describe("commodore chat failure display", () => {
  it("turns a CLI failure into a card instead of an error line and marks its bubble not sent", () => {
    const t = getT("ko");
    const entries: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "message", text: "CLI 없이 보낸 말" },
      { seq: 2, at: 1_050, kind: "wake", reasons: ["message"] },
      { seq: 3, at: 1_080, kind: "result", outcome: "error", error: "agent_signed_out", detail: "Not logged in · Please run /login" },
      { seq: 4, at: 1_090, kind: "undelivered", seqs: [1] },
      { seq: 5, at: 1_100, kind: "error", code: "agent_signed_out" },
    ];
    const conversation = commodoreConversationEntries(t, "t1", entries, [], []);
    // 말풍선은 「보내지 못함」 하나를 달고, 「오류 · …」 경고 줄은 서지 않는다 — 카드가 원인과 해결을 말한다.
    expect(conversation.find((entry) => entry.kind === "message")).toMatchObject({ deliveryNote: "보내지 못함" });
    expect(conversation.find((entry) => entry.kind === "message")).not.toHaveProperty("undelivered");
    expect(conversation.flatMap((entry) => (entry.kind === "note" ? [entry.text] : []))).toEqual([]);
    expect(commodoreCliFailure(entries)).toBe("signedout");
    // 성공한 턴이 뒤에 서면 지난 실패의 카드는 내린다.
    expect(commodoreCliFailure([...entries, { seq: 6, at: 1_200, kind: "result", outcome: "ok" }])).toBeNull();
    // 새 말이 서도 지난 실패의 카드는 내린다.
    expect(commodoreCliFailure([...entries, { seq: 6, at: 1_200, kind: "message", text: "다시" }])).toBeNull();
    // 원장(펼친 기록)은 코드를 정규화한 낱말로 남긴다 — 「오류 · 오류」가 아니다.
    const chatNotes = commodoreChatEntries(t, "t1", entries, []).flatMap((entry) => (entry.event.kind === "note" ? [entry.event.text] : []));
    expect(chatNotes).toHaveLength(1);
    expect(chatNotes[0]).toContain("Claude에 로그인되지 않았어요");
    // CLI가 없어 실패한 경우도 같은 카드다.
    expect(commodoreCliFailure([{ seq: 1, at: 1, kind: "error", code: "agent_cli_unavailable" }])).toBe("missing");
  });

  it("shows a failed turn and its retry schedule as one warning line, with the original cause only when unclassified", () => {
    const t = getT("ko");
    const entries: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "wake", reasons: ["message"] },
      { seq: 2, at: 9_000, kind: "result", outcome: "error", error: "payload_too_large", detail: "API Error: 413 request body too large" },
      { seq: 3, at: 9_001, kind: "error", code: "payload_too_large", retryAt: 129_001 },
    ];
    const notes = (list: readonly { readonly event: { readonly kind: string; readonly text?: string } }[]) =>
      list.flatMap((entry) => (entry.event.kind === "note" ? [entry.event.text ?? ""] : []));
    const chat = notes(commodoreChatEntries(t, "t1", entries, []));
    // 결말 줄과 재시도 예약 줄은 같은 실패다 — 두 줄 경고가 아니라 한 줄이다.
    expect(chat).toHaveLength(1);
    expect(chat[0]).toContain("요청 본문이 모델 한도를 넘었어요(413)");
    expect(chat[0]).toContain("다시 시도");
    // 대화 화면도 같은 한 줄만 세운다.
    expect(commodoreConversationEntries(t, "t1", entries, [], []).flatMap((entry) => (entry.kind === "note" ? [entry.text] : []))).toEqual(chat);
    // 분류되지 않은 실패는 「처리하지 못했어요」로 뭉개지 않고 원인 1줄을 보인다.
    expect(failureWord(t, "turn_failed", "동기화 중 TypeError: x is undefined")).toBe("동기화 중 TypeError: x is undefined");
    expect(failureWord(t, undefined, undefined)).toBe(t("commodore.meta.error"));
    // 옛 기록의 result.error(코드가 아닌 원문)도 그대로 읽힌다.
    expect(failureWord(t, "API Error: 500 boom", undefined)).toBe("API Error: 500 boom");
  });

  it("marks a skipped message once on its bubble and shows the reason once on the guidance line", () => {
    const t = getT("ko");
    const entries: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "message", text: "사진 커서 안 되는 말" },
      { seq: 2, at: 1_050, kind: "wake", reasons: ["message"] },
      { seq: 3, at: 1_080, kind: "result", outcome: "error", error: "image_too_large", detail: "API Error: 400 image exceeds 5 MB maximum" },
      { seq: 4, at: 1_090, kind: "error", code: "image_too_large", retryAt: 61_090 },
      { seq: 5, at: 1_100, kind: "skipped", seqs: [1], code: "image_too_large", detail: "API Error: 400 image exceeds 5 MB maximum" },
    ];
    const conversation = commodoreConversationEntries(t, "t1", entries, [], []);
    // 사람 말풍선에는 「처리 불가」 배지 하나만 세우고(전달되지 않음·사유 중복 없음), 사유는 안내 줄에만 1회 남긴다.
    const bubble = conversation.find((entry) => entry.kind === "message") as { undelivered?: boolean; deliveryNote?: string } | undefined;
    expect(bubble?.deliveryNote).toBe("처리 불가");
    expect(bubble?.undelivered).toBeUndefined();
    // 건너뛰기로 끝난 실패 구간의 앞선 오류/재시도 줄은 가려 사유가 딱 한 줄로만 보인다.
    const notes = conversation.flatMap((entry) => (entry.kind === "note" ? [entry.text] : []));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("건너뛰었어요");
    expect(notes[0]).toContain("첨부 이미지가 API 허용 크기를 넘었어요");
    expect(notes[0]).toContain("다음 대화로 이어갑니다");
    // 펼친 기록도 같은 단일 안내 줄만 세운다.
    const chat = commodoreChatEntries(t, "t1", entries, []);
    expect(chat.some((entry) => entry.event.kind === "dispatch" && entry.event.undelivered === true)).toBe(true);
    expect(chat.filter((entry) => entry.event.kind === "note").map((entry) => entry.event.kind === "note" ? entry.event.text : "")).toEqual(notes);
  });
});

describe("commodore consultation cutoff and dispatch timeline contract", () => {
  it("hides pre-clear consultations and shows post-clear consultations using the server clear state", () => {
    const clearedAt = COMMODORE_CLEAR_VECTOR.state.transcriptClearedAt!;
    const consultBoardObjective = {
      id: "obj-consult",
      title: "Consult Objective",
      consults: [
        { id: "c-before", at: clearedAt - 10, question: "Before clear?", reply: { text: "Old advice", at: clearedAt - 5 } },
        { id: "c-after", at: clearedAt + 10, question: "After clear?", reply: { text: "Fresh advice", at: clearedAt + 20 } },
      ],
    } as unknown as Parameters<typeof commodoreConversationEntries>[4][number];
    const translator = getT("en");
    // 상태 적재 전에는 지난 자문이 번쩍이지 않도록 경계를 Infinity 로 가린다.
    expect(
      commodoreConversationEntries(translator, "t1", [], [], [consultBoardObjective], undefined, null, "Commodore", commodoreConsultationCutoff(null, null)),
    ).toEqual([]);
    // 비운 뒤에는 비우기 전 자문만 빠지고 새 자문 요청·답변은 그대로 보인다.
    const visibleAfterClear = commodoreConversationEntries(
      translator,
      "t1",
      [],
      [],
      [consultBoardObjective],
      undefined,
      null,
      "Commodore",
      commodoreConsultationCutoff({ state: COMMODORE_CLEAR_VECTOR.state }, null),
    );
    expect(visibleAfterClear.map((entry) => entry.id)).toEqual([
      "consult:obj-consult:c-after:ask",
      "consult:obj-consult:c-after:reply",
    ]);
  });

  it("pages consultation lines with the loaded transcript window instead of piling every older consultation above its first line", () => {
    const t = getT("en");
    const objective = {
      id: "obj-c",
      title: "Consult Objective",
      consults: [
        { id: "old", at: 1_000, question: "Old question?", reply: { text: "Old advice", at: 1_500 } },
        // 질문은 읽은 쪽 앞, 답은 읽은 쪽 안 — 각 줄은 자기 시각으로 판단한다.
        { id: "edge", at: 4_000, question: "Edge question?", reply: { text: "Edge advice", at: 5_200 } },
        { id: "same", at: 5_000, question: "Same-time question?", reply: { text: "Same-time advice", at: 6_500 } },
        { id: "new", at: 7_000, question: "New question?", reply: { text: "New advice", at: 7_500 } },
      ],
    } as unknown as Parameters<typeof commodoreConversationEntries>[4][number];
    const latestPage: CommodoreTranscriptEntry[] = [
      { seq: 30, at: 5_000, kind: "message", text: "Latest page starts here." },
      { seq: 31, at: 6_000, kind: "text", text: "Reply in the latest page." },
      { seq: 32, at: 8_000, kind: "text", text: "Last line." },
    ];
    const olderPage: CommodoreTranscriptEntry[] = [
      { seq: 10, at: 500, kind: "message", text: "Oldest line." },
      { seq: 11, at: 2_000, kind: "text", text: "Older reply." },
    ];
    const view = { state: {} };
    const consultIds = (entries: readonly CommodoreTranscriptEntry[], cutoff: number | null) =>
      commodoreConversationEntries(t, "t1", entries, [], [objective], undefined, null, "Commodore", cutoff)
        .map((entry) => entry.id).filter((id) => id.startsWith("consult:"));

    // 기록이 아직 오지 않았으면 자문도 세우지 않는다(불러오는 동안 지난 자문 전체가 서지 않게).
    expect(commodoreConsultationCutoff(view, null, { entries: [], hasMore: false, transcriptLoaded: false })).toBe(Number.POSITIVE_INFINITY);
    expect(consultIds([], commodoreConsultationCutoff(view, null, { entries: [], hasMore: false, transcriptLoaded: false }))).toEqual([]);

    // 이전 쪽이 남아 있으면 읽은 쪽의 첫 줄(5,000)부터의 자문 줄만 선다. 같은 시각은 보인다.
    const paged = commodoreConsultationCutoff(view, null, { entries: latestPage, hasMore: true, transcriptLoaded: true });
    expect(consultIds(latestPage, paged)).toEqual([
      "consult:obj-c:same:ask", "consult:obj-c:edge:reply", "consult:obj-c:same:reply", "consult:obj-c:new:ask", "consult:obj-c:new:reply",
    ]);

    // 위로 올려 이전 쪽을 다 읽으면(hasMore=false) 그 구간의 자문이 시각 자리에 함께 선다.
    const all = [...olderPage, ...latestPage];
    const full = commodoreConsultationCutoff(view, null, { entries: all, hasMore: false, transcriptLoaded: true });
    expect(full).toBeNull();
    const merged = commodoreConversationEntries(t, "t1", all, [], [objective], undefined, null, "Commodore", full).map((entry) => entry.id);
    expect(merged.indexOf("consult:obj-c:old:ask")).toBeGreaterThan(merged.indexOf("c10"));
    expect(merged.indexOf("consult:obj-c:old:reply")).toBeLessThan(merged.indexOf("c11"));
    expect(merged.indexOf("consult:obj-c:edge:ask")).toBeGreaterThan(merged.indexOf("c11"));
    expect(merged.indexOf("consult:obj-c:edge:ask")).toBeLessThan(merged.indexOf("c30"));

    // '대화 비우기' 경계가 읽은 쪽보다 늦으면 그 경계가 그대로 이긴다.
    expect(commodoreConsultationCutoff(view, 6_000, { entries: latestPage, hasMore: true, transcriptLoaded: true })).toBe(6_000);
    expect(consultIds(latestPage, commodoreConsultationCutoff(view, 6_000, { entries: latestPage, hasMore: true, transcriptLoaded: true })))
      .toEqual(["consult:obj-c:same:reply", "consult:obj-c:new:ask", "consult:obj-c:new:reply"]);
    // 비우기 경계가 더 이르면 읽은 쪽의 첫 줄이 경계다.
    expect(commodoreConsultationCutoff(view, 100, { entries: latestPage, hasMore: true, transcriptLoaded: true })).toBe(4_999);
    // 상태가 아직 읽히지 않았으면 쪽과 무관하게 가린다.
    expect(commodoreConsultationCutoff(null, null, { entries: all, hasMore: false, transcriptLoaded: true })).toBe(Number.POSITIVE_INFINITY);
  });

  it("projects Commodore board actions into per-objective consolidated dispatch flows, omitting failed tool attempts and neighbor reason leaks", () => {
    const t = getT("ko");

    const boardObjectives = [
      {
        id: "obj-1",
        title: "창을 닫은 macOS 앱도 원격 콘솔 업데이트 수행",
        createdAt: 1_000,
        done: null,
        removed: null,
        commenced: true,
        planning: false,
        stopped: false,
        running: true,
        awaitingReview: false,
        awaitingHandoff: false,
        brief: "창을 닫은 macOS 앱의 업데이트 경로 정리",
        decisions: [],
        actions: [
          { id: "a1", at: 10_000, by: { kind: "commodore", commodoreId: "c1" }, kind: "criteria-approved" },
          { id: "a2", at: 15_000, by: { kind: "commodore", commodoreId: "c1", why: "격리 앱만 실행하도록 결정" }, kind: "decision" },
          { id: "a3", at: 26_000, by: { kind: "commodore", commodoreId: "c1" }, kind: "commence" },
        ],
        consults: [
          {
            id: "con-1",
            at: 40_000,
            question: "실패한 루프도 접을까요?",
            reply: { at: 42_000, text: "실제 반영된 단계만 남기세요." },
          },
        ],
      },
      {
        id: "obj-2",
        title: "원격 페어링 TLS 만료 경고 보완",
        createdAt: 2_000,
        done: null,
        removed: null,
        commenced: false,
        planning: true,
        stopped: false,
        running: false,
        awaitingReview: false,
        awaitingHandoff: false,
        decisions: [],
        actions: [],
        consults: [
          {
            id: "con-2",
            at: 41_000,
            question: "모바일 시트도 같이 정리할까요?",
            reply: { at: 44_000, text: null },
          },
        ],
      },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 10_000, kind: "tool", name: "objective", ok: true, action: "criteria_approve", objectiveId: "obj-1" },
      { seq: 2, at: 15_000, kind: "tool", name: "objective", ok: true, action: "decision_update", objectiveId: "obj-1" },
      { seq: 3, at: 20_000, kind: "tool", name: "objective", ok: false, action: "commence", objectiveId: "obj-1", error: "objective_busy" },
      { seq: 4, at: 26_000, kind: "tool", name: "objective", ok: true, action: "commence", objectiveId: "obj-1" },
      { seq: 5, at: 30_000, kind: "text", text: "목표를 개시했어요." },
      { seq: 13, at: 40_500, kind: "wake", reasons: ["consultation"] },
      { seq: 14, at: 41_500, kind: "text", text: "겹치는 파일을 확인하는 중이야!" },
      { seq: 6, at: 50_000, kind: "tool", name: "objective", ok: false, action: "steer", objectiveId: "obj-2", error: "held_for_person" },
      { seq: 7, at: 55_000, kind: "ask", askId: "ask-1", reason: "범위 확인", objective: { id: "obj-2", title: "원격 페어링 TLS 만료 경고 보완" }, questions: [{ text: "모바일도 표시할까요?", options: ["예", "아니오"], multiSelect: false }] },
      { seq: 8, at: 60_000, kind: "ask-answered", askId: "ask-1", answers: [{ question: "모바일도 표시할까요?", selected: ["예"], text: "7일 전부터" }] },
      { seq: 9, at: 61_000, kind: "ask", askId: "ask-a", reason: "첫 번째 질문", objective: { id: "obj-1", title: "창을 닫은 macOS 앱도 원격 콘솔 업데이트 수행" }, questions: [{ text: "A 질문?", options: ["예"], multiSelect: false }] },
      { seq: 10, at: 62_000, kind: "ask", askId: "ask-b", reason: "두 번째 질문", objective: { id: "obj-2", title: "원격 페어링 TLS 만료 경고 보완" }, questions: [{ text: "B 질문?", options: ["예"], multiSelect: false }] },
      { seq: 11, at: 63_000, kind: "ask-answered", askId: "ask-a", answers: [{ question: "A 질문?", selected: ["예"], text: "A에 대한 답" }] },
      { seq: 12, at: 65_000, kind: "error", code: "rate_limited", retryAt: 95_000 },
      { seq: 15, at: 66_000, kind: "sent", messageId: "m-sent-1", to: { id: "c2", alias: "두리" }, text: "배포 상태 확인 부탁해", ok: false, error: "peer_offline" },
      { seq: 16, at: 67_000, kind: "received", messageId: "m-recv-1", from: { id: "c2", alias: "두리" }, text: "방금 복구했어!" },
    ];

    const entries = commodoreConversationEntries(t, "c1", transcript, [], boardObjectives, undefined, null, "보리");
    // 실패한 도구 호출(c3, c6)은 대화 본류에서 생략되고(펼친 턴 기록에만 유지), 성공한 commence(c4)는 5초 전 decision_update의 why를 잘못 상속하지 않는다.
    const c2 = entries.find((entry) => entry.id === "c2" && entry.kind === "board-action");
    const c3 = entries.find((entry) => entry.id === "c3");
    const c4 = entries.find((entry) => entry.id === "c4" && entry.kind === "board-action");
    const c6 = entries.find((entry) => entry.id === "c6");
    expect(c2?.kind === "board-action" ? c2.text : "").toBe("격리 앱만 실행하도록 결정");
    expect(c3).toBeUndefined();
    expect(c4?.kind === "board-action" ? c4.text : "").toBe("");
    expect(c6).toBeUndefined();
    expect(commodoreChatEntries(t, "c1", transcript, []).some((entry) => entry.event.kind === "tool-result" && entry.event.id === "c3" && entry.event.ok === false)).toBe(true);

    const timeline = buildDispatchTimeline(entries, "ko", false);
    const groups = timeline.filter((item) => item.kind === "dispatch-group");
    expect(groups).toHaveLength(1);

    // 성공한 3단계만 obj-1 하나로 묶이며, 실패 시도만으로 빈 그룹이나 강제 펼침을 만들지 않는다.
    const firstGroup = groups[0]!.group;
    expect(firstGroup.targets).toHaveLength(1);
    expect(firstGroup.targets[0]!.steps.map((step) => step.id)).toEqual(["c1", "c2", "c4"]);
    expect(firstGroup.targets[0]!.liveStatus).toEqual({ text: "진행 중", tone: "active" });
    expect(firstGroup.forceOpen).toBe(false);
    expect(firstGroup.defaultExpanded).toBe(true);

    // buildDispatchTimeline 자체도 실패한 board-action 엔트리를 만나면 그룹을 쪼개지 않고 건너뛴다.
    const syntheticFailed: Extract<typeof entries[number], { kind: "board-action" }> = {
      ...(c4 as Extract<typeof entries[number], { kind: "board-action" }>),
      id: "c-fail",
      at: 20_000,
      status: { text: "실패", failed: true },
    };
    const withSyntheticFailed = buildDispatchTimeline([entries[0]!, entries[1]!, syntheticFailed, entries[2]!], "ko", false)
      .filter((item) => item.kind === "dispatch-group");
    expect(withSyntheticFailed).toHaveLength(1);
    expect(withSyntheticFailed[0]!.group.targets[0]!.steps.map((step) => step.id)).toEqual(["c1", "c2", "c4"]);

    // 중간 발화·다른 지휘관 자문이 끼어도 각 자문 쌍(con-1, con-2)은 correlationId 로 1쌍으로 답변 시각 자리에 통합되고,
    // 같은 askId 질문/답변 쌍(ask-1), 경고 노트(alert-note)가 구조화되며, 동시 열린 질문(ask-a, ask-b)은 분리 유지된다.
    const exchanges = timeline.filter((item) => item.kind === "exchange");
    const consultExchanges = exchanges.filter((item) => item.exchange.kind === "consult");
    expect(consultExchanges).toHaveLength(2);
    expect(consultExchanges[0]!.exchange).toMatchObject({
      kind: "consult",
      entryIds: ["consult:obj-1:con-1:ask", "consult:obj-1:con-1:reply"],
      askedAt: 40_000,
      repliedAt: 42_000,
      questionText: "실패한 루프도 접을까요?",
      replyText: "실제 반영된 단계만 남기세요.",
      noAdvice: false,
    });
    expect(consultExchanges[1]!.exchange).toMatchObject({
      kind: "consult",
      entryIds: ["consult:obj-2:con-2:ask", "consult:obj-2:con-2:reply"],
      askedAt: 41_000,
      repliedAt: 44_000,
      questionText: "모바일 시트도 같이 정리할까요?",
      replyText: null,
      noAdvice: true,
    });
    const speechIndex = timeline.findIndex((item) => item.kind === "entry" && item.entry.id === "c14");
    const con1Index = timeline.findIndex((item) => item.id === consultExchanges[0]!.id);
    expect(speechIndex).toBeGreaterThanOrEqual(0);
    expect(con1Index).toBeGreaterThan(speechIndex);
    expect(entries.some((entry) => entry.id === "c13")).toBe(false);
    expect(exchanges.some((item) => item.exchange.kind === "ask" && item.exchange.entryIds.join(",") === "c7,c8" && item.exchange.answerText?.includes("7일 전부터"))).toBe(true);
    expect(exchanges.some((item) => item.exchange.kind === "ask" && item.exchange.entryIds.join(",") === "c9" && item.exchange.answerEntry === null)).toBe(true);
    expect(exchanges.some((item) => item.exchange.kind === "ask" && item.exchange.entryIds.join(",") === "c10" && item.exchange.answerEntry === null)).toBe(true);
    expect(exchanges.some((item) => item.exchange.kind === "ask" && item.exchange.entryIds.join(",") === "c11" && item.exchange.askEntry === null && item.exchange.answerText?.includes("A에 대한 답"))).toBe(true);
    expect(timeline.some((item) => item.kind === "alert-note" && item.entry.id === "c12")).toBe(true);
    // 동료 사령관 전언(sent / received)은 exchange 카드로 가로채지 않고 원본 delegation entry로 통과해 RelayLine으로 그린다.
    const peerEntries = timeline.filter((item) => item.kind === "entry" && item.entry.kind === "delegation");
    expect(peerEntries.map((item) => item.kind === "entry" && item.entry.kind === "delegation"
      ? { id: item.id, via: item.entry.via, received: item.entry.received, ok: item.entry.ok }
      : null)).toEqual([
      { id: "c15", via: "sent", received: false, ok: false },
      { id: "c16", via: undefined, received: true, ok: true },
    ]);
    expect(exchanges.some((item) => item.exchange.entryIds.includes("c15") || item.exchange.entryIds.includes("c16"))).toBe(false);

    // 목표당 단일 누적 카드 + 자율 기상(wake) 대화 본류 비노출 + 스트리밍 중 급접힘 방지:
    // 같은 목표(obj-1)가 두 턴에 걸쳐 진행되면 1턴의 중복 카드는 사라지고 2턴의 단일 카드에 단계가 append 되며,
    // wake 줄은 본류 대화에 세우지 않고 펼친 턴 기록(commodoreChatEntries)에만 남는다.
    const multiTurnTranscript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 101_000, kind: "message", text: "진행해줘" },
      { seq: 2, at: 101_100, kind: "wake", reasons: ["message"] },
      { seq: 3, at: 101_200, kind: "tool", name: "objective", ok: true, action: "add", objectiveId: "obj-1" },
      { seq: 4, at: 101_300, kind: "tool", name: "objective", ok: true, action: "plan", objectiveId: "obj-1", summary: "단일 카드로 구상" },
      { seq: 5, at: 101_400, kind: "text", text: "목표를 올리고 구상을 맡겼어." },
      { seq: 6, at: 101_500, kind: "result", outcome: "ok" },
      // 무응답 루틴 wake 와 실제 자율 기상 턴 모두 대화 본류에 구분선을 세우지 않는다.
      { seq: 7, at: 102_000, kind: "wake", reasons: ["routine"] },
      { seq: 8, at: 102_100, kind: "result", outcome: "ok" },
      // 자율 기상 턴 — 기준 승인 후 개시하며 obj-1 의 1턴 행위를 이 단일 카드로 append 통합한다.
      { seq: 9, at: 103_000, kind: "wake", reasons: ["criteria:1", "planned:1"] },
      { seq: 10, at: 103_100, kind: "tool", name: "objective", ok: true, action: "commence", objectiveId: "obj-1", summary: "바로 착수" },
    ];
    const liveEntries = commodoreConversationEntries(
      t, "c1", multiTurnTranscript, [{ kind: "text-delta", text: "개시했어!" }], boardObjectives, undefined, null, "보리",
    );
    const liveTimeline = buildDispatchTimeline(liveEntries, "ko", true);
    const consolidatedGroups = liveTimeline.filter((item) => item.kind === "dispatch-group");
    expect(consolidatedGroups).toHaveLength(1);
    const onlyGroup = consolidatedGroups[0]!.group;
    expect(onlyGroup.entryIds).toEqual(["c3", "c4", "c10"]);
    expect(onlyGroup.targets[0]!.turnCount).toBe(2);
    expect(onlyGroup.targets[0]!.steps.map((step) => ({ id: step.id, earlier: step.isEarlier, reason: step.reason }))).toEqual([
      { id: "c3", earlier: true, reason: "창을 닫은 macOS 앱의 업데이트 경로 정리" },
      { id: "c4", earlier: true, reason: "단일 카드로 구상" },
      { id: "c10", earlier: false, reason: "바로 착수" },
    ]);
    // 스트리밍 말풍선(live)이 뒤에 붙어 있어도 턴 종료 전까지 isLive/forceOpen 이 유지된다.
    expect(onlyGroup.isLive).toBe(true);
    expect(onlyGroup.forceOpen).toBe(true);
    // wake 줄(c7, c9)은 사령관 채팅 본류에 세우지 않고, 턴 원장(commodoreChatEntries)에만 유지한다.
    expect(liveEntries.some((entry) => entry.kind === "note" && (entry.id === "c7" || entry.id === "c9"))).toBe(false);
    expect(commodoreChatEntries(t, "c1", multiTurnTranscript, []).some((entry) => entry.event.kind === "dispatch" && entry.event.text.includes("기준 제안 1"))).toBe(true);

    // 1분 안에 따로 실행한 criteria_approve 호출은 서로의 기준 문구를 섞지 않고,
    // 단일 approve("all") 호출이 같은 시각에 기록한 묶음은 함께 표시한다.
    const criteriaObjectives = [
      {
        ...boardObjectives[0]!,
        actions: [
          { id: "ca1", at: 10_000, by: { kind: "commodore", commodoreId: "c1" }, kind: "criteria-approved", proposalText: "기준 A" },
          { id: "ca2", at: 30_000, by: { kind: "commodore", commodoreId: "c1" }, kind: "criteria-approved", proposalText: "기준 B" },
          { id: "ca3", at: 30_002, by: { kind: "commodore", commodoreId: "c1" }, kind: "criteria-approved", proposalText: "기준 C" },
        ],
      },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];
    const criteriaTranscript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 10_000, kind: "tool", name: "objective", ok: true, action: "criteria_approve", objectiveId: "obj-1" },
      { seq: 2, at: 30_000, kind: "tool", name: "objective", ok: true, action: "criteria_approve", objectiveId: "obj-1" },
    ];
    const criteriaEntries = commodoreConversationEntries(t, "c1", criteriaTranscript, [], criteriaObjectives, undefined, null, "보리");
    const ca1Entry = criteriaEntries.find((entry) => entry.id === "c1" && entry.kind === "board-action");
    const ca2Entry = criteriaEntries.find((entry) => entry.id === "c2" && entry.kind === "board-action");
    expect(ca1Entry?.kind === "board-action" ? ca1Entry.text : "").toBe("기준 A");
    expect(ca2Entry?.kind === "board-action" ? ca2Entry.text : "").toBe("- 기준 B\n- 기준 C");
  });

  it("renders legacy objective aliases and the 5 split board tools with identical activity labels, targets, and read summaries", () => {
    const t = getT("ko");
    const boardObjectives = [
      {
        id: "obj-compat",
        title: "보드 도구 분리 검증",
        brief: "브리핑 원문",
        addedBy: { kind: "commodore", commodoreId: "c1", why: "요청 정리" },
        createdAt: 1_000,
        done: null,
        removed: null,
        commenced: true,
        planning: false,
        stopped: false,
        running: true,
        awaitingReview: false,
        awaitingHandoff: false,
        decisions: [],
        actions: [],
        consults: [],
      },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];
    const index = { live: boardObjectives, finished: [] };

    const writePairs: readonly { readonly oldName: string; readonly newName: string; readonly action: string; readonly summary?: string }[] = [
      { oldName: "console_objectives", newName: "objective_run", action: "add" },
      { oldName: "objective", newName: "objective_manage", action: "edit" },
      { oldName: "objectives", newName: "objective_run", action: "commence", summary: "계획 승인 후 개시" },
      { oldName: "console_objectives_detail", newName: "objective_review", action: "criteria_approve" },
      { oldName: "objective", newName: "objective_consult", action: "decision_update", summary: "단위 도구 대신 5개 묶음 확정" },
      { oldName: "objective", newName: "objective_consult", action: "consult_answer" },
    ];
    const buildWrites = (pick: "oldName" | "newName"): CommodoreTranscriptEntry[] => [
      { seq: 1, at: 10_000, kind: "wake", reasons: ["message"] },
      ...writePairs.map((pair, idx): CommodoreTranscriptEntry => ({
        seq: idx + 2, at: 10_100 + idx * 100, kind: "tool", name: pair[pick], ok: true,
        action: pair.action, objectiveId: "obj-compat", title: "보드 도구 분리 검증",
        ...(pair.summary ? { summary: pair.summary } : {}),
      })),
      { seq: writePairs.length + 2, at: 12_000, kind: "result", outcome: "ok" },
    ];

    const oldConv = commodoreConversationEntries(t, "c1", buildWrites("oldName"), [], boardObjectives, undefined, [], "보리");
    const newConv = commodoreConversationEntries(t, "c1", buildWrites("newName"), [], boardObjectives, undefined, [], "보리");
    expect(newConv).toEqual(oldConv);
    expect(newConv.filter((entry) => entry.kind === "board-action").map((entry) => [entry.actionKey, entry.target?.id])).toEqual([
      ["add", "obj-compat"], ["edit", "obj-compat"], ["commence", "obj-compat"], ["criteria_approve", "obj-compat"], ["decision_update", "obj-compat"],
    ]);
    expect(buildDispatchTimeline(newConv, "ko", false)).toEqual(buildDispatchTimeline(oldConv, "ko", false));

    const toolDetailsOf = (entries: readonly ReturnType<typeof commodoreChatEntries>[number][]) =>
      entries.flatMap((entry) => (entry.event.kind === "tool" ? [{ detail: entry.event.detail, references: entry.event.references }] : []));
    expect(toolDetailsOf(commodoreChatEntries(t, "c1", buildWrites("newName"), [], undefined, index)))
      .toEqual(toolDetailsOf(commodoreChatEntries(t, "c1", buildWrites("oldName"), [], undefined, index)));

    const reads: readonly { readonly oldName: string; readonly summary: string }[] = [
      { oldName: "console_objectives", summary: "list" },
      { oldName: "console_objectives_detail", summary: "read" },
      { oldName: "objective", summary: "evidence" },
      { oldName: "objective", summary: "search" },
    ];
    const buildReads = (useNew: boolean): CommodoreTranscriptEntry[] => [
      { seq: 1, at: 20_000, kind: "wake", reasons: ["message"] },
      ...reads.map((item, idx): CommodoreTranscriptEntry => ({ seq: idx + 2, at: 20_100 + idx * 100, kind: "tool", name: useNew ? "objective_view" : item.oldName, summary: item.summary, ok: true })),
      { seq: reads.length + 2, at: 21_000, kind: "result", outcome: "ok" },
    ];
    const oldRead = toolDetailsOf(commodoreChatEntries(t, "c1", buildReads(false), [], undefined, index));
    const newRead = toolDetailsOf(commodoreChatEntries(t, "c1", buildReads(true), [], undefined, index));
    expect(newRead).toEqual(oldRead);
    expect(newRead.map((item) => item.detail)).toEqual([t("commodore.readAction.list"), t("commodore.readAction.read"), t("commodore.readAction.evidence"), "search"]);
  });
});

describe("commodore objective panel turn separation (Stage 1 retroactive + Stage 2 metadata)", () => {
  it("separates wake and panel-input turns into objective timelines, emits decision-only main alerts, and preserves main mentions without cross-link noise", () => {
    const t = getT("ko");
    const objectives = [
      { id: "o1", title: "결제 재시도 정책 정리", done: null, removed: null, commenced: true, running: true, awaitingReview: true, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
      { id: "o2", title: "문서 역링크 점검", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
      { id: "o3", title: "설정 화면 다국어 누락", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      // 1) 사람 메인 대화 + [@목표] 언급 (메인 유지 + o2에 참조 1줄)
      { seq: 1, at: 1_000, kind: "message", text: "\uFFFC 남은 고아 문서는 다음 주로 미뤄도 돼", references: [{ id: "o2", title: "문서 역링크 점검" }] },
      { seq: 2, at: 1_050, kind: "wake", reasons: ["message"] },
      { seq: 3, at: 1_100, kind: "text", text: "알겠어, 지휘관에게 그렇게 넘길게." },
      { seq: 4, at: 1_150, kind: "result", outcome: "ok" },
      // 2) 1단계 소급 단순 진행 깨움(settled:1) — 메인 알림 없음, o2 타임라인 + 안 읽음 점만
      { seq: 5, at: 2_000, kind: "wake", reasons: ["settled:1"] },
      { seq: 6, at: 2_010, kind: "wake-scope", woke: [{ id: "o2", codes: ["settled"] }] },
      { seq: 7, at: 2_050, kind: "tool", name: "objective_run", ok: true, action: "commence", objectiveId: "o2", title: "문서 역링크 점검" },
      { seq: 8, at: 2_100, kind: "text", text: "첫 미션이 끝났어. 깨진 링크 6건을 고쳤어." },
      { seq: 9, at: 2_150, kind: "result", outcome: "ok" },
      // 3) 1단계 소급 결정 필요 깨움(review:2 + hand_to_person) — 메인 1줄 알림 + o1 확인 필요 배지
      { seq: 10, at: 3_000, kind: "wake", reasons: ["review:2"] },
      { seq: 11, at: 3_010, kind: "wake-scope", woke: [{ id: "o1", codes: ["review"] }] },
      { seq: 12, at: 3_050, kind: "tool", name: "objective_review", ok: true, action: "hand_to_person", objectiveId: "o1", summary: "기준 2건 승인 여부를 골라 주세요" },
      { seq: 13, at: 3_100, kind: "text", text: "남은 기준 두 개는 네가 정해 줘야 해." },
      { seq: 14, at: 3_150, kind: "result", outcome: "ok" },
      // 4) 다중 목표 동시 깨움(단일 threadObjectiveId 없음) — o1·o3 양쪽 표시, cross-link 문구 0건
      { seq: 15, at: 4_000, kind: "wake", reasons: ["status:2"], source: "wake" },
      { seq: 16, at: 4_010, kind: "wake-scope", woke: [{ id: "o1", codes: ["status"] }, { id: "o3", codes: ["status"] }], source: "wake" },
      { seq: 17, at: 4_100, kind: "text", text: "두 목표가 같은 설정 저장소를 써서 순서를 맞췄어.", source: "wake" },
      { seq: 18, at: 4_150, kind: "result", outcome: "ok", source: "wake" },
      // 5) 2단계 목표 패널 입력 턴(threadObjectiveId: o1) — 메인에서 제외, o1 타임라인 귀속
      { seq: 19, at: 5_000, kind: "message", text: "최대 재시도는 3회로 가자", threadObjectiveId: "o1" },
      { seq: 20, at: 5_050, kind: "wake", reasons: ["message"], turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      { seq: 21, at: 5_100, kind: "text", text: "최대 3회로 지휘관에게 넘겼어.", turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      { seq: 22, at: 5_150, kind: "result", outcome: "ok", turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      // 6) 혼합 턴(source: mixed) — 메인에 유지
      { seq: 23, at: 6_000, kind: "message", text: "전체 진행 요약해 줘" },
      { seq: 24, at: 6_050, kind: "wake", reasons: ["message", "settled:1"], turnId: "t-mix-1", source: "mixed" },
      { seq: 25, at: 6_100, kind: "text", text: "세 목표 모두 순조롭게 돌고 있어.", turnId: "t-mix-1", source: "mixed" },
      { seq: 26, at: 6_150, kind: "result", outcome: "ok", turnId: "t-mix-1", source: "mixed" },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
    });

    // 메인에는 사람 메시지 2건(c1, c23), 사람/혼합 답 2건(c3, c25), 결정 필요 1줄 알림 1건(alert:10)만 남는다.
    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "message:c1",
      "message:c3",
      "objective-alert:alert:10",
      "message:c23",
      "message:c25",
    ]);
    // 메인 알림은 review:2 1건만 생성되며 원시 코드('review:2')가 노출되지 않는다.
    const alert = split.mainEntries.find((entry) => entry.kind === "objective-alert");
    expect(alert && alert.kind === "objective-alert" ? { title: alert.title, summary: alert.summary, seen: alert.seen } : null).toEqual({
      title: "결제 재시도 정책 정리",
      summary: "기준 2건 승인 여부를 골라 주세요",
      seen: false,
    });

    // o2: 메인 언급 참조 1줄 + settled 진행 보고 + DispatchFlow용 boardAction
    const o2 = split.byObjective.get("o2")!;
    expect(o2.items.some((item) => item.kind === "main-ref" && item.seq === 1)).toBe(true);
    expect(o2.items.some((item) => item.kind === "reply" && item.seq === 8 && item.needsDecision === false)).toBe(true);
    expect(o2.boardActions.map((entry) => entry.id)).toEqual(["c7"]);
    expect(computeObjectiveUnread(o2, 0, false)).toEqual({ decisionCount: 0, hasProgressUpdate: true });

    // o1: review 결정 필요 보고 + 다중 깨움 본문(cross-link 없음) + 패널 입력(c19) 및 답(c21)
    const o1 = split.byObjective.get("o1")!;
    expect(o1.items.some((item) => item.kind === "reply" && item.seq === 13 && item.needsDecision === true)).toBe(true);
    expect(o1.items.some((item) => item.kind === "reply" && item.seq === 17)).toBe(true);
    expect(o1.items.some((item) => item.kind === "human" && item.seq === 19)).toBe(true);
    expect(o1.items.some((item) => item.kind === "reply" && item.seq === 21)).toBe(true);
    expect(o1.items.filter((item) => (item as { kind: string }).kind === "cross-link")).toEqual([]);
    expect(o1.boardActions.map((entry) => entry.id)).toEqual(["c12"]);
    expect(computeObjectiveUnread(o1, 0, false)).toEqual({ decisionCount: 1, hasProgressUpdate: true });

    // o1 읽음 기준선을 올리면 안 읽음 배지와 메인 알림 seen이 함께 해제된다.
    const readSplit = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
      readWatermarks: new Map([["o1", o1.maxSeq]]),
    });
    expect(computeObjectiveUnread(readSplit.byObjective.get("o1"), o1.maxSeq, false)).toEqual({ decisionCount: 0, hasProgressUpdate: false });
    const seenAlert = readSplit.mainEntries.find((entry) => entry.kind === "objective-alert");
    expect(seenAlert && seenAlert.kind === "objective-alert" ? seenAlert.seen : false).toBe(true);

    // o3: 다중 깨움 본문 표시, cross-link 항목 0건
    const o3 = split.byObjective.get("o3")!;
    expect(o3.items.some((item) => item.kind === "reply" && item.seq === 17)).toBe(true);
    expect(o3.items.filter((item) => (item as { kind: string }).kind === "cross-link")).toEqual([]);

    // 라이브 귀속: 목표 패널/깨움 턴 스트리밍은 목표로, 혼합/메인 턴 스트리밍은 메인으로 귀속한다.
    const liveToObjective = resolveCommodoreLiveAttribution(
      [{ seq: 30, at: 7_000, kind: "wake", reasons: ["message"], turnId: "t-live-1", source: "human", threadObjectiveId: "o1" }],
      [{ kind: "text-delta", text: "진행 중...", turnId: "t-live-1", source: "human", threadObjectiveId: "o1" }],
      { turnId: "t-live-1", source: "human", threadObjectiveId: "o1" },
    );
    expect(liveToObjective).toEqual({ target: "objectives", objectiveIds: ["o1"], streamingText: "진행 중...", streamingTool: null });

    const liveToMain = resolveCommodoreLiveAttribution(
      [{ seq: 31, at: 7_100, kind: "wake", reasons: ["message"], turnId: "t-live-2", source: "mixed" }],
      [{ kind: "text-delta", text: "메인 답...", turnId: "t-live-2", source: "mixed" }],
      { turnId: "t-live-2", source: "mixed" },
    );
    expect(liveToMain).toEqual({ target: "main", objectiveIds: [], streamingText: "메인 답...", streamingTool: null });
  });

  it("moves objective-bound asks out of main chat into the objective timeline and deduplicates overlapping decision alerts in chronological place", () => {
    const t = getT("ko");
    const objectives = [
      { id: "o1", title: "결제 재시도 정책 정리", done: null, removed: null, commenced: true, running: true, awaitingReview: true, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
      { id: "o2", title: "문서 역링크 점검", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      // 1) 다중 목표 깨움: o1(review) + o2(stalled) -> o1·o2 결정 알림 후보
      { seq: 1, at: 1_000, kind: "wake", reasons: ["review:1", "stalled:1"], source: "wake" },
      { seq: 2, at: 1_010, kind: "wake-scope", woke: [{ id: "o1", codes: ["review"] }, { id: "o2", codes: ["stalled"] }], source: "wake" },
      { seq: 3, at: 1_050, kind: "text", text: "결제 정책 검토와 문서 점검 정체를 확인해 주세요.", source: "wake" },
      { seq: 4, at: 1_080, kind: "result", outcome: "ok", source: "wake" },
      // 2) 메인 대화
      { seq: 5, at: 2_000, kind: "message", text: "지금 상황 알려 줘" },
      { seq: 6, at: 2_050, kind: "wake", reasons: ["message"], turnId: "t-human-1", source: "human" },
      { seq: 7, at: 2_100, kind: "text", text: "정리 중이고 결제 정책은 확인이 필요해.", turnId: "t-human-1", source: "human" },
      // 같은 사람 턴 안에서 o1에 매인 확인 질문(ask) 발생 -> 메인에서 빼고 o1 타임라인으로 이동, o1 중복 알림은 이 시점 1줄로 병합
      {
        seq: 8,
        at: 2_150,
        kind: "ask",
        askId: "ask-o1",
        objective: { id: "o1", title: "결제 재시도 정책 정리" },
        reason: "재시도 상한을 확정해야 합니다",
        questions: [{ text: "최대 재시도 횟수는?", options: ["3회", "5회"], multiSelect: false }],
        turnId: "t-human-1",
        source: "human",
      },
      // 목표 없는 사령관 일반 확인 질문 -> 메인 채팅에 그대로 유지
      {
        seq: 9,
        at: 2_200,
        kind: "ask",
        askId: "ask-general",
        reason: "전체 브리핑 주기를 정할까요?",
        questions: [{ text: "알림 주기", options: ["매일", "매주"], multiSelect: false }],
        turnId: "t-human-1",
        source: "human",
      },
      { seq: 10, at: 2_250, kind: "result", outcome: "ok", turnId: "t-human-1", source: "human" },
      // 3) o1 확인 질문에 답함 -> o1 타임라인으로 이동
      {
        seq: 11,
        at: 3_000,
        kind: "ask-answered",
        askId: "ask-o1",
        answers: [{ question: "최대 재시도 횟수는?", selected: ["3회"], text: "" }],
      },
      // 4) 후속 메인 메시지
      { seq: 12, at: 4_000, kind: "message", text: "고마워, 계속 진행해 줘" },
      { seq: 13, at: 4_050, kind: "wake", reasons: ["message"], turnId: "t-human-2", source: "human" },
      { seq: 14, at: 4_100, kind: "text", text: "바로 이어갈게.", turnId: "t-human-2", source: "human" },
      { seq: 15, at: 4_150, kind: "result", outcome: "ok", turnId: "t-human-2", source: "human" },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
    });

    // 메인 채팅 흐름:
    // - at 1_000: o2만 남은 결정 알림 1줄(alert:1) — o1은 later alert:8로 병합되어 중복 0건
    // - at 2_000 / 2_100: 사람 메시지와 사령관 답
    // - at 2_150: o1의 ask는 메인에서 빠지고 실제 발생 자리(c7 뒤, c9 앞)에 1줄 알림(alert:8)만 표시
    // - at 2_200: 목표 없는 일반 ask(c9)는 메인 유지
    // - at 4_000 / 4_100: 후속 메인 대화
    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "objective-alert:alert:1",
      "message:c5",
      "message:c7",
      "objective-alert:alert:8",
      "board-action:c9",
      "message:c12",
      "message:c14",
    ]);

    const mainAlerts = split.mainEntries.filter(
      (entry): entry is Extract<(typeof split.mainEntries)[number], { kind: "objective-alert" }> => entry.kind === "objective-alert",
    );
    expect(mainAlerts.map((item) => ({ id: item.id, objectiveIds: item.objectiveIds, title: item.title, at: item.at }))).toEqual([
      { id: "alert:1", objectiveIds: ["o2"], title: "문서 역링크 점검", at: 1_050 },
      { id: "alert:8", objectiveIds: ["o1"], title: "결제 재시도 정책 정리", at: 2_150 },
    ]);

    // o1 타임라인에 이동된 확인 질문(needsDecision: true)과 답변(human)이 모두 들어간다.
    const o1 = split.byObjective.get("o1")!;
    expect(o1.items.some((item) => item.kind === "reply" && item.seq === 8 && item.needsDecision === true && item.text.includes("재시도 상한을 확정해야 합니다"))).toBe(true);
    expect(o1.items.some((item) => item.kind === "human" && item.seq === 11 && item.text.includes("3회"))).toBe(true);
  });

  it("routes post-steer main-chat output back to main when a panel turn clears threadObjectiveId", () => {
    const t = getT("ko");
    const objectives = [
      { id: "o1", title: "결제 재시도 정책 정리", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "message", text: "패널에서 먼저 질문", threadObjectiveId: "o1" },
      { seq: 2, at: 1_020, kind: "wake", reasons: ["message"], turnId: "t-steer-1", source: "human", threadObjectiveId: "o1" },
      { seq: 3, at: 1_050, kind: "text", text: "패널 A 선행 답", turnId: "t-steer-1", source: "human", threadObjectiveId: "o1" },
      { seq: 4, at: 1_080, kind: "message", text: "메인에서 중간 질문" },
      { seq: 5, at: 1_090, kind: "delivered", seqs: [4] },
      { seq: 6, at: 1_120, kind: "text", text: "메인 후속 답", turnId: "t-steer-1", source: "human" },
      { seq: 7, at: 1_150, kind: "result", outcome: "ok", turnId: "t-steer-1", source: "human" },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
    });

    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "message:c4",
      "message:c6",
    ]);
    const o1 = split.byObjective.get("o1")!;
    expect(o1.items.filter((item) => item.kind === "human" || item.kind === "reply").map((item) => item.id)).toEqual([
      "c1",
      "c3",
    ]);

    const liveAfterSteer = resolveCommodoreLiveAttribution(
      transcript.slice(0, 5),
      [{ kind: "text-delta", text: "메인 스트리밍", turnId: "t-steer-1", source: "human" }],
    );
    expect(liveAfterSteer).toEqual({ target: "main", objectiveIds: [], streamingText: "메인 스트리밍", streamingTool: null });
  });

  it("projects objective consultations into each objective timeline while respecting clearedAt cutoff", () => {
    const t = getT("ko");
    const objectives = [
      {
        id: "o1",
        title: "결제 재시도 정책 정리",
        done: null,
        removed: null,
        commenced: true,
        running: true,
        awaitingReview: false,
        awaitingHandoff: false,
        stopped: false,
        planning: false,
        decisions: [],
        actions: [],
        consults: [
          { id: "c-old", at: 500, question: "지우기 전 질문?", reply: { at: 600, text: "지우기 전 답" } },
          { id: "c-live", at: 2_000, question: "재시도 한도를 3회로 할까요?", reply: { at: 2_100, text: "3회로 진행하세요." } },
          { id: "c-no-advice", at: 2_500, question: "추가 확인 필요할까요?", reply: { at: 2_600, text: null } },
        ],
      },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: [],
      live: [],
      objectives,
      name: "도리",
      clearedAt: 1_000,
    });

    expect(split.mainEntries).toEqual([]);
    const o1 = split.byObjective.get("o1")!;
    const consultItems = o1.items.filter((item) => item.kind === "consult");
    expect(consultItems).toEqual([
      { kind: "consult", id: "consult:o1:c-live:ask", at: 2_000, role: "ask", text: "재시도 한도를 3회로 할까요?" },
      { kind: "consult", id: "consult:o1:c-live:reply", at: 2_100, role: "reply", text: "3회로 진행하세요." },
      { kind: "consult", id: "consult:o1:c-no-advice:ask", at: 2_500, role: "ask", text: "추가 확인 필요할까요?" },
      { kind: "consult", id: "consult:o1:c-no-advice:reply", at: 2_600, role: "reply", text: "", noAdvice: true },
    ]);
  });
});
