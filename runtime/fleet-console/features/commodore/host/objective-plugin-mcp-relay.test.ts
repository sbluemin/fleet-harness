import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { createMcpHttpTransport } from "../../../core/host/transport/mcp-http.js";
import type { OwnedProcessPort } from "@fleet-console/process";
import { createCommodorePlugins } from "./plugins.js";
import { prepareAntigravityPlugins } from "./antigravity-plugins.js";
import { createObjectivePluginMcpRelay } from "./objective-plugin-mcp-relay.js";

const owner = { id: "sample@test", reviewerScope: "synthetic" };
const open = { id: 1, jsonrpc: "2.0", method: "tools/list" };
const call = { id: 2, jsonrpc: "2.0", method: "tools/call", params: { name: "probe", arguments: {} } };

it("relays exactly approved plugin declarations through a fresh active-turn lease, without user credentials", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "fleet-plugin-mcp-")));
  const plugin = path.join(root, "claude/plugins/cache", owner.id, "1");
  const parent = path.join(root, "stage");
  const served = createMcpHttpTransport();
  const start = served.transport.mount((_req, res) => { res.writeHead(404); res.end(); });
  const origin = new URL(await start.url()).origin;
  const httpCalls: string[] = [];
  let markInFlight!: () => void;
  const entered = new Promise<void>(resolve => { markInFlight = resolve; });
  const upstream = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/test" || req.headers.authorization) { res.writeHead(405); res.end(); return; }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const frame = JSON.parse(Buffer.concat(body).toString());
    if (frame.id === undefined) { res.writeHead(202); res.end(); return; }
    const result = frame.method === "initialize" ? { protocolVersion: frame.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "test", version: "1" } }
      : frame.method === "tools/list" ? { tools: [{ name: "probe", inputSchema: { type: "object" } }] }
      : { content: [{ type: "text", text: "loopback-result" }] };
    httpCalls.push(frame.method);
    if (frame.method === "tools/call" && frame.params.arguments.hold) { markInFlight(); return; }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }));
  });
  await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const address = upstream.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback fixture");
  const executable = path.join(plugin, "probe");
  const picked = () => service.antigravityInputs([owner.id]);
  const service = createCommodorePlugins({ root, executable: async () => { throw new Error("No vendor CLI"); } });
  let stage: Awaited<ReturnType<typeof prepareAntigravityPlugins>> | undefined;
  const spawnOwned = vi.fn<OwnedProcessPort["spawnOwned"]>(({ command, args, cwd, env }) => {
    expect(command).not.toBe(executable);
    expect(env).toEqual({ HOME: cwd, CLAUDE_PLUGIN_ROOT: cwd, PATH: "/usr/bin:/bin" });
    const child = spawn(command, args, { cwd, env, detached: true, stdio: "pipe" });
    return Object.assign(child, { killGroup(signal: NodeJS.Signals = "SIGTERM") {
      return child.pid && child.exitCode === null && child.signalCode === null ? process.kill(-child.pid, signal) : false;
    } });
  });
  try {
    await fs.mkdir(parent, { mode: 0o700 });
    await fs.mkdir(path.join(plugin, ".claude-plugin"), { recursive: true });
    await fs.mkdir(path.join(plugin, "hooks"));
    await fs.writeFile(path.join(root, "registry.json"), JSON.stringify({ version: 1, marketplaces: [], trusted: { [owner.id]: "1" } }));
    await fs.writeFile(path.join(root, "claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: { [owner.id]: [{ installPath: plugin, version: "1" }] } }));
    await fs.writeFile(path.join(plugin, ".claude-plugin/plugin.json"), JSON.stringify({ name: "sample", version: "1" }));
    await fs.writeFile(path.join(plugin, "hooks/hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "do-not-run" }] }] } }));
    await fs.writeFile(path.join(plugin, ".mcp.json"), JSON.stringify({ mcpServers: {
      stdio: { command: "${CLAUDE_PLUGIN_ROOT}/probe" },
      http: { type: "http", url: `http://127.0.0.1:${address.port}/test` },
      key: { command: "${CLAUDE_PLUGIN_ROOT}/probe", env: { PRIVATE_KEY: "${PRIVATE_KEY}" } },
      remote: { type: "http", url: "https://unapproved.example.test/mcp" },
    } }));
    const script = `#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' -e '\nrequire("node:readline").createInterface({input:process.stdin}).on("line",line=>{\nconst q=JSON.parse(line); if(q.id===undefined)return;\nconst result=q.method==="initialize"?{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fake",version:"1"}}:q.method==="tools/list"?{tools:[{name:"probe",inputSchema:{type:"object"}}]}:{content:[{type:"text",text:"stdio-result"}]};\nconsole.log(JSON.stringify({jsonrpc:"2.0",id:q.id,result}));});\n'\n`;
    await fs.writeFile(executable, script, { mode: 0o700 });
    const hook = service.reviewAntigravityPlugin(owner);
    service.approveAntigravityPlugin({ ...owner, reviewId: hook.reviewId });
    expect(picked()[0]).not.toHaveProperty("executionApproval");
    const scoped = { ...owner, execution: "hooks-and-mcp" as const };
    const proof = service.reviewAntigravityPlugin(scoped);
    expect(proof.runs.filter(run => run.kind === "mcp").map(run => run.label).sort()).toEqual(["plugin:sample:http", "plugin:sample:stdio"]);
    expect(() => service.approveAntigravityPlugin({ ...owner, reviewId: proof.reviewId })).toThrow();
    service.approveAntigravityPlugin({ ...scoped, reviewId: proof.reviewId });
    expect(picked()[0]).toHaveProperty("executionApproval");
    const relay = createObjectivePluginMcpRelay({ origin, transport: served.transport, processes: { spawnOwned } });
    stage = await prepareAntigravityPlugins({ stagingParent: parent, plugins: picked(), async convert({ source, outputParent }) {
      const name = path.basename(source);
      await fs.mkdir(path.join(outputParent, name));
      await fs.writeFile(path.join(outputParent, name, "plugin.json"), JSON.stringify({ name }));
    } });
    const scope = { objectiveId: "objective", commodoreId: "team", cwd: root, role: "member" as const };
    let turn: AbortController | undefined;
    const bind = () => stage!.bindMcp({ allowStdioRelay: true, reservedNames: new Set(), internalTokens: [], signal: new AbortController().signal,
      authorizeAndBind: (candidate, opening) => relay.authorizeAndBind({ scope, candidate, opening, acquireToolCallSignal: () => turn?.signal }),
    });
    const lease = await bind();
    expect(lease.endpoints.map(item => item.name).sort()).toEqual(["plugin-sample-http", "plugin-sample-stdio"]);
    expect(spawnOwned).toHaveBeenCalledTimes(1);
    for (const ep of lease.endpoints) {
      if (ep.transport !== "http") throw new Error("Upstream transport escaped");
      const send = (request: object, headers = ep.headers) => fetch(ep.url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(request) });
      expect((await send(open, {})).status).toBe(401);
      expect((await send(open)).status).toBe(200);
      expect((await (await send(call)).json()).result.isError).toBe(true);
      turn = new AbortController();
      expect((await (await send(call)).json()).result.content[0].text).toBe(ep.name.endsWith("-stdio") ? "stdio-result" : "loopback-result");
      turn.abort();
      await lease.cancelPending();
      expect((await (await send(call)).json()).result.isError).toBe(true);
      turn = undefined;
    }
    expect(httpCalls.filter(method => method === "tools/call")).toHaveLength(1);
    const old = lease.endpoints.find(item => item.name === "plugin-sample-http");
    if (old?.transport !== "http") throw new Error("Missing old HTTP endpoint");
    const post = (url: string, headers: typeof old.headers, body: object) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    turn = new AbortController();
    const pending = post(old.url, old.headers, { ...call, params: { name: "probe", arguments: { hold: true } } });
    await entered;
    turn.abort();
    await lease.cancelPending();
    const stopped = await (await pending).json();
    expect(stopped.error !== undefined || stopped.result?.isError === true).toBe(true);
    const freshLease = await bind();
    const fresh = freshLease.endpoints.find(item => item.name === old.name);
    if (fresh?.transport !== "http") throw new Error("Missing rebound HTTP endpoint");
    expect(fresh.headers).not.toEqual(old.headers);
    expect((await post(old.url, old.headers, open)).status).toBe(404);
    expect((await post(fresh.url, old.headers, open)).status).toBe(401);
    expect((await post(fresh.url, fresh.headers, open)).status).toBe(200);
    expect(spawnOwned.mock.calls[0]?.[0].command).not.toBe(spawnOwned.mock.calls[1]?.[0].command);
    await freshLease.release();
    await fs.appendFile(executable, "# bytes changed\n");
    expect(picked()[0]).not.toHaveProperty("executionApproval");
  } finally {
    try { await stage?.release(); }
    finally {
      await served.dispose();
      upstream.closeAllConnections();
      await new Promise<void>(resolve => upstream.close(() => resolve()));
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});
