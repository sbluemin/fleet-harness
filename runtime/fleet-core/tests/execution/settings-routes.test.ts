import type http from "node:http";

import { sanitizeAgentOptionsData, type AgentOptionsData } from "@fleet-console/infra";
import type { ConsoleRuntimeContext } from "../../features/execution/host/context.js";
import { describe, expect, it } from "vitest";

import { normalizeModelPoolSettings, type StoredModelSettings } from "@fleet-console/models";
import { registerTerminalSettingsRoutes } from "../../features/settings/host/execution-settings-routes.js";
import { createCommodoreAgentSettings } from "../../features/settings/host/agent-options.js";

interface WriteJsonCall {
  readonly status: number;
  readonly body: unknown;
}

interface HarnessOptions {
  readonly terminalAuthorized?: boolean;
  readonly body?: unknown;
  readonly bodyNull?: boolean;
  readonly data?: AgentOptionsData;
  readonly modelPool?: StoredModelSettings;
}

describe("terminal settings routes", () => {
  it("GET /api/v1/agent/settings returns terminal settings", async () => {
    const harness = createRouteHarness({
      data: {},
    });
    await harness.handle({ req: req("GET"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[0]?.status).toBe(200);
    expect(harness.writes[0]?.body).toMatchObject({
      modelPool: null,
      wireLogEnabled: false,
      compactCeiling: null,
      xaiEndpoint: "cli-proxy",
    });
    expect(harness.writes[0]?.body).not.toHaveProperty("consolePortMode");
  });

  it("defaults to blocking Commander subagents and persists only an authorized Commodore opt-in", async () => {
    const url = "/api/v1/agent/commodore-subagents?commodoreId=theater-1";
    const harness = createRouteHarness({ body: { subagentsKept: true } });
    const read = (h: ReturnType<typeof createRouteHarness>) => h.handleSubagents({ req: req("GET", undefined, url), res: res(), pathname: url });
    const write = (h: ReturnType<typeof createRouteHarness>) => h.handleSubagents({ req: req("PUT", "application/json", url), res: res(), pathname: url });
    await read(harness);
    expect(harness.writes.pop()).toEqual({ status: 200, body: { commodoreId: "theater-1", subagentsKept: false } });
    await write(harness);
    expect(harness.currentData()).toEqual({ claudeCodeCommodoreSubagents: { "theater-1": true } });
    const restarted = createRouteHarness({ body: { subagentsKept: false }, data: sanitizeAgentOptionsData(harness.currentData()).data });
    await read(restarted);
    expect(restarted.writes.pop()?.body).toEqual({ commodoreId: "theater-1", subagentsKept: true });
    await write(restarted);
    expect(restarted.writes.pop()?.body).toEqual({ commodoreId: "theater-1", subagentsKept: false });
    expect(restarted.currentData()).not.toHaveProperty("claudeCodeCommodoreSubagents");
    const denied = createRouteHarness({ terminalAuthorized: false, body: { subagentsKept: true } });
    await write(denied);
    expect(denied.writes.pop()?.status).toBe(401);
    expect(denied.updateCalls).toBe(0);
    const invalid = createRouteHarness({ body: { subagentsKept: "true" } });
    await write(invalid);
    expect(invalid.writes.pop()?.status).toBe(400);
    expect(invalid.updateCalls).toBe(0);
  });

  it("preserves archived user instructions across migration and Commander subagent changes", () => {
    const original = { mode: "off" as const, body: "legacy rules" };
    let data = sanitizeAgentOptionsData({ claudeCodeTheaterSystemPrompts: { t1: original }, claudeCodeTheaterSubagents: { t1: true } }).data;
    const service = createCommodoreAgentSettings({ load: () => data, update: (mutate) => (data = sanitizeAgentOptionsData(mutate(data)).data) }, () => true);
    service.markNewCommodore("fresh");
    const owners = [{ commodoreId: "fresh", theaterIds: ["t1"] }, { commodoreId: "c1", theaterIds: ["t1"] }, { commodoreId: "c2", theaterIds: [] }, { commodoreId: "c3", theaterIds: ["t1", "t2"] }];
    service.migrate(owners);
    expect(data.claudeCodeCommodoreSystemPrompts).toEqual({ c1: original });
    const first = JSON.stringify(data); service.migrate(owners); expect(JSON.stringify(data)).toBe(first);
    service.keepSubagents("c1", true);
    expect(data.claudeCodeTheaterSystemPrompts?.t1).toEqual(original);
    expect(data.claudeCodeCommodoreSystemPrompts?.c1).toEqual(original);
  });

  it("drops retired global prompt and subagent keys without migrating them into Theater settings", () => {
    expect(sanitizeAgentOptionsData({
      claudeCodeSystemPrompt: "off", claudeCodeCustomSystemPrompt: "old instructions",
      agentIdleDormantMinutes: 30, claudeCodeDisabledAgents: ["Explore"],
    })).toEqual({ data: {}, changed: true });
  });

  it("ignores retired delegation routing keys on read and drops them on the next save", async () => {
    const legacy = {
      version: 1, models: [{ id: "codex--gpt-6.2-sol" }],
      xaiEndpoint: "direct",
      delegationRoutingEnabled: true, delegationRoutingMode: "model", delegationRoutingModel: "sonnet", delegationRoutingEffort: "low",
    } as StoredModelSettings;
    const harness = createRouteHarness({ modelPool: legacy, body: { delegationRoutingMode: "model" } });
    await harness.handle({ req: req("GET"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(Object.keys(harness.writes[0]?.body as object).filter((key) => key.startsWith("delegationRouting"))).toEqual([]);
    expect(harness.writes[0]?.body).toMatchObject({ xaiEndpoint: "cli-proxy" });
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[1]?.status).toBe(400);

    const rejectedEndpoint = createRouteHarness({ modelPool: legacy, body: { xaiEndpoint: "direct" } });
    await rejectedEndpoint.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(rejectedEndpoint.writes[0]?.status).toBe(400);

    // 중계 기록 설정은 폐지됐다. 구 파서용 고정값만 남고 쓰기는 거절한다.
    const retiredWireLog = createRouteHarness({ modelPool: legacy, body: { wireLogEnabled: true } });
    await retiredWireLog.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(retiredWireLog.writes[0]?.status).toBe(400);
    expect(retiredWireLog.updateCalls).toBe(0);

    const saved = createRouteHarness({ modelPool: legacy, body: { compactCeiling: "early" } });
    await saved.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(saved.writes[0]?.status).toBe(200);
    expect(saved.writes[0]?.body).toMatchObject({ xaiEndpoint: "cli-proxy", wireLogEnabled: false, compactCeiling: "early" });
    expect(saved.currentModelPool()).toEqual({ version: 1, models: [{ id: "codex--gpt-6.2-sol" }], compactCeiling: "early" });
  });

  it("PUT /api/v1/agent/settings rejects payloads with unknown extra keys", async () => {
    const harness = createRouteHarness({ body: { compactCeiling: "early", consolePortMode: "static" } });
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[0]?.status).toBe(400);
    expect(harness.updateCalls).toBe(0);
  });

  it("PUT /api/v1/agent/settings enforces terminal-origin authorization", async () => {
    const harness = createRouteHarness({ terminalAuthorized: false, body: { compactCeiling: "early" } });
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes).toEqual([{ status: 401, body: { error: "unauthorized" } }]);
    expect(harness.updateCalls).toBe(0);
  });
});

function createRouteHarness(options: HarnessOptions = {}) {
  const writes: WriteJsonCall[] = [];
  const routers = new Map<string, Parameters<ConsoleRuntimeContext["registerRouter"]>[1]>();
  let data: AgentOptionsData = options.data ?? {};
  let modelPool: StoredModelSettings = options.modelPool ?? { version: 1 };
  let updateCalls = 0;
  const ctx = {
    dataDir: "/unused",
    basePath: "/api/v1",
    wsBasePath: "/api/v1/agent/ws",
    registerRouter: (path: string, handler: Parameters<ConsoleRuntimeContext["registerRouter"]>[1]) => { routers.set(path, handler); },
    registerWsHandler: () => undefined,
    host: {
      http: {
        readJsonBody: async () => (options.bodyNull ? null : (options.body ?? {})),
        writeJson: (_res: http.ServerResponse, status: number, body: unknown) => { writes.push({ status, body }); },
      },
      security: {
        validateHost: () => true,
        isTerminalAuthorized: () => options.terminalAuthorized ?? true,
        isLockAuthorized: () => true,
        isWriteAdmitted: () => true,
        expectedOrigin: () => "http://127.0.0.1:1",
      },
    },
  } as unknown as ConsoleRuntimeContext;
  const agentOptionsService = {
    load: () => data,
    update: (mutate: (current: AgentOptionsData) => AgentOptionsData) => { updateCalls += 1; data = mutate(data); return data; },
  };
  const isRegisteredTheater = (id: string) => id === "theater-1";
  const commodoreAgentSettings = createCommodoreAgentSettings(agentOptionsService, isRegisteredTheater);
  registerTerminalSettingsRoutes(ctx, {
    commodoreAgentSettings,
    modelSettingsStore: {
      path: "/test/ai-gateway.json",
      read: () => modelPool,
      // 실 store(core-models settings-store)의 write와 같은 보존 규칙을 지킨다.
      write: (value) => {
        updateCalls += 1;
        modelPool = normalizeModelPoolSettings({
          version: 1,
          ...(modelPool.providerPriority
            ? { providerPriority: modelPool.providerPriority }
            : {}),
          ...(modelPool.compactCeiling !== undefined
            ? { compactCeiling: modelPool.compactCeiling }
            : {}),
          models: [],
          ...(value ?? {}),
        });
        return modelPool;
      },
      seedModels: () => false,
      writeCompactCeiling: (ceiling) => {
        updateCalls += 1;
        modelPool = normalizeModelPoolSettings({
          ...modelPool,
          ...(ceiling === undefined ? {} : { compactCeiling: ceiling }),
        });
        if (ceiling === undefined) {
          const without = { ...modelPool } as { compactCeiling?: unknown };
          delete without.compactCeiling;
          modelPool = without as StoredModelSettings;
        }
        return modelPool;
      },
    },
  });
  const handle = routers.get("agent/settings");
  if (!handle) throw new Error("settings router was not registered");
  return {
    handle,
    handleSubagents: routers.get("agent/commodore-subagents")!,
    writes,
    currentData: () => data,
    currentModelPool: () => modelPool,
    get updateCalls() { return updateCalls; },
  };
}

function req(method: string, contentType?: string, url?: string): http.IncomingMessage {
  return { method, url, headers: contentType ? { "content-type": contentType } : {} } as unknown as http.IncomingMessage;
}

function jsonReq(method: string): http.IncomingMessage {
  return req(method, "application/json");
}

function res(): http.ServerResponse {
  return {} as unknown as http.ServerResponse;
}
