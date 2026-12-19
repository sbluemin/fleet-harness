import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FLEET_CHROME_LIMIT, FLEET_CHROME_PATH, type FleetChromeRequest, type FleetChromeCommand, type FleetChromeResult } from "@fleet-console/protocol/desktop";
import { createChromeRelay } from "./chrome-relay.js";
import { createChromeMcpHost, type FleetChromeBridge } from "./chrome-mcp.js";
import type { BrowserService } from "./service.js";
import type { BrowserScreenshotStore } from "./screenshot-store.js";

function makeFixture(options: {
  connected?: boolean;
  allowedUploadRoots?: readonly string[];
  accessPath?: "loopback" | "wsl";
  platform?: "darwin" | "win32" | "linux";
  runImpl?: (cmd: FleetChromeCommand, signal?: AbortSignal) => Promise<FleetChromeResult>;
} = {}) {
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
    availability: vi.fn(() => ({
      available: true,
      host: "local",
      executionHost: {
        managed: true,
        connected: true,
        status: "connected",
        hostLabel: null,
        platform: options.platform ?? process.platform,
        accessPath: options.accessPath ?? "loopback",
      },
    })),
    resolveActorLabel: () => "Agent",
    allowedUploadRoots: vi.fn(() => options.allowedUploadRoots ?? []),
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
  it("isolates concurrent participants and strips model-supplied owner/participant", async () => {
    const { host, calls } = makeFixture();
    const p1 = host.connectPlugin({ pluginId: "commodore", scopeId: "commodore:cmd-1", enabled: () => true });
    const p2 = host.connectPlugin({ pluginId: "task", scopeId: "session-2", enabled: () => true });
    expect(p1.toolNames).not.toContain("preview");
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
        actions: [{ name: "navigate", input: { url: "https://example.com", owner: "spoof" } }],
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

      // WSL cross-OS paths are never forwarded blindly to Windows Chrome.
      const wsl = makeFixture({ allowedUploadRoots: [allowedDir], accessPath: "wsl", platform: "win32" });
      const wp = wsl.host.connectPlugin({ pluginId: "task", scopeId: "s-wsl", enabled: () => true });
      const wAct = wp.tools.find((t) => t.name === "act")!;
      const wRes = await execTool(wAct, { action: "upload", target: { ref: "ref_1" }, files: [goodFile] });
      expect(wRes.isError).toBe(true);
      expect(JSON.parse(String(wRes.content[0]?.text)).error).toBe("browser_upload_path_denied");
      expect(wsl.calls).toHaveLength(0);
      await wsl.host.dispose();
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
      await reply(requests.shift()!, tab);
      expect(await compact).toBeUndefined();
      // Opening the lightbox skips the compact cooldown, but never a pending capture.
      const oversized = relay.previewFrame(id, expanded);
      expect(requests[0]!.command.input).toEqual({ frame: true, mode: "expanded", maxWidth: 1920, maxHeight: 1080 });
      const large = Buffer.concat([bytes.subarray(0, 3), Buffer.alloc(700 * 1024), bytes.subarray(2)]);
      await reply(requests.shift()!, { ...tab, data: large.toString("base64") });
      expect(await oversized).toBeUndefined();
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
