import { AGENT_ACTOR } from "@fleet-console/protocol/features/console-use/shared/contract";
import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import type { AgentOptionsService } from "@fleet-console/infra";
import http from "node:http";
import { mkdirSync, mkdtempSync, promises as fs, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

import { DEFAULT_EXPERIMENT_SETTINGS, type ConsoleExperimentSettings } from "@fleet-console/protocol/features/settings/shared/experiments";
import { readObjectiveLaunch, type ObjectiveRecordCreateInput, type ObjectiveRecord, type ObjectiveRecordPatchInput } from "@fleet-console/protocol/features/objectives/shared/records/types";
import type { ConsoleRuntimeContext } from "../../features/execution/host/context.js";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerAgentRoutes } from "../../features/execution/host/agent/routes.js";
import { createChatHistoryStore } from "../../features/execution/host/agent/chat-history/index.js";
import { attachAgentChatSocket } from "../../features/execution/host/agent/chat-ws.js";
import { createConsoleControl } from "../../features/execution/host/console-control.js";
import { resolveAgentCliBinary } from "../../features/execution/host/agent/agent-cli-paths.js";
import { LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX, resolveLaunchAttachmentNamespaceRoot } from "../../features/execution/host/agent/launch-attachments.js";
import { createChatTicketRegistry, type AgentChatTransport, type ChatSocket } from "../../features/execution/host/agent/chat-transport.js";
import { createLaunchService } from "../../features/objectives/host/launch.js";
import { createObjectiveStore } from "../../features/objectives/host/store.js";
import type { ObjectivesFeatureDeps } from "../../features/objectives/host/deps.js";

const CHAT_MODE_VECTORS = JSON.parse(
  readFileSync(
    new URL("../../../fleet-protocol/features/execution/shared/conversation/vectors/chat-mode-frames.json", import.meta.url),
    "utf8",
  ),
) as {
  readonly sendMessageRejected: unknown;
  readonly sendMessageUnknownTarget: unknown;
  readonly sendMessageResolvedRecipient: unknown;
  readonly sendMessageAddressResolved: unknown;
  readonly pluginOriginDispatch: unknown;
  readonly attachmentOnlyDispatch: unknown;
  readonly legacyReplaySendWithRecipient: unknown;
  readonly legacyReplaySendAddress: unknown;
};

const FIXED_VECTOR_CLOCK = 1_800_000_000_000;

function normalizeChatModeFrame(
  raw: string,
  windowStart: number,
  windowEnd: number,
  ids: Readonly<Record<string, string>> = {},
  attachmentId?: string,
): unknown {
  const parsed = JSON.parse(raw) as { seq: number; at?: number; event: Record<string, unknown> };
  const pin = (ms: number | undefined): number | undefined =>
    ms !== undefined && ms >= windowStart && ms <= windowEnd ? FIXED_VECTOR_CLOCK : ms;
  const event: Record<string, unknown> = { ...parsed.event };
  if (typeof event.at === "number") event.at = pin(event.at);
  if (typeof event.queueId === "string" && event.queueId in ids) event.queueId = ids[event.queueId];
  if (typeof event.recipientObjectiveId === "string" && event.recipientObjectiveId in ids) {
    event.recipientObjectiveId = ids[event.recipientObjectiveId];
  }
  if (attachmentId && Array.isArray(event.attachments)) {
    event.attachments = event.attachments.map((att: Record<string, unknown>) =>
      att.id === attachmentId ? { ...att, id: "att-1" } : att,
    );
  }
  return {
    seq: 1,
    ...(parsed.at !== undefined ? { at: pin(parsed.at) } : {}),
    event,
  };
}

function createTestChatSocket(onSend: (raw: string) => void): ChatSocket {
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
  it("routes an opted-in Console message through the existing Chat session and records its result", async () => {
    const windowStart = Date.now();
    let commanderId: string | undefined;
    const harness = await createHarness({ isCommanderSession: (id) => id === commanderId });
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
    expect(harness.openSession.mock.calls[0]?.[0]).toMatchObject({ systemPrompt: { mode: "preset" } });
    expect(harness.sdkOptions[0]?.autoMemoryEnabled).toBe(false);
    expect(harness.objectiveRecord(sessionId)?.session).toMatchObject({ disableAutoMemory: true });
    expect(harness.sdkOptions[0]?.executablePath).toBe(resolveAgentCliBinary({ cliCommand: "claude", env: process.env, userPaths: {} }).resolved?.bin);
    await vi.waitFor(() => expect(harness.consoleControl.observe(sessionId)?.output.text).toContain("continuing"));
    const launched = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", text: "Run the next check" })).objectiveId;
    expect(launched).not.toBe(sessionId);
    await vi.waitFor(() => expect(harness.sends).toEqual(["Inspect the build", "Run the next check"]));
    // 목표의 지휘관은 휴면 채팅으로 태어나고, 첫 send가 PTY가 아닌 Chat 세션을 깨운다.
    const commander = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "commander" })).objectiveId;
    commanderId = commander;
    expect(harness.consoleControl.observe(commander)).toMatchObject({ lifecycle: "live", activity: "idle", supportedActions: ["send"] });
    expect(harness.sends).toHaveLength(2);
    expect(harness.objectiveRecord(commander)?.session).toMatchObject({ disableAutoMemory: true });
    await harness.consoleControl.request(caller, { kind: "send", objectiveId: commander, text: "Begin the objective" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Begin the objective"));
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBe(false);
    await vi.waitFor(() => expect(readObjectiveLaunch(harness.objectiveRecord(commander)!).started).toBe(true));
    expect(harness.openSession.mock.calls.at(-1)?.[0]).toMatchObject({ disallowedTools: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode", "SendMessage", "ListAgents", "Workflow"] });
    const member = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "member" })).objectiveId;
    expect(harness.objectiveRecord(member)?.session).toMatchObject({ disableAutoMemory: true });
    await harness.consoleControl.request(caller, { kind: "send", objectiveId: member, text: "Start the mission" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Start the mission"));
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBe(false);
    expect(harness.openSession.mock.calls.at(-1)?.[0]).toMatchObject({ disallowedTools: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"] });
    const dormantRecipient = (await harness.consoleControl.request(caller, { kind: "launch", commodoreId: "owner-1", theaterId: "theater-1", dormant: true, sessionName: "dormant-member" })).objectiveId;
    // 수신 줄의 근거는 **보낸** 자식의 라이브 도구 호출과 그 결과, 그 둘뿐이다. 이 경로는 어느 쪽
    // 트랜스크립트도 읽지 않으며, 성공한 호출만이 받는 쪽 원장에 줄 하나를 세운다.
    const frames = await harness.openChatSocket(commander);
    const sentFrames = await harness.openChatSocket(member);
    const sentFrame = (id: string) => sentFrames.find(({ event }) => event.kind === "tool-result" && (event as { readonly id?: string }).id === id);
    const sentResult = (id: string) => sentFrame(id)?.event;
    const vectorIds = { [commander]: "obj-commander", [dormantRecipient]: "obj-dormant" };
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
    const sendWindowEnd = Date.now();
    expect(normalizeChatModeFrame(sentFrame("call-2")!.raw, windowStart, sendWindowEnd, vectorIds)).toEqual(CHAT_MODE_VECTORS.sendMessageRejected);
    expect(normalizeChatModeFrame(sentFrame("call-4")!.raw, windowStart, sendWindowEnd, vectorIds)).toEqual(CHAT_MODE_VECTORS.sendMessageUnknownTarget);
    expect(normalizeChatModeFrame(sentFrame("call-5")!.raw, windowStart, sendWindowEnd, vectorIds)).toEqual(CHAT_MODE_VECTORS.sendMessageResolvedRecipient);
    // 그 턴이 닫히면 관측은 결과까지 성공한 최상위 발신의 받는 이름과 최종 응답 원문을 싣는다 — 거절·서브에이전트 발신은 없다.
    // 자식이 스스로 연 턴이라 사람의 턴이 아니다. 플러그인은 이 값으로 "실패 없이 닫혔지만 아무 말도 남기지 못한 턴"을 가른다.
    // 원장의 답은 표시 상한(60,000자)을 지나지만, 턴 보고에는 SDK result 원문 전체가 그대로 실린다.
    const answer = `Reported to the commander.\n  verbatim  \n\n\n${"원문 ".repeat(31_000)}END`;
    harness.emitToLatest({ type: "result", subtype: "success", is_error: false, duration_ms: 1, result: answer });
    await vi.waitFor(() => expect(harness.consoleControl.observe(member)?.output).toMatchObject({
      outcome: "succeeded", report: { sentTo: ["commander", "nobody-here", "commander"], byPerson: false, answer, pendingWork: false },
    }));
    // Fleet은 CLI 세션 좌표를 기록하지 않으므로 CLI 소켓 주소(`uds:`)로는 받는 Objective을 정하지 않는다 — 이름 주소만 푼다.
    // 그 주소는 원장·결과 어디에도 실리지 않는다.
    const receivedBeforeAddress = received().length;
    const socketPath = path.join(harness.fleetDataDir, "reply.sock");
    harness.emitToLatest(sent("address-cli", `uds:${socketPath}`, "Report through the reply address."));
    harness.emitToLatest(settled("address-cli", true));
    await vi.waitFor(() => expect(sentResult("address-cli")).toBeDefined());
    expect(sentResult("address-cli")).not.toHaveProperty("recipientObjectiveId");
    expect(received()).toHaveLength(receivedBeforeAddress);
    expect(JSON.stringify(sentFrames.map(({ event }) => event))).not.toContain(socketPath);
    harness.emitToLatest({ type: "result", subtype: "success", is_error: false, duration_ms: 1, result: "Address reported." });
    await vi.waitFor(() => expect(harness.consoleControl.observe(member)?.output.report?.answer).toBe("Address reported."));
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
    expect(pluginFrame.event).toMatchObject({ kind: "dispatch", by: { kind: "plugin", pluginId: "fleet-todo" } });
    expect(normalizeChatModeFrame(pluginFrame.raw, windowStart, Date.now(), vectorIds)).toEqual(CHAT_MODE_VECTORS.pluginOriginDispatch);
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
    const turnEnds: import("@fleet-console/protocol/features/execution/shared/control").ConsoleTurnEnd[] = [];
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
  it("keeps board activity in step with a follow-up picked up after the previous turn ends", async () => {
    const harness = await createHarness({ holdChatTurn: true });
    const caller = { kind: "plugin" as const, pluginId: "fleet-todo" };
    const objectiveId = await harness.createSession();
    const frames = await harness.openChatSocket(objectiveId);
    const send = (text: string) => harness.consoleControl.request(caller, { kind: "send", objectiveId, text });
    const result = { type: "result", subtype: "success", is_error: false, duration_ms: 1 };
    await send("Begin the objective");
    await vi.waitFor(() => expect(harness.sends).toHaveLength(1));
    await expect(harness.consoleControl.request(caller, { kind: "send", objectiveId, text: "Continue after a failure", liveOnly: true },
      () => harness.consoleControl.observe(objectiveId)?.output.outcome === "failed")).rejects.toThrow("delivery_superseded");
    expect(harness.sends).toHaveLength(1);
    const humanInput = { id: "68ee98ea-5b3e-4764-aa24-a08b4f459857" };
    const clientSendId = "cdb10c6a-3911-43eb-bfc2-cf7a2f2274a6";
    await harness.consoleControl.request(caller, { kind: "send", objectiveId, text: "The consultation reply is ready", humanInput, clientSendId });
    await vi.waitFor(() => expect(harness.sends).toHaveLength(2));
    expect(frames.find(({ raw }) => raw.includes(clientSendId))?.event).toMatchObject({
      kind: "queue", receipt: { clientSendId, entryId: `human:${humanInput.id}` },
    });
    expect(harness.sends[1]).not.toContain(clientSendId);
    const followUp = harness.messageIds[1];
    expect(followUp).toBeTypeOf("string");
    harness.emitToLatest(result);
    harness.emitToLatest({ type: "command_lifecycle", state: "started", command_uuid: followUp });
    await vi.waitFor(() => expect(frames.filter(({ event }) => event.kind === "turn-start")).toHaveLength(2));
    expect(harness.consoleControl.observe(objectiveId)?.activity).toBe("running");
    expect((await harness.sessions()).find((row) => row.sessionId === objectiveId)?.modelActivity).toBe("working");
    harness.emitToLatest(result);
    await vi.waitFor(() => expect(frames.filter(({ event }) => event.kind === "turn-end")).toHaveLength(2));
    expect(harness.consoleControl.observe(objectiveId)?.activity).toBe("idle");
  });

  it("delivers an attachment-only message as instruction lines while the ledger shows only the attachment", async () => {
    const windowStart = Date.now();
    const harness = await createHarness();
    const sessionId = await harness.createSession();
    harness.attachProviderSession(sessionId);
    // 1x1 투명 PNG — 업로드의 매직 바이트 판정을 실제 바이트로 통과한다.
    await harness.postAttachment(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    const id = (harness.responses.at(-1)?.body as { readonly id: string }).id;
    const frames = await harness.openChatSocket(sessionId);
    const replayed = frames.length;

    const clientSendId = "ae13c576-3102-4f07-b344-025d667679ff";
    await harness.post(sessionId, "message", { text: "", attachmentIds: [id] }, { "x-fleet-client-send": clientSendId });

    expect(harness.responses.at(-1)).toEqual({ status: 200, body: { delivered: true, chat: true, queueId: expect.any(String) } });
    const { queueId } = harness.responses.at(-1)!.body as { queueId: string };
    expect(queueId).not.toBe(clientSendId);
    expect(frames.slice(replayed)).toContainEqual(expect.objectContaining({
      event: { kind: "queue", entries: [{ id: queueId, text: "", attachments: 1 }], receipt: { clientSendId, entryId: queueId } },
    }));
    // 자식은 첨부 지시 줄만 받는다 — Console이 지어낸 문장은 없다.
    await vi.waitFor(() => expect(harness.sends.at(-1)).toMatch(new RegExp(`^${LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX}\\S+image\\.png$`)));
    const hostPath = harness.sends.at(-1)!.slice(LAUNCH_ATTACHMENT_INSTRUCTION_PREFIX.length);
    // 원장의 말은 문면 없이 첨부 좌표만 싣고, 브라우저로 가는 프레임 어디에도 호스트 경로가 없다.
    const dispatch = await vi.waitFor(() => {
      const frame = frames.slice(replayed).find(({ event }) => event.kind === "dispatch");
      expect(frame).toBeDefined();
      return frame!;
    });
    expect(dispatch.event).toMatchObject({ kind: "dispatch", text: "", attachments: [{ id }] });
    expect(normalizeChatModeFrame(dispatch.raw, windowStart, Date.now(), { [queueId]: "receipt-1" }, id)).toEqual(CHAT_MODE_VECTORS.attachmentOnlyDispatch);
    expect(frames.map(({ raw }) => raw).join("\n")).not.toContain(hostPath);
    expect(frames.filter(({ raw }) => raw.includes(clientSendId))).toHaveLength(1);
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
    const socket: ChatSocket = {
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

  it("takes an answer and the withdrawal of a queued message from the person alone, and a stop from an agent too", async () => {
    let onMessage: ((data: Buffer, isBinary: boolean) => void) | null = null;
    const sent: unknown[] = [];
    const socket: ChatSocket = {
      readyState: 1,
      send(data: Buffer) { sent.push(JSON.parse(data.toString("utf8"))); },
      close() {},
      on(_event, listener) { onMessage = listener as (data: Buffer, isBinary: boolean) => void; },
      once() {},
    };
    const answer = vi.fn(() => ({ ok: true as const, outcome: "approved" as const }));
    const cancelQueued = vi.fn(() => true);
    const ready = Promise.resolve({ subscribe: () => () => {}, stopTurn: () => true, cancelQueued, answer });
    attachAgentChatSocket(socket, { isLive: () => true, touch: () => true }, () => ready);
    await ready;
    await Promise.resolve();
    const send = (command: object) => { onMessage!(Buffer.from(JSON.stringify(command)), false); return sent.at(-1); };
    const commands = [{ type: "answer", askId: "ask-1", approve: true }, { type: "answer", askId: "ask-1", answers: ["yes"] }, { type: "cancel-queued", queueId: "q1" }];

    for (const command of commands) expect(send({ ...command, id: "a", actor: AGENT_ACTOR })).toEqual({ type: "nack", id: "a", error: "person_only" });
    expect([answer, cancelQueued].map((call) => call.mock.calls.length)).toEqual([0, 0]);
    for (const command of commands) expect(send({ ...command, id: "p" })).toEqual({ type: "ok", id: "p" });
    expect(send({ type: "stop", id: "s", actor: AGENT_ACTOR })).toEqual({ type: "ok", id: "s" });
  });

  it("refuses an Objective ticket without the chat channel", async () => {
    const harness = await createHarness();
    const sessionId = await harness.createSession();

    await harness.postTicket(sessionId);

    expect(harness.responses.at(-1)).toEqual({ status: 400, body: { error: "invalid_channel" } });
  });

  it("limits history search to authorized, visible chat lines and preserves their speakers", async () => {
    const harness = await createHarness();
    const id = await harness.createSession();
    const other = await harness.createSession();
    const ids = [id, other];
    const search = (query: string) => harness.searchHistory(ids, query);

    vi.spyOn(harness.security, "isTerminalAuthorized").mockReturnValueOnce(false);
    expect(await search("shared")).toMatchObject({ status: 401 });
    for (const query of ["", "x".repeat(201)]) expect(await search(query)).toMatchObject({ status: 400 });
    expect(await harness.searchHistory(Array.from({ length: 13 }, (_, i) => String(i)), "shared")).toMatchObject({ status: 400 });

    // 과거 전사록에서 읽은 본문은 검색되지만 같은 답의 생각과 도구 입출력은 노출되지 않는다.
    harness.attachProviderSession(other);
    await fs.writeFile(path.join(harness.fleetDataDir, "projects", "-tmp-workspace", "sid-live.jsonl"), [
      { type: "assistant", message: { content: [
        { type: "thinking", thinking: "hidden thought" },
        { type: "tool_use", id: "call", name: "SendMessage", input: { to: "peer", message: "hidden input" } },
      ] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "call", content: "hidden output" }] } },
      { type: "assistant", message: { content: [{ type: "text", text: "shared answer" }] } },
    ].map(row => JSON.stringify(row)).join("\n"));

    const history = harness.history(id);
    const plugin = { kind: "plugin", pluginId: "objectives" } as const;
    const peer = { kind: "objectiveRecord", objectiveId: other, title: "Peer" } as const;
    history.append({ kind: "dispatch", text: "hidden cleared" }, 1);
    history.boundary({ reason: "clear", at: 2, model: "model" });
    history.append({ kind: "dispatch", text: "shared question" }, 3);
    history.append({ kind: "turn-inject", text: "via person", by: { ...plugin, humanInput: { id: "a" } } }, 4);
    history.append({ kind: "dispatch", text: "via commodore", by: { ...plugin, humanInput: { id: "b", author: "commodore" } } }, 5);
    history.append({ kind: "turn-inject", text: "via plugin", by: plugin }, 6);
    history.append({ kind: "dispatch", text: "via peer", by: peer }, 7);
    history.append({ kind: "dispatch", text: "hidden roster", by: { ...peer, roster: true } }, 8);
    history.append({ kind: "dispatch", text: "local roster", by: { ...peer, objectiveId: id, roster: true } }, 9);
    history.append({ kind: "text", text: "saved API_KEY=private-search-value" }, 10);

    const shared = await search("shared");
    expect(shared).toMatchObject({ status: 200, body: { hits: [
      { id, text: "shared question", person: true },
      { id: other, text: "shared answer", person: false },
    ] } });
    expect(JSON.stringify(shared)).not.toContain("hidden");
    expect(await search("via ")).toMatchObject({ body: { hits: [
      { text: "via peer", person: false }, { text: "via plugin", person: false },
      { text: "via commodore", person: false }, { text: "via person", person: true },
    ] } });
    const roster = await search("roster");
    expect(roster).toMatchObject({ body: { hits: [{ text: "local roster", person: false }] } });
    expect(JSON.stringify(roster)).not.toContain("private-search-value");
    for (const query of ["hidden", "private-search-value"]) {
      expect(await search(query)).toEqual({ status: 200, body: { hits: [] } });
    }

    harness.transitioning.add(id);
    harness.deleteRecord(other);
    expect(await search("shared")).toEqual({ status: 200, body: { hits: [] } });
  });

  it("restores a legacy chat live, reads its saved conversation without a child and starts a new CLI session on send", async () => {
    const windowStart = Date.now();
    // 이전 durable 채팅도 조회만으로 SDK를 열지 않으며, 첫 메시지는 지난 CLI 대화를 잇지 않는 새 세션으로 간다.
    const harness = await createHarness();
    const sessionId = await harness.createSession();
    const verifier = await harness.createSession();
    (harness.objectiveRecord(verifier)!.session as Record<string, unknown>).sessionName = "verifier";
    // 소켓 주소로 보낸 과거 발신은 수신 신원으로 풀지 않는다.
    const socketPath = path.join(harness.fleetDataDir, "replay.sock");
    harness.attachProviderSession(sessionId);
    const objectiveRecord = harness.objectiveRecord(sessionId)!;
    delete (objectiveRecord.session as Record<string, unknown>).disableAutoMemory;
    Object.assign(objectiveRecord, { dormantBorn: true, restoredDormant: true });
    const at = (second: number) => `2026-08-14T00:00:0${second}.000Z`;
    await fs.writeFile(path.join(harness.fleetDataDir, "projects", "-tmp-workspace", "sid-live.jsonl"), [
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
    const send1Frame = replay.find(({ event }) => event.kind === "tool-result" && (event as { readonly id?: string }).id === "send-1");
    const sendAddressFrame = replay.find(({ event }) => event.kind === "tool-result" && (event as { readonly id?: string }).id === "send-address");
    expect(send1Frame?.event).toMatchObject({ recipientObjectiveId: verifier });
    expect(sendAddressFrame?.event).not.toHaveProperty("recipientObjectiveId");
    const replayWindowEnd = Date.now();
    const replayVectorIds = { [verifier]: "obj-verifier" };
    expect(normalizeChatModeFrame(send1Frame!.raw, windowStart, replayWindowEnd, replayVectorIds)).toEqual(CHAT_MODE_VECTORS.legacyReplaySendWithRecipient);
    expect(normalizeChatModeFrame(sendAddressFrame!.raw, windowStart, replayWindowEnd, replayVectorIds)).toEqual(CHAT_MODE_VECTORS.legacyReplaySendAddress);
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBefore);
    const providerId = (harness.objectiveRecord(sessionId)!.session as { id: string }).id;
    await harness.post(sessionId, "message", { text: "Continue the same plan" });
    await vi.waitFor(() => expect(harness.sends.at(-1)).toBe("Continue the same plan"));
    expect(harness.openSession.mock.calls).toHaveLength(sessionsBefore + 1);
    expect(harness.openSession.mock.calls.at(-1)?.[0]).not.toHaveProperty("resume");
    expect(harness.sdkOptions.at(-1)?.autoMemoryEnabled).toBeUndefined();
    expect(harness.objectiveRecord(sessionId)?.session).not.toHaveProperty("disableAutoMemory");
    // 이관 전 좌표는 지난 대화를 읽는 자리로만 남는다.
    expect((harness.objectiveRecord(sessionId)!.session as { id: string }).id).toBe(providerId);
  });

  it("objective sessions never resume a CLI conversation: every reopen is new while the Fleet record keeps the conversation", async () => {
    const harness = await createHarness({ cliId: "claude" });
    const sessionId = await harness.createSession();
    harness.allowConsoleUse(sessionId);
    // 이관 전 Objective이 남긴 CLI 좌표·전사록. 이어 갈 대화가 아니라 읽기 전용 과거다.
    harness.attachProviderSession(sessionId);
    await harness.consoleControl.disposeChat?.(sessionId);

    // 저장된 좌표가 있어도 새 CLI 세션으로 연다.
    await harness.post(sessionId, "message", { text: "turn when off" });
    await vi.waitFor(() => expect(harness.sends).toContain("turn when off"));
    const noCliContinuation = (request: unknown) => {
      for (const key of ["resume", "sessionId", "forkSession", "continue"]) expect(request).not.toHaveProperty(key);
    };
    noCliContinuation(harness.openSessionRequests.at(-1));

    // 재기동 안내 표시는 남는다 — 지휘관의 첫 지시가 중단 사실을 알리는 데 쓴다. 열기 자체는 언제나 새 세션이다.
    await harness.consoleControl.disposeChat?.(sessionId);
    harness.markNextOpenFresh(sessionId);
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(true);
    await harness.post(sessionId, "message", { text: "turn when on" });
    await vi.waitFor(() => expect(harness.sends).toContain("turn when on"));
    expect(harness.consoleControl.consumeFreshNotice(sessionId)).toBe(true);
    expect(harness.consoleControl.isNextOpenFresh(sessionId)).toBe(false);
    noCliContinuation(harness.openSessionRequests.at(-1));
    // Fleet은 새 CLI 좌표를 받아 적지 않는다. 이관 전 좌표는 손대지 않고 남아 과거 재생에 쓰인다.
    expect(harness.getRecord(sessionId)?.session).toMatchObject({ id: "sid-live", transcriptPath: expect.any(String) });
    expect((harness.getRecord(sessionId)?.session as { previousSessions?: unknown[] }).previousSessions).toBeUndefined();

    // 같은 공급자 안의 모델 변경은 살아 있는 자식에 적용한다 — 새로 열지 않는다.
    const beforeSwitchCount = harness.openSessionRequests.length;
    await harness.post(sessionId, "chat-coordinates", { model: "sonnet[1m]", effort: "medium" });
    expect(harness.responses.at(-1)?.status).toBe(200);
    expect(harness.openSessionRequests.length).toBe(beforeSwitchCount);

    // 새로 붙은 화면은 이관 전 전사록과 Fleet 대화 기록을 함께 다시 본다 — CLI가 아니라 Fleet 기록이 과거를 돌려준다.
    await harness.consoleControl.disposeChat?.(sessionId);
    const frames = await harness.openChatSocket(sessionId);
    const dispatched = frames.filter((frame) => frame.event.kind === "dispatch").map((frame) => (frame.event as { text?: string }).text);
    expect(dispatched).toEqual(expect.arrayContaining(["first order", "turn when off", "turn when on"]));
    expect(dispatched.indexOf("first order")).toBeLessThan(dispatched.indexOf("turn when off"));
  });

  it("does not dispose a chat session on objective complete() when a background shell job is live even though observe() reports idle", async () => {
    const harness = await createHarness({ cliId: "claude" });
    const sessionId = await harness.createSession();
    const record = harness.getRecord(sessionId)!;
    const objectivesDir = path.join(harness.fleetDataDir, "objectives");
    const objectiveRecords = {
      get: (id: string) => (id === sessionId ? record : null),
      list: () => [record],
      create: () => record,
      patch: (_id: string, input: ObjectiveRecordPatchInput) => Object.assign(record, input),
      delete: () => true,
      describe: (id: string) => (id === sessionId ? { objectiveRecord: record, location: "active" as const, rootObjectiveId: sessionId, archivedAt: null } : null),
      access: async () => ({ targetId: sessionId, rootObjectiveId: sessionId, restoredIds: [], objectiveRecords: [record] }),
    };
    const store = createObjectiveStore({
      dirOf: () => objectivesDir,
      commodoreIds: () => [record.commodoreId],
      objectiveRecords,
      emit: () => {},
      observe: (id) => harness.consoleControl.observe(id),
    });
    store.adopt(sessionId, { note: "background shell guard" });
    const launch = createLaunchService({
      objectiveRecords,
      consoleControl: {
        observe: (id: string) => harness.consoleControl.observe(id),
        disposeChat: (id: string, options?: { readonly ifIdle?: boolean }) => harness.consoleControl.disposeChat(id, options),
        markNextOpenFresh: (id: string) => harness.consoleControl.markNextOpenFresh?.(id),
      },
      server: { origin: () => "http://127.0.0.1:9", selfHeaders: () => ({}) },
      paths: { workspaceHash: () => record.theaterId, resolveObjectivePath: () => path.join(harness.fleetDataDir, "theater") },
    } as unknown as ObjectivesFeatureDeps, store);

    try {
      const frames = await harness.openChatSocket(sessionId);
      await harness.post(sessionId, "message", { text: "run shell in background" });
      await vi.waitFor(() => expect(harness.sends).toContain("run shell in background"));
      await vi.waitFor(() => expect(harness.consoleControl.observe(sessionId)?.activity).toBe("idle"));
      harness.emitToLatest({ type: "system", subtype: "task_started", task_id: "bg-shell-1", task_type: "local_bash", description: "long shell" });
      await vi.waitFor(() => expect(frames.some((frame) => frame.event.kind === "job")).toBe(true));
      expect(harness.consoleControl.observe(sessionId)?.activity).toBe("idle");
      const closesBefore = harness.closeChat.mock.calls.length;

      // 관측은 idle이지만 백그라운드 셸 잡이 살아 있으므로 complete()가 세션을 끊지 않는다.
      await launch.complete(sessionId);
      expect(store.find(sessionId)?.done).toBeTruthy();
      expect(harness.closeChat.mock.calls.length).toBe(closesBefore);

      // 작업이 끝난 뒤의 완료는 자식만 회수한다. 이미 열린 소켓은 다음 답변까지 받아야 한다.
      harness.emitToLatest({ type: "system", subtype: "task_notification", task_id: "bg-shell-1", status: "completed", summary: "done" });
      await vi.waitFor(() => expect(frames.some((frame) => frame.event.kind === "job-end")).toBe(true));
      await launch.reopen(sessionId);
      await launch.complete(sessionId);
      expect(harness.closeChat.mock.calls.length).toBe(closesBefore + 1);
      const beforeFollowup = frames.length;
      await harness.post(sessionId, "message", { text: "continue the conversation" });
      await vi.waitFor(() => expect(harness.sends).toContain("continue the conversation"));
      await vi.waitFor(() => expect(frames.slice(beforeFollowup).some((frame) => frame.event.kind === "turn-end")).toBe(true));
    } finally {
      launch.dispose();
    }
  });

});


async function createHarness(options: { readonly isCommanderSession?: (id: string) => boolean; readonly cliId?: string; readonly holdAttachAfterFirst?: Promise<void>; readonly holdChatTurn?: boolean; } = {}) {
  const cliId = options.cliId ?? "claude-gateway";
  const transitioning = new Set<string>();
  const fleetDataDir = mkdtempSync(path.join(os.tmpdir(), "fleet-terminal-chat-"));
  temporaryDirectories.push(fleetDataDir, resolveLaunchAttachmentNamespaceRoot(fleetDataDir));
  vi.stubEnv("CLAUDE_CONFIG_DIR", fleetDataDir);
  // 실제 Chat 런치의 cwd로 쓸 Theater 루트를 준비한다.
  mkdirSync(path.join(fleetDataDir, "theater"), { recursive: true });
  // 원 세션 트랜스크립트 픽스처 — providerSession.transcriptPath가 가리킨다.
  const transcriptDir = path.join(fleetDataDir, "projects", "-tmp-workspace");
  mkdirSync(transcriptDir, { recursive: true });
  const transcriptPath = path.join(transcriptDir, "sid-live.jsonl");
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
  const messageIds: (string | undefined)[] = [];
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
      ?? "sid-live";
    const sessionFile = path.join(transcriptDir, `${sessionInitId}.jsonl`);
    try { writeFileSync(sessionFile, "", { flag: "wx" }); } catch {}
    return {
      send: (text: string, optionsForSend?: { readonly messageId?: string }) => {
        sends.push(text);
        messageIds.push(optionsForSend?.messageId);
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
  const tickets = createChatTicketRegistry();
  let chatAttach: Parameters<AgentChatTransport["bindChatAttach"]>[0] | null = null;
  const chatTransport: AgentChatTransport = {
    handleUpgrade: () => false,
    issueTicket: (context) => tickets.issue(context),
    invalidateTicketsForSession: (sessionId) => tickets.invalidateForSession(sessionId),
    bindChatAttach: (attachChat) => {
      chatAttach = attachChat;
      return () => {
        if (chatAttach === attachChat) chatAttach = null;
      };
    },
    stop: async () => {},
  };
  const consoleControl = createConsoleControl({ objectiveRecords: () => objectiveRecords, theaters: () => [{ id: "theater-1", name: "Project" }], pluginAvailable: (pluginId) => pluginId === "fleet-todo" });
  lifecycleCleanups.push(() => consoleControl.dispose());
  let experimentSettings: ConsoleExperimentSettings = { ...DEFAULT_EXPERIMENT_SETTINGS };
  const agentOptionsStub: AgentOptionsService = { load: () => ({}), update: (mutate) => mutate({}) };
  const ctx = {
    isCommanderSession: options.isCommanderSession,
    consoleControl,
    dataDir: fleetDataDir,
    agentOptions: agentOptionsStub,
    spawnAgentProcess: () => { throw new Error("unexpected agent CLI spawn"); },
    basePath: "/api/v1",
    wsBasePath: "/api/v1/agent/ws",
    registerRouter: (_path: string, handler: RouteHandler) => { route = handler; },
    registerWsHandler: () => {},
    host: {
      admiralMcp: { connect: () => ({
        getEndpoint: async () => ({ servers: [] }), issueSessionToken: () => [],
        releaseSessionToken: () => {}, cleanup: () => {},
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
      server: { origin: () => "http://127.0.0.1:4400", selfHeaders: () => ({}) },
      paths: {
        fleetDataDir,
        consoleDataDir: fleetDataDir,
        consoleFile: (name) => path.join(fleetDataDir, CONSOLE_DATA_FILES[name]),
        resolveObjectiveOwner: () => "owner-1",
        listCommodoreTheaters: () => [{ id: "theater-1", label: "Project" }],
        resolveCommodoreTheaterPath: (_commodoreId: string, theaterId: string) => theaterId === "theater-1" ? path.join(fleetDataDir, "theater") : null,
        canonicalizeTheaterPath: (cwd: string) => cwd,
        workspaceHash: () => "theater-1",
        withDirectoryLock: <T,>(_lockDir: string, objectiveRecord: () => T): T => objectiveRecord(),
      },
      http: {
        writeJson: (_res: http.ServerResponse, status: number, responseBody: unknown) => { responses.push({ status, body: responseBody }); },
        readJsonBody: async <T,>(req: http.IncomingMessage) => ((req as TestRequest).__body ?? { commodoreId: "owner-1", theaterId: "theater-1", cliId }) as T,
        securityHeaders: (extra?: Readonly<Record<string, string>>) => ({ ...(extra ?? {}) }),
      },
      security: {
        validateHost: () => true,
        isTerminalAuthorized: (): boolean => true,
        isLockAuthorized: () => true,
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
  // 계정 홈 선택기의 대역 — Claude 자식은 하네스가 만든 격리 홈에서 뜬다.
  const homes = { resolve: async () => ({ home: sdkConfigDir }), revision: () => 0 } as never;
  // Fleet 대화 기록 — Objective 폴더는 Objective 저장소가 세우는 자리이므로 하네스가 대신 세운다.
  const chatHistory = createChatHistoryStore({
    consoleDataDir: fleetDataDir,
    resolveObjective: (id) => {
      const record = objectiveRecords.find((candidate) => candidate.id === id);
      const commodoreId = record?.commodoreId ?? "owner-1";
      mkdirSync(path.join(fleetDataDir, "commodore", commodoreId, "objectives", id), { recursive: true });
      return { commodoreId };
    },
    legacyProjectsDir: path.join(fleetDataDir, "projects"),
  });
  const start = () => registerAgentRoutes(ctx, chatTransport, {
    homes,
    chatHistory,
    agentOptionsService: agentOptionsStub,
  });
  let api = await start();
  cleanups.push(async () => {
    if (previousTerminalCommand === undefined) delete process.env.FLEET_TERMINAL_CMD;
    else process.env.FLEET_TERMINAL_CMD = previousTerminalCommand;
    for (const cleanup of [...lifecycleCleanups].reverse()) await cleanup();
  });

  async function dispatch(method: string, sessionId: string, action: string, body?: Record<string, unknown>, res?: http.ServerResponse, headers?: http.IncomingHttpHeaders): Promise<void> {
    if (!route) throw new Error("Agent route was not registered");
    await route({
      req: { method, headers, url: `/api/v1/agent/sessions/${sessionId}/${action}`, ...(body ? { __body: body } : {}), on: () => {} } as unknown as TestRequest,
      res: res ?? ({} as http.ServerResponse),
      pathname: `/api/v1/agent/sessions/${sessionId}/${action}`,
    });
  }

  return {
    consoleControl,
    transitioning,
    security: ctx.host.security,
    deleteRecord: ctx.host.objectiveRecords.delete,
    history: (id: string) => chatHistory.open(id, { cwd: path.join(fleetDataDir, "theater") }),
    searchHistory: async (ids: string[], query: string) => {
      if (!route) throw new Error("Agent route was not registered");
      const pathname = "/api/v1/agent/history-search";
      const index = responses.length;
      await route({
        req: { method: "POST", url: pathname, __body: { ids, query } } as unknown as TestRequest,
        res: {} as http.ServerResponse,
        pathname,
      });
      return responses[index];
    },
    restart: async () => {
      // durable Objective 기록만 남기고 실행 어댑터를 새로 만든다. 제어 서비스는 연결을 유지한다.
      for (const cleanup of lifecycleCleanups.splice(1).reverse()) await cleanup();
      api = await start();
    },
    emitToLatest: (message: Record<string, unknown>) => emitToLatest(message),
    sdkOptions,
    fleetDataDir,
    openSession,
    closeChat,
    sends,
    messageIds,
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
    post: (sessionId: string, action: string, body?: Record<string, unknown>, headers?: http.IncomingHttpHeaders) => dispatch("POST", sessionId, action, body, undefined, headers),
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
        id: "sid-live",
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
        id: "sid-live",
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
