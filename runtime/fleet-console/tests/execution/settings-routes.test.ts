import type http from "node:http";
import { EventEmitter } from "node:events";
import { createAntigravityModels, type AntigravityCatalogueSource } from "../../features/ai-gateway/host/antigravity-models.js";
import { createModelRosterHost } from "../../features/ai-gateway/host/model-roster.js";

import { sanitizeAgentOptionsData, type AgentOptionsData } from "@fleet-console/infra";
import type { ConsoleRuntimeContext } from "../../features/execution/host/context.js";
import { describe, expect, it, vi } from "vitest";

import { normalizeAiGatewaySettings, type AiGatewayStoredSettings } from "@fleet-console/ai-gateway";
import { registerTerminalSettingsRoutes } from "../../features/settings/host/execution-settings-routes.js";
import { createCommodoreSystemPromptService } from "../../features/settings/host/agent-options.js";

interface WriteJsonCall {
  readonly status: number;
  readonly body: unknown;
}

interface HarnessOptions {
  readonly terminalAuthorized?: boolean;
  readonly body?: unknown;
  readonly bodyNull?: boolean;
  readonly data?: AgentOptionsData;
  readonly aiGateway?: AiGatewayStoredSettings;
  readonly wireLogEnabled?: boolean;
  readonly applyError?: boolean;
  readonly antigravity?: AntigravityCatalogueSource;
  readonly live?: boolean;
}

describe("terminal settings routes", () => {
  it("GET /api/v1/agent/settings returns terminal settings", async () => {
    const harness = createRouteHarness({
      data: {},
    });
    await harness.handle({ req: req("GET"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[0]?.status).toBe(200);
    expect(harness.writes[0]?.body).toMatchObject({
      aiGateway: null,
      wireLogEnabled: false,
      compactCeiling: null,
    });
    expect(harness.writes[0]?.body).not.toHaveProperty("consolePortMode");
  });

  it("toggles the Commodore base prompt without deleting stored instructions, and validates writes", async () => {
    const theaterUrl = "/api/v1/agent/commodore-system-prompt?commodoreId=theater-1";
    // 커스텀 지침 기능 시절에 저장된 본문은 사용자 데이터로 남는다 — 켬·끔은 모드만 바꾼다.
    const legacy: AgentOptionsData = { claudeCodeCommodoreSystemPrompts: { "theater-1": { mode: "append", body: "  My rules\n" } } };
    const harness = createRouteHarness({ body: { basePromptEnabled: false }, data: legacy });
    await harness.handleTheaterPrompt({ req: req("GET", undefined, theaterUrl), res: res(), pathname: theaterUrl });
    expect(harness.writes.pop()?.body).toEqual({ commodoreId: "theater-1", basePromptEnabled: true });
    await harness.handleTheaterPrompt({ req: req("PUT", "application/json", theaterUrl), res: res(), pathname: theaterUrl });
    expect(harness.writes.pop()).toEqual({ status: 200, body: { commodoreId: "theater-1", basePromptEnabled: false } });
    expect(harness.currentData()).toEqual({ claudeCodeCommodoreSystemPrompts: { "theater-1": { mode: "off", body: "  My rules\n" } }, commodoreSettingsMigrated: { "theater-1": true } });
    const enabled = createRouteHarness({ body: { basePromptEnabled: true }, data: harness.currentData() });
    await enabled.handleTheaterPrompt({ req: req("PUT", "application/json", theaterUrl), res: res(), pathname: theaterUrl });
    expect(enabled.writes.pop()?.body).toEqual({ commodoreId: "theater-1", basePromptEnabled: true });
    expect(enabled.currentData().claudeCodeCommodoreSystemPrompts).toEqual({ "theater-1": { mode: "on", body: "  My rules\n" } });
    // 본문이 없는 기본값은 키를 남기지 않는다.
    const fresh = createRouteHarness({ body: { basePromptEnabled: true } });
    expect(fresh.commodoreSystemPrompts.setBasePromptEnabled("theater-1", false)).toBe(false);
    expect(fresh.commodoreSystemPrompts.setBasePromptEnabled("theater-1", true)).toBe(true);
    expect(fresh.currentData()).toEqual({ commodoreSettingsMigrated: { "theater-1": true } });
    const unknown = createRouteHarness({ body: { basePromptEnabled: false } });
    await unknown.handleTheaterPrompt({ req: req("PUT", "application/json", "/api/v1/agent/commodore-system-prompt?commodoreId=unknown"), res: res(), pathname: "" });
    expect(unknown.writes.pop()?.status).toBe(404);
    const denied = createRouteHarness({ terminalAuthorized: false, body: { basePromptEnabled: false } });
    await denied.handleTheaterPrompt({ req: req("PUT", "application/json", theaterUrl), res: res(), pathname: theaterUrl });
    expect(denied.writes.pop()?.status).toBe(401);
    const invalid = createRouteHarness({ body: { prompt: { mode: "off", body: "x" } } });
    await invalid.handleTheaterPrompt({ req: req("PUT", "application/json", theaterUrl), res: res(), pathname: theaterUrl });
    expect(invalid.writes.pop()?.status).toBe(400);
    expect(invalid.updateCalls).toBe(0);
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

  it("migrates one Theater once and never resurrects a cleared Commodore setting", () => {
    const original = { mode: "off" as const, body: "legacy rules" };
    let data = sanitizeAgentOptionsData({ claudeCodeTheaterSystemPrompts: { t1: original }, claudeCodeTheaterSubagents: { t1: true } }).data;
    const service = createCommodoreSystemPromptService({ load: () => data, update: (mutate) => (data = sanitizeAgentOptionsData(mutate(data)).data) }, () => true);
    const owners = [{ commodoreId: "c1", theaterIds: ["t1"] }, { commodoreId: "c2", theaterIds: [] }, { commodoreId: "c3", theaterIds: ["t1", "t2"] }];
    service.migrate(owners);
    expect(data.claudeCodeCommodoreSystemPrompts?.c1).toEqual(original);
    expect(service.basePromptEnabled("c1")).toBe(false);
    expect(service.basePromptEnabled("c2")).toBe(true); expect(service.basePromptEnabled("c3")).toBe(true);
    const first = JSON.stringify(data); service.migrate(owners); expect(JSON.stringify(data)).toBe(first);
    service.setBasePromptEnabled("c1", true);
    const cleared = JSON.stringify(data); service.migrate(owners); expect(JSON.stringify(data)).toBe(cleared);
    expect(data.claudeCodeTheaterSystemPrompts?.t1).toEqual(original);
    expect(service.basePromptEnabled("c1")).toBe(true);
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
      delegationRoutingEnabled: true, delegationRoutingMode: "model", delegationRoutingModel: "sonnet", delegationRoutingEffort: "low",
    } as AiGatewayStoredSettings;
    const harness = createRouteHarness({ aiGateway: legacy, body: { delegationRoutingMode: "model" } });
    await harness.handle({ req: req("GET"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(Object.keys(harness.writes[0]?.body as object).filter((key) => key.startsWith("delegationRouting"))).toEqual([]);
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[1]?.status).toBe(400);

    const saved = createRouteHarness({ aiGateway: legacy, body: { wireLogEnabled: true } });
    await saved.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(saved.writes[0]?.status).toBe(200);
    expect(saved.currentAiGateway()).toEqual({ version: 1, models: [{ id: "codex--gpt-6.2-sol" }], wireLogEnabled: true });
  });

  it("PUT /api/v1/agent/settings rejects payloads with unknown extra keys", async () => {
    const harness = createRouteHarness({ body: { wireLogEnabled: true, consolePortMode: "static" } });
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes[0]?.status).toBe(400);
    expect(harness.updateCalls).toBe(0);
  });

  it("PUT /api/v1/agent/settings enforces terminal-origin authorization", async () => {
    const harness = createRouteHarness({ terminalAuthorized: false, body: { wireLogEnabled: true } });
    await harness.handle({ req: jsonReq("PUT"), res: res(), pathname: "/api/v1/agent/settings" });
    expect(harness.writes).toEqual([{ status: 401, body: { error: "unauthorized" } }]);
    expect(harness.updateCalls).toBe(0);
  });

  it("admits ACP only through the explicit existing settings switch, without selecting its models for the pool", async () => {
    const row = { model: { runtime: "antigravity", id: "opus[1m]" }, label: "Fixture Opus" } as const;
    let rows: readonly typeof row[] = [];
    const discover = vi.fn(async () => { rows = [row]; });
    const restore = vi.fn(async () => { rows = [row]; });
    const clear = vi.fn(() => { rows = []; });
    const antigravity = { discoverModels: discover, restoreModels: restore, clearModels: clear, readModels: () => rows };
    const h = createRouteHarness({ aiGateway: { version: 1, antigravityEnabled: true }, antigravity });
    const pathname = "/api/v1/agent/settings";
    const send = async (method: string, body?: unknown, origin = "http://127.0.0.1:1", harness = h) => {
      const request = { method, headers: { origin, "content-type": "application/json" }, body } as unknown as http.IncomingMessage;
      await harness.handle({ req: request, res: new EventEmitter() as http.ServerResponse, pathname });
      return harness.writes.pop();
    };
    await h.antigravity.restore();
    expect(await send("GET")).toMatchObject({ status: 200, body: { antigravityAcp: { enabled: false, status: "off" } } });
    expect(await send("PUT", { antigravityAcpEnabled: true }, "https://wrong.test")).toMatchObject({ status: 401 });
    expect(await send("PUT", { antigravityAcpEnabled: true, aiGateway: null })).toMatchObject({ status: 400 });
    expect(await send("PUT", { aiGateway: { models: [{ id: "antigravity--opus[1m]" }] } })).toMatchObject({ status: 400 });
    expect(discover).not.toHaveBeenCalled();
    expect(restore).not.toHaveBeenCalled();
    expect(await send("PUT", { antigravityAcpEnabled: true })).toMatchObject({ status: 200, body: {
      aiGateway: null, antigravityAcp: { enabled: true, status: "ready" },
      aiGatewayCatalog: { providers: expect.arrayContaining([{ id: "antigravity", models: [expect.objectContaining({ id: "antigravity--opus[1m]", name: "Fixture Opus" })] }]) },
    } });
    const roleRoster = createModelRosterHost({ readAntigravityModels: h.antigravity.read });
    const ids = (target: "launch" | "agent", role?: "commander" | "member") => roleRoster.roster(target, role).flatMap(group => group.rows.map(row => row.id));
    expect(ids("launch", "commander")).toContain("antigravity--opus[1m]");
    expect(ids("launch", "member")).toContain("antigravity--opus[1m]");
    expect(ids("launch")).not.toContain("antigravity--opus[1m]");
    expect(ids("agent", "commander")).not.toContain("antigravity--opus[1m]");
    const selection = { models: [{ id: "antigravity--opus[1m]" }] };
    expect(await send("PUT", { aiGateway: selection })).toMatchObject({ status: 200, body: { aiGateway: selection } });
    expect(discover).toHaveBeenCalledOnce();
    const restarted = createRouteHarness({ antigravity, aiGateway: h.currentAiGateway() });
    rows = [];
    await restarted.antigravity.restore();
    expect(await send("GET", undefined, undefined, restarted)).toMatchObject({ status: 200, body: { aiGateway: selection, antigravityAcp: { status: "ready" } } });
    expect(discover).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
    expect(await send("PUT", { antigravityAcpEnabled: false })).toMatchObject({ status: 200, body: { aiGateway: selection, antigravityAcp: { status: "off" } } });
    expect(clear).toHaveBeenCalledOnce();
    expect(ids("launch", "commander")).not.toContain("antigravity--opus[1m]");
  });
});

function createRouteHarness(options: HarnessOptions = {}) {
  const writes: WriteJsonCall[] = [];
  const routers = new Map<string, Parameters<ConsoleRuntimeContext["registerRouter"]>[1]>();
  let data: AgentOptionsData = options.data ?? {};
  let aiGateway: AiGatewayStoredSettings = options.aiGateway ?? { version: 1 };
  let updateCalls = 0;
  const applied: boolean[] = [];
  const ctx = {
    dataDir: "/unused",
    basePath: "/api/v1",
    wsBasePath: "/api/v1/terminal/ws",
    registerRouter: (path: string, handler: Parameters<ConsoleRuntimeContext["registerRouter"]>[1]) => { routers.set(path, handler); },
    registerWsHandler: () => undefined,
    host: {
      http: {
        readJsonBody: async (req: http.IncomingMessage & { body?: unknown }) => (options.bodyNull ? null : (req.body ?? options.body ?? {})),
        writeJson: (_res: http.ServerResponse, status: number, body: unknown) => { writes.push({ status, body }); },
      },
      requestLifetime: () => ({ touch: () => options.live !== false, isLive: () => options.live !== false }),
      security: {
        validateHost: () => true,
        isTerminalAuthorized: () => options.terminalAuthorized ?? true,
        isLockAuthorized: () => true,
        resolveTerminalSocketRole: () => "control" as const,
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
  const commodoreSystemPrompts = createCommodoreSystemPromptService(agentOptionsService, isRegisteredTheater);
  const aiGatewayStore: Parameters<typeof registerTerminalSettingsRoutes>[1]["aiGatewayStore"] = {
      path: "/test/ai-gateway.json",
      read: () => aiGateway,
      // 실 store(core-ai-gateway settings-store)의 write와 같은 보존 규칙을 지킨다.
      // 여기서 wireLogEnabled를 빠뜨리면 모델만 바꾼 PUT이 로깅을 끈 것처럼 보이고,
      // 하네스는 프로덕션에 없는 동작을 상대로 green이 된다.
      write: (value) => {
        updateCalls += 1;
        aiGateway = normalizeAiGatewaySettings({
          version: 1,
          ...(typeof aiGateway.wireLogEnabled === "boolean"
            ? { wireLogEnabled: aiGateway.wireLogEnabled }
            : {}),
          ...(aiGateway.providerPriority
            ? { providerPriority: aiGateway.providerPriority }
            : {}),
          ...(aiGateway.compactCeiling !== undefined
            ? { compactCeiling: aiGateway.compactCeiling }
            : {}),
          ...(aiGateway.xaiEndpoint !== undefined
            ? { xaiEndpoint: aiGateway.xaiEndpoint }
            : {}),
          antigravityAcpEnabled: aiGateway.antigravityAcpEnabled,
          models: [],
          ...(value ?? {}),
        });
        return aiGateway;
      },
      seedModels: () => false,
      writeWireLogEnabled: (enabled) => {
        updateCalls += 1;
        aiGateway = normalizeAiGatewaySettings({
          ...aiGateway,
          ...(enabled === undefined ? {} : { wireLogEnabled: enabled }),
        });
        if (enabled === undefined) {
          const withoutWireLog = { ...aiGateway } as { wireLogEnabled?: boolean };
          delete withoutWireLog.wireLogEnabled;
          aiGateway = withoutWireLog as AiGatewayStoredSettings;
        }
        return aiGateway;
      },
      writeCompactCeiling: (ceiling) => {
        updateCalls += 1;
        aiGateway = normalizeAiGatewaySettings({
          ...aiGateway,
          ...(ceiling === undefined ? {} : { compactCeiling: ceiling }),
        });
        if (ceiling === undefined) {
          const without = { ...aiGateway } as { compactCeiling?: unknown };
          delete without.compactCeiling;
          aiGateway = without as AiGatewayStoredSettings;
        }
        return aiGateway;
      },
      writeAntigravityAcpEnabled: (enabled) => {
        updateCalls += 1;
        return (aiGateway = normalizeAiGatewaySettings({ ...aiGateway, antigravityAcpEnabled: enabled }));
      },
      writeXaiEndpoint: (endpoint) => {
        updateCalls += 1;
        aiGateway = normalizeAiGatewaySettings({
          ...aiGateway,
          ...(endpoint === undefined ? {} : { xaiEndpoint: endpoint }),
        });
        if (endpoint === undefined) {
          const without = { ...aiGateway } as { xaiEndpoint?: unknown };
          delete without.xaiEndpoint;
          aiGateway = without as AiGatewayStoredSettings;
        }
        return aiGateway;
      },
  };
  const antigravity = createAntigravityModels(options.antigravity, aiGatewayStore, () => {});
  registerTerminalSettingsRoutes(ctx, {
    commodoreSystemPrompts, aiGatewayStore,
    ...(options.antigravity ? { antigravityModels: antigravity } : {}),
    wireLogRuntime: {
      enabled: () => options.wireLogEnabled ?? aiGateway.wireLogEnabled === true,
      apply: (enabled) => {
        if (enabled !== undefined) applied.push(enabled);
        if (options.applyError) throw new Error("apply failed");
      },
    },
  });
  const handle = routers.get("agent/settings");
  if (!handle) throw new Error("settings router was not registered");
  return {
    handle,
    handleTheaterPrompt: routers.get("agent/commodore-system-prompt")!,
    handleSubagents: routers.get("agent/commodore-subagents")!,
    commodoreSystemPrompts,
    antigravity,
    writes,
    currentData: () => data,
    currentAiGateway: () => aiGateway,
    applied,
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
