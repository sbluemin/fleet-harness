import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClaudeExternalMcpServer } from "@fleet-console/agent-runtime/claude";
import type { CommodorePluginAuthView, CustomMcpCheck, PluginAuthFailure, PluginOAuthClientInput, PluginServerAuthView } from "@fleet-console/protocol/features/commodore/shared/contracts/plugins";
import type { SessionMcpRelayPort } from "../../execution/host/runtime-inputs/mcp-relay-port.js";
import { CommodoreStoreError } from "./errors.js";
import { createCommodorePluginAuth, probeMcpServer, type CommodorePluginAuthOptions } from "./plugin-auth.js";
import type { PluginAuthServer, ResolvedPlugin } from "./plugins.js";
import { isFigmaMcpUrl, type createMcpOAuth } from "./mcp-oauth.js";
import type { createMcpRelay } from "./mcp-relay.js";

type OAuth = ReturnType<typeof createMcpOAuth>;
type Flow = Awaited<ReturnType<OAuth["start"]>>;
type Options = CommodorePluginAuthOptions & {
  readonly installed: () => readonly string[];
  readonly oauth: OAuth;
  readonly relay: ReturnType<typeof createMcpRelay>;
};

/** 연결 확인이 기다리는 상한. 명령으로 여는 서버는 첫 실행에서 패키지를 받을 수 있다. */
const CHECK_HTTP_MS = 20_000;
const CHECK_STDIO_MS = 60_000;
const CHECK_POLL_MS = 300;

function usesClaudeConnection(config: ClaudeExternalMcpServer) {
  // Streamable HTTP 이외의 전송과 동적 헤더 명령은 기존 Claude 자식이 처리한다.
  return config.type !== "stdio" && (isFigmaMcpUrl(config.url) || config.type !== "http" || config.headersHelper !== undefined);
}

// 앱 등록과 토큰은 같은 리소스에만 재사용한다. CLI 계정과 플러그인 표시 이름은 키가 아니다.
function resource(config: ClaudeExternalMcpServer) {
  if (config.type !== "http" || config.headersHelper || config.url.includes("${")) return;
  try {
    const url = new URL(config.url);
    if (url.username || url.password || url.hash || !["https:", "http:"].includes(url.protocol)) return;
    const id = createHash("sha256").update(url.href).digest("hex");
    return { id, url: url.href };
  } catch { return; }
}

function classify(error: unknown): PluginAuthFailure {
  const code = (error as { code?: string } | null)?.code;
  switch (code) {
    case "mcp_vault_unavailable": case "mcp_vault_corrupt": return "locked";
    case "expired": case "client": case "registration": case "callback":
    case "timeout": case "unreachable": case "unsupported": return code;
    default: return "error";
  }
}

export function createFleetPluginAuth(options: Options) {
  const { oauth, relay } = options;
  const legacy = createCommodorePluginAuth({
    ...options, servers: ids => options.servers(ids).filter(s => usesClaudeConnection(s.config)),
  });
  const pending = new Map<string, Promise<Flow>>();
  const failures = new Map<string, PluginAuthFailure>();
  const checks = new Map<string, { at: number; result: ReturnType<typeof probeMcpServer> }>();
  let disposed = false;

  function target(ids: readonly string[], pluginId: string, server: string) {
    const item = options.servers(ids).find(s => s.pluginId === pluginId && s.server === server);
    if (!item) throw new CommodoreStoreError("plugin_not_found");
    if (item.mode !== "oauth") throw new CommodoreStoreError("invalid_request");
    if (usesClaudeConnection(item.config)) return;
    const key = resource(item.config);
    if (!key) throw new CommodoreStoreError("auth_unsupported");
    return key;
  }

  async function describe(server: PluginAuthServer, refresh: boolean): Promise<PluginServerAuthView> {
    const base = { server: server.server, mode: server.mode };
    if (server.mode === "key") {
      const keys = { ...base, keys: server.keys, ...(server.saved.length ? { saved: true as const } : {}) };
      if (server.unsupported.length) return { ...keys, state: "failed", failure: "unsupported" };
      return { ...keys, state: server.missing.length ? "key-needed" : "key-set" };
    }
    const row = { ...base, provider: "fleet" as const };
    const key = resource(server.config);
    if (!key) return { ...row, state: "failed", failure: "unsupported" };
    const { id, url } = key;
    try {
      const start = pending.get(id);
      if (start) {
        const { url: authUrl, privateAuthHost } = await start;
        return { ...row, state: "pending", authUrl, ...(privateAuthHost && { privateAuthHost }), local: true };
      }
      const client = await oauth.clientInfo(id, url);
      const view = { ...row, ...(client ? { client } : {}) };
      // 첫 저장이 거절되면 아직 읽을 파일이 없다. 자동 폴링으로 잠금 오류를 지우지 않는다.
      if (refresh && failures.get(id) === "locked") failures.delete(id);
      const failure = failures.get(id);
      if (failure && !refresh) return { ...view, state: "failed", failure };
      if (await oauth.connected(id)) {
        if (failure === "expired") return { ...view, state: "failed", failure };
        return { ...view, state: "connected" };
      }
      if (failure) return { ...view, state: "failed", failure };
      if (client) return { ...view, state: "needs-auth" };
      let check = checks.get(id);
      if (!check || refresh || Date.now() - check.at > 60_000) {
        check = { at: Date.now(), result: probeMcpServer(server.config) };
        checks.set(id, check);
      }
      const state = await check.result;
      return state === "connected" || state === "needs-auth" ? { ...view, state } : { ...view, state: "failed", failure: state };
    } catch (error) { return { ...row, state: "failed", failure: classify(error) }; }
  }

  async function status(scope: string, ids: readonly string[], refresh = false): Promise<CommodorePluginAuthView> {
    const servers = options.servers(ids);
    const [claude, fleet] = await Promise.all([
      servers.some(s => usesClaudeConnection(s.config)) ? legacy.status(scope, ids, refresh) : undefined,
      Promise.all(servers.filter(s => !usesClaudeConnection(s.config)).map(async server => [server, await describe(server, refresh)] as const)),
    ]);
    const rows = new Map(fleet);
    const plugins = ids.flatMap(pluginId => {
      const fallback = claude?.plugins.find(p => p.pluginId === pluginId);
      const own = servers.filter(s => s.pluginId === pluginId).map(s => {
        const row = rows.get(s);
        if (row) return row;
        const old = fallback?.servers.find(r => r.server === s.server);
        return { server: s.server, mode: s.mode, state: "unknown" as const, ...old, provider: "claude" as const };
      });
      return own.length ? [{ pluginId, servers: own }] : [];
    });
    return { plugins, checked: fleet.length > 0 || (claude?.checked ?? true) };
  }

  function cancelFlow(id: string) {
    const entry = pending.get(id);
    pending.delete(id);
    failures.delete(id);
    checks.delete(id);
    if (entry) return entry.then(flow => flow.cancel(), () => {});
  }

  function connect(id: string, url: string, pluginId: string, client?: PluginOAuthClientInput) {
    const active = pending.get(id);
    if (active) return active;
    failures.delete(id);
    const task = oauth.start({ id, url, ...client });
    pending.set(id, task);
    void task.then(flow => flow.done).then(() => {
      if (pending.get(id) !== task || disposed) return;
      pending.delete(id);
      checks.delete(id);
      failures.delete(id);
      options.changed([pluginId]);
    }, error => {
      if (pending.get(id) !== task || disposed) return;
      pending.delete(id);
      failures.set(id, classify(error));
    });
    return task;
  }

  const granted = new Map<string, number>();
  const mcpRelay: SessionMcpRelayPort = {
    async open(request) {
      request.signal?.throwIfAborted();
      const allowed = options.servers(options.installed()).filter(s => s.mode === "oauth");
      const handledCanonicalNames: string[] = [];
      const claudeOauthCanonicalNames: string[] = [];
      const skipped: { canonicalName: string; reason: string }[] = [];
      const candidates = new Map(request.servers.map(s => [s.canonicalName, s]));
      const servers = [...candidates.values()].flatMap(({ canonicalName: name, config, pluginId }) => {
        if (config.type === "stdio") return [];
        const installed = allowed.find(s => s.name === name && (!pluginId || s.pluginId === pluginId)
          && s.config.type !== "stdio" && s.config.url === config.url);
        if (!installed) return [];
        if (usesClaudeConnection(installed.config)) {
          claudeOauthCanonicalNames.push(name);
          return [];
        }
        handledCanonicalNames.push(name);
        const key = resource(installed.config);
        if (!key || installed.config.type === "stdio") {
          skipped.push({ canonicalName: name, reason: "unsupported" });
          return [];
        }
        const { id, url } = key;
        let authenticated = false;
        return [{
          name, id, url, headers: installed.config.headers,
          async accessToken() {
            try {
              const token = await oauth.accessToken(id);
              if (token && ["timeout", "unreachable", "error"].includes(failures.get(id) ?? "")) failures.delete(id);
              authenticated = !!token;
              return token;
            } catch (error) {
              const reason = classify(error);
              if (reason !== "locked") failures.set(id, reason);
              throw error;
            }
          },
          onUnauthorized() {
            checks.delete(id);
            if (authenticated) failures.set(id, "expired");
          },
        }];
      });
      const lease = await relay.open(servers);
      if (request.signal?.aborted) {
        await lease.close();
        request.signal.throwIfAborted();
      }
      for (const { id } of servers) granted.set(id, (granted.get(id) ?? 0) + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        for (const { id } of servers) {
          const left = (granted.get(id) ?? 1) - 1;
          if (left) granted.set(id, left);
          else granted.delete(id);
        }
        request.signal?.removeEventListener("abort", release);
        return lease.close();
      };
      request.signal?.addEventListener("abort", release, { once: true });
      return {
        handledCanonicalNames, claudeOauthCanonicalNames, skipped, release,
        endpoints: lease.endpoints.map(({ name, url, headers }) => {
          const { plugin, pluginId, server } = candidates.get(name)!;
          return { canonicalName: name, plugin, pluginId, server, url, headers };
        }),
      };
    },
  };

  /**
   * 서버 하나에 세션과 같은 길(중계·키)로 붙어 도구 이름을 읽는다. 모델 턴이 없는 Claude 자식이 붙고, 끝나면 자식과 그 서버를 접는다.
   * 서버가 낸 오류 글은 비밀 값을 담을 수 있어 돌려주지 않는다.
   */
  async function connectOnce(plugin: ResolvedPlugin): Promise<CustomMcpCheck> {
    const [canonicalName, config] = Object.entries(plugin.mcpServers)[0] ?? [];
    if (!canonicalName || !config) throw new CommodoreStoreError("plugin_not_found");
    const failed = async (): Promise<CustomMcpCheck> =>
      ({ state: config.type !== "stdio" && await probeMcpServer(config) === "needs-auth" ? "needs-auth" : "failed", tools: [] });
    const lease = await mcpRelay.open({
      sessionId: randomUUID(), label: `check:${plugin.id}`, runtime: "claude",
      servers: [{ plugin: plugin.name, pluginId: plugin.id, server: plugin.name, canonicalName, config }],
    });
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "fleet-mcp-check-"));
    try {
      const endpoint = lease.endpoints[0];
      if (!endpoint && lease.handledCanonicalNames.length) return await failed();
      const home = usesClaudeConnection(config) ? (await options.homes?.resolve("claude").catch(() => undefined))?.home : undefined;
      const opened = await options.control.open(
        { [canonicalName]: endpoint ? { type: "http", url: endpoint.url, ...(endpoint.headers ? { headers: endpoint.headers } : {}) } : config },
        plugin.env, home ?? scratch, () => { if (disposed) throw new CommodoreStoreError("commodore_unavailable"); },
      ).catch((error: unknown) => { throw error instanceof CommodoreStoreError ? error : new CommodoreStoreError("cli_unavailable"); });
      try {
        const until = Date.now() + (config.type === "stdio" ? CHECK_STDIO_MS : CHECK_HTTP_MS);
        while (!disposed && opened.control.alive && Date.now() < until) {
          const row = (await opened.control.status()).find((item) => item.name === canonicalName);
          if (row?.status === "connected") return { state: "connected", tools: row.tools ?? [] };
          if (row && row.status !== "pending") break;
          await new Promise((resolve) => setTimeout(resolve, CHECK_POLL_MS));
        }
        return await failed();
      } catch { return await failed(); }
      finally { opened.control.close(); await opened.release().catch(() => undefined); }
    } finally {
      await lease.release();
      await fs.rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  const connecting = new Map<string, Promise<CustomMcpCheck>>();

  return {
    mcpRelay, status,
    /** 같은 서버의 확인이 겹치면 하나로 합친다 — 명령으로 여는 서버를 여러 번 띄우지 않는다. */
    check(plugin: ResolvedPlugin): Promise<CustomMcpCheck> {
      const key = JSON.stringify([plugin.id, plugin.path]);
      let task = connecting.get(key);
      if (!task) {
        task = connectOnce(plugin).finally(() => connecting.delete(key));
        connecting.set(key, task);
      }
      return task;
    },
    /** 더는 어떤 플러그인도 쓰지 않는 주소의 로그인을 지운다. 토큰은 주소마다 하나라 함께 쓰는 플러그인이 있으면 둔다. */
    async forget(url: string): Promise<void> {
      const key = resource({ type: "http", url });
      if (!key || options.servers(options.installed()).some((server) => resource(server.config)?.id === key.id)) return;
      await cancelFlow(key.id);
      await relay.revoke(key.id);
      await oauth.disconnect(key.id, { clearClient: true }).catch(() => undefined);
    },
    async start(scope: string, ids: readonly string[], plugin: string, server: string, client?: PluginOAuthClientInput) {
      const key = target(ids, plugin, server);
      let authUrl: string | undefined;
      if (!key) {
        if (client) throw new CommodoreStoreError("invalid_request");
        authUrl = (await legacy.start(scope, ids, plugin, server)).authUrl;
      } else {
        try { authUrl = (await connect(key.id, key.url, plugin, client)).url; }
        catch (error) { failures.set(key.id, classify(error)); }
      }
      return { ...(authUrl ? { authUrl } : {}), view: await status(scope, ids) };
    },
    async cancel(scope: string, ids: readonly string[], plugin: string, server: string) {
      const key = target(ids, plugin, server);
      if (!key) await legacy.cancel(scope, ids, plugin, server);
      else await cancelFlow(key.id);
      return status(scope, ids);
    },
    async clear(scope: string, ids: readonly string[], plugin: string, server: string) {
      const key = target(ids, plugin, server);
      if (!key) await legacy.clear(scope, ids, plugin, server);
      else {
        await cancelFlow(key.id);
        await relay.revoke(key.id);
        try { await oauth.disconnect(key.id, { clearClient: true }); options.changed([plugin]); }
        catch (error) { failures.set(key.id, classify(error)); }
      }
      return status(scope, ids);
    },
    async callback(scope: string, ids: readonly string[], plugin: string, server: string, callbackUrl: string) {
      const key = target(ids, plugin, server);
      if (!key) await legacy.callback(scope, ids, plugin, server, callbackUrl);
      else {
        const flow = await pending.get(key.id);
        if (!flow) throw new CommodoreStoreError("invalid_request");
        try { await flow.submitCallback(callbackUrl); }
        catch { throw new CommodoreStoreError("invalid_request"); }
      }
      return status(scope, ids);
    },
    invalidate() {
      checks.clear();
      legacy.invalidate();
      const retained = new Set(options.servers(options.installed()).map(s => resource(s.config)?.id));
      for (const id of pending.keys()) if (!retained.has(id)) void cancelFlow(id);
      for (const id of failures.keys()) if (!retained.has(id)) failures.delete(id);
      for (const id of granted.keys()) if (!retained.has(id)) relay.revoke(id);
    },
    async dispose() {
      disposed = true;
      oauth.dispose();
      await Promise.allSettled([...pending.keys()].map(cancelFlow));
      await Promise.all([relay.close(), legacy.dispose()]);
    },
  };
}

export type FleetPluginAuth = ReturnType<typeof createFleetPluginAuth>;
