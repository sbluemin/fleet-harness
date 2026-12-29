import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DesktopRecordCommand, DesktopRecordReply } from "@fleet-console/protocol/desktop";
import { createBrowserMcpHost } from "../../features/browser/host/mcp.js";
import { recordingPoster } from "../../features/execution/shared/recording.js";
import { createRecordMcpHost } from "../../features/record/host/mcp.js";
import { readSharedEvidence } from "../../features/objectives/host/evidence.js";

import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import { afterEach, expect, it, vi } from "vitest";

import { createMcpHttpTransport } from "../../core/host/transport/mcp-http.js";
import { buildAntigravityRuntimeInputs } from "../../features/execution/host/runtime-inputs/antigravity.js";
import type { ConsoleMcpTool } from "../../features/execution/shared/tools.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function startTransport() {
  let origin = "";
  const transport = createMcpHttpTransport(() => origin);
  const listener = http.createServer((req, res) => {
    if (!transport.handle(req, res)) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
  cleanups.push(async () => {
    await transport.dispose();
    listener.closeAllConnections();
    await new Promise<void>((resolve) => listener.close(() => resolve()));
  });
  return transport.transport;
}

async function rpc(endpoint: RuntimeMcpEndpoint | undefined, method: string, params: Record<string, unknown> = {}) {
  if (endpoint?.transport !== "http") throw new Error("expected http endpoint");
  const response = await fetch(endpoint.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(endpoint.headers ?? {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) as { result?: Record<string, unknown> } };
}

const ONE_LINE = String.raw`^[^\u0000-\u001f\u007f]+$`;
const ONE_LINE_AGY = String.raw`^[^\x00-\x1f\x7f]+$`;

it("hands Fleet tools to agy as their own MCP servers, with original names, schemas, instructions, validation and lifetime", async () => {
  const transport = await startTransport();
  const calls: unknown[] = [];
  const signals: AbortSignal[] = [];
  const tools: ConsoleMcpTool[] = [
    {
      name: "followup",
      description: "Record a follow-up.",
      inputSchema: { type: "object", properties: { text: { type: "string", pattern: ONE_LINE } }, required: ["text"], additionalProperties: false },
      antigravityInputSchema: { type: "object", properties: { text: { type: "string", pattern: ONE_LINE_AGY } }, required: ["text"], additionalProperties: false },
      execute: async (args, context) => { calls.push(args); signals.push(context.signal!); return { content: [{ type: "text", text: "recorded" }], isError: false }; },
    },
    ...Array.from({ length: 40 }, (_, index): ConsoleMcpTool => ({
      name: `bulk_${index}`, description: `Bulk tool ${index}.`, inputSchema: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: "ok" }], isError: false }),
    })),
  ];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const built = await buildAntigravityRuntimeInputs({
    servedMcpServers: [{ name: "fleet-commander", url: "http://127.0.0.1:1/mcp/fleet-commander", headers: [{ name: "Authorization", value: "Bearer served" }] }],
    embeddedToolGroups: [{ name: "fleet-browser", tools, instructions: "Browser instructions." }, { name: "fleet-empty", tools: [] }],
    // An external server that reuses a Fleet name does not displace the Fleet one.
    externalMcpServers: { "fleet-browser": { type: "http", url: "https://external.invalid/mcp" }, pdfm: { type: "http", url: "https://pdfm.invalid/mcp" } },
  }, { transport, label: "agy-session", cwd: process.cwd() });
  cleanups.push(() => built.dispose());

  // No lazy-loading proxy: every server keeps its own name; served servers pass through untouched.
  expect(built.mcp.map((endpoint) => endpoint.name)).toEqual(["fleet-commander", "fleet-browser", "pdfm"]);
  expect(built.mcp[0]).toEqual({ name: "fleet-commander", transport: "http", url: "http://127.0.0.1:1/mcp/fleet-commander", headers: { Authorization: "Bearer served" } });
  expect(built).not.toHaveProperty("lazyMcp");
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"fleet-browser" skipped'));

  const browser = built.mcp[1];
  const init = await rpc(browser, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  expect(init.body.result?.instructions).toBe("Browser instructions.");

  // The whole list goes over as-is (agy defers it itself), with the agy variant of a conflicting schema.
  const listed = (await rpc(browser, "tools/list")).body.result?.tools as { name: string; inputSchema: Record<string, unknown> }[];
  expect(listed.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
  expect(JSON.stringify(listed[0]!.inputSchema)).toContain(JSON.stringify(ONE_LINE_AGY).slice(1, -1));
  expect(JSON.stringify(listed[0]!.inputSchema)).not.toContain(JSON.stringify(ONE_LINE).slice(1, -1));

  // Arguments are still checked against the original schema before the tool runs.
  const bad = await rpc(browser, "tools/call", { name: "followup", arguments: { text: "a\u0001b" } });
  expect(bad.body.result).toMatchObject({ isError: true });
  expect(calls).toEqual([]);
  const good = await rpc(browser, "tools/call", { name: "followup", arguments: { text: "check build" } });
  expect(good.body.result).toMatchObject({ content: [{ type: "text", text: "recorded" }] });
  expect(calls).toEqual([{ text: "check build" }]);

  // Closing the session ends the token and aborts the tool's lifetime signal.
  await built.dispose();
  expect(signals[0]!.aborted).toBe(true);
  expect((await rpc(browser, "tools/list")).status).not.toBe(200);
});

it("keeps recordings and cancellation with the calling turn and returns sealable evidence only to objective participants", async () => {
  const transport = await startTransport();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "fleet-record-")));
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const shared = path.join(root, "shared");
  fs.mkdirSync(shared);
  const ids = ["commander", "member"];
  const browser = createBrowserMcpHost({
    service: { availability: () => ({ available: true }), interrupt() {}, endAgentSession() {}, forgetParticipant() {}, dispose() {} } as never,
    screenshots: { cleanup() {} } as never,
    objectiveRecords: () => ids.map((id) => ({ id, commodoreId: "team" })) as never,
    useContext: (participantId) => ({ participantId, contextId: "commander" }),
  });
  cleanups.push(() => browser.dispose());
  // Two 2x2 lossless frames, red and blue. No real browser, Desktop or encoder is involved.
  const webpBase64 = "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAEAAAEAAMgAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAMgAAAJWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA=";
  const calls: { participantId: string; ownerId: string; action: DesktopRecordCommand["action"] }[] = [];
  let available = false;
  const host = createRecordMcpHost({
    transport, dataDir: root, available: () => available, isParticipant: (id) => ids.includes(id),
    evidenceDirectory: (id) => id === "member" ? shared : null,
    computerUse: { record: async () => { throw new Error("unexpected computer access"); } },
    browser: { async record({ participantId, ownerId }, { command }): Promise<DesktopRecordReply> {
      calls.push({ participantId, ownerId, action: command.action });
      if (command.action !== "stop") {
        if (participantId === "commander" && calls.filter((c) => c.participantId === "commander" && c.action === "start").length === 2) {
          throw new Error("record_timeout");
        }
        return { status: command.action === "start" ? "started" : "cancelled" };
      }
      if (participantId === "member") {
        const stopCount = calls.filter((c) => c.participantId === "member" && c.action === "stop").length;
        return stopCount === 1
          ? { status: "stopped", webpBase64, width: 2, height: 2, frames: 2, durationMs: 1200, maxCaptureGapMs: 717, captureGaps: [{ atMs: 120, durationMs: 717 }], truncated: true, truncatedReason: "capture_timeout" }
          : { status: "stopped", webpBase64, width: 2, height: 2, frames: 2, durationMs: 1200, truncated: true };
      }
      return { status: "stopped", webpBase64, width: 2, height: 2, frames: 2, durationMs: 1200, maxCaptureGapMs: 65 };
    } },
  });
  cleanups.push(() => host.dispose());
  const turns = new Map(ids.map((id) => [id, new AbortController()]));
  const clips: { id: string; bytes: Buffer; signal: AbortSignal }[] = [];
  const connection = host.connect(browser.connect(), undefined, (id) => turns.get(id)?.signal, (id, bytes, signal) => {
    clips.push({ id, bytes, signal });
    return undefined;
  });
  const issue = (id: string) => connection.issueSessionToken({ label: `chat:${id}`, cwd: root, inputSchema: "antigravity", abortOnCallDisconnect: true });
  const resident = browser.connectPlugin({ pluginId: "commodore", scopeId: "commodore:team", enabled: () => true });
  const session = new AbortController();
  const turn = new AbortController();
  const bind = () => host.bindCommodore(resident, undefined, session.signal, () => turn.signal);
  expect(bind()).toBeNull();
  expect(issue("member")).toEqual([]);
  available = true;
  expect(issue("unknown")).toEqual([]);
  const endpoint = (await connection.getEndpoint()).servers[0]!;
  const open = (id: string) => ({ ...endpoint, transport: "http" as const, headers: { Authorization: `Bearer ${issue(id)[0]!.token}` } });
  const member = open("member"), commander = open("commander");
  const built = await buildAntigravityRuntimeInputs({ embeddedToolGroups: [bind()!] }, { transport, label: "resident", cwd: root });
  cleanups.push(() => built.dispose());
  const commodore = built.mcp[0]!;
  const call = async (server: RuntimeMcpEndpoint, name: string) => {
    const result = (await rpc(server, "tools/call", { name, arguments: name === "start" ? { target: "browser" } : {} })).body.result!;
    return JSON.parse((result.content as { text: string }[])[0]!.text);
  };
  expect(await call(member, "start")).toMatchObject({ status: "started" });
  expect(calls[0]).toEqual({ participantId: "member", ownerId: "commander", action: "start" });
  expect(await call(commander, "stop")).toMatchObject({ error: "record_not_started" });
  const clip = await call(member, "stop");
  expect(clip.path).toBe(path.join(shared, clip.evidencePath));
  expect(clip.maxCaptureGapMs).toBe(717);
  expect(clip.captureGaps).toEqual([{ atMs: 120, durationMs: 717 }]);
  expect(clip.truncated).toBe(true);
  expect(clip.truncatedReason).toBe("capture_timeout");
  expect(clip.reason).toContain("timed out");
  expect(clip.warning).toContain("timed out");
  expect(clip.warning).toContain("717ms at 120ms");
  expect(clips).toEqual([{ id: "member", bytes: Buffer.from(webpBase64, "base64"), signal: turns.get("member")!.signal }]);
  const poster = recordingPoster(clips[0]!.bytes);
  expect(poster?.toString("latin1", 8, 16)).toBe("WEBPVP8L");
  expect(poster?.includes("ANMF")).toBe(false);
  await expect(readSharedEvidence(clip.path, shared)).resolves.toMatchObject({ mediaType: "image/webp", data: Buffer.from(webpBase64, "base64") });
  await call(commander, "start");
  turns.get("commander")!.abort();
  expect(calls.at(-1)).toMatchObject({ participantId: "commander", action: "cancel" });
  turns.set("commander", new AbortController());
  expect(await call(commander, "start")).toMatchObject({ error: "record_timeout", message: expect.stringContaining("timed out") });
  expect(await call(member, "start")).toMatchObject({ status: "started" });
  const timedOutClip = await call(member, "stop");
  expect(timedOutClip).toMatchObject({ truncated: true });
  expect(timedOutClip.truncatedReason).toBeUndefined();
  expect(timedOutClip.reason).toContain("Recording timed out");
  expect(timedOutClip.warning).toContain("recording timed out");
  connection.releaseSessionToken("chat:member");
  expect((await rpc(member, "tools/list")).status).not.toBe(200);
  expect(fs.existsSync(clip.path)).toBe(true);
  await call(commodore, "start");
  const temp = await call(commodore, "stop");
  expect(calls.at(-1)).toMatchObject({ ownerId: "commodore:team", action: "stop" });
  expect(temp.maxCaptureGapMs).toBe(65);
  expect(temp.captureGaps).toBeUndefined();
  expect(temp.warning).toBeUndefined();
  turn.abort();
  expect(fs.existsSync(temp.path)).toBe(true);
  session.abort();
  expect(fs.existsSync(temp.path)).toBe(false);
});

it("queues overlapping record starts until a slot opens, reports distinct busy reasons on timeout, and aborts waiters cleanly", async () => {
  const transport = await startTransport();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "fleet-record-queue-")));
  const shared = path.join(root, "shared");
  fs.mkdirSync(shared);
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  const ids = ["commander", "member", "helper"];
  const browser = createBrowserMcpHost({
    service: { availability: () => ({ available: true }), interrupt() {}, endAgentSession() {}, forgetParticipant() {}, dispose() {} } as never,
    screenshots: { cleanup() {} } as never,
    objectiveRecords: () => ids.map((id) => ({ id, commodoreId: "team" })) as never,
    useContext: (participantId) => ({ participantId, contextId: "commander" }),
  });
  cleanups.push(() => browser.dispose());
  const webpBase64 = "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAEAAAEAAMgAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAMgAAAJWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA=";
  let activeId: string | null = null;
  let forceBusyError: string | null = null;
  const actions: Array<{ participantId: string; action: DesktopRecordCommand["action"] }> = [];
  const host = createRecordMcpHost({
    transport, dataDir: root, available: () => true, isParticipant: (id) => ids.includes(id),
    evidenceDirectory: () => shared,
    activeWaitMs: 180,
    fullWaitMs: 60,
    pollIntervalMs: 20,
    computerUse: { record: async () => { throw new Error("unexpected computer access"); } },
    browser: { async record({ participantId }, { command }): Promise<DesktopRecordReply> {
      actions.push({ participantId, action: command.action });
      if (command.action === "start") {
        if (forceBusyError) throw new Error(forceBusyError);
        if (activeId) throw new Error("record_busy_active");
        activeId = command.id;
        return { status: "started" };
      }
      if (command.action === "cancel") {
        if (activeId === command.id) activeId = null;
        return { status: "cancelled" };
      }
      if (activeId === command.id) activeId = null;
      return { status: "stopped", webpBase64, width: 2, height: 2, frames: 2, durationMs: 200 };
    } },
  });
  cleanups.push(() => host.dispose());
  const turns = new Map(ids.map((id) => [id, new AbortController()]));
  const connection = host.connect(browser.connect(), undefined, (id) => turns.get(id)?.signal);
  const endpoint = (await connection.getEndpoint()).servers[0]!;
  const open = (id: string) => ({
    ...endpoint, transport: "http" as const,
    headers: { Authorization: `Bearer ${connection.issueSessionToken({ label: `chat:${id}`, cwd: root, inputSchema: "antigravity", abortOnCallDisconnect: true })[0]!.token}` },
  });
  const member = open("member"), commander = open("commander"), helper = open("helper");
  const call = async (server: RuntimeMcpEndpoint, name: string) => {
    const result = (await rpc(server, "tools/call", { name, arguments: name === "start" ? { target: "browser" } : {} })).body.result!;
    return { isError: result.isError === true, body: JSON.parse((result.content as { text: string }[])[0]!.text) };
  };

  // Overlapping start waits until active recording stops, then starts immediately.
  expect(await call(member, "start")).toMatchObject({ isError: false, body: { status: "started" } });
  const queued = call(commander, "start");
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(await call(member, "stop")).toMatchObject({ isError: false });
  const started = await queued;
  expect(started.isError).toBe(false);
  expect(started.body).toMatchObject({ status: "started" });
  expect(typeof started.body.waitedMs).toBe("number");

  // While commander is still active, a waiting turn that aborts exits cleanly without remote cancel.
  const cancelsBefore = actions.filter((a) => a.participantId === "helper" && a.action === "cancel").length;
  const abortedWait = call(helper, "start");
  await new Promise((resolve) => setTimeout(resolve, 35));
  turns.get("helper")!.abort();
  expect(await abortedWait).toMatchObject({ isError: true, body: { error: "record_cancelled" } });
  expect(actions.filter((a) => a.participantId === "helper" && a.action === "cancel")).toHaveLength(cancelsBefore);

  // Timeout while another recording remains active reports record_busy_active + retryAfterSeconds.
  const activeTimeout = await call(member, "start");
  expect(activeTimeout.isError).toBe(true);
  expect(activeTimeout.body).toMatchObject({ error: "record_busy_active", reason: "another_recording_active" });
  expect(activeTimeout.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  expect(activeTimeout.body.retryAfterSeconds).toBeLessThanOrEqual(10);
  expect(activeTimeout.body.message).toContain("Retry in about");
  expect(await call(commander, "stop")).toMatchObject({ isError: false });

  // Timeout when 3 unretrieved recordings fill retention reports record_busy_full + retryAfterSeconds.
  forceBusyError = "record_busy_full";
  const fullTimeout = await call(member, "start");
  expect(fullTimeout.isError).toBe(true);
  expect(fullTimeout.body).toMatchObject({ error: "record_busy_full", reason: "unretrieved_recordings_full" });
  expect(fullTimeout.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  expect(fullTimeout.body.retryAfterSeconds).toBeLessThanOrEqual(120);
  expect(fullTimeout.body.message).toContain("unretrieved recordings");
});
