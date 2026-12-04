import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewayTurn } from "@fleet-console/agent-runtime/claude";
import { MEMORY_STALE_MS, type MemoryEntry } from "@fleet-console/protocol/features/commodore/shared/contracts/memory";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCommodoreFeature } from "../features/commodore/host/index.js";
import {
  createCommodoreMemoryConsolidator,
  evaluateConsolidationGate,
  parseAndValidateConsolidationOutput,
} from "../features/commodore/host/memory-consolidation.js";
import {
  CONSOLIDATION_INTERVAL_MS,
  CONSOLIDATION_MAX_CANDIDATES,
  CONSOLIDATION_RETRY_DELAY_MS,
  type MemoryConsolidationApplyPlanInput,
  type MemoryConsolidationInspectedCandidate,
  type MemoryConsolidationInspection,
  type MemoryConsolidationStorePort,
} from "../features/commodore/host/memory-consolidation-types.js";
import { MEMORY_CONSOLIDATION_PROMPT } from "../features/commodore/host/prompt.js";
import { createCommodoreStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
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
import type { CommodoreBoardAdapter, CommodoreBoardMemoryEvidence } from "../features/objectives/shared/commodore-board.js";
import { workspaceHash } from "../features/workspace/host/theaters/theater-domain.js";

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
    baselineAt: 1_000_000,
    lastSuccessAt: 1_000_000,
    lastFailureAt: null,
    consecutiveFailures: 0,
    nextRetryAt: null,
    pendingChangedCount: 0,
    staleRecheckCount: 0,
    candidates: [],
    ...overrides,
  };
}

function makeInspectedCandidate(entry: MemoryEntry, version: string, overrides: Partial<MemoryConsolidationInspectedCandidate> = {}): MemoryConsolidationInspectedCandidate {
  return {
    ref: entry.ref,
    version,
    branch: entry.branch,
    topic: entry.topic,
    slug: entry.slug,
    reasons: ["dirty"],
    updated: entry.updated,
    verified: entry.verified,
    stale: false,
    ...overrides,
  };
}

function makeFakeClaudeSdk(startTurn: (turn: ClaudeGatewayTurn) => Promise<unknown>) {
  return { startTurn: vi.fn(startTurn), dispose: vi.fn(async () => undefined) } as unknown as ClaudeGatewaySdk;
}

function streamMessages(messages: readonly ClaudeGatewayMessage[]) {
  return {
    close() {},
    getContextUsage: async () => null,
    async *[Symbol.asyncIterator]() {
      yield* messages;
    },
  };
}

describe("commodore fleet-memory consolidation execution policy", () => {
  it("enforces initial baseline, 24h/5-change/stale boundaries, and single 1h failure retry cap", () => {
    const t0 = 10_000_000;
    const candidate: MemoryConsolidationInspectedCandidate = {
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

    // 초기 빈 상태(baselineAt/lastSuccessAt 모두 null)는 소급 실행하지 않는다.
    expect(evaluateConsolidationGate(makeInspection({ baselineAt: null, lastSuccessAt: null, pendingChangedCount: 5, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "no_baseline" });

    // 24시간 - 1ms 미충족, 정확히 24시간 충족.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 5, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS - 1))
      .toEqual({ eligible: false, reason: "interval_not_elapsed" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 4, staleRecheckCount: 0, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "below_threshold" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 5, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 0, staleRecheckCount: 1, candidates: [candidate] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });

    // 후보가 없으면 자동·수동 모두 모델을 호출하지 않는다.
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, pendingChangedCount: 5, candidates: [] }), "auto", t0 + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: false, reason: "no_candidates" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, candidates: [] }), "manual", t0))
      .toEqual({ eligible: false, reason: "no_candidates" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, candidates: [candidate] }), "manual", t0))
      .toEqual({ eligible: true, trigger: "manual" });

    // 1차 실패: 1시간 - 1ms 대기, 정확히 1시간 뒤 1회 재시도 허용.
    const failedAt = t0 + CONSOLIDATION_INTERVAL_MS;
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: failedAt, consecutiveFailures: 1, nextRetryAt: failedAt + CONSOLIDATION_RETRY_DELAY_MS, candidates: [candidate] }), "auto", failedAt + CONSOLIDATION_RETRY_DELAY_MS - 1))
      .toEqual({ eligible: false, reason: "retry_wait" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: failedAt, consecutiveFailures: 1, nextRetryAt: failedAt + CONSOLIDATION_RETRY_DELAY_MS, candidates: [candidate] }), "auto", failedAt + CONSOLIDATION_RETRY_DELAY_MS))
      .toEqual({ eligible: true, trigger: "retry" });

    // 2차 연속 실패(1회 재시도 소진): 1시간 뒤 다시 시도하지 않고 다음 24시간 주기까지 차단한다.
    const retryFailedAt = failedAt + CONSOLIDATION_RETRY_DELAY_MS;
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: 5, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_RETRY_DELAY_MS))
      .toEqual({ eligible: false, reason: "retry_exhausted" });
    expect(evaluateConsolidationGate(makeInspection({ lastSuccessAt: t0, lastFailureAt: retryFailedAt, consecutiveFailures: 2, nextRetryAt: null, pendingChangedCount: 5, candidates: [candidate] }), "auto", retryFailedAt + CONSOLIDATION_INTERVAL_MS))
      .toEqual({ eligible: true, trigger: "idle" });
  });

  it("validates strict model JSON: requires relevant evidence, enforces once-per-batch refs, and blocks sources/links patches", () => {
    const candidates = [
      { ref: "lessons/ci/dup-a", stale: false },
      { ref: "lessons/ci/dup-b", stale: false },
      { ref: "theater/repo/stale-one", stale: true },
      { ref: "crew/plan/stale-two", stale: true },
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
        summary: "Merged duplicate CI lesson and checked stale items",
        actions: [
          { op: "merge", targetRef: "lessons/ci/dup-a", sourceRefs: ["lessons/ci/dup-b"], patch: { title: "CI retry rule" }, reason: "Semantic duplicate", evidenceIds: ["objective:obj-1"] },
          // 중복 사용된 ref는 무시한다.
          { op: "delete", ref: "lessons/ci/dup-b", reason: "Duplicate", evidenceIds: ["objective:obj-1"] },
          // 후보 밖 person ref는 무시한다.
          { op: "delete", ref: "person/style/tone", reason: "Forbidden", evidenceIds: ["objective:obj-1"] },
          // 관련 없는 근거(obj-1)로 stale-one verify 시도 -> 근거 부족으로 keep_unverified 강등.
          { op: "verify", ref: "theater/repo/stale-one", reason: "Wrong evidence", evidenceIds: ["objective:obj-1"] },
          // crew/plan/stale-two는 생략 -> 자동으로 keep_unverified 보충.
        ],
      }),
      candidates,
      evidence,
    );

    expect(valid.actions).toEqual([
      { op: "merge", targetRef: "lessons/ci/dup-a", sourceRefs: ["lessons/ci/dup-b"], patch: { title: "CI retry rule" }, reason: "Semantic duplicate", evidenceIds: ["objective:obj-1"] },
      { op: "keep_unverified", ref: "theater/repo/stale-one", reason: "insufficient_evidence" },
      { op: "keep_unverified", ref: "crew/plan/stale-two", reason: "not_confirmed" },
    ]);
    // 감사 기록용 citedEvidence는 원문 발췌 없이 id·kind·locator·refs만 남긴다.
    expect(valid.citedEvidence).toEqual([
      { id: "objective:obj-1", kind: "objective", locator: "obj-1", refs: ["lessons/ci/dup-a", "lessons/ci/dup-b"] },
    ]);

    // patch에 sources/links를 넣으면 strict 스키마가 거절한다.
    expect(() => parseAndValidateConsolidationOutput(
      JSON.stringify({
        summary: "Bad patch",
        actions: [
          { op: "update", ref: "lessons/ci/dup-a", patch: { title: "Ok", links: ["person/style/tone"] }, reason: "Try link edit", evidenceIds: ["objective:obj-1"] },
        ],
      }),
      candidates,
      evidence,
    )).toThrow("invalid_consolidation_output");
  });

  it("isolates dedicated consolidation sessions with zero tools, isolated tempRoot, no user home MCP, and autoMemoryEnabled=false on Claude and Antigravity", async () => {
    const fakeHome = makeTempDir("fleet-isolated-home-");
    const claudeHome = path.join(fakeHome, ".claude");
    await fsp.mkdir(claudeHome, { recursive: true });
    await fsp.writeFile(path.join(claudeHome, ".mcp.json"), JSON.stringify({ mcpServers: { ambient_user_mcp: { command: "echo" } } }));
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeHome);
    vi.stubEnv("HOME", fakeHome);
    vi.stubEnv("USERPROFILE", fakeHome);

    let capturedSdkOptions: Record<string, unknown> | undefined;
    const turns: ClaudeGatewayTurn[] = [];
    const engine = makeFakeClaudeSdk(async (turn) => {
      turns.push(turn);
      return streamMessages([
        { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: '{"summary":"ok","actions":[]}' } } },
        { type: "result", is_error: false },
      ]);
    });

    const host = createConsoleIsolatedAgentHost({
      baseUrl: () => "http://127.0.0.1:1",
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
      continuation: "oneshot",
      settlement: "result-required",
      timeoutMs: 10_000,
      autoMemoryEnabled: true as never,
    })).rejects.toThrow("isolated_options_invalid");
    await expect(host.createSession({
      model: "sonnet",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      continuation: "oneshot",
      settlement: "result-required",
      timeoutMs: 10_000,
      autoMemoryEnabled: false,
      tools: { builtins: ["Read"] as never },
    })).rejects.toThrow("isolated_options_invalid");

    const session = await host.createSession({
      model: "sonnet",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      continuation: "oneshot",
      settlement: "result-required",
      timeoutMs: 10_000,
      maxTurns: 1,
      autoMemoryEnabled: false,
      tools: { builtins: [], custom: [] },
    });
    await session.send("data");
    const tempRoot = capturedSdkOptions?.tempRoot as string;
    expect(typeof tempRoot).toBe("string");
    expect(tempRoot).not.toBe(claudeHome);
    expect(capturedSdkOptions?.home).toBeUndefined();
    expect(capturedSdkOptions?.settingSources).toBeUndefined();
    expect(capturedSdkOptions?.allowAmbientMcpServers).toBeUndefined();
    expect(capturedSdkOptions?.autoMemoryEnabled).toBe(false);
    expect(turns[0]).toMatchObject({ tools: [], allowedTools: [], mcpServers: {}, permissionMode: "dontAsk" });
    await session.dispose();
    await expect(fsp.stat(tempRoot)).rejects.toMatchObject({ code: "ENOENT" });
    await host.dispose();

    // Antigravity 런타임도 사용자 ~/.gemini 대신 격리 geminiDir과 tools:[], inheritMcp:false 프로필을 사용한다.
    const agyDir = path.join(fakeHome, "fleet-agy");
    const profileReceipt = path.join(fakeHome, "agy-profile.txt");
    const agyHost = createConsoleIsolatedAgentHost({
      baseUrl: () => "http://127.0.0.1:1",
      resolveExecutablePath: async () => { throw new Error("unexpected_claude"); },
      runtimes: {
        antigravity: {
          geminiDir: agyDir,
          executableOverride: () => process.execPath,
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
    const agySession = await agyHost.createSession({
      model: "antigravity--gemini-4-neon",
      systemPrompt: MEMORY_CONSOLIDATION_PROMPT,
      continuation: "oneshot",
      settlement: "result-required",
      timeoutMs: 10_000,
      maxTurns: 1,
      autoMemoryEnabled: false,
      tools: { builtins: [], custom: [] },
    });
    const profilePath = await fsp.readFile(profileReceipt, "utf8");
    expect(profilePath).toContain(path.join(".agents", "agents", "fleet-isolated-"));
    await agySession.dispose();
    await expect(fsp.stat(profilePath)).rejects.toMatchObject({ code: "ENOENT" });
    await agyHost.dispose();
  });

  it("runs after a normal idle turn with <=10 candidates, skips quiet TF turns, deduplicates concurrent triggers, preempts on person message, caps failure retries, and supports chat tool + route manual trigger", async () => {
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

    // 비보호 후보 12개 + 보호 person 1개 생성 -> 모델에는 최대 10개만 전달되고 person은 제외된다.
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
    const personEntry = store.memory.save(commodoreId, {
      branch: "person",
      topic: "style",
      slug: "concise",
      title: "Be concise",
      description: "Person preference",
      why: "User asked directly",
      how: "Keep replies short",
    });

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

    const appliedPlans: MemoryConsolidationApplyPlanInput[] = [];
    const recordedFailures: { error: string; trigger: string }[] = [];
    const recordedDeferred: { reason: string; trigger: string }[] = [];
    let state = {
      baselineAt: clock,
      lastSuccessAt: clock as number | null,
      lastFailureAt: null as number | null,
      consecutiveFailures: 0,
      nextRetryAt: null as number | null,
      pendingChangedCount: 5,
      staleRecheckCount: 0,
    };
    const inspectCalls: { mode?: string; newEvidenceRefs?: readonly string[] }[] = [];

    const storagePort: MemoryConsolidationStorePort = {
      inspectCandidates(_cid, opts) {
        inspectCalls.push({ ...(opts?.mode ? { mode: opts.mode } : {}), ...(opts?.newEvidenceRefs ? { newEvidenceRefs: opts.newEvidenceRefs } : {}) });
        const inspected = [
          ...saved.map((entry, i) => makeInspectedCandidate(entry, `digest-${i + 1}`, { stale: clock - entry.verified > MEMORY_STALE_MS })),
          // 저장소가 실수로 person을 섞더라도 runner 2차 방어가 제외해야 한다.
          makeInspectedCandidate(personEntry, "digest-person"),
        ];
        return { ...state, candidates: inspected };
      },
      applyPlan(plan) {
        appliedPlans.push(plan);
        state.lastSuccessAt = plan.evaluatedAt;
        state.lastFailureAt = null;
        state.consecutiveFailures = 0;
        state.nextRetryAt = null;
        state.pendingChangedCount = 0;
        return { runId: plan.runId, status: "applied", applied: plan.actions.length };
      },
      recordRunFailure(_cid, input) {
        recordedFailures.push({ error: input.error, trigger: input.trigger });
        state.lastFailureAt = input.finishedAt;
        state.consecutiveFailures += 1;
        state.nextRetryAt = state.consecutiveFailures === 1 ? input.finishedAt + CONSOLIDATION_RETRY_DELAY_MS : null;
      },
      recordRunDeferred(_cid, input) {
        recordedDeferred.push({ reason: input.reason, trigger: input.trigger });
      },
    };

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

    // 1) storage 포트 없으면 fail-closed (모델 호출 0회)
    const noStorageSupervisor = createCommodoreSupervisor({
      store,
      agent: residentAgent,
      isolatedAgent,
      theaterIds: () => ["t1"],
      cwd: () => commDir,
      theater: () => ({ label: "Repo", root: dir }),
      board: () => board,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      emit: () => {},
      now: () => clock,
    });
    noStorageSupervisor.sync("started");
    expect(noStorageSupervisor.consolidateMemory(commodoreId)).toEqual({ status: "unavailable", reason: "memory_consolidation_unavailable" });
    expect(isolatedCalls).toHaveLength(0);
    await noStorageSupervisor.dispose();

    // 2) 정상 배선 supervisor
    const supervisor = createCommodoreSupervisor({
      store,
      agent: residentAgent,
      isolatedAgent,
      memoryConsolidation: storagePort,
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
    tfStore.create({ name: "Ops", topic: "Triage", members: [commodoreId, peerCommodoreId] });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(residentTurns).toBe(2);
    expect(isolatedCalls).toHaveLength(0);

    // 일반 턴 완료 -> 유휴 정리 1회 실행, 최대 10항목, MEMORY_CONSOLIDATION_PROMPT 사용, person 제외
    store.transcriptAppend(commodoreId, { kind: "message", text: "hi at 24h" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(residentTurns).toBe(3);
    expect(isolatedCalls).toHaveLength(1);
    expect(isolatedCalls[0]!.options.systemPrompt).toBe(MEMORY_CONSOLIDATION_PROMPT);
    expect(isolatedCalls[0]!.options.autoMemoryEnabled).toBe(false);
    expect(isolatedCalls[0]!.options.tools).toEqual({ builtins: [], custom: [] });
    expect(isolatedCalls[0]!.disposed).toBe(true);
    expect(appliedPlans).toHaveLength(1);
    expect(appliedPlans[0]!.trigger).toBe("idle");
    expect(appliedPlans[0]!.candidates).toHaveLength(CONSOLIDATION_MAX_CANDIDATES);
    expect(appliedPlans[0]!.candidates.map((c) => c.ref)).not.toContain(personEntry.ref);
    expect(appliedPlans[0]!.candidates[0]).toEqual({ ref: "lessons/ci/rule-1", version: "digest-1" });
    expect(appliedPlans[0]!.actions).toEqual([{ op: "verify", ref: "lessons/ci/rule-1", reason: "Confirmed by obj-1", evidenceIds: ["objective:obj-1"] }]);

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
    expect(recordedDeferred).toContainEqual({ reason: "preempted", trigger: "manual" });

    // 4) 실패 후 1시간 재시도 1회만 허용, 재시도도 실패하면 추가 1시간 재시도 차단
    nextIsolatedBehavior = async () => { throw new Error("upstream_error"); };
    state.pendingChangedCount = 5;
    clock += CONSOLIDATION_INTERVAL_MS;
    store.transcriptAppend(commodoreId, { kind: "message", text: "trigger failure" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(1);
    expect(recordedFailures[0]!.trigger).toBe("idle");

    // 30분 뒤 일반 턴 -> 아직 1시간 안 지나 재시도 없음
    clock += 30 * 60_000;
    store.transcriptAppend(commodoreId, { kind: "message", text: "too early for retry" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(1);

    // 1시간 도달 뒤 일반 턴 -> 1회 재시도 실행 후 실패
    clock += 30 * 60_000;
    store.transcriptAppend(commodoreId, { kind: "message", text: "retry at 1h" });
    await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
    expect(recordedFailures).toHaveLength(2);
    expect(recordedFailures[1]!.trigger).toBe("retry");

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
    expect(appliedPlans[1]!.trigger).toBe("manual");

    await supervisor.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires manual HTTP route and refuses when storage consolidation is unsupported", async () => {
    const dir = makeTempDir("fleet-commodore-route-consolidate-");
    let body: unknown;
    let resPayload: { status: number; value: unknown } | undefined;
    const feature = createCommodoreFeature({
      paths: {
        fleetDataDir: dir,
        consoleDataDir: dir,
        resolveCommodoreTheaterPath: () => null,
        resolveObjectiveOwner: () => null,
        listCommodoreTheaters: () => [],
        workspaceHash,
        canonicalizeTheaterPath: (cwd) => fs.realpathSync.native(cwd),
        ensureWorkspaceDirectory: () => { throw new Error("unexpected"); },
        withDirectoryLock: (_lock, run) => run(),
      },
      events: { registerSseChannel: () => () => {}, subscribe: () => () => {}, publish: () => {} },
      http: {
        readJsonBody: async () => body,
        writeJson: (_res: unknown, status: number, value: unknown) => { resPayload = { status, value }; },
      } as never,
      security: { isTerminalAuthorized: () => true } as never,
      agent: { baseUrl: () => "http://127.0.0.1", resolveExecutablePath: async () => { throw new Error("unexpected_agent_launch"); } } as never,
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

    const lastSuccessAt = clock + MEMORY_STALE_MS + 10_000;
    clock = lastSuccessAt + CONSOLIDATION_INTERVAL_MS;
    const newEvidenceCalls: (readonly string[] | undefined)[] = [];
    const applied: MemoryConsolidationApplyPlanInput[] = [];

    const storagePort: MemoryConsolidationStorePort = {
      inspectCandidates(_cid, opts) {
        newEvidenceCalls.push(opts?.newEvidenceRefs);
        const unlocked = opts?.newEvidenceRefs?.includes(staleEntry.ref) === true;
        return {
          baselineAt: lastSuccessAt - CONSOLIDATION_INTERVAL_MS,
          lastSuccessAt,
          lastFailureAt: null,
          consecutiveFailures: 0,
          nextRetryAt: null,
          pendingChangedCount: 0,
          staleRecheckCount: unlocked ? 1 : 0,
          candidates: unlocked ? [makeInspectedCandidate(staleEntry, "v-stale", { stale: true, reasons: ["stale"] })] : [],
        };
      },
      applyPlan(plan) { applied.push(plan); return { status: "applied" }; },
      recordRunFailure() {},
      recordRunDeferred() {},
    };

    const consolidator = createCommodoreMemoryConsolidator({
      store,
      storage: storagePort,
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
      tfEnabled: () => false,
      canRun: () => true,
      isIdle: () => true,
      resolveCoordinates: async () => ({ model: "sonnet" }),
      now: () => clock,
    });

    const outcome = await consolidator.onIdle("c1");
    expect(outcome).toMatchObject({ status: "applied", trigger: "idle", candidateCount: 1 });
    expect(newEvidenceCalls).toEqual([undefined, [staleEntry.ref]]);
    expect(applied).toHaveLength(1);
    expect(applied[0]!.actions).toEqual([{ op: "verify", ref: staleEntry.ref, reason: "Updated objective confirms pnpm", evidenceIds: ["objective:obj-build"] }]);
    await consolidator.dispose();
  });
});
