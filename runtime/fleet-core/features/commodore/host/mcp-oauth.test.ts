import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import {
  createMcpOAuth,
  isFigmaMcpUrl,
  isMcpOAuthError,
  McpOAuthError,
  redactMcpOAuthText,
  type McpOAuthService,
  type McpOAuthVault,
} from "./mcp-oauth.js";

function createMemoryVault(options?: { readonly writeDelayMs?: number }) {
  const store = new Map<string, string>();
  let readError: Error | null = null;
  let writeError: Error | null = null;
  const vault: McpOAuthVault = {
    async read(id) {
      if (readError) throw readError;
      return store.get(id) ?? null;
    },
    async write(id, value) {
      if (options?.writeDelayMs) await new Promise((resolve) => setTimeout(resolve, options.writeDelayMs));
      if (writeError) throw writeError;
      store.set(id, value);
    },
    async remove(id) {
      store.delete(id);
    },
  };
  return {
    vault,
    store,
    setReadError(error: Error | null) {
      readError = error;
    },
    setWriteError(error: Error | null) {
      writeError = error;
    },
  };
}

interface MockOAuthServerOptions {
  readonly advertisedOrigin?: string;
  readonly oidcOnly?: boolean;
  readonly mode?: "dcr" | "static" | "dcr-reject";
  readonly staticClientId?: string;
  readonly staticClientSecret?: string;
  readonly authMethods?: readonly string[];
  readonly supportIssParam?: boolean;
  readonly omitExpiresIn?: boolean;
  readonly omitRefreshToken?: boolean;
  readonly expiresIn?: number;
}

interface MockOAuthServerHandle {
  readonly baseUrl: string;
  readonly mcpUrl: string;
  readonly stats: {
    dcrCalls: number;
    authorizeCalls: number;
    exchangeCalls: number;
    refreshCalls: number;
    revocations: Array<{
      token: string;
      hint: string | null;
      authHeader: string | null;
      clientId: string | null;
      authenticated: boolean;
    }>;
  };
  setRefreshBehavior(
    behavior:
      | { readonly kind: "ok"; readonly delayMs?: number }
      | { readonly kind: "invalid_grant"; readonly echoSecrets?: boolean }
      | { readonly kind: "transient"; readonly status: number }
      | { readonly kind: "github_200_error"; readonly error: string },
  ): void;
  setExchangeBehavior(
    behavior:
      | { readonly kind: "ok" }
      | { readonly kind: "github_200_error"; readonly error: string }
      | { readonly kind: "raw_secret_leak" },
  ): void;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

async function startMockOAuthServer(opts: MockOAuthServerOptions = {}): Promise<MockOAuthServerHandle> {
  const mode = opts.mode ?? "dcr";
  const metadataPath = opts.oidcOnly ? "/.well-known/openid-configuration" : "/.well-known/oauth-authorization-server";
  const authMethods =
    opts.authMethods ?? (mode === "static" ? ["client_secret_basic", "client_secret_post"] : ["none"]);
  const clients = new Map<string, { secret?: string; redirectUris: string[] }>();
  if (mode === "static" && opts.staticClientId) {
    clients.set(opts.staticClientId, { secret: opts.staticClientSecret, redirectUris: [] });
  }
  const codes = new Map<
    string,
    { clientId: string; redirectUri: string; codeChallenge: string; resource: string | null }
  >();
  const activeRefreshTokens = new Map<string, string>();
  const usedRefreshTokens = new Set<string>();
  let tokenSeq = 0;

  let refreshBehavior:
    | { readonly kind: "ok"; readonly delayMs?: number }
    | { readonly kind: "invalid_grant"; readonly echoSecrets?: boolean }
    | { readonly kind: "transient"; readonly status: number }
    | { readonly kind: "github_200_error"; readonly error: string } = { kind: "ok" };

  let exchangeBehavior:
    | { readonly kind: "ok" }
    | { readonly kind: "github_200_error"; readonly error: string }
    | { readonly kind: "raw_secret_leak" } = { kind: "ok" };

  const stats: MockOAuthServerHandle["stats"] = {
    dcrCalls: 0,
    authorizeCalls: 0,
    exchangeCalls: 0,
    refreshCalls: 0,
    revocations: [],
  };

  let baseUrl = "";

  const verifyClientAuth = (req: IncomingMessage, params: URLSearchParams): { ok: boolean; clientId?: string } => {
    const authHeader = req.headers.authorization;
    let clientId = params.get("client_id") ?? undefined;
    let clientSecret = params.get("client_secret") ?? undefined;
    if (authHeader?.startsWith("Basic ")) {
      const decoded = Buffer.from(authHeader.slice(6), "base64").toString("utf8");
      const sep = decoded.indexOf(":");
      if (sep !== -1) {
        clientId = decoded.slice(0, sep);
        clientSecret = decoded.slice(sep + 1);
      }
    }
    if (!clientId) return { ok: false };
    const registered = clients.get(clientId);
    if (!registered) return { ok: false };
    if (registered.secret !== undefined && registered.secret !== clientSecret) return { ok: false };
    return { ok: true, clientId };
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", baseUrl);

    if (url.pathname === "/.well-known/oauth-protected-resource/mcp" || url.pathname === "/.well-known/oauth-protected-resource") {
      sendJson(res, 200, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [baseUrl],
        scopes_supported: ["mcp:read", "mcp:write"],
      });
      return;
    }

    if (url.pathname === metadataPath) {
      sendJson(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/authorize`,
        token_endpoint: `${baseUrl}/token`,
        ...(mode !== "static" ? { registration_endpoint: `${baseUrl}/register` } : {}),
        ...(opts.oidcOnly ? {
          jwks_uri: `${baseUrl}/jwks`,
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          revocation_endpoint_auth_methods_supported: ["client_secret_post"],
        } : {}),
        revocation_endpoint: `${baseUrl}/revoke`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: [...authMethods],
        ...(opts.supportIssParam ? { authorization_response_iss_parameter_supported: true } : {}),
      });
      return;
    }

    if (url.pathname === "/register" && req.method === "POST") {
      stats.dcrCalls += 1;
      const body = JSON.parse(await readBody(req)) as { redirect_uris?: string[]; client_name?: string };
      if (mode === "dcr-reject") {
        sendJson(res, 403, {
          error: "invalid_client_metadata",
          error_description: "client_name is not on the allowlist",
        });
        return;
      }
      const clientId = `dcr-client-${stats.dcrCalls}`;
      clients.set(clientId, { redirectUris: body.redirect_uris ?? [] });
      sendJson(res, 201, {
        client_id: clientId,
        redirect_uris: body.redirect_uris ?? [],
        token_endpoint_auth_method: "none",
      });
      return;
    }

    if (url.pathname === "/authorize" && req.method === "GET") {
      stats.authorizeCalls += 1;
      const clientId = url.searchParams.get("client_id") ?? "";
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const state = url.searchParams.get("state") ?? "";
      const codeChallenge = url.searchParams.get("code_challenge") ?? "";
      const method = url.searchParams.get("code_challenge_method") ?? "";
      if (!clients.has(clientId) || method !== "S256" || !codeChallenge || !redirectUri) {
        sendJson(res, 400, { error: "invalid_request" });
        return;
      }
      const code = `auth-code-${stats.authorizeCalls}-${Date.now()}`;
      codes.set(code, {
        clientId,
        redirectUri,
        codeChallenge,
        resource: url.searchParams.get("resource"),
      });
      const target = new URL(redirectUri);
      target.searchParams.set("code", code);
      target.searchParams.set("state", state);
      if (opts.supportIssParam) target.searchParams.set("iss", baseUrl);
      res.writeHead(302, { location: target.href });
      res.end();
      return;
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const params = new URLSearchParams(await readBody(req));
      const grantType = params.get("grant_type");
      const auth = verifyClientAuth(req, params);
      if (!auth.ok || !auth.clientId) {
        sendJson(res, 401, { error: "invalid_client", error_description: "Bad client credentials" });
        return;
      }

      if (grantType === "authorization_code") {
        stats.exchangeCalls += 1;
        if (exchangeBehavior.kind === "github_200_error") {
          sendJson(res, 200, {
            error: exchangeBehavior.error,
            error_description: "The code passed is incorrect or expired.",
          });
          return;
        }
        if (exchangeBehavior.kind === "raw_secret_leak") {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end(
            `failed code=${params.get("code")} code_verifier=${params.get("code_verifier")} client_secret=${opts.staticClientSecret ?? ""}`,
          );
          return;
        }
        const code = params.get("code") ?? "";
        const verifier = params.get("code_verifier") ?? "";
        const redirectUri = params.get("redirect_uri") ?? "";
        const saved = codes.get(code);
        codes.delete(code);
        if (!saved || saved.clientId !== auth.clientId || saved.redirectUri !== redirectUri) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "Unknown or mismatched code" });
          return;
        }
        const computed = createHash("sha256").update(verifier).digest("base64url");
        if (computed !== saved.codeChallenge) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
          return;
        }
        tokenSeq += 1;
        const accessToken = `at-secret-${tokenSeq}`;
        const refreshToken = opts.omitRefreshToken ? undefined : `rt-secret-${tokenSeq}`;
        if (refreshToken) activeRefreshTokens.set(refreshToken, auth.clientId);
        sendJson(res, 200, {
          access_token: accessToken,
          token_type: "Bearer",
          ...(opts.omitExpiresIn ? {} : { expires_in: opts.expiresIn ?? 120 }),
          ...(refreshToken ? { refresh_token: refreshToken } : {}),
          scope: "mcp:read mcp:write",
        });
        return;
      }

      if (grantType === "refresh_token") {
        stats.refreshCalls += 1;
        const refreshToken = params.get("refresh_token") ?? "";
        const behavior = refreshBehavior;
        if (behavior.kind === "transient") {
          sendJson(res, behavior.status, { error: "temporarily_unavailable" });
          return;
        }
        if (behavior.kind === "github_200_error") {
          sendJson(res, 200, { error: behavior.error, error_description: "Refresh rejected" });
          return;
        }
        if (behavior.kind === "invalid_grant") {
          sendJson(res, 400, {
            error: "invalid_grant",
            error_description: behavior.echoSecrets
              ? `refresh_token=${refreshToken} client_secret=${opts.staticClientSecret ?? ""}`
              : "Refresh token was revoked",
          });
          return;
        }
        if (behavior.delayMs) {
          await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
        }
        // 회전된 refresh_token 재사용 감지(Notion 동작과 동일)
        if (usedRefreshTokens.has(refreshToken) || activeRefreshTokens.get(refreshToken) !== auth.clientId) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "Refresh token rotated or invalid" });
          return;
        }
        activeRefreshTokens.delete(refreshToken);
        usedRefreshTokens.add(refreshToken);
        tokenSeq += 1;
        const nextAccess = `at-secret-${tokenSeq}`;
        const nextRefresh = `rt-secret-${tokenSeq}`;
        activeRefreshTokens.set(nextRefresh, auth.clientId);
        sendJson(res, 200, {
          access_token: nextAccess,
          token_type: "Bearer",
          expires_in: opts.expiresIn ?? 120,
          refresh_token: nextRefresh,
        });
        return;
      }

      sendJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    if (url.pathname === "/revoke" && req.method === "POST") {
      const params = new URLSearchParams(await readBody(req));
      const authenticated = verifyClientAuth(req, params).ok;
      const token = params.get("token") ?? "";
      stats.revocations.push({
        authenticated,
        token,
        hint: params.get("token_type_hint"),
        authHeader: req.headers.authorization ?? null,
        clientId: params.get("client_id"),
      });
      if (!authenticated) {
        sendJson(res, 401, { error: "invalid_client" });
        return;
      }
      activeRefreshTokens.delete(token);
      res.writeHead(200);
      res.end();
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  const localOrigin = `http://127.0.0.1:${port}`;
  baseUrl = opts.advertisedOrigin ?? localOrigin;

  return {
    baseUrl: localOrigin,
    mcpUrl: `${baseUrl}/mcp`,
    stats,
    setRefreshBehavior(behavior) {
      refreshBehavior = behavior;
    },
    setExchangeBehavior(behavior) {
      exchangeBehavior = behavior;
    },
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

async function driveBrowserRedirect(authUrl: string): Promise<Response> {
  const step1 = await fetch(authUrl, { redirect: "manual" });
  expect(step1.status).toBe(302);
  const location = step1.headers.get("location");
  expect(location).toBeTruthy();
  return fetch(location!, { redirect: "manual" });
}

describe("createMcpOAuth", () => {
  const servers: MockOAuthServerHandle[] = [];
  const services: McpOAuthService[] = [];

  const trackServer = async (opts?: MockOAuthServerOptions) => {
    const handle = await startMockOAuthServer(opts);
    servers.push(handle);
    return handle;
  };

  const trackService = (vault: McpOAuthVault, opts?: Parameters<typeof createMcpOAuth>[1]) => {
    const service = createMcpOAuth(vault, opts);
    services.push(service);
    return service;
  };

  afterEach(async () => {
    for (const service of services.splice(0)) service.dispose();
    for (const server of servers.splice(0)) await server.close();
  });

  it("completes DCR + PKCE S256 login, serializes concurrent rotating refreshes atomically, and revokes on disconnect", async () => {
    const mock = await trackServer({ mode: "dcr", supportIssParam: true, expiresIn: 120 });
    const mem = createMemoryVault();
    let nowMs = 1_700_000_000_000;
    const oauth = trackService(mem.vault, { now: () => nowMs, callbackPort: 0 });

    expect(await oauth.connected("srv-dcr")).toBe(false);
    expect(await oauth.accessToken("srv-dcr")).toBeNull();
    expect(await oauth.clientInfo("srv-dcr", mock.mcpUrl)).toBeUndefined();

    const flow = await oauth.start({ id: "srv-dcr", url: mock.mcpUrl });
    const parsedAuth = new URL(flow.url);
    expect(parsedAuth.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsedAuth.searchParams.get("resource")).toBe(mock.mcpUrl);
    expect(parsedAuth.searchParams.get("scope")).toBe("mcp:read mcp:write");

    const callbackResponse = await driveBrowserRedirect(flow.url);
    expect(callbackResponse.status).toBe(200);
    await flow.done;

    expect(await oauth.connected("srv-dcr")).toBe(true);
    expect(await oauth.accessToken("srv-dcr")).toBe("at-secret-1");
    expect(mock.stats.dcrCalls).toBe(1);
    expect(mock.stats.exchangeCalls).toBe(1);

    // 만료 시점 이후 동시 10건 호출 시 단일 비행으로 1회만 갱신되고 회전한 refresh_token 이 원자적으로 저장된다.
    nowMs += 130_000;
    mock.setRefreshBehavior({ kind: "ok", delayMs: 25 });
    const concurrent = await Promise.all(Array.from({ length: 10 }, () => oauth.accessToken("srv-dcr")));
    expect(new Set(concurrent)).toEqual(new Set(["at-secret-2"]));
    expect(mock.stats.refreshCalls).toBe(1);

    // 다음 갱신에서도 회전된 새 refresh_token(rt-secret-2)이 정상 사용된다.
    nowMs += 130_000;
    expect(await oauth.accessToken("srv-dcr")).toBe("at-secret-3");
    expect(mock.stats.refreshCalls).toBe(2);

    await oauth.disconnect("srv-dcr");
    expect(await oauth.connected("srv-dcr")).toBe(false);
    expect(await oauth.accessToken("srv-dcr")).toBeNull();
    expect(mem.store.has("srv-dcr")).toBe(false);
    expect(mock.stats.revocations.map((entry) => entry.hint)).toEqual(["refresh_token", "access_token"]);
    expect(mock.stats.revocations.map((entry) => entry.token)).toEqual(["rt-secret-3", "at-secret-3"]);
  });

  it("supports GitHub/Asana and OIDC static app setup, revocation and re-auth after disconnect, DCR-refusal fallback, and excludes Figma", async () => {
    const mem = createMemoryVault();
    const fixedPort = 45_891;
    const oauth = trackService(mem.vault, { callbackPort: fixedPort });

    // Figma는 제외된다.
    expect(isFigmaMcpUrl("https://mcp.figma.com/mcp")).toBe(true);
    expect(await oauth.clientInfo("figma", "https://mcp.figma.com/mcp")).toBeUndefined();
    await expect(oauth.start({ id: "figma", url: "https://mcp.figma.com/mcp" })).rejects.toMatchObject({
      code: "unsupported",
      reason: "figma_excluded",
    });

    // GitHub·Asana는 네트워크 탐색 없이도 고정 redirectUri 와 secretRequired 를 반환한다.
    expect(await oauth.clientInfo("gh", "https://api.githubcopilot.com/mcp/")).toEqual({
      configured: false,
      redirectUri: `http://127.0.0.1:${fixedPort}/oauth/callback`,
      secretRequired: true,
    });
    expect(await oauth.clientInfo("asana", "https://mcp.asana.com/v2/mcp")).toEqual({
      configured: false,
      redirectUri: `http://127.0.0.1:${fixedPort}/oauth/callback`,
      secretRequired: true,
    });
    await expect(oauth.start({ id: "gh", url: "https://api.githubcopilot.com/mcp/" })).rejects.toMatchObject({
      code: "client",
    });
    await expect(
      oauth.start({ id: "asana", url: "https://mcp.asana.com/v2/mcp", clientId: "only-id" }),
    ).rejects.toMatchObject({ code: "client" });

    // DCR 미지원 일반 정적 서버: 첫 start 실패 후 clientInfo 안내 → 앱 정보 입력 → 연결 → 해제 후 기존 설정으로 재인증.
    const staticServer = await trackServer({
      mode: "static",
      oidcOnly: true,
      staticClientId: "app-id-1",
      staticClientSecret: "app-secret-1",
      authMethods: ["client_secret_basic"],
    });
    await expect(oauth.start({ id: "srv-static", url: staticServer.mcpUrl })).rejects.toMatchObject({
      code: "client",
    });
    expect(await oauth.clientInfo("srv-static", staticServer.mcpUrl)).toEqual({
      configured: false,
      redirectUri: `http://127.0.0.1:${fixedPort}/oauth/callback`,
      secretRequired: true,
    });

    const firstFlow = await oauth.start({
      id: "srv-static",
      url: staticServer.mcpUrl,
      clientId: "app-id-1",
      clientSecret: "app-secret-1",
    });
    expect(new URL(firstFlow.url).searchParams.get("redirect_uri")).toBe(
      `http://127.0.0.1:${fixedPort}/oauth/callback`,
    );
    await driveBrowserRedirect(firstFlow.url);
    await firstFlow.done;
    expect(await oauth.connected("srv-static")).toBe(true);
    expect(await oauth.clientInfo("srv-static", staticServer.mcpUrl)).toEqual({
      configured: true,
      redirectUri: `http://127.0.0.1:${fixedPort}/oauth/callback`,
      secretRequired: true,
    });

    // disconnect 뒤에도 정적 앱 설정은 유지되고, clientId/clientSecret 없이 재인증할 수 있다.
    await oauth.disconnect("srv-static");
    // OIDC 설정에서 발급은 Basic, 폐기는 본문 인증만 허용한다.
    expect(staticServer.stats.revocations).toMatchObject([
      { token: "rt-secret-1", hint: "refresh_token", authenticated: true, authHeader: null },
      { token: "at-secret-1", hint: "access_token", authenticated: true, authHeader: null },
    ]);
    expect(await oauth.connected("srv-static")).toBe(false);
    expect(await oauth.accessToken("srv-static")).toBeNull();
    expect(await oauth.clientInfo("srv-static", staticServer.mcpUrl)).toMatchObject({ configured: true });

    // 같은 MCP 주소라도 등록했던 발급자가 바뀌면 저장된 앱 비밀값을 다시 보내지 않는다.
    const registration = mem.store.get("srv-static")!;
    mem.store.set("srv-static", JSON.stringify({ ...JSON.parse(registration), authorizationServerUrl: "https://previous.invalid" }));
    await expect(oauth.start({ id: "srv-static", url: staticServer.mcpUrl })).rejects.toMatchObject({ code: "client" });
    mem.store.set("srv-static", registration);

    const reauthFlow = await oauth.start({ id: "srv-static", url: staticServer.mcpUrl });
    await driveBrowserRedirect(reauthFlow.url);
    await reauthFlow.done;
    expect(await oauth.connected("srv-static")).toBe(true);

    // clearClient: true 로 정적 앱 설정까지 제거한다.
    await oauth.disconnect("srv-static", { clearClient: true });
    expect(mem.store.has("srv-static")).toBe(false);
    expect(await oauth.clientInfo("srv-static", staticServer.mcpUrl)).toMatchObject({ configured: false });

    // DCR 403 거절 서버는 registration 오류를 내고 정적 앱 설정 힌트를 남긴다.
    const rejectedDcr = await trackServer({ mode: "dcr-reject", authMethods: ["none"] });
    await expect(oauth.start({ id: "srv-reject", url: rejectedDcr.mcpUrl })).rejects.toMatchObject({
      code: "registration",
    });
    expect(await oauth.clientInfo("srv-reject", rejectedDcr.mcpUrl)).toEqual({
      configured: false,
      redirectUri: `http://127.0.0.1:${fixedPort}/oauth/callback`,
      secretRequired: false,
    });
  });

  it("handles remote submitCallback, state/iss validation, access_denied, cancellation, and GitHub 200 token errors", async () => {
    const mock = await trackServer({ mode: "dcr", supportIssParam: true });
    const mem = createMemoryVault();
    const oauth = trackService(mem.vault, { callbackPort: 0 });

    const flow = await oauth.start({ id: "srv-remote", url: mock.mcpUrl });
    const redirectStep = await fetch(flow.url, { redirect: "manual" });
    const callbackLocation = redirectStep.headers.get("location")!;

    // 잘못된 state 는 흐름을 깨뜨리지 않고 callback 오류로 거절한다.
    const badStateUrl = new URL(callbackLocation);
    badStateUrl.searchParams.set("state", "wrong-state");
    await expect(flow.submitCallback(badStateUrl.href)).rejects.toMatchObject({ code: "callback" });

    // 정상 콜백 전달로 완료되고, 같은 콜백 재전송은 거절된다.
    await flow.submitCallback(callbackLocation);
    await flow.done;
    expect(await oauth.connected("srv-remote")).toBe(true);
    await expect(flow.submitCallback(callbackLocation)).rejects.toMatchObject({ code: "callback" });

    // RFC 9207 iss 불일치는 거절한다.
    const issFlow = await oauth.start({ id: "srv-iss", url: mock.mcpUrl });
    const issStep = await fetch(issFlow.url, { redirect: "manual" });
    const wrongIss = new URL(issStep.headers.get("location")!);
    wrongIss.searchParams.set("iss", "https://evil.example");
    const issDone = issFlow.done.catch((err) => err);
    await expect(issFlow.submitCallback(wrongIss.href)).rejects.toMatchObject({ code: "callback" });
    expect(await issDone).toMatchObject({ code: "callback" });

    // access_denied 는 callback(reason: denied)으로 분류된다.
    const deniedFlow = await oauth.start({ id: "srv-denied", url: mock.mcpUrl });
    const authUrl = new URL(deniedFlow.url);
    const deniedCb = new URL(authUrl.searchParams.get("redirect_uri")!);
    deniedCb.searchParams.set("state", authUrl.searchParams.get("state")!);
    deniedCb.searchParams.set("iss", mock.baseUrl);
    deniedCb.searchParams.set("error", "access_denied");
    const deniedDone = deniedFlow.done.catch((err) => err);
    await expect(deniedFlow.submitCallback(deniedCb.href)).rejects.toMatchObject({
      code: "callback",
      reason: "denied",
      oauthError: "access_denied",
    });
    expect(await deniedDone).toMatchObject({ code: "callback", reason: "denied" });

    // cancel() 은 cancelled 오류로 종료한다.
    const cancelledFlow = await oauth.start({ id: "srv-cancel", url: mock.mcpUrl });
    const cancelledDone = cancelledFlow.done.catch((err) => err);
    cancelledFlow.cancel();
    expect(await cancelledDone).toMatchObject({ code: "cancelled" });

    // GitHub 스타일 HTTP 200 {"error":"bad_verification_code"} 응답은 expired 로 분류한다.
    mock.setExchangeBehavior({ kind: "github_200_error", error: "bad_verification_code" });
    const ghErrFlow = await oauth.start({ id: "srv-gh200", url: mock.mcpUrl });
    const ghStep = await fetch(ghErrFlow.url, { redirect: "manual" });
    const ghDone = ghErrFlow.done.catch((err) => err);
    await expect(ghErrFlow.submitCallback(ghStep.headers.get("location")!)).rejects.toMatchObject({
      code: "expired",
    });
    expect(await ghDone).toMatchObject({ code: "expired" });
  });

  it("distinguishes expired/rejected/transient/vault errors from public null and prevents stale refresh races", async () => {
    const mock = await trackServer({ mode: "dcr", expiresIn: 60 });
    const mem = createMemoryVault();
    let nowMs = 1_700_000_000_000;
    const oauth = trackService(mem.vault, { now: () => nowMs, callbackPort: 0 });

    const login = async (id: string, serverUrl = mock.mcpUrl) => {
      const flow = await oauth.start({ id, url: serverUrl });
      await driveBrowserRedirect(flow.url);
      await flow.done;
    };

    // 1) 일시적 503 오류는 refresh_token 을 보존하고 오류를 던진다 → 복구 후 정상 갱신.
    await login("srv-transient");
    nowMs += 70_000;
    mock.setRefreshBehavior({ kind: "transient", status: 503 });
    await expect(oauth.accessToken("srv-transient")).rejects.toMatchObject({ code: "error" });
    mock.setRefreshBehavior({ kind: "ok" });
    expect(await oauth.accessToken("srv-transient")).toBe("at-secret-2");

    // 2) 영구 거부(invalid_grant)는 토큰을 지우고 expired 상태를 남겨 후속 호출도 null 이 아닌 expired 오류를 던진다.
    nowMs += 70_000;
    mock.setRefreshBehavior({ kind: "invalid_grant" });
    await expect(oauth.accessToken("srv-transient")).rejects.toMatchObject({
      code: "expired",
      oauthError: "invalid_grant",
    });
    expect(await oauth.connected("srv-transient")).toBe(false);
    await expect(oauth.accessToken("srv-transient")).rejects.toMatchObject({ code: "expired" });
    // 명시적 disconnect 뒤에는 공개/미연결 상태와 같이 null 로 돌아간다.
    await oauth.disconnect("srv-transient");
    expect(await oauth.accessToken("srv-transient")).toBeNull();

    // 3) refresh_token 없는 만료 토큰은 expired 오류, expires_in 없는 토큰(GitHub 무만료)은 계속 유효하다.
    const noRefreshServer = await trackServer({ mode: "dcr", omitRefreshToken: true, expiresIn: 60 });
    await login("srv-noref", noRefreshServer.mcpUrl);
    nowMs += 70_000;
    await expect(oauth.accessToken("srv-noref")).rejects.toMatchObject({ code: "expired" });

    const nonExpiringServer = await trackServer({ mode: "dcr", omitRefreshToken: true, omitExpiresIn: true });
    await login("srv-noexp", nonExpiringServer.mcpUrl);
    nowMs += 365 * 24 * 60 * 60 * 1000;
    expect(await oauth.accessToken("srv-noexp")).toBe("at-secret-1");

    // 4) 갱신 도중 disconnect 경합: 늦게 끝난 갱신이 삭제된 연결을 되살리지 않는다.
    mock.setRefreshBehavior({ kind: "ok", delayMs: 80 });
    await login("srv-race-disc");
    nowMs += 70_000;
    const inflightRefresh = oauth.accessToken("srv-race-disc");
    await new Promise((resolve) => setTimeout(resolve, 15));
    await oauth.disconnect("srv-race-disc");
    expect(await inflightRefresh).toBeNull();
    expect(await oauth.connected("srv-race-disc")).toBe(false);
    expect(mem.store.has("srv-race-disc")).toBe(false);

    // 첫 조회와 해제가 같은 턴에 시작돼도 삭제된 연결이 되살아나지 않는다.
    await login("srv-clear-on-read");
    nowMs += 70_000;
    const earlyRefresh = oauth.accessToken("srv-clear-on-read");
    await oauth.disconnect("srv-clear-on-read", { clearClient: true });
    expect(await earlyRefresh).toBeNull();
    expect(mem.store.has("srv-clear-on-read")).toBe(false);

    // 5) 갱신 도중 새 로그인 완료 경합: 이전 갱신이 새 토큰을 덮어쓰지 않는다.
    mock.setRefreshBehavior({ kind: "ok", delayMs: 80 });
    await login("srv-race-relogin");
    const firstToken = await oauth.accessToken("srv-race-relogin");
    nowMs += 70_000;
    const slowRefresh = oauth.accessToken("srv-race-relogin");
    await new Promise((resolve) => setTimeout(resolve, 15));
    await login("srv-race-relogin");
    const reloginToken = await oauth.accessToken("srv-race-relogin");
    expect(reloginToken).not.toBe(firstToken);
    expect(await slowRefresh).toBe(reloginToken);
    expect(await oauth.accessToken("srv-race-relogin")).toBe(reloginToken);

    // 6) vault 잠금(mcp_vault_unavailable) 및 손상(mcp_vault_corrupt) 오류 전파 + disconnect 복구.
    mem.store.set("srv-corrupt", "{not-valid-json");
    await expect(oauth.connected("srv-corrupt")).rejects.toMatchObject({ code: "mcp_vault_corrupt" });
    await expect(oauth.accessToken("srv-corrupt")).rejects.toMatchObject({ code: "mcp_vault_corrupt" });
    await oauth.disconnect("srv-corrupt");
    expect(mem.store.has("srv-corrupt")).toBe(false);

    const lockedErr = Object.assign(new Error("keychain locked"), { code: "mcp_vault_unavailable" });
    mem.setReadError(lockedErr);
    await expect(oauth.accessToken("srv-any")).rejects.toMatchObject({ code: "mcp_vault_unavailable" });
    mem.setReadError(null);
  });

  it.each([
    { issuer: "http://10.0.0.6:8080", addresses: [], privateAuthHost: "10.0.0.6" },
    { issuer: "https://login.example.test", addresses: ["8.8.8.8"], privateAuthHost: undefined },
  ])("uses the advertised issuer $issuer for private MCP login and saved tokens", async ({ issuer, addresses, privateAuthHost }) => {
    const resource = "http://10.0.0.5/mcp";
    const mock = await trackServer({ advertisedOrigin: issuer, supportIssParam: true });
    const mem = createMemoryVault();
    const local = (target: URL) => {
      expect(target.origin).toBe(issuer);
      return mock.baseUrl + target.pathname + target.search;
    };
    const service = () => trackService(mem.vault, {
      callbackPort: 0, allowLoopback: false,
      lookup: async () => addresses,
      fetch: async (input, init) => {
        const target = new URL(input);
        if (target.href === "http://10.0.0.5/.well-known/oauth-protected-resource/mcp") {
          return Response.json({ resource, authorization_servers: [issuer] });
        }
        return fetch(local(target), init);
      },
    });
    const oauth = service();
    const flow = await oauth.start({ id: "private", url: resource });
    expect(flow.privateAuthHost).toBe(privateAuthHost);
    expect(new URL(flow.url).searchParams.get("resource")).toBe(resource);
    expect((await driveBrowserRedirect(local(new URL(flow.url)))).status).toBe(200);
    await flow.done;
    oauth.dispose();
    const restarted = service();
    expect(await restarted.accessToken("private", { forceRefresh: true })).toBe("at-secret-2");
    await restarted.disconnect("private");
    expect(mock.stats.revocations.map(entry => entry.token)).toEqual(["rt-secret-2", "at-secret-2"]);
  });

  it.each([
    { origin: "https://mcp.internal", before: ["172.18.1.2", "192.168.0.5"], after: ["10.0.0.5", "169.254.169.254"] },
    { origin: "https://mcp.example.test", before: ["8.8.8.8"], after: ["10.0.0.5"] },
    { origin: "https://login.example.test", before: ["8.8.8.8"], after: ["10.0.0.6"], resource: "http://10.0.0.5/mcp" },
    { origin: "https://login.internal", before: ["10.0.0.6"], after: ["8.8.8.8"], resource: "http://10.0.0.5/mcp" },
  ])("rejects unsafe DNS changes for saved credentials at $origin", async ({ origin, before, after, resource }) => {
    const mock = await trackServer({ advertisedOrigin: origin });
    const mem = createMemoryVault();
    let addresses = before;
    const oauth = trackService(mem.vault, {
      callbackPort: 0,
      lookup: async () => addresses,
      fetch: async (input, init) => {
        const target = new URL(input);
        if (resource && target.origin === new URL(resource).origin) {
          return Response.json({ resource, authorization_servers: [origin] });
        }
        expect(target.origin).toBe(origin);
        return fetch(String(input).replace(origin, mock.baseUrl), init);
      },
    });
    const url = resource ?? mock.mcpUrl;
    const flow = await oauth.start({ id: "dns", url });
    expect((await driveBrowserRedirect(flow.url.replace(origin, mock.baseUrl))).status).toBe(200);
    await flow.done;
    addresses = after;
    await expect(oauth.start({ id: "dns", url })).rejects.toMatchObject({ reason: "unsafe_url" });
    await expect(oauth.accessToken("dns", { forceRefresh: true })).rejects.toMatchObject({ reason: "unsafe_url" });
    await oauth.disconnect("dns");
    expect(mock.stats.refreshCalls).toBe(0);
    expect(mock.stats.revocations).toHaveLength(0);
  });

  it("blocks SSRF, unsafe remote schemes, network changes, and resource/issuer mismatches", async () => {
    const mem = createMemoryVault();

    // 공인 HTTP / 자격 포함 URL / 메타데이터·예약 IP 차단
    const baseOauth = trackService(mem.vault, { callbackPort: 0, lookup: async () => ["8.8.8.8"] });
    for (const badUrl of [
      "http://mcp.example.test/mcp",
      "https://user:pass@mcp.example.test/mcp",
      "https://169.254.169.254/mcp",
      "http://169.254.1.2/mcp",
      "https://[::ffff:169.254.169.254]/mcp",
      "https://100.64.0.1/mcp",
      "http://user:pass@10.0.0.1/mcp",
      "https://[::ffff:127.0.0.1]/mcp",
      "file:///etc/passwd",
    ]) {
      await expect(baseOauth.start({ id: "bad", url: badUrl })).rejects.toMatchObject({
        code: "unsupported",
        reason: "unsafe_url",
      });
    }

    // 사설 MCP도 루프백·링크 로컬·공인 HTTP를 발급자로 지정하거나 공인 발급자를 통해 사설망으로 돌아갈 수 없다.
    for (const [resource, issuer] of [
      ["https://mcp.example.test/mcp", "https://10.0.0.6"],
      ["http://10.0.0.5/mcp", "http://127.0.0.1:9999"],
      ["http://10.0.0.5/mcp", "https://169.254.169.254"],
      ["http://10.0.0.5/mcp", "http://login.example.test"],
      ["http://10.0.0.5/mcp", "https://login.example.test"],
    ] as const) {
      const reached = new Set<string>();
      const oauth = trackService(mem.vault, {
        lookup: async () => ["8.8.8.8"],
        fetch: async input => {
          const target = new URL(input);
          reached.add(target.origin);
          if (target.origin === new URL(resource).origin) {
            return Response.json({ resource, authorization_servers: [issuer] });
          }
          return new Response(null, { status: 302, headers: { location: "https://10.0.0.7/auth" } });
        },
      });
      await expect(oauth.start({ id: "ssrf-as", url: resource })).rejects.toMatchObject({ reason: "unsafe_url" });
      expect([...reached]).toEqual([new URL(resource).origin, ...(issuer === "https://login.example.test" ? [issuer] : [])]);
    }

    // 인증 서버로 명시되지 않은 리디렉션에는 사설망 예외를 전파하지 않는다.
    for (const [url, location] of [
      ["https://mcp.example.test/mcp", "https://10.0.0.5/auth"],
      ["https://mcp.example.test/mcp", "https://other.example.test/auth"],
      ["http://192.168.1.4/mcp", "http://192.168.1.5/auth"],
      ["https://10.0.0.5/mcp", "https://169.254.169.254/latest"],
    ] as const) {
      const reached = new Set<string>();
      const redirect = trackService(mem.vault, {
        lookup: async host => [host === "mcp.example.test" ? "8.8.8.8" : "10.0.0.5"],
        fetch: async input => {
          reached.add(new URL(input).hostname);
          return new Response(null, { status: 302, headers: { location } });
        },
      });
      await expect(redirect.start({ id: "redirect", url })).rejects.toMatchObject({ reason: "unsafe_url" });
      expect([...reached]).toEqual([new URL(url).hostname]);
    }

    let resolves = 0;
    let requests = 0;
    const rebind = trackService(mem.vault, {
      lookup: async () => [resolves++ === 0 ? "8.8.8.8" : "192.168.1.10"],
      fetch: async () => { requests++; return new Response(null, { status: 404 }); },
    });
    await expect(rebind.start({ id: "rebind", url: "https://mcp.example.test/mcp" }))
      .rejects.toMatchObject({ reason: "unsafe_url" });
    expect(requests).toBe(0);

    // 브라우저로 넘기는 인가 주소도 DNS 기반 사설망 전환을 거부해야 한다.
    const browserRedirect = trackService(mem.vault, {
      callbackPort: 0,
      lookup: async host => [host === "login.example.test" ? "192.168.1.5" : "8.8.8.8"],
      fetch: async input => String(input).includes("oauth-protected-resource")
        ? new Response(null, { status: 404 })
        : Response.json({
          issuer: "https://mcp.example.test",
          authorization_endpoint: "https://login.example.test/authorize",
          token_endpoint: "https://mcp.example.test/token",
          token_endpoint_auth_methods_supported: ["none"],
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        }),
    });
    await expect(browserRedirect.start({ id: "browser", url: "https://mcp.example.test/mcp", clientId: "app" }))
      .rejects.toMatchObject({ reason: "unsafe_url" });

    // RFC 8707 resource 출처 불일치 차단
    const badResourceOauth = trackService(mem.vault, {
      callbackPort: 0,
      fetch: async (input) => {
        const target = String(input);
        if (target.includes("oauth-protected-resource")) {
          return new Response(
            JSON.stringify({
              resource: "https://other.example.test/mcp",
              authorization_servers: ["https://auth.example.test"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            issuer: "https://auth.example.test",
            authorization_endpoint: "https://auth.example.test/authorize",
            token_endpoint: "https://auth.example.test/token",
            registration_endpoint: "https://auth.example.test/register",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await expect(badResourceOauth.start({ id: "bad-res", url: "https://mcp.example.test/mcp" })).rejects.toMatchObject({
      code: "unsupported",
      reason: "unsafe_url",
    });

    // RFC 8414 issuer 불일치 차단 (단, GitHub 스타일 끝 슬래시 차이는 허용)
    const badIssuerOauth = trackService(mem.vault, {
      callbackPort: 0,
      fetch: async (input) => {
        const target = String(input);
        if (target.includes("oauth-protected-resource")) {
          return new Response(
            JSON.stringify({
              resource: "https://mcp.example.test/mcp/",
              authorization_servers: ["https://auth.example.test"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            issuer: "https://spoofed.example.test",
            authorization_endpoint: "https://auth.example.test/authorize",
            token_endpoint: "https://auth.example.test/token",
            registration_endpoint: "https://auth.example.test/register",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      },
    });
    await expect(badIssuerOauth.start({ id: "bad-iss", url: "https://mcp.example.test/mcp" })).rejects.toMatchObject({
      code: "unsupported",
      reason: "unsafe_url",
    });
  });

  it("redacts secrets from logs and error messages even when the server echoes them", async () => {
    const secret = "super-client-secret-999";
    const mock = await trackServer({
      mode: "static",
      staticClientId: "static-redact",
      staticClientSecret: secret,
      authMethods: ["client_secret_post"],
      expiresIn: 60,
    });
    const mem = createMemoryVault();
    let nowMs = 1_700_000_000_000;
    const logs: string[] = [];
    const oauth = trackService(mem.vault, {
      now: () => nowMs,
      callbackPort: 0,
      log: (_level, message) => logs.push(message),
    });

    // 1) 교환 실패 시 서버가 code, code_verifier, client_secret 을 Raw body 에 그대로 돌려줘도 오류·로그에 남지 않는다.
    mock.setExchangeBehavior({ kind: "raw_secret_leak" });
    const leakFlow = await oauth.start({
      id: "srv-leak",
      url: mock.mcpUrl,
      clientId: "static-redact",
      clientSecret: secret,
    });
    const step = await fetch(leakFlow.url, { redirect: "manual" });
    const cbUrl = new URL(step.headers.get("location")!);
    const issuedCode = cbUrl.searchParams.get("code")!;
    const leakDone = leakFlow.done.catch((err) => err);
    await expect(leakFlow.submitCallback(cbUrl.href)).rejects.toBeInstanceOf(McpOAuthError);
    const leakErr = await leakDone;
    expect(isMcpOAuthError(leakErr)).toBe(true);
    expect((leakErr as Error).message).not.toContain(secret);
    expect((leakErr as Error).message).not.toContain(issuedCode);

    // 2) 정상 로그인 후 갱신 거부 응답에 refresh_token·client_secret 이 반향돼도 가려진다.
    mock.setExchangeBehavior({ kind: "ok" });
    const okFlow = await oauth.start({
      id: "srv-leak",
      url: mock.mcpUrl,
      clientId: "static-redact",
      clientSecret: secret,
    });
    await driveBrowserRedirect(okFlow.url);
    await okFlow.done;
    nowMs += 70_000;
    mock.setRefreshBehavior({ kind: "invalid_grant", echoSecrets: true });
    let refreshErr: unknown;
    try {
      await oauth.accessToken("srv-leak");
    } catch (error) {
      refreshErr = error;
    }
    expect(isMcpOAuthError(refreshErr)).toBe(true);
    const allEmitted = [
      (refreshErr as Error).message,
      ...logs,
      redactMcpOAuthText(`Authorization: Bearer at-secret-1 {"refresh_token":"rt-secret-1"}`),
    ].join("\n");
    expect(allEmitted).not.toContain(secret);
    expect(allEmitted).not.toContain("at-secret-1");
    expect(allEmitted).not.toContain("rt-secret-1");
    expect(allEmitted).not.toContain(issuedCode);
  });
});
