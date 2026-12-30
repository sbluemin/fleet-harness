import fs from "node:fs";

import type { CommodoreEvent, CommodoreState, CommodoreTranscriptEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/types";
import { describe, expect, it, vi } from "vitest";

import { joinAdmiralLines, type CommodoreAdmiralLine } from "@fleet-console/protocol/features/commodore/shared/admiral-exchange";
import { admiralExchanges, withAdmiralExchanges } from "../client/commodore-admiral.js";
import {
  commodoreCliFailure,
  commodoreConsultationCutoff,
  commodoreConversationEntries,
  commodoreConversationTarget,
  failureWord,
} from "../client/commodore-chat.js";
import {
  COMMODORE_CHANNEL,
  installCommodoreState,
  loadTranscript,
  readCommodore,
} from "../client/commodore-state.js";
import {
  hasObjectiveUnread,
  projectCommodoreObjectiveSplit,
} from "../client/commodore-objective-timeline.js";
import {
  clampColumnSplitWidth,
  maxColumnSplitWidth,
  readColumnSplitWidth,
} from "../../../core/client/src/chrome/pane/column-split-width.js";
import {
  bindScreenStorageForTest,
  createFakeDeviceStorage,
  createFakeServerConnection,
} from "../../../core/client/src/runtime/fake-slots.js";
import { createServerStore, type ServerStore } from "../../../core/client/src/runtime/server-store.js";
import {
  COMMANDER_OBJECTIVE_PANEL_OPEN_KEY,
  createScreenStorage,
  OBJECTIVE_PANEL_FILTER_KEY,
  OBJECTIVE_PANEL_OPEN_KEY,
  OBJECTIVE_PANEL_SECTIONS_KEY,
  OBJECTIVE_PANEL_WIDTH_KEY,
} from "../../../core/client/src/runtime/screen-storage.js";
import {
  closeCommanderObjectivePanelDrawer,
  closeObjectivePanelDrawer,
  focusCommanderObjectivePanel,
  isCommanderObjectivePanelDockedOpen,
  isCommanderObjectivePanelVisible,
  isObjectivePanelDockedOpen,
  isObjectivePanelVisible,
  latchInitialObjectivePanelDockedOpen,
  markObjectiveRead,
  OBJECTIVE_PANEL_MAX_WIDTH_PX,
  OBJECTIVE_PANEL_WIDTH_SPEC,
  readCommanderObjectivePanelState,
  readObjectivePanelState,
  readObjectivePanelUiState,
  resetObjectivePanelStore,
  responsiveObjectivePanelDefaultWidth,
  setCommanderObjectivePanelOpen,
  setExpandedObjective,
  setObjectivePanelFilter,
  setObjectivePanelFilterOpen,
  setObjectivePanelOpen,
  setObjectivePanelSearchQuery,
  toggleCommanderObjectivePanel,
  toggleObjectivePanel,
  toggleObjectivePanelSearchSectionOverride,
  toggleObjectivePanelSectionCollapsed,
} from "../client/commodore-objective-panel-store.js";
import { getT } from "../client/i18n/index.js";
import { buildCommodoreTimeline, buildDispatchGroups } from "../../execution/client/agent/chat/group/dispatch-flow-model.js";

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
    const chat = commodoreConversationEntries(t, "t1", entries, [], []).flatMap((entry) => entry.kind === "note" ? [entry.text] : []);
    // 결말 줄과 재시도 예약 줄은 같은 실패다 — 두 줄 경고가 아니라 한 줄이다.
    expect(chat).toHaveLength(1);
    expect(chat[0]).toContain("요청 본문이 모델 한도를 넘었어요(413)");
    expect(chat[0]).toContain("다시 시도");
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
      { seq: 17, at: 68_000, kind: "message", text: "배포 상태 확인 부탁해" },
      { seq: 18, at: 69_000, kind: "message", text: "배포 상태 확인 부탁해", admiralDelegationId: "d1" },
      { seq: 19, at: 70_000, kind: "text", text: "확인했어요.", admiralDelegationId: "d1" },
    ];

    const entries = commodoreConversationEntries(t, "c1", transcript, [], boardObjectives, undefined, null, "보리");
    const split = projectCommodoreObjectiveSplit({ t, commodoreId: "c1", entries: transcript, live: [], objectives: boardObjectives });
    const groups = buildDispatchGroups(split.byObjective.get("obj-1")!.boardActions, "ko");
    expect(split.byObjective.get("obj-2")?.boardActions ?? []).toEqual([]);
    const timeline = buildCommodoreTimeline(entries, "ko");
    // 읽기 전용 기록 이동은 미래의 질문보다 해당 시각까지의 마지막 대화를 선택한다.
    expect(commodoreConversationTarget(entries, 41_999)).toBe("c14");
    expect(commodoreConversationTarget(entries, 0)).toBeNull();
    expect(groups).toHaveLength(1);

    const firstGroup = groups[0]!;
    expect(firstGroup.targets).toHaveLength(1);
    expect(firstGroup.targets[0]!.steps.map((step) => step.id)).toEqual(["c1", "c2", "c4"]);
    expect(firstGroup.targets[0]!.liveStatus).toEqual({ text: "진행 중", tone: "active" });
    expect(firstGroup.targets[0]!.steps[1]!.reason).toBe("격리 앱만 실행하도록 결정");
    expect(firstGroup.targets[0]!.steps[2]!.reason).toBe("");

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
    // 사령관 사이의 전언은 exchange 카드로 가로채지 않고 원본 delegation entry로 통과해 RelayLine으로 그린다.
    const peerEntries = timeline.filter((item) => item.kind === "entry" && item.entry.kind === "delegation");
    expect(peerEntries.map((item) => item.kind === "entry" && item.entry.kind === "delegation"
      ? { id: item.id, via: item.entry.via, received: item.entry.received, ok: item.entry.ok }
      : null)).toEqual([
      { id: "c15", via: "sent", received: false, ok: false },
      { id: "c16", via: undefined, received: true, ok: true },
    ]);
    expect(entries.find((entry) => entry.id === "c17")).toMatchObject({ kind: "message", speaker: { kind: "human" } });
    // 제독 위임 턴(요청·답)은 제독 화면의 몫이라 사람의 1:1에 세우지 않는다.
    expect(entries.some((entry) => entry.id === "c18" || entry.id === "c19")).toBe(false);
    expect(exchanges.some((item) => item.exchange.entryIds.includes("c15") || item.exchange.entryIds.includes("c16"))).toBe(false);

    // 두 턴의 단계는 목표 상세에 순서대로 쌓이고 자율 기상은 대화에 표시되지 않는다.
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
    const { mainEntries: liveEntries, byObjective } = projectCommodoreObjectiveSplit({
      t, commodoreId: "c1", entries: multiTurnTranscript, live: [{ kind: "text-delta", text: "개시했어!" }], objectives: boardObjectives,
    });
    const consolidatedGroups = buildDispatchGroups(byObjective.get("obj-1")!.boardActions, "ko");
    expect(consolidatedGroups).toHaveLength(1);
    expect(consolidatedGroups[0]!.entryIds).toEqual(["c3", "c4", "c10"]);
    expect(consolidatedGroups[0]!.targets[0]!.steps.map((step) => step.reason)).toEqual([
      "창을 닫은 macOS 앱의 업데이트 경로 정리", "단일 카드로 구상", "바로 착수",
    ]);
    expect(liveEntries.some((entry) => entry.kind === "note" && (entry.id === "c7" || entry.id === "c9"))).toBe(false);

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
    const criteria = projectCommodoreObjectiveSplit({ t, commodoreId: "c1", entries: criteriaTranscript, live: [], objectives: criteriaObjectives });
    expect(criteria.byObjective.get("obj-1")!.boardActions.map((entry) => entry.text)).toEqual(["기준 A", "- 기준 B\n- 기준 C"]);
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

    const panelActions = (entries: readonly CommodoreTranscriptEntry[]) =>
      projectCommodoreObjectiveSplit({ t, commodoreId: "c1", entries, live: [], objectives: boardObjectives }).byObjective.get("obj-compat")!.boardActions;
    const oldActions = panelActions(buildWrites("oldName"));
    const newActions = panelActions(buildWrites("newName"));
    expect(newActions).toEqual(oldActions);
    expect(newActions.map((entry) => [entry.actionKey, entry.target?.id])).toEqual([
      ["add", "obj-compat"], ["edit", "obj-compat"], ["commence", "obj-compat"], ["criteria_approve", "obj-compat"], ["decision_update", "obj-compat"],
    ]);

  });
});

describe("commodore objective panel visibility split (main chat vs objective panel)", () => {
  it("keeps all Commodore responses, live streaming, and human/panel messages in main chat while routing objective board actions and main-ref links to the panel", () => {
    const t = getT("ko");
    const objectives = [
      { id: "o1", title: "결제 재시도 정책 정리", done: null, removed: null, commenced: true, running: true, awaitingReview: true, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
      { id: "o2", title: "문서 역링크 점검", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
      { id: "o3", title: "설정 화면 다국어 누락", done: null, removed: null, commenced: true, running: true, awaitingReview: false, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      // 1) 메인 사람 대화 + [@목표] 언급 (메인 유지 + o2에 main-ref 1줄)
      { seq: 1, at: 1_000, kind: "message", text: "\uFFFC 남은 고아 문서는 다음 주로 미뤄도 돼", references: [{ id: "o2", title: "문서 역링크 점검" }] },
      { seq: 2, at: 1_050, kind: "wake", reasons: ["message"], turnId: "t-human-1", source: "human" },
      { seq: 3, at: 1_100, kind: "text", text: "알겠어, 지휘관에게 그렇게 넘길게.", turnId: "t-human-1", source: "human" },
      { seq: 4, at: 1_150, kind: "result", outcome: "ok", turnId: "t-human-1", source: "human" },
      // 2) 감시자 깨움 1: 1단계 소급 깨움(settled:1) — 사령관 답(c8)은 메인 유지, 보드 도구(c7)는 o2 DispatchFlow로 분리
      { seq: 5, at: 2_000, kind: "wake", reasons: ["settled:1"] },
      { seq: 6, at: 2_010, kind: "wake-scope", woke: [{ id: "o2", codes: ["settled"] }] },
      { seq: 7, at: 2_050, kind: "tool", name: "objective_run", ok: true, action: "commence", objectiveId: "o2", title: "문서 역링크 점검" },
      { seq: 8, at: 2_100, kind: "text", text: "첫 미션이 끝났어. 깨진 링크 6건을 고쳤어." },
      { seq: 9, at: 2_150, kind: "result", outcome: "ok" },
      // 3) 감시자 깨움 2: 단일 목표 threadObjectiveId가 붙은 깨움(source: "wake") — 사령관 답(c13)도 메인 유지, objective-alert 미생성
      { seq: 10, at: 3_000, kind: "wake", reasons: ["review:2"], turnId: "t-wake-single", source: "wake", threadObjectiveId: "o1" },
      { seq: 11, at: 3_010, kind: "wake-scope", woke: [{ id: "o1", codes: ["review"] }], turnId: "t-wake-single", source: "wake", threadObjectiveId: "o1" },
      { seq: 12, at: 3_050, kind: "tool", name: "objective_review", ok: true, action: "hand_to_person", objectiveId: "o1", summary: "기준 2건 승인 여부를 골라 주세요" },
      { seq: 13, at: 3_100, kind: "text", text: "남은 기준 두 개는 네가 정해 줘야 해.", turnId: "t-wake-single", source: "wake", threadObjectiveId: "o1" },
      { seq: 14, at: 3_150, kind: "result", outcome: "ok", turnId: "t-wake-single", source: "wake", threadObjectiveId: "o1" },
      // 4) 감시자 깨움 3: 다중 목표 동시 깨움(source: "wake") — 사령관 답(c17) 메인 유지, 목표 패널에 reply 미생성
      { seq: 15, at: 4_000, kind: "wake", reasons: ["status:2"], source: "wake" },
      { seq: 16, at: 4_010, kind: "wake-scope", woke: [{ id: "o1", codes: ["status"] }, { id: "o3", codes: ["status"] }], source: "wake" },
      { seq: 17, at: 4_100, kind: "text", text: "두 목표가 같은 설정 저장소를 써서 순서를 맞췄어.", source: "wake" },
      { seq: 18, at: 4_150, kind: "result", outcome: "ok", source: "wake" },
      // 5) 기존 저장 기록의 패널 입력(threadObjectiveId: o1) — 메인에 목표 언급 토큰을 붙여 투영 + o1 패널에 main-ref 1줄, 사령관 답(c21)도 메인 유지
      { seq: 19, at: 5_000, kind: "message", text: "최대 재시도는 3회로 가자", threadObjectiveId: "o1" },
      { seq: 20, at: 5_050, kind: "wake", reasons: ["message"], turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      { seq: 21, at: 5_100, kind: "text", text: "최대 3회로 지휘관에게 넘겼어.", turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      { seq: 22, at: 5_150, kind: "result", outcome: "ok", turnId: "t-panel-1", source: "human", threadObjectiveId: "o1" },
      // 6) 혼합 턴(source: mixed) + 진행 중 단일 목표 깨움 라이브 스트리밍 — 모두 메인 채팅에 노출
      { seq: 23, at: 6_000, kind: "message", text: "전체 진행 요약해 줘" },
      { seq: 24, at: 6_050, kind: "wake", reasons: ["message", "settled:1"], turnId: "t-mix-1", source: "mixed" },
      { seq: 25, at: 6_100, kind: "text", text: "세 목표 모두 순조롭게 돌고 있어.", turnId: "t-mix-1", source: "mixed" },
      { seq: 26, at: 6_150, kind: "result", outcome: "ok", turnId: "t-mix-1", source: "mixed" },
      { seq: 27, at: 7_000, kind: "wake", reasons: ["status:1"], turnId: "t-live-wake", source: "wake", threadObjectiveId: "o1" },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [{ kind: "text-delta", text: "라이브 깨움 응답...", turnId: "t-live-wake", source: "wake", threadObjectiveId: "o1" }],
      objectives,
      name: "도리",
    });

    // 메인 채팅에는 모든 사람/패널 메시지(c1, c19, c23), 감시자 깨움 3종·사람·혼합 응답(c3, c8, c13, c17, c21, c25), 라이브 스트리밍(live)이 모두 남는다.
    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "message:c1",
      "message:c3",
      "message:c8",
      "message:c13",
      "message:c17",
      "message:c19",
      "message:c21",
      "message:c23",
      "message:c25",
      "message:live",
    ]);

    // 깨움 범위·스레드·바로 앞의 보드 조치만으로는 보고가 아니다. 이름과 순서는 글에 담긴 시점 그대로다.
    expect(split.mainEntries.some((entry) => entry.kind === "message" && entry.report)).toBe(false);
    const report = { blockId: "b1", objectives: [{ id: "o3", title: "이전 제목" }, { id: "o1", title: "결제 재시도 정책 정리" }] };
    const wake = { seq: 28, at: 8_000, kind: "wake", reasons: ["review:2"], source: "wake" } as const;
    const delta = { kind: "text-delta", source: "wake", report } as const;
    const streamed = commodoreConversationEntries(t, "c1", [wake], [
      { ...delta, text: "함께 " }, { ...delta, text: "확인했어." },
      { kind: "text-delta", source: "mixed", text: "다녀와." },
    ], objectives);
    expect(streamed).toMatchObject([{ text: "함께 확인했어.", report }, { text: "다녀와." }]);
    expect(streamed[1]).not.toHaveProperty("report");
    const restored = commodoreConversationEntries(t, "c1", [wake, { seq: 29, at: 8_050, kind: "text", source: "wake", text: "함께 확인했어.", report }], [], objectives);
    expect(restored).toMatchObject([{ text: "함께 확인했어.", report }]);

    // 기존 threadObjectiveId 사람 메시지(c19)는 메인 채팅에 목표 언급 토큰이 붙어 투영된다.
    const legacyPanelMsg = split.mainEntries.find((entry) => entry.kind === "message" && entry.id === "c19");
    expect(legacyPanelMsg && legacyPanelMsg.kind === "message" ? { text: legacyPanelMsg.text, references: legacyPanelMsg.references } : null).toEqual({
      text: "\uFFFC 최대 재시도는 3회로 가자",
      references: [{ id: "o1", label: "결제 재시도 정책 정리" }],
    });

    // 새 상세 입력에는 귀속과 인라인 참조가 함께 와도 목표 토큰은 한 번만 붙는다.
    const panel = projectCommodoreObjectiveSplit({
      t, commodoreId: "c1", objectives, live: [],
      entries: [{
        seq: 1, at: 100, kind: "message", threadObjectiveId: "o1", text: "￼ ￼ ￼ ￼ 확인해 줘",
        references: [
          { id: "o1", title: "결제" },
          { kind: "peerObjective", commodoreId: "c2", id: "peer", title: "결제" },
          { kind: "tool", id: "browser", title: "Fleet Browser" },
          { kind: "tab", id: "tab-1", title: "문서" },
        ],
      }],
    });
    expect(panel.mainEntries).toMatchObject([{ text: "￼ ￼ ￼ ￼ 확인해 줘", references: [
      { id: "o1" },
      { kind: "peerObjective", commodoreId: "c2", id: "peer", label: "결제" },
      { kind: "tool", id: "browser", label: "Fleet Browser" },
      { kind: "tab", id: "tab-1", label: "문서" },
    ] }]);
    expect([...panel.byObjective.keys()]).toEqual(["o1"]);

    // o2: 메인 언급 참조(main-ref) + 보드 동작(c7)만 두고 사령관 reply 말풍선은 두지 않는다.
    const o2 = split.byObjective.get("o2")!;
    expect(o2.items.map((item) => item.kind)).toEqual(["main-ref"]);
    expect(o2.boardActions.map((entry) => entry.id)).toEqual(["c7"]);
    expect(o2.latestActivityAt).toBe(2_050);
    expect(hasObjectiveUnread(o2, 0, false)).toBe(true);
    expect(hasObjectiveUnread(o2, 2_050, false)).toBe(false);
    expect(hasObjectiveUnread(o2, 0, true)).toBe(false);

    // o1: 보드 동작(c12) + 기존 패널 입력의 main-ref(c19)만 두고 reply/human 항목은 두지 않는다.
    const o1 = split.byObjective.get("o1")!;
    expect(o1.items).toEqual([
      { kind: "main-ref", id: "ref:19:o1", seq: 19, at: 5_000, excerpt: "최대 재시도는 3회로 가자" },
    ]);
    expect(o1.boardActions.map((entry) => entry.id)).toEqual(["c12"]);
    expect(o1.latestActivityAt).toBe(3_050);
    expect(hasObjectiveUnread(o1, 0, false)).toBe(true);
    expect(hasObjectiveUnread(o1, o1.latestActivityAt, false)).toBe(false);

    // o3: 보드 동작·자문·언급이 없으므로 패널 버킷을 만들지 않는다.
    expect(split.byObjective.get("o3")).toBeUndefined();
  });

  it("keeps objective-bound and general decision requests (ask/ask-answered) in main chat without emitting objective-alert or panel replies", () => {
    const t = getT("ko");
    const objectives = [
      { id: "o1", title: "결제 재시도 정책 정리", done: null, removed: null, commenced: true, running: true, awaitingReview: true, awaitingHandoff: false, stopped: false, planning: false, decisions: [], actions: [], consults: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "message", text: "지금 상황 알려 줘" },
      { seq: 2, at: 1_050, kind: "wake", reasons: ["message"], turnId: "t-human-1", source: "human" },
      { seq: 3, at: 1_100, kind: "text", text: "결제 정책 확인이 필요해.", turnId: "t-human-1", source: "human" },
      {
        seq: 4,
        at: 1_150,
        kind: "ask",
        askId: "ask-o1",
        objective: { id: "o1", title: "결제 재시도 정책 정리" },
        reason: "재시도 상한을 확정해야 합니다",
        questions: [{ text: "최대 재시도 횟수는?", options: ["3회", "5회"], multiSelect: false }],
        turnId: "t-human-1",
        source: "human",
      },
      {
        seq: 5,
        at: 1_200,
        kind: "ask",
        askId: "ask-general",
        reason: "전체 브리핑 주기를 정할까요?",
        questions: [{ text: "알림 주기", options: ["매일", "매주"], multiSelect: false }],
        turnId: "t-human-1",
        source: "human",
      },
      { seq: 6, at: 1_250, kind: "result", outcome: "ok", turnId: "t-human-1", source: "human" },
      {
        seq: 7,
        at: 2_000,
        kind: "ask-answered",
        askId: "ask-o1",
        answers: [{ question: "최대 재시도 횟수는?", selected: ["3회"], text: "" }],
      },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
    });

    // 목표에 매인 ask(c4)·일반 ask(c5)·ask-answered(c7) 모두 메인 채팅에 그대로 유지된다.
    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual([
      "message:c1",
      "message:c3",
      "board-action:c4",
      "board-action:c5",
      "board-action:c7",
    ]);
    expect(split.byObjective.get("o1")).toBeUndefined();
  });

  it("projects consultations only into the objective panel (never main chat), ignores consult_answer board actions, and drives unread watermarks from consult/board activity only", () => {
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
      {
        id: "o2",
        title: "문서 역링크 점검",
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
        consults: [],
      },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      // consult_answer 도구는 보드 동작 줄로 중복 생성하지 않는다.
      { seq: 1, at: 2_100, kind: "tool", name: "objective_consult", ok: true, action: "consult_answer", objectiveId: "o1", title: "결제 재시도 정책 정리" },
      // main-ref만 있는 목표(o2)는 패널 안 읽음 점을 만들지 않는다.
      { seq: 2, at: 2_200, kind: "message", text: "\uFFFC 확인만 부탁해", references: [{ id: "o2", title: "문서 역링크 점검" }] },
    ];

    const split = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: transcript,
      live: [],
      objectives,
      name: "도리",
      clearedAt: 1_000,
    });

    // 자문과 consult_answer는 메인 채팅에 서지 않고, 사람 언급 메시지(c2)만 메인에 선다.
    expect(split.mainEntries.map((entry) => `${entry.kind}:${entry.id}`)).toEqual(["message:c2"]);

    const o1 = split.byObjective.get("o1")!;
    expect(o1.boardActions).toEqual([]);
    const consultItems = o1.items.filter((item) => item.kind === "consult");
    expect(consultItems).toEqual([
      { kind: "consult", id: "consult:o1:c-live:ask", at: 2_000, role: "ask", text: "재시도 한도를 3회로 할까요?" },
      { kind: "consult", id: "consult:o1:c-live:reply", at: 2_100, role: "reply", text: "3회로 진행하세요." },
      { kind: "consult", id: "consult:o1:c-no-advice:ask", at: 2_500, role: "ask", text: "추가 확인 필요할까요?" },
      { kind: "consult", id: "consult:o1:c-no-advice:reply", at: 2_600, role: "reply", text: "", noAdvice: true },
    ]);
    // 안 읽음 기준선은 표시되는 자문/보드 동작의 최신 시각(2_600)으로 계산된다.
    expect(o1.latestActivityAt).toBe(2_600);
    expect(hasObjectiveUnread(o1, 2_100, false)).toBe(true);
    expect(hasObjectiveUnread(o1, 2_600, false)).toBe(false);

    // main-ref만 있는 목표는 안 읽음 기준 시각이 0이라 안 읽음 점을 만들지 않으며, 자기 @제목 접두어는 생략한다.
    const o2 = split.byObjective.get("o2")!;
    expect(o2.items).toEqual([
      { kind: "main-ref", id: "ref:2:o2", seq: 2, at: 2_200, excerpt: "확인만 부탁해" },
    ]);
    expect(o2.latestActivityAt).toBe(0);
    expect(hasObjectiveUnread(o2, 0, false)).toBe(false);

    // 단순 생성(add)·메타 수정(edit)은 흐름 카드에는 남기되 안 읽음 기준 시각을 올리지 않는다.
    const passiveSplit = projectCommodoreObjectiveSplit({
      t,
      commodoreId: "c1",
      entries: [
        { seq: 1, at: 3_000, kind: "tool", name: "objective_run", ok: true, action: "add", objectiveId: "o2", title: "문서 역링크 점검" },
        { seq: 2, at: 3_100, kind: "tool", name: "objective_manage", ok: true, action: "edit", objectiveId: "o2", title: "문서 역링크 점검" },
        { seq: 3, at: 3_200, kind: "message", text: "\uFFFC 그리고 \uFFFC 같이 확인해 줘", references: [{ id: "o2", title: "문서 역링크 점검" }, { id: "o1", title: "결제 재시도 정책 정리" }] },
      ],
      live: [],
      objectives,
      name: "도리",
    });
    const o2Passive = passiveSplit.byObjective.get("o2")!;
    expect(o2Passive.boardActions).toHaveLength(2);
    expect(o2Passive.latestActivityAt).toBe(0);
    expect(hasObjectiveUnread(o2Passive, 0, false)).toBe(false);
    expect(o2Passive.items).toEqual([
      { kind: "main-ref", id: "ref:3:o2", seq: 3, at: 3_200, excerpt: "그리고 @결제 재시도 정책 정리 같이 확인해 줘" },
    ]);

    // 중간 뷰포트(스테이지 < 1120px)에서는 수동 저장 폭이 없을 때 기본 패널 폭이 탄력 축소된다.
    expect(responsiveObjectivePanelDefaultWidth(1_160)).toBe(380);
    expect(responsiveObjectivePanelDefaultWidth(1_048)).toBe(325);
    expect(responsiveObjectivePanelDefaultWidth(900)).toBe(320);

    // 넓은 창에서는 컨테이너 허용 상한(stageWidth - 480 - 28)까지 확장하고, 실측 전 저장값 상한 보호를 유지한다.
    expect(maxColumnSplitWidth(1_640, OBJECTIVE_PANEL_WIDTH_SPEC)).toBe(1_132);
    expect(maxColumnSplitWidth(1_102, OBJECTIVE_PANEL_WIDTH_SPEC)).toBe(594);
    expect(clampColumnSplitWidth(9_999, 0, OBJECTIVE_PANEL_WIDTH_SPEC)).toBe(OBJECTIVE_PANEL_MAX_WIDTH_PX);
  });

  it("unifies objective panel UI state across commodores, persists device prefs safely, and isolates per-commodore content", () => {
    // 1. 기존 너비 키만 저장돼 있고 새 키가 없거나 손상된 값이어도 예외 없이 기존 너비·기본값으로 복원된다.
    const legacyBackend = createFakeDeviceStorage({
      [OBJECTIVE_PANEL_WIDTH_KEY]: "444",
      [OBJECTIVE_PANEL_OPEN_KEY]: "invalid",
      [OBJECTIVE_PANEL_SECTIONS_KEY]: "{broken-json",
      [OBJECTIVE_PANEL_FILTER_KEY]: JSON.stringify({ filter: "unknown", filterOpen: "yes" }),
    });
    const legacyStorage = createScreenStorage({ backend: legacyBackend, coalesceMs: 0 });
    const releaseLegacy = bindScreenStorageForTest(legacyStorage);
    try {
      resetObjectivePanelStore();
      expect(readColumnSplitWidth(legacyStorage.device, OBJECTIVE_PANEL_WIDTH_SPEC)).toBe(444);
      expect(readObjectivePanelUiState()).toMatchObject({
        dockedOpen: null,
        sessionDockedFallback: null,
        drawerOpen: false,
        sectionCollapsed: { "not-started": false, completed: true },
        filter: "all",
        filterOpen: false,
      });
      expect(readObjectivePanelState("c1")).toMatchObject({ searchQuery: "", searchSectionOverrides: {} });

      // 2. 최초 미설정 상태에서 1회 래치된 도킹 상태가 사령관 전환 시 흔들리지 않고,
      //    { persist: false } 자동 열림은 storage.device를 오염시키지 않으며 사용자 명시 설정을 덮어쓰지 않는다.
      latchInitialObjectivePanelDockedOpen(true);
      expect(isObjectivePanelDockedOpen("c1", true)).toBe(true);
      expect(isObjectivePanelDockedOpen("c2", false)).toBe(true);
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("invalid");

      resetObjectivePanelStore();
      setObjectivePanelOpen("c1", true, false, { persist: false });
      expect(isObjectivePanelDockedOpen("c1", false)).toBe(true);
      expect(isObjectivePanelDockedOpen("c2", false)).toBe(true);
      expect(readObjectivePanelUiState().dockedOpen).toBeNull();
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("invalid");

      // 사용자 명시 닫기 -> 모든 사령관에 통일·영속화되며, 이후 { persist: false } 자동 열림이 덮어쓰지 못한다.
      setObjectivePanelOpen("c1", false, false);
      expect(isObjectivePanelDockedOpen("c1", true)).toBe(false);
      expect(isObjectivePanelDockedOpen("c2", true)).toBe(false);
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("0");

      setObjectivePanelOpen("c2", true, false, { persist: false });
      expect(isObjectivePanelDockedOpen("c1", true)).toBe(false);
      expect(isObjectivePanelDockedOpen("c2", true)).toBe(false);
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("0");

      // 사용자 토글 열기 + 섹션 접힘 + 필터/필터 바 통일 및 영속화
      toggleObjectivePanel("c2", false, false);
      toggleObjectivePanelSectionCollapsed("not-started");
      toggleObjectivePanelSectionCollapsed("completed");
      setObjectivePanelFilter("waiting");
      setObjectivePanelFilterOpen(true);

      expect(isObjectivePanelDockedOpen("c1", false)).toBe(true);
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("1");
      expect(JSON.parse(legacyStorage.device.get(OBJECTIVE_PANEL_SECTIONS_KEY) ?? "{}")).toEqual({
        "not-started": true,
        completed: false,
      });
      expect(JSON.parse(legacyStorage.device.get(OBJECTIVE_PANEL_FILTER_KEY) ?? "{}")).toEqual({
        filter: "waiting",
        filterOpen: true,
      });

      // 3. 검색어·검색 중 임시 섹션 오버라이드는 사령관별로 분리되며 기본 접힘을 덮어쓰지 않는다.
      setObjectivePanelSearchQuery("c1", "모션");
      toggleObjectivePanelSearchSectionOverride("c1", "completed");
      expect(readObjectivePanelState("c2")).toMatchObject({ searchQuery: "", searchSectionOverrides: {} });
      expect(readObjectivePanelState("c1").searchQuery).toBe("모션");
      expect(readObjectivePanelState("c1").searchSectionOverrides).toEqual({ completed: true });
      expect(readObjectivePanelUiState().sectionCollapsed).toEqual({ "not-started": true, completed: false });
      setObjectivePanelSearchQuery("c1", "");
      expect(readObjectivePanelState("c1").searchSectionOverrides).toEqual({});

      // 4. 좁은 폭 드로어 열림은 사령관 전환 시 유지되지만 도킹 dockedOpen과 완전히 독립된다.
      expect(isObjectivePanelVisible("c1", false, true)).toBe(false);
      setObjectivePanelOpen("c1", true, true);
      expect(isObjectivePanelVisible("c1", false, true)).toBe(true);
      expect(isObjectivePanelVisible("c2", false, true)).toBe(true);
      closeObjectivePanelDrawer("c2");
      expect(isObjectivePanelVisible("c1", false, true)).toBe(false);
      expect(isObjectivePanelDockedOpen("c1", false)).toBe(true);
      expect(legacyStorage.device.get(OBJECTIVE_PANEL_OPEN_KEY)).toBe("1");

      // 5. 사령관·목표별 내용 상태(expandedObjectiveId, readWatermarks)는 분리 유지된다.
      setExpandedObjective("c1", "obj-a");
      setExpandedObjective("c2", "obj-b");
      markObjectiveRead("c1", "obj-a", 12_000);
      markObjectiveRead("c2", "obj-b", 34_000);
      expect(readObjectivePanelState("c1").expandedObjectiveId).toBe("obj-a");
      expect(readObjectivePanelState("c2").expandedObjectiveId).toBe("obj-b");
      expect(readObjectivePanelState("c1").readWatermarks.get("obj-a")).toBe(12_000);
      expect(readObjectivePanelState("c1").readWatermarks.get("obj-b")).toBeUndefined();
      expect(readObjectivePanelState("c2").readWatermarks.get("obj-b")).toBe(34_000);

      // 6. 지휘관 목표 상세 패널은 사령관 패널 열림 설정과 분리되어 도킹 모드 기본 펼침을 유지한다.
      setObjectivePanelOpen("c1", false, false);
      expect(isCommanderObjectivePanelDockedOpen()).toBe(true);
      expect(isCommanderObjectivePanelVisible(false)).toBe(true);
      expect(isCommanderObjectivePanelVisible(true)).toBe(false);
      toggleCommanderObjectivePanel(false);
      expect(isCommanderObjectivePanelDockedOpen()).toBe(false);
      expect(legacyStorage.device.get(COMMANDER_OBJECTIVE_PANEL_OPEN_KEY)).toBe("0");
      focusCommanderObjectivePanel("obj-a", { section: "missions", missionId: "m1" }, false);
      expect(isCommanderObjectivePanelDockedOpen()).toBe(true);
      expect(readCommanderObjectivePanelState().detailFocus).toMatchObject({ objectiveId: "obj-a", section: "missions", missionId: "m1" });
      setCommanderObjectivePanelOpen(true, true);
      expect(isCommanderObjectivePanelVisible(true)).toBe(true);
      closeCommanderObjectivePanelDrawer();
      expect(isCommanderObjectivePanelVisible(true)).toBe(false);
      setObjectivePanelOpen("c1", true, false);

      // 7. 재수화(새로고침 시뮬레이션): 영속 UI 상태는 복원되고 검색어·드로어·개별 펼침·지휘관 포커스는 초기화된다.
      setObjectivePanelSearchQuery("c1", "남은검색어");
      setObjectivePanelOpen("c1", true, true);
      setCommanderObjectivePanelOpen(true, true);
      resetObjectivePanelStore();
      expect(readObjectivePanelUiState()).toMatchObject({
        dockedOpen: true,
        drawerOpen: false,
        sectionCollapsed: { "not-started": true, completed: false },
        filter: "waiting",
        filterOpen: true,
      });
      expect(readObjectivePanelState("c1")).toMatchObject({ searchQuery: "", searchSectionOverrides: {} });
      expect(readObjectivePanelState("c1").expandedObjectiveId).toBeNull();
      expect(readCommanderObjectivePanelState()).toEqual({
        dockedOpen: true,
        drawerOpen: false,
        detailFocus: null,
      });
    } finally {
      releaseLegacy();
      legacyStorage.dispose();
      resetObjectivePanelStore();
    }
  });
});

describe("commodore archive report projection contract", () => {
  it("merges archived goals into replies and hides standalone tool rows in main and read-only chat", () => {
    const t = getT("ko");
    const liveObjectives = [
      { id: "obj-new", title: "새 후속 목표", createdAt: 1_000, done: null, removed: null, commenced: false, planning: false, stopped: false, running: false, awaitingReview: false, awaitingHandoff: false, decisions: [], actions: [] },
    ] as unknown as Parameters<typeof commodoreConversationEntries>[4];

    const transcript: CommodoreTranscriptEntry[] = [
      // 턴 1: 실제 보관된 remove + 같은 턴의 다른 보드 작업(add) + 사령관 응답
      { seq: 1, at: 1_000, kind: "wake", reasons: ["message"] },
      { seq: 2, at: 1_100, kind: "tool", name: "objective_manage", action: "remove", ok: true, objectiveId: "obj-a", title: "agy 구성원 기동 방식", archived: [{ id: "obj-a", title: "agy 구성원 기동 방식" }] },
      { seq: 3, at: 1_150, kind: "tool", name: "objective_run", action: "add", ok: true, objectiveId: "obj-new", title: "새 후속 목표" },
      { seq: 4, at: 1_200, kind: "text", text: "폐기했어! 새 목표도 올려뒀어.", report: { blockId: "b-1", objectives: [{ id: "obj-a", title: "agy 구성원 기동 방식" }] } },
      { seq: 5, at: 1_250, kind: "result", outcome: "ok" },

      // 턴 2: 1회 복수 archive + 혼합 remove(보관+삭제) + 순수 삭제 + 실패한 archive
      { seq: 6, at: 2_000, kind: "wake", reasons: ["message"] },
      { seq: 7, at: 2_100, kind: "tool", name: "objective_manage", action: "archive", ok: true, archived: [{ id: "obj-b", title: "플로우 이름과 글리프" }, { id: "obj-c", title: "사이드바 정리" }] },
      { seq: 8, at: 2_150, kind: "tool", name: "objective_manage", action: "remove", ok: true, objectiveId: "obj-del-mix", title: "혼합 삭제 대상", archived: [{ id: "obj-d", title: "혼합 보관 대상" }], deletedCount: 1 },
      { seq: 9, at: 2_200, kind: "tool", name: "objective_manage", action: "remove", ok: true, objectiveId: "obj-del-only", title: "순수 삭제 대상", deletedCount: 1 },
      { seq: 10, at: 2_250, kind: "tool", name: "objective_manage", action: "archive", ok: false, error: "tidy_refused" },
      { seq: 11, at: 2_300, kind: "text", text: "정리 완료했어!", report: { blockId: "b-2", objectives: [{ id: "obj-b", title: "플로우 이름과 글리프" }, { id: "obj-c", title: "사이드바 정리" }, { id: "obj-d", title: "혼합 보관 대상", state: "archive" }] } },
      { seq: 12, at: 2_350, kind: "result", outcome: "ok" },

      // 턴 3: 보관 직후 텍스트 없이 턴 실패로 종료 -> 폴백 카드 + 턴 실패 경고 모두 보존
      { seq: 13, at: 3_000, kind: "wake", reasons: ["message"] },
      { seq: 14, at: 3_100, kind: "tool", name: "objective_manage", action: "archive", ok: true, objectiveId: "obj-silent", title: "무응답 보관 목표", archived: [{ id: "obj-silent", title: "무응답 보관 목표" }] },
      { seq: 15, at: 3_200, kind: "result", outcome: "error", error: "upstream_error" },

      // 턴 4: 구버전 기록(archived 메타 없음) -> 기존 보드 행위 카드 유지
      { seq: 16, at: 4_000, kind: "wake", reasons: ["message"] },
      { seq: 17, at: 4_100, kind: "tool", name: "objective_manage", action: "remove", ok: true },
      { seq: 18, at: 4_200, kind: "text", text: "예전 방식으로 정리했어." },
      { seq: 19, at: 4_250, kind: "result", outcome: "ok" },
      { seq: 20, at: 4_300, kind: "tool", name: "commodores", action: "create", ok: true, commodoreId: "c2", alias: "플릿 크롬" },
    ];

    const main = commodoreConversationEntries(t, "c1", transcript, [], liveObjectives, undefined, [], "보리");
    expect(main.some((entry) => entry.kind === "board-action")).toBe(false);

    // 사령관 응답 말풍선 상단 report에 보관된 목표들이 `archive` 상태로 정확히 실린다(기존 무상태 report도 보강).
    const c4 = main.find((entry) => entry.id === "c4");
    const c11 = main.find((entry) => entry.id === "c11");
    expect(c4?.kind === "message" ? c4.report?.objectives : []).toEqual([{ id: "obj-a", title: "agy 구성원 기동 방식", state: "archive" }]);
    expect(c11?.kind === "message" ? c11.report?.objectives : []).toEqual([
      { id: "obj-b", title: "플로우 이름과 글리프", state: "archive" },
      { id: "obj-c", title: "사이드바 정리", state: "archive" },
      { id: "obj-d", title: "혼합 보관 대상", state: "archive" },
    ]);
    // 턴 실패 경고는 숨기지 않는다.
    expect(main.some((entry) => entry.kind === "note" && entry.id === "c15")).toBe(true);

    const split = projectCommodoreObjectiveSplit({ t, commodoreId: "c1", entries: transcript, live: [], objectives: liveObjectives, finished: [], name: "보리" });
    expect(split.mainEntries.some((entry) => entry.kind === "board-action")).toBe(false);
    expect(split.byObjective.get("obj-new")?.boardActions.map((entry) => entry.id)).toEqual(["c3"]);

    // 진행 중 턴에서 순수 보관 도구 직후 아직 응답이 오기 전에는 별도 '목표 정리' 카드가 깜빡이지 않는다.
    const inFlight: CommodoreTranscriptEntry[] = [
      { seq: 20, at: 5_000, kind: "wake", reasons: ["message"] },
      { seq: 21, at: 5_100, kind: "tool", name: "objective_manage", action: "remove", ok: true, objectiveId: "obj-a", title: "agy 구성원 기동 방식", archived: [{ id: "obj-a", title: "agy 구성원 기동 방식" }] },
    ];
    expect(commodoreConversationEntries(t, "c1", inFlight, [], liveObjectives, undefined, [], "보리")).toEqual([]);

    // 같은 턴에서 archive 뒤 restore·제목 변경이 이어진 경우 호스트가 기록한 최신 상태와 제목을 덮어쓰지 않는다.
    const archivedThenRestored: CommodoreTranscriptEntry[] = [
      { seq: 22, at: 6_000, kind: "wake", reasons: ["message"] },
      { seq: 23, at: 6_100, kind: "tool", name: "objective_manage", action: "archive", ok: true, objectiveId: "obj-r", title: "보관 전 제목", archived: [{ id: "obj-r", title: "보관 전 제목" }] },
      { seq: 24, at: 6_150, kind: "tool", name: "objective_manage", action: "restore", ok: true, objectiveId: "obj-r", title: "보관 전 제목", restored: [{ id: "obj-r", title: "보관 전 제목" }] },
      { seq: 25, at: 6_200, kind: "text", text: "다시 복원하고 제목도 맞췄어.", report: { blockId: "b-5", objectives: [{ id: "obj-r", title: "복원 후 새 제목", state: "restore" }] } },
      { seq: 26, at: 6_250, kind: "result", outcome: "ok" },
    ];
    const restoredReply = commodoreConversationEntries(t, "c1", archivedThenRestored, [], liveObjectives, undefined, [], "보리")
      .find((entry) => entry.id === "c25");
    expect(restoredReply?.kind === "message" ? restoredReply.report?.objectives : []).toEqual([
      { id: "obj-r", title: "복원 후 새 제목", state: "restore" },
    ]);
  });
});

describe("commodore report marker re-entry and live settlement contract", () => {
  it("strips leaked markers on legacy stored re-entry without fabricating report links while preserving code examples and links", () => {
    const t = getT("ko");
    const legacyTranscript: CommodoreTranscriptEntry[] = [
      { seq: 1, at: 1_000, kind: "wake", reasons: ["message", "review:1"], source: "mixed" },
      {
        seq: 2,
        at: 1_100,
        kind: "text",
        source: "mixed",
        text: "좋아! 모델 화면은 B안으로 확정!\n\n[[report:88df2911-0219-493e-b7e1-143cfb0578ee]] 그리고 플러그인 개편도 완료했지롱!\n\n[PR #3243](https://example.com/pr/3243) canary 병합 완료!\n\n예시: `[[report:o1]]`\n```md\n[[report:o2]]\n```",
      },
      { seq: 3, at: 1_200, kind: "result", outcome: "ok", source: "mixed" },
    ];

    const expectedText = "좋아! 모델 화면은 B안으로 확정!\n\n그리고 플러그인 개편도 완료했지롱!\n\n[PR #3243](https://example.com/pr/3243) canary 병합 완료!\n\n예시: `[[report:o1]]`\n```md\n[[report:o2]]\n```";
    const main = commodoreConversationEntries(t, "c1", legacyTranscript, [], [], undefined, [], "보리");
    expect(main).toHaveLength(1);
    expect(main[0]).toMatchObject({ kind: "message", text: expectedText });
    expect(main[0]).not.toHaveProperty("report");

  });

  it("keeps live-to-confirmed continuity, independent report receivedAt timestamps, and ghost-free settlement across multi-report and steered turns", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<(payload: unknown, server: ServerStore) => void>>();
    const storage = createScreenStorage({ backend: createFakeDeviceStorage() });
    const server = createServerStore({
      connection: createFakeServerConnection({
        onRequest: async () => new Response(JSON.stringify({
          entries: [{ seq: 1, at: 1_000, kind: "wake", turnId: "t1", source: "wake", reasons: ["review:2"] }],
          hasMore: false,
          clearedThrough: 0,
        }), { status: 200, headers: { "content-type": "application/json" } }),
      }),
      screenStorage: storage,
    });
    const emit = (event: CommodoreEvent) => {
      for (const listener of listeners.get(COMMODORE_CHANNEL) ?? []) listener(event, server);
    };
    const cleanup = installCommodoreState({
      consoleEvents: {
        subscribe: (channel: string, listener: (payload: unknown, server: ServerStore) => void) => {
          let set = listeners.get(channel);
          if (!set) { set = new Set(); listeners.set(channel, set); }
          set.add(listener);
          return () => { set?.delete(listener); };
        },
      },
      consoleState: {},
      chat: {},
      rail: { open: () => undefined },
    } as never);
    try {
      vi.setSystemTime(10_000);
      await loadTranscript("c1", { server });
      const t = getT("ko");

      // 1. 비보고 블록 -> 보고 블록 1(b1) -> 보고 블록 2(b2) 연속 스트리밍·확정
      emit({ op: "live", commodoreId: "c1", theaterIds: ["th1"], live: { kind: "text-delta", turnId: "t1", source: "wake", text: "먼저 전체 요약." } });
      vi.advanceTimersByTime(120);
      const r1 = { blockId: "b1", objectives: [{ id: "o1", title: "목표 1", state: "steer" as const }] };
      const r2 = { blockId: "b2", objectives: [{ id: "o2", title: "목표 2", state: "complete" as const }, { id: "o3", title: "목표 3" }] };
      const receivedAtOf = (report: unknown): number | undefined =>
        report && typeof report === "object" && "receivedAt" in report ? (report as { readonly receivedAt?: number }).receivedAt : undefined;

      vi.setSystemTime(11_000);
      emit({ op: "live", commodoreId: "c1", theaterIds: ["th1"], live: { kind: "text-delta", turnId: "t1", source: "wake", text: "첫 보고.", report: r1 } });
      vi.advanceTimersByTime(120);
      const b1LiveAt = readCommodore("c1", server).live.find((item) => item.kind === "text-delta" && item.report?.blockId === "b1");
      const b1ReceivedAt = b1LiveAt?.kind === "text-delta" ? receivedAtOf(b1LiveAt.report) : undefined;
      expect(b1ReceivedAt).toBe(11_100);

      vi.setSystemTime(12_000);
      emit({ op: "live", commodoreId: "c1", theaterIds: ["th1"], live: { kind: "text-delta", turnId: "t1", source: "wake", text: "둘째 보고.", report: r2 } });
      vi.advanceTimersByTime(120);
      const b2LiveAt = readCommodore("c1", server).live.find((item) => item.kind === "text-delta" && item.report?.blockId === "b2");
      const b2ReceivedAt = b2LiveAt?.kind === "text-delta" ? receivedAtOf(b2LiveAt.report) : undefined;
      expect(b2ReceivedAt).toBe(12_100);

      // 선행 비보고 확정 -> b1·b2 라이브는 유지되고 비보고만 정산된다.
      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 2, at: 10_500, kind: "text", turnId: "t1", source: "wake", text: "먼저 전체 요약." } });
      expect(readCommodore("c1", server).live.map((item) => item.kind === "text-delta" ? item.report?.blockId : item.kind)).toEqual(["b1", "b2"]);

      // b1 확정 -> b2의 receivedAt(12_100)에 덮어쓰이지 않고 b1 고유 시각(11_100)을 보존하며 b2 라이브만 남긴다.
      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 3, at: 11_500, kind: "text", turnId: "t1", source: "wake", text: "첫 보고.", report: r1 } });
      expect(readCommodore("c1", server).live.map((item) => item.kind === "text-delta" ? item.report?.blockId : item.kind)).toEqual(["b2"]);
      const confirmedB1 = readCommodore("c1", server).entries.find((entry) => entry.seq === 3);
      expect(confirmedB1?.kind === "text" ? receivedAtOf(confirmedB1.report) : undefined).toBe(b1ReceivedAt);

      // 2. b2 확정 후 중도 steer -> mixed 비보고 블록 스트리밍·확정 (스트림 키 분리 및 고스트 버블 없음)
      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 4, at: 12_500, kind: "text", turnId: "t1", source: "wake", text: "둘째 보고.", report: r2 } });
      const confirmedB2 = readCommodore("c1", server).entries.find((entry) => entry.seq === 4);
      expect(confirmedB2?.kind === "text" ? receivedAtOf(confirmedB2.report) : undefined).toBe(b2ReceivedAt);
      expect(readCommodore("c1", server).live).toEqual([]);

      emit({ op: "live", commodoreId: "c1", theaterIds: ["th1"], live: { kind: "text-delta", turnId: "t1", source: "wake", text: "steer 직전." } });
      emit({ op: "live", commodoreId: "c1", theaterIds: ["th1"], live: { kind: "text-delta", turnId: "t1", source: "mixed", text: "steer 이후." } });
      vi.advanceTimersByTime(120);
      const midView = commodoreConversationEntries(t, "c1", readCommodore("c1", server).entries, readCommodore("c1", server).live, [], undefined, [], "보리");
      expect(midView.slice(-2).map((entry) => entry.kind === "message" ? entry.text : "")).toEqual(["steer 직전.", "steer 이후."]);

      // wake 비보고 확정 시 mixed 라이브 델타를 지우지 않는다.
      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 5, at: 13_000, kind: "text", turnId: "t1", source: "wake", text: "steer 직전." } });
      expect(readCommodore("c1", server).live).toMatchObject([{ kind: "text-delta", source: "mixed", text: "steer 이후." }]);

      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 6, at: 13_500, kind: "text", turnId: "t1", source: "mixed", text: "steer 이후." } });
      emit({ op: "transcript", commodoreId: "c1", theaterIds: ["th1"], entry: { seq: 7, at: 14_000, kind: "result", turnId: "t1", source: "mixed", outcome: "ok" } });
      expect(readCommodore("c1", server).live).toEqual([]);

      // 제독과 주고받은 줄은 사람의 기록·흐르는 글을 건드리지 않고 따로 쌓인다. 이어진 도구 줄은 하나로 접고 다시 온 줄은 버린다.
      const kept = readCommodore("c1", server).entries;
      const step = (seq: number): CommodoreAdmiralLine => ({ seq, at: seq, id: "d1", kind: "steps", counts: { read: 1 }, through: seq });
      for (const line of [{ seq: 8, at: 8, id: "d1", kind: "turn" } as const, step(9), step(10), step(10)]) emit({ op: "admiral", commodoreId: "c1", theaterIds: ["th1"], line });
      vi.advanceTimersByTime(120);
      expect(readCommodore("c1", server).entries).toBe(kept);
      expect(readCommodore("c1", server).live).toEqual([]);
      const held = readCommodore("c1", server).admiral;
      expect(held).toMatchObject([{ kind: "turn" }, { kind: "steps", counts: { read: 2 }, through: 10 }]);
      // 쪽을 읽는 사이 이어진 도구 줄은 늦게 온 쪽이 되돌리지 않는다.
      expect(joinAdmiralLines([held[0]!, step(9)], held)).toEqual(held);

      // 3. 확정 후 화면과 재진입(entries만 투영) 결과 완전 일치
      const finalEntries = readCommodore("c1", server).entries;
      const liveProjection = commodoreConversationEntries(t, "c1", finalEntries, readCommodore("c1", server).live, [], undefined, [], "보리");
      const reentryProjection = commodoreConversationEntries(t, "c1", finalEntries, [], [], undefined, [], "보리");
      expect(liveProjection).toEqual(reentryProjection);
      expect(reentryProjection.map((entry) => entry.kind === "message" ? { text: entry.text, goals: entry.report?.objectives.map((o) => ({ id: o.id, state: o.state })) } : null)).toEqual([
        { text: "먼저 전체 요약.", goals: undefined },
        { text: "첫 보고.", goals: [{ id: "o1", state: "steer" }] },
        { text: "둘째 보고.", goals: [{ id: "o2", state: "complete" }, { id: "o3", state: undefined }] },
        { text: "steer 직전.", goals: undefined },
        { text: "steer 이후.", goals: undefined },
      ]);
    } finally {
      cleanup();
      server.dispose();
      storage.dispose();
      vi.useRealTimers();
    }
  });
});

describe("Admiral exchanges in the Commodore conversation", () => {
  const at = (seq: number) => seq * 1_000;
  const person = (seq: number, text: string): CommodoreTranscriptEntry => ({ seq, at: at(seq), kind: "message", text });
  const said = (seq: number, text: string): CommodoreTranscriptEntry => ({ seq, at: at(seq), kind: "text", text });
  const wake = (seq: number): CommodoreTranscriptEntry => ({ seq, at: at(seq), kind: "wake", reasons: ["message"] });
  type Tail<L> = L extends CommodoreAdmiralLine ? Omit<L, "seq" | "at" | "id"> : never;
  const line = (seq: number, tail: Tail<CommodoreAdmiralLine>, id = "d1") => ({ seq, at: at(seq), id, ...tail }) as CommodoreAdmiralLine;
  const reports = (seq: number, ...texts: string[]) => line(seq, { kind: "end", outcome: "ok", reports: texts.map((text) => ({ at: at(seq), text })) });
  const view = (lines: readonly CommodoreAdmiralLine[], entries: readonly CommodoreTranscriptEntry[], now?: number) =>
    admiralExchanges(lines, entries, now).map(({ seq, continued, state, said: words, counts }) => ({ seq, continued, state, said: words.map(({ text }) => text), counts }));

  it("keeps a person's waiting message waiting while the Commodore works for the Admiral", () => {
    const t = getT("ko");
    const entries = [person(1, "먼저 한 말"), wake(2), said(3, "답"), person(7, "기다리는 말")];
    const lines = [line(4, { kind: "request", text: "맡긴 일" }), line(5, { kind: "turn" }), line(6, { kind: "steps", counts: { read: 1 }, through: 6 })];
    const rows = withAdmiralExchanges(commodoreConversationEntries(t, "c1", entries, [], []), admiralExchanges(lines, entries), ({ key, at: when }) => ({ kind: "note", id: key, at: when, text: "" }));
    expect(rows.map(({ id }) => id)).toEqual(["c1", "c3", "admiral:d1:0", "c7"]);
    expect(rows.at(-1)).toMatchObject({ pending: true });
    expect(rows[0]).not.toHaveProperty("pending");
    expect(view(lines, entries)).toMatchObject([{ state: "running", counts: { read: 1 } }]);
    // 결말 없이 다음 턴이 섰으면 더는 처리 중이 아니다.
    expect(view(lines, [...entries, wake(8)])).toMatchObject([{ state: "unreported" }]);
  });

  it("moves a waiting request to where the work starts and splits later reports only after the person spoke", () => {
    const entries = [person(1, "말"), said(3, "답"), person(20, "다른 말"), said(21, "다른 답")];
    const start = [line(2, { kind: "request", text: "맡긴 일" })];
    expect(view(start, entries)).toMatchObject([{ seq: 2, state: "waiting" }]);
    const first = [...start, line(4, { kind: "turn" }), reports(5, "하나", "둘"), line(6, { kind: "turn" }), reports(7, "셋")];
    // 한 턴의 여러 보고와 이어진 턴의 보고가 모두 한 자리에 남는다.
    expect(view(first, entries)).toMatchObject([{ seq: 4, state: null, said: ["하나", "둘", "셋"] }]);
    const quiet = [...first, line(22, { kind: "turn" }), line(23, { kind: "steps", counts: { edit: 2 }, through: 23 }), reports(24)];
    expect(view(quiet, entries)).toHaveLength(1);
    expect(view([...quiet, line(25, { kind: "turn" }), reports(26, "넷")], entries)).toMatchObject([
      { seq: 4, said: ["하나", "둘", "셋"] }, { continued: true, said: ["넷"], counts: { edit: 2 } },
    ]);
  });

  it("says how an unfinished exchange stands", () => {
    const start = [line(1, { kind: "request", text: "맡긴 일" }), line(2, { kind: "turn" })];
    const end = (tail: Partial<Extract<CommodoreAdmiralLine, { kind: "end" }>>) => line(4, { kind: "end", outcome: "ok", reports: [], ...tail });
    const state = (...rest: CommodoreAdmiralLine[]) => view([...start, ...rest], []).at(-1);
    expect(state(line(3, { kind: "ask" }), end({}))).toMatchObject({ state: "asked" });
    expect(state(line(3, { kind: "ask" }), end({}), line(5, { kind: "answered" }), line(6, { kind: "turn" }))).toMatchObject({ state: "running" });
    expect(state(end({ outcome: "error", error: "rate_limited" }), line(5, { kind: "failed", error: "rate_limited" }))).toMatchObject({ state: "failed" });
    expect(state(end({ outcome: "cancelled" }))).toMatchObject({ state: "cancelled" });
    expect(state(end({}), line(5, { kind: "dropped", recalled: true, error: "delegation_recalled" }))).toMatchObject({ state: "cancelled" });
    // 보고 도구를 쓰지 않으면 제독은 마지막 글을 답으로 읽는다. 보고와 같은 글은 한 번만 보인다.
    expect(admiralExchanges([...start, line(3, { kind: "said", text: "글로 한 답" }), end({})], [])[0]!.said).toMatchObject([{ kind: "report", text: "글로 한 답" }]);
    expect(state(line(3, { kind: "said", text: "같은 글" }), end({ reports: [{ at: 4, text: "같은 글" }] }))).toMatchObject({ state: null, said: ["같은 글"] });
    expect(state(line(3, { kind: "said", text: "중간 글" }), line(4, { kind: "reported" }), line(5, { kind: "said", text: "보고했어요." }), reports(6, "결론"))).toMatchObject({ said: ["중간 글", "결론"] });
    expect(state(line(3, { kind: "progress", text: "세는 중" }), reports(4, "다 셌어요"))).toMatchObject({ state: null, said: ["세는 중", "다 셌어요"] });
    // 질문은 답이 와야 끝난다. 기한이 지나도록 답이 없으면 답하지 못한 것이다.
    const question = [line(1, { kind: "request", text: "얼마?", question: true }, "q1")];
    expect(view(question, [wake(2)], at(2))).toMatchObject([{ state: "running" }]);
    expect(view(question, [], at(1) + 61 * 60_000)).toMatchObject([{ state: "failed" }]);
  });
});
