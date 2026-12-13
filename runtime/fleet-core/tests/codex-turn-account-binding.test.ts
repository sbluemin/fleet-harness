import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmbeddedMcpServer, type ClaudeGatewayMessage, type ClaudeGatewaySdk, type ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import { SDK_CLAUDE_SKILL_OVERRIDES, type ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
import {
  FLEET_EXECUTION_SLOT_HEADER,
  createCodexTurnBinder,
  readExecutionSlotHeader,
  type CodexTurnPin,
  type CodexTurnSubscriptionAuth,
} from "@fleet-console/ai-gateway";
import { DEFAULT_EXPERIMENT_SETTINGS } from "@fleet-console/protocol/features/settings/shared/experiments";
import type { ConsoleObjectiveObservation, ConsoleTurnEnd } from "@fleet-console/protocol/features/execution/shared/control";

import { createCommodoreStore } from "../features/commodore/host/store.js";
import { COALESCE_MS, RETRY_DELAYS_MS, createCommodoreSupervisor } from "../features/commodore/host/supervisor.js";
import { AgentChatRegistry, type AgentChatSessionSeed } from "../features/execution/host/agent/chat-session.js";
import { createConsoleResidentAgentHost } from "../features/execution/host/agent/console-resident.js";
import { stripConsoleInternalEnv } from "../features/execution/host/agent/launch-env.js";
import { createConsoleControl } from "../features/execution/host/console-control.js";
import type { CommodoreBoardAdapter } from "../features/objectives/shared/commodore-board.js";

const CODEX_MODEL = "claude-gateway--codex--gpt-6.2-sol";
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createSyntheticCodexStore() {
  const accounts = new Map<string, { pin: CodexTurnPin; auth: CodexTurnSubscriptionAuth }>([
    ["primary", { pin: { id: "primary", connectionKey: "conn-p-1" }, auth: { accessToken: "tok-p-1", accountId: "acct-synth-p" } }],
    ["secondary", { pin: { id: "secondary", connectionKey: "conn-s-1" }, auth: { accessToken: "tok-s-1", accountId: "acct-synth-s" } }],
  ]);
  let selectedId: string | null = "primary";
  const readSelectedPin = async (): Promise<CodexTurnPin | null> => {
    const entry = selectedId ? accounts.get(selectedId) : undefined;
    return entry ? { ...entry.pin } : null;
  };
  const readSubscription = async (pin?: CodexTurnPin): Promise<CodexTurnSubscriptionAuth | null> => {
    const target = pin ?? await readSelectedPin();
    const entry = target ? accounts.get(target.id) : undefined;
    return entry && entry.pin.connectionKey === target!.connectionKey ? { ...entry.auth } : null;
  };
  return {
    readSelectedPin,
    readSubscription,
    select(id: string | null) { selectedId = id; },
  };
}

function extractSlotToken(env: Readonly<Record<string, string | undefined>> | undefined): string | null {
  const raw = env?.ANTHROPIC_CUSTOM_HEADERS;
  if (!raw) return null;
  for (const line of raw.split(/\r?\n/u)) {
    const colon = line.indexOf(":");
    if (colon > 0 && line.slice(0, colon).trim().toLowerCase() === FLEET_EXECUTION_SLOT_HEADER) {
      return readExecutionSlotHeader(line.slice(colon + 1));
    }
  }
  return null;
}

interface FakeSessionChild {
  readonly slotToken: string | null;
  readonly emit: (msg: ClaudeGatewayMessage) => void;
}

function createFakeSessionSdk(
  configDir: string,
  onSend: (input: { readonly text: string; readonly child: FakeSessionChild }) => void,
) {
  let openCount = 0;
  let closeCount = 0;
  const spawned: FakeSessionChild[] = [];
  const createSdk = vi.fn(async (sdkOptions: ClaudeGatewaySdkOptions) => {
    const slotToken = extractSlotToken(sdkOptions.env);
    return {
      configDir,
      models: sdkOptions.models,
      dispose: async () => undefined,
      openSession: async () => {
        openCount += 1;
        const queue: ClaudeGatewayMessage[] = [];
        let waiting: (() => void) | null = null;
        let closed = false;
        const wake = () => { const fn = waiting; waiting = null; fn?.(); };
        const emit = (msg: ClaudeGatewayMessage) => { queue.push(msg); wake(); };
        const child: FakeSessionChild = { slotToken, emit };
        spawned.push(child);
        return {
          send(input: unknown) {
            const text = typeof input === "string"
              ? input
              : Array.isArray(input)
                ? input.flatMap((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? [String((b as { text?: unknown }).text ?? "")] : [])).join("\n")
                : String(input);
            onSend({ text, child });
          },
          interrupt: async () => undefined,
          stopTask: async () => undefined,
          backgroundTasks: async () => true,
          supportedCommands: async () => null,
          supportedAgents: async () => null,
          supportedSkills: async () => null,
          reloadSkills: async () => null,
          setModel: async () => undefined,
          applySessionSettings: async () => undefined,
          getContextUsage: async () => null,
          close() {
            if (!closed) { closed = true; closeCount += 1; wake(); }
          },
          [Symbol.asyncIterator]() {
            return {
              async next(): Promise<IteratorResult<ClaudeGatewayMessage>> {
                for (;;) {
                  const item = queue.shift();
                  if (item !== undefined) return { done: false, value: item };
                  if (closed) return { done: true, value: undefined };
                  await new Promise<void>((resolve) => { waiting = resolve; });
                }
              },
            };
          },
        };
      },
    } as unknown as ClaudeGatewaySdk;
  });
  return { spawned, createSdk, counts: () => ({ openCount, closeCount }) };
}

function fakeClaudeHandle(sessionId: string): ClaudeSessionHandle {
  return {
    sessionId,
    coordinate: { kind: "resume", sessionId },
    claudeCodeSystemPrompt: "off",
    sdk: {
      options: {
        settingSources: ["user"],
        allowAmbientMcpServers: false,
        disableBundledSkills: true,
        skillOverrides: SDK_CLAUDE_SKILL_OVERRIDES,
      },
      request: { resume: sessionId, permissionMode: "bypassPermissions" },
    },
  };
}

describe("Codex logical-turn account pinning on long-lived sessions", () => {
  it("keeps one chat SDK child alive across in-progress A, recovery retry A, and new turn B with zero close/open on switch", async () => {
    const stripped = stripConsoleInternalEnv({
      ANTHROPIC_CUSTOM_HEADERS: `${FLEET_EXECUTION_SLOT_HEADER}: leaked-0123456789abcdef0123456789abcd\nx-fleet-model-speed: gpt-6.2-sol=fast`,
    });
    expect(stripped.ANTHROPIC_CUSTOM_HEADERS).toBe("x-fleet-model-speed: gpt-6.2-sol=fast");

    const store = createSyntheticCodexStore();
    const binder = createCodexTurnBinder({ readSelectedPin: store.readSelectedPin, readSubscription: store.readSubscription });
    const configDir = makeTempDir("codex-chat-home-");
    const projectDir = path.join(configDir, "projects", "-tmp-synth");
    fs.mkdirSync(projectDir, { recursive: true });
    const transcriptPath = path.join(projectDir, "sid-chat-1.jsonl");
    fs.writeFileSync(transcriptPath, `${JSON.stringify({ type: "user", message: { role: "user", content: "seed" } })}\n`);

    const resolvedAccounts: Array<string | null> = [];
    let turnNumber = 0;
    const { spawned, createSdk, counts } = createFakeSessionSdk(configDir, ({ child }) => {
      turnNumber += 1;
      const current = turnNumber;
      // Turn 1 switches globally mid-turn after slot binding, proving in-progress turn A stays on primary.
      if (current === 1) store.select("secondary");
      void binder.resolveAuth({ slotHeaderPresent: true, ...(child.slotToken ? { slotToken: child.slotToken } : {}) }).then((auth) => {
        resolvedAccounts.push(auth.status === "ok" ? auth.auth.accountId : null);
        child.emit({ type: "system", subtype: "init", session_id: "sid-chat-1" });
        if (current === 1) {
          child.emit({ type: "result", subtype: "error_during_execution", session_id: "sid-chat-1", is_error: true, duration_ms: 1, errors: ["API Error: 503 service_unavailable"] });
        } else {
          child.emit({ type: "assistant", session_id: "sid-chat-1", message: { content: [{ type: "text", text: "done" }] } });
          child.emit({ type: "result", subtype: "success", session_id: "sid-chat-1", is_error: false, duration_ms: 1 });
        }
      });
    });

    const registry = new AgentChatRegistry(createSdk as never, { idleTtlMs: null });
    const turnEnds: ConsoleTurnEnd["output"][] = [];
    const seed: AgentChatSessionSeed = {
      baseUrl: "http://127.0.0.1:9/api/v1/ai-gateway",
      model: CODEX_MODEL,
      effort: "high",
      cwd: "/tmp/synth",
      claudeConfigDir: configDir,
      origin: { kind: "resume", transcriptPath },
      codexTurns: binder,
      resolveClaudeSession: async () => fakeClaudeHandle("sid-chat-1"),
      onProviderSessionUpdate: () => undefined,
      onTurnEnd: (output) => { turnEnds.push(output); },
      reportActivity: () => true,
      canReportActivity: () => true,
      reportAwaiting: () => undefined,
      reportBackgroundPending: () => undefined,
    };

    try {
      const commander = await registry.ensure("obj-cmd", () => seed);
      // 1) Turn A starts on primary, switches globally to secondary mid-turn, stays on primary and fails transiently.
      expect(await new Promise<string>((r) => commander.send("turn-A", {}, (o) => r(o)))).toBe("failed");
      const failedRev = turnEnds.at(-1)!.revision!;

      // 2) Commander 1x recovery retry stays pinned to primary on the exact same child.
      const recoveryText = "Continuing once after a temporary model error.";
      const control = createConsoleControl({
        directory: makeTempDir("codex-ctl-"),
        objectiveRecords: () => [{ id: "obj-cmd", commodoreId: "c1", theaterId: "t1", title: "Cmd", type: "agent", launchedBy: { kind: "plugin", pluginId: "objectives" }, ts: { createdAt: 1, updatedAt: 1 } } as never],
        theaters: () => [{ id: "t1", name: "T1" }],
        pluginAvailable: () => true,
      });
      const detach = control.attach({
        observe: (): ConsoleObjectiveObservation => ({ activity: "idle", lifecycle: "live", generation: "g1", observedAt: new Date().toISOString(), source: "host", attention: { kind: "none" }, supportedActions: ["send"], output: commander.readConsoleOutput() }),
        execute: async () => ({ objectiveId: "obj-cmd", delivery: "queued" }),
        armRecoveryRetry: (_id, gen, rev, text) => (gen === "g1" ? commander.armRecoveryRetry(rev, text) : () => {}),
      });
      const disarm = control.armRecoveryRetry({ kind: "plugin", pluginId: "objectives" }, "obj-cmd", "g1", failedRev, recoveryText);
      const recovery = new Promise<string>((r) => commander.send(recoveryText, {}, (o) => r(o), { kind: "plugin", pluginId: "objectives" }));
      disarm();
      expect(await recovery).toBe("succeeded");
      detach();
      control.dispose();

      // 3) Genuine new turn B switches to secondary on the SAME SDK child with zero close/open.
      expect(await new Promise<string>((r) => commander.send("turn-B", {}, (o) => r(o)))).toBe("succeeded");
      expect(resolvedAccounts).toEqual(["acct-synth-p", "acct-synth-p", "acct-synth-s"]);
      expect(counts()).toEqual({ openCount: 1, closeCount: 0 });

      // Normal background follow-up request on the live child is not blocked.
      expect(await binder.resolveAuth({ slotHeaderPresent: true, slotToken: spawned[0]!.slotToken! })).toMatchObject({
        status: "ok",
        auth: { accountId: "acct-synth-s" },
      });
    } finally {
      await registry.disposeAll();
      binder.dispose();
    }
  });

  it("keeps one Commodore resident child alive across failed retry A and new turn B with zero close/open on switch", async () => {
    vi.useFakeTimers();
    const claudeHome = makeTempDir("codex-claude-home-");
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeHome);
    const store = createSyntheticCodexStore();
    const binder = createCodexTurnBinder({ readSelectedPin: store.readSelectedPin, readSubscription: store.readSubscription });
    const commodoreDir = makeTempDir("codex-comm-");
    const theaterDir = makeTempDir("codex-theater-");
    const cStore = createCommodoreStore({
      dirOf: (id) => (id === "c1" ? commodoreDir : null),
      commodoreIds: () => ["c1"],
      theatersOf: () => [{ path: theaterDir }],
      theaterIdsOf: () => ["t1"],
      emit: () => undefined,
      now: () => Date.now(),
    });
    cStore.setCoordinates("c1", { model: CODEX_MODEL, effort: "high" });

    const outcomes: Array<{ readonly ok: true } | { readonly ok: false; readonly detail: string }> = [
      { ok: false, detail: "API Error: 503 service unavailable" }, // Turn 1: MSG-ONE fails transiently on primary
      { ok: true },                                                 // Turn 2: auto-retry MSG-ONE stays on primary
      { ok: true },                                                 // Turn 3: new MSG-TWO switches to secondary on same child
      { ok: false, detail: "API Error: 503 service unavailable" }, // Turn 4: MAIL-A fails transiently on secondary
      { ok: true },                                                 // Turn 5: preempted retry sends ONLY MAIL-A on secondary
      { ok: true },                                                 // Turn 6: new MAIL-B switches to primary on same child
    ];
    const turns: Array<{ readonly prompt: string; readonly accountId: string | null }> = [];
    const { createSdk, counts } = createFakeSessionSdk(claudeHome, ({ text, child }) => {
      void binder.resolveAuth({ slotHeaderPresent: true, ...(child.slotToken ? { slotToken: child.slotToken } : {}) }).then((auth) => {
        turns.push({ prompt: text, accountId: auth.status === "ok" ? auth.auth.accountId : null });
        const next = outcomes.shift() ?? { ok: true as const };
        child.emit(next.ok ? { type: "result", is_error: false, result: "ok" } : { type: "result", is_error: true, result: next.detail });
      });
    });

    const agent = createConsoleResidentAgentHost({
      baseUrl: () => "http://127.0.0.1:9/api/v1/ai-gateway",
      resolveExecutablePath: async () => "/synthetic/claude",
      // The resident host requires a browser port even when no browser tools are used.
      browserMcp: {
        connectPlugin: () => ({
          recordCaller: () => null,
          embeddedServer: createEmbeddedMcpServer({ name: "test-browser", tools: [] }),
          tools: [], toolNames: [], endTurn() {}, async dispose() {},
        }),
      },
      codexTurns: binder,
      createSdk,
    });
    const board: CommodoreBoardAdapter = {
      tools: () => [],
      watch: () => ({ recount: () => new Map(), scope: () => null, empty: () => false, brief: () => null, attribute: (tool) => tool, dispose: () => undefined }),
      objective: () => null,
    };
    const supervisor = createCommodoreSupervisor({
      store: cStore,
      theaterIds: () => ["t1"],
      cwd: (id) => (id === "c1" ? theaterDir : null),
      agent,
      experiments: () => ({ ...DEFAULT_EXPERIMENT_SETTINGS, commodore: true }),
      theater: () => ({ label: "Synth", root: theaterDir }),
      board: () => board,
      emit: () => undefined,
      now: () => Date.now(),
    });

    try {
      // 1) MSG-ONE fails on primary; switch to secondary + enqueue MSG-TWO -> retry stays on primary, then MSG-TWO uses secondary on the SAME child.
      supervisor.sync("restart");
      cStore.transcriptAppend("c1", { kind: "message", text: "MSG-ONE" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      // Opening the resident session awaits an actual lstat of the temporary cwd, not a timer.
      await vi.waitFor(() => expect(supervisor.status("c1")).toMatchObject({ phase: "retrying", reason: "upstream_error" }));
      expect(turns).toHaveLength(1);
      store.select("secondary");
      cStore.transcriptAppend("c1", { kind: "message", text: "MSG-TWO" });
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 10);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);

      expect(turns).toHaveLength(3);
      expect(turns[0]!.accountId).toBe("acct-synth-p");
      expect(turns[1]!.accountId).toBe("acct-synth-p");
      expect(turns[1]!.prompt).toContain("MSG-ONE");
      expect(turns[1]!.prompt).not.toContain("MSG-TWO");
      expect(turns[2]!.accountId).toBe("acct-synth-s");
      expect(turns[2]!.prompt).toContain("MSG-TWO");
      expect(counts()).toEqual({ openCount: 1, closeCount: 0 });

      // 2) Failed mail + new mail separation on the SAME resident child with zero close/open.
      cStore.transcriptAppend("c1", { kind: "received", messageId: "m-a", from: { id: "c2", alias: "Peer" }, text: "MAIL-A" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      store.select("primary");
      cStore.transcriptAppend("c1", { kind: "received", messageId: "m-b", from: { id: "c2", alias: "Peer" }, text: "MAIL-B" });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);

      expect(turns).toHaveLength(6);
      expect(turns[3]!.accountId).toBe("acct-synth-s");
      expect(turns[4]!.accountId).toBe("acct-synth-s");
      expect(turns[4]!.prompt).toContain("MAIL-A");
      expect(turns[4]!.prompt).not.toContain("MAIL-B");
      expect(turns[5]!.accountId).toBe("acct-synth-p");
      expect(turns[5]!.prompt).toContain("MAIL-B");
      expect(counts()).toEqual({ openCount: 1, closeCount: 0 });
    } finally {
      await supervisor.dispose();
      await agent.dispose();
      binder.dispose();
    }
  });
});
