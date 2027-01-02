import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ClaudeSdk, ClaudeSessionRequest } from "@fleet-console/agent-runtime/claude";
import { ADMIRAL_BROWSER_SCOPE_ID } from "@fleet-console/protocol/features/admiral/shared/contracts";
import { createConsoleResidentAgentHost, residentBrowserBindings } from "../../execution/host/agent/console-resident.js";
import { createBrowserMcpHost } from "./mcp.js";
import { FLEET_CHROME_LIMIT, FLEET_CHROME_PATH, isFleetChromeRequest, type FleetChromeRequest, type FleetChromeCommand, type FleetChromeResult } from "@fleet-console/protocol/desktop";
import { createChromeRelay } from "./chrome-relay.js";
import { createChromeMcpHost, type FleetChromeBridge } from "./chrome-mcp.js";
import type { BrowserService } from "./service.js";
import type { BrowserScreenshotStore } from "./screenshot-store.js";

function makeFixture(options: {
  connected?: boolean;
  language?: "ko" | "en";
  allowedUploadRoots?: readonly string[];
  delivery?: "path" | "transfer" | "unsupported";
  runImpl?: (cmd: FleetChromeCommand, signal?: AbortSignal) => Promise<FleetChromeResult>;
} = {}) {
  const calls: FleetChromeCommand[] = [];
  let connected = options.connected ?? true;
  const offered = new Map<string, string>();
  const chrome: FleetChromeBridge = {
    attached: () => true, connected: () => connected,
    uploads: {
      delivery: () => options.delivery ?? "path",
      offer: (file) => { const id = `file-${offered.size + 1}`; offered.set(id, file); return { id, name: path.basename(file) }; },
      withdraw: (files) => { for (const { id } of files) offered.delete(id); },
    },
    run: async (cmd, signal) => {
      calls.push(cmd);
      if (options.runImpl) return options.runImpl(cmd, signal);
      return { value: { ok: true, action: cmd.action } };
    },
  };
  const service = {
    availability: vi.fn(() => ({
      available: true,
      host: "local",
      executionHost: {
        managed: true,
        connected: true,
        status: "connected",
        hostLabel: null,
        platform: process.platform,
        accessPath: "loopback",
      },
    })),
    resolveActorLabel: () => "Agent",
    allowedUploadRoots: vi.fn(() => options.allowedUploadRoots ?? []),
    agentCall: vi.fn(),
    navigate: vi.fn(),
    interrupt: vi.fn(),
    endAgentSession: vi.fn(),
    forgetParticipant: vi.fn(),
    dispose: vi.fn(),
    closeOwner: vi.fn(async () => {}),
  } as unknown as BrowserService;
  const screenshots = {
    save: vi.fn(() => "/tmp/chrome-shot.jpg"),
    release: vi.fn(),
    cleanup: vi.fn(),
  } as unknown as BrowserScreenshotStore;
  const host = createChromeMcpHost({
    chrome,
    service,
    screenshots,
    objectiveRecords: () => [
      { id: "obj-a", commodoreId: "cmd-1" } as any,
      { id: "member", commodoreId: "cmd-2" } as any,
      { id: "obj-b", commodoreId: "deleted" } as any,
    ],
    useContext: (id) => ({ contextId: id === "member" ? "obj-a" : id, participantId: `part:${id}` }),
    commodoreExists: (id) => id === "cmd-1" || id === "cmd-2",
    commodoreLabel: () => "크롬",
    consoleId: () => "console-1",
    language: () => options.language ?? "en",
  });
  return { host, chrome, calls, offered, service, screenshots, setConnected: (v: boolean) => { connected = v; } };
}

type ToolTextResult = { content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean };

function execTool(tool: { execute: (args: unknown, context: { readonly cwd: string; readonly signal?: AbortSignal }) => Promise<unknown> }, args: unknown) {
  return tool.execute(args, { cwd: "" }) as Promise<ToolTextResult>;
}

describe("fleet-chrome MCP host", () => {
  it("binds group authority to verified callers and rejects spoofed scopes and arguments", async () => {
    const { host, calls } = makeFixture();
    const enabled = () => true;
    expect(() => host.connectPlugin({ pluginId: "admiral", scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled })).toThrow("chrome_scope_invalid");
    expect(() => host.connectAdmiralPlugin({ scopeId: "commodore:cmd-1", enabled })).toThrow("chrome_scope_invalid");
    expect(() => host.connectPlugin({ pluginId: "commodore", scopeId: "commodore:deleted", enabled })).toThrow("chrome_scope_invalid");
    const p1 = host.connectPlugin({ pluginId: "commodore", scopeId: "commodore:cmd-1", enabled: () => true });
    const p2 = host.connectPlugin({ pluginId: "task", scopeId: ADMIRAL_BROWSER_SCOPE_ID, enabled: () => true });
    expect(p1.toolNames).not.toContain("preview");
    const nav1 = p1.tools.find((t) => t.name === "navigate")!;
    const nav2 = p2.tools.find((t) => t.name === "navigate")!;

    const evilRes = await execTool(nav1, { url: "https://a.example", groupTitle: "🔍 Check A", owner: "evil", participant: "evil",
      groupKey: ADMIRAL_BROWSER_SCOPE_ID, groupLabel: "Admiral", restrictToGroup: false, spaceId: "default" });
    expect(evilRes.isError).toBe(true);
    expect(JSON.parse(String(evilRes.content[0]?.text)).error).toBe("chrome_arguments_invalid");
    expect(calls).toHaveLength(0);

    await execTool(nav1, { url: "https://a.example", groupTitle: "🔍 Check A" });
    await execTool(nav2, { url: "https://b.example", groupTitle: "🧪 Check B" });

    // Each navigate lists the group's tabs first, under the same authority.
    const [listing, first, , second] = calls;
    expect(listing).toEqual({ ...first, action: "tabs_context", input: {} });
    expect(first).toEqual({
      action: "navigate",
      input: { url: "https://a.example", groupTitle: "🔍 Check A" },
      owner: "commodore:cmd-1",
      participant: "commodore-session:commodore:cmd-1",
      groupKey: "commodore:cmd-1", groupLabel: "크롬", restrictToGroup: false,
    });
    expect(second?.owner).toMatch(/^plugin-chrome:/);
    expect(second?.groupKey).toBe(second?.owner);
    const request = (extra: object) => isFleetChromeRequest({ id: "r", command: { ...first, ...extra } });
    expect(request({})).toBe(true);
    expect(request({ groupKey: 1 })).toBe(false);
    expect(request({ groupLabel: "a".repeat(257) })).toBe(false);
    expect(request({ restrictToGroup: "false" })).toBe(false);
    expect(second?.participant).not.toBe(first?.participant);
    expect(second?.input).toEqual({ url: "https://b.example", groupTitle: "🧪 Check B" });

    p1.endTurn();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[4]).toMatchObject({ action: "release", owner: "commodore:cmd-1", participant: "commodore-session:commodore:cmd-1" });

    await host.revokeCommodore("cmd-1");
    expect(calls.at(-1)).toMatchObject({ action: "cleanup", input: { scope: "group" }, groupKey: "commodore:cmd-1" });
    expect((await execTool(nav1, { url: "https://a.example" })).isError).toBe(true);
    await host.dispose();
  });

  it("keeps Commodore and Admiral Chrome tools callable across turns after an offline start", async () => {
    const { host, service, screenshots, calls, setConnected } = makeFixture({ connected: false, language: "ko" });
    const browser = createBrowserMcpHost({ service, screenshots, objectiveRecords: () => [] });
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-chrome-resident-"));
    try {
      for (const [role, scopeId] of [["commodore", "commodore:cmd-1"], ["admiral", ADMIRAL_BROWSER_SCOPE_ID]] as const) {
        setConnected(false);
        const client = new Client({ name: "chrome-contract", version: "1" });
        const prompts = new PassThrough({ objectMode: true });
        const replies: unknown[] = [];
        const events: unknown[] = [];
        let turnSeq = 0;
        const openSession = vi.fn(async (request: ClaudeSessionRequest) => {
          expect(request.allowedTools).toContain("mcp__fleet-chrome__tabs_context");
          const server = request.mcpServers?.["fleet-chrome"] as unknown as { instance: McpServer };
          const [caller, receiver] = InMemoryTransport.createLinkedPair();
          await server.instance.connect(receiver);
          await client.connect(caller);
          expect((await client.listTools()).tools.map((tool) => tool.name)).toContain("tabs_context");
          return {
            send: (input: string) => prompts.write(input),
            close: () => prompts.end(),
            async *[Symbol.asyncIterator]() {
              for await (const _ of prompts) {
                const callId = `tc-${++turnSeq}`;
                yield { type: "assistant", message: { content: [{ type: "tool_use", id: callId, name: "mcp__fleet-chrome__tabs_context", input: {} }] } };
                const result = await client.callTool({ name: "tabs_context", arguments: {} });
                replies.push({ isError: result.isError, body: JSON.parse((result.content as { text: string }[])[0]!.text) });
                yield { type: "user", message: { content: [{ type: "tool_result", tool_use_id: callId, is_error: result.isError === true, content: result.content }] } };
                yield { type: "result", is_error: false };
              }
            },
          };
        });
        const agent = createConsoleResidentAgentHost({
          ...residentBrowserBindings(role, { browserMcp: browser, chromeMcp: host }),
          runtimes: { homes: { resolve: async () => ({ home: cwd }), revision: () => 0 } },
          resolveExecutablePath: async () => "/unused/claude",
          createSdk: async () => ({ openSession, dispose: async () => {} }) as unknown as ClaudeSdk,
        });
        try {
          const session = await agent.createSession({
            model: "sonnet", systemPrompt: "test", settlement: "result", cwd, callerSessionId: scopeId, tools: { browser: { scopeId } },
            onEvent: (event) => { events.push(event); },
          });
          const before = calls.length;
          await session.send("offline");
          expect(replies[0]).toMatchObject({ isError: true, body: { error: "chrome_disconnected", retryable: false } });
          expect(events).toContainEqual({ kind: "tool-end", id: "tc-1", name: "mcp__fleet-chrome__tabs_context", isError: true, error: "chrome_disconnected" });
          expect(calls).toHaveLength(before);
          expect(service.agentCall).not.toHaveBeenCalled();
          setConnected(true);
          await session.send("connected");
          expect(replies[1]).toMatchObject({ isError: false, body: { ok: true, action: "tabs_context" } });
          expect(events).toContainEqual({ kind: "tool-end", id: "tc-2", name: "mcp__fleet-chrome__tabs_context", isError: false });
          expect(openSession).toHaveBeenCalledTimes(1);
          expect(calls[before]).toMatchObject({
            groupKey: scopeId, groupLabel: role === "admiral" ? "제독" : "크롬", restrictToGroup: false,
            owner: role === "admiral" ? expect.stringMatching(/^plugin-chrome:/) : scopeId,
            participant: `${role}-session:${scopeId}`,
          });
        } finally {
          await agent.dispose();
          if (role === "admiral") {
            expect(calls.at(-1)).toMatchObject({ action: "cleanup", input: {}, groupKey: scopeId, owner: expect.stringMatching(/^plugin-chrome:/) });
          }
          await client.close();
        }
      }
    } finally {
      await Promise.all([browser.dispose(), host.dispose(), fs.rm(cwd, { recursive: true, force: true })]);
    }
  });

  it("keeps the Objective MCP token issued offline usable when Chrome reconnects", async () => {
    const { host, setConnected, calls } = makeFixture({ connected: false });
    const connection = host.connect();
    try {
      const [endpoint] = (await connection.getEndpoint()).servers;
      const [session] = connection.issueSessionToken({ label: "chat:obj-a", cwd: process.cwd() });
      expect(session?.name).toBe("fleet-chrome");
      const call = async (token = session!.token) => {
        const response = await fetch(endpoint!.url, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tabs_context", arguments: {} } }),
        });
        const { result } = await response.json() as { result: { content: [{ text: string }] } };
        return JSON.parse(result.content[0].text);
      };
      expect(await call()).toMatchObject({ error: "chrome_disconnected" });
      setConnected(true);
      expect(await call()).toMatchObject({ ok: true, action: "tabs_context" });
      const shared = { owner: "obj-a", groupKey: "commodore:cmd-1", groupLabel: "크롬", restrictToGroup: true };
      expect(calls.at(-1)).toMatchObject({ ...shared, participant: "part:obj-a" });
      const [member] = connection.issueSessionToken({ label: "chat:member", cwd: process.cwd() });
      await call(member!.token);
      expect(calls.at(-1)).toMatchObject({ ...shared, participant: "part:member" });
      const [orphan] = connection.issueSessionToken({ label: "chat:obj-b", cwd: process.cwd() });
      await call(orphan!.token);
      expect(calls.at(-1)).toMatchObject({ owner: "obj-b", groupKey: "objective:obj-b", restrictToGroup: true });
    } finally {
      await host.dispose();
    }
  });

  it("gives the shared group to one participant at a time and never drops a displaced one into its own group", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { host, calls } = makeFixture({ runImpl: async () => ({ value: { tabs: [] } }) });
    const connect = (id: string) => {
      const session = host.connectPlugin({ pluginId: "commodore", scopeId: `commodore:${id}`, enabled: () => true });
      const call = async (name: string, args: unknown = {}) =>
        JSON.parse(String((await execTool(session.tools.find((tool) => tool.name === name)!, args)).content[0]?.text));
      return { session, call, participant: `commodore-session:commodore:${id}` };
    };
    const shared = { owner: "fleet:shared:console-1", groupKey: "fleet:shared:console-1", restrictToGroup: true };
    try {
      const a = connect("cmd-1");
      const b = connect("cmd-2");
      await a.call("navigate", { url: "https://a.example" });
      expect(await a.call("tabs_context", { shared: true })).toEqual({ tabs: [], shared: true });
      expect(calls.at(-1)).toMatchObject({ ...shared, action: "tabs_context", input: {}, participant: a.participant });
      expect(calls).toContainEqual({ action: "release", input: { reason: "shared" }, owner: "commodore:cmd-1", participant: a.participant });
      expect(await b.call("tabs_context", { shared: true })).toMatchObject({ error: "chrome_shared_in_use", holder: "크롬 · Agent", retryAfterSeconds: 600 });
      const refusedAt = Date.now();
      expect(host.sharedNotice("commodore:cmd-2", refusedAt)).toBe(false);
      expect(host.sharedNotice("commodore:cmd-1", refusedAt)).toBeNull();
      expect(host.sharedNotice("commodore:cmd-2", refusedAt - 1)).toBeNull();
      await a.call("tabs_context", { shared: false });
      expect(host.sharedNotice("commodore:cmd-2", refusedAt)).toBe(true);
      await a.call("tabs_context", { shared: true });
      expect(host.sharedNotice("commodore:cmd-2", refusedAt)).toBeNull();
      await b.call("navigate", { url: "https://b.example" });
      expect(calls.at(-1)).toMatchObject({ owner: "commodore:cmd-2", groupKey: "commodore:cmd-2", restrictToGroup: false });

      // The claim outlives a turn and an uncontended idle period.
      a.session.endTurn();
      expect(calls).toContainEqual({ action: "release", input: { reason: "turn" }, owner: "fleet:shared:console-1", participant: a.participant });
      vi.advanceTimersByTime(601_000);
      await a.call("observe");
      expect(calls.at(-1)).toMatchObject(shared);
      expect(await b.call("tabs_context", { shared: true })).toMatchObject({ error: "chrome_shared_in_use" });

      vi.advanceTimersByTime(601_000);
      expect(await b.call("tabs_context", { shared: true })).toMatchObject({ shared: true });
      const sent = calls.length;
      expect(await a.call("navigate", { url: "https://a.example" })).toMatchObject({ error: "chrome_shared_lost" });
      expect(await a.call("tabs_context")).toMatchObject({ error: "chrome_shared_lost" });
      expect(await b.call("browser_batch", { actions: [{ name: "tabs_context", input: { shared: false } }] })).toMatchObject({ error: "chrome_shared_in_batch" });
      expect(calls).toHaveLength(sent);
      expect(await a.call("tabs_context", { shared: false })).toEqual({ tabs: [] });
      expect(calls.at(-1)).toMatchObject({ groupKey: "commodore:cmd-1", restrictToGroup: false });

      // A deleted holder frees the group without closing its tabs.
      await host.revokeCommodore("cmd-2");
      expect(calls.filter((command) => command.action === "cleanup").every((command) => command.groupKey === "commodore:cmd-2")).toBe(true);
      expect(await a.call("tabs_context", { shared: true })).toMatchObject({ shared: true });
    } finally {
      await host.dispose();
      vi.useRealTimers();
    }
  });

  it("continues a free tab at the same address without navigating it, and never takes over a busy or ungrouped one", async () => {
    const url = "https://app.example/form";
    const group = "Fleet · 크롬";
    const open = (id: string, extra = {}) => ({ id, title: id, url, groupTitle: group, busy: false, ...extra });
    let tabs: object[] = [];
    let currentTabId: string | null = null;
    let selectError: string | undefined;
    let releasing: Promise<void> | undefined;
    let page = {};
    const answer = (action: string, input: Record<string, unknown>): FleetChromeResult => {
      if (action === "tabs_context") return { value: { tabs, currentTabId, activeGroup: group } };
      if (action === "tabs_select") return selectError ? { error: selectError } : { value: { tabId: input.tabId, url, ...page } };
      return { value: action === "tabs_create" ? { tabId: "new", url: input.url } : { ok: true } };
    };
    const { host, calls } = makeFixture({ runImpl: async ({ action, input }) => {
      if (action === "release" && releasing) {
        await releasing;
        currentTabId = null;
      }
      if (action !== "browser_batch") return answer(action, input as Record<string, unknown>);
      const actions = (input as { actions: { name: string; input: Record<string, unknown> }[] }).actions;
      return { value: { results: actions.map((step, index) => ({ index, name: step.name, ...answer(step.name, step.input) })), completed: actions.length } };
    } });
    const session = host.connectPlugin({ pluginId: "commodore", scopeId: "commodore:cmd-1", enabled: () => true });
    const run = async (name: string, args: unknown) => {
      calls.length = 0;
      return JSON.parse(String((await execTool(session.tools.find((tool) => tool.name === name)!, args)).content[0]?.text));
    };
    const sent = () => calls.map((command) => command.action);
    try {
      const busy = open("busy", { busy: true });
      const dragged = open("dragged", { groupTitle: null });
      const sibling = open("sibling", { url: "https://www.app.example/list" });
      tabs = [busy, dragged, sibling, open("free"), open("elsewhere", { url: "https://other.example/" })];
      expect(await run("navigate", { url, groupTitle: "Task" })).toMatchObject({ tabId: "free", reused: true, note: expect.stringContaining("not reloaded") });
      expect(sent()).toEqual(["tabs_context", "tabs_select"]);
      expect(calls[1]).toMatchObject({ input: { tabId: "free", groupTitle: "Task" }, groupKey: "commodore:cmd-1" });

      const batch = { actions: [{ name: "tabs_context" }, { name: "navigate", input: { url } }, { name: "observe" }] };
      expect((await run("browser_batch", batch)).results[1]).toMatchObject({ name: "navigate", value: { tabId: "free", reused: true } });
      expect(JSON.stringify(calls)).not.toContain('"navigate"');

      // A sleeping tab has no page to operate. An active one may hold a person's input, so it is never reloaded.
      page = { active: false, overlayReason: "restricted_page" };
      expect(await run("navigate", { url })).toMatchObject({ tabId: "free", reused: true });
      expect(calls.at(-1)).toMatchObject({ action: "navigate", input: { tabId: "free", url: "reload" } });
      page = { active: true, overlayReason: "restricted_page" };
      await run("navigate", { url });
      expect(sent()).toEqual(["tabs_context", "tabs_select"]);
      // The page can also move on between the listing and the selection.
      page = { url: "https://app.example/login" };
      expect(await run("navigate", { url })).toMatchObject({ tabId: "new", url, reused: false });
      page = {};

      // Another participant can claim the tab between the listing and the selection.
      selectError = "tab_in_use";
      expect(await run("navigate", { url })).toMatchObject({ tabId: "new", reused: false });
      expect(sent()).toEqual(["tabs_context", "tabs_select", "tabs_create"]);
      selectError = undefined;

      tabs = [busy, dragged, sibling];
      const opened = await run("navigate", { url });
      expect(opened).toMatchObject({ tabId: "new", reused: false });
      expect(opened.relatedTabs.map((tab: { tabId: string }) => tab.tabId)).toEqual(["busy", "dragged", "sibling"]);

      tabs = [open("free")];
      expect(await run("tabs_create", { url })).toMatchObject({ tabId: "new", relatedTabs: [{ tabId: "free", busy: false }] });
      expect(sent()).toEqual(["tabs_context", "tabs_create"]);

      currentTabId = "selected";
      expect(await run("navigate", { url })).toEqual({ ok: true });
      expect(sent()).toEqual(["tabs_context", "navigate"]);

      currentTabId = "free";
      expect(await run("navigate", { url })).toMatchObject({ reused: true, tabId: "free" });
      expect(sent()).toEqual(["tabs_context", "tabs_select"]);
      await run("navigate", { url: "reload" });
      expect(sent()).toEqual(["navigate"]);

      // Legacy extensions finish clearing the selection asynchronously.
      let finish!: () => void;
      releasing = new Promise<void>((resolve) => { finish = resolve; });
      session.endTurn();
      const next = run("tabs_context", {});
      await new Promise((resolve) => setImmediate(resolve));
      finish();
      expect(await next).toMatchObject({ currentTabId: null });
    } finally {
      await host.dispose();
    }
  });

  it("returns file paths for every screenshot in an Objective's batch", async () => {
    const shot = { data: "/9j/2Q==", width: 800, height: 600 };
    const { host, screenshots } = makeFixture({
      runImpl: async () => ({ value: { completed: 4, results: [
        { index: 0, name: "capture", value: shot },
        { index: 1, name: "act", value: { ok: true, screenshot: shot } },
        { index: 2, name: "computer", value: shot },
        { index: 3, name: "javascript_tool", value: { data: "page data" } },
      ] } }),
    });
    const connection = host.connect();
    try {
      const [endpoint] = (await connection.getEndpoint()).servers;
      const [session] = connection.issueSessionToken({ label: "chat:obj-a", cwd: process.cwd() });
      const response = await fetch(endpoint!.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session!.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
          name: "browser_batch", arguments: { actions: [{ name: "capture" }] },
        } }),
      });
      const { result } = await response.json() as { result: { content: { text: string }[] } };
      expect(result.content).toHaveLength(1);
      const saved = expect.stringContaining("Saved locally: /tmp/chrome-shot.jpg");
      expect(JSON.parse(result.content[0]!.text).results.map((step: { value: unknown }) => step.value))
        .toEqual([saved, { ok: true, screenshot: saved }, saved, { data: "page data" }]);
      expect(screenshots.save).toHaveBeenCalledTimes(3);
    } finally {
      await host.dispose();
    }
  });

  it("cleans up only the revoked objective owner and forwards browser_batch", async () => {
    const { host, calls, service, screenshots } = makeFixture();
    const p = host.connectPlugin({ pluginId: "task", scopeId: "s-batch", enabled: () => true });
    const batch = p.tools.find((t) => t.name === "browser_batch")!;
    const res = await execTool(batch, {
      actions: [
        { name: "navigate", input: { url: "https://example.com" } },
        { name: "observe", input: {} },
      ],
      compact_tabs: true,
    });
    expect(res.isError).toBe(false);
    expect(calls[1]?.action).toBe("browser_batch");
    expect(calls[1]?.input).toEqual({
      actions: [
        { name: "navigate", input: { url: "https://example.com" } },
        { name: "observe", input: {} },
      ],
      compact_tabs: true,
    });

    await host.revokeObjective("obj-a");
    expect(calls.at(-1)).toEqual({ action: "cleanup", input: {}, owner: "obj-a", participant: "obj-a" });
    expect((screenshots as any).release).toHaveBeenCalledWith("obj-a");
    expect((service as any).closeOwner).not.toHaveBeenCalled();
    await host.dispose();
  });

  it("refuses conditions Chrome would skip and report as matched, before any page action", async () => {
    const { host, calls } = makeFixture();
    const p = host.connectPlugin({ pluginId: "task", scopeId: "s-condition", enabled: () => true });
    const run = async (name: string, args: unknown) => {
      const res = await execTool(p.tools.find((t) => t.name === name)!, args);
      return res.isError ? JSON.parse(String(res.content[0]?.text)) as { error: string; message: string } : null;
    };
    const click = { action: "click", target: { selector: "#save" } };
    const untargeted = { text_contains: "Saved" };

    expect(await run("wait_for", { condition: untargeted })).toMatchObject({ error: "chrome_condition_invalid", message: expect.stringContaining("requires target") });
    expect(await run("wait_for", { condition: { ...untargeted, url_contains: "/done" } })).toMatchObject({ error: "chrome_condition_invalid" });
    expect(await run("wait_for", { condition: {} })).toMatchObject({ error: "chrome_condition_invalid" });
    expect(await run("act", { ...click, expect: untargeted })).toMatchObject({ error: "chrome_condition_invalid" });
    expect(await run("browser_batch", { actions: [{ name: "act", input: click }, { name: "wait_for", input: { condition: untargeted } }] }))
      .toMatchObject({ error: "chrome_condition_invalid", message: expect.stringContaining("Step 2 (wait_for)") });
    expect(calls).toHaveLength(0);

    expect(await run("act", { ...click, expect: { ...untargeted, target: { selector: "#status" }, url_contains: "/done" } })).toBeNull();
    expect(await run("wait_for", { condition: { network_idle_ms: 500 } })).toBeNull();
    expect(calls).toHaveLength(2);
    await host.dispose();
  });

  it("rejects responses larger than the 8 MiB protocol limit", async () => {
    const huge = "x".repeat(FLEET_CHROME_LIMIT + 10);
    const { host } = makeFixture({ runImpl: async () => ({ value: huge }) });
    const p = host.connectPlugin({ pluginId: "task", scopeId: "s-big", enabled: () => true });
    const txt = p.tools.find((t) => t.name === "get_page_text")!;
    const res = await execTool(txt, {});
    expect(res.isError).toBe(true);
    expect(JSON.parse(String(res.content[0]?.text)).error).toBe("response_too_large");
    await host.dispose();
  });

  it("maps javascript_tool timeouts to actionable refusals for background and foreground tabs", async () => {
    let replyError = "chrome_eval_timeout_background: timed out";
    const { host } = makeFixture({ runImpl: async () => ({ error: replyError }) });
    const p = host.connectPlugin({ pluginId: "task", scopeId: "s-eval-timeout", enabled: () => true });
    const js = p.tools.find((t) => t.name === "javascript_tool")!;

    const bgRes = await execTool(js, { code: "await new Promise(requestAnimationFrame)" });
    expect(bgRes.isError).toBe(true);
    expect(JSON.parse(String(bgRes.content[0]?.text))).toMatchObject({
      error: "chrome_eval_timeout_background",
      reason: "chrome_eval_timeout_background",
      retryable: false,
      agentInstruction: expect.stringMatching(/still usable.*not cancelled.*requestAnimationFrame/i),
    });

    replyError = "chrome_eval_timeout";
    const fgRes = await execTool(js, { code: "await new Promise(() => {})" });
    expect(fgRes.isError).toBe(true);
    expect(JSON.parse(String(fgRes.content[0]?.text))).toMatchObject({
      error: "chrome_eval_timeout",
      reason: "chrome_eval_timeout",
      retryable: false,
      agentInstruction: expect.stringMatching(/still usable.*not cancelled/i),
    });
    await host.dispose();
  });

  it("enforces upload root, symlink, and WSL checks directly and inside browser_batch", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-chrome-upload-"));
    const allowedDir = path.join(tmp, "allowed");
    const outsideDir = path.join(tmp, "outside");
    await fs.mkdir(allowedDir, { recursive: true });
    await fs.mkdir(outsideDir, { recursive: true });
    const goodFile = path.join(allowedDir, "ok.txt");
    const badFile = path.join(outsideDir, "secret.txt");
    const escapeLink = path.join(allowedDir, "escape.txt");
    await fs.writeFile(goodFile, "hello", "utf8");
    await fs.writeFile(badFile, "secret", "utf8");
    await fs.symlink(badFile, escapeLink);
    const realGoodFile = await fs.realpath(goodFile);

    try {
      const { host, calls } = makeFixture({ allowedUploadRoots: [allowedDir] });
      const p = host.connectPlugin({ pluginId: "task", scopeId: "s-upload", enabled: () => true });
      const act = p.tools.find((t) => t.name === "act")!;
      const batch = p.tools.find((t) => t.name === "browser_batch")!;

      // Direct upload outside allowed root is rejected before reaching chrome.run.
      const outsideRes = await execTool(act, { action: "upload", target: { ref: "ref_1" }, files: [badFile] });
      expect(outsideRes.isError).toBe(true);
      expect(JSON.parse(String(outsideRes.content[0]?.text)).error).toBe("browser_upload_path_denied");

      // Symlink escape is rejected.
      const linkRes = await execTool(act, { action: "upload", target: { ref: "ref_1" }, files: [escapeLink] });
      expect(linkRes.isError).toBe(true);
      expect(JSON.parse(String(linkRes.content[0]?.text)).error).toBe("browser_upload_path_denied");

      // Batch bypass attempt with upload outside allowed root is rejected.
      const batchUploadRes = await execTool(batch, {
        actions: [{ name: "act", input: { action: "upload", target: { ref: "ref_1" }, files: [badFile] } }],
      });
      expect(batchUploadRes.isError).toBe(true);
      expect(JSON.parse(String(batchUploadRes.content[0]?.text)).error).toBe("browser_upload_path_denied");

      // Batch with nested caller-field injection or nested browser_batch is rejected.
      const batchEvilRes = await execTool(batch, {
        actions: [{ name: "navigate", input: { url: "https://example.com", groupKey: "commodore:cmd-1", restrictToGroup: false } }],
      });
      expect(batchEvilRes.isError).toBe(true);
      expect(JSON.parse(String(batchEvilRes.content[0]?.text)).error).toBe("chrome_arguments_invalid");
      const batchNestRes = await execTool(batch, {
        actions: [{ name: "browser_batch", input: { actions: [] } }],
      });
      expect(batchNestRes.isError).toBe(true);
      expect(JSON.parse(String(batchNestRes.content[0]?.text)).error).toBe("chrome_arguments_invalid");
      expect(calls).toHaveLength(0);

      // Valid file inside allowed root succeeds with canonical realpath.
      const okRes = await execTool(act, { action: "upload", target: { ref: "ref_1" }, files: [goodFile] });
      expect(okRes.isError).toBe(false);
      expect(calls[0]?.input).toEqual({ action: "upload", target: { ref: "ref_1" }, files: [realGoodFile] });
      await host.dispose();

      // Chrome on another system gets an id to fetch, never this machine's path, and only while the call runs.
      const during: (string | undefined)[] = [];
      const remote = makeFixture({
        allowedUploadRoots: [allowedDir], delivery: "transfer",
        runImpl: async (cmd) => { during.push(remote.offered.get(cmd.uploads?.[0]?.id ?? "")); return { value: {} }; },
      });
      const rAct = remote.host.connectPlugin({ pluginId: "task", scopeId: "s-remote", enabled: () => true }).tools.find((t) => t.name === "act")!;
      expect((await execTool(rAct, { action: "upload", target: { ref: "ref_1" }, files: [badFile] })).isError).toBe(true);
      expect(remote.calls).toHaveLength(0);
      expect((await execTool(rAct, { action: "upload", target: { ref: "ref_1" }, files: [goodFile] })).isError).toBe(false);
      expect(remote.calls[0]).toMatchObject({ input: { files: ["file-1"] }, uploads: [{ id: "file-1", name: "ok.txt" }] });
      expect(during).toEqual([realGoodFile]);
      expect(remote.offered.size).toBe(0);
      await remote.host.dispose();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("Fleet Chrome preview lifecycle", () => {
  it("preserves live control across timeouts, drops stale captures and stops on release, tab closure or disconnect", async () => {
    vi.useFakeTimers();
    const requests: FleetChromeRequest[] = [];
    const changed = vi.fn();
    let channel = "";
    let body: unknown;
    const relay = createChromeRelay({
      isLoopbackListener: () => true,
      managerGate: () => "ok",
      readJsonBody: async <T>() => body as T,
      writeJson: (_response, code) => { throw new Error(String(code)); },
      encodeSseData(event, data) {
        if (event === "ready") channel = String(data);
        else requests.push(data as FleetChromeRequest);
        return "";
      },
      onPreviewChange: changed,
    });
    const route = async (method: string, payload?: object) => {
      body = { channel, ...payload };
      const events = new EventEmitter();
      const res = Object.assign(events, {
        write: () => true,
        writeHead() { return this; },
        end() { events.emit("close"); },
      }) as unknown as ServerResponse;
      await relay.route({ req: { method } as IncomingMessage, res, pathname: FLEET_CHROME_PATH });
    };
    const status = (version: string, connected = true) => route("POST", {
      status: { installed: true, connected, version, availableVersion: version, platform: "darwin", error: null, activeGroup: null },
    });
    const reply = (request: FleetChromeRequest, value: unknown) => route("POST", { id: request.id, result: { value } });
    const caller = { owner: "objective", participant: "member" };
    const context = { actorLabel: "Member", spaceId: "commodore:cmd-1" };
    const control = (signal?: AbortSignal) => relay.run({ action: "navigate", input: {}, ...caller }, signal, context);
    const tab = { tabId: "private-tab" };
    const start = async () => {
      const running = control();
      const [command, early] = requests.splice(0);
      await reply(command!, {});
      await running;
      await reply(early!, { tabId: "stale" });
      expect(relay.previews()).toEqual([]);
      await reply(requests.shift()!, tab);
      const [preview] = relay.previews();
      expect(preview).toEqual({
        ...context, ownerId: caller.owner, participantId: caller.participant, tabId: expect.any(String),
        source: "chrome", title: "Chrome", url: "", action: null,
      });
      expect(preview!.tabId).not.toBe(tab.tabId);
      return preview!.tabId;
    };
    try {
      await route("GET");
      await status("0.1.1");
      const legacy = control();
      await reply(requests.shift()!, {});
      await legacy;
      expect(requests).toEqual([]);
      await status("0.1.2");
      const id = await start();
      const bytes = Buffer.from([255, 216, 255, 217]);
      const capture = relay.previewFrame(id);
      expect(requests[0]!.command).toEqual({
        ...caller, action: "preview", input: { frame: true, mode: "compact", maxWidth: 480, maxHeight: 480 },
      });
      const expanded = { mode: "expanded", maxWidth: "1920", maxHeight: "1080" };
      expect(await relay.previewFrame(id, expanded)).toBeUndefined();
      expect(requests).toHaveLength(1);
      await reply(requests.shift()!, { ...tab, data: bytes.toString("base64") });
      expect(await capture).toEqual(bytes);
      await vi.advanceTimersByTimeAsync(400);
      expect(await relay.previewFrame(id)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(75);
      const compact = relay.previewFrame(id, { mode: "unknown", maxWidth: "9999", maxHeight: "320" });
      expect(requests[0]!.command.input).toEqual({ frame: true, mode: "compact", maxWidth: 640, maxHeight: 320 });
      await reply(requests.shift()!, { ...tab, activity: "input" });
      expect(await compact).toBeUndefined();
      expect(relay.previews()[0]).toMatchObject({ tabId: id, chromeActivity: "input" });
      // Opening the lightbox skips the compact cooldown, but never a pending capture.
      const oversized = relay.previewFrame(id, expanded);
      expect(requests[0]!.command.input).toEqual({ frame: true, mode: "expanded", maxWidth: 1920, maxHeight: 1080 });
      const large = Buffer.concat([bytes.subarray(0, 3), Buffer.alloc(700 * 1024), bytes.subarray(2)]);
      await reply(requests.shift()!, { ...tab, activity: "private page text", data: large.toString("base64") });
      expect(await oversized).toBeUndefined();
      expect(relay.previews()[0]?.chromeActivity).toBeUndefined();
      expect(await relay.previewFrame(id, expanded)).toBeUndefined();
      expect(requests).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(190);
      const switched = relay.previewFrame(id, expanded);
      await reply(requests.shift()!, { tabId: "other", data: bytes.toString("base64") });
      expect(await switched).toBeNull();
      const other = relay.previews()[0]!.tabId;
      expect(other).not.toBe(id);
      await vi.advanceTimersByTimeAsync(200);
      const late = relay.previewFrame(other);
      const stale = requests.shift()!;
      const release = relay.run({ action: "release", input: {}, ...caller });
      expect(relay.previews()).toEqual([]);
      expect(await late).toBeNull();
      await reply(requests.shift()!, {});
      await release;
      const fresh = await start();
      expect(fresh).not.toBe(id);
      await reply(stale, { ...tab, data: bytes.toString("base64") });
      expect(await relay.previewFrame(other)).toBeNull();
      expect(relay.previews()[0]?.tabId).toBe(fresh);
      // The relay maps the preview deadline's abort to chrome_cancelled.
      const delayed = relay.previewFrame(fresh, expanded);
      await route("POST", { id: requests.shift()!.id, result: { error: "chrome_cancelled" } });
      expect(await delayed).toBeUndefined();
      expect(relay.previews()[0]?.tabId).toBe(fresh);
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests[0]?.command.input).toEqual({ frame: false });
      await route("POST", { id: requests.shift()!.id, result: { error: "timeout" } });
      expect(relay.previews()[0]?.tabId).toBe(fresh);
      await vi.advanceTimersByTimeAsync(1000);
      await reply(requests.shift()!, tab);
      const recovered = relay.previewFrame(fresh, expanded);
      await reply(requests.shift()!, { ...tab, data: bytes.toString("base64") });
      expect(await recovered).toEqual(bytes);
      await vi.advanceTimersByTimeAsync(1000);
      await reply(requests.shift()!, null);
      expect(relay.previews()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toEqual([]);
      const abort = new AbortController();
      const running = control(abort.signal);
      await reply(requests.pop()!, tab);
      expect(relay.previews()).toHaveLength(1);
      abort.abort();
      await running;
      expect(relay.previews()).toEqual([]);
      await reply(requests.shift()!, {});
      const cleaned = await start();
      const cleanup = relay.run({ action: "cleanup", input: {}, owner: caller.owner, participant: caller.owner });
      expect(await relay.previewFrame(cleaned)).toBeNull();
      await reply(requests.shift()!, {});
      await cleanup;
      const last = await start();
      const disconnected = relay.previewFrame(last);
      await status("0.1.2", false);
      expect(await disconnected).toBeNull();
      expect(relay.previews()).toEqual([]);
      expect(changed).toHaveBeenCalled();
    } finally {
      relay.dispose();
      vi.useRealTimers();
    }
  });
});
