import { describe, expect, it, vi } from "vitest";
import { FLEET_CHROME_LIMIT, type FleetChromeCommand, type FleetChromeResult } from "@fleet-console/protocol/desktop";
import { CHROME_MCP_INSTRUCTIONS, CHROME_TOOL_SPECS, createChromeMcpHost, type FleetChromeBridge } from "./chrome-mcp.js";
import { BROWSER_MCP_INSTRUCTIONS } from "./tools.js";
import type { BrowserService } from "./service.js";
import type { BrowserScreenshotStore } from "./screenshot-store.js";

function makeFixture(options: { connected?: boolean; runImpl?: (cmd: FleetChromeCommand, signal?: AbortSignal) => Promise<FleetChromeResult> } = {}) {
  const calls: FleetChromeCommand[] = [];
  let connected = options.connected ?? true;
  const chrome: FleetChromeBridge = {
    connected: () => connected,
    run: async (cmd, signal) => {
      calls.push(cmd);
      if (options.runImpl) return options.runImpl(cmd, signal);
      return { value: { ok: true, action: cmd.action } };
    },
  };
  const service = {
    availability: vi.fn(() => ({ available: true, host: "local" })),
    agentCall: vi.fn(),
    navigate: vi.fn(),
    closeOwner: vi.fn(),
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
      { id: "obj-b", commodoreId: "cmd-1" } as any,
    ],
    useContext: (id) => ({ contextId: id, participantId: `part:${id}` }),
    language: () => "en",
  });
  return { host, chrome, calls, service, screenshots, setConnected: (v: boolean) => { connected = v; } };
}

type ToolTextResult = { content: readonly Readonly<Record<string, unknown>>[]; isError?: boolean };

function execTool(tool: { execute: (args: unknown, context: { readonly cwd: string; readonly signal?: AbortSignal }) => Promise<unknown> }, args: unknown) {
  return tool.execute(args, { cwd: "" }) as Promise<ToolTextResult>;
}

describe("fleet-chrome MCP host", () => {
  it("pairs fleet-browser and fleet-chrome selection criteria on the first line", () => {
    const fbFirst = BROWSER_MCP_INSTRUCTIONS.split("\n")[0]!;
    const fcFirst = CHROME_MCP_INSTRUCTIONS.split("\n")[0]!;
    expect(fbFirst).toContain("fleet-browser");
    expect(fbFirst).toContain("fleet-chrome");
    expect(fcFirst).toContain("fleet-chrome");
    expect(fcFirst).toContain("fleet-browser");
    expect(fcFirst.toLowerCase()).toContain("never switch");
  });

  it("isolates concurrent participants and strips model-supplied owner/participant", async () => {
    const { host, calls } = makeFixture();
    const p1 = host.connectPlugin({ pluginId: "commodore", scopeId: "commodore:cmd-1", enabled: () => true });
    const p2 = host.connectPlugin({ pluginId: "task", scopeId: "session-2", enabled: () => true });
    const nav1 = p1.tools.find((t) => t.name === "navigate")!;
    const nav2 = p2.tools.find((t) => t.name === "navigate")!;

    const evilRes = await execTool(nav1, { url: "https://a.example", groupTitle: "🔍 Check A", owner: "evil", participant: "evil" });
    expect(evilRes.isError).toBe(true);
    expect(JSON.parse(String(evilRes.content[0]?.text)).error).toBe("chrome_arguments_invalid");
    expect(calls).toHaveLength(0);

    await execTool(nav1, { url: "https://a.example", groupTitle: "🔍 Check A" });
    await execTool(nav2, { url: "https://b.example", groupTitle: "🧪 Check B" });

    expect(calls[0]).toEqual({
      action: "navigate",
      input: { url: "https://a.example", groupTitle: "🔍 Check A" },
      owner: "commodore:cmd-1",
      participant: "commodore-session:commodore:cmd-1",
    });
    expect(calls[1]?.owner).not.toBe(calls[0]?.owner);
    expect(calls[1]?.participant).not.toBe(calls[0]?.participant);
    expect(calls[1]?.input).toEqual({ url: "https://b.example", groupTitle: "🧪 Check B" });

    p1.endTurn();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls[2]).toMatchObject({ action: "release", owner: "commodore:cmd-1", participant: "commodore-session:commodore:cmd-1" });

    await host.dispose();
  });

  it("refuses disconnected calls without falling back to fleet-browser", async () => {
    const { host, service, calls, setConnected } = makeFixture({ connected: false });
    const p = host.connectPlugin({ pluginId: "task", scopeId: "s1", enabled: () => true });
    const obs = p.tools.find((t) => t.name === "observe")!;

    const res = await execTool(obs, {});
    expect(res.isError).toBe(true);
    const body = JSON.parse(String(res.content[0]?.text));
    expect(body.error).toBe("chrome_disconnected");
    expect(body.retryable).toBe(false);
    expect(calls).toHaveLength(0);
    expect((service as any).agentCall).not.toHaveBeenCalled();

    setConnected(true);
    await p.dispose();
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
    expect(calls[0]?.action).toBe("browser_batch");
    expect(calls[0]?.input).toEqual({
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

  it("exposes 20 compact Chrome tool definitions without handoff", () => {
    expect(CHROME_TOOL_SPECS).toHaveLength(20);
    expect(CHROME_TOOL_SPECS.some((s) => s.id === "handoff")).toBe(false);
    expect(CHROME_TOOL_SPECS.some((s) => s.id === "browser_batch")).toBe(true);
    const serialized = JSON.stringify({
      name: "fleet-chrome",
      instructions: CHROME_MCP_INSTRUCTIONS,
      tools: CHROME_TOOL_SPECS.map((s) => ({ name: s.id, description: s.description, inputSchema: s.parameters })),
    });
    // Compact Chrome server JSON should be far smaller than Mission 2's 36,546-byte copy.
    expect(Buffer.byteLength(serialized, "utf8")).toBeLessThan(15_000);
  });
});
