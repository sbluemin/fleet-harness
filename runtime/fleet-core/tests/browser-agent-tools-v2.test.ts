import { once } from "node:events";
import fs from "node:fs";
import inspector from "node:inspector/promises";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { createBrowserToolSpecs } from "../features/browser/host/tools.js";
import { BrowserPolicyError, BrowserService } from "../features/browser/host/service.js";
import type { CdpEvent, CdpListener } from "../features/browser/host/cdp.js";
import { DesktopEngine } from "../features/browser/host/desktop-engine.js";
import { actOnBrowser, finalizeAmbiguousCandidates, filterAccessibilityLinesWithTotal } from "../features/browser/host/semantic.js";
import { resolveBrowserAllowedUploadRoots } from "../core/host/bootstrap/server.js";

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
    elementState: async () => ({
      tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null,
      value: null, text: "", attributes: {},
    }),
    ...overrides,
  };
}

// Evaluates in an idle worker. When GC collects an awaitPromise handler, V8 sends a failure reply; for a session on
// the evaluated thread that reply runs JS inside GC and aborts Node 22. An idle worker also has no frames of its own
// on the stack, so parse errors look like they do in a page.
async function idleWorkerInspector() {
  const session = new inspector.Session();
  session.connect();
  const attached = new Promise<string>((resolve) => {
    session.once("NodeWorker.attachedToWorker", ({ params }) => resolve(params.sessionId));
  });
  await session.post("NodeWorker.enable", { waitForDebuggerOnStart: false });
  const thread = new Worker(`
    const { parentPort } = require("node:worker_threads");
    parentPort.on("message", () => {});
    parentPort.postMessage("ready");
  `, { eval: true });
  const [sessionId] = await Promise.all([attached, once(thread, "message")]);
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  session.on("NodeWorker.receivedMessageFromWorker", ({ params }) => {
    const { id, result, error } = JSON.parse(params.message);
    const call = pending.get(id);
    pending.delete(id);
    if (error) call?.reject(new Error(error.message));
    else call?.resolve(result);
  });
  let lastId = 0;
  return {
    post: (method: string, params?: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      session.post("NodeWorker.sendMessageToWorker", { sessionId, message: JSON.stringify({ id, method, params }) })
        .catch(reject);
    }),
    close: async () => {
      session.disconnect();
      await thread.terminate();
    },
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

  it("compact_tabs: omits repeated tab lists unless a step fails or a popup opens", async () => {
    const tabs = [
      { tabId: "tab-1", url: "https://start.example/", title: "Start" },
      { tabId: "tab-2", url: "https://other.example/", title: "Other" },
    ];
    let currentTabId: string | null = "tab-1";
    const service = makeBaseService({
      currentTabOf: () => currentTabId,
      agentTab: (_id: string, _caller: unknown, tabId: string | null | undefined) => tabId ?? currentTabId ?? "tab-1",
      agentTabs: () => ({
        space: { id: "space-1", label: "Work" },
        currentTabId,
        tabs: tabs.map((t) => ({ ...t, ...(t.tabId === currentTabId ? { current: true as const } : {}) })),
        viewport: { width: 1280, height: 800, preset: "responsive" },
      }),
      navigate: async (_id: string, url: string, _actor: string, tabId: string | null) => {
        const targetId = tabId ?? currentTabId ?? "tab-1";
        if (url === "https://fail.example/") return { ok: false, error: "net::ERR_FAILED", tab: { id: targetId, url, title: "Err" } };
        const entry = tabs.find((t) => t.tabId === targetId)!;
        entry.url = url;
        entry.title = `Title ${url}`;
        currentTabId = targetId;
        if (url === "https://popup.example/") tabs.push({ tabId: "tab-popup", url: "https://popup.example/ad", title: "Popup" });
        return { ok: true, error: null, tab: { id: entry.tabId, url: entry.url, title: entry.title } };
      },
    });
    const batch = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "browser_batch")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;
    const payloadsOf = (res: { content: { text: string }[] }) => res.content.filter((b) => b.text.startsWith("{")).map((b) => JSON.parse(b.text) as Record<string, unknown>);

    // 1. Normal 3-navigate batch with compact_tabs: first 2 drop tabs/viewport without extra meta; 3rd keeps full tabs
    const compact = await batch.execute({
      compact_tabs: true,
      actions: [
        { name: "navigate", input: { url: "https://a.example/" } },
        { name: "navigate", input: { url: "https://b.example/" } },
        { name: "navigate", input: { url: "https://c.example/" } },
      ],
    }, ctx) as { isError: boolean; content: { text: string }[] };
    expect(compact.isError).toBe(false);
    const compactPayloads = payloadsOf(compact);
    expect(compactPayloads).toHaveLength(3);
    expect(compactPayloads[0]).toEqual({ ok: true, error: null, tab: { tabId: "tab-1", url: "https://a.example/", title: "Title https://a.example/" }, space: { id: "space-1", label: "Work" }, currentTabId: "tab-1" });
    expect(compactPayloads[1]?.tabs).toBeUndefined();
    expect(Array.isArray(compactPayloads[2]?.tabs)).toBe(true);

    // 2. Subsequent failure preserves full original content of earlier steps too
    const failed = await batch.execute({
      compact_tabs: true,
      actions: [
        { name: "navigate", input: { url: "https://ok.example/" } },
        { name: "navigate", input: { url: "https://fail.example/" } },
      ],
    }, ctx) as { isError: boolean; content: { text: string }[] };
    expect(failed.isError).toBe(true);
    expect(payloadsOf(failed).every((p) => Array.isArray(p.tabs))).toBe(true);

    // 3. Unexpected popup preserves full original content of all steps
    const popup = await batch.execute({
      compact_tabs: true,
      actions: [
        { name: "navigate", input: { url: "https://pre.example/" } },
        { name: "navigate", input: { url: "https://popup.example/" } },
      ],
    }, ctx) as { isError: boolean; content: { text: string }[] };
    expect(popup.isError).toBe(false);
    const popupPayloads = payloadsOf(popup);
    expect(popupPayloads.every((p) => Array.isArray(p.tabs))).toBe(true);
    expect((popupPayloads[1]?.tabs as { tabId: string }[]).map((t) => t.tabId)).toContain("tab-popup");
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
      const hits = filterAccessibilityLinesWithTotal(treeText, `검증 항목 ${num}`).hits;
      expect(hits).toEqual([`- link "검증 항목 ${num}" [ref_o1_${num + 3}]`]);
    }
    // Searching a ref string via query must not match
    expect(filterAccessibilityLinesWithTotal(treeText, "ref_o1_42").hits).toEqual([]);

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

  it("A1: target.within={role:'row',cells} validates shape, resolves via single-eval row + AX subtree without leaking cell text, and re-verifies before click", async () => {
    let rowEvalResult: { objectId?: string; value?: unknown } = { objectId: "row-1" };
    let rowButtonIds = [701];
    let onPrep: (() => void) | null = null;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Runtime.evaluate" && String(params.expression ?? "").includes("matchingRowsForCells")) return { result: rowEvalResult };
      if (method === "DOM.describeNode") return { node: { backendNodeId: 601 } };
      if (method === "DOM.resolveNode") return { object: { objectId: `node-${params.backendNodeId}` } };
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3"] },
            { nodeId: "2", role: { value: "row" }, backendDOMNodeId: 601, childIds: rowButtonIds.map((id) => `b-${id}`) },
            ...rowButtonIds.map((id) => ({ nodeId: `b-${id}`, role: { value: "button" }, name: { value: "승인" }, backendDOMNodeId: id })),
            { nodeId: "3", role: { value: "row" }, backendDOMNodeId: 602, childIds: ["b-702"] },
            { nodeId: "b-702", role: { value: "button" }, name: { value: "승인" }, backendDOMNodeId: 702 },
          ],
        };
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (params.objectId === "node-601") return { result: { value: true } };
        if (fn.includes("inView")) { onPrep?.(); onPrep = null; return { result: { value: { connected: true, scrolled: false, hasBox: true } } }; }
        if (fn.includes("elementFromPoint")) return { result: { value: { ok: true, x: 40, y: 30, disabled: false, hit: { tag: "button", id: null, text: "승인", disabled: false, selector: "button" } } } };
        return { result: { value: { tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: null, text: "승인", attributes: {} } } };
      }
      return undefined;
    });
    const service = new BrowserService({
      desktop: desktop as unknown as DesktopEngine, enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      defaultProfile: { read: () => null, write: () => undefined }, log: () => undefined,
    });
    const signal = new AbortController().signal;
    const validTarget = { role: "button", name: "승인", within: { role: "row", cells: ["보류", "부산", "긴급"] } };
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      for (const bad of [
        { role: "row", cells: ["보류"] },
        { role: "button", name: "승인", within: { cells: ["보류"] } },
        { role: "button", name: "승인", within: { role: "row", name: "행", cells: ["보류"] } },
        { role: "button", name: "승인", within: { role: "row", cells: [] } },
        { role: "button", name: "승인", within: { role: "row", cells: ["보류", " "] } },
        { role: "button", name: "승인", within: { role: "row", cells: ["비밀셀", " 비밀셀 "] } },
        { role: "button", name: "승인", within: { role: "row", cells: Array.from({ length: 11 }, (_, i) => `c${i}`) } },
      ]) {
        const err = await service.targetRef(OBJECTIVE, bad, tab.id).catch((e) => e) as BrowserPolicyError;
        expect(err).toMatchObject({ code: "browser_target_invalid" });
        expect(err.message).not.toContain("비밀셀");
      }

      // Unique row + unique button clicks once and uses AX subtree (only resolves scope row, not other rows' buttons)
      desktop.cdpCalls.length = 0;
      desktop.dispatchBatches.length = 0;
      expect(await actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal)).toMatchObject({ dispatched: true, ref: "ref_t701" });
      expect(desktop.dispatchBatches).toHaveLength(1);
      expect(desktop.cdpCalls.filter((c) => c.method === "DOM.resolveNode" && c.params.backendNodeId === 702)).toHaveLength(0);

      // 0 rows / >1 rows / 0 buttons / >1 buttons -> structured errors without leaking raw cells, 0 clicks
      desktop.dispatchBatches.length = 0;
      rowEvalResult = { value: 0 };
      const missRow = await actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal).catch((e) => e) as BrowserPolicyError;
      expect(missRow).toMatchObject({ code: "browser_target_missing", detail: {} });
      expect(missRow.message).not.toContain("보류");

      rowEvalResult = { value: 2 };
      const dupRow = await actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal).catch((e) => e) as BrowserPolicyError;
      expect(dupRow).toMatchObject({ code: "browser_target_ambiguous", detail: { matches: 2 } });
      expect(JSON.stringify(dupRow.detail)).not.toContain("보류");

      rowEvalResult = { objectId: "row-1" };
      rowButtonIds = [];
      await expect(actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal)).rejects.toMatchObject({ code: "browser_target_missing" });
      rowButtonIds = [701, 703];
      await expect(actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal)).rejects.toMatchObject({ code: "browser_target_ambiguous" });

      // Row/button change before hit-test aborts with 0 clicks
      rowButtonIds = [701];
      onPrep = () => { rowEvalResult = { value: 0 }; };
      await expect(actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal)).rejects.toMatchObject({ code: "browser_target_missing" });
      rowEvalResult = { objectId: "row-1" };
      onPrep = () => { rowButtonIds = [799]; };
      await expect(actOnBrowser(service, OBJECTIVE, { action: "click", target: validTarget, tabId: tab.id }, signal)).rejects.toMatchObject({ code: "browser_ref_unknown" });
      expect(desktop.dispatchBatches).toHaveLength(0);
    } finally {
      await service.dispose();
    }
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

function createV3StubDesktop(handler?: (method: string, params: Record<string, unknown>, sessionId?: string) => unknown) {
  const listeners = new Set<CdpListener>();
  let seq = 0;
  const cdpCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const dispatchBatches: Array<Array<{ method: string; params: Record<string, unknown> }>> = [];
  const desktop = {
    cdpCalls,
    dispatchBatches,
    currentHost: "local" as string | null,
    onSurface: () => () => undefined,
    surfaceState: () => null,
    setTabOpenFull: () => undefined,
    get connected() { return true; },
    closed: new Promise<void>(() => undefined),
    viewSize: () => ({ width: 1280, height: 800, scale: 1 }),
    viewDialog: () => null,
    viewObjective: () => OBJECTIVE,
    place: () => undefined,
    bindView: () => undefined,
    setHost: () => false,
    subscriberOpened: () => undefined,
    subscriberClosed: () => undefined,
    snapshot: () => ({ generation: 0, views: [], commands: [] }),
    emptySnapshot: () => ({ generation: 0, views: [], commands: [] }),
    relay: () => undefined,
    publish: () => undefined,
    on(listener: CdpListener) { listeners.add(listener); return () => listeners.delete(listener); },
    emit(event: CdpEvent) { for (const listener of listeners) listener(event); },
    async send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
      cdpCalls.push({ method, params });
      const custom = handler?.(method, params, sessionId);
      if (custom !== undefined) return custom as T;
      switch (method) {
        case "Browser.getVersion":
          return { product: "Chrome/150.0.0.0", userAgent: "Mozilla/5.0 Chrome/150.0.0.0", protocolVersion: "1.3" } as T;
        case "Target.createBrowserContext":
          return { browserContextId: "ctx-v3" } as T;
        case "Target.createTarget":
          return { targetId: `view-v3-${++seq}` } as T;
        case "Target.attachToTarget":
          return { sessionId: String(params.targetId ?? `view-v3-${seq}`) } as T;
        default:
          return {} as T;
      }
    },
    async dispatchMany(commands: readonly { readonly method: string; readonly params: Record<string, unknown>; readonly sessionId: string }[]): Promise<unknown[]> {
      dispatchBatches.push(commands.map((command) => ({ method: command.method, params: command.params })));
      return Promise.all(commands.map((command) => desktop.send(command.method, command.params, command.sessionId)));
    },
    async close() { return; },
  };
  return desktop;
}

describe("browser agent tools v3 (A1~A3, F1, fixes #1/#2/#5, C3 host)", () => {
  it("A2: wait_for supports url_prefix, url_contains, text, and text_contains while rejecting mixed URL+element conditions", async () => {
    let href = "http://127.0.0.1:4123/v3-order?orderId=ORD-991&status=ok";
    let statusText = "  저장 완료  ";
    const service = makeBaseService({
      evaluate: async () => ({ value: href, error: null }),
      targetRef: async () => "ref_status",
      elementState: async () => ({
        tag: "div", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null,
        value: null, text: statusText, attributes: {},
      }),
    });
    const waitFor = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "wait_for")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    const prefixOk = parseJson(await waitFor.execute({ condition: { url_prefix: "http://127.0.0.1:4123/v3-order" }, timeout_ms: 0 }, ctx) as { content: { type: string; text: string }[] });
    expect(prefixOk.matched).toBe(true);

    const containsOk = parseJson(await waitFor.execute({ condition: { url_contains: "status=ok" }, timeout_ms: 0 }, ctx) as { content: { type: string; text: string }[] });
    expect(containsOk.matched).toBe(true);

    const textOk = parseJson(await waitFor.execute({ condition: { target: { selector: "#status" }, text: "저장 완료" }, timeout_ms: 0 }, ctx) as { content: { type: string; text: string }[] });
    expect(textOk.matched).toBe(true);

    const textContainsOk = parseJson(await waitFor.execute({ condition: { target: { selector: "#status" }, text_contains: "완료" }, timeout_ms: 0 }, ctx) as { content: { type: string; text: string }[] });
    expect(textContainsOk.matched).toBe(true);

    statusText = "갱신 중...";
    const textMiss = parseJson(await waitFor.execute({ condition: { target: { selector: "#status" }, text_contains: "저장 완료" }, timeout_ms: 0 }, ctx) as { content: { type: string; text: string }[] });
    expect(textMiss.matched).toBe(false);

    const mixed = await waitFor.execute({ condition: { url_prefix: "http://127.0.0.1", target: { selector: "#status" } }, timeout_ms: 0 }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(mixed.isError).toBe(true);
    expect(parseJson(mixed).error).toBe("browser_condition_invalid");
  });

  it("A1 + A3: merges iframe AX trees under their owners across origins, annotates interactive rows, and distinguishes >5 row candidates with row context", async () => {
    // 1. 8-row ambiguous table -> distinguishable: true with row context and verifiable refs
    const eightRows = Array.from({ length: 8 }, (_, idx) => ({
      role: "button",
      name: "승인",
      selector: "button.approve",
      visible: true,
      region: "승인 목록",
      row: `REQ-10${idx + 1} · 결제 승인`,
      backendNodeId: 500 + idx,
    }));
    const finalized = finalizeAmbiguousCandidates(eightRows, (_id, i) => `ref_c8_${i + 1}`, { totalMatches: 8 });
    expect(finalized.truncated).toBe(false);
    expect(finalized.distinguishable).toBe(true);
    expect(finalized.candidates[6]).toEqual({
      role: "button",
      name: "승인",
      selector: "button.approve",
      visible: true,
      region: "승인 목록",
      row: "REQ-107 · 결제 승인",
      ref: "ref_c8_7",
    });

    // 2. readPage stitches both iframe AX trees, and attaches row="..." in interactive mode
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Page.getFrameTree") {
        return {
          frameTree: {
            frame: { id: "main", url: "http://127.0.0.1:4123/v3-nested", securityOrigin: "http://127.0.0.1:4123" },
            childFrames: [
              { frame: { id: "child-same", url: "http://127.0.0.1:4123/embed", securityOrigin: "http://127.0.0.1:4123" } },
              { frame: { id: "child-xorigin", url: "https://external.example/ad", securityOrigin: "https://external.example" } },
            ],
          },
        };
      }
      if (method === "DOM.getFrameOwner" && params.frameId === "child-xorigin") return { backendNodeId: 78 };
      if (method === "DOM.getFrameOwner" && params.frameId === "child-same") {
        return { backendNodeId: 77 };
      }
      if (method === "Accessibility.getFullAXTree" && !params.frameId) {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "승인" }, childIds: ["2", "6", "7"] },
            { nodeId: "2", role: { value: "row" }, parentId: "1", childIds: ["3", "4", "5"] },
            { nodeId: "3", role: { value: "cell" }, name: { value: "REQ-107" }, parentId: "2" },
            { nodeId: "4", role: { value: "cell" }, name: { value: "결제 승인" }, parentId: "2" },
            { nodeId: "5", role: { value: "button" }, name: { value: "승인" }, parentId: "2", backendDOMNodeId: 107 },
            { nodeId: "6", role: { value: "Iframe" }, name: { value: "embed" }, parentId: "1", backendDOMNodeId: 77 },
            { nodeId: "7", role: { value: "Iframe" }, name: { value: "external" }, parentId: "1", backendDOMNodeId: 78 },
          ],
        };
      }
      if (method === "Accessibility.getFullAXTree" && params.frameId === "child-xorigin") {
        return { nodes: [
          { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
          { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "외부 확인" }, backendDOMNodeId: 902 },
        ] };
      }
      if (method === "Accessibility.getFullAXTree" && params.frameId === "child-same") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Embed" }, childIds: ["2"] },
            { nodeId: "2", role: { value: "button" }, name: { value: "프레임 제출" }, parentId: "1", backendDOMNodeId: 901 },
          ],
        };
      }
      return undefined;
    });
    const service = new BrowserService({
      desktop: desktop as unknown as DesktopEngine,
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      defaultProfile: { read: () => null, write: () => undefined },
      log: () => undefined,
    });
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { show: true });
      const page = await service.readPage(OBJECTIVE, { tabId: tab.id, filter: "interactive" });
      expect(page.text).toContain('- button "승인" [ref_');
      expect(page.text).toContain('row="REQ-107 · 결제 승인"');
      expect(page.text).toContain('- button "프레임 제출" [ref_');
      expect(page.text).toContain('- button "외부 확인" [ref_');
      expect(await service.targetRef(OBJECTIVE, { role: "button", name: "외부 확인" }, tab.id)).toBeTruthy();
    } finally {
      await service.dispose();
    }
  });

  it("F1: omits sideEffects (0 bytes) on clean actions and attaches openedTabIds, failedRequests, and consoleErrors when present", async () => {
    let nextSideEffects: Record<string, unknown> | undefined = undefined;
    const service = makeBaseService({
      targetRef: async () => "ref_btn",
      clickRef: async () => ({ dispatched: true, x: 10, y: 20, button: "left", clickCount: 1, ref: "ref_btn", hit: null, note: null }),
      formInput: async () => ({ result: "set" }),
      captureSideEffectBaseline: () => ({ tabIds: new Set(["tab-1"]), consoleErrors: 0, existingRequestIds: new Set(), existingFailedIds: new Set() }),
      collectSideEffects: async () => nextSideEffects,
    });
    const specs = createBrowserToolSpecs({ service: service as never, screenshots: {} as never });
    const act = specs.find((s) => s.id === "act")!;
    const formInput = specs.find((s) => s.id === "form_input")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    const cleanAct = parseJson(await act.execute({ action: "click", target: { selector: "#ok" } }, ctx) as { content: { type: string; text: string }[] });
    expect("sideEffects" in cleanAct).toBe(false);

    const cleanForm = parseJson(await formInput.execute({ ref: "ref_btn", value: "hello" }, ctx) as { content: { type: string; text: string }[] });
    expect("sideEffects" in cleanForm).toBe(false);

    nextSideEffects = {
      openedTabIds: ["tab-2"],
      failedRequests: [{ method: "POST", status: 500, path: "/api/fail-save", requestId: "req-9" }],
      consoleErrors: 1,
    };
    const dirtyAct = parseJson(await act.execute({ action: "click", target: { selector: "#fail" } }, ctx) as { content: { type: string; text: string }[] });
    expect(dirtyAct.sideEffects).toEqual(nextSideEffects);
  });

  it("compares one action by stable row name and never retries when the rows stop matching", async () => {
    const before = { document: 1, rows: [{ key: "Pro", values: ["10", null] }, { key: "Team", values: ["20", null] }], summary: [] };
    const after = { ...before, rows: [before.rows[1], { key: "Pro", values: ["15", null] }] };
    const evaluate = vi.fn().mockResolvedValueOnce({ value: before }).mockResolvedValueOnce({ value: after })
      .mockResolvedValueOnce({ value: before }).mockResolvedValueOnce({ value: { ...after, rows: [before.rows[1], { key: "New", values: ["25", null] }] } });
    const clickRef = vi.fn(async () => ({ dispatched: true }));
    const service = makeBaseService({ targetRef: async () => "ref_apply", clickRef, evaluate });
    const act = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find(s => s.id === "act")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;
    const compare = { scope: "#plans", rows: "tr", key: "th", fields: [".price", "input"] };
    const apply = async () => parseJson(await act.execute({ action: "click", target: { selector: "#apply" }, compare }, ctx) as { content: { type: string; text: string }[] });
    expect((await apply()).comparison).toEqual({ comparable: true, changes: [{ row: "Pro", field: ".price", before: "10", after: "15" }] });
    expect(await apply()).toMatchObject({ comparison: { comparable: false }, retryInput: false });
    expect(clickRef).toHaveBeenCalledTimes(2);
  });

  it("Fix #1, #2, #5, and C3 host: prefetches response bodies, reassigns currentTabId on close, skips rAF stall for in-view clickRef, and supports per-participant stop", async () => {
    let bodyReads = 0;
    let liveBodyEvicted = false;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Network.getResponseBody" && params.requestId === "req-500-unread") {
        throw new Error("Network.getResponseBody: No data found for resource with given identifier");
      }
      if (method === "Network.getResponseBody" && params.requestId === "req-500") {
        bodyReads += 1;
        if (liveBodyEvicted) throw new Error("No data found for resource with given identifier");
        return { body: '{"error":"save_failed"}', base64Encoded: false };
      }
      if (method === "DOM.resolveNode") return { object: { objectId: "obj-fast" } };
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("inView")) return { result: { value: { connected: true, scrolled: false, hasBox: true } } };
        if (fn.includes("elementFromPoint")) return { result: { value: { ok: true, x: 50, y: 60, disabled: false, hit: { tag: "button", id: "go", text: "Go", disabled: false, selector: "button#go" } } } };
      }
      return undefined;
    });
    const service = new BrowserService({
      desktop: desktop as unknown as DesktopEngine,
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "local" }),
      defaultProfile: { read: () => null, write: () => undefined },
      log: () => undefined,
      actorLabel: (id) => (id === "part-a" ? "실측 A" : id === "part-b" ? "실측 B" : ""),
    });
    try {
      const callerA = { participantId: "part-a", spaceId: "commodore:c1", ownerId: "obj-a" };
      const callerB = { participantId: "part-b", spaceId: "commodore:c1", ownerId: "obj-b" };
      const tab1 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tab2 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });

      // Fix #1: Network.loadingFinished prefetches 500 body before Chromium evicts it
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-500", loaderId: "L1", request: { method: "POST", url: "http://127.0.0.1/api/fail" }, type: "Fetch" }, sessionId: tab2.id ? `view-v3-2` : "" });
      desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-500", response: { status: 500, mimeType: "application/json" } }, sessionId: "view-v3-2" });
      desktop.emit({ method: "Network.loadingFinished", params: { requestId: "req-500", encodedDataLength: 24 }, sessionId: "view-v3-2" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      liveBodyEvicted = true;
      const body = await service.responseBody(OBJECTIVE, "req-500", tab2.id);
      expect(body).toEqual({ body: '{"error":"save_failed"}', base64: false, truncated: false });
      expect(bodyReads).toBe(1);

      // Fix #1 (unconsumed fetch stream): returns structured browser_response_body_unavailable instead of browser_tool_failed
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-500-unread", loaderId: "L1", request: { method: "POST", url: "http://127.0.0.1/api/unread" }, type: "Fetch" }, sessionId: "view-v3-2" });
      desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-500-unread", response: { status: 500, mimeType: "application/json" } }, sessionId: "view-v3-2" });
      await expect(service.responseBody(OBJECTIVE, "req-500-unread", tab2.id)).rejects.toMatchObject({
        code: "browser_response_body_unavailable",
      });

      // Fix #5: in-view clickRef skips stableBoxCenter (0 DOM.getBoxModel / rAF calls)
      // and pipelines [mouseMoved, mousePressed, mouseReleased] via a single dispatchMany batch.
      const opTab2 = (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(tab2.id)!;
      opTab2.refs.set("ref_fast", 42);
      desktop.cdpCalls.length = 0;
      desktop.dispatchBatches.length = 0;
      const clicked = await service.clickRef(OBJECTIVE, "ref_fast", {}, tab2.id);
      expect(clicked.dispatched).toBe(true);
      expect(desktop.cdpCalls.some((c) => c.method === "DOM.getBoxModel")).toBe(false);
      expect(desktop.dispatchBatches).toHaveLength(1);
      expect(desktop.dispatchBatches[0]!.map((c) => c.params.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);

      // Fix #2: closing callerA's current tab (tab2) reassigns currentTabId to remaining tab in same space (not null)
      expect(service.currentTabOf(OBJECTIVE, callerA.participantId)).toBe(tab2.id);
      await service.closeTab(OBJECTIVE, tab2.id);
      expect(service.currentTabOf(OBJECTIVE, callerA.participantId)).toBe(tab1.id);

      const tabB = await service.createTab(OBJECTIVE, null, "agent", { caller: callerB });

      // V1 + V2 host: B finishing a short click on tabB or tab1 preserves A's activeAction/actor on tab1,
      // and agentTabIds tracks actual active target tabs rather than idle currentTabs.
      let releaseWaitA!: () => void;
      const waitCallA = service.agentCall(OBJECTIVE, undefined, async (sig) => {
        const tokA = service.beginActiveAction(OBJECTIVE, callerA, "wait_for", tab1.id, "wait text");
        try {
          await new Promise<void>((resolve) => {
            releaseWaitA = resolve;
            sig.addEventListener("abort", () => resolve(), { once: true });
          });
        } finally {
          service.endActiveAction(OBJECTIVE, callerA, tokA);
        }
      }, callerA);
      await new Promise((resolve) => setTimeout(resolve, 10));

      // B performs a short click on tabB and finishes while A is still waiting on tab1.
      await service.agentCall(OBJECTIVE, undefined, async () => {
        const tokB = service.beginActiveAction(OBJECTIVE, callerB, "act", tabB.id, "click submit");
        const midState = service.state(OBJECTIVE);
        const midSpace = midState.spaces.find((s) => s.id === "commodore:c1")!;
        expect(midSpace.activeActions?.map((a) => `${a.participantId}:${a.tabId}`).sort()).toEqual([
          `part-a:${tab1.id}`,
          `part-b:${tabB.id}`,
        ]);
        expect([...midSpace.agentTabIds].sort()).toEqual([tab1.id, tabB.id].sort());
        service.endActiveAction(OBJECTIVE, callerB, tokB);
      }, callerB);

      const afterBEnd = service.state(OBJECTIVE);
      const spaceAfterBEnd = afterBEnd.spaces.find((s) => s.id === "commodore:c1")!;
      expect(spaceAfterBEnd.activeAction).toMatchObject({ tabId: tab1.id, tool: "wait_for", participantId: "part-a" });
      expect(spaceAfterBEnd.activeActions).toHaveLength(1);
      expect(spaceAfterBEnd.activeActions?.[0]).toMatchObject({ tabId: tab1.id, tool: "wait_for", participantId: "part-a" });
      expect(spaceAfterBEnd.agentTabIds).toEqual([tab1.id]);
      expect(afterBEnd.tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBe("part-a");
      expect(afterBEnd.tabs.find((t) => t.id === tabB.id)?.activeParticipantId).toBeUndefined();

      // B also performs a short click on the SAME tab (tab1) and finishes -> A's badge/action on tab1 survives.
      await service.agentCall(OBJECTIVE, undefined, async () => {
        const tokBSame = service.beginActiveAction(OBJECTIVE, callerB, "act", tab1.id, "click same");
        service.endActiveAction(OBJECTIVE, callerB, tokBSame);
      }, callerB);
      const afterBSameEnd = service.state(OBJECTIVE);
      const spaceAfterBSame = afterBSameEnd.spaces.find((s) => s.id === "commodore:c1")!;
      expect(spaceAfterBSame.activeAction).toMatchObject({ tabId: tab1.id, tool: "wait_for", participantId: "part-a" });
      expect(afterBSameEnd.tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBe("part-a");

      // Even before B's session ends, once A finishes its wait_for on tab1 (between calls),
      // last active participant is A on tab1 so B's idle tabB is NOT included in agentTabIds.
      releaseWaitA();
      await waitCallA;
      const betweenCallsWithIdleB = service.state(OBJECTIVE).spaces.find((s) => s.id === "commodore:c1")!;
      expect(betweenCallsWithIdleB.driving).toBe(true);
      expect(betweenCallsWithIdleB.activeAction).toBeNull();
      expect(betweenCallsWithIdleB.agentTabIds).toEqual([tab1.id]);

      service.endAgentSession(OBJECTIVE, "turn", callerB.participantId);
      const betweenCalls = service.state(OBJECTIVE).spaces.find((s) => s.id === "commodore:c1")!;
      expect(betweenCalls.driving).toBe(true);
      expect(betweenCalls.activeAction).toBeNull();
      expect(betweenCalls.agentTabIds).toEqual([tab1.id]);

      // Creating a replacement working tab retargets both live activeActions and between-call target away from the old tab.
      let tabA2Id = "";
      await service.agentCall(OBJECTIVE, undefined, async () => {
        const tokCreate = service.beginActiveAction(OBJECTIVE, callerA, "tabs_create", null, "tabs_create");
        try {
          const created = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
          tabA2Id = created.id;
          const duringCreate = service.state(OBJECTIVE).spaces.find((s) => s.id === "commodore:c1")!;
          expect(duringCreate.activeAction).toMatchObject({ tabId: tabA2Id, tool: "tabs_create", participantId: "part-a" });
          expect(duringCreate.agentTabIds).toEqual([tabA2Id]);
        } finally {
          service.endActiveAction(OBJECTIVE, callerA, tokCreate);
        }
      }, callerA);
      const afterCreateBetweenCalls = service.state(OBJECTIVE).spaces.find((s) => s.id === "commodore:c1")!;
      expect(afterCreateBetweenCalls.driving).toBe(true);
      expect(afterCreateBetweenCalls.activeAction).toBeNull();
      expect(afterCreateBetweenCalls.agentTabIds).toEqual([tabA2Id]);
      await service.closeTab(OBJECTIVE, tabA2Id);
      service.setCurrentTab(OBJECTIVE, callerA, tab1.id);
      service.endAgentSession(OBJECTIVE, "turn", callerA.participantId);

      // C3 host: parallel operators in same space -> activeParticipantId + activeOperators + individual stop
      let abortedA = false;
      let abortedB = false;
      let releaseB!: () => void;
      const callA = service.agentCall(OBJECTIVE, undefined, async (sig) => {
        service.beginActiveAction(OBJECTIVE, callerA, "act", tab1.id, "click A");
        await new Promise<void>((resolve) => { sig.addEventListener("abort", () => { abortedA = true; resolve(); }, { once: true }); });
      }, callerA);
      const callB = service.agentCall(OBJECTIVE, undefined, async (sig) => {
        service.beginActiveAction(OBJECTIVE, callerB, "act", tabB.id, "click B");
        await new Promise<void>((resolve) => {
          releaseB = resolve;
          sig.addEventListener("abort", () => { abortedB = true; resolve(); }, { once: true });
        });
      }, callerB);
      await new Promise((resolve) => setTimeout(resolve, 10));

      const beforeStop = service.state(OBJECTIVE);
      const spaceBefore = beforeStop.spaces.find((s) => s.id === "commodore:c1")!;
      expect(spaceBefore.activeOperators?.map((o) => o.participantId).sort()).toEqual(["part-a", "part-b"]);
      expect(beforeStop.tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBe("part-a");
      expect(beforeStop.tabs.find((t) => t.id === tabB.id)?.activeParticipantId).toBe("part-b");

      const serialABefore = service.interruptSerial(OBJECTIVE, "part-a");
      const serialBBefore = service.interruptSerial(OBJECTIVE, "part-b");
      service.setControl(OBJECTIVE, "commodore:c1", "stop", undefined, undefined, "part-a");
      await expect(callA).rejects.toThrow(/browser_call_interrupted/);

      expect(abortedA).toBe(true);
      expect(abortedB).toBe(false);
      expect(service.interruptSerial(OBJECTIVE, "part-a")).toBe(serialABefore + 1);
      expect(service.interruptSerial(OBJECTIVE, "part-b")).toBe(serialBBefore);

      const afterStop = service.state(OBJECTIVE);
      const spaceAfter = afterStop.spaces.find((s) => s.id === "commodore:c1")!;
      expect(spaceAfter.driving).toBe(true);
      expect(spaceAfter.activeOperators?.map((o) => o.participantId)).toEqual(["part-b"]);
      expect(afterStop.tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBeUndefined();
      expect(afterStop.tabs.find((t) => t.id === tab1.id)?.activeActor).toBeUndefined();
      expect(afterStop.tabs.find((t) => t.id === tabB.id)?.activeParticipantId).toBe("part-b");

      releaseB();
      await callB;
    } finally {
      await service.dispose();
    }
  });
});

describe("browser agent tools v4 (A1~A3, F1, fixes #1~#3, C1/C3)", () => {
  it("A1: wait_for network_url_contains/network_idle_ms, collectSideEffects 500ms + pendingRequests, errors_only, and responseBody race retry", async () => {
    let bodyAttempts = 0;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Network.getResponseBody" && params.requestId === "req-race") {
        bodyAttempts += 1;
        if (bodyAttempts < 2) throw new Error("Network.getResponseBody: No data found for resource with given identifier");
        return { body: JSON.stringify({ error: "slow_500_recovered" }), base64Encoded: false };
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const waitFor = specs.find((s) => s.id === "wait_for")!;
    const readNet = specs.find((s) => s.id === "read_network_requests")!;
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" };
    const ctx = { sessionLabel: OBJECTIVE, participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1", signal: new AbortController().signal } as never;
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller });
      const viewId = service.viewIdOfTab(OBJECTIVE, tab.id)!;

      // 0B clean sideEffects when nothing is pending
      const cleanBaseline = service.captureSideEffectBaseline(OBJECTIVE, caller.spaceId, tab.id);
      expect(await service.collectSideEffects(OBJECTIVE, caller.spaceId, tab.id, cleanBaseline)).toBeUndefined();

      // Slow 260ms 500 request caught by 500ms settle window
      const failBaseline = service.captureSideEffectBaseline(OBJECTIVE, caller.spaceId, tab.id);
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-slow-500", loaderId: "l1", type: "Fetch", request: { method: "POST", url: "http://127.0.0.1/api/slow-fail" } }, sessionId: viewId });
      setTimeout(() => {
        desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-slow-500", response: { status: 500, mimeType: "application/json" } }, sessionId: viewId });
        desktop.emit({ method: "Network.loadingFinished", params: { requestId: "req-slow-500", encodedDataLength: 32 }, sessionId: viewId });
      }, 220);
      const caught = await service.collectSideEffects(OBJECTIVE, caller.spaceId, tab.id, failBaseline);
      expect(caught?.failedRequests?.[0]?.requestId).toBe("req-slow-500");
      expect(caught?.failedRequests?.[0]?.status).toBe(500);

      // Pending request exceeding 500ms cap is surfaced in pendingRequests
      const pendBaseline = service.captureSideEffectBaseline(OBJECTIVE, caller.spaceId, tab.id);
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-very-slow", loaderId: "l1", type: "XHR", request: { method: "POST", url: "http://127.0.0.1/api/still-running" } }, sessionId: viewId });
      const pendingEffects = await service.collectSideEffects(OBJECTIVE, caller.spaceId, tab.id, pendBaseline);
      expect(pendingEffects?.pendingRequests).toEqual([{ method: "POST", path: "/api/still-running", requestId: "req-very-slow" }]);

      // wait_for(network_url_contains) catches in-flight request when it completes
      setTimeout(() => {
        desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-very-slow", response: { status: 200, mimeType: "application/json" } }, sessionId: viewId });
        desktop.emit({ method: "Network.loadingFinished", params: { requestId: "req-very-slow", encodedDataLength: 16 }, sessionId: viewId });
      }, 40);
      const waitRes = parseJson(await waitFor.execute({
        condition: { network_url_contains: "/api/still-running", status_min: 200, status_max: 299 },
        timeout_ms: 1000,
      }, ctx) as { content: { type: string; text: string }[] });
      expect(waitRes.matched).toBe(true);
      expect((waitRes.request as Record<string, unknown>).requestId).toBe("req-very-slow");

      // wait_for(network_idle_ms) resolves once all requests are finished
      const idleRes = parseJson(await waitFor.execute({ condition: { network_idle_ms: 40 }, timeout_ms: 1000 }, ctx) as { content: { type: string; text: string }[] });
      expect(idleRes.matched).toBe(true);
      expect(idleRes.pendingCount).toBe(0);

      // read_network_requests(errors_only: true) excludes 200 and keeps 500
      const errorsRes = await readNet.execute({ errors_only: true }, ctx) as { content: { type: string; text: string }[] };
      expect(errorsRes.content[0]!.text).toContain("req-slow-500");
      expect(errorsRes.content[0]!.text).not.toContain("req-very-slow");

      // wait_for(network_url_contains) matches non-sensitive query values and >512-char paths while returning sanitized URL and never matching redacted secrets
      const longSeg = `${"a".repeat(520)}/final-tail`;
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-search-q", loaderId: "l1", type: "Fetch", request: { method: "GET", url: `http://127.0.0.1/api/search/${longSeg}?q=widget&token=secret-wait-val` } }, sessionId: viewId });
      desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-search-q", response: { status: 200, mimeType: "application/json" } }, sessionId: viewId });
      desktop.emit({ method: "Network.loadingFinished", params: { requestId: "req-search-q", encodedDataLength: 16 }, sessionId: viewId });
      const waitQuery = parseJson(await waitFor.execute({ condition: { network_url_contains: "final-tail?q=widget" }, timeout_ms: 200 }, ctx) as { content: { type: string; text: string }[] });
      expect(waitQuery.matched).toBe(true);
      expect((waitQuery.request as Record<string, unknown>).requestId).toBe("req-search-q");
      expect(String((waitQuery.request as Record<string, unknown>).url)).not.toContain("secret-wait-val");
      expect(String((waitQuery.request as Record<string, unknown>).url)).not.toContain("widget");
      const waitSecretOracle = parseJson(await waitFor.execute({ condition: { network_url_contains: "secret-wait-val" }, timeout_ms: 60 }, ctx) as { content: { type: string; text: string }[] });
      expect(waitSecretOracle.matched).toBe(false);

      // responseBody recovers after transient No data found race
      desktop.emit({ method: "Network.requestWillBeSent", params: { requestId: "req-race", loaderId: "l1", type: "Fetch", request: { method: "POST", url: "http://127.0.0.1/api/race" } }, sessionId: viewId });
      desktop.emit({ method: "Network.responseReceived", params: { requestId: "req-race", response: { status: 500, mimeType: "application/json" } }, sessionId: viewId });
      const recovered = await service.responseBody(OBJECTIVE, "req-race", tab.id);
      expect(recovered.body).toContain("slow_500_recovered");
    } finally {
      await service.dispose();
    }
  });

  it("A2 + Fix #2: visibility pre-check before click/hover, act(hover/press/fill+submit_key), and computer(hover, ref)", async () => {
    const calls: string[] = [];
    let visible = false;
    const service = makeBaseService({
      targetRef: async () => "ref_target",
      elementState: async () => ({
        tag: "input", type: "text", editable: true, connected: true, visible, enabled: true, checked: null,
        value: "", text: "", attributes: {},
      }),
      clickRef: async () => { calls.push("clickRef"); return { dispatched: true, x: 1, y: 1, button: "left", clickCount: 1, ref: "ref_target", hit: null, note: null }; },
      hoverRef: async (_op: string, ref: string) => { calls.push(`hoverRef:${ref}`); return { dispatched: true, ref, method: "hover", x: 12, y: 34 }; },
      focusRef: async (_op: string, ref: string) => { calls.push(`focusRef:${ref}`); },
      formInput: async (_op: string, ref: string, value: unknown) => { calls.push(`formInput:${ref}:${String(value)}`); return { result: "set" }; },
      keyChord: async (_op: string, chord: string) => { calls.push(`keyChord:${chord}`); },
    });
    const specs = createBrowserToolSpecs({ service: service as never, screenshots: {} as never });
    const act = specs.find((s) => s.id === "act")!;
    const computer = specs.find((s) => s.id === "computer")!;
    const ctx = { sessionLabel: OBJECTIVE, signal: new AbortController().signal } as never;

    // Fix #2: hidden element fails with browser_ref_not_visible before clickRef/hoverRef
    const hiddenClick = await act.execute({ action: "click", target: { selector: "#hidden-btn" } }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(hiddenClick.isError).toBe(true);
    expect(parseJson(hiddenClick).error).toBe("browser_ref_not_visible");
    expect(calls).toEqual([]);

    visible = true;
    const hoverOk = parseJson(await act.execute({ action: "hover", target: { selector: "#row" } }, ctx) as { content: { type: string; text: string }[] });
    expect((hoverOk.input as Record<string, unknown>).method).toBe("hover");

    const fillSubmit = parseJson(await act.execute({ action: "fill", target: { selector: "#combo" }, value: "tag-a", submit_key: "Enter" }, ctx) as { content: { type: string; text: string }[] });
    expect((fillSubmit.input as Record<string, unknown>).submittedWith).toBe("Enter");

    const pressOk = parseJson(await act.execute({ action: "press", target: { selector: "#combo" }, value: "Escape" }, ctx) as { content: { type: string; text: string }[] });
    expect((pressOk.input as Record<string, unknown>).method).toBe("press");

    const compHover = await computer.execute({ action: "hover", ref: "ref_target" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(compHover.isError).toBe(false);
    expect(compHover.content[0]!.text).toContain("ref=ref_target");

    const compBoth = await computer.execute({ action: "hover", ref: "ref_target", coordinate: [10, 20] }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(compBoth.isError).toBe(true);
    expect(parseJson(compBoth).error).toBe("browser_hover_target_ambiguous");

    expect(calls).toEqual(["hoverRef:ref_target", "formInput:ref_target:tag-a", "keyChord:Enter", "focusRef:ref_target", "keyChord:Escape", "hoverRef:ref_target"]);
  });

  it("A3: readPage(interactive) exposes cross-origin iframe metadata, role=alert text, and expanded=false", async () => {
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Page.getFrameTree") {
        return {
          frameTree: {
            frame: { id: "main", url: "http://127.0.0.1:4100/checkout" },
            childFrames: [{ frame: { id: "xo", url: "http://127.0.0.1:4101/3ds" } }],
          },
        };
      }
      if (method === "DOM.getFrameOwner" && params.frameId === "xo") return { backendNodeId: 901 };
      if (method === "DOM.getBoxModel" && params.backendNodeId === 901) return { model: { border: [35, 257, 519, 257, 519, 471, 35, 471] } };
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Checkout" }, childIds: ["2", "3", "4"] },
            { nodeId: "2", parentId: "1", role: { value: "Iframe" }, name: { value: "외부 결제 승인 프레임" }, backendDOMNodeId: 901 },
            { nodeId: "3", parentId: "1", role: { value: "button" }, name: { value: "상세 펼치기" }, backendDOMNodeId: 902, properties: [{ name: "expanded", value: { value: false } }] },
            { nodeId: "4", parentId: "1", role: { value: "alert" }, name: { value: "" }, childIds: ["5"] },
            { nodeId: "5", parentId: "4", role: { value: "StaticText" }, name: { value: "카드 번호를 입력하세요" } },
          ],
        };
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller: { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" } });
      const page = await service.readPage(OBJECTIVE, { tabId: tab.id, filter: "interactive" });
      expect(page.text).toContain('[cross-origin origin="http://127.0.0.1:4101" rect=35,257,484x214; use coordinate click/type via computer or handoff for user input]');
      expect(page.text).toContain("expanded=false");
      expect(page.text).toContain('- alert "카드 번호를 입력하세요"');
    } finally {
      await service.dispose();
    }
  });

  it("formErrors: collects validity and aria-invalid within scope without leaking values or error text, and truncates at cap", async () => {
    const scope = { nodeType: 1, tagName: "FORM", parentNode: null, isConnected: true };
    const mkAttr = (a: Record<string, string>) => (k: string) => (k in a ? a[k]! : null);
    const labelWithNoise = {
      nodeType: 1, tagName: "LABEL", getAttribute: mkAttr({}),
      firstChild: {
        nodeType: 3, nodeValue: "Email",
        nextSibling: {
          nodeType: 1, tagName: "SPAN", getAttribute: mkAttr({ role: "alert" }), firstChild: { nodeType: 3, nodeValue: "secret alert msg", nextSibling: null },
          nextSibling: {
            nodeType: 1, tagName: "SPAN", id: "err-email", getAttribute: mkAttr({}), firstChild: { nodeType: 3, nodeValue: "secret describedby msg", nextSibling: null },
            nextSibling: {
              nodeType: 1, tagName: "SPAN", hidden: true, getAttribute: mkAttr({}), firstChild: { nodeType: 3, nodeValue: "hidden secret", nextSibling: null },
              nextSibling: { nodeType: 1, tagName: "DIV", isContentEditable: true, getAttribute: mkAttr({}), firstChild: { nodeType: 3, nodeValue: "editable secret", nextSibling: null }, nextSibling: null },
            },
          },
        },
      },
    };
    const field = (p: Record<string, unknown>, attrs: Record<string, string> = {}) => ({ nodeType: 1, tagName: "INPUT", isConnected: true, parentNode: scope, getAttribute: mkAttr(attrs), matches: () => false, closest: () => null, checkVisibility: () => true, ...p });
    let list: Record<string, unknown>[] = [
      field({ type: "email", value: "bad@secret.test", validationMessage: "Secret msg", willValidate: true, validity: { valid: false, typeMismatch: true }, labels: [labelWithNoise] }, { "aria-errormessage": "err-email" }),
      field({ type: "password", value: "hunter2-secret", willValidate: true, validity: { valid: false, customError: true } }, { "aria-label": "Invalid: hunter2-secret", name: "password" }),
      field({ tagName: "DIV" }, { role: "combobox", "aria-label": "Plan", "aria-invalid": "true" }),
      field({ type: "text", value: "ok", willValidate: true, validity: { valid: true } }, { "aria-label": "Valid", "aria-invalid": "false" }),
      field({ type: "hidden", value: "tok-secret" }, { name: "csrf", "aria-invalid": "true" }),
      field({ parentNode: null, willValidate: true, validity: { valid: false, valueMissing: true } }, { "aria-label": "Outside" }),
    ];
    const doc = { querySelectorAll: (sel: string) => (sel === "*" ? [] : list), getElementById: () => null };
    const win = { top: null as unknown, document: doc, getComputedStyle: () => ({ display: "block", visibility: "visible" }) };
    win.top = win;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode" && params.backendNodeId === 777) return { object: { objectId: "obj-scope" } };
      if (method === "Runtime.evaluate") return { result: { value: new Function("window", "document", `return (${String(params.expression)});`)(win, doc) } };
      if (method === "Runtime.callFunctionOn" && params.objectId === "obj-scope") {
        const fn = new Function("window", "document", `return (${String(params.functionDeclaration)});`)(win, doc) as (...a: unknown[]) => unknown;
        return { result: { value: fn.apply(scope, ((params.arguments as { value: unknown }[]) ?? []).map((a) => a.value)) } };
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true, availability: () => ({ available: true, reason: null, host: "manager" }), log: () => {},
      desktop: desktop as unknown as DesktopEngine, defaultProfile: { read: () => null, write: () => {} },
    });
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller: { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" } });
      (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!.refs.set("ref_scope", 777);
      const scoped = await service.formErrors(OBJECTIVE, { ref: "ref_scope" }, tab.id);
      expect(scoped).toEqual({ errors: [{ label: "Email", reason: "typeMismatch" }, { label: "password", reason: "customError" }, { label: "Plan", reason: "aria-invalid" }] });
      expect(JSON.stringify(scoped)).not.toMatch(/secret|Outside/i);
      const unscoped = await service.formErrors(OBJECTIVE, undefined, tab.id);
      expect(unscoped.errors.map((e) => e.label)).toEqual(["Email", "password", "Plan", "Outside"]);
      expect(unscoped.truncated).toBeUndefined();
      list = Array.from({ length: 25 }, (_, i) => field({ willValidate: true, validity: { valid: false, valueMissing: true } }, { "aria-label": `F${i}` }));
      const capped = await service.formErrors(OBJECTIVE, undefined, tab.id);
      expect(capped.errors).toHaveLength(20);
      expect(capped.truncated).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it("F1 + Fix #1: form_input rejects file inputs/exceptions and act(upload) enforces realpath root containment and symlink escape rejection", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-upload-test-"));
    const allowedDir = path.join(tmpRoot, "theater");
    const outsideDir = path.join(tmpRoot, "outside");
    fs.mkdirSync(allowedDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const allowedFile = path.join(allowedDir, "receipt.txt");
    const outsideFile = path.join(outsideDir, "secret.txt");
    const symlinkEscape = path.join(allowedDir, "escape.txt");
    fs.writeFileSync(allowedFile, "ok-receipt");
    fs.writeFileSync(outsideFile, "top-secret");
    fs.symlinkSync(outsideFile, symlinkEscape);

    const setFileInputCalls: { backendNodeId: number; files: string[] }[] = [];
    const releasedObjects: string[] = [];
    let liveObjectSeq = 0;
    const liveObjects = new Set<string>();
    let inputMultiple = false;
    let simulatedFileCount: number | null = null;
    let afterCalls = 0;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode") {
        const objectId = `obj-file-${++liveObjectSeq}`;
        liveObjects.add(objectId);
        return { object: { objectId } };
      }
      if (method === "Runtime.releaseObject") {
        const objectId = String(params.objectId ?? "");
        liveObjects.delete(objectId);
        releasedObjects.push(objectId);
        return {};
      }
      if (method === "DOM.setFileInputFiles") {
        setFileInputCalls.push({ backendNodeId: Number(params.backendNodeId), files: (params.files as string[]) ?? [] });
        return {};
      }
      if (method === "Runtime.callFunctionOn") {
        const objectId = String(params.objectId ?? "");
        if (!liveObjects.has(objectId)) {
          throw new Error(`CDP object already released: ${objectId}`);
        }
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("file input cannot be set")) return { result: { value: { status: 'file input cannot be set with form_input; use act(action: "upload")', invalid: true } } };
        if (fn.includes("isFileInput")) return { result: { value: { connected: true, isFileInput: true, multiple: inputMultiple, disabled: false } } };
        if (fn.includes("this.files ? this.files.length")) {
          afterCalls += 1;
          return { result: { value: { count: simulatedFileCount ?? (setFileInputCalls.at(-1)?.files.length ?? 0) } } };
        }
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
      allowedUploadRoots: () => [allowedDir],
    });
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" };
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller });
      (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> }).objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!.refs.set("ref_file", 505);

      // Fix #1: form_input rejects <input type="file">
      await expect(service.formInput(OBJECTIVE, "ref_file", allowedFile, tab.id)).rejects.toMatchObject({ code: "browser_control_invalid" });
      expect(liveObjects.size).toBe(0);

      // F1: allowed file succeeds and reads live count before releasing objectId
      simulatedFileCount = 3;
      const ok = await service.uploadFiles(OBJECTIVE, caller, "ref_file", [allowedFile], tab.id);
      expect(ok.count).toBe(3);
      expect(afterCalls).toBe(1);
      expect(ok.files).toEqual(["receipt.txt"]);
      expect(setFileInputCalls).toHaveLength(1);
      expect(setFileInputCalls[0]!.files).toEqual([fs.realpathSync(allowedFile)]);
      expect(liveObjects.size).toBe(0);
      simulatedFileCount = null;

      // F1: outside file & symlink escape are denied fail-closed
      await expect(service.uploadFiles(OBJECTIVE, caller, "ref_file", [outsideFile], tab.id)).rejects.toMatchObject({ code: "browser_upload_path_denied" });
      await expect(service.uploadFiles(OBJECTIVE, caller, "ref_file", [symlinkEscape], tab.id)).rejects.toMatchObject({ code: "browser_upload_path_denied" });
      await expect(service.uploadFiles(OBJECTIVE, caller, "ref_file", [path.join(allowedDir, "missing.txt")], tab.id)).rejects.toMatchObject({ code: "browser_upload_invalid" });

      // F1: multiple files rejected when input does not have multiple, and objectId is still released
      const releasedBeforeFailure = releasedObjects.length;
      await expect(service.uploadFiles(OBJECTIVE, caller, "ref_file", [allowedFile, allowedFile], tab.id)).rejects.toMatchObject({ code: "browser_upload_invalid" });
      expect(releasedObjects.length).toBe(releasedBeforeFailure + 1);
      expect(liveObjects.size).toBe(0);
      inputMultiple = true;
      const multiOk = await service.uploadFiles(OBJECTIVE, caller, "ref_file", [allowedFile, allowedFile], tab.id);
      expect(multiOk.count).toBe(2);
      expect(liveObjects.size).toBe(0);
    } finally {
      await service.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("Fix #3: DesktopEngine supports window.prompt() with defaultPrompt and accept_dialog forwards prompt_text", async () => {
    const snapshots: unknown[] = [];
    const engine = new DesktopEngine({ publish: (snap) => snapshots.push(snap), log: () => {} });
    engine.subscriberOpened("manager");
    engine.setHost("manager");
    const { browserContextId } = await engine.send<{ browserContextId: string }>("Target.createBrowserContext", {});
    const createPromise = engine.send<{ targetId: string }>("Target.createTarget", { browserContextId, url: "http://127.0.0.1/prompt" });
    const viewId = engine.snapshot().views[0]!.id;
    engine.relay("manager", { attached: [viewId] });
    await createPromise;

    engine.relay("manager", {
      events: [{ viewId, method: "Page.javascriptDialogOpening", params: { type: "prompt", message: "Enter code", defaultPrompt: "1234", url: "http://127.0.0.1/prompt" } }],
    });
    const dialog = engine.viewDialog(viewId);
    expect(dialog?.type).toBe("prompt");
    expect(dialog?.defaultPrompt).toBe("1234");

    const answerPromise = engine.send("Page.handleJavaScriptDialog", { accept: true, dialogId: dialog!.id, promptText: "9999" }, viewId);
    const cmd = engine.snapshot().commands.find((c) => c.method === "Page.handleJavaScriptDialog");
    expect(cmd?.params).toEqual({ accept: true, promptText: "9999" });
    engine.relay("manager", { results: [{ id: cmd!.id, result: {} }] });
    await answerPromise;
    await engine.close();
  });

  it("reports a field change only to the requester after an actual return, distinguishes unknown from omitted ref, and tracks unlabeled targets", async () => {
    let stallComparison = false;
    let resolvedLabel: string | null = "처리 등급";
    let comparisonResult: "changed" | "unchanged" | "unknown" = "changed";
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Accessibility.getFullAXTree") return { nodes: [
        { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2"] },
        { nodeId: "2", role: { value: "combobox" }, name: { value: "처리 등급" }, backendDOMNodeId: 42 },
      ] };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "DOM.resolveNode" && params.executionContextId === 7 && params.backendNodeId === 42) return { object: { objectId: "field" } };
      if (method === "Runtime.callFunctionOn" && params.objectId === "field") return { result: { objectId: "comparison" } };
      if (method === "Runtime.callFunctionOn" && params.objectId === "comparison") {
        if (!String(params.functionDeclaration).includes("compare")) return { result: { value: resolvedLabel } };
        if (stallComparison) return new Promise(() => {});
        return { result: { value: comparisonResult } };
      }
    });
    const service = new BrowserService({
      enabled: () => true, availability: () => ({ available: true, reason: null, host: "manager" }),
      desktop: desktop as unknown as DesktopEngine, log: () => {}, defaultProfile: { read: () => null, write: () => {} },
    });
    const caller = { participantId: "requester", spaceId: "commodore:c1", ownerId: "op-a" };
    const signal = new AbortController().signal;
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller });
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", url: "https://example.com" } } });
      const observeRef = async () => (await service.readPage(OBJECTIVE, { tabId: tab.id })).text.match(/ref_\w+/)![0];
      const ref = await observeRef();
      const handoff = createBrowserToolSpecs({ service, screenshots: {} as never }).find(s => s.id === "handoff")!;
      const request = (extra: Record<string, unknown> = { ref }) =>
        handoff.execute({ action: "request", reason: "선택해 주세요", timeout_ms: 0, ...extra }, { ...caller, signal, sessionLabel: OBJECTIVE } as never);
      const timedOut = parseJson(await request() as { content: { type: string; text: string }[] });
      expect(timedOut).toMatchObject({ returned: false, outcome: null });
      expect(timedOut).not.toHaveProperty("targetChange");
      expect(service.state(OBJECTIVE).spaces.find(s => s.id === caller.spaceId)?.attention?.reason).toBe("처리 등급: 선택해 주세요");
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      const wait = (participantId = caller.participantId) => service.handoff(OBJECTIVE, { ...caller, participantId }, { action: "wait" }, signal);
      expect(await wait("other")).not.toHaveProperty("targetChange");
      expect(await wait()).toMatchObject({ returned: true, outcome: "completed", targetChange: "changed" });
      expect(await wait()).not.toHaveProperty("targetChange");

      // C3/B4: duplicate or missing label (label: null) still tracks change without prefixing an ambiguous label (fresh ref after return).
      resolvedLabel = null;
      comparisonResult = "unchanged";
      const freshRef1 = await observeRef();
      await request({ ref: freshRef1 });
      expect(service.state(OBJECTIVE).spaces.find(s => s.id === caller.spaceId)?.attention?.reason).toBe("선택해 주세요");
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      expect(await wait()).toMatchObject({ returned: true, outcome: "completed", targetChange: "unchanged" });

      // C3: ref passed with kind: "login" or stale ref reports targetChange: "unknown" without reading values.
      resolvedLabel = "처리 등급";
      await request({ ref, kind: "login" });
      expect(service.state(OBJECTIVE).spaces.find(s => s.id === caller.spaceId)?.attention?.reason).toBe("선택해 주세요");
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      expect(await wait()).toMatchObject({ returned: true, outcome: "completed", targetChange: "unknown" });

      await request({ ref: "ref_missing" });
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      expect(await wait()).toMatchObject({ returned: true, outcome: "completed", targetChange: "unknown" });

      // Omitting ref keeps targetChange omitted.
      await request({});
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      expect(await wait()).not.toHaveProperty("targetChange");

      await request({ ref: await observeRef() });
      service.setControl(OBJECTIVE, caller.spaceId, "stop");
      expect(await wait()).not.toHaveProperty("targetChange");

      // 반환 직후 렌더러가 응답하지 않아도 참가자 중단은 비교 결과를 기다리지 않는다.
      stallComparison = true;
      await request({ ref: await observeRef() });
      service.setControl(OBJECTIVE, caller.spaceId, "return");
      const pending = service.agentCall(OBJECTIVE, signal, inner => service.handoff(OBJECTIVE, caller, { action: "wait" }, inner), caller);
      expect(service.interrupt(OBJECTIVE, caller.participantId)).toBe(1);
      await expect(Promise.race([pending, new Promise(resolve => setImmediate(() => resolve("still pending")))])).rejects.toThrow("browser_call_interrupted");
    } finally { await service.dispose(); }
  });

  it("C1 + C3: chatPreviews retains handoff card with expiresAt/reason while excluding ordinary takeover, and clears idle tab activeActor", async () => {
    const desktop = createV3StubDesktop();
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
      objectiveCommodore: () => "c1",
      actorLabel: (id) => (id === "part-a" ? "목표 알파" : id),
    });
    const callerA = { participantId: "part-a", spaceId: "commodore:c1", ownerId: "op-a" };
    try {
      const tab1 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tab2 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });

      // C3: beginActiveAction sets badge on tab1; moving to tab2 clears tab1; endActiveAction clears tab2
      const tok1 = service.beginActiveAction(OBJECTIVE, callerA, "act", tab1.id, "click 1");
      expect(service.state(OBJECTIVE).tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBe("part-a");
      const tok2 = service.beginActiveAction(OBJECTIVE, callerA, "act", tab2.id, "click 2");
      expect(service.state(OBJECTIVE).tabs.find((t) => t.id === tab1.id)?.activeParticipantId).toBeUndefined();
      expect(service.state(OBJECTIVE).tabs.find((t) => t.id === tab2.id)?.activeParticipantId).toBe("part-a");
      service.endActiveAction(OBJECTIVE, callerA, tok2);
      expect(service.state(OBJECTIVE).tabs.find((t) => t.id === tab2.id)?.activeParticipantId).toBeUndefined();
      expect(tok1).toBeGreaterThan(0);

      // C1: handoff(request) keeps chatPreview with action="handoff", handoffExpiresAt, handoffReason
      const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
      const handoffTool = specs.find((s) => s.id === "handoff")!;
      const ac = new AbortController();
      const handoffCtx = { sessionLabel: OBJECTIVE, participantId: callerA.participantId, spaceId: callerA.spaceId, ownerId: callerA.ownerId, signal: ac.signal } as never;
      const handoffPromise = handoffTool.execute({ action: "request", reason: "2단계 인증 입력", timeout_ms: 60_000 }, handoffCtx);
      const duringHandoff = service.chatPreviews();
      expect(duringHandoff).toHaveLength(1);
      expect(duringHandoff[0]).toMatchObject({
        participantId: "part-a",
        tabId: tab2.id,
        action: "handoff",
        handoffReason: "2단계 인증 입력",
      });
      expect(typeof duringHandoff[0]!.handoffExpiresAt).toBe("number");

      // Return control, then ordinary person takeover (no attention) excludes preview
      service.setControl(OBJECTIVE, "commodore:c1", "return", undefined, "completed");
      await handoffPromise;
      service.setControl(OBJECTIVE, "commodore:c1", "take");
      expect(service.chatPreviews()).toHaveLength(0);
    } finally {
      await service.dispose();
    }
  });

  it("F1: resolveBrowserAllowedUploadRoots restores bound Theater root via board.theaterId after Console restart and stays fail-closed when deleting", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-upload-roots-"));
    const theaterDir = path.join(tmpRoot, "theater-a");
    const boardBase = path.join(tmpRoot, "objectives");
    const sharedDir = path.join(boardBase, "obj-1", "shared");
    fs.mkdirSync(theaterDir, { recursive: true });
    fs.mkdirSync(sharedDir, { recursive: true });
    try {
      // Simulate Console restart: objectiveRecordFromDocument overwrites record.theaterId with workspaceHash(cwd),
      // while boardFromDocument preserves placementTheaterId on board.theaterId.
      const caller = { ownerId: "obj-1", participantId: "member-1", spaceId: "commodore:c1" };
      const roots = resolveBrowserAllowedUploadRoots(caller, {
        objectiveRecord: (id) => (id === "obj-1" ? { id: "obj-1", commodoreId: "c1", theaterId: "cwd-hash-unregistered" } : undefined),
        findBoard: () => ({ id: "obj-1", commodoreId: "c1", theaterId: "registered-theater-1" }),
        isDeletingCommodore: () => false,
        theaterPath: (cid, tid) => (cid === "c1" && tid === "registered-theater-1" ? theaterDir : null),
        theaterSummaries: () => [{ theaterId: "registered-theater-1" }],
        boardDirectory: () => boardBase,
      });
      expect(roots).toEqual([theaterDir, sharedDir]);

      // Fail-closed when commodore is being deleted
      const denied = resolveBrowserAllowedUploadRoots(caller, {
        objectiveRecord: () => ({ id: "obj-1", commodoreId: "c1", theaterId: "registered-theater-1" }),
        findBoard: () => ({ id: "obj-1", commodoreId: "c1", theaterId: "registered-theater-1" }),
        isDeletingCommodore: () => true,
        theaterPath: () => theaterDir,
        theaterSummaries: () => [{ theaterId: "registered-theater-1" }],
        boardDirectory: () => boardBase,
      });
      expect(denied).toEqual([]);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("V1(3) fitScale < 1 and visualViewport.scale != 1: scales CDP Input.dispatchMouseEvent by fitScale only, preserves offset subtraction across mobile auto-zoom and pinch-zoom, and keeps ControlGuard pointer inside emulated frame", async () => {
    let paneSize = { width: 323, height: 668, scale: 2 };
    let currentRect = { left: 35, top: 521, width: 160, height: 32, right: 195, bottom: 553 };
    let currentVv = { offsetLeft: 0, offsetTop: 131.5, scale: 1, width: 375, height: 812 };
    let forceHoverScroll = false;
    const makeFakeDom = () => {
      const fakeBtn: Record<string, unknown> = {
        nodeType: 1,
        tagName: "BUTTON",
        id: "prompt-btn",
        innerText: "실행",
        disabled: false,
        isConnected: true,
        classList: [],
        getBoundingClientRect: () => currentRect,
        getAttribute: () => null,
        closest: () => null,
        contains: (other: unknown) => other === fakeBtn,
        scrollIntoView: () => {},
        getRootNode: () => fakeDoc,
      };
      const fakeDoc: Record<string, unknown> = {
        elementFromPoint: (x: number, y: number) => (
          x >= currentRect.left && x <= currentRect.right && y >= currentRect.top && y <= currentRect.bottom ? fakeBtn : null
        ),
        defaultView: null as unknown,
      };
      const fakeWin: Record<string, unknown> = {
        innerWidth: currentVv.width,
        innerHeight: currentVv.height,
        visualViewport: currentVv,
        getComputedStyle: () => ({ display: "block", visibility: "visible" }),
      };
      fakeWin.top = fakeWin;
      fakeDoc.defaultView = fakeWin;
      fakeBtn.ownerDocument = fakeDoc;
      return { fakeBtn, fakeDoc, fakeWin };
    };
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode") return { object: { objectId: "obj-btn" } };
      if (method === "DOM.describeNode") return { node: { backendNodeId: 701 } };
      if (method === "DOM.getBoxModel") {
        const { left, top, right, bottom } = currentRect;
        return { model: { content: [left, top, right, top, right, bottom, left, bottom] } };
      }
      if (method === "Runtime.evaluate") {
        const expr = String(params.expression ?? "");
        if (expr.includes("elementFromPoint")) {
          const { fakeBtn, fakeDoc, fakeWin } = makeFakeDom();
          const evaluated = new Function("window", "document", `return (${expr});`)(fakeWin, fakeDoc);
          if (params.returnByValue === false) {
            return { result: evaluated === fakeBtn ? { objectId: "obj-btn" } : {} };
          }
          return { result: { value: evaluated } };
        }
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("isConnected") && fn.includes("hasBox")) {
          return { result: { value: { connected: true, scrolled: false, hasBox: true } } };
        }
        if (fn.includes("__reactFiber$")) {
          return { result: { value: { selector: "button#prompt-btn", tag: "button", id: "prompt-btn", classes: [], text: "실행", role: null, box: { x: Math.round(currentRect.left), y: Math.round(currentRect.top), width: Math.round(currentRect.width), height: Math.round(currentRect.height) }, component: null, source: null, styles: {} } } };
        }
        if (fn.includes("elementFromPoint") || fn.includes("visualViewport")) {
          const { fakeBtn, fakeDoc, fakeWin } = makeFakeDom();
          if (forceHoverScroll && fn.includes("scrollIntoView")) {
            fakeBtn.scrollIntoView = () => {};
          }
          const compiled = new Function("window", "document", `return (${fn}).call(this);`);
          const value = compiled.call(fakeBtn, fakeWin, fakeDoc) as Record<string, unknown> | null;
          if (forceHoverScroll && value && "scrolled" in value) {
            return { result: { value: { ...value, scrolled: true } } };
          }
          return { result: { value } };
        }
      }
      return undefined;
    });
    desktop.viewSize = () => paneSize;

    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" };
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      const viewId = (desktop.cdpCalls.find((c) => c.method === "Target.attachToTarget")?.params.targetId as string) ?? "view-v3-1";
      await service.setViewport(OBJECTIVE, { preset: "mobile", width: 375, height: 812 }, "agent", caller.spaceId);

      const fitScale1 = 668 / 812;
      const metricsCall = [...desktop.cdpCalls].reverse().find((c) => c.method === "Emulation.setDeviceMetricsOverride");
      expect(metricsCall?.params).toMatchObject({ width: 375, height: 812, mobile: true });
      expect(Number(metricsCall?.params.scale)).toBeCloseTo(fitScale1, 5);

      // Register ref and invoke clickRef under fitScale < 1 + visualViewport.offsetTop = 131.5
      (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> })
        .objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!.refs.set("ref_prompt", 701);
      desktop.dispatchBatches.length = 0;
      const clicked = await service.clickRef(OBJECTIVE, "ref_prompt", {}, tab.id);

      // Visual-viewport CSS center is (115, 537 - 131.5 = 405.5 -> rounded 406)
      expect(clicked.x).toBe(115);
      expect(clicked.y).toBe(406);
      // ControlGuard pointer stays in unscaled visual-viewport CSS coords so ControlGuard multiplies by emulatedFrame.scale once
      const spaceAfterClick = service.state(OBJECTIVE).spaces.find((s) => s.id === caller.spaceId)!;
      expect(spaceAfterClick.pointer).toMatchObject({ x: 115, y: 406, kind: "click" });
      // CDP Input.dispatchMouseEvent coordinates are scaled by fitScale1
      const cdpMouse = desktop.dispatchBatches.at(-1)!.filter((c) => c.method === "Input.dispatchMouseEvent");
      expect(cdpMouse).toHaveLength(3);
      for (const ev of cdpMouse) {
        expect(Number(ev.params.x)).toBeCloseTo(115 * fitScale1, 1);
        expect(Number(ev.params.y)).toBeCloseTo(405.5 * fitScale1, 1);
      }

      // tapRef / tapAt dispatch Input.dispatchTouchEvent (touchStart -> touchEnd) scaled by fitScale1
      desktop.dispatchBatches.length = 0;
      const tapped = await service.tapRef(OBJECTIVE, "ref_prompt", {}, tab.id);
      expect(tapped).toMatchObject({ dispatched: true, x: 115, y: 406, ref: "ref_prompt" });
      const cdpTouch = desktop.dispatchBatches.at(-1)!.filter((c) => c.method === "Input.dispatchTouchEvent");
      expect(cdpTouch).toHaveLength(2);
      expect(cdpTouch[0]?.params.type).toBe("touchStart");
      const startPt = (cdpTouch[0]?.params.touchPoints as { x: number; y: number }[])[0];
      expect(Number(startPt?.x)).toBeCloseTo(115 * fitScale1, 1);
      expect(Number(startPt?.y)).toBeCloseTo(405.5 * fitScale1, 1);
      expect(cdpTouch[1]?.params).toMatchObject({ type: "touchEnd", touchPoints: [] });

      desktop.dispatchBatches.length = 0;
      const tappedAt = await service.tapAt(OBJECTIVE, 115, 405.5, {}, tab.id);
      expect(tappedAt).toMatchObject({ dispatched: true, x: 115, y: 406, ref: null });
      expect(desktop.dispatchBatches.at(-1)!.map((c) => `${c.method}:${c.params.type}`)).toEqual([
        "Input.dispatchTouchEvent:touchStart",
        "Input.dispatchTouchEvent:touchEnd",
      ]);

      // Mobile auto-zoom without viewport meta (980px layout scaled to 375px -> vv.scale = 375/980 ≈ 0.3827):
      // CDP clickRef/hoverRef/clickAt must NOT multiply or divide by visualViewport.scale, while ControlGuard pointer stays inside 375x812.
      const autoScale = 375 / 980;
      currentRect = { left: 320, top: 420, width: 340, height: 96, right: 660, bottom: 516 };
      currentVv = { offsetLeft: 0, offsetTop: 0, scale: autoScale, width: 980, height: 2122 };
      desktop.dispatchBatches.length = 0;
      const autoClicked = await service.clickRef(OBJECTIVE, "ref_prompt", {}, tab.id);
      expect(autoClicked.x).toBe(490);
      expect(autoClicked.y).toBe(468);
      const autoSpace = service.state(OBJECTIVE).spaces.find((s) => s.id === caller.spaceId)!;
      expect(autoSpace.pointer).toMatchObject({ x: Math.round(490 * autoScale), y: Math.round(468 * autoScale), kind: "click" });
      const autoCdp = desktop.dispatchBatches.at(-1)!.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
      expect(Number(autoCdp?.params.x)).toBeCloseTo(490 * fitScale1, 1);
      expect(Number(autoCdp?.params.y)).toBeCloseTo(468 * fitScale1, 1);
      const autoAt = await service.clickAt(OBJECTIVE, 490, 468, {}, tab.id);
      expect(autoAt.hit).toMatchObject({ id: "prompt-btn", disabled: false });
      // Default inspectAt (annotation overlay) keeps frame-to-layout division by visualViewport.scale.
      const autoInspect = await service.inspectAt(OBJECTIVE, Math.round(490 * autoScale), Math.round(468 * autoScale), tab.id);
      expect(autoInspect).toMatchObject({ id: "prompt-btn" });

      // Pinch-zoom (vv.scale = 2.0) with panned visualViewport offset (40, 60):
      // both clickRef and scrolled hoverRef subtract visualViewport offset without multiplying by vv.scale.
      currentRect = { left: 77.5, top: 100, width: 220, height: 56, right: 297.5, bottom: 156 };
      currentVv = { offsetLeft: 40, offsetTop: 60, scale: 2, width: 187.5, height: 406 };
      desktop.dispatchBatches.length = 0;
      const pinchClicked = await service.clickRef(OBJECTIVE, "ref_prompt", {}, tab.id);
      expect(pinchClicked.x).toBe(148);
      expect(pinchClicked.y).toBe(68);
      const pinchCdp = desktop.dispatchBatches.at(-1)!.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
      expect(Number(pinchCdp?.params.x)).toBeCloseTo(147.5 * fitScale1, 1);
      expect(Number(pinchCdp?.params.y)).toBeCloseTo(68 * fitScale1, 1);
      desktop.cdpCalls.length = 0;
      forceHoverScroll = true;
      const pinchHovered = await service.hoverRef(OBJECTIVE, "ref_prompt", {}, tab.id);
      forceHoverScroll = false;
      expect(pinchHovered.x).toBe(148);
      expect(pinchHovered.y).toBe(68);
      const pinchHoverEv = desktop.cdpCalls.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mouseMoved");
      expect(Number(pinchHoverEv?.params.x)).toBeCloseTo(147.5 * fitScale1, 1);
      expect(Number(pinchHoverEv?.params.y)).toBeCloseTo(68 * fitScale1, 1);

      // mouse(wheel) also scales CDP x/y by fitScale1 while preserving unscaled pointer
      desktop.cdpCalls.length = 0;
      await service.mouse(OBJECTIVE, { type: "wheel", x: 140, y: 475, deltaX: 0, deltaY: 120 }, tab.id);
      const wheelEv = desktop.cdpCalls.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mouseWheel");
      expect(Number(wheelEv?.params.x)).toBeCloseTo(140 * fitScale1, 1);
      expect(Number(wheelEv?.params.y)).toBeCloseTo(475 * fitScale1, 1);

      // Pending Fleet.viewResized flushes applyViewport before click so new fitScale2 is used immediately
      paneSize = { width: 302, height: 600, scale: 2 };
      desktop.emit({ method: "Fleet.viewResized", params: paneSize, sessionId: viewId });
      desktop.dispatchBatches.length = 0;
      await service.click(OBJECTIVE, 100, 400, {}, tab.id);
      const fitScale2 = 600 / 812;
      const resizedClick = desktop.dispatchBatches.at(-1)!.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
      expect(Number(resizedClick?.params.x)).toBeCloseTo(100 * fitScale2, 1);
      expect(Number(resizedClick?.params.y)).toBeCloseTo(400 * fitScale2, 1);

      // Returning to responsive restores 1:1 unscaled integer CDP coordinates
      await service.setViewport(OBJECTIVE, { preset: "responsive" }, "user", caller.spaceId);
      desktop.dispatchBatches.length = 0;
      await service.click(OBJECTIVE, 115, 338, {}, tab.id);
      const respClick = desktop.dispatchBatches.at(-1)!.find((c) => c.method === "Input.dispatchMouseEvent" && c.params.type === "mousePressed");
      expect(respClick?.params.x).toBe(115);
      expect(respClick?.params.y).toBe(338);
    } finally {
      await service.dispose();
    }
  });

  it("rechecks control after awaiting ensureInputScale in both click and mouse when user takes control mid-resize", async () => {
    let releaseMetrics: (() => void) | null = null;
    let holdMetrics = false;
    const desktop = createV3StubDesktop((method) => {
      if (method === "Emulation.setDeviceMetricsOverride" && holdMetrics) {
        return new Promise<Record<string, unknown>>((resolve) => {
          releaseMetrics = () => resolve({});
        });
      }
      return undefined;
    });
    desktop.viewSize = () => ({ width: 320, height: 640, scale: 2 });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" };
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      const viewId = (desktop.cdpCalls.find((c) => c.method === "Target.attachToTarget")?.params.targetId as string) ?? "view-v3-1";
      await service.setViewport(OBJECTIVE, { preset: "mobile", width: 375, height: 812 }, "agent", caller.spaceId);

      // 1) click() while pending resize awaits Emulation.setDeviceMetricsOverride -> user takes control mid-await
      holdMetrics = true;
      desktop.emit({ method: "Fleet.viewResized", params: { width: 300, height: 600, scale: 2 }, sessionId: viewId });
      desktop.cdpCalls.length = 0;
      desktop.dispatchBatches.length = 0;
      const pendingClick = service.click(OBJECTIVE, 100, 200, {}, tab.id);
      await vi.waitFor(() => { expect(releaseMetrics).not.toBeNull(); });
      service.setControl(OBJECTIVE, caller.spaceId, "take");
      releaseMetrics!();
      releaseMetrics = null;
      await expect(pendingClick).rejects.toMatchObject({ code: "browser_user_in_control" });
      expect(desktop.cdpCalls.filter((c) => c.method === "Input.dispatchMouseEvent")).toHaveLength(0);
      expect(desktop.dispatchBatches).toHaveLength(0);

      // 2) mouse() while pending resize awaits Emulation.setDeviceMetricsOverride -> user takes control mid-await
      service.setControl(OBJECTIVE, caller.spaceId, "return");
      desktop.emit({ method: "Fleet.viewResized", params: { width: 290, height: 580, scale: 2 }, sessionId: viewId });
      desktop.cdpCalls.length = 0;
      const pendingMouse = service.mouse(OBJECTIVE, { type: "wheel", x: 100, y: 200, deltaX: 0, deltaY: 120 }, tab.id);
      await vi.waitFor(() => { expect(releaseMetrics).not.toBeNull(); });
      service.setControl(OBJECTIVE, caller.spaceId, "take");
      releaseMetrics!();
      releaseMetrics = null;
      await expect(pendingMouse).rejects.toMatchObject({ code: "browser_user_in_control" });
      expect(desktop.cdpCalls.filter((c) => c.method === "Input.dispatchMouseEvent")).toHaveLength(0);

      // 3) displayScale "actual" keeps 375x812 CSS viewport at 1:1 (no scale override) and responsive clears it
      holdMetrics = false;
      desktop.cdpCalls.length = 0;
      const actualVp = await service.setViewport(OBJECTIVE, { displayScale: "actual" }, "user", caller.spaceId);
      expect(actualVp).toMatchObject({ preset: "mobile", width: 375, height: 812, displayScale: "actual" });
      const actualMetrics = [...desktop.cdpCalls].reverse().find((c) => c.method === "Emulation.setDeviceMetricsOverride");
      expect(actualMetrics?.params).toMatchObject({ width: 375, height: 812, mobile: true });
      expect(actualMetrics?.params.scale).toBeUndefined();

      desktop.cdpCalls.length = 0;
      const respVp = await service.setViewport(OBJECTIVE, { preset: "responsive" }, "user", caller.spaceId);
      expect(respVp.preset).toBe("responsive");
      expect(respVp.displayScale).toBeUndefined();
      expect(desktop.cdpCalls.some((c) => c.method === "Emulation.clearDeviceMetricsOverride")).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it("back navigation emits loading immediately, deduplicates concurrent back calls, and clears loading on completion or failure", async () => {
    let navCalls = 0;
    let currentIndex = 2;
    let releaseNav: (() => void) | null = null;
    let failNextNav = false;
    const entries = [
      { id: 10, url: "https://example.test/a", title: "Page A" },
      { id: 20, url: "https://example.test/b", title: "Page B" },
      { id: 30, url: "https://example.test/c", title: "Page C" },
    ];
    const desktop = createV3StubDesktop(async (method, params) => {
      if (method === "Page.getNavigationHistory") {
        return { currentIndex, entries };
      }
      if (method === "Page.navigateToHistoryEntry") {
        navCalls += 1;
        if (failNextNav) throw new Error("history_nav_failed");
        const targetIdx = entries.findIndex((entry) => entry.id === params.entryId);
        await new Promise<void>((resolve) => { releaseNav = resolve; });
        if (targetIdx >= 0) currentIndex = targetIdx;
        return {};
      }
      return {};
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const loadingTrail: boolean[] = [];
    service.onState((state) => {
      const tab = state.tabs[0];
      if (tab) loadingTrail.push(tab.loading);
    });
    try {
      const tab = await service.createTab(OBJECTIVE, null, "user", { spaceId: "default" });
      const viewId = (desktop.cdpCalls.find((c) => c.method === "Target.attachToTarget")?.params.targetId as string) ?? "view-v3-1";
      loadingTrail.length = 0;

      const back1 = service.navigate(OBJECTIVE, "back", "user", tab.id);
      await vi.waitFor(() => { expect(releaseNav).not.toBeNull(); });
      expect(loadingTrail[0]).toBe(true);
      // Concurrent second back click while first is in flight must be ignored (no page skip).
      const back2 = await service.navigate(OBJECTIVE, "back", "user", tab.id);
      expect(back2.ok).toBe(true);
      expect(navCalls).toBe(1);

      releaseNav!();
      releaseNav = null;
      desktop.emit({ method: "Page.frameStartedLoading", params: { frameId: "frame-main" }, sessionId: viewId });
      desktop.emit({ method: "Page.frameStoppedLoading", params: { frameId: "frame-main" }, sessionId: viewId });
      const res1 = await back1;
      expect(res1.ok).toBe(true);
      expect(res1.tab.url).toBe("https://example.test/b");
      expect(res1.tab.loading).toBe(false);

      // Failure path clears loading cleanly.
      failNextNav = true;
      await expect(service.navigate(OBJECTIVE, "back", "user", tab.id)).rejects.toThrow("history_nav_failed");
      expect(service.state(OBJECTIVE).tabs[0]?.loading).toBe(false);
    } finally {
      await service.dispose();
    }
  });

  it("F1 WSL: stages validated upload files onto managing Desktop and cleans up on tab close or takeover", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-upload-wsl-"));
    const allowedDir = path.join(tmpRoot, "theater");
    fs.mkdirSync(allowedDir, { recursive: true });
    const allowedFile = path.join(allowedDir, "invoice.txt");
    fs.writeFileSync(allowedFile, "wsl-file-bytes");

    const stagedRequests: Array<{ viewId?: unknown; files?: Array<{ name: string; contentBase64: string }> }> = [];
    const setFileInputCalls: string[][] = [];
    const cleanedStagingIds: string[] = [];
    let stageSeq = 0;
    let holdStage = false;
    let releaseStage: (() => void) | null = null;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode") return { object: { objectId: "obj-file" } };
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("isFileInput")) return { result: { value: { connected: true, isFileInput: true, multiple: true, disabled: false } } };
        if (fn.includes("this.files ? this.files.length")) return { result: { value: { count: setFileInputCalls.at(-1)?.length ?? 0 } } };
      }
      if (method === "Fleet.stageRemoteFiles") {
        const id = `stage-wsl-${++stageSeq}`;
        stagedRequests.push(params as { viewId?: unknown; files?: Array<{ name: string; contentBase64: string }> });
        const result = { stagingId: id, paths: [`C:\\Users\\dev\\AppData\\Local\\Temp\\${id}\\invoice.txt`] };
        if (holdStage) {
          return new Promise((resolve) => {
            releaseStage = () => resolve(result);
          });
        }
        return result;
      }
      if (method === "Fleet.cleanupRemoteFiles") {
        cleanedStagingIds.push(String(params.stagingId));
        return { cleaned: true };
      }
      if (method === "DOM.setFileInputFiles") {
        setFileInputCalls.push((params.files as string[]) ?? []);
        return {};
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({
        available: true,
        reason: null,
        host: "manager",
        executionHost: { managed: true, connected: true, status: "connected", hostLabel: "win-host", platform: "win32", accessPath: "wsl" },
      }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
      allowedUploadRoots: () => [allowedDir],
    });
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1" };
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller });
      (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { refs: Map<string, number> }> }> })
        .objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!.refs.set("ref_file", 606);

      // 1) WSL managing Desktop receives base64 staged bytes and DOM.setFileInputFiles receives Windows staged path
      const ok = await service.uploadFiles(OBJECTIVE, caller, "ref_file", [allowedFile], tab.id);
      expect(ok.count).toBe(1);
      expect(ok.files).toEqual(["invoice.txt"]);
      expect(stagedRequests).toHaveLength(1);
      expect(stagedRequests[0]!.files).toEqual([{ name: "invoice.txt", contentBase64: Buffer.from("wsl-file-bytes").toString("base64") }]);
      expect(setFileInputCalls).toEqual([["C:\\Users\\dev\\AppData\\Local\\Temp\\stage-wsl-1\\invoice.txt"]]);

      // 2) User taking control during staging aborts before DOM.setFileInputFiles and cleans up staged dir immediately
      holdStage = true;
      setFileInputCalls.length = 0;
      const pendingUpload = service.uploadFiles(OBJECTIVE, caller, "ref_file", [allowedFile], tab.id);
      await vi.waitFor(() => { expect(releaseStage).not.toBeNull(); });
      service.setControl(OBJECTIVE, caller.spaceId, "take");
      releaseStage!();
      releaseStage = null;
      await expect(pendingUpload).rejects.toMatchObject({ code: "browser_user_in_control" });
      expect(setFileInputCalls).toHaveLength(0);
      expect(cleanedStagingIds).toContain("stage-wsl-2");

      // 3) Closing the tab cleans up the earlier successful staging
      await service.closeTab(OBJECTIVE, tab.id);
      expect(cleanedStagingIds).toContain("stage-wsl-1");
    } finally {
      await service.dispose();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("A3: allowlist-first network diagnostics, durationMs, explicit previous-navigation failures, and tab/space boundaries", async () => {
    const responseBodies = new Map<string, { body: string; base64Encoded: boolean }>([
      ["req-diag", { body: JSON.stringify({ error: "not_found", code: "TASK_MISSING", verification_code: "991234", access_token: "tok-secret-123", detail: "bad input" }), base64Encoded: false }],
      ["req-login", { body: JSON.stringify({ access_token: "login-secret", user: "alice" }), base64Encoded: false }],
      ["req-prev-500", { body: JSON.stringify({ error: "upstream_down", code: "UPSTREAM_TIMEOUT", refresh_token: "ref-secret" }), base64Encoded: false }],
    ]);
    let releaseRaceBody: ((value: { body: string; base64Encoded: boolean }) => void) | null = null;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Network.getResponseBody") {
        if (params.requestId === "req-prev-race") {
          return new Promise<{ body: string; base64Encoded: boolean }>((resolve) => {
            releaseRaceBody = resolve;
          });
        }
        const hit = responseBodies.get(String(params.requestId));
        if (hit) return hit;
        throw new Error("Network.getResponseBody: No data found for resource with given identifier");
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const readNet = specs.find((s) => s.id === "read_network_requests")!;
    const callerA = { participantId: "p-a", spaceId: "commodore:c1", ownerId: "op-a" };
    const callerB = { participantId: "p-b", spaceId: "commodore:c2", ownerId: "op-b" };
    const ctxA = { sessionLabel: OBJECTIVE, ...callerA, signal: new AbortController().signal } as never;
    const ctxB = { sessionLabel: OBJECTIVE, ...callerB, signal: new AbortController().signal } as never;
    try {
      const tabA1 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tabA2 = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tabB = await service.createTab(OBJECTIVE, null, "agent", { caller: callerB });
      const tabHuman = await service.createTab(OBJECTIVE, null, "user");
      const viewA1 = service.viewIdOfTab(OBJECTIVE, tabA1.id)!;

      // 1) Sanitization: URL strips userinfo/hash/query values; headers allowlist-first; JSON body masks sensitive keys & secrets
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: {
          requestId: "req-diag",
          loaderId: "L1",
          timestamp: 100.1,
          type: "Fetch",
          request: {
            method: "POST",
            url: "http://alice:hunter2@127.0.0.1:8080/api/orders?page=2&token=supersecret#access_token=fragsecret",
            headers: {
              "Content-Type": "application/json",
              "X-Fixture-Trace": "trace-42",
              "X-Request-Id": "Bearer sneaky-token-in-allowed-header",
              "Authorization": "Bearer top-secret",
              "Cookie": "sid=abc123",
              "X-Api-Key": "k-999",
            },
            postData: JSON.stringify({
              item: "widget",
              quantity: 3,
              code: "TASK_MISSING",
              oauth_code: "oauth-secret-code",
              password: "my-password",
              authToken: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature",
              note: "Bearer inline-secret-val",
            }),
          },
        },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: {
          requestId: "req-diag",
          response: {
            status: 422,
            statusText: "Unprocessable Entity",
            mimeType: "application/json",
            headers: {
              "Content-Type": "application/json",
              "X-Fixture-Trace": "resp-trace-42",
              "Location": "http://bob:pw@127.0.0.1:8080/next?code=oauth123#id_token=xyz",
              "Set-Cookie": "sid=secret-cookie; HttpOnly",
              "WWW-Authenticate": "Bearer realm=api",
            },
          },
        },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.loadingFinished",
        params: { requestId: "req-diag", timestamp: 100.345, encodedDataLength: 88 },
        sessionId: viewA1,
      });

      // Sensitive endpoint (/api/login): requestBody and response body both omitted
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: {
          requestId: "req-login",
          loaderId: "L1",
          timestamp: 101.0,
          type: "Fetch",
          request: {
            method: "POST",
            url: "http://127.0.0.1:8080/api/login",
            headers: { "Content-Type": "application/json" },
            postData: JSON.stringify({ username: "alice", password: "pw" }),
          },
        },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: { requestId: "req-login", response: { status: 401, statusText: "Unauthorized", mimeType: "application/json", headers: {} } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.loadingFinished",
        params: { requestId: "req-login", timestamp: 101.05, encodedDataLength: 42 },
        sessionId: viewA1,
      });

      // Multipart upload: requestBody omitted as unsupported_content_type
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: {
          requestId: "req-multipart",
          loaderId: "L1",
          timestamp: 102.0,
          type: "Fetch",
          request: {
            method: "POST",
            url: "http://127.0.0.1:8080/api/upload",
            headers: { "Content-Type": "multipart/form-data; boundary=---123" },
            postData: "-----123\r\nContent-Disposition: form-data; name=\"file\"\r\n\r\nsecret-file-bytes",
          },
        },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: { requestId: "req-multipart", response: { status: 200, statusText: "OK", mimeType: "application/json", headers: {} } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.loadingFinished",
        params: { requestId: "req-multipart", timestamp: 102.02, encodedDataLength: 10 },
        sessionId: viewA1,
      });

      await new Promise((resolve) => setTimeout(resolve, 20));

      // List output shows sanitized URL + durationMs, never leaks userinfo/query values/hash
      const listRes = await readNet.execute({ tabId: tabA1.id }, ctxA) as { content: { type: string; text: string }[]; isError?: boolean };
      expect(listRes.isError).toBe(false);
      const listText = listRes.content[0]!.text;
      expect(listText).toContain("req-diag POST 422 Fetch http://127.0.0.1:8080/api/orders?page=[omitted]&token=[redacted] 88B 245ms");
      expect(listText).not.toContain("hunter2");
      expect(listText).not.toContain("supersecret");
      expect(listText).not.toContain("fragsecret");

      // Detail output returns allowlisted headers, omitted counts, masked requestBody & response body
      const detail = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-diag" }, ctxA) as { content: { type: string; text: string }[] });
      expect(detail.durationMs).toBe(245);
      expect(detail.status).toBe(422);
      expect(detail.statusText).toBe("Unprocessable Entity");
      expect(detail.navigation).toBe("current");
      expect(detail.url).toBe("http://127.0.0.1:8080/api/orders?page=[omitted]&token=[redacted]");
      expect(detail.requestHeaders).toEqual({ "content-type": "application/json", "x-fixture-trace": "trace-42" });
      expect(detail.omittedRequestHeaders).toBe(4); // Authorization, Cookie, X-Api-Key, and X-Request-Id with Bearer
      expect(detail.responseHeaders).toEqual({
        "content-type": "application/json",
        "x-fixture-trace": "resp-trace-42",
        location: "http://127.0.0.1:8080/next?code=[redacted]",
      });
      expect(detail.omittedResponseHeaders).toBe(2); // Set-Cookie, WWW-Authenticate
      expect(detail.requestBody).toEqual({
        omitted: false,
        contentType: "application/json",
        bytes: expect.any(Number),
        summary: { item: "widget", quantity: 3, code: "TASK_MISSING", oauth_code: "[redacted]", password: "[redacted]", authToken: "[redacted]", note: "[redacted]" },
      });
      const parsedBody = JSON.parse(String(detail.body));
      expect(parsedBody).toEqual({ error: "not_found", code: "TASK_MISSING", verification_code: "[redacted]", access_token: "[redacted]", detail: "bad input" });

      // Sensitive endpoint omits requestBody & response body
      const loginDetail = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-login" }, ctxA) as { content: { type: string; text: string }[] });
      expect(loginDetail.requestBody).toMatchObject({ omitted: true, reason: "sensitive_endpoint" });
      expect(loginDetail.body).toBeNull();
      expect(loginDetail.bodyUnavailableReason).toBe("sensitive_endpoint");

      // Multipart omits requestBody
      const multipartDetail = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-multipart" }, ctxA) as { content: { type: string; text: string }[] });
      expect(multipartDetail.requestBody).toMatchObject({ omitted: true, reason: "unsupported_content_type" });
      expect(JSON.stringify(multipartDetail)).not.toContain("secret-file-bytes");

      // 2) Previous navigation failures only (explicit opt-in)
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: { requestId: "req-prev-500", loaderId: "L1", timestamp: 103.0, type: "Fetch", request: { method: "POST", url: "http://127.0.0.1:8080/api/submit" } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: { requestId: "req-prev-500", response: { status: 500, statusText: "Internal Server Error", mimeType: "application/json", headers: { "X-Fixture-Trace": "prev-500" } } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.loadingFinished",
        params: { requestId: "req-prev-500", timestamp: 103.12, encodedDataLength: 45 },
        sessionId: viewA1,
      });
      // Uncached failure (no body available)
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: { requestId: "req-prev-nocache", loaderId: "L1", timestamp: 103.2, type: "Fetch", request: { method: "POST", url: "http://127.0.0.1:8080/api/nocache" } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: { requestId: "req-prev-nocache", response: { status: 502, statusText: "Bad Gateway", mimeType: "text/plain", headers: {} } },
        sessionId: viewA1,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));

      // In-flight prefetch racing with Page.frameNavigated: completes right after navigation
      desktop.emit({
        method: "Network.requestWillBeSent",
        params: { requestId: "req-prev-race", loaderId: "L1", timestamp: 103.3, type: "Fetch", request: { method: "POST", url: "http://127.0.0.1:8080/api/race-nav" } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.responseReceived",
        params: { requestId: "req-prev-race", response: { status: 503, statusText: "Service Unavailable", mimeType: "application/json", headers: {} } },
        sessionId: viewA1,
      });
      desktop.emit({
        method: "Network.loadingFinished",
        params: { requestId: "req-prev-race", timestamp: 103.35, encodedDataLength: 36 },
        sessionId: viewA1,
      });

      // Navigate to L2 while req-prev-race prefetch is still in flight
      desktop.emit({
        method: "Page.frameNavigated",
        params: { frame: { id: "F1", loaderId: "L2", url: "http://127.0.0.1:8080/done" } },
        sessionId: viewA1,
      });
      expect(releaseRaceBody).not.toBeNull();
      releaseRaceBody!({ body: JSON.stringify({ code: "SERVICE_OVERLOADED", access_token: "race-secret" }), base64Encoded: false });
      await new Promise((resolve) => setTimeout(resolve, 10));

      // Default (include_previous_navigation omitted/false) excludes previous navigation in list and detail
      const afterNavDefault = await readNet.execute({ tabId: tabA1.id }, ctxA) as { content: { type: string; text: string }[] };
      expect(afterNavDefault.content[0]!.text).toBe("(no requests recorded)");
      const prevDetailBlocked = await readNet.execute({ tabId: tabA1.id, requestId: "req-prev-500" }, ctxA) as { content: { type: string; text: string }[]; isError: boolean };
      expect(prevDetailBlocked.isError).toBe(true);
      expect(parseJson(prevDetailBlocked).error).toBe("browser_request_unknown");

      // Explicit include_previous_navigation: true shows ONLY failures (not 200 req-multipart) with [prev-nav] marker
      const afterNavPrev = await readNet.execute({ tabId: tabA1.id, include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[] };
      expect(afterNavPrev.content[0]!.text).toContain("[prev-nav] req-prev-500 POST 500");
      expect(afterNavPrev.content[0]!.text).toContain("[prev-nav] req-prev-nocache POST 502");
      expect(afterNavPrev.content[0]!.text).not.toContain("req-multipart");

      // Previous navigation detail with cached body (and masked refresh_token)
      const prevDetail = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-prev-500", include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[] });
      expect(prevDetail.navigation).toBe("previous");
      expect(prevDetail.durationMs).toBe(120);
      expect(prevDetail.responseHeaders).toEqual({ "x-fixture-trace": "prev-500" });
      expect(JSON.parse(String(prevDetail.body))).toEqual({ error: "upstream_down", code: "UPSTREAM_TIMEOUT", refresh_token: "[redacted]" });

      // In-flight prefetch that completed after Page.frameNavigated populates previousNavigationBodies
      const prevRaceDetail = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-prev-race", include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[] });
      expect(prevRaceDetail.navigation).toBe("previous");
      expect(prevRaceDetail.status).toBe(503);
      expect(JSON.parse(String(prevRaceDetail.body))).toEqual({ code: "SERVICE_OVERLOADED", access_token: "[redacted]" });

      // Previous navigation detail without cached body returns metadata + body: null + bodyUnavailableReason (not error)
      const prevNoCache = parseJson(await readNet.execute({ tabId: tabA1.id, requestId: "req-prev-nocache", include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[] });
      expect(prevNoCache.navigation).toBe("previous");
      expect(prevNoCache.status).toBe(502);
      expect(prevNoCache.body).toBeNull();
      expect(prevNoCache.bodyUnavailableReason).toBe("not_cached_before_navigation");

      // Tab isolation: tabA2 in the same space cannot read tabA1's requestId
      const wrongTabRes = await readNet.execute({ tabId: tabA2.id, requestId: "req-prev-500", include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[]; isError: boolean };
      expect(wrongTabRes.isError).toBe(true);
      expect(parseJson(wrongTabRes).error).toBe("browser_request_unknown");

      // 3) Space boundary: foreign space tab and default-space human tab are rejected with browser_space_foreign
      const foreignSpaceRes = await readNet.execute({ tabId: tabA1.id, include_previous_navigation: true }, ctxB) as { content: { type: string; text: string }[]; isError: boolean };
      expect(foreignSpaceRes.isError).toBe(true);
      expect(parseJson(foreignSpaceRes).error).toBe("browser_space_foreign");

      const humanTabRes = await readNet.execute({ tabId: tabHuman.id }, ctxA) as { content: { type: string; text: string }[]; isError: boolean };
      expect(humanTabRes.isError).toBe(true);
      expect(parseJson(humanTabRes).error).toBe("browser_space_foreign");

      // Own-space read still works when the person has taken control of callerA's space
      service.setControl(OBJECTIVE, callerA.spaceId, "take");
      const whileUserControls = await readNet.execute({ tabId: tabA1.id, include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[]; isError: boolean };
      expect(whileUserControls.isError).toBe(false);
      expect(whileUserControls.content[0]!.text).toContain("req-prev-500");

      // 4) Second navigation (L3) replaces previousNavigationFailures -> L1 failures disappear
      desktop.emit({
        method: "Page.frameNavigated",
        params: { frame: { id: "F1", loaderId: "L3", url: "http://127.0.0.1:8080/next-page" } },
        sessionId: viewA1,
      });
      const afterSecondNav = await readNet.execute({ tabId: tabA1.id, include_previous_navigation: true }, ctxA) as { content: { type: string; text: string }[] };
      expect(afterSecondNav.content[0]!.text).toBe("(no requests recorded)");
    } finally {
      await service.dispose();
    }
  });

  it("A1: protects another participant's tab from writes/close/space-wide resize and exposes ownership/viewportOverride metadata in tabs_context", async () => {
    const desktop = createV3StubDesktop((method) => {
      if (method === "Runtime.evaluate") return { result: { value: 2 } };
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
      actorLabel: (pid) => ({ "part-a": "Alpha", "part-b": "Beta" }[pid] ?? ""),
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (id: string) => specs.find((s) => s.id === id)!;
    const callerA = { participantId: "part-a", spaceId: "commodore:c1", ownerId: "obj-a" };
    const callerB = { participantId: "part-b", spaceId: "commodore:c1", ownerId: "obj-b" };
    const ctxA = { sessionLabel: OBJECTIVE, ...callerA, signal: new AbortController().signal } as never;
    const ctxB = { sessionLabel: OBJECTIVE, ...callerB, signal: new AbortController().signal } as never;
    try {
      const tabA = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tabB = await service.createTab(OBJECTIVE, null, "agent", { caller: callerB });
      const userTab = await service.createTab(OBJECTIVE, null, "user", { spaceId: "commodore:c1" });
      const foreignTab = await service.createTab(OBJECTIVE, null, "user", { spaceId: "commodore:other" });

      // 1) Other participant writes and tabs_close without force are refused with tab_owned_by_other
      for (const [name, args] of [
        ["act", { action: "click", target: { selector: "#btn" }, tabId: tabA.id }],
        ["form_input", { ref: "ref_o1_1", value: "hi", tabId: tabA.id }],
        ["computer", { action: "left_click", coordinate: [10, 10], tabId: tabA.id }],
        ["javascript_tool", { code: "1+1", tabId: tabA.id }],
        ["navigate", { url: "https://example.com/", tabId: tabA.id }],
        ["tabs_close", { tabId: tabA.id }],
      ] as const) {
        const res = await tool(name).execute(args, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
        expect(res.isError, `${name} should be refused`).toBe(true);
        const body = parseJson(res);
        expect(body.error).toBe("tab_owned_by_other");
        expect(body.tabId).toBe(tabA.id);
        expect(body.spaceId).toBe("commodore:c1");
        expect(body.owner).toBe("Alpha");
      }

      // 2) Foreign space still returns browser_space_foreign; reading other participant's tab and writing unoccupied user tab remain allowed
      const foreignClose = await tool("tabs_close").execute({ tabId: foreignTab.id }, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(foreignClose.isError).toBe(true);
      expect(parseJson(foreignClose).error).toBe("browser_space_foreign");

      const readOther = await tool("read_console_messages").execute({ tabId: tabA.id }, ctxB) as { isError: boolean };
      expect(readOther.isError).toBe(false);

      const writeUserTab = await tool("javascript_tool").execute({ code: "1+1", tabId: userTab.id }, ctxB) as { isError: boolean };
      expect(writeUserTab.isError).toBe(false);

      // 3) Space-wide resize_window without force is refused when another participant owns a tab; tab-scoped colorScheme-only resize and force:true succeed
      const blockedSpaceResize = await tool("resize_window").execute({ preset: "mobile" }, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedSpaceResize.isError).toBe(true);
      expect(parseJson(blockedSpaceResize).error).toBe("tab_owned_by_other");

      const colorOnlyResize = await tool("resize_window").execute({ tabId: tabB.id, colorScheme: "dark", reducedMotion: "reduce" }, ctxB) as { isError: boolean };
      expect(colorOnlyResize.isError).toBe(false);

      const forcedSpaceResize = await tool("resize_window").execute({ preset: "tablet", force: true }, ctxB) as { isError: boolean };
      expect(forcedSpaceResize.isError).toBe(false);

      // 4) tabs_context exposes owner, ownedByYou, activeActor, busy, and media-only viewportOverride
      const tokenB = service.beginActiveAction(OBJECTIVE, callerB, "act", tabB.id, "click submit");
      try {
        const ctxRes = await tool("tabs_context").execute({}, ctxA) as { isError: boolean; content: { type: string; text?: string }[] };
        expect(ctxRes.isError).toBe(false);
        const tabs = parseJson(ctxRes).tabs as Record<string, unknown>[];
        const rowA = tabs.find((t) => t.tabId === tabA.id)!;
        const rowB = tabs.find((t) => t.tabId === tabB.id)!;
        const rowUser = tabs.find((t) => t.tabId === userTab.id)!;
        expect(rowA).toMatchObject({ owner: "Alpha", ownedByYou: true });
        expect(rowA.busy).toBeUndefined();
        expect(rowB).toMatchObject({
          owner: "Beta",
          activeActor: "Beta",
          busy: true,
          viewportOverride: expect.objectContaining({ colorScheme: "dark", reducedMotion: "reduce" }),
        });
        expect(rowB.ownedByYou).toBeUndefined();
        expect(rowUser.owner).toBe("user");
      } finally {
        service.endActiveAction(OBJECTIVE, callerB, tokenB);
      }

      // 4b) Peer tabs_select on tabA must not lock out original creator/owner A (nor grant write to B)
      const selectA = await tool("tabs_select").execute({ tabId: tabA.id }, ctxB) as { isError: boolean };
      expect(selectA.isError).toBe(false);
      const ownerStillWrites = await tool("javascript_tool").execute({ code: "1 + 1", tabId: tabA.id }, ctxA) as { isError: boolean };
      expect(ownerStillWrites.isError).toBe(false);
      const peerStillBlocked = await tool("javascript_tool").execute({ code: "1 + 1", tabId: tabA.id }, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(peerStillBlocked.isError).toBe(true);
      expect(parseJson(peerStillBlocked)).toMatchObject({ error: "tab_owned_by_other", tabId: tabA.id });

      // 5) tabs_close with force:true closes another participant's tab; closing A's sole owned tab clears A's selection
      //    instead of auto-selecting the remaining user tab (and explicit tabs_select on a user tab keeps owner:"user" / ownedByYou unset)
      const forcedClose = await tool("tabs_close").execute({ tabId: tabA.id, force: true }, ctxB) as { isError: boolean };
      expect(forcedClose.isError).toBe(false);
      expect(service.state(OBJECTIVE).tabs.some((t) => t.id === tabA.id)).toBe(false);
      expect(service.currentTabOf(OBJECTIVE, callerA.participantId)).toBeNull();

      const ctxAfterCloseA = await tool("tabs_context").execute({}, ctxA) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(ctxAfterCloseA.isError).toBe(false);
      const parsedAfterCloseA = parseJson(ctxAfterCloseA);
      expect(parsedAfterCloseA.currentTabId).toBeNull();
      const userAfterClose = (parsedAfterCloseA.tabs as Record<string, unknown>[]).find((t) => t.tabId === userTab.id)!;
      expect(userAfterClose.owner).toBe("user");
      expect(userAfterClose.ownedByYou).toBeUndefined();
      expect(userAfterClose.current).toBeUndefined();

      const selectUserA = await tool("tabs_select").execute({ tabId: userTab.id }, ctxA) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(selectUserA.isError).toBe(false);
      const parsedSelectUserA = parseJson(selectUserA);
      expect(parsedSelectUserA.currentTabId).toBe(userTab.id);
      const userSelected = (parsedSelectUserA.tabs as Record<string, unknown>[]).find((t) => t.tabId === userTab.id)!;
      expect(userSelected.current).toBe(true);
      expect(userSelected.owner).toBe("user");
      expect(userSelected.ownedByYou).toBeUndefined();
      // Idle tabs_select by A on a user-opened tab does not claim ownership against B
      const writeUserByB = await tool("javascript_tool").execute({ code: "2+2", tabId: userTab.id }, ctxB) as { isError: boolean };
      expect(writeUserByB.isError).toBe(false);
    } finally {
      await service.dispose();
    }
  });

  it("A2: invalidates prior refs after user control return without touching DOM and clears stale state on fresh observation", async () => {
    let resolveNodeCalls = 0;
    let callFunctionCalls = 0;
    let mouseDispatchCalls = 0;
    let detachOldNode = false;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Page" }, childIds: ["2"] },
            { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Submit" }, backendDOMNodeId: 701 },
          ],
        };
      }
      if (method === "DOM.resolveNode") {
        resolveNodeCalls += 1;
        if (detachOldNode) throw new Error("Could not find node with given id");
        return { object: { objectId: "obj-btn" } };
      }
      if (method === "Runtime.callFunctionOn") {
        callFunctionCalls += 1;
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("getBoundingClientRect") && fn.includes("editable")) {
          return { result: { value: { tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: null, text: "Submit", attributes: {} } } };
        }
        if (fn.includes("inView")) {
          return { result: { value: { connected: true, scrolled: false, hasBox: true } } };
        }
        return { result: { value: { ok: true, x: 50, y: 50, disabled: false, hit: { tag: "button", id: null, text: "Submit", disabled: false, selector: "button" } } } };
      }
      if (method === "Input.dispatchMouseEvent") {
        mouseDispatchCalls += 1;
        return {};
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (id: string) => specs.find((s) => s.id === id)!;
    const caller = { participantId: "p1", spaceId: "commodore:c1", ownerId: "obj-1" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;
    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      const internalTab = (service as unknown as { objectiveRecords: Map<string, { tabs: Map<string, { url: string }> }> })
        .objectiveRecords.get(OBJECTIVE)!.tabs.get(tab.id)!;
      internalTab.url = "https://example.com/login";

      // 1) Observe issues a valid ref
      const obs1 = await tool("observe").execute({}, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(obs1.isError).toBe(false);
      const refMatch = /\[(ref_o\d+_\d+)\]/.exec(String(parseJson(obs1).text ?? ""));
      expect(refMatch).not.toBeNull();
      const staleRef = refMatch![1]!;

      // 2) User takes control, URL changes (and DOM would detach old node), then user returns control
      service.setControl(OBJECTIVE, caller.spaceId, "take");
      internalTab.url = "https://example.com/dashboard";
      detachOldNode = true;
      service.setControl(OBJECTIVE, caller.spaceId, "return");

      // 3) All mutating ref paths fail with browser_ref_stale_after_user_control (never browser_ref_unknown) and never touch DOM
      resolveNodeCalls = 0;
      callFunctionCalls = 0;
      mouseDispatchCalls = 0;
      for (const [name, args] of [
        ["act", { action: "click", target: { ref: staleRef } }],
        ["act", { action: "click", target: { selector: "button", within: { ref: staleRef } } }],
        ["form_input", { ref: staleRef, value: "abc" }],
        ["computer", { action: "left_click", ref: staleRef }],
      ] as const) {
        const res = await tool(name).execute(args, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
        expect(res.isError, `${name} should block stale ref`).toBe(true);
        const body = parseJson(res);
        expect(body).toMatchObject({
          error: "browser_ref_stale_after_user_control",
          tabId: tab.id,
          ref: staleRef,
          currentTabId: tab.id,
          displayedTabId: tab.id,
          url: "https://example.com/dashboard",
          urlChanged: true,
          previousUrl: "https://example.com/login",
        });
      }
      expect(resolveNodeCalls).toBe(0);
      expect(callFunctionCalls).toBe(0);
      expect(mouseDispatchCalls).toBe(0);

      // 4) Fresh observation clears stale state and new ref succeeds
      detachOldNode = false;
      const obs2 = await tool("observe").execute({}, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(obs2.isError).toBe(false);
      const freshRef = /\[(ref_o\d+_\d+)\]/.exec(String(parseJson(obs2).text ?? ""))![1]!;
      expect(freshRef).not.toBe(staleRef);
      const clickFresh = await tool("act").execute({ action: "click", target: { ref: freshRef } }, ctx) as { isError: boolean };
      expect(clickFresh.isError).toBe(false);
    } finally {
      await service.dispose();
    }
  });

  it("A1: exposes Console-matched human control scope and write restrictions in tabs_context without duplicating reason/countdown while keeping allowed reads, unlocked-tab work, and write refusal", async () => {
    const desktop = createV3StubDesktop((method) => {
      if (method === "Runtime.evaluate") return { result: { value: "ok" } };
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
      spaceLabel: (_op, id) => (id === "commodore:c1" ? "출처 비교" : id),
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (id: string) => specs.find((s) => s.id === id)!;
    const callerA = { participantId: "part-a", spaceId: "commodore:c1", ownerId: "obj-a" };
    const callerB = { participantId: "part-b", spaceId: "commodore:c1", ownerId: "obj-b" };
    const ctxA = { sessionLabel: OBJECTIVE, ...callerA, signal: new AbortController().signal } as never;
    const ctxB = { sessionLabel: OBJECTIVE, ...callerB, signal: new AbortController().signal } as never;
    try {
      const tabA = await service.createTab(OBJECTIVE, null, "agent", { caller: callerA });
      const tabB = await service.createTab(OBJECTIVE, null, "agent", { caller: callerB });

      // Agent control: no userControl / writesBlocked noise
      const before = parseJson(await tool("tabs_context").execute({}, ctxB) as { content: { type: string; text?: string }[] });
      expect(before.userControl).toBeUndefined();
      expect((before.tabs as Record<string, unknown>[]).every((t) => t.writesBlocked === undefined)).toBe(true);

      // Tab-scoped non-login handoff on tabA
      const handoffPromise = tool("handoff").execute({
        action: "request",
        reason: "두 번째 출처 링크를 확인해 주세요.",
        timeout_ms: 60_000,
      }, ctxA);

      const stateSpace = service.state(OBJECTIVE).spaces.find((s) => s.id === callerA.spaceId)!;
      expect(stateSpace.control).toBe("user");
      expect(stateSpace.controlScope).toBe("tab");
      expect(stateSpace.controlTabId).toBe(tabA.id);

      const duringTabLockRaw = await tool("tabs_context").execute({ all: true }, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(duringTabLockRaw.isError).toBe(false);
      const rawText = duringTabLockRaw.content[0]?.text ?? "";
      expect(rawText).not.toContain("두 번째 출처 링크를 확인해 주세요.");
      expect(rawText).not.toContain("expiresAt");
      const duringTabLock = parseJson(duringTabLockRaw);
      expect(duringTabLock.userControl).toEqual({
        scope: "tab",
        tabId: tabA.id,
        writesBlocked: true,
        readsAllowed: true,
        otherTabsWritable: true,
      });
      const tabRows = duringTabLock.tabs as Record<string, unknown>[];
      expect(tabRows.find((t) => t.tabId === tabA.id)?.writesBlocked).toBe(true);
      expect(tabRows.find((t) => t.tabId === tabB.id)?.writesBlocked).toBeUndefined();
      const spaces = duringTabLock.spaces as { id: string; userControl?: unknown; tabs: Record<string, unknown>[] }[];
      const ownSpace = spaces.find((s) => s.id === callerA.spaceId)!;
      expect(ownSpace.userControl).toEqual(duringTabLock.userControl);
      expect(ownSpace.tabs.find((t) => t.tabId === tabA.id)?.writesBlocked).toBe(true);
      expect(ownSpace.tabs.find((t) => t.tabId === tabB.id)?.writesBlocked).toBeUndefined();

      // Existing pre-execution refusal still blocks writes on locked tabA, while read on tabA and write on unlocked tabB continue
      const blockedWrite = await tool("navigate").execute({ url: "https://example.org/", tabId: tabA.id }, ctxA) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedWrite.isError).toBe(true);
      expect(parseJson(blockedWrite)).toMatchObject({ error: "browser_user_in_control", scope: "tab", targetTabId: tabA.id });

      const allowedRead = await tool("read_console_messages").execute({ tabId: tabA.id }, ctxB) as { isError: boolean };
      expect(allowedRead.isError).toBe(false);

      const allowedOtherTabWrite = await tool("javascript_tool").execute({ code: "'ok'", tabId: tabB.id }, ctxB) as { isError: boolean };
      expect(allowedOtherTabWrite.isError).toBe(false);

      // Escalate to manual full-space control -> scope becomes "space" and all tabs show writesBlocked
      service.setControl(OBJECTIVE, callerA.spaceId, "take");
      const duringSpaceLock = parseJson(await tool("tabs_context").execute({}, ctxB) as { content: { type: string; text?: string }[] });
      expect(duringSpaceLock.userControl).toEqual({
        scope: "space",
        tabId: null,
        writesBlocked: true,
        readsAllowed: true,
        otherTabsWritable: false,
      });
      expect((duringSpaceLock.tabs as Record<string, unknown>[]).every((t) => t.writesBlocked === true)).toBe(true);
      const blockedOtherWrite = await tool("javascript_tool").execute({ code: "'ok'", tabId: tabB.id }, ctxB) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedOtherWrite.isError).toBe(true);
      expect(parseJson(blockedOtherWrite)).toMatchObject({ error: "browser_user_in_control", scope: "space" });

      // Return control -> userControl / writesBlocked cleared
      service.setControl(OBJECTIVE, callerA.spaceId, "return", undefined, "completed");
      await handoffPromise;
      const afterReturn = parseJson(await tool("tabs_context").execute({}, ctxB) as { content: { type: string; text?: string }[] });
      expect(afterReturn.userControl).toBeUndefined();
      expect((afterReturn.tabs as Record<string, unknown>[]).every((t) => t.writesBlocked === undefined)).toBe(true);
    } finally {
      await service.dispose();
    }
  });

  it("A2: handoff optional observe re-reads public element on same tab/document separate from outcome, strips URL/href/attribute secrets, and skips without leaking URLs on login, document change, ambiguity, sensitive input, or closed tab", async () => {
    let liveHref = "https://alice:secret@example.org:8443/docs?token=abc#access_token=xyz";
    let selectorSummary: { total: number; candidates: unknown[] } = { total: 1, candidates: [] };
    let elementEvalResult: unknown = {
      ok: true,
      element: {
        tag: "a",
        connected: true,
        visible: true,
        enabled: true,
        text: "Learn more https://u:p@iana.org/ref?tok=9#hash",
        attributes: {
          href: "https://bob:pw@iana.org/help/example-domains?code=123#frag",
          title: "See https://user:pw@iana.org/guide?secret=1#h.",
          "data-leak": "should-never-pass",
        },
      },
    };
    let observeEvalCalls = 0;

    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (method === "Runtime.evaluate") {
        const expr = String(params.expression ?? "");
        if (expr === "location.href") return { result: { value: liveHref } };
        if (expr.includes("queryDeep") && params.returnByValue === true) {
          observeEvalCalls += 1;
          return { result: { value: selectorSummary } };
        }
        if (expr.includes("queryDeep") && params.returnByValue === false) {
          return { result: { objectId: "obj-single" } };
        }
      }
      if (method === "DOM.describeNode") return { node: { backendNodeId: 801 } };
      if (method === "DOM.resolveNode") return { object: { objectId: "obj-resolved" } };
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("sensitive_excluded")) {
          observeEvalCalls += 1;
          return { result: { value: elementEvalResult } };
        }
      }
      return undefined;
    }), { deactivate: () => undefined });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const handoff = specs.find((s) => s.id === "handoff")!;
    const caller = { participantId: "requester", spaceId: "commodore:c1", ownerId: "obj-a" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;
    const otherCtx = { sessionLabel: OBJECTIVE, participantId: "other", spaceId: "commodore:c1", ownerId: "obj-b", signal: new AbortController().signal } as never;

    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", loaderId: "L1", url: liveHref } } });

      // 1) Invalid observe specs and non-allowlisted arbitrary attributes rejected upfront before handing control to person
      for (const badArgs of [
        { action: "wait", observe: { target: { selector: "a" } } },
        { action: "request", reason: "확인", observe: { target: { ref: "ref_1" } } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["value"] } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["data-token"] } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["data-url"] } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["src"] } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["action"] } },
        { action: "request", reason: "확인", observe: { target: { selector: "a" }, attributes: ["onclick"] } },
      ]) {
        const bad = await handoff.execute(badArgs, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
        expect(bad.isError).toBe(true);
        expect(parseJson(bad).error).toBe("browser_handoff_observe_invalid");
      }

      // 2) Same tab + same document public link observed on return (and via wait after timeout), separate from outcome; strips userinfo/query/hash
      const timedOut = parseJson(await handoff.execute({
        action: "request",
        reason: "안내 링크를 확인해 주세요.",
        observe: { target: { selector: "a" }, attributes: ["HREF", "title"] },
        timeout_ms: 0,
      }, ctx) as { content: { type: string; text?: string }[] });
      expect(timedOut).toMatchObject({ returned: false, outcome: null });
      expect(timedOut.observation).toBeUndefined();

      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "incomplete");
      const otherWait = parseJson(await handoff.execute({ action: "wait" }, otherCtx) as { content: { type: string; text?: string }[] });
      expect(otherWait.observation).toBeUndefined();

      const returnedPublicRaw = await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text?: string }[] };
      const returnedPublicText = returnedPublicRaw.content[0]?.text ?? "";
      for (const secret of ["alice", "secret", "token=abc", "access_token", "bob", "pw@", "code=123", "#frag", "tok=9", "#hash", "data-leak", "should-never-pass"]) {
        expect(returnedPublicText).not.toContain(secret);
      }
      const returnedPublic = parseJson(returnedPublicRaw);
      expect(returnedPublic).toMatchObject({
        control: "agent",
        returned: true,
        outcome: "incomplete",
        observation: {
          status: "observed",
          tabId: tab.id,
          url: "https://example.org:8443/docs",
          element: {
            ref: "ref_t801",
            tag: "a",
            connected: true,
            visible: true,
            enabled: true,
            text: "Learn more https://iana.org/ref",
            attributes: {
              href: "https://iana.org/help/example-domains",
              title: "See https://iana.org/guide.",
            },
          },
        },
      });
      expect((returnedPublic.observation as { element: Record<string, unknown> }).element.value).toBeUndefined();
      expect((returnedPublic.observation as { element: { attributes: Record<string, unknown> } }).element.attributes["data-leak"]).toBeUndefined();

      // Non-http(s) href schemes (mailto/javascript/data) are sanitized to null
      elementEvalResult = {
        ok: true,
        element: { tag: "a", connected: true, visible: true, enabled: true, text: "Email", attributes: { href: "mailto:private@example.com?subject=pw" } },
      };
      const mailtoReq = handoff.execute({
        action: "request",
        reason: "연락처 링크를 확인해 주세요.",
        observe: { target: { selector: "a" }, attributes: ["href"] },
        timeout_ms: 60_000,
      }, ctx);
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      const mailtoRes = parseJson(await mailtoReq as { content: { type: string; text?: string }[] });
      expect(mailtoRes).toMatchObject({
        returned: true,
        outcome: "completed",
        observation: {
          status: "observed",
          tabId: tab.id,
          url: "https://example.org:8443/docs",
          element: { attributes: { href: null } },
        },
      });

      // Subsequent wait does not duplicate consumed observation
      const secondWait = parseJson(await handoff.execute({ action: "wait" }, ctx) as { content: { type: string; text?: string }[] });
      expect(secondWait.observation).toBeUndefined();

      // 3) Login handoff excludes post-return observation with 0 CDP observation calls and no URLs
      observeEvalCalls = 0;
      const loginReq = handoff.execute({
        action: "request",
        reason: "계정에 로그인해 주세요.",
        kind: "login",
        observe: { target: { selector: "a" }, attributes: ["href"] },
        timeout_ms: 60_000,
      }, ctx);
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      const loginRes = parseJson(await loginReq as { content: { type: string; text?: string }[] });
      expect(loginRes).toMatchObject({
        returned: true,
        outcome: "completed",
        observation: { status: "skipped", reason: "login_excluded" },
      });
      expect((loginRes.observation as Record<string, unknown>).url).toBeUndefined();
      expect((loginRes.observation as Record<string, unknown>).previousUrl).toBeUndefined();
      expect(observeEvalCalls).toBe(0);

      // 4) Document changed during handoff -> skipped with document_changed, 0 element observation calls, and NO url/previousUrl
      observeEvalCalls = 0;
      const navReq = handoff.execute({
        action: "request",
        reason: "안내 링크를 확인해 주세요.",
        observe: { target: { selector: "a" }, attributes: ["href"] },
        timeout_ms: 60_000,
      }, ctx);
      liveHref = "https://carol:pw@example.org/callback?code=oauth-secret#id_token=jwt";
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", loaderId: "L2", url: liveHref } } });
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      const navRaw = await navReq as { content: { type: string; text?: string }[] };
      const navRawText = navRaw.content[0]?.text ?? "";
      for (const secret of ["carol", "oauth-secret", "id_token", "alice", "token=abc", "access_token", "example.org"]) {
        expect(navRawText).not.toContain(secret);
      }
      const navRes = parseJson(navRaw);
      expect(navRes.observation).toEqual({
        status: "skipped",
        reason: "document_changed",
        tabId: tab.id,
      });
      expect(observeEvalCalls).toBe(0);

      // 5) Ambiguous target -> skipped with target_ambiguous (never auto-picks first match) and NO url
      selectorSummary = { total: 2, candidates: [{ role: "link", name: "Dup", selector: "a", visible: true, region: "main" }, { role: "link", name: "Dup", selector: "a", visible: true, region: "footer" }] };
      const ambigReq = handoff.execute({
        action: "request",
        reason: "안내 링크를 확인해 주세요.",
        observe: { target: { selector: "a" }, attributes: ["href"] },
        timeout_ms: 60_000,
      }, ctx);
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "unknown");
      const ambigRes = parseJson(await ambigReq as { content: { type: string; text?: string }[] });
      expect(ambigRes.observation).toEqual({ status: "skipped", reason: "target_ambiguous", tabId: tab.id, matches: 2 });

      // 6) Sensitive/form input target -> skipped with sensitive_excluded and NO url
      selectorSummary = { total: 1, candidates: [] };
      elementEvalResult = { ok: false, reason: "sensitive_excluded" };
      const sensReq = handoff.execute({
        action: "request",
        reason: "입력 상태를 확인해 주세요.",
        observe: { target: { selector: "#secret-field" } },
        timeout_ms: 60_000,
      }, ctx);
      service.setControl(OBJECTIVE, caller.spaceId, "return", undefined, "completed");
      const sensRes = parseJson(await sensReq as { content: { type: string; text?: string }[] });
      expect(sensRes.observation).toEqual({ status: "skipped", reason: "sensitive_excluded", tabId: tab.id });

      // 7) Closed tab during handoff -> skipped with tab_closed and NO url
      const closeReq = handoff.execute({
        action: "request",
        reason: "안내 링크를 확인해 주세요.",
        observe: { target: { selector: "a" } },
        timeout_ms: 60_000,
      }, ctx);
      await service.closeTab(OBJECTIVE, tab.id);
      const closeRes = parseJson(await closeReq as { content: { type: string; text?: string }[] });
      expect(closeRes.observation).toEqual({ status: "skipped", reason: "tab_closed", tabId: tab.id });
    } finally {
      await service.dispose();
    }
  });

  it("A1: blocks reused-DOM ref dispatch with browser_ref_row_changed (0 input sent) across act/form_input/computer/handoff while avoiding false positives on unchanged rows and same-row form edits", async () => {
    let order = "서울 104";
    let quantity = "수량 2개";
    let approveId = 301;
    let rowTitle = "작업 1";
    let rowStatus = "대기";
    let memoValue = "";
    let checked = false;
    let mouseDispatches = 0;
    let formMutations = 0;
    let handoffIsolatedWorlds = 0;

    const buildAxNodes = () => [
      { nodeId: "root", role: { value: "RootWebArea" }, childIds: ["tbl", "outside-btn", "order"] },
      { nodeId: "order", role: { value: "generic" }, backendDOMNodeId: 300, childIds: ["order-id", "actions"] },
      { nodeId: "order-id", role: { value: "StaticText" }, name: { value: order } },
      { nodeId: "actions", role: { value: "generic" }, backendDOMNodeId: 302, childIds: ["actions-label", "quantity", "approve"] },
      { nodeId: "actions-label", role: { value: "StaticText" }, name: { value: "Actions" } },
      { nodeId: "quantity", role: { value: "StaticText" }, name: { value: quantity } },
      { nodeId: "approve", role: { value: "button" }, name: { value: "승인" }, backendDOMNodeId: approveId },
      { nodeId: "tbl", parentId: "root", role: { value: "table" }, childIds: ["row-1"] },
      { nodeId: "row-1", parentId: "tbl", role: { value: "row" }, childIds: ["cell-title", "cell-status", "cell-memo", "cell-check", "cell-act"] },
      { nodeId: "cell-title", parentId: "row-1", role: { value: "cell" }, name: { value: rowTitle }, childIds: ["txt-title"] },
      { nodeId: "txt-title", parentId: "cell-title", role: { value: "StaticText" }, name: { value: rowTitle } },
      { nodeId: "cell-status", parentId: "row-1", role: { value: "cell" }, name: { value: rowStatus }, childIds: ["txt-status"] },
      { nodeId: "txt-status", parentId: "cell-status", role: { value: "StaticText" }, name: { value: rowStatus } },
      // Simulate Chromium synthesizing cell.name from the textbox/checkbox/button inside the cell
      { nodeId: "cell-memo", parentId: "row-1", role: { value: "cell" }, name: { value: memoValue || "메모" }, childIds: ["input-memo"] },
      { nodeId: "input-memo", parentId: "cell-memo", role: { value: "textbox" }, name: { value: "메모" }, value: { value: memoValue }, backendDOMNodeId: 101 },
      { nodeId: "cell-check", parentId: "row-1", role: { value: "cell" }, name: { value: checked ? "선택됨" : "선택" }, childIds: ["input-check"] },
      { nodeId: "input-check", parentId: "cell-check", role: { value: "checkbox" }, name: { value: "선택" }, properties: [{ name: "checked", value: { value: checked } }], backendDOMNodeId: 102 },
      { nodeId: "cell-act", parentId: "row-1", role: { value: "cell" }, name: { value: "확인" }, childIds: ["btn-ok"] },
      { nodeId: "btn-ok", parentId: "cell-act", role: { value: "button" }, name: { value: "확인" }, backendDOMNodeId: 103 },
      { nodeId: "outside-btn", parentId: "root", role: { value: "button" }, name: { value: "새로고침" }, backendDOMNodeId: 201 },
    ];

    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", url: "https://tasks.example/" }, childFrames: [] } };
      if (method === "Accessibility.getFullAXTree") return { nodes: buildAxNodes() };
      if (method === "DOM.resolveNode" && params.backendNodeId === 301 && approveId !== 301) throw new Error("Could not find node");
      if (method === "DOM.resolveNode") return { object: { objectId: `obj-${String(params.backendNodeId)}` } };
      if (method === "Page.createIsolatedWorld") {
        handoffIsolatedWorlds += 1;
        return { executionContextId: 99 };
      }
      if (method === "Input.dispatchMouseEvent") {
        mouseDispatches += 1;
        return {};
      }
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        const objId = String(params.objectId ?? "");
        if (fn.includes("dispatchEvent(new Event('input'")) {
          formMutations += 1;
          const argVal = (params.arguments as { value?: unknown }[] | undefined)?.[0]?.value;
          if (objId === "obj-101") memoValue = String(argVal ?? "");
          if (objId === "obj-102") checked = argVal === true || argVal === "true";
          return { result: { value: { status: "set", x: 30, y: 20 } } };
        }
        if (fn.includes("isContentEditable")) {
          if (objId === "obj-101") return { result: { value: { tag: "input", type: "text", editable: true, connected: true, visible: true, enabled: true, checked: null, value: memoValue, text: "", attributes: {} } } };
          if (objId === "obj-102") return { result: { value: { tag: "input", type: "checkbox", editable: false, connected: true, visible: true, enabled: true, checked, value: null, text: "", attributes: {} } } };
          return { result: { value: { tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: null, text: "확인", attributes: {} } } };
        }
        if (fn.includes("hasBox")) return { result: { value: { connected: true, scrolled: false, hasBox: true } } };
        if (fn.includes("elementFromPoint")) return { result: { value: { ok: true, x: 40, y: 20, scale: 1, disabled: false, hit: { tag: "button", id: null, text: "확인", disabled: false, selector: "button" } } } };
      }
      return undefined;
    }), { deactivate: () => undefined });

    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (id: string) => specs.find((s) => s.id === id)!;
    const caller = { participantId: "agent-a1", spaceId: "commodore:c1", ownerId: "obj-a1" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;

    try {
      await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", loaderId: "L1", url: "https://tasks.example/" } } });

      const obs = parseJson(await tool("observe").execute({}, ctx) as { content: { type: string; text?: string }[] });
      const obsId = String(obs.observationId);
      const obsText = String(obs.text);
      const refMemo = /textbox "메모" \[(ref_[^\]]+)\]/.exec(obsText)?.[1]!;
      const refCheck = /checkbox "선택" \[(ref_[^\]]+)\]/.exec(obsText)?.[1]!;
      const refOk = /button "확인" \[(ref_[^\]]+)\]/.exec(obsText)?.[1]!;
      const refOutside = /button "새로고침" \[(ref_[^\]]+)\]/.exec(obsText)?.[1]!;
      expect(refMemo && refCheck && refOk && refOutside).toBeTruthy();

      // 1) Legitimate same-row sequence: fill memo + check checkbox + click OK with original refs -> NO false positive
      const fillRes = await tool("form_input").execute({ ref: refMemo, value: "긴급 메모" }, ctx) as { isError: boolean };
      expect(fillRes.isError).toBe(false);
      const checkRes = await tool("form_input").execute({ ref: refCheck, value: "true" }, ctx) as { isError: boolean };
      expect(checkRes.isError).toBe(false);
      const okClick = await tool("act").execute({ action: "click", target: { ref: refOk } }, ctx) as { isError: boolean };
      expect(okClick.isError).toBe(false);
      expect(formMutations).toBe(2);
      expect(mouseDispatches).toBeGreaterThan(0);

      // 2) Row content swaps while DOM nodes are reused (작업 1 -> 작업 201) -> blocked before dispatch with 0 inputs
      rowTitle = "작업 201";
      mouseDispatches = 0;
      formMutations = 0;
      handoffIsolatedWorlds = 0;

      const blockedAct = await tool("act").execute({ action: "click", target: { ref: refOk } }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedAct.isError).toBe(true);
      expect(parseJson(blockedAct)).toMatchObject({
        error: "browser_ref_row_changed",
        ref: refOk,
        expectedRow: "작업 1 · 대기",
        actualRow: "작업 201 · 대기",
        dispatched: false,
        observationId: obsId,
      });
      expect(String(parseJson(blockedAct).message)).toContain(`observe({ since: "${obsId}" })`);

      const blockedForm = await tool("form_input").execute({ ref: refMemo, value: "오입력" }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedForm.isError).toBe(true);
      expect(parseJson(blockedForm)).toMatchObject({ error: "browser_ref_row_changed", dispatched: false });

      const blockedComputer = await tool("computer").execute({ action: "left_click", ref: refOk }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedComputer.isError).toBe(true);
      expect(parseJson(blockedComputer)).toMatchObject({ error: "browser_ref_row_changed", dispatched: false });

      const blockedHandoff = await tool("handoff").execute({ action: "request", reason: "이 행을 확인해 주세요.", ref: refOk, timeout_ms: 0 }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(blockedHandoff.isError).toBe(true);
      expect(parseJson(blockedHandoff)).toMatchObject({ error: "browser_ref_row_changed", dispatched: false });

      expect(mouseDispatches).toBe(0);
      expect(formMutations).toBe(0);
      expect(handoffIsolatedWorlds).toBe(0);

      // 3) Control outside any row/listitem is never blocked by row revalidation
      const outsideClick = await tool("act").execute({ action: "click", target: { ref: refOutside } }, ctx) as { isError: boolean };
      expect(outsideClick.isError).toBe(false);
      expect(mouseDispatches).toBeGreaterThan(0);

      // A plain block can redraw its only approval button, then reuse it for a different order.
      const approve = /button "승인" \[(ref_[^\]]+)\]/.exec(obsText)?.[1]!;
      const clickOrder = () => tool("act").execute({ action: "click", target: { ref: approve } }, ctx) as Promise<{ isError: boolean; content: { type: string; text?: string }[] }>;
      quantity = "수량 3개";
      approveId = 303;
      mouseDispatches = 0;
      expect((await clickOrder()).isError).toBe(false);
      expect(mouseDispatches).toBeGreaterThan(0);
      mouseDispatches = 0;
      order = "대구 355";
      expect(parseJson(await clickOrder())).toMatchObject({
        error: "browser_ref_row_changed", dispatched: false,
        expectedRow: expect.stringContaining("서울 104"), actualRow: expect.stringContaining("대구 355"),
      });
      expect(mouseDispatches).toBe(0);
    } finally {
      await service.dispose();
    }
  });

  it("A2: observe({ since }) and act/computer({ observe: 'delta' }) return only changed rows, moved-row refs, alerts, and plain text changes without 121-row truncation or read_page(all) scope_mismatch", async () => {
    const rowNames = Array.from({ length: 200 }, (_, i) => `작업 ${i + 1}`);
    const rowStatuses = Array.from({ length: 200 }, () => "대기");
    let alertText = "";
    let clickLogText = "클릭: 없음";
    let liveUrl = "https://tasks.example/list";

    const buildTableAxNodes = () => {
      const nodes: Record<string, unknown>[] = [
        { nodeId: "root", role: { value: "RootWebArea" }, childIds: ["log-div", "tbl", ...(alertText ? ["alert-1"] : [])] },
        { nodeId: "log-div", parentId: "root", role: { value: "generic" }, childIds: ["log-txt"] },
        { nodeId: "log-txt", parentId: "log-div", role: { value: "StaticText" }, name: { value: clickLogText } },
        { nodeId: "tbl", parentId: "root", role: { value: "table" }, childIds: Array.from({ length: 200 }, (_, i) => `r-${i + 1}`) },
      ];
      for (let i = 1; i <= 200; i += 1) {
        const name = rowNames[i - 1]!;
        const status = rowStatuses[i - 1]!;
        nodes.push(
          { nodeId: `r-${i}`, parentId: "tbl", role: { value: "row" }, childIds: [`c1-${i}`, `c2-${i}`, `c3-${i}`] },
          { nodeId: `c1-${i}`, parentId: `r-${i}`, role: { value: "cell" }, childIds: [`t1-${i}`] },
          { nodeId: `t1-${i}`, parentId: `c1-${i}`, role: { value: "StaticText" }, name: { value: name } },
          { nodeId: `c2-${i}`, parentId: `r-${i}`, role: { value: "cell" }, childIds: [`t2-${i}`] },
          { nodeId: `t2-${i}`, parentId: `c2-${i}`, role: { value: "StaticText" }, name: { value: status } },
          { nodeId: `c3-${i}`, parentId: `r-${i}`, role: { value: "cell" }, childIds: [`b-${i}`] },
          { nodeId: `b-${i}`, parentId: `c3-${i}`, role: { value: "button" }, name: { value: "확인" }, backendDOMNodeId: 1000 + i },
        );
      }
      if (alertText) {
        nodes.push({ nodeId: "alert-1", parentId: "root", role: { value: "alert" }, name: { value: alertText } });
      }
      return nodes;
    };

    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", url: liveUrl }, childFrames: [] } };
      if (method === "Accessibility.getFullAXTree") return { nodes: buildTableAxNodes() };
      if (method === "DOM.resolveNode") return { object: { objectId: `obj-${String(params.backendNodeId)}` } };
      if (method === "Input.dispatchMouseEvent") return {};
      if (method === "Runtime.callFunctionOn") {
        const fn = String(params.functionDeclaration ?? "");
        if (fn.includes("isContentEditable")) return { result: { value: { tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null, value: null, text: "확인", attributes: {} } } };
        if (fn.includes("hasBox")) return { result: { value: { connected: true, scrolled: false, hasBox: true } } };
        if (fn.includes("elementFromPoint")) return { result: { value: { ok: true, x: 40, y: 20, scale: 1, disabled: false, hit: { tag: "button", id: null, text: "확인", disabled: false, selector: "button" } } } };
      }
      return undefined;
    }), { deactivate: () => undefined });

    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (id: string) => specs.find((s) => s.id === id)!;
    const caller = { participantId: "agent-a2", spaceId: "commodore:c1", ownerId: "obj-a2" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;

    try {
      // Schema contract: flat single-type schema for Antigravity compatibility
      const observeProps = (tool("observe").parameters as { properties: Record<string, Record<string, unknown>> }).properties;
      const readPageProps = (tool("read_page").parameters as { properties: Record<string, Record<string, unknown>> }).properties;
      expect(observeProps.since?.type).toBe("string");
      expect(observeProps.since?.anyOf).toBeUndefined();
      expect(readPageProps.since?.type).toBe("string");
      expect(readPageProps.since?.anyOf).toBeUndefined();
      const actObserveProp = (tool("act").parameters as { properties: Record<string, { enum?: string[] }> }).properties.observe;
      const computerObserveProp = (tool("computer").parameters as { properties: Record<string, { enum?: string[] }> }).properties.observe;
      expect(actObserveProp?.enum).toEqual(["none", "snapshot", "delta", "screenshot"]);
      expect(computerObserveProp?.enum).toEqual(["none", "snapshot", "delta", "screenshot"]);

      await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", loaderId: "L1", url: liveUrl } } });

      // 1) Initial full observation of 200-row table
      const fullObs = parseJson(await tool("observe").execute({}, ctx) as { content: { type: string; text?: string }[] });
      const o1 = String(fullObs.observationId);
      const fullText = String(fullObs.text);
      const refRow1 = /button "확인" \[(ref_[^\]]+)\] row="작업 1 · 대기"/.exec(fullText)?.[1]!;
      expect(fullObs.refs).toBe(200);
      expect(fullText.length).toBeGreaterThan(8000);
      expect(refRow1).toBeTruthy();

      // 2) Improvement 1: Row 1 swaps to 작업 201 (same node 1001) AND Row 15 becomes 작업 1 (different node 1015) -> BOTH new refs returned
      rowNames[0] = "작업 201";
      rowNames[14] = "작업 1";
      const movedObs = parseJson(await tool("observe").execute({ since: o1 }, ctx) as { content: { type: string; text?: string }[] });
      expect(movedObs.delta).toBe(true);
      expect(movedObs.summary).toEqual({ added: 2, removed: 2, unchanged: 198 });
      const movedText = String(movedObs.text);
      expect(movedText).toContain(`ref_${String(movedObs.observationId)}_1] row="작업 201 · 대기"`);
      expect(movedText).toContain(`ref_${String(movedObs.observationId)}_15] row="작업 1 · 대기"`);
      // Restore row 1 and row 15 for subsequent checks
      rowNames[0] = "작업 1";
      rowNames[14] = "작업 15";
      const oBase = String(parseJson(await tool("observe").execute({}, ctx) as { content: { type: string; text?: string }[] }).observationId);

      // 3) Mutate row 174 + add alert -> observe({ since: oBase }) returns only row 174 (with fresh ref) + alert, >90% smaller
      rowStatuses[173] = "완료";
      alertText = "작업 174가 완료되었습니다.";
      const deltaObs = parseJson(await tool("observe").execute({ since: oBase }, ctx) as { content: { type: string; text?: string }[] });
      expect(deltaObs.delta).toBe(true);
      expect(deltaObs.since).toBe(oBase);
      expect(deltaObs.truncated).toBe(false);
      expect(deltaObs.summary).toEqual({ added: 2, removed: 1, unchanged: 199 });
      expect(deltaObs.alerts).toEqual(['- alert "작업 174가 완료되었습니다."']);
      const deltaText = String(deltaObs.text);
      expect(deltaText).toContain('row="작업 174 · 완료"');
      expect(deltaText).toContain(`ref_${String(deltaObs.observationId)}_174`);
      expect(deltaText).not.toContain('row="작업 1 · 대기"');
      expect(deltaText.length).toBeLessThan(fullText.length * 0.1);

      // 4) Improvement 2 & 3: read_page(filter="all") -> observe({ since: "last" }), read_page({ since: "last" }), and act({ observe: "delta" })
      //    have ZERO scope_mismatch fallback and include non-interactive plain text changes (#click-log)
      const fullReadPage = await tool("read_page").execute({}, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(fullReadPage.isError).toBe(false);
      const refRow2FromReadPage = /button "확인" \[(ref_[^\]]+)\]/.exec(String(fullReadPage.content[0]?.text ?? "").split('StaticText "작업 2"')[1] ?? "")?.[1]!;
      expect(refRow2FromReadPage).toBeTruthy();

      // Unchanged read_page({ since: "last" }) returns compact no-changes delta (not full fallback)
      const unchangedReadDelta = await tool("read_page").execute({ since: "last" }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(unchangedReadDelta.isError).toBe(false);
      expect(String(unchangedReadDelta.content[0]?.text ?? "")).toContain("no changes (201 unchanged)");

      // Mutate row 174 + non-interactive click log after read_page(all) -> observe({ since: "last" }) returns compact delta with textChanges
      rowStatuses[173] = "검토중";
      clickLogText = "클릭: 작업 174";
      const lastDelta = parseJson(await tool("observe").execute({ since: "last" }, ctx) as { content: { type: string; text?: string }[] });
      expect(lastDelta.delta).toBe(true);
      expect(lastDelta.fallback).toBeUndefined();
      expect(lastDelta.truncated).toBe(false);
      expect(lastDelta.textChanges).toEqual(["클릭: 작업 174"]);
      expect(String(lastDelta.text)).toContain('row="작업 174 · 검토중"');
      expect(String(lastDelta.text)).toContain("text changes:\n- 클릭: 작업 174");

      // Re-run read_page(all), then click with act({ observe: "delta" }) -> ZERO scope_mismatch, captures row 174 + click log without 6,000-char truncation
      await tool("read_page").execute({}, ctx);
      rowStatuses[173] = "승인";
      clickLogText = "클릭: 작업 2";
      const actRes = await tool("act").execute({
        action: "click",
        target: { ref: refRow2FromReadPage },
        observe: "delta",
      }, ctx) as { isError: boolean; content: { type: string; text?: string }[] };
      expect(actRes.isError).toBe(false);
      const postObs = parseJson(actRes, 1);
      expect(postObs.delta).toBe(true);
      expect(postObs.fallback).toBeUndefined();
      expect(postObs.truncated).toBe(false);
      expect(postObs.textChanges).toEqual(["클릭: 작업 2"]);
      expect(String(postObs.text)).toContain('row="작업 174 · 승인"');
      expect(String(postObs.text)).toContain(`ref_${String(postObs.observationId)}_174`);

      // 5) Fallbacks: unknown since, filter: "all" from interactive-only base, and document navigation
      const unknownFallback = parseJson(await tool("observe").execute({ since: "o99999" }, ctx) as { content: { type: string; text?: string }[] });
      expect(unknownFallback).toMatchObject({ fallback: "full", fallbackReason: "unknown_observation", since: "o99999" });

      const scopeFallback = parseJson(await tool("observe").execute({ since: String(postObs.observationId), filter: "all" }, ctx) as { content: { type: string; text?: string }[] });
      expect(scopeFallback).toMatchObject({ fallback: "full", fallbackReason: "scope_mismatch" });

      liveUrl = "https://tasks.example/list?page=2";
      desktop.emit({ method: "Page.frameNavigated", sessionId: "view-v3-1", params: { frame: { id: "main", loaderId: "L2", url: liveUrl } } });
      const navFallback = parseJson(await tool("observe").execute({ since: String(postObs.observationId) }, ctx) as { content: { type: string; text?: string }[] });
      expect(navFallback).toMatchObject({ fallback: "full", fallbackReason: "document_changed" });
    } finally {
      await service.dispose();
    }
  });

  it("javascript_tool supports top-level await, top-level return, sync code, async IIFEs, and error propagation without retrying runtime throws", async () => {
    const session = await idleWorkerInspector();
    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (
        method === "Runtime.evaluate"
        || method === "Runtime.callFunctionOn"
        || method === "Runtime.releaseObject"
      ) {
        return session.post(method, params);
      }
      return undefined;
    }), { deactivate: () => undefined });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const jsTool = createBrowserToolSpecs({ service, screenshots: {} as never }).find((s) => s.id === "javascript_tool")!;
    const caller = { participantId: "js-user", spaceId: "commodore:js", ownerId: "obj-js" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;
    const run = async (code: string) =>
      jsTool.execute({ code }, ctx) as Promise<{ isError: boolean; content: { type: string; text?: string }[] }>;

    try {
      await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });

      expect(await run("await Promise.resolve(42)")).toMatchObject({ isError: false, content: [{ text: "42" }] });
      expect(await run("await (Promise.resolve(42))")).toMatchObject({ isError: false, content: [{ text: "42" }] });
      expect(await run("const __tlaX = await Promise.resolve(10); const __tlaY = await Promise.resolve(32); __tlaX + __tlaY"))
        .toMatchObject({ isError: false, content: [{ text: "42" }] });
      expect(await run('const __tlaR = await Promise.resolve("hello"); return __tlaR + " world"; // trailing comment'))
        .toMatchObject({ isError: false, content: [{ text: "hello world" }] });
      expect(parseJson(await run("({ a: await Promise.resolve(1), b: 2 })"))).toEqual({ a: 1, b: 2 });
      expect(await run("let __tlaS = 0; for await (const v of [Promise.resolve(1), Promise.resolve(2)]) { __tlaS += v; } __tlaS"))
        .toMatchObject({ isError: false, content: [{ text: "3" }] });
      expect(await run("const __tlaP = await Promise.resolve(1); Promise.resolve(__tlaP + 1)"))
        .toMatchObject({ isError: false, content: [{ text: "2" }] });
      expect(await run("await Promise.resolve();")).toMatchObject({ isError: false, content: [{ text: "undefined" }] });
      expect(await run("null")).toMatchObject({ isError: false, content: [{ text: "null" }] });

      // Existing sync expressions, sync statements, top-level return, and async IIFE keep working
      expect(await run("1 + 2")).toMatchObject({ isError: false, content: [{ text: "3" }] });
      expect(await run("const __syncA = 5; const __syncB = 7; __syncA * __syncB"))
        .toMatchObject({ isError: false, content: [{ text: "35" }] });
      expect(await run("const __syncR = 5; return __syncR * 2;"))
        .toMatchObject({ isError: false, content: [{ text: "10" }] });
      expect(await run("(async () => { const v = await Promise.resolve(99); return v; })()"))
        .toMatchObject({ isError: false, content: [{ text: "99" }] });
      expect(await run("({ then(resolve) { resolve(42); } })"))
        .toMatchObject({ isError: false, content: [{ text: "42" }] });

      // Async rejection, thenable rejection, sync throw, and runtime Illegal return statement propagate without re-execution
      const asyncErr = await run('await Promise.reject(new Error("boom_async"))');
      expect(asyncErr.isError).toBe(true);
      expect(String(parseJson(asyncErr).message)).toContain("boom_async");

      const thenableErr = await run('({ then(_res, reject) { reject(new Error("boom_thenable")); } })');
      expect(thenableErr.isError).toBe(true);
      expect(String(parseJson(thenableErr).message)).toContain("boom_thenable");

      const syncErr = await run('(() => { throw new Error("boom_sync"); })()');
      expect(syncErr.isError).toBe(true);
      expect(String(parseJson(syncErr).message)).toContain("boom_sync");

      const runtimeIllegalReturn = await run('globalThis.__jsToolEvalCount = (globalThis.__jsToolEvalCount || 0) + 1; eval("return 1")');
      expect(runtimeIllegalReturn.isError).toBe(true);
      expect(String(parseJson(runtimeIllegalReturn).message)).toContain("Illegal return statement");
      expect(await run("globalThis.__jsToolEvalCount")).toMatchObject({ isError: false, content: [{ text: "1" }] });
      await run("delete globalThis.__jsToolEvalCount");
    } finally {
      await service.dispose();
      await session.close();
    }
  });

  it("A5–A8 & A10: accurate navigate errors/main-frame wait, wait_for long-text/lookback/SSE, find ref preservation, bounded console/read_page meta/compare reason, and OOPIF iframe guidance", async () => {
    let navMode: "unsafe" | "refused" | "http500" | "slow" = "unsafe";
    let mainFrameStopped = false;
    const desktop = createV3StubDesktop((method, params) => {
      if (method === "Page.navigate") {
        const url = String(params.url ?? "");
        if (navMode === "unsafe") return { frameId: "main-1", loaderId: "L-unsafe", errorText: "net::ERR_UNSAFE_PORT" };
        if (navMode === "refused") {
          setTimeout(() => {
            desktop.emit({ method: "Network.requestWillBeSent", sessionId: "view-v3-1", params: { requestId: "req-refused", loaderId: "L-refused", frameId: "main-1", type: "Document", request: { url, method: "GET" } } });
            desktop.emit({ method: "Network.loadingFailed", sessionId: "view-v3-1", params: { requestId: "req-refused", loaderId: "L-refused", frameId: "main-1", type: "Document", errorText: "net::ERR_CONNECTION_REFUSED" } });
            desktop.emit({ method: "Page.frameStoppedLoading", sessionId: "view-v3-1", params: { frameId: "main-1" } });
          }, 5);
          return { frameId: "main-1", loaderId: "L-refused" };
        }
        if (navMode === "http500") {
          setTimeout(() => {
            desktop.emit({ method: "Network.requestWillBeSent", sessionId: "view-v3-1", params: { requestId: "req-500", loaderId: "L-500", frameId: "main-1", type: "Document", request: { url, method: "GET" } } });
            desktop.emit({ method: "Network.responseReceived", sessionId: "view-v3-1", params: { requestId: "req-500", loaderId: "L-500", frameId: "main-1", type: "Document", response: { status: 500, statusText: "Internal Server Error", mimeType: "text/html", headers: {} } } });
            desktop.emit({ method: "Network.loadingFinished", sessionId: "view-v3-1", params: { requestId: "req-500", encodedDataLength: 64 } });
            desktop.emit({ method: "Page.loadEventFired", sessionId: "view-v3-1", params: {} });
          }, 5);
          return { frameId: "main-1", loaderId: "L-500" };
        }
        if (navMode === "slow") {
          mainFrameStopped = false;
          setTimeout(() => {
            desktop.emit({ method: "Page.frameStoppedLoading", sessionId: "view-v3-1", params: { frameId: "child-iframe-1" } });
          }, 5);
          setTimeout(() => {
            mainFrameStopped = true;
            desktop.emit({ method: "Network.requestWillBeSent", sessionId: "view-v3-1", params: { requestId: "req-slow", loaderId: "L-slow", frameId: "main-1", type: "Document", request: { url, method: "GET" } } });
            desktop.emit({ method: "Network.responseReceived", sessionId: "view-v3-1", params: { requestId: "req-slow", loaderId: "L-slow", frameId: "main-1", type: "Document", response: { status: 200, statusText: "OK", mimeType: "text/html", headers: {} } } });
            desktop.emit({ method: "Network.loadingFinished", sessionId: "view-v3-1", params: { requestId: "req-slow", encodedDataLength: 128 } });
            desktop.emit({ method: "Page.frameStoppedLoading", sessionId: "view-v3-1", params: { frameId: "main-1" } });
          }, 35);
          return { frameId: "main-1", loaderId: "L-slow" };
        }
      }
      if (method === "Page.getNavigationHistory") {
        return { currentIndex: 0, entries: [{ url: "http://127.0.0.1:4100/xorigin", title: "XOrigin" }] };
      }
      if (method === "Page.getFrameTree") {
        // OOPIF: childFrames is empty even though an Iframe AX node exists
        return { frameTree: { frame: { id: "main-1", url: "http://127.0.0.1:4100/xorigin" }, childFrames: [] } };
      }
      if (method === "Accessibility.getFullAXTree") {
        const nodes: Record<string, unknown>[] = [
          { nodeId: "root", role: { value: "RootWebArea" }, name: { value: "Page" }, childIds: ["oopif", ...Array.from({ length: 1200 }, (_, i) => `b${i}`)] },
          { nodeId: "oopif", parentId: "root", role: { value: "Iframe" }, name: { value: "" }, backendDOMNodeId: 9999 },
        ];
        for (let i = 0; i < 1200; i += 1) {
          nodes.push({ nodeId: `b${i}`, parentId: "root", role: { value: "button" }, name: { value: `Item ${i + 1}` }, backendDOMNodeId: 1000 + i });
        }
        return { nodes };
      }
      if (method === "DOM.resolveNode" && params.backendNodeId === 9999) {
        return { object: { objectId: "obj-oopif" } };
      }
      if (method === "Runtime.callFunctionOn" && params.objectId === "obj-oopif") {
        return {
          result: {
            value: {
              accessible: false,
              opaqueSandbox: false,
              srcOrigin: "http://localhost:4100",
              rawSrc: "http://localhost:4100/one",
              rect: { x: 16, y: 40, width: 300, height: 150 },
            },
          },
        };
      }
      if (method === "DOM.resolveNode" && typeof params.backendNodeId === "number") {
        return { object: { objectId: `obj-${params.backendNodeId}` } };
      }
      if (method === "Runtime.callFunctionOn") {
        return {
          result: {
            value: {
              tag: "button", type: null, editable: false, connected: true, visible: true, enabled: true, checked: null,
              value: null, text: "a".repeat(2000), attributes: {}, textContainsMatches: true,
            },
          },
        };
      }
      return undefined;
    });
    const service = new BrowserService({
      enabled: () => true,
      availability: () => ({ available: true, reason: null, host: "manager" }),
      log: () => {},
      desktop: desktop as unknown as DesktopEngine,
      defaultProfile: { read: () => null, write: () => {} },
    });
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const tool = (name: string) => specs.find((s) => s.id === name)!;
    const ctx = { sessionLabel: OBJECTIVE, participantId: "p1", spaceId: "commodore:c1", ownerId: "op-1", signal: new AbortController().signal } as never;
    try {
      // A6: new-tab navigation propagates unsafe port error instead of ok:true
      navMode = "unsafe";
      const newTabUnsafe = await tool("navigate").execute({ url: "http://127.0.0.1:1/" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(newTabUnsafe.isError).toBe(true);
      expect(parseJson(newTabUnsafe)).toMatchObject({ ok: false, error: "net::ERR_UNSAFE_PORT" });

      // A6: normal connection refused (no Page.navigate errorText, Network.loadingFailed)
      navMode = "refused";
      const refused = await tool("navigate").execute({ url: "http://127.0.0.1:59999/" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(refused.isError).toBe(true);
      expect(parseJson(refused)).toMatchObject({ ok: false, error: "net::ERR_CONNECTION_REFUSED" });

      // A6: HTTP 500 surfaces status & fails
      navMode = "http500";
      const http500 = await tool("navigate").execute({ url: "http://127.0.0.1:4100/nope" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(http500.isError).toBe(true);
      expect(parseJson(http500)).toMatchObject({ ok: false, status: 500, error: "HTTP 500" });

      // A6: subframe completion does not end navigate before main frame stops loading
      navMode = "slow";
      const slowNav = await tool("navigate").execute({ url: "http://127.0.0.1:4100/slow" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(slowNav.isError).toBe(false);
      expect(mainFrameStopped).toBe(true);
      expect(parseJson(slowNav)).toMatchObject({ ok: true, status: 200 });

      // A10: OOPIF iframe exposes origin, rect, and coordinate click/type guidance even when Page.getFrameTree has no childFrames
      const obs = parseJson(await tool("observe").execute({ max_chars: 2000 }, ctx) as { content: { type: string; text: string }[] });
      expect(String(obs.text)).toContain('[cross-origin origin="http://localhost:4100" rect=16,40,300x150; use coordinate click/type via computer or handoff for user input]');
      const firstRef = /button "Item 1" \[(ref_[^\]]+)\]/.exec(String(obs.text))?.[1]!;
      expect(firstRef).toBeTruthy();

      // A7: find reports total matches beyond 40 and preserves earlier observe ref (does not evict 1,200 refs)
      const found = await tool("find").execute({ query: "button" }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(found.isError).toBe(false);
      expect(found.content[0]!.text).toContain("showing 40 of 1200 matches");
      const lookupFirst = await tool("find").execute({ ref: firstRef }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(lookupFirst.isError).toBe(false);
      expect(parseJson(lookupFirst).ref).toBe(firstRef);

      // A8: read_page exposes observationId and fallbackReason; console messages cap giant entries
      const rp = await tool("read_page").execute({ since: "o99999", max_chars: 600 }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(rp.isError).toBe(false);
      expect(rp.content[0]!.text).toMatch(/^\[observationId: o\d+; fallback=full \(unknown_observation\)\]\n/);

      desktop.emit({ method: "Runtime.consoleAPICalled", sessionId: "view-v3-1", params: { type: "log", args: [{ value: "x".repeat(50_000) }] } });
      const consoleOut = await tool("read_console_messages").execute({}, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(consoleOut.isError).toBe(false);
      expect(consoleOut.content[0]!.text.length).toBeLessThan(3_000);
      expect(consoleOut.content[0]!.text).toContain("truncated, 50000 chars total");

      // A5: wait_for matches text beyond 2,000 chars, matches completed request since last action (>2s ago), and ignores EventSource for network_idle_ms
      const longTextWait = parseJson(await tool("wait_for").execute({
        condition: { target: { ref: firstRef }, text_contains: "저장 완료" },
        timeout_ms: 100,
      }, ctx) as { content: { type: string; text: string }[] });
      expect(longTextWait.matched).toBe(true);
      expect((longTextWait.actual as Record<string, unknown>).textContainsMatches).toBeUndefined();

      desktop.emit({ method: "Network.requestWillBeSent", sessionId: "view-v3-1", params: { requestId: "req-sse", loaderId: "L-slow", type: "EventSource", request: { url: "http://127.0.0.1:4100/events", method: "GET" } } });
      const sseIdle = parseJson(await tool("wait_for").execute({ condition: { network_idle_ms: 30 }, timeout_ms: 500 }, ctx) as { content: { type: string; text: string }[] });
      expect(sseIdle.matched).toBe(true);
      expect(sseIdle.pendingCount).toBe(0);
    } finally {
      await service.dispose();
    }
  });

  it("A1: browser_batch normalizes and validates each step with browser_arguments_invalid before execution", async () => {
    const dispatched: string[] = [];
    const service = makeBaseService({
      targetRef: async () => "ref_btn",
      clickRef: async (_op: string, ref: string) => { dispatched.push(`click:${ref}`); return { dispatched: true, x: 10, y: 10, button: "left", clickCount: 1, ref, hit: null, note: null }; },
      formInput: async (_op: string, ref: string, value: unknown) => { dispatched.push(`form:${ref}:${String(value)}`); return { result: "set" }; },
      navigate: async (_op: string, url: string) => { dispatched.push(`nav:${url}`); return { ok: true, error: null, tab: { id: "tab-1", url, title: "" } }; },
      readPage: async () => { dispatched.push("readPage"); return { text: "", observationId: "o1" }; },
      agentTabs: () => ({ space: { id: "default", label: "" }, currentTabId: "tab-1", tabs: [], viewport: { width: 1280, height: 800, preset: "responsive" } }),
    });
    const batch = createBrowserToolSpecs({ service: service as never, screenshots: {} as never }).find((s) => s.id === "browser_batch")!;
    const ctx = { sessionLabel: OBJECTIVE } as never;

    // Unknown target field ("text") must be rejected with step number and 0 clicks dispatched
    const badTarget = await batch.execute({
      actions: [{ name: "act", input: { action: "click", target: { role: "button", text: "취소" } } }],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(badTarget.isError).toBe(true);
    const badTargetBody = parseJson(badTarget);
    expect(badTargetBody.error).toBe("browser_arguments_invalid");
    expect(badTargetBody.step).toBe(1);
    expect(badTargetBody.tool).toBe("act");
    expect(String((badTargetBody.issues as string[])[0] ?? "")).toContain("text");
    expect(dispatched).toEqual([]);

    // Invalid observe args (unknown maxChars, bogus filter) and missing navigate url are rejected
    const badObserve = await batch.execute({
      actions: [{ name: "observe", input: { filter: "bogus", maxChars: 50 } }],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(badObserve.isError).toBe(true);
    expect(parseJson(badObserve).error).toBe("browser_arguments_invalid");

    const missingUrl = await batch.execute({
      actions: [{ name: "navigate", input: {} }],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(missingUrl.isError).toBe(true);
    expect(parseJson(missingUrl).error).toBe("browser_arguments_invalid");
    expect(dispatched).toEqual([]);

    // Normalization (null stripping + numeric value -> string) works inside browser_batch just like standalone MCP
    const normalizedOk = await batch.execute({
      actions: [{ name: "form_input", input: { ref: "ref_qty", value: 42, tabId: null } }],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(normalizedOk.isError).toBe(false);
    expect(dispatched).toEqual(["form:ref_qty:42"]);
  });

  it("A2: form_input and act(fill) reject missing options, non-form controls, and browser-rejected values while allowing empty clear", async () => {
    type MockElement = {
      tagName: string;
      type?: string;
      options?: { value: string; text: string }[];
      _value: string;
      value: string;
      isContentEditable?: boolean;
      readOnly?: boolean;
      matches: (selector: string) => boolean;
      closest: (selector: string) => null;
      focused: boolean;
      events: string[];
      focus: () => void;
      dispatchEvent: (ev: { type: string }) => void;
      getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
      ownerDocument?: { defaultView?: unknown };
    };
    const makeEl = (spec: { tag: string; type?: string; options?: { value: string; text: string }[]; initial?: string; accept?: (v: string) => string }): MockElement => {
      const el: MockElement = {
        tagName: spec.tag.toUpperCase(),
        type: spec.type,
        options: spec.options,
        _value: spec.initial ?? "",
        get value() { return this._value; },
        set value(v: string) { this._value = spec.accept ? spec.accept(v) : v; },
        matches: () => false,
        closest: () => null,
        focused: false,
        events: [],
        focus() { this.focused = true; },
        dispatchEvent(ev) { this.events.push(ev.type); },
        getBoundingClientRect: () => ({ left: 10, top: 10, width: 100, height: 24 }),
      };
      return el;
    };
    const protoSetter = Object.getOwnPropertyDescriptor(Object.defineProperty({}, "value", {
      set(this: MockElement, v: string) { this.value = v; },
      configurable: true,
    }), "value")!;
    const mockWin = {
      HTMLInputElement: { prototype: Object.defineProperty({}, "value", protoSetter) },
      HTMLTextAreaElement: { prototype: Object.defineProperty({}, "value", protoSetter) },
    };
    const elements: Record<string, MockElement> = {
      obj_select: makeEl({ tag: "select", options: [{ value: "free", text: "Free" }, { value: "pro", text: "Pro" }], initial: "free" }),
      obj_date: makeEl({ tag: "input", type: "date", accept: (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v) || v === "" ? v : "") }),
      obj_dt: makeEl({
        tag: "input",
        type: "datetime-local",
        accept: (v) => {
          if (v === "") return "";
          const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(v);
          if (!m) return "";
          const sec = m[3] ?? "00";
          const ms = (m[4] ?? "").replace(/0+$/, "");
          return `${m[1]}T${m[2]}${ms ? `:${sec}.${ms}` : sec === "00" ? "" : `:${sec}`}`;
        },
      }),
      obj_num: makeEl({ tag: "input", type: "number", accept: (v) => (/^-?\d+(\.\d+)?$/.test(v) || v === "" ? v : "") }),
      obj_div: makeEl({ tag: "div" }),
    };
    for (const el of Object.values(elements)) el.ownerDocument = { defaultView: mockWin };

    const refToObj: Record<string, { backendNodeId: number; objectId: string }> = {
      ref_select: { backendNodeId: 1, objectId: "obj_select" },
      ref_date: { backendNodeId: 2, objectId: "obj_date" },
      ref_num: { backendNodeId: 3, objectId: "obj_num" },
      ref_div: { backendNodeId: 4, objectId: "obj_div" },
      ref_dt: { backendNodeId: 5, objectId: "obj_dt" },
    };
    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode") {
        const entry = Object.values(refToObj).find((e) => e.backendNodeId === params?.backendNodeId);
        return { object: { objectId: entry?.objectId } };
      }
      if (method === "Runtime.callFunctionOn") {
        const el = elements[String(params?.objectId)];
        const fnSrc = String(params?.functionDeclaration ?? "");
        const argVal = (params?.arguments as { value?: unknown }[] | undefined)?.[0]?.value;
        const prevWindow = (globalThis as Record<string, unknown>).window;
        const prevEvent = (globalThis as Record<string, unknown>).Event;
        (globalThis as Record<string, unknown>).window = { top: mockWin, ...mockWin };
        (globalThis as Record<string, unknown>).Event = class { constructor(public type: string) {} };
        try {
          const fn = new Function("return (" + fnSrc + ")")() as (this: MockElement, v: unknown) => unknown;
          return { result: { value: fn.call(el!, argVal) } };
        } finally {
          (globalThis as Record<string, unknown>).window = prevWindow;
          (globalThis as Record<string, unknown>).Event = prevEvent;
        }
      }
      if (method === "Runtime.releaseObject") return {};
      return undefined;
    }), { deactivate: () => undefined });
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, host: "desktop", reason: null }), log: () => {}, desktop: desktop as unknown as DesktopEngine, defaultProfile: { read: () => null, write: () => {} } });
    const caller = { participantId: "a2-user", spaceId: "commodore:a2", ownerId: "obj-a2" };
    const ctx = { sessionLabel: OBJECTIVE, ...caller, signal: new AbortController().signal } as never;
    const specs = createBrowserToolSpecs({ service, screenshots: {} as never });
    const formTool = specs.find((s) => s.id === "form_input")!;
    const batchTool = specs.find((s) => s.id === "browser_batch")!;

    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      const op = (service as unknown as { objectiveRecord: (id: string) => { tabs: Map<string, { refs: Map<string, number> }> } }).objectiveRecord(OBJECTIVE);
      const tabRec = op.tabs.get(tab.id)!;
      for (const [ref, entry] of Object.entries(refToObj)) tabRec.refs.set(ref, entry.backendNodeId);

      // Missing select option returns isError: true with available options and stops browser_batch before next step
      const badSelect = await batchTool.execute({
        actions: [
          { name: "form_input", input: { ref: "ref_select", value: "Enterprise", tabId: tab.id } },
          { name: "javascript_tool", input: { code: "1", tabId: tab.id } },
        ],
      }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(badSelect.isError).toBe(true);
      expect(badSelect.content).toHaveLength(2);
      const selectErr = parseJson(badSelect, 1);
      expect(selectErr.error).toBe("browser_control_invalid");
      expect(String(selectErr.message)).toContain("Free");
      expect(String(selectErr.message)).toContain("Pro");

      // A focus handler can lock a field after the initial check but before the native setter.
      const field = elements.obj_num!;
      const focus = field.focus;
      field.focus = () => { field.readOnly = true; };
      const locked = await formTool.execute({ ref: "ref_num", value: 42, tabId: tab.id }, ctx) as { content: { type: string; text: string }[] };
      expect(parseJson(locked)).toMatchObject({ error: "browser_ref_readonly", dispatched: false });
      expect(field.value).toBe("");
      expect(field.events).toEqual([]);
      field.focus = focus;
      field.readOnly = false;

      // Browser-rejected date & number values return isError: true
      const badDate = await formTool.execute({ ref: "ref_date", value: "12/22/2026", tabId: tab.id }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(badDate.isError).toBe(true);
      expect(parseJson(badDate).error).toBe("browser_control_invalid");

      const badNum = await formTool.execute({ ref: "ref_num", value: "abc", tabId: tab.id }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(badNum.isError).toBe(true);
      expect(parseJson(badNum).error).toBe("browser_control_invalid");

      // Valid date + intentional empty-string clear + browser-normalized datetime-local all succeed
      const okDate = await formTool.execute({ ref: "ref_date", value: "2026-12-22", tabId: tab.id }, ctx) as { isError: boolean };
      expect(okDate.isError).toBe(false);
      Object.assign(elements.obj_date!, { isConnected: true, willValidate: true, validity: { valid: false, valueMissing: true } });
      const okClear = await formTool.execute({ ref: "ref_date", value: "", tabId: tab.id }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(okClear.isError).toBe(false);
      expect(parseJson(okClear)).toMatchObject({ result: "set", browserValidity: { valid: false, reason: "valueMissing" } });
      const okDt = await formTool.execute({ ref: "ref_dt", value: "2026-12-22T12:30:00", tabId: tab.id }, ctx) as { isError: boolean };
      expect(okDt.isError).toBe(false);
      expect(elements.obj_dt!.value).toBe("2026-12-22T12:30");
      expect(elements.obj_dt!.events).toEqual(["input", "change"]);
      const badDt = await formTool.execute({ ref: "ref_dt", value: "12/22/2026 12:30", tabId: tab.id }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(badDt.isError).toBe(true);
      expect(parseJson(badDt).error).toBe("browser_control_invalid");

      // Non-form control returns isError: true
      const badDiv = await formTool.execute({ ref: "ref_div", value: "x", tabId: tab.id }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
      expect(badDiv.isError).toBe(true);
      expect(parseJson(badDiv).error).toBe("browser_control_invalid");
    } finally {
      await service.dispose();
    }
  });

  it("A3: clickRef uses getClientRects() for wrapped links and accepts associated <label> hits for visually hidden checkboxes", async () => {
    const makeNode = (tag: string, id: string | null, extras: Record<string, unknown> = {}) => {
      const node: Record<string, unknown> = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        id,
        isConnected: true,
        classList: [],
        getAttribute: () => null,
        closest: () => null,
        contains: (other: unknown) => other === node,
        getRootNode: () => ({ host: null }),
        ...extras,
      };
      return node;
    };
    const pNode = makeNode("p", null);
    const wrappedLink = makeNode("a", "w", {
      // Bounding box center (150, 40) falls on <p>, while getClientRects()[0] center (250, 25) hits <a>
      getBoundingClientRect: () => ({ left: 0, top: 15, width: 300, height: 50, right: 300, bottom: 65 }),
      getClientRects: () => [
        { left: 200, top: 15, width: 100, height: 20, right: 300, bottom: 35 },
        { left: 0, top: 45, width: 80, height: 20, right: 80, bottom: 65 },
      ],
    });
    const htmlNode = makeNode("html", null);
    const labelSpan = makeNode("span", null);
    const hiddenCheckbox = makeNode("input", "agree", {
      type: "checkbox",
      // 1x1 visually hidden box hits <html>, while associated <label> center (60, 90) hits <span> inside <label>
      getBoundingClientRect: () => ({ left: 15, top: 79, width: 1, height: 1, right: 16, bottom: 80 }),
      getClientRects: () => [{ left: 15, top: 79, width: 1, height: 1, right: 16, bottom: 80 }],
    });
    const agreeLabel = makeNode("label", null, {
      control: hiddenCheckbox,
      contains: (other: unknown) => other === agreeLabel || other === labelSpan || other === hiddenCheckbox,
      getBoundingClientRect: () => ({ left: 20, top: 80, width: 80, height: 20, right: 100, bottom: 100 }),
      getClientRects: () => [{ left: 20, top: 80, width: 80, height: 20, right: 100, bottom: 100 }],
    });
    labelSpan.parentElement = agreeLabel;
    hiddenCheckbox.labels = [agreeLabel];

    const mockDoc = {
      defaultView: null as unknown,
      elementFromPoint: (x: number, y: number) => {
        if (x >= 200 && x <= 300 && y >= 15 && y <= 35) return wrappedLink;
        if (x >= 20 && x <= 100 && y >= 80 && y <= 100) return labelSpan;
        if (y < 70) return pNode;
        return htmlNode;
      },
    };
    const mockWin = { innerWidth: 1280, innerHeight: 800, visualViewport: null };
    mockDoc.defaultView = mockWin;
    wrappedLink.ownerDocument = mockDoc;
    hiddenCheckbox.ownerDocument = mockDoc;
    agreeLabel.ownerDocument = mockDoc;

    const objects: Record<string, Record<string, unknown>> = { obj_link: wrappedLink, obj_cb: hiddenCheckbox };
    const dispatchedClicks: { x: number; y: number }[] = [];
    const desktop = Object.assign(createV3StubDesktop((method, params) => {
      if (method === "DOM.resolveNode") return { object: { objectId: params?.backendNodeId === 10 ? "obj_link" : "obj_cb" } };
      if (method === "Runtime.callFunctionOn") {
        const el = objects[String(params?.objectId)];
        const fnSrc = String(params?.functionDeclaration ?? "");
        const prevWindow = (globalThis as Record<string, unknown>).window;
        const prevDoc = (globalThis as Record<string, unknown>).document;
        (globalThis as Record<string, unknown>).window = Object.assign(mockWin, { top: mockWin });
        (globalThis as Record<string, unknown>).document = mockDoc;
        try {
          const fn = new Function("return (" + fnSrc + ")")() as (this: unknown) => unknown;
          return { result: { value: fn.call(el) } };
        } finally {
          (globalThis as Record<string, unknown>).window = prevWindow;
          (globalThis as Record<string, unknown>).document = prevDoc;
        }
      }
      if (method === "Input.dispatchMouseEvent" && params?.type === "mousePressed") {
        dispatchedClicks.push({ x: Number(params.x), y: Number(params.y) });
        return {};
      }
      return undefined;
    }), { deactivate: () => undefined });
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, host: "desktop", reason: null }), log: () => {}, desktop: desktop as unknown as DesktopEngine, defaultProfile: { read: () => null, write: () => {} } });
    const caller = { participantId: "a3-user", spaceId: "commodore:a3", ownerId: "obj-a3" };

    try {
      const tab = await service.createTab(OBJECTIVE, null, "agent", { caller, show: true });
      const op = (service as unknown as { objectiveRecord: (id: string) => { tabs: Map<string, { refs: Map<string, number> }> } }).objectiveRecord(OBJECTIVE);
      op.tabs.get(tab.id)!.refs.set("ref_link", 10);
      op.tabs.get(tab.id)!.refs.set("ref_cb", 11);

      const linkClick = await service.clickRef(OBJECTIVE, "ref_link", {}, tab.id);
      expect(linkClick.dispatched).toBe(true);
      expect(linkClick.x).toBe(250);
      expect(linkClick.y).toBe(25);

      const cbClick = await service.clickRef(OBJECTIVE, "ref_cb", {}, tab.id);
      expect(cbClick.dispatched).toBe(true);
      expect(cbClick.x).toBe(60);
      expect(cbClick.y).toBe(90);
      expect(dispatchedClicks).toEqual([{ x: 250, y: 25 }, { x: 60, y: 90 }]);
    } finally {
      await service.dispose();
    }
  });

  it("A9: coordinate-less computer(scroll) uses target tab viewport override and compare_tabs flags targets missing in both tabs", async () => {
    const wheelPoints: { x: number; y: number }[] = [];
    const service = makeBaseService({
      agentTab: (_id: string, _caller: unknown, tabId: string | null | undefined) => tabId ?? "tab-mobile",
      agentTabs: () => ({
        space: { id: "default", label: "" },
        currentTabId: "tab-mobile",
        tabs: [
          { tabId: "tab-mobile", url: "http://127.0.0.1/scroll", title: "Scroll", current: true, viewportOverride: { width: 375, height: 812, preset: "mobile", touch: true } },
        ],
        viewport: { width: 1280, height: 800, preset: "responsive" },
      }),
      mouse: async (_op: string, ev: { type: string; x: number; y: number }) => {
        if (ev.type === "wheel") wheelPoints.push({ x: ev.x, y: ev.y });
      },
      targetRef: async () => { throw new BrowserPolicyError("browser_target_missing", "not found"); },
    });
    const specs = createBrowserToolSpecs({ service: service as never, screenshots: {} as never });
    const computer = specs.find((s) => s.id === "computer")!;
    const compare = specs.find((s) => s.id === "compare_tabs")!;
    const batch = specs.find((s) => s.id === "browser_batch")!;
    const ctx = { sessionLabel: OBJECTIVE } as never;

    const scrollRes = await computer.execute({ action: "scroll", scroll_amount: 3 }, ctx) as { isError: boolean };
    expect(scrollRes.isError).toBe(false);
    expect(wheelPoints).toEqual([{ x: 187.5, y: 406 }]);

    const missingBoth = await compare.execute({
      left_tab_id: "tab-a",
      right_tab_id: "tab-b",
      kind: "element_state",
      target: { selector: "#definitely-does-not-exist" },
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(missingBoth.isError).toBe(false);
    const body = parseJson(missingBoth);
    expect(body.equal).toBe(false);
    expect(body.matched).toBe(false);
    expect(body.reason).toBe("target_missing_in_both_tabs");
    expect(typeof body.warning).toBe("string");

    // In browser_batch with require_match: true, missing-in-both-tabs stops the batch
    const batchMissing = await batch.execute({
      actions: [{
        name: "compare_tabs",
        require_match: true,
        input: { left_tab_id: "tab-a", right_tab_id: "tab-b", kind: "element_state", target: { selector: "#definitely-does-not-exist" } },
      }],
    }, ctx) as { isError: boolean; content: { type: string; text: string }[] };
    expect(batchMissing.isError).toBe(true);
    const failBody = parseJson(batchMissing, 2);
    expect(failBody.error).toBe("browser_condition_unmet");
    expect(failBody.reason).toBe("target_missing_in_both_tabs");
  });
});
