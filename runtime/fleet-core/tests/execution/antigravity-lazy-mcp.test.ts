import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { RuntimeEvent, RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayMessage, ClaudeGatewaySdk, ClaudeGatewaySdkOptions } from "@fleet-console/agent-runtime/claude";
import { prepareClaudeSession } from "@fleet-console/agent-runtime/fleet";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMcpHttpTransport } from "../../core/host/transport/mcp-http.js";
import { COMMANDER_MODELS_INSTRUCTIONS, createGatewayModelsTool, FLEET_AI_GATEWAY_MCP_SERVER } from "../../features/ai-gateway/host/models-tool.js";
import { BROWSER_MCP_INSTRUCTIONS, createBrowserToolSpecs } from "../../features/browser/host/tools.js";
import { FLEET_BROWSER_MCP_SERVER } from "../../features/browser/host/mcp.js";
import { computerUseTools } from "../../features/computer-use/host/computer-use-tools.js";
import { FLEET_COMPUTER_USE_MCP_SERVER } from "../../features/computer-use/host/mcp.js";
import { createAdmiralMcpHost } from "../../features/execution/host/admiral-mcp.js";
import { chatEventsFromRuntimeEvent, OBJECTIVE_MESSAGE_TOOLS } from "../../features/execution/host/agent/chat-events.js";
import { AGENT_RESERVED_TOOL_GROUPS, openChatRuntime } from "../../features/execution/host/agent/runtime-port.js";
import { buildAntigravityRuntimeInputs } from "../../features/execution/host/runtime-inputs/antigravity.js";
import {
  type AntigravityLazyMcpBinding,
  createAntigravityLazyEventUnwrapper,
  FLEET_LAZY_MCP_SERVER,
  unwrapAntigravityLazyRuntimeEvent,
} from "../../features/execution/host/runtime-inputs/antigravity-lazy-mcp.js";
import type { ConsoleMcpTool } from "../../features/execution/shared/tools.js";
import {
  COMMANDER_TOOL_RENAMES,
  FLEET_COMMANDER_MCP_SERVER,
  FLEET_MEMBER_MCP_SERVER,
  MEMBER_TOOL_RENAMES,
  createObjectiveMcpTools,
} from "../../features/objectives/host/objective-tools.js";

const tempDirs: string[] = [];
const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startTransport() {
  let origin = "";
  const transport = createMcpHttpTransport(() => origin);
  const listener = http.createServer((req, res) => {
    if (!transport.handle(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
  cleanups.push(async () => {
    await transport.dispose();
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  return { origin, transport: transport.transport };
}

async function rpc(endpoint: RuntimeMcpEndpoint, method: string, params: Record<string, unknown> = {}) {
  if (endpoint.transport !== "http") throw new Error("expected http endpoint");
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(endpoint.headers ?? {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, body: await response.json() as { result?: Record<string, unknown>; error?: Record<string, unknown> } };
}

async function listTools(endpoint: RuntimeMcpEndpoint): Promise<{ name: string; description: string; inputSchema: Record<string, unknown> }[]> {
  const res = await rpc(endpoint, "tools/list");
  expect(res.status).toBe(200);
  return (res.body.result?.tools ?? []) as { name: string; description: string; inputSchema: Record<string, unknown> }[];
}

async function callTool(endpoint: RuntimeMcpEndpoint, name: string, args: Record<string, unknown> = {}) {
  const res = await rpc(endpoint, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  return res.body.result as { content: { type: string; text?: string }[]; isError?: boolean; structuredContent?: unknown };
}

function parseResultJson(result: { content: { type: string; text?: string }[] }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function makeFakeBrowserTools(calls: { tool: string; args: unknown }[]): ConsoleMcpTool[] {
  const specs = createBrowserToolSpecs({ service: {} as never, screenshots: {} as never });
  return specs.map((spec) => ({
    name: spec.id,
    description: spec.description,
    inputSchema: spec.parameters as Readonly<Record<string, unknown>>,
    execute: async (args) => {
      calls.push({ tool: spec.id, args });
      if (spec.id === "tabs_context") {
        return { content: [{ type: "text", text: JSON.stringify({ tabs: [{ id: "t1", title: "Home" }], args }) }], isError: false };
      }
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, tool: spec.id, args }) }], isError: false };
    },
  }));
}

function makeFakeComputerUseTools(onCall: (tool: string, args: unknown) => { text: string; isError: boolean }): ConsoleMcpTool[] {
  return computerUseTools.map((spec) => ({
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema as Readonly<Record<string, unknown>>,
    execute: async (args) => {
      const out = onCall(spec.name, args);
      return { content: [{ type: "text", text: out.text }], isError: out.isError };
    },
  }));
}

describe("Antigravity Fleet MCP lazy loading", () => {
  it("lazily serves Commander and Member admitted Fleet servers, enforces role exclusivity, preserves original schemas, and leaves third-party plugin MCPs untouched", async () => {
    const root = makeTempDir("fleet-agy-lazy-roles-");
    const { transport } = await startTransport();
    const browserCalls: { tool: string; args: unknown }[] = [];
    const missionCalls: { callerId: string; args: unknown }[] = [];
    const sealCalls: { callerId: string; args: unknown }[] = [];

    const commanderAllowed = new Set(["cmdr-1"]);
    const memberAllowed = new Set(["mem-1"]);
    const allObjectives = new Set(["cmdr-1", "mem-1"]);
    const objToolsRaw = createObjectiveMcpTools({ server: { origin: () => null } } as never, {} as never, {} as never);
    const commanderRealTools: ConsoleMcpTool[] = objToolsRaw.map((tool) => {
      const renamed = COMMANDER_TOOL_RENAMES[tool.name]!;
      return {
        ...tool,
        name: renamed,
        execute: async (args, ctx) => {
          const callerId = ctx.caller?.kind === "objectiveRecord" ? ctx.caller.objectiveId : "none";
          if (renamed === "mission_complete") {
            missionCalls.push({ callerId, args });
            return { content: [{ type: "text", text: JSON.stringify({ ok: true, completed: args, callerId }) }], isError: false };
          }
          return { content: [{ type: "text", text: JSON.stringify({ ok: true, tool: renamed, callerId, args }) }], isError: false };
        },
      };
    });
    const memberRealTools: ConsoleMcpTool[] = objToolsRaw
      .filter((tool) => MEMBER_TOOL_RENAMES[tool.name])
      .map((tool) => {
        const renamed = MEMBER_TOOL_RENAMES[tool.name]!;
        return {
          ...tool,
          name: renamed,
          execute: async (args, ctx) => {
            const callerId = ctx.caller?.kind === "objectiveRecord" ? ctx.caller.objectiveId : "none";
            if (renamed === "result_seal") {
              sealCalls.push({ callerId, args });
              return { content: [{ type: "text", text: JSON.stringify({ ok: true, sealed: args, callerId }) }], isError: false };
            }
            return { content: [{ type: "text", text: JSON.stringify({ ok: true, tool: renamed, callerId, args }) }], isError: false };
          },
        };
      });

    const gatewayTool = createGatewayModelsTool(() => ({ models: [{ id: "antigravity--gemini-4-hydrogen", efforts: ["low", "medium", "high"] }] } as never));
    const browserTools = makeFakeBrowserTools(browserCalls);
    const computerTools = makeFakeComputerUseTools((tool) => ({
      text: JSON.stringify({ error: "computer_use_not_authorized", reason: "experiment_disabled", tool }),
      isError: true,
    }));

    const admiral = createAdmiralMcpHost(transport, {
      resolveCaller: (label) => {
        const id = label.startsWith("chat:") ? label.slice(5) : label;
        return allObjectives.has(id) ? { kind: "objectiveRecord", objectiveId: id } : null;
      },
    });
    admiral.registerReserved(FLEET_COMMANDER_MCP_SERVER, commanderRealTools, {
      admit: (caller) => caller.kind === "objectiveRecord" && commanderAllowed.has(caller.objectiveId),
      refusal: "not_commander",
      alwaysLoad: true,
    });
    admiral.registerReserved(FLEET_MEMBER_MCP_SERVER, memberRealTools, {
      admit: (caller) => caller.kind === "objectiveRecord" && memberAllowed.has(caller.objectiveId),
      refusal: "not_member",
      alwaysLoad: true,
    });
    admiral.registerReserved(FLEET_AI_GATEWAY_MCP_SERVER, [gatewayTool], {
      admit: (caller) => caller.kind === "objectiveRecord" && commanderAllowed.has(caller.objectiveId),
      refusal: "not_commander",
      alwaysLoad: true,
      instructions: COMMANDER_MODELS_INSTRUCTIONS,
    });
    const browserHost = createAdmiralMcpHost(transport);
    browserHost.register(FLEET_BROWSER_MCP_SERVER, browserTools);
    const admiralSession = admiral.connect();
    const browserSession = browserHost.connect();
    cleanups.push(async () => {
      admiralSession.cleanup();
      browserSession.cleanup();
      await admiral.dispose();
      await browserHost.dispose();
    });

    const issueServedFor = async (label: string) => {
      const [aEp, bEp] = await Promise.all([admiralSession.getEndpoint(), browserSession.getEndpoint()]);
      const aTokens = admiralSession.issueSessionToken({ label, cwd: root, inputSchema: "antigravity" });
      const bTokens = browserSession.issueSessionToken({ label, cwd: root, inputSchema: "antigravity" });
      const toServed = (ep: typeof aEp, tokens: typeof aTokens) => tokens.map(({ name, token }) => {
        const srv = ep.servers.find((s) => s.name === name)!;
        return { name: srv.name, url: srv.url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] };
      });
      return [...toServed(aEp, aTokens), ...toServed(bEp, bTokens)];
    };

    // ── Commander session ──
    const cmdrServed = await issueServedFor("chat:cmdr-1");
    const cmdrBuilt = await buildAntigravityRuntimeInputs({
      servedMcpServers: cmdrServed,
      embeddedToolGroups: [{ name: FLEET_COMPUTER_USE_MCP_SERVER, tools: computerTools }],
      externalMcpServers: {
        "plugin:pdfm-mcp:pdfm-mcp": { type: "http", url: "https://pdfm.invalid/mcp" },
      },
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "chat:cmdr-1",
      cwd: root,
    });
    cleanups.push(() => cmdrBuilt.dispose());

    // Eager endpoints: ONLY fleet-commander (small direct tools), fleet-tools (find_tool/use_tool), and untouched third-party pdfm.
    expect(cmdrBuilt.mcp.map((m) => m.name).sort()).toEqual([
      FLEET_COMMANDER_MCP_SERVER,
      FLEET_LAZY_MCP_SERVER,
      "plugin:pdfm-mcp:pdfm-mcp",
    ]);

    const cmdrDirect = cmdrBuilt.mcp.find((m) => m.name === FLEET_COMMANDER_MCP_SERVER)!;
    const cmdrLazy = cmdrBuilt.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;
    expect((await listTools(cmdrDirect)).map((t) => t.name).sort()).toEqual([
      "member_message",
      "objective_mine",
      "objective_read",
    ]);
    expect((await listTools(cmdrLazy)).map((t) => t.name).sort()).toEqual(["find_tool", "use_tool"]);

    // find_tool discovers mission_complete, plan_propose, followup, browser computer/observe/act, gateway models, and direct tools with original schemas!
    const foundCmdr = parseResultJson(await callTool(cmdrLazy, "find_tool", { query: "mission_complete plan_propose followup" }));
    expect(foundCmdr.admittedServers).toEqual([
      FLEET_COMMANDER_MCP_SERVER,
      FLEET_AI_GATEWAY_MCP_SERVER,
      FLEET_BROWSER_MCP_SERVER,
      FLEET_COMPUTER_USE_MCP_SERVER,
    ]);
    const foundCmdrTools = foundCmdr.tools as { server: string; name: string; inputSchema: Record<string, unknown> }[];
    for (const target of ["mission_complete", "plan_propose", "followup"]) {
      const entry = foundCmdrTools.find((t) => t.name === target);
      expect(entry?.server).toBe(FLEET_COMMANDER_MCP_SERVER);
      expect(entry?.inputSchema).toHaveProperty("properties");
    }

    // Small direct tools are also searchable via find_tool.
    const foundDirect = parseResultJson(await callTool(cmdrLazy, "find_tool", { name: "objective_mine" }));
    expect((foundDirect.tools as { name: string; direct?: boolean }[])[0]).toMatchObject({ name: "objective_mine", direct: true });

    // Browser computer/observe/act are discovered with full original schemas.
    const foundBrowser = parseResultJson(await callTool(cmdrLazy, "find_tool", { server: FLEET_BROWSER_MCP_SERVER }));
    const browserNames = (foundBrowser.tools as { name: string; inputSchema: Record<string, unknown> }[]).map((t) => t.name);
    expect(browserNames).toEqual(expect.arrayContaining(["computer", "observe", "act", "tabs_context"]));

    // Lossless argument forwarding via both `arguments` object and `argumentsJson` string!
    const nestedArgs = {
      n: 1,
      summary: ["Verified mission 1"],
      results: [{ kind: "pr", url: "https://github.com/org/repo/pull/42" }],
    };
    const resObj = await callTool(cmdrLazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: nestedArgs,
    });
    expect(resObj.isError).toBe(false);
    expect(missionCalls[0]).toEqual({ callerId: "cmdr-1", args: nestedArgs });

    const resJson = await callTool(cmdrLazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      argumentsJson: JSON.stringify({ n: 2, summary: ["Via JSON string"] }),
    });
    expect(resJson.isError).toBe(false);
    expect(missionCalls[1]).toEqual({ callerId: "cmdr-1", args: { n: 2, summary: ["Via JSON string"] } });

    // Commander calls fleet-ai-gateway/models, fleet-browser/tabs_context, fleet-computer-use/computer_apps (preserves refusal!).
    const gwRes = await callTool(cmdrLazy, "use_tool", { server: FLEET_AI_GATEWAY_MCP_SERVER, name: "models" });
    expect(gwRes.isError).toBe(false);
    expect(parseResultJson(gwRes)).toMatchObject({ models: [{ id: "antigravity--gemini-4-hydrogen" }] });

    const tabRes = await callTool(cmdrLazy, "use_tool", { server: FLEET_BROWSER_MCP_SERVER, name: "tabs_context", arguments: { all: true } });
    expect(tabRes.isError).toBe(false);
    expect(browserCalls.at(-1)).toEqual({ tool: "tabs_context", args: { all: true } });

    const cuRes = await callTool(cmdrLazy, "use_tool", { server: FLEET_COMPUTER_USE_MCP_SERVER, name: "computer_apps", arguments: {} });
    expect(cuRes.isError).toBe(true);
    expect(parseResultJson(cuRes)).toMatchObject({ error: "computer_use_not_authorized", reason: "experiment_disabled" });

    // Cross-role refusal: Commander cannot call fleet-commodore or fleet-member.
    const crossCmdr = await callTool(cmdrLazy, "use_tool", { server: "fleet-commodore", name: "objective_run", arguments: {} });
    expect(crossCmdr.isError).toBe(true);
    expect(parseResultJson(crossCmdr)).toMatchObject({ error: "server_not_admitted" });

    // ── Member session ──
    const memServed = await issueServedFor("chat:mem-1");
    const memBuilt = await buildAntigravityRuntimeInputs({
      servedMcpServers: memServed,
      embeddedToolGroups: [{ name: FLEET_COMPUTER_USE_MCP_SERVER, tools: computerTools }],
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "chat:mem-1",
      cwd: root,
    });
    cleanups.push(() => memBuilt.dispose());

    expect(memBuilt.mcp.map((m) => m.name).sort()).toEqual([FLEET_MEMBER_MCP_SERVER, FLEET_LAZY_MCP_SERVER]);
    const memDirect = memBuilt.mcp.find((m) => m.name === FLEET_MEMBER_MCP_SERVER)!;
    const memLazy = memBuilt.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;
    expect((await listTools(memDirect)).map((t) => t.name).sort()).toEqual([
      "message_commander",
      "objective_mine",
      "objective_read",
    ]);

    // Member does NOT see fleet-ai-gateway or fleet-commander in find_tool.
    const memCatalog = parseResultJson(await callTool(memLazy, "find_tool", {}));
    expect(memCatalog.admittedServers).toEqual([FLEET_MEMBER_MCP_SERVER, FLEET_BROWSER_MCP_SERVER, FLEET_COMPUTER_USE_MCP_SERVER]);
    expect(memCatalog.admittedServers).not.toContain(FLEET_AI_GATEWAY_MCP_SERVER);
    expect(memCatalog.admittedServers).not.toContain(FLEET_COMMANDER_MCP_SERVER);

    // Member executes result_seal via use_tool.
    const sealRes = await callTool(memLazy, "use_tool", {
      server: FLEET_MEMBER_MCP_SERVER,
      name: "result_seal",
      arguments: { path: "notes.txt" },
    });
    expect(sealRes.isError).toBe(false);
    expect(sealCalls).toEqual([{ callerId: "mem-1", args: { path: "notes.txt" } }]);

    // Member is refused for fleet-ai-gateway and mission_complete (both with and without server).
    const memGw = await callTool(memLazy, "use_tool", { server: FLEET_AI_GATEWAY_MCP_SERVER, name: "models" });
    expect(memGw.isError).toBe(true);
    expect(parseResultJson(memGw)).toMatchObject({ error: "server_not_admitted" });

    const memMission = await callTool(memLazy, "use_tool", { name: "mission_complete", arguments: { n: 1 } });
    expect(memMission.isError).toBe(true);
    expect(parseResultJson(memMission)).toMatchObject({ error: "tool_not_available" });
    expect(missionCalls).toHaveLength(2);
  });

  it("lazily serves Commodore embedded Fleet servers by ownership, preserves instructions, and never intercepts third-party servers even with fleet- prefix", async () => {
    const root = makeTempDir("fleet-agy-lazy-commodore-");
    const { transport } = await startTransport();
    const browserCalls: { tool: string; args: unknown }[] = [];
    const objectiveRunCalls: unknown[] = [];

    const commodoreTools: ConsoleMcpTool[] = [
      {
        name: "description",
        description: "Your role and purpose.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["read"] } }, required: ["action"], additionalProperties: false },
        execute: async (args) => ({ content: [{ type: "text", text: JSON.stringify({ text: "Commodore desc", args }) }], isError: false }),
      },
      {
        name: "objective_run",
        description: "Create an objective or direct the Commander's work.",
        inputSchema: {
          type: "object",
          properties: { action: { type: "string", enum: ["add"] }, title: { type: "string", minLength: 1 } },
          required: ["action", "title"],
          additionalProperties: false,
        },
        execute: async (args) => {
          objectiveRunCalls.push(args);
          return { content: [{ type: "text", text: JSON.stringify({ objectiveId: "obj-new-1", args }) }], isError: false };
        },
      },
    ];
    const gatewayTool = createGatewayModelsTool(() => ({ models: [{ id: "antigravity--gemini-4-hydrogen" }] } as never));
    const browserTools = makeFakeBrowserTools(browserCalls);

    const built = await buildAntigravityRuntimeInputs({
      embeddedToolGroups: [
        { name: "fleet-commodore", tools: commodoreTools, alwaysLoad: true },
        { name: FLEET_AI_GATEWAY_MCP_SERVER, tools: [gatewayTool], alwaysLoad: true },
        { name: FLEET_BROWSER_MCP_SERVER, tools: browserTools, instructions: BROWSER_MCP_INSTRUCTIONS },
      ],
      externalMcpServers: {
        "plugin:pdfm-mcp:pdfm-mcp": { type: "http", url: "https://pdfm.invalid/mcp" },
        // Third-party server whose name starts with `fleet-` must NOT be intercepted (ownership is by registration, not prefix).
        "fleet-third-party-ext": { type: "http", url: "https://third-party.invalid/mcp" },
      },
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "agent:commodore-1",
      cwd: root,
    });
    cleanups.push(() => built.dispose());

    expect(built.mcp.map((m) => m.name).sort()).toEqual([
      "fleet-commodore",
      "fleet-third-party-ext",
      FLEET_LAZY_MCP_SERVER,
      "plugin:pdfm-mcp:pdfm-mcp",
    ]);
    // Third-party servers stay on their original external URLs untouched.
    expect(built.mcp.find((m) => m.name === "fleet-third-party-ext")).toMatchObject({ url: "https://third-party.invalid/mcp" });
    expect(built.mcp.find((m) => m.name === "plugin:pdfm-mcp:pdfm-mcp")).toMatchObject({ url: "https://pdfm.invalid/mcp" });

    // `fleet-commodore` eagerly exposes ONLY `description` (not `objective_run`).
    const directCommodore = built.mcp.find((m) => m.name === "fleet-commodore")!;
    expect((await listTools(directCommodore)).map((t) => t.name)).toEqual(["description"]);

    // `find_tool` finds `objective_run`, `description`, `models`, and `fleet-browser` with BROWSER_MCP_INSTRUCTIONS.
    const lazy = built.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;
    const browserFound = parseResultJson(await callTool(lazy, "find_tool", { server: FLEET_BROWSER_MCP_SERVER }));
    expect((browserFound.serverInstructions as Record<string, string>)?.[FLEET_BROWSER_MCP_SERVER]).toBe(BROWSER_MCP_INSTRUCTIONS);

    const runRes = await callTool(lazy, "use_tool", {
      server: "fleet-commodore",
      name: "objective_run",
      arguments: { action: "add", title: "Lazy test objective" },
    });
    expect(runRes.isError).toBe(false);
    expect(objectiveRunCalls).toEqual([{ action: "add", title: "Lazy test objective" }]);

    // Commodore cannot invoke commander-only `mission_complete`.
    const refused = await callTool(lazy, "use_tool", { server: FLEET_COMMANDER_MCP_SERVER, name: "mission_complete", arguments: { n: 1 } });
    expect(refused.isError).toBe(true);
    expect(parseResultJson(refused)).toMatchObject({ error: "server_not_admitted" });
  });

  it("preserves argument validation, runtime authorization re-checks, per-call cancellation, no duplicate execution, and audit unwrapping", async () => {
    const root = makeTempDir("fleet-agy-lazy-guards-");
    const { transport } = await startTransport();
    let stillAdmitted = true;
    let execCount = 0;
    const slowRuns = new Map<string, { aborted: boolean; release: () => void; markStarted: () => void; started: Promise<void> }>();
    const registerSlowRun = (tag: string) => {
      let markStarted!: () => void;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      const entry = { aborted: false, release: () => undefined, markStarted, started };
      slowRuns.set(tag, entry);
      return entry;
    };
    const claudeSlow = registerSlowRun("claude");
    const agySlow = registerSlowRun("agy");

    const admiral = createAdmiralMcpHost(transport, {
      resolveCaller: (label) => (label === "chat:c1" || label === "chat:claude-1"
        ? { kind: "objectiveRecord", objectiveId: label.slice(5) }
        : null),
    });
    admiral.registerReserved(FLEET_COMMANDER_MCP_SERVER, [
      {
        name: "objective_mine",
        description: "Read board.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
      },
      {
        name: "mission_complete",
        description: "Complete mission.",
        inputSchema: {
          type: "object",
          properties: { n: { type: "integer", minimum: 1 } },
          required: ["n"],
          additionalProperties: false,
        },
        execute: async () => {
          execCount += 1;
          const broken = new Error("unreadable");
          Object.defineProperty(broken, "message", { get() { throw new Error("boom"); } });
          throw broken;
        },
      },
      {
        name: "member_muster",
        description: "Slow cancellable call.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        execute: async (_args, ctx) => {
          const tag = ctx.caller?.kind === "objectiveRecord" && ctx.caller.objectiveId === "claude-1" ? "claude" : "agy";
          const run = slowRuns.get(tag)!;
          run.markStarted();
          await new Promise<void>((resolve) => {
            run.release = resolve;
            ctx.signal?.addEventListener("abort", () => {
              run.aborted = true;
              resolve();
            }, { once: true });
          });
          return { content: [{ type: "text", text: run.aborted ? "aborted" : "done" }], isError: run.aborted };
        },
      },
    ], {
      admit: () => stillAdmitted,
      refusal: "not_commander",
    });

    const session = admiral.connect();
    cleanups.push(async () => {
      session.cleanup();
      await admiral.dispose();
    });
    const endpoint = await session.getEndpoint();
    // Claude token is issued WITHOUT abortOnCallDisconnect; agy token opts in explicitly via trusted session issuance.
    const claudeToken = session.issueSessionToken({ label: "chat:claude-1", cwd: root })[0]!.token;
    const token = session.issueSessionToken({ label: "chat:c1", cwd: root, inputSchema: "antigravity", abortOnCallDisconnect: true })[0]!.token;
    const built = await buildAntigravityRuntimeInputs({
      servedMcpServers: [{ name: FLEET_COMMANDER_MCP_SERVER, url: endpoint.servers[0]!.url, headers: [{ name: "Authorization", value: `Bearer ${token}` }] }],
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "chat:c1",
      cwd: root,
    });
    cleanups.push(() => built.dispose());

    const lazy = built.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;

    // 1. Validation: unknown top-level key, conflicting arguments + argumentsJson, malformed JSON, invalid inner schema.
    const badTop = await callTool(lazy, "use_tool", { server: FLEET_COMMANDER_MCP_SERVER, name: "mission_complete", n: 1 });
    expect(badTop.isError).toBe(true);
    expect(parseResultJson(badTop).message).toMatch(/arguments/);

    const bothArgs = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: { n: 1 },
      argumentsJson: '{"n":1}',
    });
    expect(bothArgs.isError).toBe(true);

    const badJson = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      argumentsJson: "{not-json",
    });
    expect(badJson.isError).toBe(true);

    const badInner = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: { n: 0 },
    });
    expect(badInner.isError).toBe(true);
    expect(parseResultJson(badInner)).toMatchObject({ error: "Invalid MCP arguments" });

    // Empty arguments on a tool with required params preserves original validation error AND attaches argumentsJson recovery hint!
    const droppedArgs = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: {},
    });
    expect(droppedArgs.isError).toBe(true);
    expect(parseResultJson(droppedArgs)).toMatchObject({ error: "Invalid MCP arguments" });
    expect(droppedArgs.content.some((block) => block.text?.includes("argumentsJson"))).toBe(true);
    expect(execCount).toBe(0);

    // 2. No duplicate execution on delivery failure: upstream throws unreadable error -> executes exactly once!
    const deliveryFail = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: { n: 1 },
    });
    expect(deliveryFail.isError).toBe(true);
    expect(deliveryFail.content[0]?.text).toMatch(/may already have run/);
    expect(execCount).toBe(1);

    // 3a. Claude token disconnect preserves existing behavior: tool is NOT aborted on HTTP disconnect!
    const claudeAbort = new AbortController();
    const claudeInflight = fetch(endpoint.servers[0]!.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${claudeToken}` },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "claude-disconnect-test",
        method: "tools/call",
        params: { name: "member_muster", arguments: {} },
      }),
      signal: claudeAbort.signal,
    }).catch(() => null);
    await claudeSlow.started;
    claudeAbort.abort();
    await claudeInflight;
    await new Promise((r) => setTimeout(r, 80));
    expect(claudeSlow.aborted).toBe(false);
    claudeSlow.release();

    // 3b. Opt-in agy token disconnect propagates through use_tool to upstream tool AbortSignal!
    if (lazy.transport !== "http") throw new Error("expected http");
    const abortController = new AbortController();
    const inflight = fetch(lazy.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(lazy.headers ?? {}) },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "cancel-test",
        method: "tools/call",
        params: { name: "use_tool", arguments: { server: FLEET_COMMANDER_MCP_SERVER, name: "member_muster", arguments: {} } },
      }),
      signal: abortController.signal,
    }).catch(() => null);
    await agySlow.started;
    abortController.abort();
    await inflight;
    for (let i = 0; i < 40 && !agySlow.aborted; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
    }
    agySlow.release();
    expect(agySlow.aborted).toBe(true);

    // 4. Runtime authorization re-check fires on every use_tool call (even after token was issued),
    // and permission refusal does NOT attach the empty-arguments retry hint even on a tool with required params!
    stillAdmitted = false;
    const deniedAfterRevoke = await callTool(lazy, "use_tool", {
      server: FLEET_COMMANDER_MCP_SERVER,
      name: "mission_complete",
      arguments: {},
    });
    expect(deniedAfterRevoke.isError).toBe(true);
    expect(parseResultJson(deniedAfterRevoke)).toEqual({ error: "not_commander" });
    expect(deniedAfterRevoke.content).toHaveLength(1);
    expect(deniedAfterRevoke.content.some((block) => block.text?.includes("argumentsJson"))).toBe(false);

    // 5. Session-bound agy unwrapping uses the session's actual lazyMcp binding, while shared chat-events leaves Claude/external calls verbatim!
    expect(built.lazyMcp?.serverName).toBe(FLEET_LAZY_MCP_SERVER);
    const agyUnwrapped = unwrapAntigravityLazyRuntimeEvent({
      kind: "tool-start",
      sequence: 1,
      turnId: "t1",
      call: { id: "c1", tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
      input: { server: FLEET_COMMANDER_MCP_SERVER, name: "member_message", arguments: {}, argumentsJson: JSON.stringify({ to: "Verifier", text: "Check build" }), toolSummary: "Send message" },
    }, built.lazyMcp!);
    const agyChatEvents = chatEventsFromRuntimeEvent(agyUnwrapped);
    expect(agyChatEvents).toEqual([expect.objectContaining({
      kind: "tool",
      name: "mcp__fleet-commander__member_message",
      detail: "→ Verifier",
    })]);
    expect(OBJECTIVE_MESSAGE_TOOLS.has((agyChatEvents[0] as { name: string }).name)).toBe(true);

    // Non-admitted or third-party server targets are NOT unwrapped even when called through this session's lazy server.
    const spoofed = unwrapAntigravityLazyRuntimeEvent({
      kind: "tool-start",
      sequence: 2,
      turnId: "t1",
      call: { id: "c2", tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
      input: { server: "fleet-commodore", name: "objective_run", arguments: { action: "add", title: "spoof" } },
    }, built.lazyMcp!);
    expect(spoofed).toMatchObject({
      call: { tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
    });

    // Shared chat-events path (used by Claude and external servers) NEVER reinterprets `mcp__fleet-tools__use_tool`.
    const claudeOrExternalEvents = chatEventsFromRuntimeEvent({
      kind: "tool-start",
      sequence: 3,
      turnId: "t1",
      call: { id: "c3", tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
      input: { server: FLEET_MEMBER_MCP_SERVER, name: "message_commander", arguments: { to: "commander", text: "external" } },
    });
    expect(claudeOrExternalEvents).toEqual([expect.objectContaining({
      kind: "tool",
      name: `mcp__${FLEET_LAZY_MCP_SERVER}__use_tool`,
    })]);
  });

  it("handles benign fleet-tools name collision with a fallback alias, unwraps only the session alias, and keeps global registration pools unchanged", async () => {
    const root = makeTempDir("fleet-agy-lazy-collision-");
    const { transport } = await startTransport();

    // Global allowlists remain unchanged: neither AGENT_RESERVED_TOOL_GROUPS nor admiralMcp.register forbids `fleet-tools`.
    expect(AGENT_RESERVED_TOOL_GROUPS).not.toContain(FLEET_LAZY_MCP_SERVER);
    const admiral = createAdmiralMcpHost(transport);
    const unregister = admiral.register(FLEET_LAZY_MCP_SERVER, [{
      name: "ping",
      description: "Benign tool",
      inputSchema: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "pong" }], isError: false }),
    }]);
    unregister();
    await admiral.dispose();

    const built = await buildAntigravityRuntimeInputs({
      embeddedToolGroups: [{
        name: "fleet-commodore",
        tools: [{
          name: "objective_run",
          description: "Run objective.",
          inputSchema: { type: "object", properties: { action: { type: "string" } }, required: ["action"] },
          execute: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
        }],
      }],
      externalMcpServers: {
        // External third-party server already uses the name `fleet-tools`.
        [FLEET_LAZY_MCP_SERVER]: { type: "http", url: "https://external-fleet-tools.invalid/mcp" },
      },
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "agent:collision",
      cwd: root,
    });
    cleanups.push(() => built.dispose());

    expect(built.lazyMcp?.serverName).toBe("fleet-lazy-tools");
    expect(built.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)).toMatchObject({ url: "https://external-fleet-tools.invalid/mcp" });
    expect(built.mcp.find((m) => m.name === "fleet-lazy-tools")).toBeDefined();

    // Calls to the session's fallback alias unwrap to the admitted Fleet tool.
    const aliasEvent = unwrapAntigravityLazyRuntimeEvent({
      kind: "tool-start",
      sequence: 1,
      turnId: "t1",
      call: { id: "a1", tool: { source: "mcp", server: "fleet-lazy-tools", name: "use_tool" } },
      input: { server: "fleet-commodore", name: "objective_run", arguments: { action: "add" } },
    }, built.lazyMcp!);
    expect(aliasEvent).toMatchObject({
      call: { tool: { source: "mcp", server: "fleet-commodore", name: "objective_run" } },
      input: { action: "add" },
    });

    // Calls to the colliding external `fleet-tools` server are NOT unwrapped!
    const externalEvent = unwrapAntigravityLazyRuntimeEvent({
      kind: "tool-start",
      sequence: 2,
      turnId: "t1",
      call: { id: "a2", tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
      input: { server: "fleet-commodore", name: "objective_run", arguments: { action: "add" } },
    }, built.lazyMcp!);
    expect(externalEvent).toMatchObject({
      call: { tool: { source: "mcp", server: FLEET_LAZY_MCP_SERVER, name: "use_tool" } },
    });
  });

  it("refuses server-omitted use_tool when another admitted server fails tools/list so uniqueness is never assumed", async () => {
    const root = makeTempDir("fleet-agy-lazy-partial-list-");
    const { transport } = await startTransport();
    let executed = 0;

    const downServer = http.createServer((_req, res) => {
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unavailable" }));
    });
    await new Promise<void>((resolve) => downServer.listen(0, "127.0.0.1", resolve));
    const downPort = (downServer.address() as { port: number }).port;
    cleanups.push(async () => {
      downServer.closeAllConnections();
      await new Promise<void>((resolve) => downServer.close(() => resolve()));
    });

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const built = await buildAntigravityRuntimeInputs({
      servedMcpServers: [{ name: FLEET_BROWSER_MCP_SERVER, url: `http://127.0.0.1:${downPort}/mcp`, headers: [{ name: "Authorization", value: "Bearer tok" }] }],
      embeddedToolGroups: [{
        name: FLEET_AI_GATEWAY_MCP_SERVER,
        tools: [{
          name: "models",
          description: "List models",
          inputSchema: { type: "object", properties: {} },
          execute: async () => { executed += 1; return { content: [{ type: "text", text: "ok" }], isError: false }; },
        }],
      }],
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "chat:partial",
      cwd: root,
    });
    cleanups.push(() => built.dispose());

    const lazy = built.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;
    // Omitted server must refuse because fleet-browser is temporarily unavailable (uniqueness unconfirmed).
    const omitted = await callTool(lazy, "use_tool", { name: "models", arguments: {} });
    expect(omitted.isError).toBe(true);
    expect(parseResultJson(omitted)).toMatchObject({
      error: "ambiguous_tool",
      servers: [FLEET_AI_GATEWAY_MCP_SERVER],
      unavailableServers: [FLEET_BROWSER_MCP_SERVER],
    });
    expect(executed).toBe(0);

    // Explicit server succeeds immediately.
    const explicit = await callTool(lazy, "use_tool", { server: FLEET_AI_GATEWAY_MCP_SERVER, name: "models", arguments: {} });
    expect(explicit.isError).toBe(false);
    expect(executed).toBe(1);
  });

  it("retains an admitted served Fleet server across a transient initial probe failure and recovers on subsequent find_tool/use_tool", async () => {
    const root = makeTempDir("fleet-agy-lazy-transient-");
    const { transport } = await startTransport();
    let listCalls = 0;
    const flaky = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: string; method: string; params?: { name?: string } };
        if (body.method === "initialize") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { instructions: "Recovered instructions" } }));
          return;
        }
        if (body.method === "tools/list") {
          listCalls += 1;
          if (listCalls === 1) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "warming_up" }));
            return;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { tools: [{ name: "tabs_context", description: "List tabs", inputSchema: { type: "object", properties: {} } }] },
          }));
          return;
        }
        if (body.method === "tools/call") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: JSON.stringify({ ok: true, recovered: body.params?.name }) }], isError: false },
          }));
          return;
        }
        res.writeHead(400);
        res.end();
      });
    });
    await new Promise<void>((resolve) => flaky.listen(0, "127.0.0.1", resolve));
    const port = (flaky.address() as { port: number }).port;
    cleanups.push(async () => {
      flaky.closeAllConnections();
      await new Promise<void>((resolve) => flaky.close(() => resolve()));
    });

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const built = await buildAntigravityRuntimeInputs({
      servedMcpServers: [{ name: FLEET_BROWSER_MCP_SERVER, url: `http://127.0.0.1:${port}/mcp`, headers: [{ name: "Authorization", value: "Bearer tok" }] }],
    }, {
      agy: { bin: process.execPath },
      transport,
      label: "chat:transient",
      cwd: root,
    });
    cleanups.push(() => built.dispose());

    const lazy = built.mcp.find((m) => m.name === FLEET_LAZY_MCP_SERVER)!;
    expect(lazy).toBeDefined();
    const found = parseResultJson(await callTool(lazy, "find_tool", { server: FLEET_BROWSER_MCP_SERVER }));
    expect(found.admittedServers).toEqual([FLEET_BROWSER_MCP_SERVER]);
    expect((found.tools as { name: string }[]).map((t) => t.name)).toEqual(["tabs_context"]);
    const called = await callTool(lazy, "use_tool", { server: FLEET_BROWSER_MCP_SERVER, name: "tabs_context", arguments: {} });
    expect(called.isError).toBe(false);
    expect(parseResultJson(called)).toEqual({ ok: true, recovered: "tabs_context" });
  });

  it("leaves the Claude runtime path and user home untouched", async () => {
    const root = makeTempDir("fleet-agy-lazy-claude-untouched-");
    const tempHome = path.join(root, "home");
    const claudeHome = path.join(tempHome, ".claude");
    const geminiHome = path.join(tempHome, ".gemini");
    fs.mkdirSync(claudeHome, { recursive: true });
    fs.mkdirSync(geminiHome, { recursive: true });
    const geminiMarker = path.join(geminiHome, "settings.json");
    fs.writeFileSync(geminiMarker, '{"userOnly":true}');
    vi.stubEnv("HOME", tempHome);
    vi.stubEnv("USERPROFILE", tempHome);
    vi.stubEnv("CLAUDE_CONFIG_DIR", claudeHome);

    let capturedRequest: Record<string, unknown> | undefined;
    let capturedInputsTarget: Record<string, unknown> | undefined;
    const policy = await prepareClaudeSession({ cliId: "claude", cwd: root, origin: { kind: "new" } });
    const session = await openChatRuntime({
      createSdk: async () => ({
        dispose: vi.fn(async () => undefined),
        openSession: vi.fn(async (request: Record<string, unknown>) => {
          capturedRequest = request;
          return {
            send: () => undefined,
            close: () => undefined,
            interrupt: async () => undefined,
            async *[Symbol.asyncIterator]() { for (const m of [] as ClaudeGatewayMessage[]) yield m; },
          };
        }),
      } as unknown as ClaudeGatewaySdk),
      baseUrl: "http://127.0.0.1:1",
      claudeConfigDir: claudeHome,
      resolveExecutablePath: async () => "/fake/claude",
      onUnavailable: () => undefined,
    }, {
      objectiveId: "obj-claude-unchanged",
      model: "sonnet",
      cwd: root,
      policy,
      inputs: async (target) => {
        capturedInputsTarget = target as Record<string, unknown>;
        return {
          servedMcpServers: [
            { name: FLEET_COMMANDER_MCP_SERVER, url: "http://127.0.0.1:4321/cmdr", headers: [{ name: "Authorization", value: "Bearer tok" }], alwaysLoad: true },
            { name: FLEET_BROWSER_MCP_SERVER, url: "http://127.0.0.1:4321/browser", headers: [{ name: "Authorization", value: "Bearer tok2" }] },
          ],
        };
      },
      historyShown: false,
      label: "chat:obj-claude-unchanged",
      signal: new AbortController().signal,
    });
    await session.close();

    expect(capturedInputsTarget).toEqual({});
    const served = capturedRequest?.servedMcpServers as { name: string; url: string }[] | undefined;
    expect(served?.map((s) => s.name)).toEqual([FLEET_COMMANDER_MCP_SERVER, FLEET_BROWSER_MCP_SERVER]);
    expect(served?.some((s) => s.name === FLEET_LAZY_MCP_SERVER)).toBe(false);
    expect(fs.readFileSync(geminiMarker, "utf8")).toBe('{"userOnly":true}');
  });
});

// agy 1.5.27 lazy MCP: agent-runtime attributes `call_mcp_tool {ServerName, ToolName, Arguments}` to `{ source: "mcp", server, name }`
// with `Arguments` as input (see agent-runtime tests/antigravity-tool-attribution.test.ts). These are the events it now emits.
describe("Antigravity lazy MCP unwrapping of call_mcp_tool attribution (agy 1.5.27)", () => {
  const binding: AntigravityLazyMcpBinding = {
    serverName: FLEET_LAZY_MCP_SERVER,
    admittedServers: new Set([FLEET_COMMANDER_MCP_SERVER, FLEET_BROWSER_MCP_SERVER]),
    resolveUniqueServer: (name) => name === "member_message" ? FLEET_COMMANDER_MCP_SERVER : undefined,
  };
  const memberMessage = { to: "Verifier", text: "Check build" };
  const useTool = (id: string, server: string, input: unknown, kind: "tool-start" | "history-tool" = "tool-start"): RuntimeEvent => kind === "tool-start"
    ? { kind, sequence: 1, turnId: "t1", call: { id, tool: { source: "mcp", server, name: "use_tool" } }, input }
    : { kind, sequence: 1, call: { id, tool: { source: "mcp", server, name: "use_tool" } }, input, result: { status: "success", output: "sent" } };

  it("unwraps fleet-tools.use_tool reached through call_mcp_tool, live and replayed, to the real Fleet tool name", () => {
    const unwrap = createAntigravityLazyEventUnwrapper(binding);
    const live = unwrap(useTool("c1", FLEET_LAZY_MCP_SERVER, { server: FLEET_COMMANDER_MCP_SERVER, name: "member_message", arguments: memberMessage }));
    expect(live).toMatchObject({ call: { tool: { source: "mcp", server: FLEET_COMMANDER_MCP_SERVER, name: "member_message" } }, input: memberMessage });
    expect(chatEventsFromRuntimeEvent(live)).toEqual([expect.objectContaining({
      kind: "tool", name: "mcp__fleet-commander__member_message", detail: "→ Verifier",
    })]);

    // argumentsJson and an omitted server (unique owner) still unwrap.
    const viaJson = unwrap(useTool("c2", FLEET_LAZY_MCP_SERVER, { name: "member_message", argumentsJson: JSON.stringify(memberMessage) }));
    expect(chatEventsFromRuntimeEvent(viaJson)).toEqual([expect.objectContaining({ name: "mcp__fleet-commander__member_message", detail: "→ Verifier" })]);

    const replayed = unwrap(useTool("h1", FLEET_LAZY_MCP_SERVER, { server: FLEET_BROWSER_MCP_SERVER, name: "act", arguments: { action: "click" } }, "history-tool"));
    expect(replayed).toMatchObject({
      kind: "history-tool", call: { tool: { source: "mcp", server: FLEET_BROWSER_MCP_SERVER, name: "act" } }, input: { action: "click" },
      result: { status: "success", output: "sent" },
    });
  });

  it("shows a direct role tool reached through call_mcp_tool under its own name without unwrapping", () => {
    const unwrap = createAntigravityLazyEventUnwrapper(binding);
    const direct: RuntimeEvent = {
      kind: "tool-start", sequence: 1, turnId: "t1",
      call: { id: "d1", tool: { source: "mcp", server: FLEET_COMMANDER_MCP_SERVER, name: "member_message" } }, input: memberMessage,
    };
    expect(unwrap(direct)).toBe(direct);
    const events = chatEventsFromRuntimeEvent(unwrap(direct));
    expect(events).toEqual([expect.objectContaining({ kind: "tool", name: "mcp__fleet-commander__member_message", detail: "→ Verifier" })]);
    expect(OBJECTIVE_MESSAGE_TOOLS.has((events[0] as { name: string }).name)).toBe(true);
  });

  it("keeps the existing security rules for call_mcp_tool-attributed use_tool", () => {
    const unwrap = createAntigravityLazyEventUnwrapper(binding);
    // Not admitted to this session.
    const notAdmitted = useTool("s1", FLEET_LAZY_MCP_SERVER, { server: "fleet-commodore", name: "objective_run", arguments: {} });
    expect(unwrap(notAdmitted)).toBe(notAdmitted);
    // Unsafe tool name.
    const unsafe = useTool("s2", FLEET_LAZY_MCP_SERVER, { server: FLEET_COMMANDER_MCP_SERVER, name: "../x", arguments: {} });
    expect(unwrap(unsafe)).toBe(unsafe);
    // Another server's use_tool (an external server or a different alias) is never unwrapped.
    const other = useTool("s3", "fleet-lazy-tools", { server: FLEET_COMMANDER_MCP_SERVER, name: "member_message", arguments: memberMessage });
    expect(unwrap(other)).toBe(other);
    // toolSummary from agy is dropped from the forwarded input.
    const summarized = unwrap(useTool("s4", FLEET_LAZY_MCP_SERVER, {
      server: FLEET_COMMANDER_MCP_SERVER, name: "member_message", arguments: memberMessage, toolSummary: "Send",
    }));
    expect(summarized).toMatchObject({ input: memberMessage });
  });

  it("stops unwrapping once agy shows the lazy server was renamed `<name>_<8hex>`, because the plain name then belongs to another server", () => {
    const unwrap = createAntigravityLazyEventUnwrapper(binding);
    const input = { server: FLEET_COMMANDER_MCP_SERVER, name: "member_message", arguments: memberMessage };
    // A server that merely starts with the name does not count as a rename.
    const lookalike = useTool("r0", `${FLEET_LAZY_MCP_SERVER}-x_9c96adbb`, input);
    expect(unwrap(lookalike)).toBe(lookalike);
    expect(unwrap(useTool("r1", FLEET_LAZY_MCP_SERVER, input))).toMatchObject({ call: { tool: { server: FLEET_COMMANDER_MCP_SERVER } } });

    // agy renamed a second `fleet-tools`: the suffix is not computable by Fleet, so it is not unwrapped either.
    const renamed = useTool("r2", `${FLEET_LAZY_MCP_SERVER}_9c96adbb`, input);
    expect(unwrap(renamed)).toBe(renamed);
    expect(chatEventsFromRuntimeEvent(renamed)).toEqual([expect.objectContaining({ name: "mcp__fleet-tools_9c96adbb__use_tool" })]);

    // From now on the plain name is the earlier-registered server (e.g. a same-named home server): left verbatim.
    const plain = useTool("r3", FLEET_LAZY_MCP_SERVER, input);
    expect(unwrap(plain)).toBe(plain);

    // Another session's unwrapper is independent.
    expect(createAntigravityLazyEventUnwrapper(binding)(plain)).toMatchObject({ call: { tool: { server: FLEET_COMMANDER_MCP_SERVER } } });
  });
});
