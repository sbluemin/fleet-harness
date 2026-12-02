import { describe, expect, it } from "vitest";

import type { FlowLoop } from "./commander-flow-model.js";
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
