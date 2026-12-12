import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import type { ClaudeSessionHandle } from "@fleet-console/agent-runtime/fleet";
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
import { createPluginAgentHost } from "../features/execution/host/agent/plugin-agent.js";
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
  const accounts = new Map<string, { pin: CodexTurnPin; auth: CodexTurnSubscriptionAuth; connected: boolean }>([
    ["primary", { pin: { id: "primary", connectionKey: "conn-p-1" }, auth: { accessToken: "tok-p-1", accountId: "acct-synth-p" }, connected: true }],
    ["secondary", { pin: { id: "secondary", connectionKey: "conn-s-1" }, auth: { accessToken: "tok-s-1", accountId: "acct-synth-s" }, connected: true }],
  ]);
  let selectedId: string | null = "primary";
  const readSelectedPin = async (): Promise<CodexTurnPin | null> => {
    const entry = selectedId ? accounts.get(selectedId) : undefined;
    return entry?.connected ? { ...entry.pin } : null;
  };
  const readSubscription = async (pin?: CodexTurnPin): Promise<CodexTurnSubscriptionAuth | null> => {
    const target = pin ?? await readSelectedPin();
    const entry = target ? accounts.get(target.id) : undefined;
    return entry && entry.connected && entry.pin.connectionKey === target!.connectionKey ? { ...entry.auth } : null;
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
  readonly resume: string | undefined;
  readonly closed: () => boolean;
  readonly emit: (msg: ClaudeGatewayMessage) => void;
}

function createFakeSessionSdk(
  configDir: string,
  onSend: (input: { readonly text: string; readonly child: FakeSessionChild }) => void,
) {
  const spawned: FakeSessionChild[] = [];
  const createSdk = vi.fn(async (sdkOptions: ClaudeGatewaySdkOptions) => {
    const slotToken = extractSlotToken(sdkOptions.env);
    return {
      configDir,
      models: sdkOptions.models,
      dispose: async () => undefined,
      openSession: async (request: { readonly resume?: string }) => {
        const queue: ClaudeGatewayMessage[] = [];
        let waiting: (() => void) | null = null;
        let closed = false;
        const wake = () => { const fn = waiting; waiting = null; fn?.(); };
        const emit = (msg: ClaudeGatewayMessage) => { queue.push(msg); wake(); };
        const child: FakeSessionChild = { slotToken, resume: request.resume, closed: () => closed, emit };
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
          close() { closed = true; wake(); },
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
  return { spawned, createSdk };
}

function fakeClaudeHandle(sessionId: string): ClaudeSessionHandle {
  return {
    sessionId,
    coordinate: { kind: "resume", sessionId },
    claudeCodeSystemPrompt: "off",
    sdk: {
      options: { settingSources: ["user"], allowAmbientMcpServers: false, disableBundledSkills: true },
      request: { resume: sessionId, permissionMode: "bypassPermissions" },
    },
  };
}

describe("Codex logical-turn execution boundaries", () => {
  it("strips inherited slot headers, rotates chat children with resume after live jobs finish, preserves Commander recovery carry, and spares non-Codex sessions", async () => {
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
    let mode: "ok" | "bg" | "fail" = "ok";
    const { spawned, createSdk } = createFakeSessionSdk(configDir, ({ child }) => {
      void binder.resolveAuth({ slotHeaderPresent: true, ...(child.slotToken ? { slotToken: child.slotToken } : {}) }).then((auth) => {
        resolvedAccounts.push(auth.status === "ok" ? auth.auth.accountId : null);
        child.emit({ type: "system", subtype: "init", session_id: "sid-chat-1" });
        if (mode === "bg") {
          mode = "ok";
          child.emit({ type: "system", subtype: "task_started", task_id: "bg-1", task_type: "local_agent", description: "bg" });
          child.emit({ type: "result", subtype: "success", session_id: "sid-chat-1", is_error: false, duration_ms: 1 });
        } else if (mode === "fail") {
          mode = "ok";
          child.emit({ type: "result", subtype: "error_during_execution", session_id: "sid-chat-1", is_error: true, duration_ms: 1, errors: ["API Error: 503 service_unavailable"] });
        } else {
          child.emit({ type: "assistant", session_id: "sid-chat-1", message: { content: [{ type: "text", text: "done" }] } });
          child.emit({ type: "result", subtype: "success", session_id: "sid-chat-1", is_error: false, duration_ms: 1 });
        }
      });
    });

    const registry = new AgentChatRegistry(createSdk as never, { idleTtlMs: null });
    const turnEnds: ConsoleTurnEnd["output"][] = [];
    const makeSeed = (model: string): AgentChatSessionSeed => ({
      baseUrl: "http://127.0.0.1:9/api/v1/ai-gateway",
      model,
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
    });

    try {
      const commander = await registry.ensure("obj-cmd", () => makeSeed(CODEX_MODEL));
      mode = "bg";
      expect(await new Promise<string>((r) => commander.send("t1", {}, (o) => r(o)))).toBe("succeeded");
      const child1 = spawned[0]!;
      expect(child1.slotToken).toBeTruthy();

      // Switch globally while bg-1 is running: bg subagent stays on primary and child1 is not closed early.
      store.select("secondary");
      const bgAuth = await binder.resolveAuth({ slotHeaderPresent: true, slotToken: child1.slotToken!, subagentId: "sub-1" });
      expect(bgAuth).toMatchObject({ status: "ok", auth: { accountId: "acct-synth-p" } });

      const t2 = new Promise<string>((r) => commander.send("t2", {}, (o) => r(o)));
      await new Promise((r) => setTimeout(r, 20));
      expect(child1.closed()).toBe(false);
      expect(spawned).toHaveLength(1);

      // Completing bg-1 revokes child1's slot (blocking late requests) and resumes sid-chat-1 on secondary.
      child1.emit({ type: "system", subtype: "task_notification", task_id: "bg-1", status: "completed", summary: "done" });
      expect(await t2).toBe("succeeded");
      expect(child1.closed()).toBe(true);
      expect(spawned).toHaveLength(2);
      expect(spawned[1]!.resume).toBe("sid-chat-1");
      expect(spawned[1]!.slotToken).not.toBe(child1.slotToken);
      expect(resolvedAccounts.at(-1)).toBe("acct-synth-s");
      expect(await binder.resolveAuth({ slotHeaderPresent: true, slotToken: child1.slotToken! })).toMatchObject({ status: "refused", reason: "invalid_slot" });

      // Commander 1x recovery retry stays on secondary after global switch back to primary; genuine new input rotates.
      mode = "fail";
      expect(await new Promise<string>((r) => commander.send("t3", {}, (o) => r(o)))).toBe("failed");
      const failedRev = turnEnds.at(-1)!.revision!;
      store.select("primary");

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
      expect(spawned).toHaveLength(2);
      expect(resolvedAccounts.at(-1)).toBe("acct-synth-s");
      detach();
      control.dispose();

      expect(await new Promise<string>((r) => commander.send("fresh-human", {}, (o) => r(o)))).toBe("succeeded");
      expect(spawned).toHaveLength(3);
      expect(resolvedAccounts.at(-1)).toBe("acct-synth-p");

      // Native Claude session is untouched by Codex selection switches.
      const native = await registry.ensure("obj-native", () => makeSeed("opus[1m]"));
      expect(await new Promise<string>((r) => native.send("n1", {}, (o) => r(o)))).toBe("succeeded");
      const nativeChild = spawned.at(-1)!;
      store.select("secondary");
      expect(await new Promise<string>((r) => native.send("n2", {}, (o) => r(o)))).toBe("succeeded");
      expect(nativeChild.closed()).toBe(false);
    } finally {
      await registry.disposeAll();
      binder.dispose();
    }
  });

  it("carries Commodore retry pins across all reentry paths, separates failed messages/mail/wakes from new inputs, explicitly refuses resident switches, and recovers non-resident reopen failures", async () => {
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
      // MSG-ONE: initial + auto + manual + retryNewSession fail transiently, then mail-preempted retry succeeds.
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: true },
      // After explicit retryNewSession on secondary: MSG-TWO + MAIL-NEW succeed.
      { ok: true },
      // MAIL-A fails transiently on secondary, retries alone while MAIL-B arrives, then retryNewSession delivers MAIL-B on primary.
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: true },
      { ok: true },
      // Pure wake (ask-answered) fails transiently on primary, retries alone while MSG-AFTER-WAKE arrives.
      { ok: false, detail: "API Error: 503 service unavailable" },
      { ok: true },
    ];
    const turns: Array<{ readonly prompt: string; readonly accountId: string | null; readonly slotToken: string | null }> = [];
    const { spawned, createSdk } = createFakeSessionSdk(claudeHome, ({ text, child }) => {
      void binder.resolveAuth({ slotHeaderPresent: true, ...(child.slotToken ? { slotToken: child.slotToken } : {}) }).then((auth) => {
        turns.push({ prompt: text, accountId: auth.status === "ok" ? auth.auth.accountId : null, slotToken: child.slotToken });
        const next = outcomes.shift() ?? { ok: true as const };
        child.emit(next.ok ? { type: "result", is_error: false, result: "ok" } : { type: "result", is_error: true, result: next.detail });
      });
    });

    const agent = createConsoleResidentAgentHost({
      baseUrl: () => "http://127.0.0.1:9/api/v1/ai-gateway",
      resolveExecutablePath: async () => "/synthetic/claude",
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
      // 1) Failed human message carries primary across auto, manual, retryNewSession, and mail-preempted retry without mixing MSG-TWO/MAIL-NEW.
      cStore.transcriptAppend("c1", { kind: "message", text: "MSG-ONE" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      store.select("secondary");
      cStore.transcriptAppend("c1", { kind: "message", text: "MSG-TWO" });
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 10);
      await supervisor.retry("c1");
      await supervisor.retryNewSession("c1");
      cStore.transcriptAppend("c1", { kind: "received", messageId: "m-new", from: { id: "c2", alias: "Peer" }, text: "MAIL-NEW" });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);

      expect(turns).toHaveLength(5);
      for (const turn of turns) {
        expect(turn.accountId).toBe("acct-synth-p");
        expect(turn.prompt).toContain("MSG-ONE");
        expect(turn.prompt).not.toContain("MSG-TWO");
        expect(turn.prompt).not.toContain("MAIL-NEW");
      }
      expect(turns[3]!.slotToken).not.toBe(turns[0]!.slotToken);

      // Genuine new MSG-TWO + MAIL-NEW on the pinned resident session explicitly refuse with codex_selection_changed (no silent reuse or forced rotation).
      expect(supervisor.status("c1")).toMatchObject({ phase: "error", reason: "codex_selection_changed" });
      expect(spawned.at(-1)!.closed()).toBe(false);

      // Explicit retryNewSession opens a fresh session on secondary and delivers MSG-TWO + MAIL-NEW.
      await supervisor.retryNewSession("c1");
      expect(turns).toHaveLength(6);
      expect(turns[5]!.accountId).toBe("acct-synth-s");
      expect(turns[5]!.prompt).toContain("MSG-TWO");
      expect(turns[5]!.prompt).toContain("MAIL-NEW");

      // 2) Failed mail + new mail separation: MAIL-A retries alone on secondary while MAIL-B waits for separate turn.
      cStore.transcriptAppend("c1", { kind: "received", messageId: "m-a", from: { id: "c2", alias: "Peer" }, text: "MAIL-A" });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      store.select("primary");
      cStore.transcriptAppend("c1", { kind: "received", messageId: "m-b", from: { id: "c2", alias: "Peer" }, text: "MAIL-B" });
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 50);
      expect(turns).toHaveLength(8);
      expect(turns[7]!.accountId).toBe("acct-synth-s");
      expect(turns[7]!.prompt).toContain("MAIL-A");
      expect(turns[7]!.prompt).not.toContain("MAIL-B");
      expect(supervisor.status("c1")).toMatchObject({ phase: "error", reason: "codex_selection_changed" });

      await supervisor.retryNewSession("c1");
      expect(turns).toHaveLength(9);
      expect(turns[8]!.accountId).toBe("acct-synth-p");
      expect(turns[8]!.prompt).toContain("MAIL-B");

      // 3) Failed wake without messages + genuine new human message separation.
      cStore.transcriptAppend("c1", { kind: "ask-answered", askId: "a1", answers: [{ question: "Q1", selected: ["yes"], text: "yes" }] });
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      store.select("secondary");
      cStore.transcriptAppend("c1", { kind: "message", text: "MSG-AFTER-WAKE" });
      await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]! + 10);
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 10);
      expect(turns).toHaveLength(11);
      expect(turns[10]!.accountId).toBe("acct-synth-p");
      expect(turns[10]!.prompt).not.toContain("MSG-AFTER-WAKE");
      expect(supervisor.status("c1")).toMatchObject({ phase: "error", reason: "codex_selection_changed" });

      // 4) Non-resident agent-session recovers cleanly after a reopen failure without reusing revoked slots.
      const pluginSlots: string[] = [];
      const pluginAccounts: string[] = [];
      let failOnce = true;
      const pluginHost = createPluginAgentHost({
        baseUrl: () => "http://127.0.0.1:9/api/v1/ai-gateway",
        resolveExecutablePath: async () => "/synthetic/claude",
        codexTurns: binder,
        createSdk: async (sdkOptions) => {
          const slotToken = extractSlotToken(sdkOptions.env);
          if (slotToken) pluginSlots.push(slotToken);
          if (pluginSlots.length === 2 && failOnce) {
            failOnce = false;
            throw new Error("reopen_boom");
          }
          return {
            dispose: async () => undefined,
            startTurn: async () => {
              const auth = await binder.resolveAuth({ slotHeaderPresent: true, ...(slotToken ? { slotToken } : {}) });
              expect(auth.status).toBe("ok");
              if (auth.status === "ok") pluginAccounts.push(auth.auth.accountId);
              return { close() {}, getContextUsage: async () => null, async *[Symbol.asyncIterator]() { yield { type: "result", is_error: false }; } };
            },
          } as unknown as ClaudeGatewaySdk;
        },
      });
      try {
        store.select("primary");
        const pluginSession = await pluginHost.createSession({ model: CODEX_MODEL, systemPrompt: "s", continuation: "conversation", settlement: "result" });
        await pluginSession.send("p1");
        store.select("secondary");
        await expect(pluginSession.send("p2-fail")).rejects.toThrow("reopen_boom");
        await pluginSession.send("p3-recover");
        expect(pluginSlots).toHaveLength(3);
        expect(pluginAccounts).toEqual(["acct-synth-p", "acct-synth-s"]);
        expect(await binder.resolveAuth({ slotHeaderPresent: true, slotToken: pluginSlots[0]! })).toMatchObject({ status: "refused", reason: "invalid_slot" });
        expect(await binder.resolveAuth({ slotHeaderPresent: true, slotToken: pluginSlots[1]! })).toMatchObject({ status: "refused", reason: "invalid_slot" });
        await pluginSession.dispose();
      } finally {
        await pluginHost.dispose();
      }
    } finally {
      await supervisor.dispose();
      await agent.dispose();
      binder.dispose();
    }
  });
});
