import { describe, expect, it } from "vitest";

import {
  composeGroupTimeline,
  EMPTY_CONVERSATION_JOURNAL,
  reduceConversationJournal,
} from "../group-timeline.js";
import { buildCommanderFlow, type FlowLoop } from "./commander-flow-model.js";
import {
  buildRibbonAccessibleName,
  buildRibbonPlateText,
  computeAnchorScrollAdjustment,
  computeSelectionLoopRange,
  estimateLoopHeight,
  resolveLoopModes,
  stripMarkdownToPlainText,
} from "./commander-flow-virtual.js";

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
});
