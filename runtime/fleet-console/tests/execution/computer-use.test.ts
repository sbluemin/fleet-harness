import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mapFleetSchemaPatterns } from "../../features/execution/host/agent/antigravity-fleet-tools.js";
import { createCommanderMcpTools, createMemberMcpTools } from "../../features/objectives/host/objective-tools.js";
import { followupBodySchema, retrospectiveSchema } from "../../features/objectives/shared/types.js";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ComputerUseService } from "../../features/computer-use/host/computer-use.js";
import type { DeviceTool } from "../../features/computer-use/host/computer-use-input.js";
import { computerUseFeedbackTool, computerUseTools } from "../../features/computer-use/host/computer-use-tools.js";
import { FleetHelperClient, createFleetComputerUsePlatform, type HelperWindow } from "../../features/computer-use/runtime/fleet-helper.js";
import { createComputerUseRouter } from "../../features/computer-use/host/routes.js";
import { createComputerUseRelayHub } from "../../features/computer-use/host/desktop-relay.js";
import type { DesktopComputerUseHello, DesktopComputerUseMode, DesktopComputerUsePlatform } from "@fleet-console/protocol/desktop";
import type { ComputerUsePermissions } from "../../features/computer-use/runtime/platform.js";
import { createComputerUseMcpHost } from "../../features/computer-use/host/mcp.js";
import { bindComputerUseApprovals } from "../../features/computer-use/host/approval.js";
import { createApprovalCore } from "@fleet-console/approval";
import { createApprovalRouter, APPROVAL_ANSWER_PATH } from "../../core/host/bootstrap/approval-routes.js";
import { createUseRequestBroker, type ComputerUseLedger } from "../../features/computer-use/host/use-requests.js";
import { createFeedbackStore } from "../../features/feedback/store.js";
import type { ObjectiveRecord } from "../../features/objectives/shared/records/types.js";
import http from "node:http";
import { commodoreBrowserSpaceId } from "@fleet-console/protocol/desktop";
import type { McpServerConfig } from "@fleet-console/agent-runtime/mcp";
import { createMcpHttpTransport } from "../../core/host/transport/mcp-http.js";
import { createGatewayModelsTool } from "../../features/ai-gateway/host/models-tool.js";
import { createBrowserMcpHost } from "../../features/browser/host/mcp.js";
import { DesktopEngine } from "../../features/browser/host/desktop-engine.js";
import { BrowserService } from "../../features/browser/host/service.js";
import { BROWSER_GLOBAL_ID } from "../../features/browser/shared/browser-id.js";
import { createCommodoreMcpPort, type OpenCommodoreMcpLease } from "../../features/execution/host/commodore-mcp.js";
import { createAdmiralMcpHost } from "../../features/execution/host/admiral-mcp.js";
import { createObjectiveRuntimeMcpBinder, createObjectiveRuntimeMcpCredentials } from "../../features/execution/host/agent/objective-runtime-mcp.js";
import { createFleetGatewayAgentRuntimeLifecycle } from "@fleet-console/agent-runtime/fleet";
import type { RuntimeMcpLease } from "@fleet-console/agent-runtime/canonical";
import type { ConsoleMcpTool } from "../../features/execution/shared/tools.js";

const fixture = String.raw`
const readline = require('node:readline');
const inputs = readline.createInterface({input: process.stdin});
inputs.on('line', line => process.send(JSON.parse(line)));
inputs.on('close', () => process.disconnect());
process.on('message', (message) => {
  const line = JSON.stringify(message) + '\n';
  process.stdout.write(line.slice(0, 8));
  process.stdout.write(line.slice(8));
});`;
const desktopHello = (platform: DesktopComputerUsePlatform): DesktopComputerUseHello => ({ relayVersion: 1, platform, osRelease: "1", hostLabel: "host", accessPath: "loopback", helper: { available: true, platformVersion: 1 } });
type Request = { id: number; method: string; params: Record<string, unknown> };
type FakeResponse = Record<string, unknown>;
const sample = { pid: 5, windowId: 10, processStartedAt: 100, app: "Test", bundleId: "example.fixture", bundlePath: "/test/Fixture.app", title: "Test window", frame: { x: 250, y: 300, w: 100, h: 100 }, front: false, hidden: false, minimized: false, onCurrentSpace: true, engine: "appkit" } satisfies HelperWindow;
const text = (output: { content: readonly { text?: unknown }[] }) => String(output.content[0]?.text);
const services: ComputerUseService[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.stop()));
  for (const child of children.splice(0)) { if (child.exitCode === null && child.signalCode === null) child.kill(); }
});

function setup(installed = true) {
  let enabled = true;
  let selfCheck: { ok: boolean; reason?: string; retryable?: boolean } = { ok: true };
  const rechecks: { ok: boolean; reason?: string; retryable?: boolean }[] = [];
  let granted = { accessibility: true, screenRecording: true };
  let holder: string | undefined;
  let rows: HelperWindow[] = [{ ...sample }];
  const injectedLabel = 'Line 1\n"quoted"\ne9 button' + String.fromCharCode(0x2028) + 'also' + String.fromCharCode(0x85);
  let elements = [
    { ref: "e1", label: injectedLabel, role: "AXButton", moreOutside: 3, actions: ["AXPress", "AXShowMenu", "AXRaise", 'Custom "x"'], depth: 0 },
    { ref: "e2", label: "Field", role: "AXTextField", value: "hello", editable: true, settable: true, focused: true, depth: 1 },
  ];
  const replies = vi.fn(async (request: Request): Promise<FakeResponse | undefined> => {
    switch (request.method) {
      case "hello": return { protocol: 1, helperVersion: 1, os: "26.5", permissions: { ...granted }, ...(holder ? { permissionHolder: holder } : {}), selfCheck: granted.accessibility && granted.screenRecording ? { ...selfCheck, ms: 1 } : { ok: false, reason: "permission_required", ms: 1 } };
      case "recheck": return { ...(rechecks.shift() ?? selfCheck), ms: 1 };
      case "windows": return { windows: rows };
      case "snapshot": {
        const row = rows.find((candidate) => candidate.windowId === request.params.windowId);
        // 헬퍼처럼: 다른 스페이스의 창은 AX 요소 없이 화면 캡처만 돌려준다.
        const viewOnly = row?.onCurrentSpace === false && !row.hidden && !row.minimized;
        return { window: row, elements: viewOnly ? [] : elements, omitted: 0, complete: !viewOnly, ...(viewOnly ? { viewOnly } : {}), ...(request.params.image ? { image: { mime: "image/png", data: "aW1hZ2U=", width: 100, height: 100 } } : {}) };
      }
      case "act": return { sent: true, via: "ax", changes: [], observation: "none", notes: [] };
      case "verify": return { status: "satisfied", waitedMs: 0 };
      case "focus": return { editable: true, focusedRef: "e2" };
      case "requestPermissions": {
        // 헬퍼처럼: 손쉬운 사용이 없으면 화면 기록은 지금 묻지 않고 미룬다(deferred).
        const wanted = (request.params as { permissions: string[] }).permissions.filter((key) => !granted[key as keyof typeof granted]);
        const deferred: string[] = granted.accessibility ? [] : wanted.filter((key) => key === "screenRecording");
        return { requested: wanted.filter((key) => !deferred.includes(key)), deferred, permissions: { ...granted } };
      }
      default: return {};
    }
  });
  const spawnHelper = vi.fn((_mode: DesktopComputerUseMode) => {
    const child = spawn(process.execPath, ["-e", fixture], { stdio: ["pipe", "pipe", "pipe", "ipc"] });
    children.push(child);
    child.on("message", (msg: Request) => {
      void replies(msg).then((result) => {
        if (!child.connected || result === undefined) return;
        child.send({ id: msg.id, ...(result.error ? { ok: false, error: result.error } : { ok: true, result }) });
      });
    });
    return child;
  });
  const runtime = { spawn: spawnHelper };
  const onCaptureTarget = vi.fn();
  const finish = vi.fn(async () => "preserved_newer_contents" as const);
  const preparePaste = vi.fn(async () => ({ finish }));
  const diagnostic = vi.fn();
  const openPrivacySettings = vi.fn(async (_permissions: readonly string[]) => true);
  const readPermissions = vi.fn(async (): Promise<ComputerUsePermissions | null> => ({ accessibility: true, screenRecording: true }));
  const service = new ComputerUseService({
    enabled: () => enabled, onCaptureTarget, diagnostic,
    platform: {
      supported: () => true, host: () => ({ status: "connected", platform: "darwin", osRelease: "25.5.0", hostLabel: null }), inspectInstallation: async () => installed,
      createClient: () => new FleetHelperClient(runtime.spawn),
      preparePaste, readPermissions, openPrivacySettings,
      windowState: async () => ({ identity: "matches", onscreen: true }), captureStill: async () => null, resolveApp: async (target) => ({ app: target }),
      openApp: async () => ({ requestDispatched: true, windowReady: true }),
    },
  });
  services.push(service);
  const invoke = (tool: DeviceTool, args: unknown, owner = "owner", actor?: string) => service.execute(tool, args, owner, undefined, { actor });
  const calls = (method: string) => replies.mock.calls.filter(([req]) => req.method === method).map(([req]) => req.params);
  const action = (args: Record<string, unknown>, actor?: string) => invoke("computer_action", { window: "w1", reason: "test", ...args }, "owner", actor);
  return { service, invoke, action, runtime, calls, replies, onCaptureTarget, preparePaste, finish, diagnostic, readPermissions, openPrivacySettings,
    enable: (value: boolean) => { enabled = value; }, check: (value: boolean | typeof selfCheck) => { selfCheck = typeof value === "boolean" ? { ok: value } : value; }, recheck: (...values: typeof rechecks) => { rechecks.push(...values); }, grant: (value: typeof granted) => { granted = value; }, holder: (value: string | undefined) => { holder = value; },
    get rows() { return rows; }, set rows(value) { rows = value; }, get elements() { return elements; }, set elements(value) { elements = value; } };
}

type McpResult = { isError: boolean; content: { type: string; text?: string }[] };
async function connect(host: ReturnType<typeof createComputerUseMcpHost>) {
  const connection = host.connect();
  const endpoint = (await connection.getEndpoint()).servers[0]!;
  const createToken = (label: string) => connection.issueSessionToken({ label, cwd: process.cwd() });
  const rpc = async (token: string, method: string, params = {}) => (await fetch(endpoint.url, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  })).json();
  const call = async (token: string, name: string, args = {}): Promise<McpResult> => (await rpc(token, "tools/call", { name, arguments: args })).result;
  return { connection, createToken, rpc, call };
}
const objective = (id: string, computerUse?: ObjectiveRecord["computerUse"]): ObjectiveRecord => ({ id, commodoreId: "c", theaterId: "t", type: "agent", pluginId: null, title: id, geometry: null, ts: { createdAt: 0, updatedAt: 0 }, computerUse });
const allowed = { enabled: true, language: "en" } as const;

it("revokes Objective ACP turns through the real loopback dispatchers while preserving other participants and unscoped Claude calls", async () => {
  const f = setup();
  let origin = "";
  const transport = createMcpHttpTransport(() => origin);
  const listener = http.createServer((req, res) => { if (!transport.handle(req, res)) { res.writeHead(404); res.end(); } });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
  const records = [objective("commander", allowed), objective("member")];
  const scope = (id: string) => ({ contextId: "commander", participantId: id, shared: true });
  const engine = new DesktopEngine({ publish: () => {}, log: () => {} });
  engine.subscriberOpened("fixture");
  engine.setHost("fixture");
  const service = new BrowserService({ enabled: () => true, availability: () => ({ available: true, reason: null, host: "fixture" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
  const browser = createBrowserMcpHost({ transport: transport.transport, service, objectiveRecords: () => records, useContext: scope,
    screenshots: { save: () => { throw new Error("unexpected screenshot write"); }, release: () => {}, cleanup: () => {} } });
  const desktop = createComputerUseMcpHost({ transport: transport.transport, service: f.service, experimentEnabled: () => true, objectiveRecords: () => records, useContext: scope });
  let commanderAdmitted = true;
  const admiral = createAdmiralMcpHost(transport.transport, { resolveCaller: (label) => label.startsWith("chat:") ? { kind: "objectiveRecord", objectiveId: label.slice(5).replace(/^ordinary-/, "") } : null });
  const calls = new Map<string, { signal: AbortSignal; reply(): void }>();
  const board: ConsoleMcpTool = {
    name: "board", description: "Objective fixture", inputSchema: { type: "object", properties: { wait: { type: "string" } } },
    execute: async (args, context) => {
      const answer = { content: [{ type: "text", text: context.caller?.kind === "objectiveRecord" ? context.caller.objectiveId : "invalid" }], isError: false };
      const { wait } = args as { wait?: string };
      if (!wait) return answer;
      return new Promise((resolve) => calls.set(wait, { signal: context.signal!, reply: () => resolve(answer) }));
    },
  };
  const admitCommander = (caller: Parameters<Parameters<typeof admiral.registerReserved>[2]["admit"]>[0]) => caller.kind === "objectiveRecord" && caller.objectiveId === "commander" && commanderAdmitted;
  // Real feature definitions (not copied fixture JSON); no mutable Objective is needed to test tool admission.
  const fixtureContext = {} as Parameters<typeof createCommanderMcpTools>[0];
  const fixtureStore = { find: () => null, findMember: () => null } as unknown as Parameters<typeof createCommanderMcpTools>[1];
  const fixtureLaunch = {} as Parameters<typeof createCommanderMcpTools>[2];
  admiral.registerReserved("fleet-commander", [board, ...createCommanderMcpTools(fixtureContext, fixtureStore, fixtureLaunch)], { admit: admitCommander, refusal: "not_commander" });
  admiral.registerReserved("fleet-member", [board, ...createMemberMcpTools(fixtureContext, fixtureStore, fixtureLaunch)], { admit: (caller) => caller.kind === "objectiveRecord" && caller.objectiveId === "member", refusal: "not_member" });
  admiral.registerReserved("fleet-ai-gateway", [createGatewayModelsTool(() => ({ models: [] }))], { admit: admitCommander, refusal: "not_commander" });
  const browserConnection = browser.connect();
  const desktopConnection = desktop.connect();
  const runtime = await createFleetGatewayAgentRuntimeLifecycle({ additionalMcpSessions: [admiral.connect(), browserConnection, desktopConnection] });
  const credentials = createObjectiveRuntimeMcpCredentials({ session: runtime.dedicatedMcpSession, origin, onTurnFinished(label) {
    browserConnection.cancelSession(label);
    desktopConnection.cancelSession(label);
  } });
  const bind = createObjectiveRuntimeMcpBinder();
  let current = true;
  const input = { objectiveId: "commander", label: "chat:commander", cwd: "/fixture", credentials, isCurrent: () => current };
  const binding = bind(input);
  const memberBinding = bind({ ...input, objectiveId: "member", label: "chat:member" });
  const opening = { runtime: "antigravity", origin: { mode: "new" }, signal: new AbortController().signal } as const;
  function endpoint(lease: RuntimeMcpLease, name: string) {
    const found = lease.endpoints.find((item) => item.name === name);
    if (!found || found.transport !== "http") throw new Error(`Missing ${name}`);
    return found;
  }
  const rpc = (ep: ReturnType<typeof endpoint>, method: string, params = {}, headers = ep.headers) => fetch(ep.url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const call = async (ep: ReturnType<typeof endpoint>, name: string, args = {}): Promise<McpResult> => (await (await rpc(ep, "tools/call", { name, arguments: args })).json()).result;
  const driving = () => service.state(BROWSER_GLOBAL_ID).driving;
  const start = async (ep: ReturnType<typeof endpoint>, key: string) => {
    const result = call(ep, "board", { wait: key });
    await vi.waitFor(() => expect(calls.has(key)).toBe(true));
    return { result, call: calls.get(key)! };
  };
  let first: RuntimeMcpLease | undefined;
  let member: RuntimeMcpLease | undefined;
  let fresh: RuntimeMcpLease | undefined;
  try {
    expect(() => bind({ ...input, label: "chat:member" })).toThrow("scope_invalid");
    await expect(binding.bind({ ...opening, runtime: "claude" })).rejects.toThrow("runtime_mismatch");
    const wrongOrigin = createObjectiveRuntimeMcpCredentials({ session: runtime.dedicatedMcpSession, origin: "http://127.0.0.1:1", onTurnFinished() {} });
    await expect(bind({ ...input, credentials: wrongOrigin }).bind(opening)).rejects.toThrow("not_loopback");
    first = await binding.bind(opening); // Failed publication must not retain the label or its credentials.
    member = await memberBinding.bind(opening);
    await expect(bind(input).bind(opening)).rejects.toThrow("already_bound");
    const commander = endpoint(first, "fleet-commander");
    const gateway = endpoint(first, "fleet-ai-gateway");
    const browserOne = endpoint(first, "fleet-browser");
    const computerOne = endpoint(first, "fleet-computer-use");
    const memberTool = endpoint(member, "fleet-member");
    expect(member.endpoints.map(({ name }) => name)).not.toContain("fleet-ai-gateway");
    expect((await rpc(gateway, "tools/list", {}, memberTool.headers)).status).toBe(401);
    expect((await rpc(commander, "tools/list", {}, { ...commander.headers, Origin: origin })).status).toBe(404);
    expect((await rpc(commander, "tools/list")).status).toBe(200);
    expect((await call(commander, "board")).isError).toBe(true);
    expect((await call(gateway, "models")).isError).toBe(true);
    expect((await call(browserOne, "tabs_context")).isError).toBe(true);
    expect((await call(computerOne, "computer_apps")).isError).toBe(true);

    // Compare actual tools/list on ACP-scoped and ordinary authorities using the same MCP registrations.
    type Advertised = { name: string; description: string; inputSchema: Record<string, unknown> };
    const discover = async (ep: ReturnType<typeof endpoint>, headers = ep.headers): Promise<Advertised[]> => {
      const response = await rpc(ep, "tools/list", {}, headers);
      expect(response.status).toBe(200);
      return (await response.json()).result.tools;
    };
    const unscoped = runtime.dedicatedMcpSession.issueSessionToken({ label: "chat:ordinary-commander", cwd: "/fixture" });
    const ordinaryMember = runtime.dedicatedMcpSession.issueSessionToken({ label: "chat:ordinary-member", cwd: "/fixture" });
    const listed = new Map<string, Advertised>();
    const patterns = new Set<string>();
    const projected: string[] = [];
    const legacyPattern = String.raw`^[^\u0000-\u001f\u007f]+$`;
    const acpPattern = String.raw`^[^\x00-\x1f\x7f]+$`;
    try {
      expect([...first.endpoints, memberTool].map(({ name }) => name).sort()).toEqual([
        "fleet-ai-gateway", "fleet-browser", "fleet-commander", "fleet-computer-use", "fleet-member",
      ]);
      for (const original of [...first.endpoints, memberTool]) {
        const ep = endpoint(original.name === "fleet-member" ? member : first, original.name);
        const acpTools = await discover(ep);
        expect(acpTools.length).toBeGreaterThan(0);
        const previous = (ep.name === "fleet-member" ? ordinaryMember : unscoped).find(token => token.name === ep.name);
        expect(previous).toBeDefined();
        const claudeTools = await discover(ep, { Authorization: `Bearer ${previous!.token}` });
        const actual = acpTools.map(tool => {
          return { ...tool, inputSchema: mapFleetSchemaPatterns(tool.inputSchema, pattern => {
            patterns.add(pattern);
            if (pattern === acpPattern) projected.push(`${ep.name}/${tool.name}`);
            return pattern === acpPattern ? legacyPattern : pattern;
          }) };
        });
        expect(actual).toEqual(claudeTools);
        if (ep.name === "fleet-commander") for (const tool of acpTools) listed.set(tool.name, tool);
      }
      expect([...new Set(projected)].sort()).toEqual(["fleet-commander/followup", "fleet-commander/hand_off"]);
      expect(projected).toHaveLength(20);
      // Fixed inventory: adding any other pattern to a bundled served tool requires review.
      expect([...patterns].sort()).toEqual([
        acpPattern,
        String.raw`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`,
        String.raw`^[^\r\n]*$`,
        String.raw`^\d{1,6}$`, String.raw`^\d{4}-\d{2}-\d{2}$`,
        "^e[0-9]+$", "^v[0-9]+$", "^w[0-9]+$",
      ].sort());

      const leases = binding.beginTurn();
      try {
        const token = unscoped.find(entry => entry.name === "fleet-commander")!;
        const example = (sample: string) => ({ title: "Fixture", summary: sample, userImpact: "User impact", fromMission: "mission", brief: "Brief",
          evidence: [{ kind: "file", path: "src/file.ts", line: 1, note: sample }, { kind: "command", text: sample }, { kind: "artifact", path: "artifact.txt", note: sample }] });
        const reflection = (sample: string) => ({ wentWell: [{ point: sample, because: "Cause" }], fellShort: [{ point: "Point", ifOnly: sample }] });
        for (const [name, payload, validator] of [
          ["followup", (sample: string) => ({ add: example(sample) }), (sample: string) => followupBodySchema.safeParse(example(sample)).success],
          ["hand_off", (sample: string) => ({ retrospective: reflection(sample) }), (sample: string) => retrospectiveSchema.safeParse(reflection(sample)).success],
        ] as const) {
          const advertised = z.fromJSONSchema(listed.get(name)!.inputSchema as Parameters<typeof z.fromJSONSchema>[0]);
          for (const char of [...Array.from({ length: 32 }, (_, cp) => String.fromCharCode(cp)), "\x7f", "é", "한", "🙂", "\\", " "]) {
            const sample = `a${char}b`;
            expect(advertised.safeParse(payload(sample)).success, `${name} ${JSON.stringify(char)}`).toBe(validator(sample));
          }
          for (const sample of ["a\u0000b", "a\nb", "a\x7fb", "한글 fixture"]) {
            const args = { name, arguments: payload(sample) };
            const outputs = await Promise.all([rpc(commander, "tools/call", args), rpc(commander, "tools/call", args, { Authorization: `Bearer ${token.token}` })]);
            const [acp, claude] = await Promise.all(outputs.map(async response => (await response.json()).result));
            expect(acp).toEqual(claude);
            expect(JSON.parse(text(acp)).error).toBe(validator(sample) ? "not_participant" : "Invalid MCP arguments");
          }
        }
      } finally { leases.settle(); }
    } finally {
      runtime.dedicatedMcpSession.releaseSessionToken("chat:ordinary-member");
      runtime.dedicatedMcpSession.releaseSessionToken("chat:ordinary-commander");
    }

    const one = binding.beginTurn();
    const two = memberBinding.beginTurn();
    expect(text(await call(gateway, "models"))).toBe('{"models":[]}');
    expect(text(await call(memberTool, "board"))).toBe("member");
    commanderAdmitted = false;
    expect((await call(gateway, "models")).isError).toBe(true);
    commanderAdmitted = true;
    for (const lease of [first, member]) {
      const web = await call(endpoint(lease, "fleet-browser"), "tabs_context");
      expect(web.isError, text(web)).toBe(false);
      const desk = await call(endpoint(lease, "fleet-computer-use"), "computer_apps");
      expect(desk.isError, text(desk)).toBe(false);
    }
    const sharedOwner = f.service.activeOwner();
    expect(sharedOwner).toBeTruthy();
    const stopped = await start(commander, "stop");
    const other = await start(memberTool, "other");
    const browserWait = call(browserOne, "handoff", { action: "request", reason: "fixture handoff" });
    await vi.waitFor(() => expect(service.state(BROWSER_GLOBAL_ID).spaces.some((item) => item.attention?.reason === "fixture handoff")).toBe(true));
    const windowsBefore = f.calls("windows").length;
    let sendWindows!: (result: FakeResponse) => void;
    const blockedWindows = new Promise<FakeResponse>((resolve) => { sendWindows = resolve; });
    const reply = f.replies.getMockImplementation()!;
    f.replies.mockImplementation((request) => request.method === "windows" ? blockedWindows : reply(request));
    const deviceWait = call(computerOne, "computer_apps");
    await vi.waitFor(() => expect(f.calls("windows")).toHaveLength(windowsBefore + 1));
    one.cancel();
    expect(stopped.call.signal.aborted).toBe(true);
    for (const pending of [stopped.result, browserWait, deviceWait]) expect((await pending).isError).toBe(true);
    f.replies.mockImplementation(reply);
    sendWindows({ windows: [sample] });
    expect(other.call.signal.aborted).toBe(false);
    expect(driving()).toBe(true);
    expect(f.service.activeOwner()).toBe(sharedOwner);
    stopped.call.reply();
    other.call.reply();
    expect(text(await other.result)).toBe("member");
    two.settle();
    expect(f.service.activeOwner()).toBeNull();
    expect(driving()).toBe(false);
    await f.service.waitForRelease();

    const next = binding.beginTurn();
    one.settle(); // Late result of a stopped turn must not revoke the next turn.
    expect(text(await call(commander, "board"))).toBe("commander");
    const settled = await start(commander, "settle");
    await first.cancelPending(); // Adapter ends pending work before emitting turn-ended.
    next.settle();
    expect(settled.call.signal.aborted).toBe(true);
    expect((await settled.result).isError).toBe(true);
    settled.call.reply();

    binding.beginTurn();
    expect((await call(computerOne, "computer_apps")).isError).toBe(false);
    expect((await call(browserOne, "tabs_context")).isError).toBe(false);
    const closed = await start(commander, "close");
    await first.release();
    expect(closed.call.signal.aborted).toBe(true);
    expect((await closed.result).isError).toBe(true);
    expect(f.service.activeOwner()).toBeNull();
    expect(driving()).toBe(false);
    closed.call.reply();
    await f.service.waitForRelease();

    const abort = new AbortController();
    fresh = await binding.bind({ ...opening, origin: { mode: "load", session: { runtime: "antigravity", id: "saved-fixture" } }, signal: abort.signal });
    for (const old of first.endpoints) {
      const replacement = endpoint(fresh, old.name);
      expect(replacement.url).toBe(endpoint(first, old.name).url);
      expect(replacement.headers).not.toEqual(endpoint(first, old.name).headers);
      expect((await rpc(endpoint(first, old.name), "tools/list")).status).toBe(401);
    }
    binding.beginTurn();
    await first.release();
    expect(text(await call(endpoint(fresh, "fleet-commander"), "board"))).toBe("commander");
    current = false;
    expect((await call(endpoint(fresh, "fleet-commander"), "board")).isError).toBe(true);
    abort.abort();
    await expect(binding.bind(opening)).rejects.toThrow("scope_invalid");
    expect((await rpc(endpoint(fresh, "fleet-commander"), "tools/list")).status).toBe(401);

    // The SDK's ordinary pre-existing credential path needs no per-turn scope and keeps Objective authorization.
    const tokens = runtime.dedicatedMcpSession.issueSessionToken({ label: input.label, cwd: input.cwd });
    const claude = { ...commander, headers: { Authorization: `Bearer ${tokens.find(({ name }) => name === commander.name)!.token}` } };
    expect(text(await call(claude, "board"))).toBe("commander");
    commanderAdmitted = false;
    expect((await call(claude, "board")).isError).toBe(true);
    runtime.dedicatedMcpSession.releaseSessionToken(input.label);
  } finally {
    for (const pending of calls.values()) pending.reply();
    await first?.release(); await member?.release(); await fresh?.release();
    await runtime.cleanup(); await admiral.dispose(); await browser.dispose(); await desktop.dispose(); await transport.dispose();
    await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
  }
});

describe("Commodore served MCP lease", () => {
  it("binds resident tools and their grants to a host lease, not persisted MCP settings or model input", async () => {
    const f = setup();
    let origin = "";
    const transport = createMcpHttpTransport(() => origin);
    const listener = http.createServer((req, res) => { if (!transport.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    const attached = new Set<string>();
    const answered = new Set<number>();
    const engine = new DesktopEngine({ publish: (snapshot) => queueMicrotask(() => {
      const views = snapshot.views.filter((view) => !attached.has(view.id)).map((view) => view.id);
      const results = snapshot.commands.filter((command) => !answered.has(command.id)).map(({ id }) => ({ id, result: {} }));
      for (const view of views) attached.add(view);
      for (const { id } of results) answered.add(id);
      if (views.length || results.length) engine.relay("fixture", { attached: views, results });
    }), log: () => {} });
    engine.subscriberOpened("fixture");
    engine.setHost("fixture");
    let browserOnline = true;
    let experiment = true;
    const service = new BrowserService({ enabled: () => true, availability: () => ({ available: browserOnline, reason: null, host: "fixture" }), desktop: engine, log: () => {}, defaultProfile: { read: () => null, write: () => {} } });
    const owners = new Set(["one", "two"]);
    const browser = createBrowserMcpHost({ transport: transport.transport, service, commodoreExists: (id) => owners.has(id), objectiveRecords: () => [],
      screenshots: { save: () => { throw new Error("unexpected screenshot write"); }, release: () => {}, cleanup: () => {} } });
    const computer = createComputerUseMcpHost({ transport: transport.transport, service: f.service, experimentEnabled: () => experiment });
    const port = createCommodoreMcpPort({ transport: transport.transport, admitOwner: (id) => owners.has(id), bindBrowser: browser.bindCommodore, bindComputerUse: computer.bindCommodore });
    const invokeBoard = vi.fn(async (_args: unknown, context: Parameters<OpenCommodoreMcpLease["commodoreTools"][number]["execute"]>[1]) => ({
      content: [{ type: "text", text: `${context.commodoreId}|${context.cwd}|${context.caller ?? "no-objective"}` }],
    }));
    const pending = new Map<string, { signal: AbortSignal; send(): void }>();
    const request: OpenCommodoreMcpLease = { role: "commodore", ownerId: "one", cwd: "/test/one", gatewayModelsTool: createGatewayModelsTool(() => ({ models: [] })), commodoreTools: [
      { name: "board", description: "Read board", inputSchema: { type: "object", properties: {}, additionalProperties: false }, execute: invokeBoard },
      { name: "wait", description: "Wait for fixture", inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"], additionalProperties: false },
        execute: (args, context) => new Promise((resolve) => {
          pending.set((args as { key: string }).key, { signal: context.signal!, send: () => resolve({ content: [{ type: "text", text: "late delivery" }] }) });
        }) },
    ] };
    const auth = (server: McpServerConfig) => server.headers?.[0]?.value ?? "";
    const rpc = (server: McpServerConfig, method: string, params = {}, bearer = auth(server)) => fetch(server.url, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: bearer },
      body: JSON.stringify({ jsonrpc: "2.0", id: "client-rpc-id", method, params, ownerId: "two", role: "member" }),
    });
    const callResponse = (server: McpServerConfig, name: string, args = {}) => rpc(server, "tools/call", { name, arguments: args });
    const call = async (server: McpServerConfig, name: string, args = {}) => (await (await callResponse(server, name, args)).json()).result as McpResult;
    const isDriving = (owner: string) => service.state(BROWSER_GLOBAL_ID).spaces.some((space) => space.id === commodoreBrowserSpaceId(owner) && space.driving);
    try {
      await expect(port.open({ ...request, ownerId: "unknown" })).rejects.toThrow("owner not admitted");
      // Exercise the runtime check as well as the TypeScript role contract.
      await expect(port.open({ ...request, role: "member" as "commodore" })).rejects.toThrow("owner not admitted");
      const first = await port.open(request);
      await expect(port.open(request)).rejects.toThrow("already has a lease");
      const external = { type: "http" as const, name: "external", url: "https://fixture.invalid/mcp", headers: [{ name: "Authorization", value: "Bearer external-fixture" }] };
      const configs = first.serversForLaunch([external]);
      expect(configs.map((item) => item.name)).toEqual(["fleet-commodore", "fleet-ai-gateway", "fleet-browser", "fleet-computer-use", "external"]);
      const [board, gateway, web, desk] = configs as readonly [McpServerConfig, McpServerConfig, McpServerConfig, McpServerConfig, McpServerConfig];
      expect(configs.at(-1)).toEqual(external);
      expect(new Set(configs.map(auth)).size).toBe(5);
      expect(configs.slice(0, 4).every((config) => new URL(config.url).origin === origin)).toBe(true);
      expect(() => first.serversForLaunch([{ ...external, name: gateway.name }])).toThrow("overlaps");
      expect(() => first.serversForLaunch([{ ...external, headers: [{ name: "Custom-Header", value: auth(board) }] }])).toThrow("leaked into external");
      expect((await rpc(gateway, "tools/list", {}, auth(board))).status).toBe(401);
      expect((await rpc(board, "tools/list", {}, auth(external))).status).toBe(401);
      const init = await (await rpc(board, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "fixture", version: "1" } })).json();
      expect(init.result.serverInfo.name).toBe(board.name);
      expect((await (await rpc(board, "tools/list")).json()).result.tools.map((tool: { name: string }) => tool.name)).toEqual(["board", "wait"]);
      expect((await call(board, "board")).isError).toBe(true);
      expect(invokeBoard).not.toHaveBeenCalled();
      const firstTurn = first.beginTurn();
      expect(text(await call(board, "board"))).toBe("one|/test/one|no-objective");
      expect(invokeBoard.mock.calls[0]?.[1].toolCallId).toBeTruthy();
      expect(invokeBoard.mock.calls[0]?.[1].toolCallId).not.toBe("client-rpc-id");
      expect((await call(board, "board", { ownerId: "two" })).isError).toBe(true);
      expect(invokeBoard).toHaveBeenCalledTimes(1);
      expect(text(await call(gateway, "models"))).toBe('{"models":[]}');
      experiment = false;
      expect(text(await call(desk, "computer_apps"))).toContain("experiment_disabled");
      browserOnline = false;
      expect((await call(web, "tabs_context")).isError).toBe(true);
      experiment = browserOnline = true;
      expect((await call(web, "tabs_create")).isError).toBe(false);
      const tab = service.state(BROWSER_GLOBAL_ID).tabs.find((item) => item.spaceId === commodoreBrowserSpaceId("one"))!;
      expect(tab).toBeDefined();
      expect(text(await call(desk, "computer_apps"))).toContain('w1 "Test window"');
      expect(computer.commodoreIdForOwner(f.service.activeOwner()!)).toBe("one");
      let sendWindows!: (result: FakeResponse) => void;
      let markWindowsReached!: () => void;
      const blockedWindows = new Promise<FakeResponse>((resolve) => { sendWindows = resolve; });
      const reachedWindows = new Promise<void>((resolve) => { markWindowsReached = resolve; });
      const reply = f.replies.getMockImplementation()!;
      f.replies.mockImplementation((request) => {
        if (request.method !== "windows") return reply(request);
        markWindowsReached();
        return blockedWindows;
      });
      const computerCall = call(desk, "computer_apps");
      const cancelled = call(board, "wait", { key: "cancel" });
      await reachedWindows;
      await vi.waitFor(() => expect(pending.has("cancel")).toBe(true));
      firstTurn.cancel();
      expect((await cancelled).isError).toBe(true);
      expect((await computerCall).isError).toBe(true);
      f.replies.mockImplementation(reply);
      sendWindows({ windows: [sample] });
      expect(pending.get("cancel")!.signal.aborted).toBe(true);
      pending.get("cancel")!.send();
      expect(f.service.activeOwner()).toBeNull();
      expect(isDriving("one")).toBe(false);
      await f.service.waitForRelease();

      const settled = first.beginTurn();
      firstTurn.settle(); // A stale result for the cancelled turn cannot stop the replacement turn.
      expect((await call(web, "tabs_context")).isError).toBe(false);
      expect((await call(desk, "computer_apps")).isError).toBe(false);
      const late = call(board, "wait", { key: "settle" });
      await vi.waitFor(() => expect(pending.has("settle")).toBe(true));
      settled.settle();
      expect((await late).isError).toBe(true);
      expect(pending.get("settle")!.signal.aborted).toBe(true);
      pending.get("settle")!.send();
      expect(f.service.activeOwner()).toBeNull();
      expect(isDriving("one")).toBe(false);
      await f.service.waitForRelease();

      const other = await port.open({ ...request, ownerId: "two", cwd: "/test/two" });
      const [, , otherWeb, otherDesk] = other.serversForLaunch();
      const otherTurn = other.beginTurn();
      expect((await call(otherWeb!, "tabs_context")).isError).toBe(false);
      expect((await call(otherDesk!, "computer_apps")).isError).toBe(false);
      const otherOwner = f.service.activeOwner()!;
      expect(computer.commodoreIdForOwner(otherOwner)).toBe("two");
      first.beginTurn();
      expect((await call(web, "tabs_context")).isError).toBe(false);
      const closingCall = call(board, "wait", { key: "close" });
      await vi.waitFor(() => expect(pending.has("close")).toBe(true));
      const closing = first.close();
      expect(pending.get("close")!.signal.aborted).toBe(true);
      await closing;
      expect((await closingCall).isError).toBe(true);
      pending.get("close")!.send();
      expect(f.service.activeOwner()).toBe(otherOwner);
      expect(isDriving("two")).toBe(true);
      expect(isDriving("one")).toBe(false);
      expect(service.state(BROWSER_GLOBAL_ID).tabs.some((item) => item.id === tab.id)).toBe(true);
      otherTurn.settle();
      await f.service.waitForRelease();

      const replacement = await port.open(request);
      const fresh = replacement.serversForLaunch();
      const [newBoard, , newWeb, newDesk] = fresh;
      replacement.beginTurn();
      for (const [index, old] of [board, gateway, web, desk].entries()) {
        const renewed = fresh[index]!;
        expect(auth(renewed)).not.toBe(auth(old));
        expect((await rpc(old, "tools/list")).status).toBe(404);
        expect((await rpc(renewed, "tools/list", {}, auth(old))).status).toBe(401);
      }
      for (const method of ["initialize", "tools/call"]) {
        expect((await rpc(board, method, { name: "board" })).status).toBe(404);
        expect((await rpc(newBoard!, method, { name: "board" }, auth(board))).status).toBe(401);
      }
      expect(text(await call(newBoard!, "board"))).toBe("one|/test/one|no-objective");
      expect((await call(newWeb!, "tabs_context")).isError).toBe(false);
      expect((await call(newDesk!, "computer_apps")).isError).toBe(false);
      const replacementOwner = f.service.activeOwner();
      expect(replacementOwner).toBeTruthy();
      await first.close();
      expect(f.service.activeOwner()).toBe(replacementOwner);
      expect(isDriving("one")).toBe(true);
      owners.delete("one");
      expect((await call(newBoard!, "board")).isError).toBe(true);
      await replacement.close();
      expect(f.service.activeOwner()).toBeNull();
      expect(isDriving("one")).toBe(false);
    } finally {
      for (const result of pending.values()) result.send();
      await port.dispose(); await browser.dispose(); await computer.dispose(); await transport.dispose();
      await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
    }
  });
});

describe("Fleet Computer Use", () => {
  it("does not start the helper for status or disabled use; reports capture identity and releases on end", async () => {
    const f = setup();
    expect(text(await f.invoke("computer_session", { op: "status" }))).toContain("helper not started");
    f.enable(false);
    expect(text(await f.invoke("computer_apps", {}))).toContain("computer_use_disabled");
    expect(f.runtime.spawn).not.toHaveBeenCalled();
    f.enable(true);
    expect(text(await f.invoke("computer_apps", {}))).toContain('w1 "Test window"');
    expect(f.runtime.spawn).toHaveBeenCalledWith("session");
    expect(text(await f.invoke("computer_session", { op: "status" }))).toBe("status: enabled · helper ready · permissions ok · idle");
    const observation = await f.invoke("computer_state", { window: "w1" });
    expect(observation.content).toHaveLength(1);
    expect(f.onCaptureTarget).toHaveBeenLastCalledWith({ pid: 5, windowId: 10, processStartedAt: 100, title: "Test window", owner: "owner" });
    expect(text(await f.invoke("computer_apps", {}, "outsider"))).toContain("computer_use_busy");
    expect(text(await f.invoke("computer_session", { op: "end" }, "outsider"))).toContain("computer_use_foreign_session");
    expect(text(await f.invoke("computer_session", { op: "end" }))).toBe("end: left; device released");
    expect(f.calls("shutdown")).toHaveLength(1);
    expect(f.service.activeOwner()).toBeNull();
    expect(f.onCaptureTarget).toHaveBeenLastCalledWith(null);
  });

  it.each([
    ["an unmanaged Console", { managed: false, expectedPlatform: "darwin" }, null, "unmanaged"],
    ["a Linux managing Desktop", { managed: true, expectedPlatform: "win32" }, "linux", "connected"],
  ] as const)("keeps a saved opt-in but exposes no Computer Use MCP for %s", async (_name, options, platform, hostStatus) => {
    const relay = createComputerUseRelayHub(options);
    if (platform) { relay.attach("c1", { send: () => undefined, close: () => undefined }); relay.receive({ channel: "c1", hello: desktopHello(platform) }); }
    const spawnHelper = vi.spyOn(relay, "spawn");
    const service = new ComputerUseService({ enabled: () => true, platform: createFleetComputerUsePlatform(relay) });
    services.push(service);
    const host = createComputerUseMcpHost({ service, experimentEnabled: () => true });
    try {
      expect(await service.readStatus()).toEqual({ supported: false, enabled: false, helperAvailable: false, missingPermissions: null, permissionHolder: null, selfCheckFailed: false, host: hostStatus });
      expect(host.connect().issueSessionToken({ label: "objective", cwd: process.cwd() })).toEqual([]);
      expect(host.connectPlugin({ enabled: () => true })).toBeNull();
      expect(host.connectPlugin({ enabled: () => true, resident: true })).toBeNull();
      expect(text(await service.execute("computer_session", { op: "status" }, "objective"))).toContain("computer_use_platform_unsupported");
      expect(spawnHelper).not.toHaveBeenCalled();
    } finally { await host.dispose(); relay.dispose(); }
  });

  it("treats an older managing Desktop helper or relay as the existing missing-helper state", async () => {
    for (const hello of [
      { ...desktopHello("darwin"), helper: { available: false, platformVersion: null } },
      { ...desktopHello("darwin"), helper: { available: true, platformVersion: 2 } },
      { ...desktopHello("darwin"), relayVersion: 2 },
    ]) {
      const relay = createComputerUseRelayHub({ managed: true, expectedPlatform: "darwin" });
      relay.attach("c1", { send: () => undefined, close: () => undefined });
      relay.receive({ channel: "c1", hello });
      const spawnHelper = vi.spyOn(relay, "spawn");
      const service = new ComputerUseService({ enabled: () => true, platform: createFleetComputerUsePlatform(relay) });
      expect(await service.readStatus()).toMatchObject({ supported: true, enabled: true, helperAvailable: false, missingPermissions: null, host: "connected" });
      expect(text(await service.execute("computer_apps", {}, "objective"))).toContain("helper_missing");
      await service.stop();
      expect(spawnHelper).not.toHaveBeenCalled();
      relay.dispose();
    }
  });

  it("reports helper availability and the permission holder without starting the helper", async () => {
    const absent = setup(false);
    const f = setup();
    f.readPermissions.mockResolvedValue({ accessibility: true, screenRecording: false, holder: "Fleet Console Dev" });
    const request = async (service: ComputerUseService, method: string, pathname: string) => {
      const writeJson = vi.fn();
      const router = createComputerUseRouter({ computerUse: service, writeJson, isLoopbackListener: () => true, isExactConsoleOrigin: () => true });
      await router({ req: { method } as never, res: {} as never, pathname });
      return writeJson.mock.calls[0]?.slice(1);
    };
    expect(await request(absent.service, "GET", "/api/v1/computer-use")).toEqual([200, { supported: true, enabled: true, helperAvailable: false, missingPermissions: null, permissionHolder: null, selfCheckFailed: false, host: "connected" }]);
    expect(await request(f.service, "GET", "/api/v1/computer-use")).toEqual([200, { supported: true, enabled: true, helperAvailable: true, missingPermissions: ["screenRecording"], permissionHolder: "Fleet Console Dev", selfCheckFailed: false, host: "connected" }]);
    expect(absent.runtime.spawn).not.toHaveBeenCalled();
    expect(f.runtime.spawn).not.toHaveBeenCalled();
  });

  it("requests missing permissions from the settings button, then opens only the missing pane within the interval", async () => {
    const absent = setup(false);
    const f = setup();
    f.grant({ accessibility: true, screenRecording: false });
    f.readPermissions.mockResolvedValue({ accessibility: true, screenRecording: false });
    let exact = false;
    const request = async (service: ComputerUseService) => {
      const writeJson = vi.fn();
      const router = createComputerUseRouter({ computerUse: service, writeJson, isLoopbackListener: () => true, isExactConsoleOrigin: () => exact });
      await router({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/computer-use/permission-request" });
      return writeJson.mock.calls[0]?.slice(1);
    };
    expect((await request(f.service))?.[0]).toBe(403);
    exact = true;
    expect(await request(absent.service)).toEqual([409, { error: "permission_request_unavailable" }]);
    expect(await request(f.service)).toEqual([200, { requested: ["screenRecording"] }]);
    // 화면 기록도 헬퍼가 묻는다. 떠 있지 않던 헬퍼는 요청만 하고 내린다.
    expect(f.calls("requestPermissions")).toEqual([{ permissions: ["screenRecording"] }]);
    expect(f.calls("shutdown")).toHaveLength(1);
    expect(f.openPrivacySettings).not.toHaveBeenCalled();
    expect(await request(f.service)).toEqual([200, { opened: true }]);
    expect(f.openPrivacySettings).toHaveBeenCalledExactlyOnceWith(["screenRecording"]);
    f.grant({ accessibility: false, screenRecording: true });
    f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: true });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000);
    try {
      expect(await request(f.service)).toEqual([200, { requested: ["accessibility"] }]);
      expect(f.calls("requestPermissions")).toEqual([{ permissions: ["screenRecording"] }, { permissions: ["accessibility"] }]);
      expect(f.calls("shutdown")).toHaveLength(2);
    } finally { vi.restoreAllMocks(); }
    expect(absent.runtime.spawn).not.toHaveBeenCalled();
  });

  it("asks macOS for every missing permission once on first use and names the app TCC judges", async () => {
    const f = setup();
    f.grant({ accessibility: false, screenRecording: false });
    f.holder("Fleet Console Dev");
    f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: false });
    await f.invoke("computer_apps", {});
    // 두 권한을 헬퍼 한 번의 요청으로 보낸다. 헬퍼는 손쉬운 사용 창을 띄우고, 화면 기록은 손쉬운 사용이 켜지면 이어서 묻는다.
    expect(f.calls("requestPermissions")).toEqual([{ permissions: ["accessibility", "screenRecording"] }]);
    expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required — Fleet recently requested access; no new request was sent. Ask the user to enable Accessibility and Screen Recording for Fleet Console Dev in System Settings › Privacy & Security. If the app’s Screen Recording switch is on but access is still denied, have the user select its entry and click −. For a missing or removed entry, have them request access in Fleet and turn the switch on when the app appears. If they choose Quit & Reopen and the app stays closed, have them reopen it manually. Retry after the user confirms the change. On the next capture, macOS may ask the user to confirm Screen Recording for that app.");
    // 미룬 화면 기록은 기록하지 않으므로 다음 호출이 다시 이어 건다. 손쉬운 사용은 간격 안이라 다시 띄우지 않는다.
    expect(f.calls("requestPermissions")).toEqual([{ permissions: ["accessibility", "screenRecording"] }, { permissions: ["screenRecording"] }]);
    expect(f.calls("act")).toHaveLength(0);
  });

  it("asks for Screen Recording as soon as Accessibility is on, and never holds it back while Accessibility is refused", async () => {
    const f = setup();
    f.grant({ accessibility: false, screenRecording: false });
    f.holder("Fleet Console Dev");
    f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: false });
    await f.invoke("computer_apps", {});
    // 손쉬운 사용을 거부한 채라면 화면 기록은 계속 미뤄질 뿐 "요청함"으로 남지 않는다.
    for (let attempt = 0; attempt < 2; attempt++) expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required — Fleet recently requested access; no new request was sent.");
    expect(f.calls("requestPermissions")).toEqual([{ permissions: ["accessibility", "screenRecording"] }, { permissions: ["screenRecording"] }, { permissions: ["screenRecording"] }]);
    // 손쉬운 사용을 켜면 다음 호출이 헬퍼를 새로 띄우고, 간격을 기다리지 않고 화면 기록을 곧바로 묻는다.
    f.grant({ accessibility: true, screenRecording: false });
    f.readPermissions.mockResolvedValue({ accessibility: true, screenRecording: false });
    expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required — Fleet requested access from macOS. Ask the user to enable Screen Recording for Fleet Console Dev in System Settings › Privacy & Security. If the app’s Screen Recording switch is on but access is still denied, have the user select its entry and click −. For a missing or removed entry, have them request access in Fleet and turn the switch on when the app appears. If they choose Quit & Reopen and the app stays closed, have them reopen it manually. Retry after the user confirms the change. On the next capture, macOS may ask the user to confirm Screen Recording for that app.");
    expect(f.calls("requestPermissions").at(-1)).toEqual({ permissions: ["screenRecording"] });
    expect(f.calls("shutdown")).toHaveLength(1);
  });

  it("from the settings button, keeps the helper that deferred Screen Recording as the agent helper until it idles out", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const f = setup();
      f.grant({ accessibility: false, screenRecording: false });
      f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: false });
      const press = async () => {
        const writeJson = vi.fn();
        const router = createComputerUseRouter({ computerUse: f.service, writeJson, isLoopbackListener: () => true, isExactConsoleOrigin: () => true });
        await router({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/computer-use/permission-request" });
        return writeJson.mock.calls[0]?.slice(1);
      };
      // 손쉬운 사용만 묻고, 손쉬운 사용이 켜지면 화면 기록을 이어 물을 헬퍼는 내리지 않는다. 소유자는 생기지 않는다.
      expect(await press()).toEqual([200, { requested: ["accessibility"] }]);
      expect(f.calls("shutdown")).toHaveLength(0);
      expect(f.service.activeOwner()).toBeNull();
      // 설정 화면의 상태 읽기는 요청을 더하지 않는다. 다시 누르면 같은 헬퍼로 미룬 화면 기록만 다시 걸고(에이전트 경로처럼 미룬 요청은
      // 간격에 기록하지 않는다) 시스템 설정을 연다. 헬퍼는 하나뿐이다.
      await f.service.readStatus();
      expect(f.calls("requestPermissions")).toHaveLength(1);
      expect(await press()).toEqual([200, { opened: true }]);
      expect(f.calls("requestPermissions")).toEqual([{ permissions: ["accessibility", "screenRecording"] }, { permissions: ["screenRecording"] }]);
      expect(f.runtime.spawn).toHaveBeenCalledTimes(1);
      // 아무도 쓰지 않으면 유휴 타이머(5분)에 내려가고, 캡처·소유자 표시는 빈 채로 남는다.
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await f.service.waitForRelease();
      expect(f.calls("shutdown")).toHaveLength(1);
      expect(f.onCaptureTarget.mock.calls.every(([target]) => target === null)).toBe(true);
      expect(f.service.activeOwner()).toBeNull();
      // 넘겨받은 헬퍼가 있는 동안 에이전트가 시작하면 새로 띄우지 않고 그 헬퍼를 이어 쓴다.
      expect(await press()).toEqual([200, { opened: true }]);
      expect(f.runtime.spawn).toHaveBeenCalledTimes(2);
      await f.invoke("computer_apps", {});
      expect(f.runtime.spawn).toHaveBeenCalledTimes(2);
      expect(f.calls("hello")).toHaveLength(2);
      expect(f.calls("shutdown")).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("does not keep the settings helper when Computer Use is stopped while the request is in flight", async () => {
    const f = setup();
    f.grant({ accessibility: false, screenRecording: false });
    f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: false });
    const base = f.replies.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let asked!: () => void;
    const askedNow = new Promise<void>((resolve) => { asked = resolve; });
    f.replies.mockImplementation(async (request) => {
      if (request.method === "requestPermissions") { asked(); await held; }
      return base(request);
    });
    const writeJson = vi.fn();
    const router = createComputerUseRouter({ computerUse: f.service, writeJson, isLoopbackListener: () => true, isExactConsoleOrigin: () => true });
    const pressing = router({ req: { method: "POST" } as never, res: {} as never, pathname: "/api/v1/computer-use/permission-request" });
    // 요청이 헬퍼에 가 있는 동안 설정에서 끄거나 멈추면, 그 뒤에 온 응답의 헬퍼를 넘겨받지 않고 바로 내린다.
    await askedNow;
    await f.service.stop();
    release();
    await pressing;
    expect(writeJson.mock.calls[0]?.slice(1)).toEqual([200, { requested: ["accessibility"] }]);
    expect(f.calls("shutdown")).toHaveLength(1);
    expect(f.service.helperInfo()).toBeNull();
  });

  it("says when this call sent the request again after the interval, and drops that sentence when the request failed", async () => {
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const f = setup();
      f.grant({ accessibility: false, screenRecording: true });
      f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: true });
      await f.invoke("computer_apps", {});
      clock.mockReturnValue(now + 5 * 60_000);
      expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required — Fleet requested access from macOS. Ask the user to enable Accessibility for the app that started Fleet in System Settings › Privacy & Security. Retry after the user confirms the change.");
      expect(f.calls("requestPermissions")).toEqual([{ permissions: ["accessibility"] }, { permissions: ["accessibility"] }]);
    } finally { clock.mockRestore(); }
    const g = setup();
    g.grant({ accessibility: false, screenRecording: false });
    g.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: false });
    const base = g.replies.getMockImplementation()!;
    g.replies.mockImplementation(async (request) => request.method === "requestPermissions" ? { error: { code: "internal", message: "internal" } } : base(request));
    await g.invoke("computer_apps", {});
    expect(text(await g.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required — Ask the user to enable Accessibility and Screen Recording for the app that started Fleet in System Settings › Privacy & Security.");
  });

  it("reports every missing permission from helper-side refusals with the holder the helper read", async () => {
    const f = setup();
    f.grant({ accessibility: true, screenRecording: false });
    f.readPermissions.mockResolvedValue({ accessibility: true, screenRecording: false });
    const base = f.replies.getMockImplementation()!;
    f.replies.mockImplementation(async (request) => request.method === "snapshot"
      ? { error: { code: "permission_required", message: "permission_required", details: { missing: ["screenRecording"], holder: "Fleet Console" } } }
      : base(request));
    await f.invoke("computer_apps", {});
    expect(text(await f.invoke("computer_state", { window: "w1" }))).toBe("error permission_required: Fleet recently requested access; no new request was sent. Ask the user to enable Screen Recording for Fleet Console in System Settings › Privacy & Security. If the app’s Screen Recording switch is on but access is still denied, have the user select its entry and click −. For a missing or removed entry, have them request access in Fleet and turn the switch on when the app appears. If they choose Quit & Reopen and the app stays closed, have them reopen it manually. Retry after the user confirms the change. On the next capture, macOS may ask the user to confirm Screen Recording for that app.");
  });

  it("keeps window tools working when the shell cannot verify a kernel start time for capture", async () => {
    const f = setup();
    f.rows = [{ ...sample, startedAtSource: "kernel" }];
    await f.invoke("computer_apps", {});
    const state = await f.invoke("computer_state", { window: "w1", image: true });
    expect(state.content[1]).toMatchObject({ type: "image" });
    expect((await f.action({ action: "click", target: "e1" })).isError).toBe(false);
    expect(f.onCaptureTarget.mock.calls).toEqual([[null], [null]]);
    expect(f.calls("act")[0]).toMatchObject({ processStartedAt: sample.processStartedAt });
  });

  it("restarts a helper that started without permissions once they are granted", async () => {
    const f = setup();
    f.grant({ accessibility: false, screenRecording: true });
    f.readPermissions.mockResolvedValue({ accessibility: false, screenRecording: true });
    await f.invoke("computer_apps", {});
    expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: permission_required");
    expect(await f.service.readStatus()).toMatchObject({ missingPermissions: ["accessibility"], selfCheckFailed: false });
    expect(f.runtime.spawn).toHaveBeenCalledTimes(1);
    f.grant({ accessibility: true, screenRecording: true });
    f.readPermissions.mockResolvedValue({ accessibility: true, screenRecording: true });
    const listed = text(await f.invoke("computer_apps", {}));
    expect(f.runtime.spawn).toHaveBeenCalledTimes(2);
    expect(f.calls("hello")).toHaveLength(2);
    const window = /^w\d+/.exec(listed)![0];
    expect(window).not.toBe("w1");
    expect((await f.invoke("computer_state", { window })).isError).toBe(false);
    expect(text(await f.invoke("computer_action", { window, action: "click", target: "e1", reason: "test" }))).toContain("via ax: sent");
    expect(f.calls("act")).toHaveLength(1);
    await f.invoke("computer_apps", {});
    expect(f.runtime.spawn).toHaveBeenCalledTimes(2);
  });

  it("controls a minimized window in place but only views a window on another Space", async () => {
    const f = setup();
    f.rows = [{ ...sample, minimized: true, onCurrentSpace: false }, { ...sample, windowId: 11, title: "Elsewhere", onCurrentSpace: false }];
    expect(text(await f.invoke("computer_apps", {}))).toMatch(/w1 .* minimized\nw2 .* other-space/u);
    expect((await f.invoke("computer_state", { window: "w1" })).isError).toBe(false);
    expect(text(await f.action({ action: "click", target: "e1" }))).toContain("via ax: sent");
    expect(text(await f.invoke("computer_state", { window: "w2" }))).toContain("on another Space");
    const viewed = await f.invoke("computer_state", { window: "w2", image: true });
    expect(viewed.isError).toBe(false);
    expect(text(viewed)).toContain("view-only");
    const view = /^view (v\d+)/mu.exec(text(viewed))![1];
    expect(text(await f.action({ window: "w2", action: "click", x: 10, y: 10, view }))).toContain("not sent: window_unavailable");
    expect(f.calls("act")).toHaveLength(1);
  });

  it("rechecks a transient self-check failure before input instead of blocking the helper's lifetime", async () => {
    const f = setup();
    f.check({ ok: false, reason: "pointer_changed", retryable: true });
    f.recheck({ ok: false, reason: "pointer_changed", retryable: true }, { ok: true });
    await f.invoke("computer_apps", {});
    expect(text(await f.action({ action: "click", target: "e1" }))).toContain("not sent: self_check_failed");
    expect(f.calls("act")).toHaveLength(0);
    expect(await f.service.readStatus()).toMatchObject({ selfCheckFailed: true });
    await f.invoke("computer_state", { window: "w1" });
    expect(text(await f.action({ action: "click", target: "e1" }))).toContain("via ax: sent");
    expect(f.calls("recheck")).toHaveLength(2);
    expect(f.calls("act")).toHaveLength(1);
    expect(await f.service.readStatus()).toMatchObject({ selfCheckFailed: false });
  });

  it("keeps observation available after self-check failure and correlates replies without replaying timed-out input", async () => {
    const f = setup();
    f.check(false);
    await f.invoke("computer_apps", {});
    expect((await f.invoke("computer_state", { window: "w1" })).isError).toBe(false);
    expect(text(await f.action({ action: "key", key: "Tab" }))).toContain("not sent: self_check_failed");
    expect(f.calls("act")).toHaveLength(0);
    expect(f.calls("recheck")).toHaveLength(0);
    expect(await f.service.readStatus()).toMatchObject({ enabled: true, selfCheckFailed: true });
    await f.service.stop();
    expect(await f.service.readStatus()).toMatchObject({ enabled: true, selfCheckFailed: true });
    f.check(true);
    const client = new FleetHelperClient(f.runtime.spawn, 200);
    await client.start();
    let release!: () => void;
    f.replies.mockImplementationOnce(async () => { await new Promise<void>((resolve) => { release = resolve; }); return { windows: [] }; });
    const first = client.request("windows", {});
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await expect(client.request("windows", {})).resolves.toMatchObject({ windows: [{ windowId: 10 }] });
    release();
    await expect(first).resolves.toEqual({ windows: [] });
    f.replies.mockResolvedValueOnce(undefined);
    await expect(client.request("act", { action: "key", key: "Tab" })).rejects.toMatchObject({ code: "timeout", uncertain: true });
    expect(f.calls("act")).toHaveLength(1);
    await expect(client.stop()).resolves.toBe(true);
  });

  it("rejects missing and forbidden action inputs before any helper starts", async () => {
    const f = setup();
    const cases = [
      [{ action: "click", target: "e1", x: 1, y: 1, view: "v1" }, "target or both"],
      [{ action: "double_click", target: "e1", text: "unused" }, "text is not allowed"],
      [{ action: "right_click", x: 1, y: 1 }, "coordinates_need_image"],
      [{ action: "type", target: "e2" }, "text is required"],
      [{ action: "set_value", text: "x" }, "target is required"],
      [{ action: "paste", text: "x", key: "cmd+v" }, "key is not allowed"],
      [{ action: "key", key: "a" }, "text_via_key"],
      [{ action: "key", key: "cmd+DoesNotExist" }, "invalid_key"],
      [{ action: "key", key: "Tab", target: "e2", text: "unused" }, "text is not allowed"],
      [{ action: "scroll", target: "e1" }, "direction is required"],
      [{ action: "drag", target: "e1", to: "2,4" }, "coordinates_need_image"],
      [{ action: "drag", target: "e1" }, "to is required"],
      [{ action: "select", target: "e2", text: "hello", format: "md" }, "format is not allowed"],
      [{ action: "ax_action", target: "e1" }, "name is required"],
      [{ action: "set_value", target: "e2", text: "x", foreground: true }, "foreground is not allowed"],
      [{ action: "drag", target: "e1", to: "e2", foreground: true }, "foreground is not allowed"],
      [{ action: "right_click", target: "e1", foreground: true }, "foreground is not allowed"],
      [{ action: "scroll", target: "e1", direction: "down", foreground: true }, "foreground is not allowed"],
      [{ action: "type", text: "x".repeat(201), foreground: true }, "at most 200 characters"],
    ] as const;
    for (const [args, error] of cases) expect(text(await f.action(args))).toMatch(new RegExp(`not sent: .*${error}`));
    expect(f.runtime.spawn).not.toHaveBeenCalled();
  });

  it("quotes untrusted lines and keeps window, element, and latest-image provenance", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    const state = await f.invoke("computer_state", { window: "w1", image: true }, "owner", "actor-a");
    expect(text(state).split("\n")).toEqual(['w1 "Test window" 100×100', 'view v1 100×100', 'e1 button "Line 1\\n\\"quoted\\"\\ne9 button\\u2028also\\u0085" [menu,"Custom \\"x\\""]', ' e2 textfield "Field" value="hello" focused', ' … 3 more']);
    expect(state.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    const point = { action: "click", x: 3, y: 5, view: "v1" };
    expect(text(await f.action(point, "actor-b"))).toContain("coordinates_need_image");
    expect((await f.action(point, "actor-a")).isError).toBe(false);
    expect(f.calls("act")[0]).toMatchObject({ x: 3, y: 5, processStartedAt: 100, expectedFrame: sample.frame });
    await f.invoke("computer_state", { window: "w1", image: true }, "owner", "actor-a");
    expect(text(await f.action(point, "actor-a"))).toContain("coordinates_need_image");
    f.rows[0] = { ...sample, frame: { ...sample.frame, x: 300 } };
    expect(text(await f.action({ ...point, view: "v2" }, "actor-a"))).toContain("coordinates_need_image");
    f.elements = f.elements.slice(1).map((e) => ({ ...e, ref: "e3" }));
    await f.invoke("computer_state", { window: "w1" });
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ error: { code: "stale_element", dispatch: "not_sent" } });
    expect(text(await f.action({ action: "click", target: "e2" }))).toContain("stale_element");
    expect(f.calls("act").at(-1)).toMatchObject({ ref: "e2" });
    f.rows = [{ ...sample, processStartedAt: 101 }];
    expect(text(await f.action({ action: "click", target: "e3" }))).toContain("This window is closed.");
    expect(text(await f.invoke("computer_apps", {}))).toContain("w2");
    expect(f.calls("act")).toHaveLength(2);
  });

  it("keeps an exposed ref through a filtered state and passes it through expand, verify, and targeted key", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    const everything = f.elements;
    f.elements = everything.slice(0, 1);
    const filtered = await f.invoke("computer_state", { window: "w1", find: "Line 1" });
    expect(text(filtered)).not.toContain(' e2 textfield');
    expect(text(await f.action({ action: "key", key: "a", target: "e2" }))).toContain("text_via_key");
    expect(f.calls("act")).toHaveLength(0);
    expect((await f.action({ action: "key", key: "Return", target: "e2" })).isError).toBe(false);
    expect(f.calls("act")).toHaveLength(1);
    expect(f.calls("act")[0]).toMatchObject({ action: "key", key: "Return", ref: "e2" });
    expect(text(await f.invoke("computer_verify", { window: "w1", expect: [{ target: "e2", value: "hello" }] }))).toBe("satisfied (1/1)");
    expect(f.calls("verify")[0]).toMatchObject({ expect: [{ ref: "e2", value: "hello" }] });
    f.elements = everything;
    expect(text(await f.invoke("computer_state", { window: "w1", expand: "e2" }))).toContain('e2 value="hello"');
    expect(f.calls("snapshot").at(-1)).toMatchObject({ expand: "e2" });
  });

  it("exposes new elements but not off-Space or untitled auxiliary windows in action changes", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    const noise = [
      { op: "+", window: { ...sample, windowId: 11, onCurrentSpace: false, title: "Other Space" } },
      { op: "+", window: { ...sample, windowId: 12, title: "" } },
    ];
    const dialog = { op: "+", window: { ...sample, windowId: 13, title: "Dialog" } };
    const reply = { sent: true, via: "event+focus", observation: "changes", changes: [], notes: [] };
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, windowsChanged: noise });
    expect(text(await f.action({ action: "click", target: "e1" }))).toContain("sent; effect unknown");
    const added = { op: "+", element: { ref: "e3", role: "AXButton", label: "New button", depth: 0 } };
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, changes: [added], windowsChanged: [...noise, dialog] });
    const visible = text(await f.action({ action: "click", target: "e1" }));
    expect(visible).toContain('+ e3 button "New button"');
    expect(visible.split("\n").filter((line) => line.startsWith("+ w"))).toEqual(['+ w2 "Dialog" — "Test" 100×100']);
    expect((await f.action({ action: "click", target: "e3" })).isError).toBe(false);
    expect(f.calls("act").at(-1)).toMatchObject({ ref: "e3" });
  });

  it("checks editable focus before touching the clipboard, always restores after dispatch, and never turns uncertain input into not-sent", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ editable: false });
    expect(text(await f.action({ action: "paste", target: "e2", text: "private" }))).toContain("no_editable_focus");
    expect(f.preparePaste).not.toHaveBeenCalled();
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ editable: true, focusedRef: "e2" }).mockResolvedValueOnce({ error: { code: "timeout", dispatch: "unknown" } });
    const uncertain = text(await f.action({ action: "paste", target: "e2", text: "private" }));
    expect(uncertain).toBe("paste e2: dispatch unknown: timeout — Check with computer_verify or computer_state; do not replay the action.\nclipboard: kept newer contents");
    // 일반 텍스트는 검증용으로만 헬퍼에 간다. 최근 호출 기록과 진단에는 남지 않는다.
    expect(f.calls("act")).toEqual([{ pid: 5, windowId: 10, processStartedAt: 100, ref: "e2", action: "key", key: "cmd+v", requireEditableFocus: true, text: "private" }]);
    expect(f.finish).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.service.recentCalls("owner"))).not.toContain("private");
    expect(JSON.stringify(f.diagnostic.mock.calls)).not.toContain("private");
  });

  it("verifies plain-text paste and Command+A only from helper facts and discloses the key-window click", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    const focusNote = "note: Focus signal sent only to the target; the app may treat its window as active. No foreground switch requested.";
    const clickNote = "note: Sent a click to the target field before the shortcut; the app or page may react to the click.";
    const reply = { sent: true, via: "event+focus", changes: [], observation: "none", notes: ["focus_record_used", "key_window_click"] };
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ editable: true, focusedRef: "e2" }).mockResolvedValueOnce({ ...reply, verified: "value_contains_text" });
    expect(text(await f.action({ action: "paste", target: "e2", text: "XYZ" }))).toBe(`paste e2 via event+focus: verified: e2 value contains the pasted text\n${focusNote}\n${clickNote}\nclipboard: kept newer contents`);
    expect(f.calls("act").at(-1)).toMatchObject({ key: "cmd+v", requireEditableFocus: true, text: "XYZ" });
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ editable: true, focusedRef: "e2" }).mockResolvedValueOnce(reply);
    await f.action({ action: "paste", target: "e2", text: "**XYZ**", format: "md" });
    expect(f.calls("act").at(-1)).not.toHaveProperty("text");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, verified: "selection_covers_all" });
    expect(text(await f.action({ action: "key", target: "e2", key: "cmd+a" }))).toBe(`key e2 via event+focus: verified: e2 selection covers all text\n${focusNote}\n${clickNote}`);
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, notes: ["focus_record_used"], observation: "unobservable" });
    expect(text(await f.action({ action: "key", target: "e2", key: "cmd+a" }))).toBe(`key e2 via event+focus: sent; effect unknown\n${focusNote}`);
  });

  it("passes the explicit foreground fallback to the helper and discloses the focus switch", async () => {
    const f = setup();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    const reply = { sent: true, via: "foreground", foregroundMs: 420, changes: [], observation: "unobservable", notes: ["foreground", "focus_restored"] };
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce(reply);
    expect(text(await f.action({ action: "click", target: "e1", foreground: true }))).toBe("click e1 via foreground: sent; effect unknown\nnote: App was brought to the front for 420ms; focus returned to the user's app.");
    expect(f.calls("act").at(-1)).toMatchObject({ action: "click", ref: "e1", foreground: true });
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ sent: true, via: "event+focus", changes: [], observation: "unobservable", notes: ["focus_record_used", "app_took_focus", "focus_restored"] });
    expect(text(await f.action({ action: "click", target: "e1" }))).toContain("note: The app brought itself to the front; focus was returned. If the input had no effect, foreground:true may reach it.");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, notes: ["foreground", "focus_not_restored"] });
    expect(text(await f.action({ action: "key", key: "cmd+delete", foreground: true }))).toContain("focus was NOT returned to the user's app; tell the user.");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ ...reply, notes: ["foreground"], foregroundMs: undefined });
    expect(text(await f.action({ action: "type", text: "ok", foreground: true }))).toContain("note: App was brought to the front; it was already in front.");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ error: { code: "user_busy", dispatch: "not_sent" } });
    expect(text(await f.action({ action: "click", target: "e1", foreground: true }))).toBe("click e1: not sent: user_busy — The user is typing or using the pointer. Retry shortly.");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ error: { code: "foreground_unsupported", dispatch: "not_sent", details: { reason: "sheet_keys" } } });
    expect(text(await f.action({ action: "key", key: "cmd+delete", foreground: true }))).toBe("key w1: not sent: foreground_unsupported — Keys cannot reach this sheet. Use its element ids from computer_state.");
  });

  it("returns unknown rather than success for stale, ambiguous, or incomplete verification", async () => {
    const f = setup();
    const verify = (expect: unknown[]) => f.invoke("computer_verify", { window: "w1", expect });
    expect(text(await verify([{}]))).toContain("not sent: invalid_params");
    expect(f.runtime.spawn).not.toHaveBeenCalled();
    await f.invoke("computer_apps", {});
    await f.invoke("computer_state", { window: "w1" });
    expect(text(await verify([{ target: "e9", exists: false }]))).toBe("unknown: #1 e9 is stale");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ status: "unknown", index: 0, reason: "ambiguous", waitedMs: 0 });
    expect(text(await verify([{ role: "button" }]))).toContain("matches multiple elements");
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ status: "unknown", index: 0, reason: "incomplete", waitedMs: 0 });
    expect(text(await verify([{ role: "button", exists: false }]))).toContain("incomplete tree");
    expect(f.calls("verify").at(-1)).toMatchObject({ expect: [{ role: "AXButton", exists: false }] });
    f.replies.mockResolvedValueOnce({ windows: f.rows }).mockResolvedValueOnce({ status: "unsatisfied", index: 0, actual: { field: "value", value: "hello" }, waitedMs: 2000 });
    expect(text(await verify([{ target: "e2", value: "hello fleet" }]))).toBe('unsatisfied: #1 e2 value "hello" ≠ "hello fleet" after 2000ms');
  });

  it("advertises the exact device tool schemas and holds both Objective session operations", async () => {
    const f = setup();
    const record = objective("a");
    const requests = { hold: vi.fn(async () => "declined" as const) };
    const host = createComputerUseMcpHost({ service: f.service, objectiveRecords: () => [record], requests, experimentEnabled: () => true });
    const { createToken, rpc, call, connection } = await connect(host);
    try {
      f.enable(false);
      expect(createToken("off")).toEqual([]);
      f.enable(true);
      const { token } = createToken("a")[0]!;
      const list = (await rpc(token, "tools/list")).result.tools;
      expect(list).toEqual(computerUseTools.map((t) => ({ ...t, description: `${t.description} Desktop calls may wait up to 4 min for device access in the Objective panel.` })));
      for (const op of ["status", "end"]) expect(text(await call(token, "computer_session", { op }))).toContain("declined_by_user");
      expect(requests.hold).toHaveBeenCalledTimes(2);
      expect(f.runtime.spawn).not.toHaveBeenCalled();
      record.computerUse = allowed;
      expect((await call(token, "computer_apps")).isError).toBe(false);
      connection.releaseSessionToken("a");
      expect((await rpc(token, "tools/call", { name: "computer_apps", arguments: {} })).error).toBeDefined();
      await f.service.stop();
      expect(f.calls("shutdown")).toHaveLength(1);
    } finally { await host.dispose(); }
  });

  it("files computer feedback without desktop authorization, omits the hold note, and hides it when switched off", async () => {
    const f = setup();
    const root = await mkdtemp(path.join(os.tmpdir(), "fleet-feedback-mcp-"));
    const record = objective("a");
    const requests = { hold: vi.fn(async () => "declined" as const) };
    let experiment = true;
    const host = createComputerUseMcpHost({ service: f.service, objectiveRecords: () => [record], requests, experimentEnabled: () => experiment, feedback: {
      store: createFeedbackStore({ root, toolset: "computer-use", prefix: "CU", now: () => new Date("2026-11-22T07:40:00Z") }), fleetVersion: "1.315.0",
    } });
    try {
      const { createToken, rpc, call } = await connect(host);
      const { token } = createToken("a")[0]!;
      const list = (await rpc(token, "tools/list")).result.tools;
      expect(list).toHaveLength(7);
      expect(list.at(-1)).toEqual(computerUseFeedbackTool);
      const fields = { tool: "computer_action", kind: "failure", summary: "Separate device issue" };
      expect(text(await call(token, "report_feedback", fields))).toBe("filed CU-20261122-0001");
      expect(f.runtime.spawn).not.toHaveBeenCalled();
      expect(requests.hold).not.toHaveBeenCalled();
      record.computerUse = allowed;
      await call(token, "computer_session", { op: "status" });
      expect(text(await call(token, "report_feedback", { ...fields, summary: "Other issue" }))).toBe("filed CU-20261122-0002");
      const ticket = await readFile(path.join(root, "feedback", "computer-use", "CU-20261122-0002.md"), "utf8");
      expect(ticket).toContain('recentCalls:\n  - "computer_session ok"');
      expect(ticket).toContain("objectiveId: a\nactor: a");
      experiment = false;
      expect((await rpc(token, "tools/list")).result.tools.map((tool: { name: string }) => tool.name)).not.toContain("report_feedback");
      const disabled = await rpc(token, "tools/call", { name: "report_feedback", arguments: fields });
      expect(disabled.result?.isError || disabled.error !== undefined).toBe(true);
    } finally {
      await host.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the plugin gate and sends the unmodified device descriptions and schemas without a hold note", async () => {
    const f = setup();
    let enabled = false;
    const host = createComputerUseMcpHost({ service: f.service, experimentEnabled: () => true });
    const plugin = host.connectPlugin({ enabled: () => enabled })!;
    const [caller, receiver] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "computer-use-contract", version: "1" });
    await (plugin.embeddedServer as unknown as { instance: McpServer }).instance.connect(receiver);
    await client.connect(caller);
    try {
      const listed = (await client.listTools()).tools.map(({ name, description, inputSchema: { $schema: _sdkDialect, ...inputSchema } }) => ({ name, description, inputSchema }));
      expect(listed).toEqual(computerUseTools);
      expect(JSON.stringify((await client.callTool({ name: "computer_apps", arguments: {} })).content)).toContain("plugin_not_authorized");
      expect(f.runtime.spawn).not.toHaveBeenCalled();
      enabled = true;
      expect((await client.callTool({ name: "computer_apps", arguments: {} })).isError).not.toBe(true);
    } finally { await client.close(); await host.dispose(); }
  });

  it("gives a resident caller the tools even when the switch is off, refuses each call until the person turns it on, and names its commodore", async () => {
    const f = setup();
    f.enable(false);
    let experiment = false;
    const host = createComputerUseMcpHost({ service: f.service, experimentEnabled: () => experiment });
    expect(host.connectPlugin({ enabled: () => true })).toBeNull();
    const plugin = host.connectPlugin({ enabled: () => true, resident: true, commodoreId: "commodore-1" })!;
    const [caller, receiver] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "computer-use-resident", version: "1" });
    await (plugin.embeddedServer as unknown as { instance: McpServer }).instance.connect(receiver);
    await client.connect(caller);
    try {
      expect((await client.listTools()).tools.map(({ name }) => name)).toEqual(computerUseTools.map(({ name }) => name));
      expect(JSON.stringify((await client.callTool({ name: "computer_apps", arguments: {} })).content)).toContain("experiment_disabled");
      expect(f.runtime.spawn).not.toHaveBeenCalled();
      experiment = true; f.enable(true);
      expect((await client.callTool({ name: "computer_apps", arguments: {} })).isError).not.toBe(true);
      const owner = f.service.activeOwner()!;
      expect(host.commodoreIdForOwner(owner)).toBe("commodore-1");
      expect(host.objectiveIdForOwner(owner)).toBeNull();
      await plugin.dispose();
      expect(host.commodoreIdForOwner(owner)).toBeNull();
    } finally { await client.close(); await host.dispose(); }
  });

  it("releases a shared group only after its last participant ends and does not share delivered views", async () => {
    const f = setup();
    const records = [objective("root", allowed), objective("peer")];
    const host = createComputerUseMcpHost({ service: f.service, objectiveRecords: () => records, experimentEnabled: () => true, useContext: (participantId) => ({ contextId: "root", participantId, shared: true }) });
    const { createToken, call } = await connect(host);
    try {
      const a = createToken("root")[0]!.token;
      const b = createToken("peer")[0]!.token;
      await call(a, "computer_apps");
      expect(text(await call(a, "computer_state", { window: "w1", image: true }))).toContain("view v1");
      expect(text(await call(b, "computer_action", { window: "w1", action: "click", x: 5, y: 5, view: "v1", reason: "test" }))).toContain("coordinates_need_image");
      expect(text(await call(a, "computer_session", { op: "end" }))).toBe("end: left; others still use the device");
      expect(f.calls("shutdown")).toHaveLength(0);
      expect(text(await call(b, "computer_session", { op: "end" }))).toBe("end: left; device released");
      expect(f.calls("shutdown")).toHaveLength(1);
    } finally { await host.dispose(); }
  });

  it("ends one computer-use request whether the panel or the approval route answers first", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "fleet-computer-approval-"));
    const approvals = createApprovalCore({ filePath: path.join(dir, "approvals.json") });
    const objectives: { id: string; computerUse?: { enabled: boolean; language: "en" | "ko" } }[] = [{ id: "op-a" }];
    let experiment = true;
    let ledger: ComputerUseLedger | null = null;
    const requests = createUseRequestBroker({ recheckMs: 60_000, computerLedger: () => ledger });
    const binding = bindComputerUseApprovals({
      core: approvals,
      experimentEnabled: () => experiment,
      language: () => "en",
      read: (id) => objectives.find((objective) => objective.id === id) as never ?? null,
      patch: (_id, input) => { objectives[0] = { ...objectives[0]!, ...input }; },
    });
    ledger = binding.ledger;
    let body: unknown;
    let replied = { status: 0, value: {} as { error?: string } };
    const router = createApprovalRouter({
      core: approvals,
      isAuthorized: () => true,
      readJsonBody: async () => body,
      writeJson: (_res, status, value) => { replied = { status, value: value as { error?: string } }; },
    });
    try {
      const held = requests.hold({ objectiveId: "op-a", capability: "computer", tool: "computer_session", authorized: () => objectives[0]?.computerUse?.enabled === true });
      const view = requests.list().requests.find((request) => request.capability === "computer");
      expect(view?.tools).toEqual(["computer_session"]);
      expect(approvals.snapshot().requests.map((request) => request.id)).toEqual([view!.id]);
      expect(approvals.snapshot().requests.some((request) => request.type !== "computer.use")).toBe(false);
      expect(requests.answer("op-a", view!.id, "always")).toEqual({ ok: true, capability: "computer" });
      expect(await held).toBe("always");
      expect(objectives[0]?.computerUse).toEqual({ enabled: true, language: "en" });
      expect(approvals.snapshot().requests).toEqual([]);
      expect(requests.list().requests).toEqual([]);
      body = { id: view!.id, decision: "always" };
      await router({ req: { method: "POST" } as never, res: {} as never, pathname: APPROVAL_ANSWER_PATH });
      expect(replied).toEqual({ status: 404, value: { error: "unknown_request" } });
      delete objectives[0]!.computerUse;
      experiment = false;
      const heldOff = requests.hold({ objectiveId: "op-a", capability: "computer", tool: "computer_apps", authorized: () => objectives[0]?.computerUse?.enabled === true });
      const offView = requests.list().requests.find((request) => request.capability === "computer");
      body = { id: offView!.id, decision: "always" };
      await router({ req: { method: "POST" } as never, res: {} as never, pathname: APPROVAL_ANSWER_PATH });
      expect(replied).toEqual({ status: 409, value: { error: "experiment_disabled" } });
      expect(approvals.snapshot().requests.map((request) => request.id)).toEqual([offView!.id]);
      expect(objectives[0]?.computerUse).toBeUndefined();
      expect(requests.answer("op-a", offView!.id, "deny")).toEqual({ ok: true, capability: "computer" });
      expect(await heldOff).toBe("declined");
    } finally {
      requests.dispose();
      binding.dispose();
      approvals.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });

});
