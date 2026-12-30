import { createWorkbench } from "../features/workbench/host/index.js";
import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeMessage, ClaudeSdk, ClaudeTurn } from "@fleet-console/agent-runtime/claude";
import { MEMORY_STALE_MS, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCommodoreFeature } from "../features/commodore/host/index.js";
import {
  buildConsolidationUserMessage,
  CONSOLIDATION_MAX_REASON,
  createCommodoreMemoryConsolidator,
  evaluateConsolidationGate,
  mergeValidatedBatchDecisions,
  parseAndValidateConsolidationOutput,
  renderBoardSummary,
} from "../features/commodore/host/memory-consolidation.js";
import {
  MAX_MEMORY_BODY,
  MAX_MEMORY_DESCRIPTION,
  MAX_MEMORY_TITLE,
} from "../features/commodore/host/memory.js";
import {
  MEMORY_CONSOLIDATION_MAX_FAILURE_RAW_OUTPUT,
} from "../features/commodore/host/memory-consolidation-store.js";
import {
  CONSOLIDATION_BURST_ADDED_REFS,
  CONSOLIDATION_BURST_CHANGED_REFS,
  CONSOLIDATION_BURST_INTERVAL_MS,
  CONSOLIDATION_INTERVAL_MS,
  CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES,
  CONSOLIDATION_MAX_BOARD_SUMMARY_ITEMS,
  CONSOLIDATION_MAX_CANDIDATES,
  CONSOLIDATION_MAX_INPUT_BYTES,
  CONSOLIDATION_MIN_CHANGED_REFS,
  CONSOLIDATION_MIN_STALE_REFS,
  CONSOLIDATION_PRESSURE_ENTRIES,
  CONSOLIDATION_PRESSURE_THRESHOLD,
  CONSOLIDATION_RETRY_DELAY_MS,
  type MemoryConsolidationInspectedCandidate,
  type MemoryConsolidationInspection,
  type MemoryConsolidationModelInput,
} from "../features/commodore/host/memory-consolidation-types.js";
import { MEMORY_CONSOLIDATION_PROMPT } from "../features/commodore/host/prompt.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, TF_PERSON_QUIET_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { createTaskforceStore } from "../features/commodore/host/taskforce/store.js";
import { createCommodoreTools } from "../features/commodore/host/tools.js";
import {
  createConsoleIsolatedAgentHost,
  type ConsoleIsolatedAgentHost,
  type ConsoleIsolatedOptions,
  type ConsoleResidentAgentHost,
} from "../features/execution/host/agent/console-resident.js";
import type { InternalAgentSession } from "../features/execution/host/agent/agent-session.js";
import type { AgentEvent } from "../features/execution/shared/agent.js";
import type { CommodoreBoardAdapter, CommodoreBoardMemoryEvidence, CommodoreBoardMemorySummaryItem } from "../features/objectives/shared/commodore-board.js";
import { workspaceHash } from "../features/commodore/host/theaters/theater-domain.js";

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeInspection(overrides: Partial<MemoryConsolidationInspection> = {}): MemoryConsolidationInspection {
  return {
    commodoreId: "c1", mode: "auto", inspectedAt: 1_000_000, pendingChangedRefs: [], totalEligibleCount: 0, lastAttemptAt: null, lastNormalChangeAt: null,
    baselineAt: 1_000_000,
    lastSuccessAt: 1_000_000,
    lastFailureAt: null,
    consecutiveFailures: 0,
    nextRetryAt: null,
    pendingChangedCount: 0,
    pendingAddedCount: 0,
    staleRecheckCount: 0,
    candidates: [],
    ...overrides,
  };
}

function makeFakeClaudeSdk(startTurn: (turn: ClaudeTurn) => Promise<unknown>) {
  return { startTurn: vi.fn(startTurn), dispose: vi.fn(async () => undefined) } as unknown as ClaudeSdk;
}

/** 보드 요약 포트만 쓰는 정리용 보드. */
function summaryBoard(boardSummary: NonNullable<CommodoreBoardAdapter["boardSummary"]>, extra: Partial<CommodoreBoardAdapter> = {}): CommodoreBoardAdapter {
  return {
    tools: () => [],
    watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => true, brief: () => null, attribute: (t) => t, dispose: () => {} }),
    objective: () => null,
    boardSummary,
    ...extra,
  };
}

/** 한 줄이 2KB 가까운 보드 요약 항목 — 24KiB 상한을 줄 경계에서 자르게 만든다(한글·이모지·비밀값·홈 경로 포함). */
function heavyBoardItems(count: number, newest: number): CommodoreBoardMemorySummaryItem[] {
  return Array.from({ length: count }, (_, i) => ({
    objectiveId: `obj-${i}`,
    title: `${i === 0 ? "Open overhaul\nsk-abcdefghijklmnop /Users/alice/repo " : ""}보드 목표 ${i} 😀 ${"장기 개편 작업 제목 ".repeat(12)}`,
    status: i < 3 ? "open" as const : i % 2 ? "done" as const : "archived" as const,
    updatedAt: newest - i * 86_400_000,
    prs: [0, 1, 2, 3].map((k) => ({ number: 3000 + i * 4 + k, state: (["open", "merged", "closed"] as const)[k % 3], title: "병합된 PR 제목 😀 ".repeat(10) })),
  }));
}

function streamMessages(messages: readonly ClaudeMessage[]) {
  return {
    close() {},
    getContextUsage: async () => null,
    async *[Symbol.asyncIterator]() {
      yield* messages;
    },
  };
}

describe("commodore fleet-memory consolidation execution policy", () => {
  it("enforces full-sweep 7d normal / 3d burst / growth / capacity pressure boundaries and single 6h failure retry cap", () => {
    const t0 = 10_000_000;
    const candidate: MemoryConsolidationInspectedCandidate = {
      waitingSince: t0,
      ref: "lessons/deploy/retry",
      version: "sha256:v1",
      branch: "lessons",
      topic: "deploy",
      slug: "retry",
      reasons: ["dirty"],
      updated: t0,
      verified: t0,
      stale: false,
    };

    // 초기 baseline 없으면 자동 실행 차단(fail-closed).
    expect(evaluateConsolidationGate(makeInspection({ baselineAt: Number.NaN, lastSuccessAt: null, pendingChangedCount: 30, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "no_baseline" });

    // 3일 최소 하한 미만이면 다량 변경·증가가 있어도 차단.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_BURST_CHANGED_REFS, pendingAddedCount: CONSOLIDATION_BURST_ADDED_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS - 1))
      .toEqual({ eligible: false, reason: "interval_not_elapsed" });

    // 3일~7일 구간: 일반 임계치(변경 10건)는 7일까지 대기, 급증(변경 20건 / 신규 증가 15건 / 160개 이상+5건)만 조기 실행.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "interval_not_elapsed" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_BURST_CHANGED_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_BURST_ADDED_REFS, pendingAddedCount: CONSOLIDATION_BURST_ADDED_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, totalEligibleCount: CONSOLIDATION_PRESSURE_ENTRIES, pendingChangedCount: CONSOLIDATION_PRESSURE_THRESHOLD, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, totalEligibleCount: CONSOLIDATION_PRESSURE_ENTRIES - 1, pendingChangedCount: CONSOLIDATION_PRESSURE_THRESHOLD, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "interval_not_elapsed" });

    // 기본 7일 주기: 변경 10건 미만 + stale 10건 미만(예: stale 1건만)은 전체 정리를 돌리지 않음.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS - 1, staleRecheckCount: CONSOLIDATION_MIN_STALE_REFS - 1, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "below_threshold" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 0, staleRecheckCount: 1, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "below_threshold" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 0, staleRecheckCount: CONSOLIDATION_MIN_STALE_REFS, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });

    // 후보가 없으면 자동·수동 모두 모델을 호출하지 않는다.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "no_candidates" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, candidates: [] }), "manual", t0))
      .toEqual({ eligible: false, reason: "no_candidates" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, candidates: [candidate] }), "manual", t0))
      .toEqual({ eligible: true, trigger: "manual" });

    // 1차 실패: 6시간 - 1ms 대기, 정확히 6시간 뒤 1회 재시도 허용.
    const failedAt = t0 + CONSOLIDATION_INTERVAL_MS;
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: failedAt, consecutiveFailures: 1, nextRetryAt: failedAt + CONSOLIDATION_RETRY_DELAY_MS, candidates: [candidate] }), "auto", failedAt + CONSOLIDATION_RETRY_DELAY_MS - 1))
      .toEqual({ eligible: false, reason: "retry_wait" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: failedAt, consecutiveFailures: 1, nextRetryAt: failedAt + CONSOLIDATION_RETRY_DELAY_MS, candidates: [candidate] }), "auto", failedAt + CONSOLIDATION_RETRY_DELAY_MS))
      .toEqual({ eligible: true, trigger: "retry" });

    // 2차 연속 실패(1회 재시도 소진): 새 변경 없이는 7일 지나도 차단, 새 변경이 있어도 7일 대기 후 일반 임계치 충족 시 재개.
    const retryFailedAt = failedAt + CONSOLIDATION_RETRY_DELAY_MS;
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_RETRY_DELAY_MS))
      .toEqual({ eligible: false, reason: "retry_exhausted" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "retry_exhausted" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, lastNormalChangeAt: retryFailedAt + 1_000, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: CONSOLIDATION_BURST_CHANGED_REFS, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_BURST_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "retry_wait" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, lastNormalChangeAt: retryFailedAt + 1_000, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: CONSOLIDATION_MIN_CHANGED_REFS, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
  });

  it("validates consolidation JSON contract: accepts exact contract examples with optional wrappers/extra metadata, allows actions without evidenceIds, enforces once-per-batch refs, and blocks sources/links patches", () => {
    const promptMessage = buildConsolidationUserMessage({
      runId: "run-contract",
      trigger: "manual",
      now: "2026-12-01T00:00:00.000Z",
      scope: "all",
      batch: { index: 1, total: 2 },
      maxCandidates: CONSOLIDATION_MAX_CANDIDATES,
      index: "# fleet-memory\n\n## person\n",
      candidates: [],
      evidence: [],
    });
    const contractHeader = promptMessage.slice(0, promptMessage.lastIndexOf("\n"));
    expect(contractHeader).toContain('"op":"merge"');
    expect(contractHeader).toContain('"targetRef"');
    expect(contractHeader).toContain('"sourceRefs"');
    expect(contractHeader).toContain('"patch":{"title":"...","description":"...","why":"...","how":"..."}');
    expect(contractHeader).toContain(`title <= ${MAX_MEMORY_TITLE} characters`);
    expect(contractHeader).toContain(`description <= ${MAX_MEMORY_DESCRIPTION} characters`);
    expect(contractHeader).toContain(`why <= ${MAX_MEMORY_BODY} characters`);
    expect(contractHeader).toContain(`how <= ${MAX_MEMORY_BODY} characters`);
    expect(contractHeader).toContain(`reason <= ${CONSOLIDATION_MAX_REASON} characters`);
    expect(contractHeader).toContain("include only changed fields in patch");
    expect(contractHeader).toContain('"reason"');
    expect(contractHeader).toContain('"evidenceIds"');
    // 계약 예시에 "?"가 붙은 JSON 키가 들어가면 strict patchSchema가 거절한다.
    expect(contractHeader).not.toMatch(/"[^"]+\?"\s*:/);
    const serializedPromptInput = JSON.parse(promptMessage.slice(promptMessage.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
    expect(serializedPromptInput).toMatchObject({
      scope: "all",
      batch: { index: 1, total: 2 },
      index: "# fleet-memory\n\n## person\n",
    });

    // 계약 헤더의 merge/update 예시 줄에서 <ref>/<id> 자리표시자만 치환해도 그대로 파서를 통과한다.
    const contractMergeLine = contractHeader.split("\n").find((line) => line.startsWith('- {"op":"merge"'))!.slice(2);
    const contractUpdateLine = contractHeader.split("\n").find((line) => line.startsWith('- {"op":"update"'))!.slice(2);
    const literalContractOutput = JSON.stringify({
      summary: "Contract literal examples",
      actions: [
        JSON.parse(contractMergeLine.replace('"<ref>"', '"lessons/ci/dup-a"').replace('"<ref>"', '"lessons/ci/dup-b"').replace('"<id>"', '"objective:obj-1"')),
        JSON.parse(contractUpdateLine.replace('"<ref>"', '"theater/repo/stale-one"').replace('"<id>"', '"objective:obj-2"')),
      ],
    });
    const parsedLiteralContract = parseAndValidateConsolidationOutput(
      literalContractOutput,
      [
        { ref: "lessons/ci/dup-a", stale: false },
        { ref: "lessons/ci/dup-b", stale: false },
        { ref: "theater/repo/stale-one", stale: true },
      ],
      [
        { locator: "obj-1", model: { id: "objective:obj-1", kind: "objective" as const, at: "2026-12-01T00:00:00.000Z", objectiveId: "obj-1", relatedRefs: ["lessons/ci/dup-a", "lessons/ci/dup-b"], excerpt: "CI" } },
        { locator: "obj-2", model: { id: "objective:obj-2", kind: "objective" as const, at: "2026-12-02T00:00:00.000Z", objectiveId: "obj-2", relatedRefs: ["theater/repo/stale-one"], excerpt: "Layout" } },
      ],
    );
    expect(parsedLiteralContract.actions.map((a) => a.op)).toEqual(["merge", "update"]);
    const candidates = [
      { ref: "lessons/ci/dup-a", stale: false },
      { ref: "lessons/ci/dup-b", stale: false },
      { ref: "theater/repo/stale-one", stale: true },
      { ref: "crew/plan/stale-two", stale: true },
      { ref: "person/delegation/old-overnight", stale: false },
    ];
    const evidence = [
      {
        locator: "obj-1",
        model: { id: "objective:obj-1", kind: "objective" as const, at: "2026-12-01T00:00:00.000Z", objectiveId: "obj-1", relatedRefs: ["lessons/ci/dup-a", "lessons/ci/dup-b"], excerpt: "CI retry rule" },
      },
      {
        locator: "obj-2",
        model: { id: "objective:obj-2", kind: "objective" as const, at: "2026-12-02T00:00:00.000Z", objectiveId: "obj-2", relatedRefs: ["theater/repo/stale-one"], excerpt: "Confirmed layout" },
      },
    ];

    const valid = parseAndValidateConsolidationOutput(
      JSON.stringify({
        summary: "Merged duplicate CI lesson, deleted obsolete note, and verified stale item",
        extraMeta: "ignored",
        actions: [
          { op: "merge", targetRef: "lessons/ci/dup-a", sourceRefs: ["lessons/ci/dup-b"], patch: { title: "CI retry rule" }, reason: "Semantic duplicate", evidenceIds: ["objective:obj-1"], note: "extra-ignored" },
          // 중복 사용된 ref는 무시한다.
          { op: "delete", ref: "lessons/ci/dup-b", reason: "Duplicate", evidenceIds: ["objective:obj-1"] },
          // 후보 밖 ref는 무시한다.
          { op: "delete", ref: "person/style/outside-batch", reason: "Outside batch" },
          // 근거 ID 없이도 delete·verify를 보류하거나 강등하지 않고 사유를 보존한다.
          { op: "delete", ref: "person/delegation/old-overnight", reason: "One-off overnight delegation already finished" },
          { op: "verify", ref: "theater/repo/stale-one", reason: "Still accurate", evidenceIds: ["objective:obj-1"] },
          // crew/plan/stale-two는 생략 -> 자동으로 keep_unverified 보충.
        ],
      }),
      candidates,
      evidence,
    );

    expect(valid.actions).toEqual([
      { op: "merge", targetRef: "lessons/ci/dup-a", sourceRefs: ["lessons/ci/dup-b"], patch: { title: "CI retry rule" }, reason: "Semantic duplicate", evidenceIds: ["objective:obj-1"] },
      { op: "delete", ref: "person/delegation/old-overnight", reason: "One-off overnight delegation already finished", evidenceIds: [] },
      { op: "verify", ref: "theater/repo/stale-one", reason: "Still accurate", evidenceIds: [] },
      { op: "keep_unverified", ref: "crew/plan/stale-two", reason: "not_confirmed" },
    ]);
    // 감사 기록용 citedEvidence는 원문 발췌 없이 id·kind·locator·refs만 남긴다.
    expect(valid.citedEvidence).toEqual([
      { id: "objective:obj-1", kind: "objective", locator: "obj-1", refs: ["lessons/ci/dup-a", "lessons/ci/dup-b"] },
    ]);

    // 앞뒤 설명 문장 + 코드 펜스 래핑, 그리고 evidenceIds 생략 계약 예시도 스키마를 통과한다.
    const fencedWithProse = [
      "Here is the consolidation result:",
      "```json",
      JSON.stringify({
        summary: "Reviewed batch",
        actions: [
          { op: "update", ref: "lessons/ci/dup-a", patch: { description: "Updated summary" }, reason: "Clarified wording", evidenceIds: ["objective:obj-1"] },
          { op: "delete", ref: "lessons/ci/dup-b", reason: "Retired one-off note" },
          { op: "keep_unverified", ref: "theater/repo/stale-one", reason: "Needs later check" },
          { op: "keep", ref: "crew/plan/stale-two", reason: "Still relevant" },
        ],
      }),
      "```",
      "End of summary.",
    ].join("\n");
    const parsedFenced = parseAndValidateConsolidationOutput(fencedWithProse, candidates, evidence);
    expect(parsedFenced.summary).toBe("Reviewed batch");
    expect(parsedFenced.actions).toContainEqual({
      op: "update",
      ref: "lessons/ci/dup-a",
      patch: { description: "Updated summary" },
      reason: "Clarified wording",
      evidenceIds: ["objective:obj-1"],
    });
    expect(parsedFenced.actions).toContainEqual({
      op: "keep_unverified",
      ref: "theater/repo/stale-one",
      reason: "Needs later check",
    });

    // 펜스 없이 앞뒤 문장이 붙은 JSON 객체(문자열 내부 중괄호 포함)도 추출한다.
    const bareWithProse = `Plan output:\n${JSON.stringify({
      actions: [
        { op: "verify", ref: "theater/repo/stale-one", reason: "Matches {current} layout", evidenceIds: ["objective:obj-2"] },
      ],
    })}\nDone.`;
    const parsedBare = parseAndValidateConsolidationOutput(bareWithProse, candidates, evidence);
    expect(parsedBare.actions).toContainEqual({
      op: "verify",
      ref: "theater/repo/stale-one",
      reason: "Matches {current} layout",
      evidenceIds: ["objective:obj-2"],
    });

    // summary가 한도를 넘어도 실패하지 않고 잘라서 사용하며, 개별 action 위반(reason 누락·patch.links·description 초과)은 해당 action만 held로 기록한다.
    const partialBad = parseAndValidateConsolidationOutput(
      JSON.stringify({
        summary: "S".repeat(1_500),
        actions: [
          { op: "delete", ref: "lessons/ci/dup-a" },
          { op: "update", ref: "lessons/ci/dup-b", patch: { title: "Ok", links: ["person/style/tone"] }, reason: "Try link edit" },
          { op: "delete", ref: "person/delegation/old-overnight", reason: "Expired one-off" },
        ],
      }),
      candidates,
      evidence,
    );
    expect(partialBad.summary.length).toBe(1_000);
    expect(partialBad.heldActions).toHaveLength(2);
    expect(partialBad.heldActions[0]!.reason).toContain("actions.0.reason:");
    expect(partialBad.heldActions[1]!.reason).toContain("actions.1.patch:");
    expect(partialBad.actions).toContainEqual({
      op: "delete",
      ref: "person/delegation/old-overnight",
      reason: "Expired one-off",
      evidenceIds: [],
    });

    // actions 배열이 없거나 배열이 아니면 전체 실패한다.
    expect(() => parseAndValidateConsolidationOutput(
      JSON.stringify({ summary: "Missing actions" }),
      candidates,
      evidence,
    )).toThrow("invalid_consolidation_output");
  });

  it("isolates dedicated consolidation sessions with account homes, disposable cwd, no tools or ambient MCP, and auto-memory off", async () => {
    const fakeHome = makeTempDir("fleet-isolated-home-");
    const claudeHome = path.join(fakeHome, ".claude");
    await fsp.mkdir(claudeHome, { recursive: true });
    await fsp.writeFile(path.join(claudeHome, ".mcp.json"), JSON.stringify({ mcpServers: { ambient_user_mcp: { command: "echo" } } }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeHome);
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("USERPROFILE", fakeHome);

    let capturedSdkOptions: Record<string, unknown> | undefined;
    const turns: ClaudeTurn[] = [];
    const engine = makeFakeClaudeSdk(async (turn) => {
      turns.push(turn);
      return streamMessages([
        { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: '{"summary":"ok","actions":[]}' } } },
        { type: "result", is_error: false },
      ]);
    });

    const accountHome = path.join(fakeHome, "agent-runtime", "claude", "accounts", "c1");
    await fsp.mkdir(accountHome, { recursive: true });
    const host = createConsoleIsolatedAgentHost({
      runtimes: { homes: { resolve: async (provider) => {
        expect(provider).toBe("claude");
        return { home: accountHome };
      }, revision: () => 0 } },
      resolveExecutablePath: async () => "/installed/claude",
      createSdk: async (sdkOptions) => {
        capturedSdkOptions = sdkOptions as unknown as Record<string, unknown>;
        return engine;
      },
    });

    // 상주·도구·자동 메모리 허용 옵션은 즉시 거절한다.
    await expect(host.createSession({
      model: "sonnet",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      settlement: "result-required",
      timeoutMs: 10_000,
      autoMemoryEnabled: true as never,
    })).rejects.toThrow("isolated_options_invalid");
    await expect(host.createSession({
      model: "sonnet",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      settlement: "result-required",
      timeoutMs: 10_000,
      autoMemoryEnabled: false,
      tools: { builtins: ["Read"] as never },
    })).rejects.toThrow("isolated_options_invalid");

    const session = await host.createSession({
      model: "sonnet",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      settlement: "result-required",
      timeoutMs: 10_000,
      maxTurns: 1,
      autoMemoryEnabled: false,
      tools: { builtins: [], custom: [] },
    });
    await session.send("data");
    const scratch = turns[0]!.cwd!;
    expect((await fsp.stat(scratch)).isDirectory()).toBe(true);
    expect(scratch).not.toBe(claudeHome);
    expect(scratch).not.toBe(accountHome);
    expect(capturedSdkOptions?.home).toEqual({ kind: "subscription", configDir: accountHome });
    expect(capturedSdkOptions?.allowAmbientMcpServers).toBeUndefined();
    expect(capturedSdkOptions?.autoMemoryEnabled).toBe(false);
    expect(turns[0]).toMatchObject({ tools: [], allowedTools: [], mcpServers: {}, permissionMode: "dontAsk" });
    await session.dispose();
    await expect(fsp.stat(scratch)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fsp.stat(accountHome)).isDirectory()).toBe(true);

    // 격리 Claude 정리 실행 — 보드 요약(최대 120건)은 입력 데이터로만 실리고 도구 0·자동 메모리 꺼짐은 그대로다.
    const claudeCommDir = path.join(fakeHome, "comm-claude");
    await fsp.mkdir(claudeCommDir, { recursive: true });
    const claudeStore = createCommodoreStore({ dirOf: () => claudeCommDir, theatersOf: () => [{ path: fakeHome }], theaterIdsOf: () => ["t1"], emit: () => {} });
    claudeStore.memory.save("c-claude", { branch: "lessons", topic: "proxy", slug: "legacy-proxy", title: "Legacy proxy workaround", description: "Desc", why: "Why", how: "How", sources: [] });
    const summaryLimits: (number | undefined)[] = [];
    const proxyItem: CommodoreBoardMemorySummaryItem = { objectiveId: "obj-proxy", title: "Retire legacy proxy", status: "done", updatedAt: Date.UTC(2026, 11, 1), prs: [{ number: 3058, state: "merged", title: "Remove legacy proxy" }] };
    const claudeConsolidator = createCommodoreMemoryConsolidator({
      store: claudeStore,
      isolatedAgent: host,
      board: () => summaryBoard((_commodoreId, options) => {
        summaryLimits.push(options?.limit);
        return [proxyItem, ...Array.from({ length: 129 }, (_, i) => ({ ...proxyItem, objectiveId: `o${i + 1}`, title: `Objective ${i + 1}`, prs: [] }))];
      }),
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
    });
    const turnsBefore = turns.length;
    expect(claudeConsolidator.requestManual("c-claude").status).toBe("started");
    await vi.waitFor(() => expect(claudeConsolidator.isRunning("c-claude")).toBe(false));
    expect(claudeStore.memoryConsolidation.listRuns("c-claude").at(-1)).toMatchObject({ outcome: "ok" });
    expect(summaryLimits).toEqual([CONSOLIDATION_MAX_BOARD_SUMMARY_ITEMS]);
    expect(turns).toHaveLength(turnsBefore + 1);
    expect(turns.at(-1)).toMatchObject({ tools: [], allowedTools: [], mcpServers: {}, permissionMode: "dontAsk" });
    expect(capturedSdkOptions?.autoMemoryEnabled).toBe(false);
    const sentPrompt = JSON.stringify(turns.at(-1)!.prompt);
    expect(sentPrompt).toContain("- [2026-12-01] [done] Retire legacy proxy | PR #3058(merged): Remove legacy proxy");
    expect(sentPrompt).toMatch(/\[done\] Objective 119(?!\d)/u);
    expect(sentPrompt).not.toMatch(/\[done\] Objective 120(?!\d)/u);
    await claudeConsolidator.dispose();
    await host.dispose();

    // Antigravity 런타임도 사용자 ~/.gemini 대신 격리 geminiDir과 tools:[], inheritMcp:false 프로필을 사용한다.
    const agyDir = path.join(fakeHome, "fleet-agy");
    const profileReceipt = path.join(fakeHome, "agy-profile.txt");
    const agyHost = createConsoleIsolatedAgentHost({
      resolveExecutablePath: async () => { throw new Error("unexpected_claude"); },
      runtimes: {
        homes: { resolve: async (provider) => {
          if (provider === "codex") return { home: path.join(fakeHome, "fleet-codex") };
          expect(provider).toBe("antigravity");
          return { home: agyDir };
        }, revision: () => 0 },
        stdio: {
          agyExecutableOverride: () => process.execPath,
          spawnProcess: ({ args }) => {
            expect(args[args.indexOf("--gemini-dir") + 1]).toBe(agyDir);
            const agentName = args[args.indexOf("--agent") + 1]!;
            expect(agentName).toMatch(/^fleet-isolated-/);
            expect(args).toContain("--process-per-session");
            return spawn(process.execPath, ["-e", `
              const fs = require("node:fs");
              const path = require("node:path");
              require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
                const { id, method, params } = JSON.parse(line);
                if (method === "session/new") {
                  const profile = path.join(params.additionalDirectories.at(-1), ".agents", "agents", process.argv[1] + ".md");
                  const text = fs.readFileSync(profile, "utf8");
                  if (!text.includes("tools: []") || !text.includes("inheritMcp: false") || !text.includes("subagent: false")) process.exit(2);
                  fs.writeFileSync(process.argv[2], profile);
                }
                if (method === "session/prompt") {
                  process.stdout.write(JSON.stringify({
                    jsonrpc: "2.0",
                    method: "session/update",
                    params: { sessionId: "iso-agy", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: '{"summary":"ok","actions":[]}' } } },
                  }) + "\\n");
                  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } }) + "\\n");
                  return;
                }
                const result = method === "initialize"
                  ? { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { additionalDirectories: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } } }
                  : { sessionId: "iso-agy", configOptions: [{ id: "model", currentValue: "gemini-4-neon" }, { id: "thought_level", currentValue: "medium" }] };
                process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
              });
            `, agentName, profileReceipt], { stdio: ["pipe", "pipe", "pipe"] });
          },
        },
      },
    });
    const agyCommDir = path.join(fakeHome, "comm-agy");
    await fsp.mkdir(agyCommDir, { recursive: true });
    const agyStore = createCommodoreStore({
      dirOf: () => agyCommDir,
      theatersOf: () => [{ path: fakeHome }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
    });
    agyStore.memory.save("c-agy", {
      branch: "lessons",
      topic: "ci",
      slug: "agy-item",
      title: "Agy item",
      description: "Desc",
      why: "Why",
      how: "How",
      sources: [{ objectiveId: "obj-agy", title: "Obj Agy" }],
    });
    const agyCreateSpy = vi.spyOn(agyHost, "createSession");
    const agyConsolidator = createCommodoreMemoryConsolidator({
      store: agyStore,
      isolatedAgent: agyHost,
      board: () => null,
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "antigravity--gemini-4-neon" }),
    });
    const agyStarted = agyConsolidator.requestManual("c-agy");
    expect(agyStarted.status).toBe("started");
    await vi.waitFor(() => expect(agyConsolidator.isRunning("c-agy")).toBe(false));
    expect(agyCreateSpy).toHaveBeenCalledTimes(1);
    expect(agyCreateSpy.mock.calls[0]![0].maxTurns).toBeUndefined();
    expect(agyCreateSpy.mock.calls[0]![0].maxBudgetUsd).toBeUndefined();
    expect(agyStore.memoryConsolidation.listRuns("c-agy").at(-1)).toMatchObject({ outcome: "ok" });
    const profilePath = await fsp.readFile(profileReceipt, "utf8");
    expect(profilePath).toContain(path.join(".agents", "agents", "fleet-isolated-"));
    await expect(fsp.stat(profilePath)).rejects.toMatchObject({ code: "ENOENT" });
    await agyConsolidator.dispose();

    // Codex는 내장 도구를 전부 차단할 수 없으므로 일반 에이전트로 대신 실행하지 않는다.
    await expect(agyHost.createSession({
      model: "codex--gpt-6.3-astra",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      settlement: "result-required",
      timeoutMs: 10_000,
      autoMemoryEnabled: false,
      tools: { builtins: [], custom: [] },
    })).rejects.toMatchObject({ code: "unsupported" });
    await agyHost.dispose();
  });

  it("runs full sweep after a normal idle turn including person entries, skips quiet TF turns, deduplicates concurrent triggers, preempts on person message, caps failure retries, and supports chat tool + route manual trigger", async () => {
    vi.useFakeTimers();
    try {
    const dir = makeTempDir("fleet-commodore-consolidate-");
    let clock = 1_700_000_000_000;
    const commodoreId = "00000000-0000-4000-8000-000000000001";
    const peerCommodoreId = "00000000-0000-4000-8000-000000000002";
    const commDir = path.join(dir, "commodore", commodoreId);
    fs.mkdirSync(commDir, { recursive: true });
    const tfStore = createTaskforceStore({ root: path.join(dir, "taskforces"), emit: () => {}, now: () => clock });

    const store = createCommodoreStore({
      dirOf: (id) => (id === commodoreId ? commDir : null),
      commodoreIds: () => [commodoreId],
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });

    // person 1개 + lessons 12개 생성 -> 전체 13개(목차+본문, person 포함)가 한 번에 전달된다.
    const personEntry = store.memory.save(commodoreId, {
      branch: "person",
      topic: "style",
      slug: "concise",
      title: "Be concise",
      description: "Person preference",
      why: "User asked directly",
      how: "Keep replies short",
    });
    clock += 1_000;
    const saved: MemoryEntry[] = [];
    for (let i = 1; i <= 12; i += 1) {
      saved.push(store.memory.save(commodoreId, {
        branch: "lessons",
        topic: "ci",
        slug: `rule-${i}`,
        title: `CI Rule ${i}`,
        description: `Desc ${i}`,
        why: `Why ${i}`,
        how: `How ${i}`,
        sources: [{ objectiveId: `obj-${i}`, title: `Objective ${i}` }],
      }));
    }

    const originalVersion = store.memory.inspect(commodoreId, saved[0]!.ref).version;

    const boardEvidence: CommodoreBoardMemoryEvidence[] = saved.map((entry, idx) => ({
      objectiveId: `obj-${idx + 1}`,
      title: `Objective ${idx + 1}`,
      status: "done",
      updatedAt: clock,
      summary: `status=done | decision: CI Rule ${idx + 1} verified`,
    }));

    const board: CommodoreBoardAdapter = {
      tools: () => [],
      watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => true, brief: () => null, attribute: (t) => t, dispose: () => {} }),
      objective: (_cid, id) => ({ id, commodoreId, title: id }),
      memoryEvidence: (_cid, ids) => boardEvidence.filter((item) => ids.includes(item.objectiveId)),
    };

    const appliedPlans = vi.spyOn(store.memoryConsolidation, "applyPlan").mock.calls;
    const recordedFailures = vi.spyOn(store.memoryConsolidation, "recordRunFailure").mock.calls;
    const recordedDeferred = vi.spyOn(store.memoryConsolidation, "recordRunDeferred").mock.calls;

    // 격리 세션 mock (제어 가능)
    let nextIsolatedBehavior: (input: string, opts: ConsoleIsolatedOptions) => Promise<void> = async (_input, opts) => {
      opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "Verified rule-1", actions: [{ op: "verify", ref: "lessons/ci/rule-1", reason: "Confirmed by obj-1", evidenceIds: ["objective:obj-1"] }] }) });
      opts.onEvent?.({ kind: "result", isError: false, source: "message" });
    };
    const isolatedCalls: { options: ConsoleIsolatedOptions; input: string; cancelled: boolean; disposed: boolean }[] = [];
    const isolatedAgent: ConsoleIsolatedAgentHost = {
      async createSession(options) {
        const record = { options, input: "", cancelled: false, disposed: false };
        isolatedCalls.push(record);
        const session: InternalAgentSession = {
          async send(input) {
            record.input = typeof input === "string" ? input : JSON.stringify(input);
            await nextIsolatedBehavior(record.input, options);
          },
          cancel() {
            record.cancelled = true;
            options.onEvent?.({ kind: "cancelled" });
          },
          async dispose() {
            record.disposed = true;
          },
        };
        return session;
      },
    };

    // 상주 사령관 세션 mock
    let residentTurns = 0;
    let onResidentTurn: ((tools: readonly { name: string; execute: (args: unknown, ctx: { cwd: string }) => Promise<unknown> }[]) => Promise<void>) | undefined;
    const residentAgent: ConsoleResidentAgentHost = {
      async createSession(options) {
        const customTools = (options.tools?.custom ?? []).flatMap((group) => group.tools);
        return {
          async send() {
            residentTurns += 1;
            await onResidentTurn?.(customTools);
            options.onEvent?.({ kind: "text", text: "Done." });
            options.onEvent?.({ kind: "result", isError: false, source: "message" });
          },
          cancel() {},
          steer: () => false,
          contextUsage: async () => null,
          async dispose() {},
        };
      },
    };

    // 2) 정상 배선 supervisor
    const supervisor = createCommodoreSupervisor({
      store,
      agent: residentAgent,
      isolatedAgent,
      taskforce: tfStore,
      theaterIds: () => ["t1"],
      cwd: () => commDir,
      theater: () => ({ label: "Repo", root: dir }),
      board: () => board,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true, taskforce: true }),
      emit: () => {},
      now: () => clock,
    });
    supervisor.sync("started");

    // 24시간 전 일반 턴 종료 -> 유휴 트리거 미충족(모델 호출 없음)
    store.transcriptAppend(commodoreId, { kind: "message", text: "hi before 24h" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 30);
    expect(residentTurns).toBe(1);
    expect(isolatedCalls).toHaveLength(0);

    // 24시간 경과 + 5건 변경이지만 조용한 TaskForce 전용 턴 -> 유휴 정리를 깨우지 않는다.
    clock += CONSOLIDATION_INTERVAL_MS;
    tfStore.create({ name: "Ops", topic: "Triage", members: [commodoreId, peerCommodoreId], initialQuestion: { text: "Triage check" } });
    clock += TF_PERSON_QUIET_MS;
    await vi.advanceTimersByTimeAsync(TF_PERSON_QUIET_MS + 50);
    expect(residentTurns).toBe(2);
    expect(isolatedCalls).toHaveLength(0);

    // 일반 턴 완료 -> 유휴 정리 1회 실행, 전체 13항목(목차+본문, person 포함), MEMORY_CONSOLIDATION_PROMPT 사용
    store.transcriptAppend(commodoreId, { kind: "message", text: "hi at 24h" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(residentTurns).toBe(3);
    expect(isolatedCalls).toHaveLength(1);
    expect(isolatedCalls[0]!.options.systemPrompt).toBe(MEMORY_CONSOLIDATION_PROMPT);
    expect(isolatedCalls[0]!.options.autoMemoryEnabled).toBe(false);
    expect(isolatedCalls[0]!.options.tools).toEqual({ builtins: [], custom: [] });
    expect(isolatedCalls[0]!.disposed).toBe(true);
    const firstInputJson = JSON.parse(isolatedCalls[0]!.input.slice(isolatedCalls[0]!.input.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
    expect(firstInputJson.scope).toBe("all");
    expect(firstInputJson.index).toContain("# fleet-memory");
    expect(firstInputJson.index).toContain(personEntry.slug);
    expect(firstInputJson.candidates).toHaveLength(13);
    expect(appliedPlans).toHaveLength(1);
    expect(appliedPlans[0]![0].trigger).toBe("idle");
    expect(appliedPlans[0]![0].candidates).toHaveLength(13);
    expect(appliedPlans[0]![0].candidates.map((c) => c.ref)).toContain(personEntry.ref);
    expect(appliedPlans[0]![0].candidates).toContainEqual({ ref: "lessons/ci/rule-1", version: originalVersion });
    expect(appliedPlans[0]![0].actions).toContainEqual({ op: "verify", ref: "lessons/ci/rule-1", reason: "Confirmed by obj-1", evidenceIds: ["objective:obj-1"] });

    // 3) 중복 수동 요청 차단(single-flight) + 사람 메시지 도착 시 즉시 선점 취소(applyPlan 금지)
    let releaseBlocked!: () => void;
    let enteredBlocked!: () => void;
    const blockedEntered = new Promise<void>((r) => { enteredBlocked = r; });
    const blockedGate = new Promise<void>((r) => { releaseBlocked = r; });
    nextIsolatedBehavior = async (_input, opts) => {
      enteredBlocked();
      await blockedGate;
      opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "Late", actions: [{ op: "verify", ref: "lessons/ci/rule-1", reason: "Late", evidenceIds: ["objective:obj-1"] }] }) });
      opts.onEvent?.({ kind: "result", isError: false, source: "message" });
    };

    const manual1 = supervisor.consolidateMemory(commodoreId);
    expect(manual1.status).toBe("started");
    await blockedEntered;
    // 진행 중 중복 호출 -> 새 세션 열지 않고 already_running
    expect(supervisor.consolidateMemory(commodoreId)).toMatchObject({ status: "already_running", runId: manual1.runId });
    expect(isolatedCalls).toHaveLength(2);

    // 사람 메시지 도착 -> 진행 중 정리를 즉시 취소하고 applyPlan을 호출하지 않는다.
    store.transcriptAppend(commodoreId, { kind: "message", text: "urgent person request" });
    releaseBlocked();
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(isolatedCalls[1]!.cancelled).toBe(true);
    expect(isolatedCalls[1]!.disposed).toBe(true);
    expect(appliedPlans).toHaveLength(1);
    expect(recordedDeferred.at(-1)?.[1]).toMatchObject({ reason: "preempted", trigger: "manual" });

    // 4) 실패 후 6시간 재시도 1회만 허용, 재시도도 실패하면 추가 재시도 차단
    nextIsolatedBehavior = async () => { throw new Error("upstream_error"); };
    for (const entry of saved.slice(0, CONSOLIDATION_MIN_CHANGED_REFS)) {
      store.memory.update(commodoreId, entry.ref, { description: "Second check" });
    }
    clock += CONSOLIDATION_INTERVAL_MS;
    store.transcriptAppend(commodoreId, { kind: "message", text: "trigger failure" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(1);
    expect(recordedFailures[0]![1].trigger).toBe("idle");

    // 재시도 대기 시간 절반 경과 -> 아직 재시도 없음
    const halfRetryDelay = Math.floor(CONSOLIDATION_RETRY_DELAY_MS / 2);
    clock += halfRetryDelay;
    store.transcriptAppend(commodoreId, { kind: "message", text: "too early for retry" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(1);

    // 6시간 도달 뒤 일반 턴 -> 1회 재시도 실행 후 실패
    clock += CONSOLIDATION_RETRY_DELAY_MS - halfRetryDelay;
    store.transcriptAppend(commodoreId, { kind: "message", text: "retry at 6h" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(2);
    expect(recordedFailures[1]![1].trigger).toBe("retry");

    // 또 1시간 뒤 일반 턴 -> 재시도 소진으로 더 이상 모델 호출 없음
    const callsBeforeBlocked = isolatedCalls.length;
    clock += CONSOLIDATION_RETRY_DELAY_MS;
    store.transcriptAppend(commodoreId, { kind: "message", text: "must not retry again" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(isolatedCalls).toHaveLength(callsBeforeBlocked);

    // 5) 일반 대화 중 사령관 `memory { action: "consolidate" }` 도구 호출 -> queued -> 턴 종료 후 유휴에서 1회 실행
    nextIsolatedBehavior = async (_input, opts) => {
      opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "Manual ok", actions: [] }) });
      opts.onEvent?.({ kind: "result", isError: false, source: "message" });
    };
    let toolReply: unknown;
    onResidentTurn = async (tools) => {
      const memTool = tools.find((tool) => tool.name === "memory")!;
      toolReply = await memTool.execute({ action: "consolidate" }, { cwd: commDir });
    };
    store.transcriptAppend(commodoreId, { kind: "message", text: "메모리 정리해줘" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 60);
    onResidentTurn = undefined;
    expect(JSON.parse(((toolReply as { content: [{ text: string }] }).content[0]).text)).toEqual({ status: "queued" });
    expect(appliedPlans).toHaveLength(2);
    expect(appliedPlans[1]![0].trigger).toBe("manual");

    await supervisor.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires manual HTTP route and refuses when storage consolidation is unsupported", async () => {
    const dir = makeTempDir("fleet-commodore-route-consolidate-");
    let body: unknown;
    let resPayload: { status: number; value: unknown } | undefined;
    const events = { registerSseChannel: () => () => {}, subscribe: () => () => {}, publish: () => {} };
    const feature = createCommodoreFeature({
      workbench: createWorkbench({ file: () => path.join(dir, "workbench.json"), oldSidebarFile: () => path.join(dir, "workbench.old-sidebar.json"), events }),
      paths: {
        fleetDataDir: dir,
        consoleDataDir: dir,
        consoleFile: (name) => path.join(dir, CONSOLE_DATA_FILES[name]),
        resolveCommodoreTheaterPath: () => null,
        resolveObjectiveOwner: () => null,
        listCommodoreTheaters: () => [],
        workspaceHash,
        canonicalizeTheaterPath: (cwd) => fs.realpathSync.native(cwd),
        withDirectoryLock: (_lock, run) => run(),
      },
      events,
      http: {
        readJsonBody: async () => body,
        writeJson: (_res: unknown, status: number, value: unknown) => { resPayload = { status, value }; },
      } as never,
      security: { isTerminalAuthorized: () => true } as never,
      agent: { resolveExecutablePath: async () => { throw new Error("unexpected_agent_launch"); } },
      experiments: undefined,
      models: undefined,
      attachments: undefined,
    });
    const callRoute = async (name: string, input: unknown) => {
      body = input;
      const target = feature.routes.find((candidate) => candidate.name === `commodore/${name}`)!;
      await target.handler({ req: { method: target.method } as never, res: {} as never, pathname: `/api/v1/${target.name}` });
      return resPayload!;
    };
    try {
      const created = (await callRoute("create", { alias: "Bori" })).value as { commodoreId: string };
      const res = await callRoute("memory/consolidate", { commodoreId: created.commodoreId });
      expect(res.status).toBe(200);
      expect(res.value).toMatchObject({ commodoreId: created.commodoreId, status: "unavailable" });
    } finally {
      await feature.dispose();
    }

    // tools.ts 단독 사용 시 requestMemoryConsolidation 미주입이면 안전 거절
    const commDir = path.join(dir, "tools-only");
    fs.mkdirSync(commDir, { recursive: true });
    const store = createCommodoreStore({
      dirOf: () => commDir,
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
    });
    const tools = createCommodoreTools({ commodoreId: "c1", theaterRoot: commDir, store });
    const memoryTool = tools.find((tool) => tool.name === "memory")!;
    const refused = await memoryTool.execute({ action: "consolidate" }, { cwd: commDir }) as { isError?: boolean; structuredContent?: { error?: string } };
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent?.error).toBe("memory_consolidation_unavailable");
  });

  it("surfaces newEvidenceRefs to inspectCandidates when a cited board objective updates after last consolidation", async () => {
    const dir = makeTempDir("fleet-commodore-new-evidence-");
    let clock = 1_700_000_000_000;
    const commDir = path.join(dir, "comm-ev");
    fs.mkdirSync(commDir, { recursive: true });
    const store = createCommodoreStore({
      dirOf: () => commDir,
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });
    const staleEntry = store.memory.save("c1", {
      branch: "theater",
      topic: "build",
      slug: "pnpm",
      title: "Build command",
      description: "Uses pnpm",
      why: "Workspace monorepo",
      how: "Run pnpm build",
      sources: [{ objectiveId: "obj-build", title: "Build setup" }],
    });

    const confirmed = store.memory.inspect("c1", staleEntry.ref);
    const lastSuccessAt = clock + MEMORY_STALE_MS + 10_000;
    clock = lastSuccessAt;
    store.memoryConsolidation.applyPlan({ runId: "first-review", commodoreId: "c1", trigger: "manual", startedAt: clock, evaluatedAt: clock,
      candidates: [{ref: staleEntry.ref, version: confirmed.version}], actions: [{op: "keep_unverified", ref: staleEntry.ref, reason: "Missing evidence"}], citedEvidence: [] });
    // 7일 쿨다운 안에 있는 3일차 시점에서 신규 기억 증가(15건)로 조기 유휴 정리가 열릴 때, 새 보드 근거가 staleEntry를 재노출한다.
    for (let i = 1; i <= CONSOLIDATION_BURST_ADDED_REFS; i += 1) {
      store.memory.save("c1", {
        branch: "lessons",
        topic: "recent",
        slug: `fresh-${i}`,
        title: `Fresh lesson ${i}`,
        description: `Recent note ${i}`,
        why: "Accumulated during active work",
        how: "Review on next full sweep",
      });
    }
    clock += CONSOLIDATION_BURST_INTERVAL_MS;
    const inspected = vi.spyOn(store.memoryConsolidation, "inspectCandidates");
    const applied = vi.spyOn(store.memoryConsolidation, "applyPlan");
    const consolidator = createCommodoreMemoryConsolidator({
      store,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send() {
              opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "Verified", actions: [{ op: "verify", ref: staleEntry.ref, reason: "Updated objective confirms pnpm", evidenceIds: ["objective:obj-build"] }] }) });
              opts.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => ({
        tools: () => [],
        watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => true, brief: () => null, attribute: (t) => t, dispose: () => {} }),
        objective: () => ({ id: "obj-build", commodoreId: "c1", title: "Build setup" }),
        memoryEvidence: () => [{
          objectiveId: "obj-build",
          title: "Build setup",
          status: "done",
          updatedAt: lastSuccessAt + 1_000, // lastSuccessAt 이후 갱신된 새 근거
          summary: "status=done | decision: pnpm remains build tool",
        }],
      }),
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });

    const outcome = await consolidator.onIdle("c1");
    expect(outcome).toMatchObject({ status: "applied", trigger: "idle", candidateCount: 1 + CONSOLIDATION_BURST_ADDED_REFS });
    expect(inspected.mock.calls.map(([,opts]) => opts?.newEvidenceRefs)).toEqual([undefined, [staleEntry.ref]]);
    expect(applied).toHaveBeenCalledTimes(1);
    expect(applied.mock.calls[0]![0].actions).toContainEqual({ op: "verify", ref: staleEntry.ref, reason: "Updated objective confirms pnpm", evidenceIds: ["objective:obj-build"] });
    await consolidator.dispose();
  });

  it("records masked/capped rawOutput, resultDetail, errorDetail, and zod schemaIssues in runs.jsonl on consolidation failures", async () => {
    const dir = makeTempDir("fleet-commodore-fail-diag-");
    let clock = 1_700_000_000_000;
    const commDir = path.join(dir, "comm-fail");
    fs.mkdirSync(commDir, { recursive: true });
    const store = createCommodoreStore({
      dirOf: () => commDir,
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });
    store.memory.save("c1", {
      branch: "lessons",
      topic: "ci",
      slug: "diag-item",
      title: "Diag item",
      description: "Desc",
      why: "Why",
      how: "How",
      sources: [{ objectiveId: "obj-1", title: "Obj 1" }],
    });

    const recordedLogs: Error[] = [];
    let behavior: (opts: ConsoleIsolatedOptions) => Promise<void> = async () => {};
    const consolidator = createCommodoreMemoryConsolidator({
      store,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send() { await behavior(opts); },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => null,
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
      recordFailure: (_kind, error) => {
        if (error instanceof Error) recordedLogs.push(error);
      },
    });

    // 1) 최상위 actions 배열 누락/오류: 오류 코드, 마스킹·길이 제한된 rawOutput, resultDetail, zod issue 경로 기록
    const longPadding = "x".repeat(MEMORY_CONSOLIDATION_MAX_FAILURE_RAW_OUTPUT + 500);
    const badSchemaOutput = JSON.stringify({
      summary: `token sk-1234567890abcdefghij ghp_1234567890abcdefghij /Users/alice/secret ${longPadding}`,
      actions: "not-an-array",
    });
    behavior = async (opts) => {
      opts.onEvent?.({ kind: "text", text: badSchemaOutput });
      opts.onEvent?.({ kind: "result", isError: false, source: "message", detail: "completed with api_key=topsecret123" });
    };
    const manual1 = consolidator.requestManual("c1");
    expect(manual1.status).toBe("started");
    await vi.waitFor(() => expect(consolidator.isRunning("c1")).toBe(false));

    // 2) 여러 낱말 오류(turn_failed로 접히는 경우): resultDetail·errorDetail·부분 rawOutput 보존
    behavior = async (opts) => {
      opts.onEvent?.({ kind: "text", text: "partial model output with Bearer supersecretvalue1234567890" });
      opts.onEvent?.({ kind: "result", isError: true, source: "message", detail: "Antigravity does not accept turn or budget limits." });
    };
    clock += 1_000;
    const manual2 = consolidator.requestManual("c1");
    expect(manual2.status).toBe("started");
    await vi.waitFor(() => expect(consolidator.isRunning("c1")).toBe(false));

    // 3) JSON 파싱 실패: json_parse 상세와 원문 보존
    behavior = async (opts) => {
      opts.onEvent?.({ kind: "text", text: "I could not inspect files without tools." });
      opts.onEvent?.({ kind: "result", isError: false, source: "message" });
    };
    clock += 1_000;
    const manual3 = consolidator.requestManual("c1");
    expect(manual3.status).toBe("started");
    await vi.waitFor(() => expect(consolidator.isRunning("c1")).toBe(false));

    const runs = store.memoryConsolidation.listRuns("c1");
    expect(runs).toHaveLength(3);

    const schemaRun = runs[0]!;
    expect(schemaRun.outcome).toBe("error");
    expect(schemaRun.error).toBe("invalid_consolidation_output");
    expect(schemaRun.errorDetail).toContain("actions:");
    expect(schemaRun.schemaIssues?.some((issue) => issue.startsWith("actions:"))).toBe(true);
    expect(schemaRun.resultDetail).toBe("completed with api_key=***");
    expect(schemaRun.rawOutput).toBeDefined();
    expect(schemaRun.rawOutput!.length).toBeLessThanOrEqual(MEMORY_CONSOLIDATION_MAX_FAILURE_RAW_OUTPUT);
    expect(schemaRun.rawOutput).not.toContain("sk-1234567890abcdefghij");
    expect(schemaRun.rawOutput).not.toContain("ghp_1234567890abcdefghij");
    expect(schemaRun.rawOutput).not.toContain("/Users/alice");
    expect(schemaRun.rawOutput).toContain("sk-***");
    expect(schemaRun.rawOutput).toContain("[redacted]");
    expect(schemaRun.rawOutput).toContain("/$HOME");
    expect(recordedLogs[0]?.message).toContain("invalid_consolidation_output");
    expect(recordedLogs[0]?.message).toContain("actions:");

    const turnFailRun = runs[1]!;
    expect(turnFailRun.outcome).toBe("error");
    expect(turnFailRun.error).toBe("turn_failed");
    expect(turnFailRun.errorDetail).toBe("Antigravity does not accept turn or budget limits.");
    expect(turnFailRun.resultDetail).toBe("Antigravity does not accept turn or budget limits.");
    expect(turnFailRun.rawOutput).toContain("Bearer ***");
    expect(turnFailRun.rawOutput).not.toContain("supersecretvalue1234567890");
    expect(turnFailRun.schemaIssues).toBeUndefined();

    const jsonFailRun = runs[2]!;
    expect(jsonFailRun.outcome).toBe("error");
    expect(jsonFailRun.error).toBe("invalid_consolidation_output");
    expect(jsonFailRun.errorDetail).toMatch(/^json_parse:/);
    expect(jsonFailRun.rawOutput).toBe("I could not inspect files without tools.");
    expect(jsonFailRun.schemaIssues).toBeUndefined();

    await consolidator.dispose();
  });

  it("holds only schema-invalid actions (such as overlong patch.description) while applying valid delete and merge actions", async () => {
    const dir = makeTempDir("fleet-commodore-per-action-hold-");
    const clock = 1_700_000_000_000;
    const commDir = path.join(dir, "comm-hold");
    fs.mkdirSync(commDir, { recursive: true });
    const store = createCommodoreStore({
      dirOf: () => commDir,
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });

    const overlongTarget = store.memory.save("c1", {
      branch: "lessons", topic: "ci", slug: "keep-original",
      title: "Keep original", description: "Original short description", why: "Why", how: "How",
    });
    const toDelete = store.memory.save("c1", {
      branch: "person", topic: "delegation", slug: "overnight-old",
      title: "Overnight delegation", description: "One-off overnight task", why: "Past date", how: "Done",
    });
    const mergeTarget = store.memory.save("c1", {
      branch: "lessons", topic: "dup", slug: "dup-a",
      title: "Dup A", description: "First copy", why: "Same fact", how: "Apply A",
    });
    const mergeSource = store.memory.save("c1", {
      branch: "lessons", topic: "dup", slug: "dup-b",
      title: "Dup B", description: "Second copy", why: "Same fact", how: "Apply B",
    });

    let idle = false;
    const consolidator = createCommodoreMemoryConsolidator({
      store,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send() {
              opts.onEvent?.({
                kind: "text",
                text: JSON.stringify({
                  summary: "Long summary ".repeat(120),
                  actions: [
                    {
                      op: "update",
                      ref: overlongTarget.ref,
                      patch: { description: "D".repeat(MAX_MEMORY_DESCRIPTION + 25) },
                      reason: "Overlong description should be held only",
                    },
                    {
                      op: "delete",
                      ref: toDelete.ref,
                      reason: "One-off overnight delegation already passed",
                    },
                    {
                      op: "merge",
                      targetRef: mergeTarget.ref,
                      sourceRefs: [mergeSource.ref],
                      patch: { title: "Merged Dup", description: "Combined copy" },
                      reason: "Duplicate entries",
                    },
                  ],
                }),
              });
              opts.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => null,
      canRun: () => true,
      isIdle: () => idle,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });

    const queued = consolidator.requestManual("c1");
    expect(queued.status).toBe("queued");
    idle = true;
    const outcome = await consolidator.onIdle("c1");
    expect(outcome).toMatchObject({ status: "applied", trigger: "manual" });

    const run = store.memoryConsolidation.listRuns("c1").at(-1)!;
    expect(run.outcome).toBe("ok");
    expect(run.counts).toMatchObject({ held: 1, deleted: 1, merged: 1, updated: 0, errors: 0 });
    expect(run.heldReasons).toHaveLength(1);
    expect(run.heldReasons![0]).toContain("actions.0.patch.description:");

    // 보류된 항목은 원문 유지, 유효한 delete·merge는 그대로 적용.
    expect(store.memory.read("c1", overlongTarget.ref).description).toBe("Original short description");
    expect(() => store.memory.read("c1", toDelete.ref)).toThrow("unknown_memory");
    expect(() => store.memory.read("c1", mergeSource.ref)).toThrow("unknown_memory");
    expect(store.memory.read("c1", mergeTarget.ref).title).toBe("Merged Dup");

    await consolidator.dispose();
  });

  it("fits a 95-entry ~180KB memory store into one full-sweep turn and splits by branch (or sub-chunks) when exceeding the input cap", async () => {
    const dir = makeTempDir("fleet-commodore-full-sweep-");
    const clock = 1_700_000_000_000;
    const commDir = path.join(dir, "comm-full");
    fs.mkdirSync(commDir, { recursive: true });
    const store = createCommodoreStore({
      dirOf: () => commDir,
      theatersOf: () => [{ path: dir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });

    // 보리 실측 규모(~95개, 디스크 ~185KB: 목차 ~30KB + 본문 ~155KB, person 45 / lessons 40 / theater 10) 합성
    const padWhy = "지난 위임과 검토 과정에서 확인된 배경과 판단 맥락을 정리한 본문이다. ".repeat(7).trim();
    const padHow = "작업 착수 전 현재 상태를 확인하고 불필요하거나 중복된 지침을 정리한다. ".repeat(7).trim();
    const branchCounts = [
      { branch: "person" as const, count: 45 },
      { branch: "lessons" as const, count: 40 },
      { branch: "theater" as const, count: 10 },
    ];
    for (const { branch, count } of branchCounts) {
      for (let i = 1; i <= count; i += 1) {
        store.memory.save("c1", {
          branch,
          topic: `topic-${String(Math.ceil(i / 5)).padStart(2, "0")}`,
          slug: `entry-${String(i).padStart(2, "0")}`,
          title: `${branch} memory entry ${i}`,
          description: `기억 요약 설명 ${branch} #${i} — 전체 훑기 입력 상한과 목차 크기를 검증하기 위한 합성 항목이다.`,
          why: padWhy,
          how: padHow,
          sources: i <= 24 ? [{ objectiveId: "obj-shared", title: "Shared objective" }] : [],
        });
      }
    }

    const diskIndexBytes = Buffer.byteLength(store.memory.index("c1"), "utf8");
    const diskBodyBytes = store.memory.inspectAll("c1").reduce((sum, rec) => sum + Buffer.byteLength(rec.raw, "utf8"), 0);
    expect(diskIndexBytes + diskBodyBytes).toBeGreaterThan(170 * 1024);

    // 1) 기본 상한(CONSOLIDATION_MAX_INPUT_BYTES)에서는 95개 전체(목차+본문)와 24KiB 보드 요약이 단일 세션 1턴에 들어간다.
    const boardItems = heavyBoardItems(130, clock);
    const fullBoardSummary = renderBoardSummary(boardItems, Number.MAX_SAFE_INTEGER);
    expect(Buffer.byteLength(fullBoardSummary, "utf8")).toBeGreaterThan(CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES);
    const singlePassPayloads: { raw: string; parsed: MemoryConsolidationModelInput }[] = [];
    const singleConsolidator = createCommodoreMemoryConsolidator({
      store,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send(input) {
              const raw = typeof input === "string" ? input : JSON.stringify(input);
              const parsed = JSON.parse(raw.slice(raw.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
              singlePassPayloads.push({ raw, parsed });
              // 기존 20개 액션 상한을 넘는 22개 액션 반환 검증(계약 예시 형태의 delete/merge/update/keep 포함)
              const personRef = parsed.candidates.find((c) => c.branch === "person")!.ref;
              const lessonsRefs = parsed.candidates.filter((c) => c.branch === "lessons").map((c) => c.ref);
              const verifyActions = [
                { op: "delete" as const, ref: personRef, reason: "One-off overnight delegation already passed" },
                { op: "merge" as const, targetRef: lessonsRefs[0]!, sourceRefs: [lessonsRefs[1]!], patch: { title: "Merged lessons entry" }, reason: "Duplicate lesson" },
                { op: "update" as const, ref: lessonsRefs[2]!, patch: { description: "Clarified wording" }, reason: "Outdated summary" },
                ...lessonsRefs.slice(3, 23).map((ref) => ({ op: "keep" as const, ref, reason: "still relevant" })),
              ];
              opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "Full sweep of 95 entries completed", actions: verifyActions }) });
              opts.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => ({
        tools: () => [],
        watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => true, brief: () => null, attribute: (t) => t, dispose: () => {} }),
        objective: () => ({ id: "obj-shared", commodoreId: "c1", title: "Shared objective" }),
        memoryEvidence: () => [{
          objectiveId: "obj-shared",
          title: "Shared objective",
          status: "done",
          updatedAt: clock,
          summary: "Shared board evidence across branches",
        }],
        boardSummary: () => boardItems,
      }),
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });

    const singleStart = singleConsolidator.requestManual("c1");
    expect(singleStart.status).toBe("started");
    await vi.waitFor(() => expect(singleConsolidator.isRunning("c1")).toBe(false));

    expect(singlePassPayloads).toHaveLength(1);
    expect(Buffer.byteLength(singlePassPayloads[0]!.raw, "utf8")).toBeLessThanOrEqual(CONSOLIDATION_MAX_INPUT_BYTES);
    expect(singlePassPayloads[0]!.raw).toContain('"op":"merge"');
    expect(singlePassPayloads[0]!.parsed.scope).toBe("all");
    expect(singlePassPayloads[0]!.parsed.batch).toBeUndefined();
    expect(singlePassPayloads[0]!.parsed.index).toContain("# fleet-memory");
    expect(singlePassPayloads[0]!.parsed.candidates).toHaveLength(95);
    expect(singlePassPayloads[0]!.parsed.candidates.some((c) => c.branch === "person")).toBe(true);
    // 보드 요약은 24KiB 상한을 줄 경계에서만 자르고(문자·서로게이트 쌍 절단 없음), 개행·비밀값·홈 경로를 싣지 않는다.
    const sentSummary = singlePassPayloads[0]!.parsed.boardSummary!;
    expect(Buffer.byteLength(sentSummary, "utf8")).toBeLessThanOrEqual(CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES);
    expect(Buffer.byteLength(sentSummary, "utf8")).toBeGreaterThan(CONSOLIDATION_MAX_BOARD_SUMMARY_BYTES - 4 * 1024);
    expect(fullBoardSummary.startsWith(`${sentSummary}\n`)).toBe(true);
    expect(Buffer.from(sentSummary, "utf8").toString("utf8")).toBe(sentSummary);
    for (const line of sentSummary.split("\n")) expect(line).toMatch(/^- \[\d{4}-\d{2}-\d{2}\] \[(open|done|archived)\] .+ \| PR #\d+\((open|merged|closed)\): /u);
    expect(sentSummary.split("\n")[0]).toContain("Open overhaul sk-*** /$HOME/repo 보드 목표 0");
    expect(sentSummary).not.toMatch(/sk-abcdefghijklmnop|\/Users\/alice/u);
    expect(store.memoryConsolidation.listRuns("c1").at(-1)).toMatchObject({ outcome: "ok", counts: { deleted: 1, merged: 1, updated: 1 } });
    await singleConsolidator.dispose();

    // 2) 상한을 초과하면 기본 갈래와 사용자 갈래 묶음으로 나눠 모든 기억을 빠짐없이 돌고,
    //    공유 근거 ID 중복 제거·각 ref 1회 검증·단일 applyPlan 적용이 보장된다.
    const splitDir = makeTempDir("fleet-commodore-branch-split-");
    const splitCommDir = path.join(splitDir, "comm-split");
    fs.mkdirSync(splitCommDir, { recursive: true });
    const splitStore = createCommodoreStore({
      dirOf: () => splitCommDir,
      theatersOf: () => [{ path: splitDir }],
      theaterIdsOf: () => ["t1"],
      emit: () => {},
      now: () => clock,
    });

    for (const branch of ["person", "theater", "lessons", "crew", "sales", "design"] as const) {
      for (let i = 1; i <= (["crew", "sales", "design"].includes(branch) ? 1 : 3); i += 1) {
        splitStore.memory.save("c1", {
          branch,
          topic: "ops",
          slug: `${branch}-${i}`,
          title: `${branch} item ${i}`,
          description: `Description for ${branch} item ${i}`,
          why: `Detailed rationale for ${branch} item ${i} `.repeat(15).trim(),
          how: `Detailed application steps for ${branch} item ${i} `.repeat(15).trim(),
          sources: [{ objectiveId: "obj-cross", title: "Cross branch objective" }],
        });
      }
    }

    const splitPayloads: { raw: string; parsed: MemoryConsolidationModelInput }[] = [];
    const splitApplied = vi.spyOn(splitStore.memoryConsolidation, "applyPlan");
    // 1개 갈래(3개 항목 + 전체 목차 + 계약 문구)는 들어가고, 4개 갈래 전체(12개 항목)는 넘는 상한
    const branchSplitBudget = 8 * 1024;
    const splitConsolidator = createCommodoreMemoryConsolidator({
      store: splitStore,
      maxInputBytes: branchSplitBudget,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send(input) {
              const raw = typeof input === "string" ? input : JSON.stringify(input);
              const parsed = JSON.parse(raw.slice(raw.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
              splitPayloads.push({ raw, parsed });
              const firstRef = parsed.candidates[0]!.ref;
              // lessons와 theater 모두 같은 근거(objective:obj-cross)를 인용하고, 다른 갈래 ref 침범 시도도 섞는다.
              const actions = parsed.scope === "person"
                ? [{ op: "keep", ref: firstRef, reason: "kept person" }, { op: "delete", ref: "theater/ops/theater-1", reason: "out of batch", evidenceIds: ["objective:obj-cross"] }]
                : [{ op: "verify", ref: firstRef, reason: `Verified ${parsed.scope}`, evidenceIds: ["objective:obj-cross"] }];
              opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: `Reviewed ${parsed.scope}`, actions }) });
              opts.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => ({
        tools: () => [],
        watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => true, brief: () => null, attribute: (t) => t, dispose: () => {} }),
        objective: () => ({ id: "obj-cross", commodoreId: "c1", title: "Cross branch objective" }),
        memoryEvidence: () => [{
          objectiveId: "obj-cross",
          title: "Cross branch objective",
          status: "done",
          updatedAt: clock,
          summary: "Confirmed across branches",
        }],
        boardSummary: () => boardItems,
      }),
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });

    expect(splitConsolidator.requestManual("c1").status).toBe("started");
    await vi.waitFor(() => expect(splitConsolidator.isRunning("c1")).toBe(false));

    expect(splitPayloads.map((p) => p.parsed.scope)).toEqual(["person", "theater", "lessons", "crew", "all"]);
    expect(splitPayloads.map((p) => p.parsed.batch)).toEqual([
      { index: 1, total: 5 },
      { index: 2, total: 5 },
      { index: 3, total: 5 },
      { index: 4, total: 5 },
      { index: 5, total: 5 },
    ]);
    for (const payload of splitPayloads) {
      expect(Buffer.byteLength(payload.raw, "utf8")).toBeLessThanOrEqual(branchSplitBudget);
      expect(payload.raw).toContain('"op":"merge"');
      expect(payload.parsed.index).toContain("# fleet-memory");
    }
    const visitedRefs = splitPayloads.flatMap((p) => p.parsed.candidates.map((c) => c.ref));
    expect(visitedRefs).toHaveLength(12);
    expect(new Set(visitedRefs).size).toBe(12);

    // 단일 applyPlan으로 합쳐져 적용되며, 공유 근거 ID는 중복 없이 1건으로 병합되고 각 ref는 정확히 1회만 등장한다.
    expect(splitApplied).toHaveBeenCalledTimes(1);
    const plan = splitApplied.mock.calls[0]![0];
    expect(plan.candidates).toHaveLength(12);
    expect(plan.citedEvidence).toHaveLength(1);
    expect(plan.citedEvidence[0]!.id).toBe("objective:obj-cross");
    expect([...plan.citedEvidence[0]!.refs].sort()).toEqual(["crew/ops/crew-1", "design/ops/design-1", "lessons/ops/lessons-1", "theater/ops/theater-1"]);
    const actionRefs = plan.actions.flatMap((a) => (a.op === "merge" ? [a.targetRef, ...a.sourceRefs] : [a.ref]));
    expect(actionRefs).toHaveLength(12);
    expect(new Set(actionRefs).size).toBe(12);
    expect(splitStore.memoryConsolidation.listRuns("c1").at(-1)?.outcome).toBe("ok");

    // 3) mergeValidatedBatchDecisions도 배치 간 중복 ref를 한 번만 허용한다.
    const mergedDup = mergeValidatedBatchDecisions([
      {
        summary: "batch 1",
        actions: [{ op: "keep", ref: "lessons/ops/lessons-1", reason: "first" }],
        heldActions: [],
        citedEvidence: [{ id: "objective:obj-cross", kind: "objective", locator: "obj-cross", refs: ["lessons/ops/lessons-1"] }],
      },
      {
        summary: "batch 2",
        actions: [{ op: "delete", ref: "lessons/ops/lessons-1", reason: "dup", evidenceIds: ["objective:obj-cross"] }],
        heldActions: [],
        citedEvidence: [{ id: "objective:obj-cross", kind: "objective", locator: "obj-cross", refs: ["lessons/ops/lessons-1"] }],
      },
    ]);
    expect(mergedDup.actions).toEqual([{ op: "keep", ref: "lessons/ops/lessons-1", reason: "first" }]);

    // 4) 단일 갈래도 상한을 넘으면 갈래 내 청크로 나눠 모든 항목을 빠짐없이 돈다.
    const chunkPayloads: { raw: string; parsed: MemoryConsolidationModelInput }[] = [];
    const chunkBudget = 3 * 1024;
    const chunkConsolidator = createCommodoreMemoryConsolidator({
      store: splitStore,
      maxInputBytes: chunkBudget,
      isolatedAgent: {
        async createSession(opts) {
          return {
            async send(input) {
              const raw = typeof input === "string" ? input : JSON.stringify(input);
              const parsed = JSON.parse(raw.slice(raw.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
              chunkPayloads.push({ raw, parsed });
              opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "chunk ok", actions: [] }) });
              opts.onEvent?.({ kind: "result", isError: false, source: "message" });
            },
            cancel() {},
            async dispose() {},
          };
        },
      },
      board: () => summaryBoard(() => boardItems),
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });
    expect(chunkConsolidator.requestManual("c1").status).toBe("started");
    await vi.waitFor(() => expect(chunkConsolidator.isRunning("c1")).toBe(false));
    expect(chunkPayloads.length).toBeGreaterThan(4);
    for (const payload of chunkPayloads) {
      expect(Buffer.byteLength(payload.raw, "utf8")).toBeLessThanOrEqual(chunkBudget);
    }
    const chunkVisitedRefs = chunkPayloads.flatMap((p) => p.parsed.candidates.map((c) => c.ref));
    expect(chunkVisitedRefs).toHaveLength(12);
    expect(new Set(chunkVisitedRefs).size).toBe(12);
    expect(splitStore.memoryConsolidation.listRuns("c1").at(-1)?.outcome).toBe("ok");

    // 5) 후보는 다 들고 보드 요약만 넘치는 예산 — 배치를 쪼개거나 후보를 버리지 않고 보드 요약의 뒤쪽(오래된) 줄부터 덜어낸다.
    const tightPayloads: string[] = [];
    const runTight = async (budget: number, items: readonly CommodoreBoardMemorySummaryItem[]) => {
      const consolidator = createCommodoreMemoryConsolidator({
        store: splitStore,
        maxInputBytes: budget,
        isolatedAgent: {
          async createSession(opts) {
            return {
              async send(input) {
                tightPayloads.push(typeof input === "string" ? input : JSON.stringify(input));
                opts.onEvent?.({ kind: "text", text: JSON.stringify({ summary: "tight ok", actions: [] }) });
                opts.onEvent?.({ kind: "result", isError: false, source: "message" });
              },
              cancel() {},
              async dispose() {},
            };
          },
        },
        board: () => summaryBoard(() => items),
        canRun: () => true,
        isIdle: () => true,
        resolveCoordinates: async () => ({ model: "sonnet" }),
        now: () => clock,
      });
      expect(consolidator.requestManual("c1").status).toBe("started");
      await vi.waitFor(() => expect(consolidator.isRunning("c1")).toBe(false));
      await consolidator.dispose();
    };
    await runTight(CONSOLIDATION_MAX_INPUT_BYTES, []);
    const bareBytes = Buffer.byteLength(tightPayloads[0]!, "utf8");
    const tightBudget = bareBytes + 6 * 1024;
    await runTight(tightBudget, boardItems);
    expect(tightPayloads).toHaveLength(2);
    const tight = JSON.parse(tightPayloads[1]!.slice(tightPayloads[1]!.lastIndexOf("\n") + 1)) as MemoryConsolidationModelInput;
    expect(Buffer.byteLength(tightPayloads[1]!, "utf8")).toBeLessThanOrEqual(tightBudget);
    expect(tight.scope).toBe("all");
    expect(tight.batch).toBeUndefined();
    expect(tight.candidates).toHaveLength(12);
    const keptLines = tight.boardSummary!.split("\n");
    expect(keptLines.length).toBeGreaterThan(0);
    expect(keptLines.length).toBeLessThan(renderBoardSummary(boardItems).split("\n").length);
    expect(fullBoardSummary.startsWith(`${tight.boardSummary!}\n`)).toBe(true);
    expect(splitStore.memoryConsolidation.listRuns("c1").at(-1)?.outcome).toBe("ok");

    await splitConsolidator.dispose();
    await chunkConsolidator.dispose();
  });
});
