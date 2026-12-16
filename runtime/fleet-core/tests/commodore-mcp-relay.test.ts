import { createFleetPluginAuth } from "../features/commodore/host/fleet-plugin-auth.js";
import { createMcpOAuth } from "../features/commodore/host/mcp-oauth.js";
import http from "node:http";
import { once } from "node:events";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMcpRelay } from "../features/commodore/host/mcp-relay.js";

async function fixture(handle: http.RequestListener) {
  const upstream = http.createServer(handle);
  const relay = createMcpRelay();
  onTestFinished(async () => {
    await relay.close();
    await new Promise<void>((resolve) => { upstream.close(() => resolve()); upstream.closeAllConnections(); });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const url = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api?key=private-url`;
  return { relay, server: { name: "demo", id: "service", url, accessToken: async (): Promise<string | null> => null } };
}

type Endpoint = { url: string; headers: Readonly<Record<string, string>> };
function post(endpoint: Endpoint, method: string, headers: Record<string, string> = {}) {
  return fetch(endpoint.url, {
    method: "POST", headers: { ...endpoint.headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: method === "tools/call" ? { name: "demo", arguments: { text: "한글" } } : {} }),
  });
}

it("isolates CLI grants, upstream credentials and MCP sessions while relaying tool requests", async () => {
  const seen: { url?: string; headers: http.IncomingHttpHeaders }[] = [];
  const { relay, server } = await fixture(async (req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.method === "DELETE") return res.writeHead(204).end();
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const { method, params } = JSON.parse(body);
    if (method === "initialize") res.setHeader("Mcp-Session-Id", "upstream-session");
    res.writeHead(200, { "Content-Type": "application/json", "Set-Cookie": "private-cookie", "X-Key": "private-header" });
    const result = method === "tools/list" ? { tools: [{ name: "demo" }] } : { content: [{ type: "text", text: params.arguments?.text }] };
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  });
  let token = "private-first";
  const oauth = { ...server, headers: { "X-Key": "private-header", AUTHORIZATION: "stale" }, accessToken: async () => token };
  const [one, two] = await Promise.all([relay.open([oauth, { ...server, id: "public", name: "public" }]), relay.open([oauth])]);
  const first = one.endpoints[0]!;
  const guest = one.endpoints[1]!;
  const second = two.endpoints[0]!;
  expect(new URL(first.url).hostname).toBe("127.0.0.1");
  expect(JSON.stringify(one.endpoints)).not.toContain("private-");
  expect(first.headers).not.toEqual(second.headers);
  expect(first.url).not.toContain(first.headers.Authorization!.slice("Bearer ".length));
  for (const headers of [{}, second.headers, guest.headers, { ...first.headers, Origin: "https://example.org" }]) {
    expect((await fetch(first.url, { headers })).ok).toBe(false);
  }
  expect(seen).toHaveLength(0);
  const init = await post(first, "initialize", { Cookie: "cli-cookie", "X-Key": "override", "X-Extra": "cli-secret" });
  expect(init.headers.get("mcp-session-id")).toBe("upstream-session");
  expect(init.headers.get("set-cookie")).toBeNull();
  expect(init.headers.get("x-key")).toBeNull();
  expect(seen[0]).toMatchObject({ url: "/api?key=private-url", headers: { authorization: "Bearer private-first", "x-key": "private-header" } });
  expect(seen[0]!.headers.cookie).toBeUndefined();
  expect(seen[0]!.headers["x-extra"]).toBeUndefined();

  token = "private-renewed";
  const session = { "Mcp-Session-Id": "upstream-session", "Mcp-Protocol-Version": "2025-06-18" };
  expect((await post(second, "tools/list", session)).status).toBe(404);
  expect(await (await post(first, "tools/list", session)).json()).toMatchObject({ result: { tools: [{ name: "demo" }] } });
  expect(seen[1]!.headers).toMatchObject({ authorization: "Bearer private-renewed", "mcp-session-id": "upstream-session",
    "mcp-protocol-version": "2025-06-18", accept: "application/json, text/event-stream", "content-type": "application/json" });
  expect(await (await post(first, "tools/call", session)).json()).toMatchObject({ result: { content: [{ text: "한글" }] } });
  expect((await fetch(first.url, { method: "DELETE", headers: { ...first.headers, ...session } })).status).toBe(204);
  expect((await post(first, "tools/list", session)).status).toBe(404);
  expect((await post(guest, "tools/list")).ok).toBe(true);
  expect(seen.at(-1)!.headers.authorization).toBeUndefined();
  expect(seen.at(-1)!.headers["x-key"]).toBeUndefined();
  await one.close();
  expect((await post(first, "tools/list")).ok).toBe(false);
  expect((await post(second, "tools/list")).ok).toBe(true);
  relay.revoke(server.id);
  expect((await post(second, "tools/list")).ok).toBe(false);
});

it("streams SSE immediately and cancels upstream work on session close, disconnect and shutdown", async () => {
  const streams: { headers: http.IncomingHttpHeaders; closed: Promise<unknown> }[] = [];
  const { relay, server } = await fixture((req, res) => {
    streams.push({ headers: req.headers, closed: once(res, "close") });
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("id: 2\ndata: hello\n\n");
  });
  const lease = await relay.open([server]);
  const other = await relay.open([server]);
  const endpoint = lease.endpoints[0]!;
  const stream = await fetch(endpoint.url, { headers: { ...endpoint.headers, Accept: "text/event-stream", "Last-Event-ID": "1" } });
  expect(streams[0]!.headers["last-event-id"]).toBe("1");
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe("id: 2\ndata: hello\n\n");
  const pending = await post(other.endpoints[0]!, "tools/call");
  await lease.close();
  await streams[0]!.closed;
  await expect(reader.read()).rejects.toThrow();
  await pending.body!.cancel();
  await streams[1]!.closed;
  const active = await post(other.endpoints[0]!, "tools/call");
  await relay.close();
  await streams[2]!.closed;
  await expect(active.text()).rejects.toThrow();
  await expect(relay.open([server])).rejects.toThrow();
});

it("hides authentication failures and invalidates every grant for that connection, including a pending token lookup", async () => {
  const methods = ["log", "warn", "error", "info", "debug"] as const;
  const logs = methods.map((name) => vi.spyOn(console, name).mockImplementation(() => {}));
  onTestFinished(() => { for (const log of logs) log.mockRestore(); });
  let calls = 0;
  const { relay, server } = await fixture((_req, res) => {
    calls++;
    res.writeHead(401, { "WWW-Authenticate": "Bearer private-auth" }).end("private-token");
  });
  const onUnauthorized = vi.fn();
  const oauth = { ...server, accessToken: async () => "private-token", onUnauthorized };
  const login = await relay.open([oauth]);
  let release!: (token: string) => void;
  const waiting = new Promise<string>((resolve) => { release = resolve; });
  const accessToken = vi.fn(() => waiting);
  const other = await relay.open([{ ...oauth, accessToken }, { ...server, id: "other", accessToken: async () => { throw new Error("private-failure"); } }]);
  const pending = post(other.endpoints[0]!, "tools/call");
  await vi.waitFor(() => expect(accessToken).toHaveBeenCalled());
  const denied = await post(login.endpoints[0]!, "tools/list");
  expect(denied.status).toBe(502);
  expect(denied.headers.get("www-authenticate")).toBeNull();
  expect(await denied.text()).toBe("");
  expect(onUnauthorized).toHaveBeenCalledOnce();
  release("private-late");
  expect((await pending).ok).toBe(false);
  expect((await post(login.endpoints[0]!, "tools/list")).status).toBe(404);
  expect((await post(other.endpoints[0]!, "tools/list")).status).toBe(404);
  const failure = await post(other.endpoints[1]!, "tools/list");
  expect(failure.status).toBe(502);
  expect(await failure.text()).toBe("");
  expect(calls).toBe(1);
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

// A single registration must serve distinct CLI grants. Neither the UI nor the
// runtime may receive the upstream credentials, even after a Console restart.
it("shares one Console OAuth connection across isolated CLI leases and revokes both on clear", async () => {
  let issuer = "";
  let exchanges = 0;
  const { relay, server } = await fixture(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    const path = new URL(req.url!, issuer).pathname;
    if (path.startsWith("/.well-known/oauth-protected-resource")) {
      res.end(JSON.stringify({ resource: issuer + "/api", authorization_servers: [issuer] }));
    } else if (path.startsWith("/.well-known/oauth-authorization-server")) {
      res.end(JSON.stringify({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token",
        registration_endpoint: issuer + "/register", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"] }));
    } else if (path === "/register") {
      let body = "";
      for await (const chunk of req) body += chunk;
      res.writeHead(201).end(JSON.stringify({ ...JSON.parse(body), client_id: "fleet-test" }));
    } else if (path === "/token") {
      exchanges++;
      res.end(JSON.stringify({ access_token: "upstream-only", token_type: "Bearer", expires_in: 3600, refresh_token: "rotation-only" }));
    } else if (req.headers.authorization === "Bearer upstream-only") {
      res.end(JSON.stringify({ ok: true }));
    } else {
      res.writeHead(401, { "WWW-Authenticate": 'Bearer resource_metadata="' + issuer + '/.well-known/oauth-protected-resource"' }).end();
    }
  });
  issuer = new URL(server.url).origin;
  const store = new Map<string, string>();
  const pluginId = "docs@test", ids = [pluginId], name = "plugin:docs:example";
  const config = { type: "http" as const, url: issuer + "/api" };
  const changed = vi.fn();
  const connection = (transport: ReturnType<typeof createMcpRelay>) => createFleetPluginAuth({
    oauth: createMcpOAuth({
      async read(id) { return store.get(id) ?? null; },
      async write(id, value) { store.set(id, value); },
      async remove(id) { store.delete(id); },
    }),
    relay: transport, installed: () => ids, changed, homes: undefined, env: () => ({}),
    control: { async open() { throw new Error("Unexpected Claude access"); } },
    servers: () => [{ pluginId, name, server: "example", mode: "oauth", config, keys: [], missing: [], saved: [], unsupported: [] }],
  });
  const first = connection(createMcpRelay());
  try {
    const { authUrl } = await first.start("global", ids, pluginId, "example");
    const auth = new URL(authUrl!);
    const callback = new URL(auth.searchParams.get("redirect_uri")!);
    callback.searchParams.set("state", auth.searchParams.get("state")!);
    callback.searchParams.set("code", "temporary-code");
    await first.callback("global", ids, pluginId, "example", callback.href);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  } finally { await first.dispose(); }
  const resumed = connection(relay);
  try {
    const view = await resumed.status("global", ids);
    expect(view.plugins[0]?.servers[0]).toMatchObject({ provider: "fleet", state: "connected" });
    const leases = await Promise.all((["codex", "antigravity"] as const).map(runtime => resumed.mcpRelay.open({
      runtime, sessionId: runtime, label: runtime, servers: [{ plugin: "docs", pluginId, server: "example", canonicalName: name, config }],
    })));
    expect(JSON.stringify([view, leases])).not.toMatch(/upstream-only|rotation-only|temporary-code/);
    const urls = leases.map(lease => lease.endpoints[0]!);
    for (const endpoint of urls) expect((await fetch(endpoint.url, { headers: endpoint.headers })).ok).toBe(true);
    expect(exchanges).toBe(1);
    await resumed.clear("global", ids, pluginId, "example");
    expect(store.size).toBe(0);
    for (const endpoint of urls) expect((await fetch(endpoint.url, { headers: endpoint.headers })).status).toBe(404);
    await Promise.all(leases.map(lease => lease.release()));
  } finally { await resumed.dispose(); }
});
