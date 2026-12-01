import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, vi } from "vitest";
import { createCommodoreMcpPort } from "../features/execution/host/commodore-mcp.js";
import type { ConsoleMcpTool } from "../features/execution/shared/tools.js";
import { it } from "vitest";
import { createMcpHttpTransport } from "../core/host/transport/mcp-http.js";
import { createAdmiralMcpHost } from "../features/execution/host/admiral-mcp.js";
const tempDirs: string[] = [];
afterEach(() => { for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
describe("Admiral MCP registry", () => {
  it("binds Admiral MCP names, isolates sessions, resolves the caller Objective and its commodore, and pins commodore-bound tools to that commodore through registration and teardown", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-plugin-mcp-"));
    tempDirs.push(dir);
    let origin = "";
    const transport = createMcpHttpTransport(() => origin);
    const listener = http.createServer((req, res) => { if (!transport.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    // 호출자는 세션 라벨로만 푼다 — 모르는 라벨은 호출자 없이(fail-closed).
    // 사령관은 그 호출자의 소속에서만 나온다 — 호출자가 없으면 사령관도 없다.
    const mcp = createAdmiralMcpHost(transport.transport, {
      resolveCaller: (label) => (label === "op-1" ? { kind: "objectiveRecord", objectiveId: "op-1" } : null),
      resolveCommodore: (caller) => (caller.kind === "objectiveRecord" && caller.objectiveId === "op-1" ? "cmd-a" : null),
    });
    const first = mcp.connect();
    const second = mcp.connect();
    const unregister = mcp.register("fleet-demo", [{ name: "project", description: "Read session project", inputSchema: { type: "object", properties: { text: { type: "string", maxLength: 50 } } },
      execute: async (_args, context) => ({ content: [{ type: "text", text: `${context.cwd}|${context.caller?.kind === "objectiveRecord" ? context.caller.objectiveId : "-"}|${context.commodoreId ?? "-"}` }], isError: false }),
    }], { commodoreScoped: true });
    try {
      const endpoint = await first.getEndpoint();
      expect(endpoint.servers.map((server) => server.name)).toEqual(["fleet-demo"]);
      expect(new URL(endpoint.servers[0]!.url).origin).toBe(origin);
      expect((await fetch(endpoint.servers[0]!.url, { method: "POST" })).status).toBe(401);
      expect((await fetch(endpoint.servers[0]!.url, { method: "POST", headers: { Origin: origin, Authorization: "Bearer fake" } })).status).toBe(404);
      const one = first.issueSessionToken({ label: "op-1", cwd: "/first" })[0]!;
      const two = second.issueSessionToken({ label: "op-1", cwd: "/second" })[0]!;
      const ghost = first.issueSessionToken({ label: "ghost", cwd: "/ghost" })[0]!;
      const call = async (token: string, args: Record<string, unknown> = {}) => {
        const response = await fetch(endpoint.servers[0]!.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "project", arguments: args } }),
        });
        return { status: response.status, body: await response.json() };
      };
      expect((await call(one.token)).body).toMatchObject({ result: { content: [{ text: "/first|op-1|cmd-a" }] } });
      expect((await call(two.token)).body).toMatchObject({ result: { content: [{ text: "/second|op-1|cmd-a" }] } });
      expect((await call(ghost.token)).body).toMatchObject({ result: { content: [{ text: "/ghost|-|-" }] } });
      // 사령관 묶음(사령관 세션) — 세션 자리가 넘긴 cwd·사령관은 버리고 묶은 값으로만, 호출자 없이 부른다. 인자 선검사는 서빙 경로와 같다.
      const [bound] = mcp.bindCommodore("cmd-b", "/commodore/cmd-b");
      expect(bound?.name).toBe("fleet-demo");
      const boundProject = bound!.tools[0]!;
      expect(await boundProject.execute({}, { cwd: "/elsewhere", commodoreId: "cmd-a" })).toMatchObject({ content: [{ text: "/commodore/cmd-b|-|cmd-b" }] });
      expect(await boundProject.execute({ text: "x".repeat(51) }, { cwd: "/commodore/cmd-b" })).toMatchObject({ isError: true });
      // 플러그인에 닿기 전 선검사도 필드·한도를 알려야 한다. 입력 원문과 검증기 메시지는 싣지 않는다.
      const oversized = "private-answer-".repeat(4);
      const rejected = (await call(one.token, { text: oversized })).body.result;
      expect(rejected).toEqual({ content: [{ type: "text", text: JSON.stringify({ error: "Invalid MCP arguments", issues: [{ path: ["text"], code: "too_big", maximum: 50 }] }) }], isError: true });
      expect(JSON.stringify(rejected)).not.toContain(oversized);
      first.cleanup();
      // 회수한 토큰은 그 서버의 세션이 아니다 — 요청 전체가 거절된다.
      expect((await call(one.token)).status).toBe(401);
      expect((await call(two.token)).body).toMatchObject({ result: { content: [{ text: "/second|op-1|cmd-a" }] } });
      unregister();
      expect((await second.getEndpoint()).servers).toEqual([]);
      expect(mcp.bindCommodore("cmd-b", "/commodore/cmd-b")).toEqual([]);
      expect(await boundProject.execute({}, { cwd: "/commodore/cmd-b" })).toMatchObject({ isError: true, content: [{ text: "Admiral MCP is unavailable" }] });
    } finally {
      first.cleanup(); second.cleanup(); await mcp.dispose(); await transport.dispose();
      await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
    }
  });

  it("rolls back a partially opened Commodore lease without touching the shared listener", async () => {
    let origin = "";
    const shared = createMcpHttpTransport(() => origin);
    const listener = http.createServer((req, res) => { if (!shared.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    const urls: string[] = [];
    let fail = true;
    const browserDispose = vi.fn(async () => {});
    const computerDispose = vi.fn(async () => {});
    const models: ConsoleMcpTool = { name: "models", description: "Models", inputSchema: { type: "object", properties: {} }, execute: async () => ({ content: [], isError: false }) };
    const port = createCommodoreMcpPort({
      transport: { mount(handler) {
        const mounted = shared.transport.mount(handler);
        return { ...mounted, async url() {
          const url = await mounted.url();
          urls.push(url);
          if (fail && urls.length === 3) throw new Error("fixture mount not ready");
          return url;
        } };
      } },
      admitOwner: (id) => id === "c",
      bindBrowser: () => ({ tools: [{ ...models, name: "tabs_context" }], dispose: browserDispose, endTurn() {} }),
      bindComputerUse: () => ({ tools: [{ ...models, name: "computer_apps" }], dispose: computerDispose, endTurn() {} }),
    });
    const request = { role: "commodore" as const, ownerId: "c", cwd: "/fixture", commodoreTools: [{ ...models, name: "board" }], gatewayModelsTool: models };
    try {
      await expect(port.open(request)).rejects.toThrow("fixture mount not ready");
      expect(urls).toHaveLength(3);
      // A mounted endpoint would return 401, not 404. Even the earlier two that issued tokens are gone.
      for (const url of urls) expect((await fetch(url, { method: "POST" })).status).toBe(404);
      expect(browserDispose).toHaveBeenCalledTimes(1);
      expect(computerDispose).toHaveBeenCalledTimes(1);
      fail = false;
      const lease = await port.open(request);
      const board = lease.serversForLaunch()[0]!;
      const response = await fetch(board.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: board.headers![0]!.value },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(response.status).toBe(200);
      expect((await response.json()).result.tools[0].name).toBe("board");
    } finally {
      await port.dispose(); await shared.dispose();
      await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
    }
  });

  it("serves the reserved fleet-ai-gateway server only to admitted callers and refuses others before the tool runs", async () => {
    let origin = "";
    const transport = createMcpHttpTransport(() => origin);
    const listener = http.createServer((req, res) => { if (!transport.handle(req, res)) { res.writeHead(404); res.end(); } });
    await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(listener.address() as { port: number }).port}`;
    const commanders = new Set(["obj-1"]);
    const mcp = createAdmiralMcpHost(transport.transport, { resolveCaller: (label) => ({ kind: "objectiveRecord", objectiveId: label.replace(/^chat:/, "") }) });
    let runs = 0;
    const tool = { name: "candidates", description: "candidates", inputSchema: { type: "object", properties: {} },
      execute: async () => { runs += 1; return { content: [{ type: "text", text: "{\"candidates\":[]}" }], isError: false }; } };
    // 예약 이름은 플러그인 등록 경로로 열리지 않는다.
    expect(() => mcp.register("fleet-ai-gateway", [tool])).toThrow("Invalid Admiral MCP name");
    mcp.registerReserved("fleet-ai-gateway", [tool], { admit: (caller) => caller.kind === "objectiveRecord" && commanders.has(caller.objectiveId), refusal: "not_commander", alwaysLoad: true, instructions: "commander only" });
    mcp.register("fleet-demo", [{ ...tool, name: "demo" }]);
    const session = mcp.connect();
    try {
      const endpoint = await session.getEndpoint();
      expect(endpoint.servers).toEqual([expect.objectContaining({ name: "fleet-ai-gateway", alwaysLoad: true }), expect.not.objectContaining({ alwaysLoad: true })]);
      // 구성원 세션에는 토큰이 없어 설정에 서버가 실리지 않는다. 다른 서버에 발급된 토큰은 initialize 부터 거절되고 지침도 보이지 않는다.
      const member = session.issueSessionToken({ label: "chat:member-1", cwd: "/m" });
      expect(member.map((entry) => entry.name)).toEqual(["fleet-demo"]);
      const foreign = await fetch(endpoint.servers[0]!.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${member[0]!.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "member", version: "1" } } }) });
      expect(foreign.status).toBe(401);
      expect(await foreign.text()).not.toContain("commander only");
      const [commander] = session.issueSessionToken({ label: "chat:obj-1", cwd: "/c" });
      const call = async () => (await (await fetch(endpoint.servers[0]!.url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${commander!.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "candidates", arguments: {} } }) })).json()).result;
      expect(await call()).toMatchObject({ content: [{ text: "{\"candidates\":[]}" }] });
      expect(runs).toBe(1);
      // 발급 뒤 받지 않게 된 호출자는 실행 때 다시 막힌다 — 도구는 돌지 않는다.
      commanders.delete("obj-1");
      expect(await call()).toMatchObject({ isError: true, structuredContent: { error: "not_commander" } });
      expect(runs).toBe(1);
    } finally {
      session.cleanup(); await mcp.dispose(); await transport.dispose();
      await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
    }
  });
});
