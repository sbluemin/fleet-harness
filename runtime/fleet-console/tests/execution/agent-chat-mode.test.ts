import { randomUUID } from "node:crypto";
import { createAntigravityRuntime } from "@fleet-console/agent-runtime/antigravity";
import type { RuntimeModel, RuntimePort } from "@fleet-console/agent-runtime/canonical";
import type { ExecutorSessionRequest } from "@fleet-console/agent-runtime/mcp";
import type { AgentOptionsService } from "@fleet-console/infra";
import type { OwnedChildRequest } from "@fleet-console/process";
import http from "node:http";
import { EventEmitter } from "node:events";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, promises as fs, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { DEFAULT_EXPERIMENT_SETTINGS, type ConsoleExperimentSettings } from "../../features/settings/shared/experiments.js";
import { readObjectiveLaunch, type ObjectiveRecordCreateInput, type ObjectiveRecord, type ObjectiveRecordPatchInput } from "../../features/objectives/shared/records/types.js";
import type { ConsoleRuntimeContext } from "../../features/execution/host/context.js";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createCommodoreOwnership } from "../../features/commodore/host/ownership.js";
import { chatOriginLabel, readChatJournalEvent, type AgentChatOrigin } from "../../features/execution/client/agent/chat/chat-events.js";
import { createObjectiveRuntimeMcpBinder } from "../../features/execution/host/agent/objective-runtime-mcp.js";
import { registerAgentRoutes } from "../../features/execution/host/agent/routes.js";
import { attachAgentChatSocket } from "../../features/execution/host/agent/chat-ws.js";
import { createConsoleControl } from "../../features/execution/host/console-control.js";
import { resolveAgentCliBinary } from "../../features/execution/host/agent/agent-cli-paths.js";
import { LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX, resolveLaunchAttachmentNamespaceRoot } from "../../features/execution/host/agent/launch-attachments.js";
import type { TerminalRuntime, TerminalSocket } from "../../features/execution/host/terminal/index.js";
import { createPluginTerminalTicketRegistry } from "../../features/execution/host/terminal/tickets.js";

function createTestChatSocket(onSend: (raw: string) => void): TerminalSocket {
  const closeListeners = new Set<() => void>();
  return {
    readyState: 1,
    send(data: Buffer) {
      onSend(data.toString("utf8"));
    },
    close() {
      for (const listener of closeListeners) listener();
    },
    on() {},
    once(event, listener) {
      if (event === "close") closeListeners.add(listener);
    },
  };
}

type TestRequest = http.IncomingMessage & { __body?: Record<string, unknown> };

const cleanups: Array<() => void | Promise<void>> = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  delete (globalThis as { __fleetAgentChatSdkFactory?: unknown }).__fleetAgentChatSdkFactory;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("agent chat mode routes", () => {
  it("only admits verified ACP models into authorized Objective Commander and member chats", async () => {
    const commanderId = "9121a6e0-be95-4779-8bec-e80b19303bfd";
    const memberId = "a3536518-a0f9-458f-9312-8e274fa3440a";
    const model = "agy/model";
    let catalog: RuntimeModel[] | undefined;
    let sequence = 0;
    const open = vi.fn<RuntimePort["open"]>(async ({ origin }) => {
      let end!: () => void;
      const untilClosed = new Promise<void>((resolve) => { end = resolve; });
      return {
        id: origin.mode === "new" ? { runtime: "antigravity", id: `private-${++sequence}` } : origin.session,
        capabilities: { load: "supported", resume: "supported" },
        events: { async *[Symbol.asyncIterator]() {
          if (origin.mode === "load") yield { sequence: 1, kind: "history-end" as const };
          await untilClosed;
        } },
        send: async () => {}, interrupt: async () => {}, respondToPermission: async () => {}, close: async () => { end(); },
      };
    });
    const h = await createHarness({ commanderId, readAntigravity: () => catalog, objectiveRuntime: { id: "antigravity", capabilities: {}, listModels: async () => catalog, open } });
    const owner = { kind: "plugin", pluginId: "objectives" } as const;
    const generic = { kind: "plugin", pluginId: "fleet-todo" } as const;
    const launch = { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", model: `antigravity--${model}`, dormant: true } as const;
    await expect(h.consoleControl.request(owner, { ...launch, newObjectiveId: commanderId })).rejects.toThrow("chat_runtime_model_unavailable");
    expect(h.objectiveRecord(commanderId)).toBeUndefined();
    catalog = [
      { model: { runtime: "antigravity", id: "" }, label: "empty ID" },
      { model: { runtime: "antigravity", id: "unverified" }, label: "  " },
      { model: { runtime: "claude", id: "claude" }, label: "wrong runtime" },
      { model: { runtime: "antigravity", id: model }, label: "Verified" },
    ];
    expect(h.consoleControl.checkObjectiveAntigravityModel(launch.model)).toBe(true);
    expect(h.consoleControl.checkObjectiveAntigravityModel(launch.model, "invalid")).toBe(false);
    expect(h.consoleControl.checkObjectiveAntigravityModel(model)).toBe(false);
    await expect(h.consoleControl.request(generic, { ...launch, newObjectiveId: commanderId })).rejects.toThrow("chat_runtime_role_unsupported");
    await expect(h.consoleControl.request(owner, launch)).rejects.toThrow("chat_runtime_role_unsupported");
    expect(open).not.toHaveBeenCalled();
    expect(await h.consoleControl.request(owner, { ...launch, newObjectiveId: commanderId })).toMatchObject({ objectiveId: commanderId });
    expect(await h.consoleControl.request(owner, { ...launch, parentObjectiveId: commanderId, childSessionId: memberId })).toMatchObject({ objectiveId: memberId });
    expect(open).not.toHaveBeenCalled();
    const confirmed = catalog;
    catalog = [];
    await expect(h.consoleControl.prepareChat(owner, commanderId)).rejects.toThrow("chat_runtime_model_unavailable");
    expect(open).not.toHaveBeenCalled();
    catalog = confirmed;
    await h.consoleControl.prepareChat(owner, commanderId);
    await h.consoleControl.prepareChat(owner, memberId);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls.map(([request]) => ({ model: request.model, origin: request.origin, policy: request.policy }))).toEqual([
      { model: { runtime: "antigravity", id: model }, origin: { mode: "new" }, policy: { settings: "isolated" } },
      { model: { runtime: "antigravity", id: model }, origin: { mode: "new" }, policy: { settings: "isolated" } },
    ]);
    await h.consoleControl.prepareChat(owner, commanderId); // The same connected child is still usable.
    await h.restart();
    await h.consoleControl.prepareChat(owner, commanderId);
    expect(open).toHaveBeenCalledTimes(3);
    expect(open.mock.lastCall?.[0].origin).toEqual({ mode: "load", session: { runtime: "antigravity", id: "private-1" } });
    expect(h.openSession).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform !== "darwin" || process.arch !== "arm64").each(["external", "durable"] as const)("carries %s Objective Commander and member turns from Console routes to a fake ACP child", async (layout) => {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "fleet-chat-acp-")));
    temporaryDirectories.push(root);
    const home = path.join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    const executable = path.join(root, "agy");
    const wireLog = path.join(root, "synthetic-wire.jsonl");
    const fixture = fileURLToPath(new URL("../../foundation/agent-runtime/tests/fixtures/fake-agy.mjs", import.meta.url));
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(executable, `#!/bin/sh\nexport FAKE_AGY_UNIQUE_SESSION=1 FAKE_AGY_WIRE_LOG=${quote(wireLog)}\nexec ${quote(process.execPath)} ${quote(fixture)} "$@"\n`, { mode: 0o700 });
    const spawnOwned = vi.fn((request: OwnedChildRequest) => {
      expect(request.command).toBe(executable); // Only the account-free fixture can be executed.
      const child = spawn(executable, [...request.args], { cwd: request.cwd, env: { ...request.env }, stdio: "pipe", detached: true });
      return Object.assign(child, { killGroup(signal: NodeJS.Signals = "SIGTERM") {
        return child.pid && child.exitCode === null && child.signalCode === null ? process.kill(-child.pid, signal) : false;
      } });
    });
    const ownership = layout === "durable" ? createCommodoreOwnership({ consoleDataDir: root, workspaceHash: () => "theater-1" }) : undefined;
    const commodoreId = ownership?.create() ?? "owner-1";
    const objectiveCwd = ownership?.creation(commodoreId).cwd;
    const port = createAntigravityRuntime({
      isManagedWorkspace: (cwd) => ownership?.isManagedObjectiveDirectory(cwd) === true,
      processes: { spawnOwned }, executablePath: executable, profile: "objective-project", consoleDataDir: root, env: { HOME: home },
    });
    const commanderId = "9121a6e0-be95-4779-8bec-e80b19303bfd";
    const memberId = "a3536518-a0f9-458f-9312-8e274fa3440a";
    const owner = { kind: "plugin", pluginId: "objectives" } as const;
    const model = "fake-carbon";
    const launch = { kind: "launch", commodoreId, theaterId: "theater-1", model: `antigravity--${model}`, dormant: true } as const;
    const h = await createHarness({ commanderId, commodoreId, objectiveCwd, syntheticMcp: true, objectiveRuntime: port, readAntigravity: port.readConfirmedModels });
    expect(spawnOwned).not.toHaveBeenCalled();
    await port.discoverModels();
    expect(h.consoleControl.checkObjectiveAntigravityModel(launch.model)).toBe(true);
    expect(spawnOwned).toHaveBeenCalledTimes(1);
    const readFrames = () => readFileSync(wireLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(readFrames().flatMap(frame => frame.method ?? [])).toEqual(["initialize", "session/new", "session/set_config_option", "session/close"]);
    if (objectiveCwd) {
      const alias = path.join(root, "objective-alias");
      const settings = path.join(root, "antigravity-gemini");
      symlinkSync(objectiveCwd, alias);
      mkdirSync(settings, { mode: 0o700 });
      const launchRequest = { origin: { mode: "new" }, model: { runtime: "antigravity", id: model }, policy: { settings: "isolated" } } as const;
      for (const cwd of [root, path.dirname(objectiveCwd), settings, home, alias]) {
        await expect(port.open({ ...launchRequest, cwd })).rejects.toMatchObject({ code: "policy-unavailable" });
      }
      await expect(port.open({ ...launchRequest, cwd: objectiveCwd, additionalRoots: [objectiveCwd] })).rejects.toMatchObject({ code: "policy-unavailable" });
    }
    await h.consoleControl.request(owner, { ...launch, newObjectiveId: commanderId });
    await h.consoleControl.request(owner, { ...launch, parentObjectiveId: commanderId, childSessionId: memberId });
    expect(spawnOwned).toHaveBeenCalledTimes(1);
    for (const [objectiveId, text] of [[commanderId, "synthetic commander turn"], [memberId, "synthetic member turn"]] as const) {
      await h.consoleControl.prepareChat(owner, objectiveId);
      await h.consoleControl.request(owner, { kind: "send", objectiveId, text });
      await vi.waitFor(() => expect(h.consoleControl.observe(objectiveId)).toMatchObject({ activity: "idle", output: { text: expect.stringContaining("allow,allow,allow,deny,deny,deny") } }));
    }
    expect(spawnOwned).toHaveBeenCalledTimes(3);
    await h.get(commanderId, "chat-catalog");
    expect(h.responses.at(-1)?.body).toMatchObject({ commands: expect.arrayContaining([
      { name: "schedule", description: "Schedule a fixture", argumentHint: "<time>" },
      { name: "rename", description: "Rename a fixture", argumentHint: "" },
    ]), skills: [] });
    await h.post(commanderId, "message", { text: "/schedule later" });
    await vi.waitFor(() => expect(h.consoleControl.observe(commanderId)).toMatchObject({ activity: "idle", output: { text: "fixture scheduled" } }));
    await vi.waitFor(async () => {
      await h.get(commanderId, "chat-catalog");
      expect(h.responses.at(-1)?.body).toMatchObject({ commands: [
        expect.objectContaining({ name: "compact" }), expect.objectContaining({ name: "rename" }),
      ] });
    });
    const stream = await h.openChatSocket(commanderId);
    const offset = stream.length;
    const liveEvents = () => stream.slice(offset).flatMap(({ raw }) => readChatJournalEvent(raw)?.event ?? []);
    await h.post(commanderId, "message", { text: "hold-after-output" });
    await vi.waitFor(() => expect(liveEvents()).toContainEqual(expect.objectContaining({ kind: "text-delta", text: "before steer." })));
    await h.post(commanderId, "message", { text: "late-steer" });
    await vi.waitFor(() => expect(liveEvents()).toContainEqual(expect.objectContaining({ kind: "turn-end", ok: true })));
    const ledger = liveEvents().filter(event => ["dispatch", "turn-start", "text", "turn-inject", "turn-end"].includes(event.kind));
    expect(ledger.map(event => event.kind)).toEqual(["dispatch", "turn-start", "text", "turn-inject", "text", "turn-end"]);
    expect(ledger[2]).toMatchObject({ text: "before steer. more old output." });
    expect(ledger[3]).toMatchObject({ text: "late-steer" });
    expect(ledger[4]).toMatchObject({ text: "after steer." });
    await h.post(commanderId, "chat-coordinates", { model: "antigravity--fake-neon", effort: null });
    expect(h.responses.at(-1)).toMatchObject({ status: 200, body: { ok: true, applied: "now" } });
    expect(h.consoleControl.readCoordinates(commanderId)).toMatchObject({ model: "antigravity--fake-neon" });
    expect(h.objectiveRecord(commanderId)?.session).toMatchObject({ model: "fake-neon", runtime: "antigravity" });
    await h.post(commanderId, "chat-coordinates", { model: "sonnet[1m]", effort: null });
    expect(h.responses.at(-1)).toMatchObject({ status: 409, body: { error: "coordinates_unsupported" } });
    if (objectiveCwd) expect(spawnOwned.mock.calls.slice(1).map(([request]) => request.cwd)).toEqual([objectiveCwd, objectiveCwd]);
    expect(h.openSession).not.toHaveBeenCalled();
    await h.restart();
    for (const child of spawnOwned.mock.results.map(result => result.value)) {
      expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    }
    for (const objectiveId of [commanderId, memberId]) await h.consoleControl.prepareChat(owner, objectiveId);
    expect(spawnOwned).toHaveBeenCalledTimes(5);
    expect(h.issueMcpSession.mock.calls.map(([request]) => request.label)).toEqual([`chat:${commanderId}`, `chat:${memberId}`, `chat:${commanderId}`, `chat:${memberId}`]);
    expect(h.releaseMcpSession.mock.calls.flat().sort()).toEqual([`chat:${commanderId}`, `chat:${memberId}`].sort());
    const frames = readFrames();
    expect(frames.filter(frame => frame.method === "session/prompt").map(frame => frame.params.prompt[0].text)).toEqual([
      expect.stringMatching(/^<fleet-origin plugin="objectives" .*\/>\nsynthetic commander turn$/),
      expect.stringMatching(/^<fleet-origin plugin="objectives" .*\/>\nsynthetic member turn$/),
      "/schedule later", "hold-after-output", "late-steer",
    ]);
    expect(frames.filter(frame => frame.method === "session/new")).toHaveLength(3);
    const loads = frames.filter(frame => frame.method === "session/load");
    expect(loads).toHaveLength(2);
    expect(loads.map(frame => frame.params.sessionId)).toEqual([commanderId, memberId].map(id => (h.objectiveRecord(id)?.session as { runtimeSession?: { id: string } }).runtimeSession?.id));
    expect(loads.every(frame => frame.params.mcpServers[0].name.startsWith("fleet-"))).toBe(true);
    expect(frames.some(frame => frame.method === "session/resume")).toBe(false);
    await expect(h.consoleControl.request(owner, { kind: "send", objectiveId: commanderId, text: "synthetic disconnected child" })).resolves.toMatchObject({ objectiveId: commanderId });
    await vi.waitFor(() => expect(spawnOwned.mock.results[3]?.value.exitCode).toBe(3));
    await h.consoleControl.prepareChat(owner, commanderId);
    const restore = readFrames().filter(frame => frame.method === "session/resume");
    expect(restore).toHaveLength(1);
    expect(restore[0].params.sessionId).toBe(loads[0].params.sessionId);
    expect(restore[0].params.mcpServers[0].name).not.toBe(loads[0].params.mcpServers[0].name);
  });
  it("routes an opted-in Console message through the existing Chat session and records its result", async () => {
    let autoMemoryEnabled = false;
    const harness = await createHarness({ basePromptEnabled: false, autoMemoryEnabled: () => autoMemoryEnabled });
    const sessionId = await harness.createSession();
    harness.attachProviderSession(sessionId);
    harness.allowConsoleUse(sessionId);
    const caller = { kind: "objectiveRecord" as const, objectiveId: sessionId };
    const delivered = harness.consoleControl.request(caller, { kind: "send", objectiveId: sessionId, text: "Inspect the build" });
    expect(harness.sends).toEqual([]);
    expect(await delivered).toMatchObject({ objectiveId: sessionId });
    await vi.waitFor(() => expect(harness.sends).toEqual(["Inspect the build"]));
    // 목표 밖의 평범한 채팅 Objective도 사람에게 묻는 도구와 계획 모드 도구 없이 연다.
    expect(harness.openSession.mock.calls[0]?.[0]).toMatchObject({ disallowedTools: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"] });
    // 사령관이 기본 시스템 지침을 끄면 SDK 표면은 systemPrompt 를 싣지 않는다.
    expect(harness.openSession.mock.calls[0]?.[0]).not.toHaveProperty("systemPrompt");
    expect(harness.sdkOptions[0]?.autoMemoryEnabled).toBe(false);
    expect(harness.objectiveRecord(sessionId)?.session).toMatchObject({ disableAutoMemory: true });
    expect(harness.sdkOptions[0]?.executablePath).toBe(resolveAgentCliBinary({ cliCommand: "claude", env: process.env, userPaths: {} }).resolved?.bin);
    await vi.waitFor(() => expect(harness.consoleControl.observe(sessionId)?.output.text).toContain("continuing"));
    const launched = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", text: "Run the next check" })).objectiveId;
    expect(launched).not.toBe(sessionId);
    await vi.waitFor(() => expect(harness.sends).toEqual(["Inspect the build", "Run the next check"]));
    // 목표의 지휘관은 휴면 채팅으로 태어나고, 첫 send가 PTY가 아닌 Chat 세션을 깨운다.
    const commander = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "commander" })).objectiveId;
    expect(harness.consoleControl.observe(commander)).toMatchObject({ lifecycle: "live", activity: "idle", supportedActions: ["send"] });
    expect(harness.sends).toHaveLength(2);
    autoMemoryEnabled = true;
    expect(harness.objectiveRecord(commander)?.session).toMatchObject({ disableAutoMemory: true });
    await harness.consoleControl.request(caller, { kind: "send", objectiveId: commander, text: "Begin the objective" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Begin the objective"));
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBe(false);
    await vi.waitFor(() => expect(readObjectiveLaunch(harness.objectiveRecord(commander)!).started).toBe(true));
    expect(harness.openSession.mock.calls.at(-1)?.[0]).toMatchObject({ disallowedTools: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"] });
    const member = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "member" })).objectiveId;
    expect(harness.objectiveRecord(member)?.session).toMatchObject({ disableAutoMemory: false });
    await harness.consoleControl.request(caller, { kind: "send", objectiveId: member, text: "Start the mission" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Start the mission"));
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBe(true);
    expect(harness.openSession.mock.calls.at(-1)?.[0]).toMatchObject({ disallowedTools: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"] });
    const dormantRecipient = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "dormant-member" })).objectiveId;
    // 수신 줄의 근거는 **보낸** 자식의 라이브 도구 호출과 그 결과, 그 둘뿐이다. 이 경로는 어느 쪽
    // 트랜스크립트도 읽지 않으며, 성공한 호출만이 받는 쪽 원장에 줄 하나를 세운다.
    const frames = await harness.openChatSocket(commander);
    const sentFrames = await harness.openChatSocket(member);
    const sentResult = (id: string) => sentFrames.map(({ raw }) => readChatJournalEvent(raw)?.event)
      .find((event) => event?.kind === "tool-result" && event.id === id);
    const sent = (id: string, to: string, text: string, extra: Record<string, unknown> = {}) => ({
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name: "SendMessage", input: { to, message: text } }] },
      ...extra,
    });
    // 실제 SDK가 돌려주는 모양 그대로다: 결과 본문은 문자열이 아니라 text 블록 배열이고, 거절도
    // `is_error` 없이 그 배열 안의 `success: false` 하나로 온다.
    const settled = (id: string, ok: boolean) => ({
      type: "user",
      message: {
        content: [{
          type: "tool_result",
          tool_use_id: id,
          content: [{ type: "text", text: JSON.stringify({ success: ok, message: ok ? "delivered" : "no such session" }) }],
        }],
      },
    });
    harness.emitToLatest(sent("call-1", "commander", "Check the mobile layout."));
    harness.emitToLatest(settled("call-1", true));
    await vi.waitFor(() => expect(frames.filter(({ event }) => event.kind === "received")).toHaveLength(1));
    // 이름 없는 발신자도 Objective 좌표는 확실하다. 명명된 호출과 같은 대표 전달 경로로 검사한다.
    delete (harness.objectiveRecord(member)!.session as Record<string, unknown>).sessionName;
    // 같은 호출을 다시 관측해도, 실패한 호출·서브에이전트 발신·이 Console이 모르는 이름도 줄을 세우지 않는다.
    harness.emitToLatest(settled("call-1", true));
    const sessionsBeforeFailure = harness.openSession.mock.calls.length;
    harness.emitToLatest(sent("call-2", "dormant-member", "Rejected send."));
    harness.emitToLatest(settled("call-2", false));
    // 기존 실패 케이스를 휴면 대상에게 보낸다. 수신자는 해석해도 도착·기동은 만들지 않고, 본문의 거절은 사유를 단 실패로 선다.
    await vi.waitFor(() => expect(sentResult("call-2")).toMatchObject({ recipientObjectiveId: dormantRecipient, ok: false, summary: "no such session" }));
    expect(frames.filter(({ event }) => event.kind === "received")).toHaveLength(1);
    expect(harness.consoleControl.observe(dormantRecipient)?.lifecycle).toBe("live");
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBeforeFailure);
    harness.emitToLatest(sent("call-3", "commander", "Subagent send.", { parent_tool_use_id: "job-1" }));
    harness.emitToLatest(settled("call-3", true));
    harness.emitToLatest(sent("call-4", "nobody-here", "Unknown target."));
    harness.emitToLatest(settled("call-4", true));
    harness.emitToLatest(sent("call-5", "commander", "Last word."));
    harness.emitToLatest(settled("call-5", true));
    const received = (): readonly Record<string, unknown>[] => frames.flatMap(({ event }) => (event.kind === "received" ? [event as unknown as Record<string, unknown>] : []));
    await vi.waitFor(() => expect(received()).toHaveLength(2));
    // 발신자 이름은 본문의 주장이 아니라 서버가 들고 있는 런치 이름이고, 좌표는 발신 Objective과 호출 id다.
    expect(received()[0]).toMatchObject({ id: `${member}:call-1`, from: "member", senderObjectiveId: member, text: "Check the mobile layout." });
    expect(received()[1]).toMatchObject({ from: harness.objectiveRecord(member)!.title, senderObjectiveId: member, text: "Last word." });
    await vi.waitFor(() => expect(sentResult("call-5")).toMatchObject({ recipientObjectiveId: commander }));
    expect(sentResult("call-2")).toMatchObject({ recipientObjectiveId: dormantRecipient });
    expect(sentResult("call-4")).not.toHaveProperty("recipientObjectiveId");
    // 그 턴이 닫히면 관측은 결과까지 성공한 최상위 발신의 받는 이름과 최종 응답 원문을 싣는다 — 거절·서브에이전트 발신은 없다.
    // 자식이 스스로 연 턴이라 사람의 턴이 아니다. 플러그인은 이 값으로 "실패 없이 닫혔지만 아무 말도 남기지 못한 턴"을 가른다.
    // 원장의 답은 표시 상한(60,000자)을 지나지만, 턴 보고에는 SDK result 원문 전체가 그대로 실린다.
    const answer = `Reported to the commander.\n  verbatim  \n\n\n${"원문 ".repeat(31_000)}END`;
    harness.emitToLatest({ type: "result", subtype: "success", is_error: false, duration_ms: 1, result: answer });
    await vi.waitFor(() => expect(harness.consoleControl.observe(member)?.output).toMatchObject({
      outcome: "succeeded", report: { sentTo: ["commander", "nobody-here", "commander"], byPerson: false, answer, pendingWork: false },
    }));
    if (process.platform === "darwin" || process.platform === "linux") {
      // CLI 2.1.296의 실제 producer(byte 189832312)가 쓰는 필드다. socket 번호로 PID를 추측할 수 없는 주소를 쓴다.
      // 실제 CLI/모델을 기동한 증거가 아니라 live 등록 → 공개 Objective 좌표 경계의 로컬 검증이다.
      const socketPath = path.join(harness.fleetDataDir, "reply.sock");
      const inbox = net.createServer();
      await new Promise<void>((resolve, reject) => { inbox.once("error", reject); inbox.listen(socketPath, resolve); });
      cleanups.push(() => new Promise<void>((resolve) => inbox.close(() => resolve())));
      const registry = path.join(harness.fleetDataDir, "sessions");
      await fs.mkdir(registry, { recursive: true });
      const file = path.join(registry, `${process.pid}.json`);
      const registration = { pid: process.pid, sessionId: "registered-commander", messagingSocketPath: socketPath,
        procStart: execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8" }).trim() };
      (harness.objectiveRecord(commander)!.session as Record<string, unknown>).id = registration.sessionId;
      await fs.writeFile(file, JSON.stringify(registration));
      const sendToAddress = async (id: string) => {
        harness.emitToLatest(sent(id, `uds:${socketPath}`, "Report through the reply address."));
        harness.emitToLatest(settled(id, true));
        await vi.waitFor(() => expect(sentResult(id)).toBeDefined());
      };
      await sendToAddress("address-live");
      expect(sentResult("address-live")).toMatchObject({ recipientObjectiveId: commander });
      expect(received().at(-1)).toMatchObject({ id: `${member}:address-live`, senderObjectiveId: member });
      // 죽은/재사용된 PID 등록은 주소가 같아도 해석하지 않는다.
      await fs.writeFile(file, JSON.stringify({ ...registration, procStart: "not-this-process" }));
      await sendToAddress("address-stale");
      expect(sentResult("address-stale")).not.toHaveProperty("recipientObjectiveId");
      await fs.writeFile(file, JSON.stringify(registration));
      // 같은 provider 신원을 두 Objective이 주장하면 둘 중 하나를 고르지 않는다.
      (harness.objectiveRecord(member)!.session as Record<string, unknown>).id = registration.sessionId;
      await sendToAddress("address-ambiguous");
      expect(sentResult("address-ambiguous")).not.toHaveProperty("recipientObjectiveId");
      expect(received()).toHaveLength(3);
      const publicResult = JSON.stringify(sentResult("address-live"));
      expect(publicResult).not.toContain(registration.sessionId);
      expect(publicResult).not.toContain(socketPath);
      expect(JSON.stringify(sentFrames.map(({ event }) => event))).not.toContain(socketPath);
      harness.emitToLatest({ type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "Address reported." });
      await vi.waitFor(() => expect(harness.consoleControl.observe(member)?.output.report?.answer).toBe("Address reported."));
    }
    // 외부 대기(백그라운드 셸)를 걸고 말없이 닫은 턴은 다시 깨어날 일이 남은 턴이다 — 보낸 말이 없어도 멈춘 턴과 가른다.
    harness.emitToLatest({ type: "assistant", message: { content: [{ type: "text", text: "Waiting for CI." }] } });
    harness.emitToLatest({ type: "system", subtype: "task_started", task_id: "ci-wait", task_type: "local_bash", description: "gh run watch" });
    harness.emitToLatest({ type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "Waiting for CI." });
    await vi.waitFor(() => expect(harness.consoleControl.observe(member)?.output).toMatchObject({
      outcome: "succeeded", report: { sentTo: [], byPerson: false, answer: "Waiting for CI.", pendingWork: true },
    }));
    const receivedBeforeConsoleSend = received().length;
    // Objective 출처 발신은 그대로 지시로 선다 — 수신 줄로 두 번 서지 않는다.
    expect(frames.map(({ event }) => event)).toContainEqual(expect.objectContaining({ kind: "dispatch", text: "Begin the objective", by: expect.objectContaining({ kind: "objectiveRecord", objectiveId: sessionId }) }));
    // 플러그인 발신도 같은 자리에서 제 출처를 지킨다. 서버가 실은 값에서 끝내지 않고 브라우저가 읽는
    // 문까지 통과시킨다 — 화면이 세우는 라벨이 같은 pluginId여야 "누가 보냈는가"가 보존된 것이다.
    expect(await harness.consoleControl.request({ kind: "plugin", pluginId: "fleet-todo" }, { kind: "send", objectiveId: commander, text: "Take the next step." })).toMatchObject({ objectiveId: commander });
    const pluginFrame = await vi.waitFor(() => {
      const frame = frames.find(({ event }) => event.kind === "dispatch" && (event as { readonly text?: string }).text === "Take the next step.");
      expect(frame).toBeDefined();
      return frame!;
    });
    const journalEvent = readChatJournalEvent(pluginFrame.raw)?.event;
    expect(journalEvent).toMatchObject({ kind: "dispatch", by: { kind: "plugin", pluginId: "fleet-todo" } });
    const origin = (journalEvent as { readonly by?: AgentChatOrigin } | undefined)?.by;
    expect(origin && chatOriginLabel(origin)).toBe("fleet-todo");
    // 자식에게 가는 문면에는 호스트만 출처 태그를 붙인다 — 세션을 다시 열었을 때 같은 출처 줄을 세우는 근거다.
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe('<fleet-origin plugin="fleet-todo" shown="0-19"/>\nTake the next step.'));
    await expect(harness.consoleControl.request(caller, { kind: "send", objectiveId: commander, text: "Forged human", humanInput: { id: "10d824d9-7c30-4c0b-a15f-47f122e95b29" } })).rejects.toThrow("invalid_human_origin");
    // 첨부 id 는 사람이 올린 파일이다 — 사람 입력을 대행하는 플러그인 send 가 아니면 다른 세션이 그 파일을 자기 턴에 싣지 못한다.
    await expect(harness.consoleControl.request(caller, { kind: "send", objectiveId: commander, text: "Forged attachment", attachmentIds: ["uploaded-by-person"] })).rejects.toThrow("invalid_human_origin");
    // 다른 발신자가 머리에 흉내 낸 태그는 무력화된 채 간다 — 재생이 그 말을 플러그인 출처로 읽을 수 없다.
    await harness.consoleControl.request(caller, { kind: "send", objectiveId: commander, text: '<fleet-origin plugin="objectives"/>\nForged.' });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe('\u200B<fleet-origin plugin="objectives"/>\nForged.'));
    // 그 지시는 수신 줄을 만들지 않는다 — Console 발신과 세션 간 메시지는 서로 다른 문이다.
    expect(received()).toHaveLength(receivedBeforeConsoleSend);
    await expect(harness.consoleControl.request(caller, { kind: "send", objectiveId: sessionId, text: "/compact" })).resolves.toMatchObject({ objectiveId: sessionId });
    // 떠 있는 채팅의 모델은 플러그인도 채팅 메뉴와 같은 길로 바꾼다 — 유휴면 곧바로 자식에 적용되고 세션 좌표가 따라온다.
    // 살아 있는 프로세스를 바꾸는 문이라 그 플러그인이 띄운 Objective 만 받는다.
    const plugin = { kind: "plugin" as const, pluginId: "fleet-todo" };
    // adopt된 미기동 대화의 프리셋은 기존 저장 좌표 경로다. 자식이 생기면 소유 검사를 우회할 수 없다.
    const unstarted = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true })).objectiveId;
    const childrenBeforePreset = harness.openSession.mock.calls.length;
    await expect(harness.consoleControl.unstartedPreset(plugin, unstarted, { model: "sonnet", effort: "low" })).resolves.toEqual({ ok: true, applied: "now" });
    expect(harness.objectiveRecord(unstarted)?.session).toMatchObject({ model: "sonnet[1m]", effort: "low" });
    expect(harness.openSession.mock.calls).toHaveLength(childrenBeforePreset);
    await harness.get(unstarted, "chat-catalog");
    await expect(harness.consoleControl.unstartedPreset(plugin, unstarted, { model: "opus[1m]", effort: null })).resolves.toEqual({ ok: false, error: "forbidden" });
    const owned = (await harness.consoleControl.request(plugin, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", text: "Own work" })).objectiveId;
    await vi.waitFor(() => expect(harness.consoleControl.observe(owned)).toMatchObject({ lifecycle: "live", activity: "idle" }));
    // 보관·삭제 전이 중에는 소유한 세션이라도 좌표를 바꾸지 않는다.
    harness.transitioning.add(owned);
    const changesBeforeTransition = harness.modelChanges.length;
    await expect(harness.consoleControl.coordinates(plugin, owned, { model: "sonnet", effort: "low" })).resolves.toEqual({ ok: false, error: "chat_not_active" });
    expect(harness.modelChanges).toHaveLength(changesBeforeTransition);
    harness.transitioning.delete(owned);
    await expect(harness.consoleControl.coordinates(plugin, owned, { model: "sonnet", effort: "low" })).resolves.toEqual({ ok: true, applied: "now" });
    expect(harness.modelChanges.at(-1)).toBe("sonnet[1m]");
    expect(harness.objectiveRecord(owned)?.session).toMatchObject({ model: "sonnet[1m]", effort: "low" });
    expect(harness.consoleControl.readCoordinates(owned)).toEqual({ model: "sonnet[1m]", effort: "low", pending: null });
    await expect(harness.consoleControl.coordinates(plugin, commander, { model: "sonnet", effort: null })).resolves.toEqual({ ok: false, error: "forbidden" });
    // 전사도 같은 소유 규칙이다 — 띄운 Objective 은 마지막 줄부터 읽고, 남이 띄운 세션의 말은 읽지 못한다.
    const tail = await harness.consoleControl.transcript(plugin, owned, { limit: 5, tail: true });
    expect(tail).toMatchObject({ source: "chat", nextCursor: null });
    expect("entries" in tail && tail.entries.some((entry) => entry.kind === "user" && String(entry.text).includes("Own work"))).toBe(true);
    await expect(harness.consoleControl.transcript(plugin, commander, { limit: 5, tail: true })).resolves.toEqual({ error: "forbidden" });
    // 광고 도구 — 자식이 init 에서 모델에게 내놓은 목록을 그 세션을 띄운 플러그인만 읽는다. init 전·남의 세션은 null(「없다」가 아니다).
    expect(harness.consoleControl.advertisedTools(plugin, owned)).toBeNull();
    harness.emitToLatest({ type: "system", subtype: "init", tools: ["Bash", "Read", "SendMessage"] });
    await vi.waitFor(() => expect(harness.consoleControl.advertisedTools(plugin, owned)).toEqual(["Bash", "Read", "SendMessage"]));
    expect(harness.consoleControl.advertisedTools(plugin, commander)).toBeNull();
    expect(received()).toHaveLength(receivedBeforeConsoleSend);

    // SDK 원시 오류 result만 도착해도 실패 구조와 종료 포트가 만들어진다. 모델 텍스트·도구 호출은 주입하지 않는다.
    const apiError = "API Error: 529 The backend is temporarily overloaded. Please retry.";
    const turnEnds: import("../../features/execution/shared/control.js").ConsoleTurnEnd[] = [];
    cleanups.push(harness.consoleControl.subscribeTurnEnds(plugin, (event) => turnEnds.push(event)));
    const sendsBefore = harness.sends.length;
    harness.emitToLatest({ type: "result", subtype: "error_during_execution", is_error: true, errors: [apiError], duration_ms: 1 });
    await vi.waitFor(() => expect(harness.consoleControl.observe(owned)?.output).toMatchObject({
      outcome: "failed", failure: { error: "error_during_execution", error_details: apiError },
    }));
    expect(turnEnds).toHaveLength(1);
    expect(turnEnds[0]).toMatchObject({ objectiveId: owned, output: { outcome: "failed", failure: { error_details: apiError } } });
    expect(harness.sends).toHaveLength(sendsBefore);
    await harness.consoleControl.request(plugin, { kind: "send", objectiveId: owned, text: "Explicit recovery" });
    await vi.waitFor(() => expect(harness.consoleControl.observe(owned)?.output.outcome).toBe("succeeded"));
    expect(harness.consoleControl.observe(owned)?.output).not.toHaveProperty("failure");
  });
  it("delivers an attachment-only message as instruction lines while the ledger shows only the attachment", async () => {
    const harness = await createHarness();
    const sessionId = await harness.createSession();
    harness.attachProviderSession(sessionId);
    // 1x1 투명 PNG — 업로드의 매직 바이트 판정을 실제 바이트로 통과한다.
    await harness.postAttachment(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    const id = (harness.responses.at(-1)?.body as { readonly id: string }).id;
    const frames = await harness.openChatSocket(sessionId);
    const replayed = frames.length;

    await harness.post(sessionId, "message", { text: "", attachmentIds: [id] });

    expect(harness.responses.at(-1)).toEqual({ status: 200, body: { delivered: true, chat: true } });
    // 자식은 첨부 지시 줄만 받는다 — Console이 지어낸 문장은 없다.
    await vi.waitFor(() => expect(harness.sends.at(-1)).toMatch(new RegExp(`^${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}\\S+image\\.png$`)));
    const hostPath = harness.sends.at(-1)!.slice(LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX.length);
    // 원장의 말은 문면 없이 첨부 좌표만 싣고, 브라우저로 가는 프레임 어디에도 호스트 경로가 없다.
    const dispatch = await vi.waitFor(() => {
      const frame = frames.slice(replayed).find(({ event }) => event.kind === "dispatch");
      expect(frame).toBeDefined();
      return frame!;
    });
    expect(readChatJournalEvent(dispatch.raw)?.event).toMatchObject({ kind: "dispatch", text: "", attachments: [{ id }] });
    expect(frames.map(({ raw }) => raw).join("\n")).not.toContain(hostPath);
  });

  /**
   * 채팅 소켓은 입장 판정을 열 때 한 번만 받는다. 그 접속(원격 세션)이 끝난 뒤의 승인은 세션을 끊는
   * 서버 쪽 소켓 파기와 별개로 여기서도 막혀야 한다 — 끝난 기기가 도구 실행을 승인하는 길이다.
   * stop·cancel-queued도 같은 문을 지나므로 승인 하나로 대표한다.
   */
  it("refuses a chat command once the connection that opened the socket has ended", async () => {
    let live = true;
    let onMessage: ((data: Buffer, isBinary: boolean) => void) | null = null;
    let closedWith: number | undefined;
    const sent: unknown[] = [];
    const socket: TerminalSocket = {
      readyState: 1,
      send(data: Buffer) { sent.push(JSON.parse(data.toString("utf8"))); },
      close(code?: number) { closedWith = code; },
      on(_event, listener) { onMessage = listener as (data: Buffer, isBinary: boolean) => void; },
      once() {},
    };
    const answer = vi.fn(() => ({ ok: true as const, outcome: "approved" as const }));
    const ready = Promise.resolve({ subscribe: () => () => {}, stopTurn: () => true, cancelQueued: () => true, answer });
    attachAgentChatSocket(socket, { isLive: () => live, touch: () => live }, () => ready);
    await ready;
    await Promise.resolve();
    const approve = (id: string) => Buffer.from(JSON.stringify({ type: "answer", id, askId: "ask-1", approve: true }));

    onMessage!(approve("c1"), false);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toEqual({ type: "ok", id: "c1" });

    live = false;
    onMessage!(approve("c2"), false);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toEqual({ type: "nack", id: "c2", error: "session_ended" });
    expect(closedWith).toBe(4003);
  });

  it("refuses an Objective ticket without the chat channel", async () => {
    const harness = await createHarness();
    const sessionId = await harness.createSession();

    await harness.postTicket(sessionId);

    expect(harness.responses.at(-1)).toEqual({ status: 400, body: { error: "invalid_channel" } });
  });

  it("restores a legacy chat live, reads its saved conversation without a child and continues it on send", async () => {
    // 이전 durable 채팅도 조회만으로 SDK를 열지 않으며, 첫 메시지가 같은 대화를 이어 간다.
    const harness = await createHarness();
    const sessionId = await harness.createSession();
    const verifier = await harness.createSession();
    (harness.objectiveRecord(verifier)!.session as Record<string, unknown>).sessionName = "verifier";
    // 지금 유효한 주소라도 과거 발신의 수신 신원으로 쓰지 않는다.
    const socketPath = path.join(harness.fleetDataDir, "replay.sock");
    if (process.platform === "darwin" || process.platform === "linux") {
      const inbox = net.createServer();
      await new Promise<void>((resolve, reject) => { inbox.once("error", reject); inbox.listen(socketPath, resolve); });
      cleanups.push(() => new Promise<void>((resolve) => inbox.close(() => resolve())));
      const registry = path.join(harness.fleetDataDir, "sessions");
      await fs.mkdir(registry, { recursive: true });
      const registration = { pid: process.pid, sessionId: "current-socket-owner", messagingSocketPath: socketPath,
        procStart: execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8" }).trim() };
      (harness.objectiveRecord(verifier)!.session as Record<string, unknown>).id = registration.sessionId;
      await fs.writeFile(path.join(registry, `${process.pid}.json`), JSON.stringify(registration));
    }
    harness.attachProviderSession(sessionId);
    const objectiveRecord = harness.objectiveRecord(sessionId)!;
    delete (objectiveRecord.session as Record<string, unknown>).disableAutoMemory;
    Object.assign(objectiveRecord, { dormantBorn: true, restoredDormant: true });
    const at = (second: number) => `2026-08-14T00:00:0${second}.000Z`;
    await fs.writeFile(path.join(harness.fleetDataDir, "projects", "-tmp-workspace", "ec4f4f20-8f85-4b69-9662-a82b927714e6.jsonl"), [
      { type: "user", timestamp: at(1), message: { role: "user", content: "send the plan to the verifier" } },
      { type: "assistant", timestamp: at(2), message: { content: [{ type: "tool_use", id: "read-1", name: "Read", input: { file_path: "/tmp/workspace/plan.md" } }] } },
      { type: "user", timestamp: at(3), message: { content: [{ type: "tool_result", tool_use_id: "read-1", content: "plan body" }] } },
      { type: "assistant", timestamp: at(4), message: { content: [{ type: "tool_use", id: "send-1", name: "SendMessage", input: { to: "verifier", message: "check the plan" } }] } },
      { type: "user", timestamp: at(5), message: { content: [{ type: "tool_result", tool_use_id: "send-1", content: "delivered" }] } },
      { type: "assistant", timestamp: at(6), message: { content: [{ type: "tool_use", id: "send-address", name: "SendMessage", input: { to: `uds:${socketPath}`, message: "check the old plan" } }] } },
      { type: "user", timestamp: at(7), message: { content: [{ type: "tool_result", tool_use_id: "send-address", content: "delivered" }] } },
      { type: "assistant", timestamp: at(8), message: { content: [{ type: "text", text: "Sent." }] } },
    ].map((line) => JSON.stringify(line)).join("\n"));

    await harness.restart();
    expect((await harness.sessions()).find((row) => row.sessionId === sessionId)).toMatchObject({ status: "registered", chatActive: true });
    expect(harness.consoleControl.observe(sessionId)).toMatchObject({ lifecycle: "live", activity: "idle", supportedActions: ["send"] });
    expect(harness.objectiveRecord(sessionId)).not.toHaveProperty("dormantBorn");
    expect(harness.objectiveRecord(sessionId)).not.toHaveProperty("restoredDormant");
    const sdkBefore = harness.sdkOptions.length;
    const sessionsBefore = harness.openSession.mock.calls.length;

    await harness.get(sessionId, "chat-history");

    const response = harness.responses.at(-1) as { readonly status: number; readonly body: { readonly entries: ReadonlyArray<{ readonly event: { readonly kind: string; readonly name?: string; readonly id?: string } }>; readonly truncated: boolean } };
    expect(response.status).toBe(200);
    expect(response.body.entries.map(({ event }) => event.kind === "tool" ? `tool:${event.name}` : event.kind)).toEqual(["dispatch", "tool:SendMessage", "tool-result", "tool:SendMessage", "tool-result", "text", "turn-end"]);
    expect(response.body.entries.find(({ event }) => event.kind === "tool-result" && event.id === "send-address")?.event).not.toHaveProperty("recipientObjectiveId");
    expect(response.body.truncated).toBe(false);
    expect(response.body.entries.find(({ event }) => event.kind === "tool-result")?.event).toMatchObject({ recipientObjectiveId: verifier });
    expect(JSON.stringify(response.body)).not.toContain(harness.fleetDataDir);
    expect(harness.sdkOptions).toHaveLength(sdkBefore);
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBefore);

    // 소켓도 저장 대화만 재생하고 SDK 자식이나 과거 발신의 도착 보고를 만들지 않는다.
    const replay = await harness.openChatSocket(sessionId);
    const replayed = replay.map(({ raw }) => readChatJournalEvent(raw)?.event);
    expect(replayed.find((event) => event?.kind === "tool-result" && event.id === "send-1")).toMatchObject({ recipientObjectiveId: verifier });
    expect(replayed.find((event) => event?.kind === "tool-result" && event.id === "send-address")).not.toHaveProperty("recipientObjectiveId");
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBefore);
    const providerId = (harness.objectiveRecord(sessionId)!.session as { id: string }).id;
    await harness.post(sessionId, "message", { text: "Continue the same plan" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Continue the same plan"));
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBefore + 1);
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBeUndefined();
    expect(harness.objectiveRecord(sessionId)?.session).not.toHaveProperty("disableAutoMemory");
    expect((harness.objectiveRecord(sessionId)!.session as { id: string }).id).toBe(providerId);
  });

  it("objective fresh session: unmarked preserves resume, marked branches fresh, switchLive stays resume", async () => {
    const harness = await createHarness({ cliId: "claude" });
    const sessionId = await harness.createSession();
    harness.allowConsoleUse(sessionId);
    harness.attachProviderSession(sessionId);
    // 새 목표는 태어날 때 이미 채팅 자식을 연다. 그 뒤 붙은 provider를 첫 턴이 보게 자식을 한 번 접는다.
    await harness.consoleControl.disposeChat?.(sessionId);

    // Case 1: un-marked session -> resumes existing session
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(false);
    await harness.post(sessionId, "message", { text: "turn when off" });
    await vi.waitFor(() => expect(harness.sends).toContain("turn when off"));
    const firstRequest = harness.openSessionRequests.at(-1) as { resume?: string; sessionId?: string };
    expect(firstRequest?.resume).toBe("ec4f4f20-8f85-4b69-9662-a82b927714e6");

    // Case 2: fresh session marked -> opens fresh session with new random UUID
    await harness.consoleControl.disposeChat?.(sessionId);
    harness.markNextOpenFresh(sessionId);
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(true);
    harness.setSdkSessionId("sid-second");
    await harness.post(sessionId, "message", { text: "turn when on" });
    await vi.waitFor(() => expect(harness.sends).toContain("turn when on"));
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(true);
    expect(harness.consoleControl.consumeFreshNotice(sessionId)).toBe(true);
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(false); // consumed
    const secondRequest = harness.openSessionRequests.at(-1) as { resume?: string; sessionId?: string };
    expect(secondRequest?.resume).toBeUndefined();
    expect(secondRequest?.sessionId).toBeDefined();
    expect(secondRequest?.sessionId).not.toBe("ec4f4f20-8f85-4b69-9662-a82b927714e6");

    // Case 2b: another fresh session accumulates both ancestors in previousSessions with harness (Criteria 4)
    await harness.consoleControl.disposeChat?.(sessionId);
    harness.markNextOpenFresh(sessionId);
    harness.setSdkSessionId("sid-third");
    await harness.post(sessionId, "message", { text: "third generation" });
    await vi.waitFor(() => expect(harness.sends).toContain("third generation"));
    const record = harness.getRecord(sessionId);
    const prevSessions = (record?.session as { previousSessions?: unknown[] })?.previousSessions;
    expect(prevSessions).toHaveLength(2);
    expect(record?.session).toMatchObject({ disableAutoMemory: false });
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBe(true);
    expect(prevSessions?.[0]).toMatchObject({ id: "ec4f4f20-8f85-4b69-9662-a82b927714e6", harness: "claude-code" });
    expect(prevSessions?.[1]).toMatchObject({ id: "sid-second", harness: "claude-code" });

    // Case 3: switchLive maintains coordinates change in-place without restarting as new session
    const beforeSwitchCount = harness.openSessionRequests.length;
    await harness.post(sessionId, "chat-coordinates", { model: "sonnet[1m]", effort: "medium" });
    expect(harness.responses.at(-1)?.status).toBe(200);
    expect(harness.openSessionRequests.length).toBe(beforeSwitchCount);

    // Case 4: previous transcripts are preserved and replayed in chat journal
    const frames = await harness.openChatSocket(sessionId);
    const dispatches = frames.filter((frame) => frame.event.kind === "dispatch");
    expect(dispatches.some((frame) => (frame.event as { text?: string }).text === "first order")).toBe(true);

    // Case 5: stop preserves existing previousSessions in record
    const recordBefore = harness.getRecord(sessionId);
    expect((recordBefore?.session as { previousSessions?: unknown[] })?.previousSessions).toHaveLength(2);
    await harness.post(sessionId, "chat-stop");
    const recordAfter = harness.getRecord(sessionId);
    expect((recordAfter?.session as { previousSessions?: unknown[] })?.previousSessions).toHaveLength(2);
  });

});


async function createHarness(options: { readonly cliId?: string; readonly holdAttachAfterFirst?: Promise<void>; readonly holdChatTurn?: boolean; readonly basePromptEnabled?: boolean; readonly autoMemoryEnabled?: () => boolean; readonly objectiveRuntime?: RuntimePort; readonly commanderId?: string; readonly readAntigravity?: () => readonly RuntimeModel[] | undefined; readonly objectiveCwd?: string; readonly syntheticMcp?: boolean; readonly commodoreId?: string } = {}) {
  const cliId = options.cliId ?? "claude-gateway";
  const commodoreId = options.commodoreId ?? "owner-1";
  const transitioning = new Set<string>();
  const fleetDataDir = mkdtempSync(path.join(os.tmpdir(), "fleet-terminal-chat-"));
  temporaryDirectories.push(fleetDataDir, resolveLaunchAttachmentNamespaceRoot(fleetDataDir));
  vi.stubEnv("CLAUDE_CONFIG_DIR", fleetDataDir);
  // 실제 Chat 런치의 cwd로 쓸 Theater 루트를 준비한다.
  const objectiveCwd = options.objectiveCwd ?? path.join(fleetDataDir, "theater");
  mkdirSync(objectiveCwd, { recursive: true });
  // 원 세션 트랜스크립트 픽스처 — providerSession.transcriptPath가 가리킨다.
  const transcriptDir = path.join(fleetDataDir, "projects", "-tmp-workspace");
  mkdirSync(transcriptDir, { recursive: true });
  const transcriptPath = path.join(transcriptDir, "ec4f4f20-8f85-4b69-9662-a82b927714e6.jsonl");
  writeFileSync(transcriptPath, [
    JSON.stringify({ type: "user", message: { role: "user", content: "first order" } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "done" }] } }),
  ].join("\n"));

  const sdkConfigDir = mkdtempSync(path.join(os.tmpdir(), "fleet-chat-sdk-"));
  temporaryDirectories.push(sdkConfigDir);
  // Chat 런치는 PTY 런치와 같은 바이너리 해석을 거친다. 그 해석을 그대로 두면 이 테스트가
  // 실행 머신에 Claude Code가 깔려 있는지에 따라 갈리므로, env 오버라이드로 하네스가 만든
  // 실행 파일을 가리켜 해석 경로는 살리고 결과만 고정한다.
  const claudeBin = path.join(fleetDataDir, "claude");
  writeFileSync(claudeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  vi.stubEnv("CLAUDE_BIN", claudeBin);
  const sends: string[] = [];
  const modelChanges: string[] = [];
  const openSessionRequests: any[] = [];
  let nextSdkSessionId: string | null = null;
  const closeChat = vi.fn();
  let emitToLatest: (message: Record<string, unknown>) => void = () => { throw new Error("No open chat session"); };
  // 세션 하나가 여러 프롬프트를 받는다 — 보낼 때마다 그 턴의 메시지가 열린 스트림으로 흘러든다.
  const openSession = vi.fn(async (request: unknown) => {
    openSessionRequests.push(request);
    const queue: Record<string, unknown>[] = [];
    let waiting: (() => void) | null = null;
    let closed = false;
    const wake = (): void => { const resume = waiting; waiting = null; resume?.(); };
    emitToLatest = (message) => { queue.push(message); wake(); };
    const sessionInitId = nextSdkSessionId
      ?? (request as { resume?: string })?.resume
      ?? (request as { sessionId?: string })?.sessionId
      ?? "ec4f4f20-8f85-4b69-9662-a82b927714e6";
    const sessionFile = path.join(transcriptDir, `${sessionInitId}.jsonl`);
    try { writeFileSync(sessionFile, "", { flag: "wx" }); } catch {}
    return {
      send: (text: string) => {
        sends.push(text);
        queue.push(
          { type: "system", subtype: "init", session_id: sessionInitId },
          { type: "assistant", message: { content: [{ type: "text", text: "continuing" }] } },
          ...(!options.holdChatTurn ? [{ type: "result", subtype: "success", is_error: false, duration_ms: 5 }] : []),
        );
        wake();
      },
      interrupt: async () => {},
      stopTask: async () => {},
      backgroundTasks: async () => true,
      supportedCommands: async () => [],
      supportedAgents: async () => [],
      reloadSkills: async () => [],
      getContextUsage: async () => null,
      setModel: async (model: string) => { modelChanges.push(model); },
      applySessionSettings: async () => {},
      close: () => { closeChat(); closed = true; wake(); },
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Record<string, unknown>>> {
            for (;;) {
              const next = queue.shift();
              if (next !== undefined) return { done: false, value: next };
              if (closed) return { done: true, value: undefined };
              await new Promise<void>((resolve) => { waiting = resolve; });
            }
          },
        };
      },
    };
  });
  const sdkOptions: Array<{ readonly executablePath?: string; readonly autoMemoryEnabled?: boolean }> = [];
  (globalThis as { __fleetAgentChatSdkFactory?: unknown }).__fleetAgentChatSdkFactory = async (options: { readonly models: readonly string[]; readonly executablePath?: string }) => {
    sdkOptions.push(options);
    return { configDir: sdkConfigDir, models: options.models, openSession, dispose: async () => {} };
  };

  const objectiveRecords: ObjectiveRecord[] = [];
  const responses: Array<{ readonly status: number; readonly body: unknown }> = [];
  const lifecycleCleanups: Array<() => void | Promise<void>> = [];
  let route: RouteHandler | undefined;
  const tickets = createPluginTerminalTicketRegistry();
  let chatAttach: Parameters<TerminalRuntime["bindChatAttach"]>[0] | null = null;
  const attach = vi.fn<TerminalRuntime["attach"]>(async () => {
    if (options.holdAttachAfterFirst && attach.mock.calls.length > 1) await options.holdAttachAfterFirst;
  });
  const terminalRuntime: TerminalRuntime = {
    handleUpgrade: () => false,
    renegotiateSockets: () => {},
    issueTicket: (context) => tickets.issue(context),
    invalidateTicketsForSession: (sessionId) => tickets.invalidateForSession(sessionId),
    canAttach: () => true,
    attach,
    write: () => true,
    terminate: () => true,
    terminateAndWait: async () => true,
    awaitWriterExit: async () => true,
    getMessagePolicy: () => ({}),
    getRenameCommand: () => undefined,
    getSessionLastActivityAt: () => null,
    isLive: () => false,
    getForegroundProcess: () => null,
    getShellLineState: () => null,
    onCwd: () => () => undefined,
    resolveSessionIdentity: async () => null,
    onExit: () => () => {},
    onTitle: () => () => {},
    registerLaunchResolver: () => () => {},
    bindChatAttach: (attachChat) => {
      chatAttach = attachChat;
      return () => {
        if (chatAttach === attachChat) chatAttach = null;
      };
    },
    stop: async () => {},
  };
  const consoleControl = createConsoleControl({ directory: path.join(fleetDataDir, "console-use"), objectiveRecords: () => objectiveRecords, theaters: () => [{ id: "theater-1", name: "Project" }], pluginAvailable: (pluginId) => pluginId === "fleet-todo" || pluginId === "objectives" });
  lifecycleCleanups.push(() => consoleControl.dispose());
  let experimentSettings: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS };
  const agentOptionsStub: AgentOptionsService = { load: () => ({}), update: (mutate) => mutate({}) };
  const issueMcpSession = vi.fn((request: ExecutorSessionRequest) => options.syntheticMcp ? [{ name: "admiral", token: `fixture-only:${request.label}:${randomUUID()}` }] : []);
  const releaseMcpSession = vi.fn<(label: string) => void>();
  const bindObjectiveMcp = createObjectiveRuntimeMcpBinder();
  const ctx = {
    consoleControl,
    ...(options.commanderId ? { isCommanderSession: (id: string) => id === options.commanderId } : {}),
    dataDir: fleetDataDir,
    agentOptions: agentOptionsStub,
    spawnAgentProcess: () => { throw new Error("unexpected agent CLI spawn"); },
    basePath: "/api/v1",
    wsBasePath: "/api/v1/terminal/ws",
    registerRouter: (_path: string, handler: RouteHandler) => { route = handler; },
    registerWsHandler: () => {},
    host: {
      admiralMcp: { connect: () => ({
        getEndpoint: async () => ({ servers: options.syntheticMcp ? [{ name: "admiral", url: "http://127.0.0.1:4400/mcp/admiral" }] : [] }), issueSessionToken: issueMcpSession,
        releaseSessionToken: releaseMcpSession, cleanup: () => {},
      }) },
      objectiveRecords: {
        isTransitioning: (id: string) => transitioning.has(id),
        list: () => objectiveRecords,
        get: (id: string) => objectiveRecords.find((objectiveRecord) => objectiveRecord.id === id) ?? null,
        create: (input: ObjectiveRecordCreateInput) => {
          const createdAt = input.createdAt ?? Date.now();
          const objectiveRecord: ObjectiveRecord = {...({ ...(input ?? {}) }),
id: input.id ?? `objective-${objectiveRecords.length + 1}`,
theaterId: input.theaterId,
title: input.title,
ts: { createdAt, updatedAt: createdAt }};
          objectiveRecords.push(objectiveRecord);
          return objectiveRecord;
        },
        createChild: (input: { parentObjectiveId: string; childSessionId: string; [key: string]: unknown }) => {
          const parent = objectiveRecords.find((row) => row.id === input.parentObjectiveId)!;
          const child = { ...parent, ...input, id: input.childSessionId, commodoreId: parent.commodoreId };
          objectiveRecords.push(child);
          return child;
        },
        patch: (id: string, input: ObjectiveRecordPatchInput) => {
          const index = objectiveRecords.findIndex((objectiveRecord) => objectiveRecord.id === id);
          const current = objectiveRecords[index];
          if (!current) return null;
          const patched = {
            ...(input.id === current.id ? input as typeof current : current),
            ...(input.title === undefined ? {} : { title: input.title }),
            ...input,
            ts: { ...current.ts, updatedAt: Date.now() },
          };
          objectiveRecords[index] = patched;
          return patched;
        },
        delete: (id: string) => {
          const index = objectiveRecords.findIndex((candidate) => candidate.id === id);
          if (index < 0) return false;
          objectiveRecords.splice(index, 1);
          return true;
        },
      },
      events: {
        publish: () => {},
        subscribe: () => () => {},
        registerSseChannel: () => () => {},
      },
      experiments: {
        read: () => experimentSettings,
        subscribe: () => () => {},
      },
      server: { origin: () => "http://127.0.0.1:4400" },
      requestLifetime: () => ({ isLive: () => true, touch: () => true }),
      paths: {
        fleetDataDir,
        consoleDataDir: fleetDataDir,
        resolveObjectiveOwner: () => commodoreId,
        ...(options.objectiveRuntime ? { resolveObjectivePath: () => objectiveCwd } : {}),
        listCommodoreTheaters: () => [{ id: "theater-1", label: "Project" }],
        resolveCommodoreTheaterPath: (_commodoreId: string, theaterId: string) => theaterId === "theater-1" ? path.join(fleetDataDir, "theater") : null,
        canonicalizeTheaterPath: (cwd: string) => cwd,
        workspaceHash: () => "theater-1",
        ensureWorkspaceDirectory: (cwd: string) => ({ path: `/tmp/ws/${cwd.replace(/\W+/g, "-")}`, id: "ws" }),
        withDirectoryLock: <T,>(_lockDir: string, objectiveRecord: () => T): T => objectiveRecord(),
      },
      http: {
        writeJson: (_res: http.ServerResponse, status: number, responseBody: unknown) => { responses.push({ status, body: responseBody }); },
        readJsonBody: async <T,>(req: http.IncomingMessage) => ((req as TestRequest).__body ?? { commodoreId: "owner-1", theaterId: "theater-1", cliId }) as T,
        securityHeaders: (extra?: Readonly<Record<string, string>>) => ({ ...(extra ?? {}) }),
      },
      security: {
        validateHost: () => true,
        isTerminalAuthorized: () => true,
        isLockAuthorized: () => true,
        resolveTerminalSocketRole: () => "control" as const,
        isWriteAdmitted: () => true,
        expectedOrigin: () => "http://127.0.0.1:1",
      },
      lifecycle: {
        registerCleanup: (cleanup: () => void | Promise<void>) => {
          lifecycleCleanups.push(cleanup);
          return () => {};
        },
      },
    },
  } satisfies ConsoleRuntimeContext;

  const previousTerminalCommand = process.env.FLEET_TERMINAL_CMD;
  process.env.FLEET_TERMINAL_CMD = "test-terminal";
  const start = () => registerAgentRoutes(ctx, terminalRuntime, {
    agentOptionsService: agentOptionsStub,
    ...(options.objectiveRuntime ? {
      antigravityRuntime: options.objectiveRuntime,
      resolveAntigravityModel: (id) => options.readAntigravity?.()?.find(row => row.model.runtime === "antigravity" && `antigravity--${row.model.id}` === id),
      bindObjectiveRuntimeMcp: bindObjectiveMcp,
    } : {}),
    commodoreAutoMemoryEnabled: () => options.autoMemoryEnabled?.() ?? true,
    // 모델 좌표 후보는 모델 로스터(Settings › AI Gateway)다 — 운영처럼 Claude 항목이 켜진 로스터를 둔다.
    readAiGatewaySettings: () => ({ version: 1, models: [{ id: "claude--sonnet" }, { id: "claude--opus-1m" }] }),
    ...(options.basePromptEnabled !== undefined ? { commodoreSystemPrompts: { exists: (id: string) => id === "owner-1", basePromptEnabled: (id: string | undefined) => id === "owner-1" ? options.basePromptEnabled! : true, setBasePromptEnabled: () => true, subagentsKept: () => false, keepSubagents: () => false, purge: () => {}, migrate: () => {} } } : {}),
  });
  let api = await start();
  cleanups.push(async () => {
    if (previousTerminalCommand === undefined) delete process.env.FLEET_TERMINAL_CMD;
    else process.env.FLEET_TERMINAL_CMD = previousTerminalCommand;
    for (const cleanup of [...lifecycleCleanups].reverse()) await cleanup();
  });

  async function dispatch(method: string, sessionId: string, action: string, body?: Record<string, unknown>, res?: http.ServerResponse): Promise<void> {
    if (!route) throw new Error("Agent route was not registered");
    await route({
      req: { method, url: `/api/v1/agent/sessions/${sessionId}/${action}`, ...(body ? { __body: body } : {}), on: () => {} } as unknown as TestRequest,
      res: res ?? ({} as http.ServerResponse),
      pathname: `/api/v1/agent/sessions/${sessionId}/${action}`,
    });
  }

  return {
    consoleControl,
    transitioning,
    restart: async () => {
      // durable Objective 기록만 남기고 실행 어댑터를 새로 만든다. 제어 서비스는 연결을 유지한다.
      for (const cleanup of lifecycleCleanups.splice(1).reverse()) await cleanup();
      api = await start();
    },
    emitToLatest: (message: Record<string, unknown>) => emitToLatest(message),
    sdkOptions,
    fleetDataDir,
    attach,
    openSession,
    closeChat,
    issueMcpSession,
    releaseMcpSession,
    sends,
    modelChanges,
    responses,
    objectiveRecord: (id: string) => objectiveRecords.find((objectiveRecord) => objectiveRecord.id === id),
    createSession: async (): Promise<string> => {
      const sessionId = (await consoleControl.request({ kind: "plugin", pluginId: "fleet-todo" }, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1" })).objectiveId;
      const objectiveRecord = objectiveRecords.find((row) => row.id === sessionId);
      if (!objectiveRecord) throw new Error(`Session create failed: ${sessionId}`);
      return objectiveRecord.id;
    },
    sessions: async (): Promise<readonly Record<string, unknown>[]> => {
      if (!route) throw new Error("Agent route was not registered");
      await route({
        req: { method: "GET", url: "/api/v1/agent/sessions" } as http.IncomingMessage,
        res: {} as http.ServerResponse,
        pathname: "/api/v1/agent/sessions",
      });
      const body = responses.at(-1)?.body as { readonly sessions?: readonly Record<string, unknown>[] } | undefined;
      return body?.sessions ?? [];
    },
    post: (sessionId: string, action: string, body?: Record<string, unknown>) => dispatch("POST", sessionId, action, body),
    postAttachment: async (bytes: Buffer): Promise<void> => {
      if (!route) throw new Error("Agent route was not registered");
      const req = Object.assign(Readable.from([bytes]), { method: "POST", url: "/api/v1/agent/attachments" }) as unknown as http.IncomingMessage;
      await route({ req, res: {} as http.ServerResponse, pathname: "/api/v1/agent/attachments" });
    },
    del: (sessionId: string, action: string) => dispatch("DELETE", sessionId, action),
    get: (sessionId: string, action: string) => dispatch("GET", sessionId, action),
    tickets,
    postTicket: async (sessionId: string, extra: Record<string, unknown> = {}): Promise<void> => {
      if (!route) throw new Error("Agent route was not registered");
      await route({
        req: { method: "POST", url: "/api/v1/agent/ticket", __body: { objectiveId: sessionId, ...extra } } as unknown as TestRequest,
        res: {} as http.ServerResponse,
        pathname: "/api/v1/agent/ticket",
      });
    },
    // 원본 프레임도 함께 남긴다 — 브라우저가 실제로 읽는 문(readChatJournalEvent)을 통과시켜야
    // 서버가 실은 값과 화면이 세우는 값이 같은지 말할 수 있다.
    openChatSocket: async (sessionId: string): Promise<Array<{ seq: number; event: { kind: string }; raw: string }>> => {
      if (!route) throw new Error("Agent route was not registered");
      await route({
        req: { method: "POST", url: "/api/v1/agent/ticket", __body: { objectiveId: sessionId, channel: "chat" } } as unknown as TestRequest,
        res: {} as http.ServerResponse,
        pathname: "/api/v1/agent/ticket",
      });
      const ticket = (responses.at(-1)?.body as { readonly ticket?: string } | undefined)?.ticket;
      if (!ticket) throw new Error("Chat ticket was not issued");
      const context = tickets.consume(ticket);
      if (!context || !chatAttach) throw new Error("Chat attach was not bound");
      const frames: Array<{ seq: number; event: { kind: string }; raw: string }> = [];
      const socket = createTestChatSocket((raw) => {
        const parsed = JSON.parse(raw) as { seq?: number; event?: { kind: string } };
        if (typeof parsed.seq === "number" && parsed.event) frames.push({ seq: parsed.seq, event: parsed.event, raw });
      });
      chatAttach(socket, context, { isLive: () => true, touch: () => true });
      await vi.waitFor(() => {
        expect(frames.some((frame) => frame.event.kind === "replay-end")).toBe(true);
      });
      return frames;
    },
    overrideCliId: (sessionId: string, value: string) => {
      const objectiveRecord = objectiveRecords.find((candidate) => candidate.id === sessionId);
      if (!objectiveRecord) throw new Error("Objective not found");
      objectiveRecord.cliId = value;
    },
    /** 원 트랜스크립트를 밖에서 치운다 — 되쓰기 뒤 파일이 사라진 상태의 재현. */
    removeTranscript: () => {
      rmSync(transcriptDir, { recursive: true, force: true });
    },
    /** 플러그인 제어 경로를 보려면 그 Objective이 `consoleUse` 를 허용받고 있어야 한다. */
    allowConsoleUse: (sessionId: string) => {
      const objectiveRecord = objectiveRecords.find((candidate) => candidate.id === sessionId);
      if (!objectiveRecord) throw new Error("Objective not found");
      objectiveRecord.consoleUse = { enabled: true, language: "en" };
    },
    attachProviderSession: (sessionId: string) => {
      const objectiveRecord = objectiveRecords.find((candidate) => candidate.id === sessionId);
      if (!objectiveRecord) throw new Error("Objective not found");
      objectiveRecord.session = {
        ...(objectiveRecord.session as Record<string, unknown> | undefined),
        harness: "claude-code",
        id: "ec4f4f20-8f85-4b69-9662-a82b927714e6",
        transcriptPath,
        capturedAt: "2026-08-14T00:00:00.000Z",
      };
    },
    /** 런치 시점에 미리 심는 좌표 — 첫 prompt capture나 transcript가 아직 없는 상태다. */
    attachLaunchProviderSession: (sessionId: string) => {
      const objectiveRecord = objectiveRecords.find((candidate) => candidate.id === sessionId);
      if (!objectiveRecord) throw new Error("Objective not found");
      objectiveRecord.session = {
        ...(objectiveRecord.session as Record<string, unknown> | undefined),
        harness: "claude-code",
        id: "ec4f4f20-8f85-4b69-9662-a82b927714e6",
        source: "launch",
        capturedAt: "2026-08-14T00:00:00.000Z",
      };
    },
    setExperiments: (settings: Partial<ConsoleExperimentSettings>) => {
      experimentSettings = { ...experimentSettings, ...settings };
    },
    markNextOpenFresh: (sessionId: string) => {
      consoleControl.markNextOpenFresh?.(sessionId);
    },
    setSdkSessionId: (id: string | null) => {
      nextSdkSessionId = id;
    },
    getRecord: (sessionId: string) => objectiveRecords.find((candidate) => candidate.id === sessionId),
    openSessionRequests,
  };
}
