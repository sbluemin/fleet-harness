// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  composeGroupTimeline,
  EMPTY_CONVERSATION_JOURNAL,
  reduceConversationJournal,
} from "../group-timeline.js";
import { CommanderFlowConversation } from "./commander-flow.js";
import { buildCommanderFlow, type FlowLoop } from "./commander-flow-model.js";
import {
  buildRibbonAccessibleName,
  buildRibbonPlateText,
  computeAnchorScrollAdjustment,
  computeSelectionLoopRange,
  estimateLoopHeight,
  INITIAL_REAL_TAIL_COUNT,
  isLongFlowRecord,
  resolveLoopModes,
  stripMarkdownToPlainText,
} from "./commander-flow-virtual.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function makeLoop(id: string, overrides: Partial<FlowLoop> = {}): FlowLoop {
  return {
    id,
    prompt: `Prompt for ${id}`,
    triggerSpeaker: null,
    startedAt: 1,
    endedAt: 2,
    status: "done",
    hasErrors: false,
    durationLabel: "1초",
    nodes: [],
    edges: [],
    width: 600,
    height: 220,
    miniActors: [{ kind: "commander", name: "지휘관" }],
    steps: [],
    errors: [],
    preDelegationNotes: [],
    postStages: [],
    commanderNotes: [],
    branchReports: [],
    outcome: null,
    ...overrides,
  };
}

describe("commander-flow lightweight text-plate virtualization", () => {
  it("선택이 걸린 루프는 실물↔글자판 어느 쪽으로든 바꾸지 않고 대칭 동결하며, 선택 해제 시 즉시 복구한다", () => {
    const loops = [makeLoop("l1"), makeLoop("l2"), makeLoop("l3"), makeLoop("l4")];
    const prev = new Map<string, boolean>([
      ["l1", false], // 화면 밖 글자판
      ["l2", false], // 화면 밖 글자판
      ["l3", true],  // 화면 안 실물
      ["l4", true],  // 화면 안 실물
    ]);
    // 사용자가 l3(실물)에서 l1(글자판)까지 걸친 선택 상태에서 l1이 화면 안으로 들어오고 l3가 화면 밖으로 나감
    const selectionLocked = computeSelectionLoopRange(loops, "l3", "l1");
    expect([...selectionLocked]).toEqual(["l1", "l2", "l3"]);

    const whileSelected = resolveLoopModes({
      loops,
      ioVisibleIds: new Set(["l1", "l2"]),
      alwaysRealIds: new Set(["l4"]),
      selectionLockedIds: selectionLocked,
      prevModes: prev,
      ioReady: true,
    });
    // l1·l2는 IO가 보인다고 해도 선택 중에는 글자판(false) 유지, l3는 화면 밖으로 나가도 실물(true) 유지
    expect(whileSelected.get("l1")).toBe(false);
    expect(whileSelected.get("l2")).toBe(false);
    expect(whileSelected.get("l3")).toBe(true);
    expect(whileSelected.get("l4")).toBe(true);

    // 선택이 해제되면 즉시 IO·고정 마운트 규칙대로 전환
    const afterClear = resolveLoopModes({
      loops,
      ioVisibleIds: new Set(["l1", "l2"]),
      alwaysRealIds: new Set(["l4"]),
      selectionLockedIds: new Set(),
      prevModes: whileSelected,
      ioReady: true,
    });
    expect(afterClear.get("l1")).toBe(true);
    expect(afterClear.get("l2")).toBe(true);
    expect(afterClear.get("l3")).toBe(false);
    expect(afterClear.get("l4")).toBe(true);
  });

  it("마크다운 평문 변환·리본 글자판 텍스트·폭 변화에 따른 높이 추정 및 앵커 스크롤 보정이 정확하다", () => {
    const md = "## Summary\nCompleted **step 1** in `app.tsx` with [docs](https://example.com).\n```ts\nconst x = 1;\n```";
    const plain = stripMarkdownToPlainText(md);
    expect(plain).toContain("Summary");
    expect(plain).toContain("Completed step 1 in app.tsx with docs.");
    expect(plain).toContain("const x = 1;");
    expect(plain).not.toContain("**");
    expect(plain).not.toContain("```");

    const loopWithOutcome = makeLoop("l-out", {
      miniActors: [{ kind: "commander", name: "지휘관" }, { kind: "member", name: "dev-a" }],
      outcome: {
        kind: "message",
        id: "msg:1",
        objectiveId: "obj-1",
        speaker: { kind: "commander", name: "지휘관" },
        text: "A".repeat(240),
        at: 1,
        streaming: false,
      },
    });
    expect(buildRibbonPlateText(loopWithOutcome, "플로우")).toBe("✓ Prompt for l-out 지휘관 → dev-a 1초 플로우");
    // 실물 리본에서 체크·미니 칩 체인은 aria-hidden이므로 접근 이름은 프롬프트·소요·펼치기 문구만 포함한다.
    expect(buildRibbonAccessibleName(loopWithOutcome, "플로우")).toBe("Prompt for l-out 1초 플로우");

    // 요소 폭이 좁아지면(예: 브라우저 칸 열림) 줄바꿈 증가로 추정 높이가 커진다.
    const wideH = estimateLoopHeight(loopWithOutcome, "canvas", 900);
    const narrowH = estimateLoopHeight(loopWithOutcome, "canvas", 360);
    expect(narrowH).toBeGreaterThan(wideH);

    // 0.5px 미만 미세 오차는 무시하고 0.5px 이상 변화는 정확히 보정량을 반환한다.
    expect(computeAnchorScrollAdjustment(120, 120.3)).toBe(0);
    expect(computeAnchorScrollAdjustment(120, 144.5)).toBe(24.5);
    expect(computeAnchorScrollAdjustment(120, 98)).toBe(-22);
  });
});

describe("buildCommanderFlow closed-loop WeakMap cache & locale clock cache", () => {
  it("스트리밍 델타에서 닫힌 과거 루프 참조를 재사용하고, 로케일 전환·원장 갱신(지연 결과·삽입·참여자 변경) 시 즉시 무효화한다", () => {
    const rootId = "obj-root";
    const memberId = "obj-worker";
    const baseAt = Date.UTC(2026, 4, 15, 9, 5, 0);
    const participants = [
      { speaker: { kind: "commander" as const, name: "지휘관", objectiveId: rootId }, activity: "idle" as const },
      { speaker: { kind: "member" as const, name: "worker", objectiveId: memberId }, activity: "idle" as const },
    ];

    let rootJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt,
      event: { kind: "dispatch", text: "첫 번째 지시" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 2,
      at: baseAt + 1_000,
      event: {
        kind: "tool",
        id: "call-1",
        name: "mcp__fleet-commander__member_message",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ worker\n초기 위임" }] },
      },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 3,
      at: baseAt + 2_000,
      event: { kind: "text", text: "첫 번째 결과" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 4,
      at: baseAt + 2_100,
      event: { kind: "turn-end", ok: true },
    }, rootId);
    // 두 번째(활성 스트리밍) 루프 개시
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 5,
      at: baseAt + 10_000,
      event: { kind: "dispatch", text: "두 번째 지시" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 6,
      at: baseAt + 10_500,
      event: { kind: "text-delta", text: "스트리밍 " },
    }, rootId);

    let memberJournal = EMPTY_CONVERSATION_JOURNAL;
    const compose = (nextParticipants = participants) => composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: nextParticipants,
      journals: new Map([[rootId, rootJournal], [memberId, memberJournal]]),
    });

    const first = buildCommanderFlow(compose(), { language: "ko" });
    expect(first.loops).toHaveLength(2);

    // 1) 두 번째 루프에 스트리밍 델타가 도착하면 닫힌 첫 루프는 동일 객체 참조 재사용, 마지막 루프만 갱신된다.
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 7,
      at: baseAt + 10_600,
      event: { kind: "text-delta", text: "이어쓰기" },
    }, rootId);
    const afterDelta = buildCommanderFlow(compose(), { language: "ko" });
    expect(afterDelta.loops[0]).toBe(first.loops[0]);
    expect(afterDelta.loops[1]).not.toBe(first.loops[1]);
    expect(afterDelta.loops[1]!.outcome?.text).toBe("스트리밍 이어쓰기");

    // 2) 로케일 전환("ko" ↔ "en") 시 닫힌 루프 캐시가 즉시 무효화되고 새 로케일 시각·문구로 투영된다.
    const enModel = buildCommanderFlow(compose(), { language: "en" });
    expect(enModel.loops[0]).not.toBe(first.loops[0]);
    const expectedKoClock = new Date(baseAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    const expectedEnClock = new Date(baseAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    expect(first.loops[0]!.nodes[0]!.meta).toBe(expectedKoClock);
    expect(enModel.loops[0]!.nodes[0]!.meta).toBe(expectedEnClock);
    expect(first.loops[0]!.durationLabel).toBe("2초");
    expect(enModel.loops[0]!.durationLabel).toBe("2s");

    // 다시 "ko"로 되돌려 기준점 확보
    const koAgain = buildCommanderFlow(compose(), { language: "ko" });
    expect(koAgain.loops[0]!.durationLabel).toBe("2초");

    // 3) 닫힌 첫 루프의 위임에 뒤늦게 실패 tool-result가 도착하면(reduceConversationJournal이 새 객체로 교체) 낡은 투영을 쓰지 않는다.
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 8,
      at: baseAt + 11_000,
      event: { kind: "tool-result", id: "call-1", ok: false, summary: "late_delivery_error" },
    }, rootId);
    const afterLateResult = buildCommanderFlow(compose(), { language: "ko" });
    expect(afterLateResult.loops[0]).not.toBe(koAgain.loops[0]);
    expect(afterLateResult.loops[0]!.hasErrors).toBe(true);
    expect(afterLateResult.loops[0]!.errors.some((err) => err.detail.includes("late_delivery_error"))).toBe(true);

    // 4) 닫힌 첫 루프 시각 구간에 뒤늦은 구성원 보고 엔트리가 끼어들면 캐시가 무효화되어 반영된다.
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 1,
      at: baseAt + 1_500,
      event: { kind: "text", text: "뒤늦게 병합된 구성원 보고" },
    }, memberId);
    const afterLateInsert = buildCommanderFlow(compose(), { language: "ko" });
    expect(afterLateInsert.loops[0]).not.toBe(afterLateResult.loops[0]);
    expect(afterLateInsert.loops[0]!.steps.some((step) => step.summary.includes("뒤늦게 병합된 구성원 보고"))).toBe(true);

    // 5) 참여자 이름 변경 시에도 닫힌 루프 캐시가 무효화된다.
    const renamedParticipants = [
      { speaker: { kind: "commander" as const, name: "새지휘관", objectiveId: rootId }, activity: "idle" as const },
      participants[1]!,
    ];
    const afterRename = buildCommanderFlow(compose(renamedParticipants), { language: "ko" });
    expect(afterRename.loops[0]).not.toBe(afterLateInsert.loops[0]);
    expect(afterRename.loops[0]!.miniActors[0]!.name).toBe("새지휘관");
  });

  it("실제 중간 지휘관 기록과 도착한 분기 보고만 중복 없이 투영하고 긴 기록 접힘 기준을 판별한다", () => {
    const rootId = "obj-root-2";
    const m1Id = "obj-m1";
    const m2Id = "obj-m2";
    const baseAt = Date.UTC(2026, 4, 15, 10, 0, 0);
    const participants = [
      { speaker: { kind: "commander" as const, name: "지휘관", objectiveId: rootId }, activity: "idle" as const },
      { speaker: { kind: "member" as const, name: "사이드바 실측", objectiveId: m1Id }, activity: "idle" as const },
      { speaker: { kind: "member" as const, name: "목표 목록 점검", objectiveId: m2Id }, activity: "idle" as const },
    ];

    let rootJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt,
      event: { kind: "dispatch", text: "사이드바에서 지휘관과 목표를 쉽게 구분할 수 있는지 확인해 주세요." },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 2,
      at: baseAt + 500,
      event: { kind: "text", text: "두 구성원에게 나눠 배정합니다." },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 3,
      at: baseAt + 600,
      event: {
        kind: "tool",
        id: "call-m1",
        name: "mcp__fleet-commander__member_message",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ 사이드바 실측\n행 간격 실측" }] },
      },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 4,
      at: baseAt + 650,
      event: {
        kind: "tool",
        id: "call-m2",
        name: "mcp__fleet-commander__member_message",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ 목표 목록 점검\n줄바꿈 점검" }] },
      },
    }, rootId);

    // 아직 구성원 보고가 도착하지 않은 진행 중 상태에서는 branchReports를 미리 만들지 않고,
    // 위임 전 계획은 preDelegationNotes로 분리된다.
    const liveSnap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: [
        participants[0]!,
        { ...participants[1]!, activity: "running" },
        { ...participants[2]!, activity: "running" },
      ],
      journals: new Map([[rootId, rootJournal], [m1Id, EMPTY_CONVERSATION_JOURNAL], [m2Id, EMPTY_CONVERSATION_JOURNAL]]),
    });
    const liveFlow = buildCommanderFlow(liveSnap, { language: "ko" });
    expect(liveFlow.loops).toHaveLength(1);
    expect(liveFlow.loops[0]!.branchReports).toHaveLength(0);
    expect(liveFlow.loops[0]!.outcome).toBeNull();
    expect(liveFlow.loops[0]!.preDelegationNotes.map((n) => n.text)).toEqual(["두 구성원에게 나눠 배정합니다."]);
    expect(liveFlow.loops[0]!.postStages).toHaveLength(0);

    // 한 구성원(사이드바 실측)만 보고하고 지휘관이 중간 발화를 남겨도, 다른 구성원(목표 목록 점검)이 진행 중이면
    // 아직 통합 착지(outcome)로 승격하지 않고 실제 시점 순서(보고 → 중간 진행 본문)로 유지한다.
    const m1Journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt + 1_200,
      event: { kind: "text", text: "들여쓰기 +10px 실측 완료" },
    }, m1Id);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 5,
      at: baseAt + 1_500,
      event: { kind: "text", text: "사이드바 실측 보고를 먼저 확인했고, 목표 목록 점검 보고를 기다리는 중입니다." },
    }, rootId);

    const partialSnap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants: [
        participants[0]!,
        participants[1]!,
        { ...participants[2]!, activity: "running" },
      ],
      journals: new Map([[rootId, rootJournal], [m1Id, m1Journal], [m2Id, EMPTY_CONVERSATION_JOURNAL]]),
    });
    const partialFlow = buildCommanderFlow(partialSnap, { language: "ko" });
    const partialLoop = partialFlow.loops[0]!;
    expect(partialLoop.status).toBe("live");
    expect(partialLoop.outcome).toBeNull();
    expect(partialLoop.nodes.find((n) => n.role === "merge")?.status).toBe("dim");
    expect(partialLoop.preDelegationNotes.map((n) => n.text)).toEqual(["두 구성원에게 나눠 배정합니다."]);
    expect(partialLoop.postStages.map((s) => s.kind)).toEqual(["reports", "note"]);
    expect(partialLoop.postStages[0]!.kind === "reports" ? partialLoop.postStages[0]!.reports.map((r) => r.speaker.name) : []).toEqual(["사이드바 실측"]);
    expect(partialLoop.postStages[1]!.kind === "note" ? partialLoop.postStages[1]!.entry.text : "").toContain("사이드바 실측 보고를 먼저 확인");

    // 두 번째 구성원 보고와 최종 지휘관 응답이 도착하면 중간 발화·보고 순서를 뒤바꾸지 않고 최종 발화 한 번만 착지(outcome)로 둔다.
    const m2Journal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt + 1_800,
      event: { kind: "text", text: "긴 목표명 14~22자 잘림 확인" },
    }, m2Id);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 6,
      at: baseAt + 2_200,
      event: { kind: "text", text: "긴 목표명은 두 줄로, 지휘관 이름은 한 줄로 유지합니다." },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: 7,
      at: baseAt + 2_300,
      event: { kind: "turn-end", ok: true },
    }, rootId);

    const doneSnap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants,
      journals: new Map([[rootId, rootJournal], [m1Id, m1Journal], [m2Id, m2Journal]]),
    });
    const doneFlow = buildCommanderFlow(doneSnap, { language: "ko" });
    const doneLoop = doneFlow.loops[0]!;
    expect(doneLoop.branchReports.map((r) => r.speaker.name)).toEqual(["사이드바 실측", "목표 목록 점검"]);
    expect(doneLoop.preDelegationNotes.map((n) => n.text)).toEqual(["두 구성원에게 나눠 배정합니다."]);
    expect(doneLoop.postStages.map((s) => s.kind)).toEqual(["reports", "note", "reports"]);
    expect(doneLoop.outcome?.text).toBe("긴 목표명은 두 줄로, 지휘관 이름은 한 줄로 유지합니다.");
    expect(doneLoop.commanderNotes.some((n) => n.id === doneLoop.outcome?.id)).toBe(false);
    expect(doneLoop.nodes.find((n) => n.role === "merge")?.status).toBe("done");

    // 긴 기록 판별 계약
    expect(isLongFlowRecord("짧은 한 줄 응답입니다.")).toBe(false);
    expect(isLongFlowRecord("첫 줄\n둘째 줄\n셋째 줄\n넷째 줄")).toBe(true);
    expect(isLongFlowRecord("가".repeat(260))).toBe(true);
    expect(isLongFlowRecord("```openui\n" + "가".repeat(300) + "\n```")).toBe(false);
  });

  it("직접 @member 멘션의 실시간 text-delta 스트리밍 본문을 누락하지 않으며, 위임 루프의 통합 보류는 유지한다", () => {
    const rootId = "obj-root-direct";
    const memberId = "obj-member-direct";
    const baseAt = Date.UTC(2026, 4, 15, 11, 0, 0);
    const participants = [
      { speaker: { kind: "commander" as const, name: "지휘관", objectiveId: rootId }, activity: "idle" as const },
      { speaker: { kind: "member" as const, name: "scout", objectiveId: memberId }, activity: "running" as const },
    ];

    let memberJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt,
      event: {
        kind: "dispatch",
        text: "직접 확인해 주세요.",
        by: {
          kind: "plugin",
          pluginId: "objectives",
          humanInput: { id: "human-direct-1", targetObjectiveId: memberId },
        },
      },
    }, memberId);
    memberJournal = reduceConversationJournal(memberJournal, {
      seq: 2,
      at: baseAt + 300,
      event: { kind: "text-delta", text: "직접 호출 응답을 실시간으로 작성 중입니다." },
    }, memberId);

    const snap = composeGroupTimeline({
      rootObjectiveId: rootId,
      participants,
      journals: new Map([[rootId, EMPTY_CONVERSATION_JOURNAL], [memberId, memberJournal]]),
    });
    const flow = buildCommanderFlow(snap, { language: "ko" });
    expect(flow.loops).toHaveLength(1);
    expect(flow.loops[0]!.outcome?.streaming).toBe(true);
    expect(flow.loops[0]!.outcome?.text).toBe("직접 호출 응답을 실시간으로 작성 중입니다.");
  });
});

describe("CommanderFlowConversation collapsed fallback note parity (canvas plate vs mobile thread)", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  function buildPastNoteOnlySnapshot(trailingLoops: number) {
    const rootId = "obj-root-fallback";
    const memberId = "obj-member-fallback";
    const baseAt = Date.UTC(2026, 4, 15, 12, 0, 0);
    const participants = [
      { speaker: { kind: "commander" as const, name: "지휘관", objectiveId: rootId }, activity: "idle" as const },
      { speaker: { kind: "member" as const, name: "scout", objectiveId: memberId }, activity: "idle" as const },
    ];

    let seq = 1;
    let rootJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: seq++,
      at: baseAt,
      event: { kind: "dispatch", text: "첫 과거 지시" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: seq++,
      at: baseAt + 200,
      event: { kind: "text", text: "지휘관 사전 계획 메모 본문" },
    }, rootId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: seq++,
      at: baseAt + 400,
      event: {
        kind: "tool",
        id: "call-past-1",
        name: "mcp__fleet-commander__member_message",
        detail: "",
        toolDetail: { sections: [{ kind: "message", text: "→ scout\n실측 위임" }] },
      },
    }, rootId);
    const memberJournal = reduceConversationJournal(EMPTY_CONVERSATION_JOURNAL, {
      seq: 1,
      at: baseAt + 800,
      event: { kind: "text", text: "scout 보고 완료" },
    }, memberId);
    rootJournal = reduceConversationJournal(rootJournal, {
      seq: seq++,
      at: baseAt + 900,
      event: { kind: "turn-end", ok: true },
    }, rootId);

    for (let i = 0; i < trailingLoops; i += 1) {
      const t = baseAt + (i + 1) * 10_000;
      rootJournal = reduceConversationJournal(rootJournal, {
        seq: seq++,
        at: t,
        event: { kind: "dispatch", text: `후속 지시 ${i + 1}` },
      }, rootId);
      rootJournal = reduceConversationJournal(rootJournal, {
        seq: seq++,
        at: t + 500,
        event: { kind: "text", text: `후속 응답 ${i + 1}` },
      }, rootId);
      rootJournal = reduceConversationJournal(rootJournal, {
        seq: seq++,
        at: t + 600,
        event: { kind: "turn-end", ok: true },
      }, rootId);
    }

    return composeGroupTimeline({
      rootObjectiveId: rootId,
      participants,
      journals: new Map([[rootId, rootJournal], [memberId, memberJournal]]),
    });
  }

  function renderFlow(props: React.ComponentProps<typeof CommanderFlowConversation>) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root: Root = createRoot(host);
    cleanups.push(() => {
      act(() => { root.unmount(); });
      host.remove();
    });
    act(() => {
      root.render(React.createElement(CommanderFlowConversation, props));
    });
    return host;
  }

  it("지휘관 계획 뒤 구성원 보고만 남은 과거 루프의 마지막 메모를 화면 밖 canvas 가상 글자판에서도 유지한다", () => {
    const snap = buildPastNoteOnlySnapshot(INITIAL_REAL_TAIL_COUNT + 1);
    const host = renderFlow({ snapshot: snap, language: "ko", variant: "canvas" });

    const loops = Array.from(host.querySelectorAll<HTMLElement>("[data-flow-loop]"));
    expect(loops.length).toBe(INITIAL_REAL_TAIL_COUNT + 2);
    const firstLoopEl = loops[0]!;
    expect(firstLoopEl.classList.contains("is-plate")).toBe(true);
    const plateOutcome = firstLoopEl.querySelector<HTMLElement>(".commander-flow-plate-outcome");
    expect(plateOutcome).not.toBeNull();
    expect(plateOutcome!.textContent).toContain("지휘관 사전 계획 메모 본문");
  });

  it("가로 흐름 보드가 대화 열보다 넓으면 가려진 쪽 가장자리에 스크롤 힌트를 단다", () => {
    const snap = buildPastNoteOnlySnapshot(0);
    const host = renderFlow({ snapshot: snap, language: "ko", variant: "canvas" });

    const scroller = host.querySelector<HTMLElement>(".commander-flow-board-scroll");
    expect(scroller).not.toBeNull();
    // jsdom은 배치를 하지 않으므로 1280 + 임무 도크 열의 실측 폭을 심는다: 보드 720px, 보이는 폭 456px.
    let scrollLeft = 0;
    Object.defineProperty(scroller!, "scrollWidth", { configurable: true, get: () => 720 });
    Object.defineProperty(scroller!, "clientWidth", { configurable: true, get: () => 456 });
    Object.defineProperty(scroller!, "scrollLeft", { configurable: true, get: () => scrollLeft, set: (value: number) => { scrollLeft = value; } });

    act(() => { scroller!.dispatchEvent(new Event("scroll")); });
    expect(scroller!.hasAttribute("data-fade-end")).toBe(true);
    expect(scroller!.hasAttribute("data-fade-start")).toBe(false);

    scrollLeft = 120;
    act(() => { scroller!.dispatchEvent(new Event("scroll")); });
    expect(scroller!.hasAttribute("data-fade-start")).toBe(true);
    expect(scroller!.hasAttribute("data-fade-end")).toBe(true);

    scrollLeft = 720 - 456;
    act(() => { scroller!.dispatchEvent(new Event("scroll")); });
    expect(scroller!.hasAttribute("data-fade-start")).toBe(true);
    expect(scroller!.hasAttribute("data-fade-end")).toBe(false);

    // 넓은 창에서 보드가 다 보이면 힌트를 걷는다.
    Object.defineProperty(scroller!, "clientWidth", { configurable: true, get: () => 900 });
    Object.defineProperty(scroller!, "scrollWidth", { configurable: true, get: () => 900 });
    scrollLeft = 0;
    act(() => { scroller!.dispatchEvent(new Event("scroll")); });
    expect(scroller!.hasAttribute("data-fade-start")).toBe(false);
    expect(scroller!.hasAttribute("data-fade-end")).toBe(false);
  });

  it("같은 과거 루프의 접힌 모바일 thread 화면에서 마지막 메모를 중복 렌더링하지 않는다", () => {
    const snap = buildPastNoteOnlySnapshot(1);
    const host = renderFlow({ snapshot: snap, language: "ko", variant: "thread" });

    const loops = Array.from(host.querySelectorAll<HTMLElement>("[data-flow-loop]"));
    expect(loops.length).toBe(2);
    const firstLoopEl = loops[0]!;
    const noteMatches = Array.from(firstLoopEl.querySelectorAll<HTMLElement>("[data-entry-id]"))
      .filter((el) => el.textContent?.includes("지휘관 사전 계획 메모 본문"));
    expect(noteMatches).toHaveLength(1);
  });
});
