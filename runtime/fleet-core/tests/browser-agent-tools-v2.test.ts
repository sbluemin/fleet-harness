import { describe, expect, it } from "vitest";
import { createBrowserToolSpecs } from "../features/browser/host/tools.js";
import { BrowserPolicyError } from "../features/browser/host/service.js";
import { finalizeAmbiguousCandidates, filterAccessibilityLines } from "../features/browser/host/semantic.js";

const OBJECTIVE = "global";

function parseJson(result: { content: { type: string; text?: string }[] }, index = 0): Record<string, unknown> {
  const textBlocks = result.content.filter((b) => b.type === "text");
  return JSON.parse(textBlocks[index]?.text ?? "{}") as Record<string, unknown>;
}

function makeBaseService(overrides: Record<string, unknown> = {}) {
  return {
    agentCall: (_id: string, signal: AbortSignal | undefined, run: (s: AbortSignal) => Promise<unknown>) => run(signal ?? new AbortController().signal),
    agentTab: (_id: string, _caller: unknown, tabId: string | null | undefined) => tabId ?? "tab-1",
    assertAgentControl: () => {},
    assertOwnTab: (_id: string, _caller: unknown, tabId: string) => {
      if (tabId === "tab-foreign") throw new BrowserPolicyError("browser_space_foreign", "Only tabs you can write to can be your current tab or be closed by you.", { tabId });
    },
    tabDialog: () => null,
    pageDialogNotice: () => "dialog open",
    interruptSerial: () => 0,
    ...overrides,
  };
}

describe("browser agent tools v2 (A1~A3, F1, C2 handoff schema)", () => {
  it("A1: stops browser_batch with 0 subsequent submits when condition fails, runs submit once when met, and never retries", async () => {
    let stateValue = "loading";
    const clicks: string[] = [];
    const service = makeBaseService({
      targetRef: async (_op: string, target: { selector?: string }) => `ref_${target.selector ?? "x"}`,
      elementState: async (_op: string, ref: string) => ({
        tag: "div", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null,
        value: null, text: stateValue, attributes: { "data-state": stateValue },
      }),
      clickRef: async (_op: string, ref: string) => {
        clicks.push(ref);
        return { dispatched: true as const, x: 10, y: 20, button: "left" as const, clickCount: 1, ref, hit: null, note: null };
      },
    });
    const specs = createBrowserToolSpecs({ service: service as never, screenshots: {} as never });
    const batch = specs.find((s) => s.id === "browser_batch")!;
    const waitFor = specs.find((s) => s.id === "wait_for")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    // 1. Plain wait_for without require_match preserves existing non-error timeout behavior
    const plainWait = await waitFor.execute({ condition: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" }, timeout_ms: 0 }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
    expect(plainWait.isError).toBe(false);
    expect(parseJson(plainWait).matched).toBe(false);

    // 2. wait_for with require_match: true fails -> subsequent submit executes 0 times; prior trigger executes once (no retry)
    const failedWaitBatch = await batch.execute({
      actions: [
        { name: "act", input: { action: "click", target: { selector: "#slow-btn" } } },
        { name: "wait_for", input: { condition: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" }, timeout_ms: 0, require_match: true } },
        { name: "act", input: { action: "click", target: { selector: "#submit-btn" } } },
      ],
    }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
    expect(failedWaitBatch.isError).toBe(true);
    expect(clicks).toEqual(["ref_#slow-btn"]);
    expect(failedWaitBatch.content.some((b) => b.text?.includes("browser_condition_unmet"))).toBe(true);

    // 3. only_if guard fails -> guarded submit executes 0 times
    clicks.length = 0;
    const failedGuardBatch = await batch.execute({
      actions: [
        { name: "act", input: { action: "click", target: { selector: "#submit-btn" } }, only_if: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" } },
      ],
    }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
    expect(failedGuardBatch.isError).toBe(true);
    expect(clicks).toEqual([]);

    const missingCondition = await batch.execute({ actions: [
      { name: "act", input: { action: "click", target: { selector: "#submit-btn" } }, require_match: true },
    ] }, ctx) as { isError: boolean };
    expect(missingCondition.isError).toBe(true);
    expect(clicks).toEqual([]);

    // 4. act with expect + batch require_match: true fails -> act runs once (not retried), submit runs 0 times
    clicks.length = 0;
    const failedExpectBatch = await batch.execute({
      actions: [
        { name: "act", input: { action: "click", target: { selector: "#slow-btn" }, expect: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" }, timeout_ms: 0 }, require_match: true },
        { name: "act", input: { action: "click", target: { selector: "#submit-btn" } } },
      ],
    }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
    expect(failedExpectBatch.isError).toBe(true);
    expect(clicks).toEqual(["ref_#slow-btn"]);

    // 5. Condition met -> submit executes exactly once, prior trigger not repeated
    clicks.length = 0;
    stateValue = "ready";
    const okBatch = await batch.execute({
      actions: [
        { name: "act", input: { action: "click", target: { selector: "#slow-btn" } } },
        { name: "wait_for", input: { condition: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" }, timeout_ms: 0, require_match: true } },
        { name: "act", input: { action: "click", target: { selector: "#submit-btn" } }, only_if: { target: { selector: "#result-box" }, attribute: "data-state", equals: "ready" } },
      ],
    }, ctx) as { isError: boolean };
    expect(okBatch.isError).toBe(false);
    expect(clicks).toEqual(["ref_#slow-btn", "ref_#submit-btn"]);
  });

  it("A2: matches exact numbered names (42, 57, 76) without colliding with ref IDs, and separates ref lookup", async () => {
    // 3 prefix controls shift ref numbers by +3, reproducing mac #118~123 (item 39 -> ref_o1_42, 54 -> ref_o1_57, 73 -> ref_o1_76)
    const lines = [
      '- RootWebArea "목록 120건"',
      '  - textbox "검색" [ref_o1_1]',
      '  - button "초기화" [ref_o1_2]',
      '  - checkbox "전체" [ref_o1_3]',
    ];
    for (let i = 1; i <= 150; i += 1) {
      lines.push(`  - link "검증 항목 ${i}" [ref_o1_${i + 3}]`);
    }
    const treeText = lines.join("\n");

    for (const num of [42, 57, 76]) {
      const hits = filterAccessibilityLines(treeText, `검증 항목 ${num}`);
      expect(hits).toEqual([`- link "검증 항목 ${num}" [ref_o1_${num + 3}]`]);
    }
    // Searching a ref string via query must not match
    expect(filterAccessibilityLines(treeText, "ref_o1_42")).toEqual([]);

    const service = makeBaseService({
      readPage: async () => ({ text: treeText, refs: 153, truncated: false, total: treeText.length, observationId: "o1" }),
      targetRef: async (_op: string, target: { ref?: string }) => {
        if (target.ref === "ref_o1_45") return "ref_o1_45";
        throw new BrowserPolicyError("browser_ref_unknown", `${target.ref} is not a current element reference.`);
      },
      elementState: async () => ({
        tag: "a", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: "secret-form-value", text: "검증 항목 42", attributes: { "data-token": "nope" },
      }),
    });
    const find = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "find")!;
    const ctx = { sessionLabel: OBJECTIVE } as never;

    const byName = await find.execute({ query: "검증 항목 42" }, ctx) as { isError: boolean; content: { text: string }[] };
    expect(byName.isError).toBe(false);
    expect(byName.content[0]!.text).toBe('- link "검증 항목 42" [ref_o1_45]');

    // ref lookup returns only minimal safe identification/status (no form value, text, or attributes)
    const byRef = await find.execute({ ref: "ref_o1_45" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(byRef.isError).toBe(false);
    expect(parseJson(byRef)).toEqual({
      ref: "ref_o1_45", tag: "a", type: null, connected: true, visible: true, enabled: true, checked: null,
    });

    const staleRef = await find.execute({ ref: "ref_o1_999" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(staleRef.isError).toBe(true);
    expect(parseJson(staleRef).error).toBe("browser_ref_unknown");

    const mixed = await find.execute({ query: "검증 항목 42", ref: "ref_o1_45" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(mixed.isError).toBe(true);
    expect(parseJson(mixed).error).toBe("browser_find_invalid");
  });

  it("A3: attaches region and verifiable ref only for distinguishable identical candidates, and refuses blind clicks or stale refs", async () => {
    // 1. Identical buttons in distinct regions -> distinguishable: true + verifiable refs
    const registered = new Map<string, number>();
    const distinguishable = finalizeAmbiguousCandidates([
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "결제 승인", backendNodeId: 201 },
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "주문 취소", backendNodeId: 202 },
    ], (backendNodeId, index) => {
      const ref = `ref_c1_${index + 1}`;
      registered.set(ref, backendNodeId);
      return ref;
    });
    expect(distinguishable.distinguishable).toBe(true);
    expect(distinguishable.candidates).toEqual([
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "결제 승인", ref: "ref_c1_1" },
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "주문 취소", ref: "ref_c1_2" },
    ]);

    // 2. Identical buttons in the same region (like fixture.html .dup-row) -> distinguishable: false, NO clickable refs emitted
    const indistinguishable = finalizeAmbiguousCandidates([
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "2. 대화상자 · Stale Ref · 모호한 타깃", backendNodeId: 301 },
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "2. 대화상자 · Stale Ref · 모호한 타깃", backendNodeId: 302 },
    ], (_backendNodeId, index) => `ref_should_not_emit_${index}`);
    expect(indistinguishable.distinguishable).toBe(false);
    expect(indistinguishable.candidates.every((c) => c.ref === undefined)).toBe(true);

    // 3. Truncated matches (>5) cannot verify uniqueness -> distinguishable: false, NO refs emitted
    const truncated = finalizeAmbiguousCandidates([
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "카드 1", backendNodeId: 401 },
      { role: "button", name: "확인", selector: "button.dup-action", visible: true, region: "카드 2", backendNodeId: 402 },
    ], (_backendNodeId, index) => `ref_should_not_emit_${index}`, { totalMatches: 7 });
    expect(truncated.truncated).toBe(true);
    expect(truncated.distinguishable).toBe(false);
    expect(truncated.candidates.every((c) => c.ref === undefined)).toBe(true);

    // 4. Already-distinct candidates -> compact output without extra region/ref
    const distinct = finalizeAmbiguousCandidates([
      { role: "button", name: "저장", selector: "button#save", visible: true, region: "폼" },
      { role: "button", name: "취소", selector: "button#cancel", visible: true, region: "폼" },
    ]);
    expect(distinct.distinguishable).toBe(true);
    expect(distinct.candidates[0]).toEqual({ role: "button", name: "저장", selector: "button#save", visible: true });

    // 4. Next-call retry with valid candidate ref clicks once; stale ref fails with 0 clicks
    const clicked: string[] = [];
    let stale = false;
    const service = makeBaseService({
      targetRef: async (_op: string, target: { ref?: string }) => {
        if (stale || !target.ref || !registered.has(target.ref)) throw new BrowserPolicyError("browser_ref_unknown", "stale ref");
        return target.ref;
      },
      clickRef: async (_op: string, ref: string) => {
        clicked.push(ref);
        return { dispatched: true as const, x: 1, y: 1, button: "left" as const, clickCount: 1, ref, hit: null, note: null };
      },
    });
    const act = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "act")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    const retryOk = await act.execute({ action: "click", target: { ref: distinguishable.candidates[1]!.ref } }, ctx) as { isError: boolean };
    expect(retryOk.isError).toBe(false);
    expect(clicked).toEqual(["ref_c1_2"]);

    stale = true;
    const retryStale = await act.execute({ action: "click", target: { ref: distinguishable.candidates[1]!.ref } }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(retryStale.isError).toBe(true);
    expect(parseJson(retryStale).error).toBe("browser_ref_unknown");
    expect(clicked).toEqual(["ref_c1_2"]);
  });

  it("F1: compares element state and page dimensions across two owned tabs in one call and enforces ownership/boundaries", async () => {
    const tabStates: Record<string, { text: string; width: number; height: number; dpr: number }> = {
      "tab-a": { text: "승인됨", width: 1226, height: 748, dpr: 2 },
      "tab-b": { text: "승인됨", width: 375, height: 812, dpr: 2 },
    };
    const service = makeBaseService({
      targetRef: async (_op: string, _target: unknown, tabId?: string | null) => `ref_${tabId}`,
      elementState: async (_op: string, _ref: string, _attrs: string[], tabId?: string | null) => ({
        tag: "div", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null,
        value: "secret", text: tabStates[tabId!]!.text, attributes: { "data-state": "ok" },
      }),
      evaluate: async (_op: string, _expr: string, tabId?: string | null) => {
        const t = tabStates[tabId!]!;
        return { value: { innerWidth: t.width, innerHeight: t.height, devicePixelRatio: t.dpr, documentWidth: t.width, documentHeight: t.height }, error: null };
      },
    });
    const compare = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "compare_tabs")!;
    const ctx = { sessionLabel: OBJECTIVE } as never;

    // Element state default projection: presence/boolean state only (no text or value unless requested)
    const defaultElem = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { selector: "#status" },
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(defaultElem.isError).toBe(false);
    const defaultElemBody = parseJson(defaultElem) as Record<string, any>;
    expect(defaultElemBody.fields).toEqual(["present", "visible", "enabled", "checked"]);
    expect(defaultElemBody.left.value).toEqual({ present: true, visible: true, enabled: true, checked: null });
    expect(defaultElemBody.left.value.text).toBeUndefined();
    expect(defaultElemBody.left.value.value).toBeUndefined();

    // Explicit fields + safe attribute projection
    const elemRes = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { selector: "#status" },
      attributes: ["data-state"],
      fields: ["present", "text", "attributes"],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(elemRes.isError).toBe(false);
    const elemBody = parseJson(elemRes) as Record<string, any>;
    expect(elemBody.atomic).toBe(false);
    expect(elemBody.equal).toBe(true);
    expect(elemBody.matched).toBe(true);
    expect(elemBody.differences).toEqual([]);
    expect(typeof elemBody.left.observedAt).toBe("string");
    expect(typeof elemBody.right.observedAt).toBe("string");
    expect(elemBody.left.value).toEqual({ present: true, text: "승인됨", attributes: { "data-state": "ok" } });

    // Disallowed value field & sensitive attributes refused
    const valueField = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { selector: "#status" },
      fields: ["value"],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(valueField.isError).toBe(true);
    expect(parseJson(valueField).error).toBe("browser_compare_invalid");

    const sensitiveAttr = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { selector: "#status" },
      attributes: ["data-auth-token"],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(sensitiveAttr.isError).toBe(true);
    expect(parseJson(sensitiveAttr).error).toBe("browser_compare_invalid");

    // Page dimensions default projection (innerWidth, innerHeight, devicePixelRatio only)
    const dimRes = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "page_dimensions",
      expect: "different",
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(dimRes.isError).toBe(false);
    const dimBody = parseJson(dimRes) as Record<string, any>;
    expect(dimBody.fields).toEqual(["innerWidth", "innerHeight", "devicePixelRatio"]);
    expect(dimBody.equal).toBe(false);
    expect(dimBody.matched).toBe(true);
    expect(dimBody.differences).toEqual(["innerWidth", "innerHeight"]);
    expect(dimBody.left.value).toEqual({ innerWidth: 1226, innerHeight: 748, devicePixelRatio: 2 });
    expect(dimBody.right.value).toEqual({ innerWidth: 375, innerHeight: 812, devicePixelRatio: 2 });

    // Foreign-space tab refused
    const foreign = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-foreign",
      kind: "page_dimensions",
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(foreign.isError).toBe(true);
    expect(parseJson(foreign).error).toBe("browser_space_foreign");

    // Tab-scoped ref rejected for cross-tab compare
    const refTarget = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { ref: "ref_o1_1" },
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(refTarget.isError).toBe(true);
    expect(parseJson(refTarget).error).toBe("browser_compare_invalid");
  });

  it("C2/C3 handoff forwards optional kind and distinguishes completed, incomplete, unknown, and null outcomes without claiming auth/payment proof", async () => {
    let nextHandoff: Record<string, unknown> = { control: "agent", returned: true, waitedMs: 120, outcome: "completed" };
    const seenInputs: Record<string, unknown>[] = [];
    const service = makeBaseService({
      handoff: async (_op: string, _caller: unknown, input: Record<string, unknown>) => {
        seenInputs.push(input);
        return nextHandoff;
      },
    });
    const handoff = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "handoff")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    const completed = parseJson(await handoff.execute({ action: "request", reason: "Sign in", kind: "login" }, ctx) as { content: { type: string; text: string }[] });
    expect(seenInputs[0]).toMatchObject({ action: "request", reason: "Sign in", kind: "login" });
    expect(completed.outcome).toBe("completed");
    expect(String(completed.note)).toContain("self-reported");
    expect(String(completed.note)).toContain("not proof of authentication");

    nextHandoff = { control: "agent", returned: true, waitedMs: 80, outcome: "incomplete" };
    const incomplete = parseJson(await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text: string }[] });
    expect(seenInputs[1]?.kind).toBeUndefined();
    expect(incomplete.outcome).toBe("incomplete");
    expect(String(incomplete.note)).toContain("incomplete");

    nextHandoff = { control: "agent", returned: true, waitedMs: 50, outcome: "unknown" };
    const unknown = parseJson(await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text: string }[] });
    expect(unknown.outcome).toBe("unknown");
    expect(String(unknown.note)).toContain("outcome is unknown");

    nextHandoff = { control: "agent", returned: true, waitedMs: 40 };
    const legacyFallback = parseJson(await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text: string }[] });
    expect(legacyFallback.outcome).toBe("unknown");

    nextHandoff = { control: "user", returned: false, waitedMs: 1000, outcome: null };
    const waiting = parseJson(await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text: string }[] });
    expect(waiting.outcome).toBeNull();
  });
});
