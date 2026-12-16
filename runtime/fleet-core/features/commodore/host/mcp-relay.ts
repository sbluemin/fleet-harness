import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";

interface RelayServer {
  readonly name: string;
  readonly id: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** 인증 없는 공개 서버나 고정 헤더만 쓰는 서버는 null, 갱신 실패는 거부로 돌려준다. */
  readonly accessToken: () => Promise<string | null>;
  readonly onUnauthorized?: () => void;
}

interface RelaySession {
  readonly endpoints: readonly { name: string; url: string; headers: Readonly<Record<string, string>> }[];
  close(): Promise<void>;
}

interface Grant {
  readonly server: RelayServer;
  readonly path: string;
  readonly authorization: Buffer;
  readonly sessions: Set<string>;
  readonly active: Set<http.ServerResponse>;
}

const requestHeaders = ["accept", "content-type", "mcp-protocol-version", "mcp-session-id", "last-event-id"];
const responseHeaders = ["content-type", "content-encoding", "mcp-protocol-version", "mcp-session-id", "retry-after"];
const reserved = new Set(["host", "connection", "transfer-encoding", "content-length", "upgrade", "trailer",
  "expect", "te", "proxy-authorization", "proxy-connection", "keep-alive", "mcp-session-id"]);

function select(headers: http.IncomingHttpHeaders, names: readonly string[]) {
  const result: Record<string, string> = Object.create(null);
  for (const name of names) {
    const value = headers[name];
    if (typeof value === "string") result[name] = value;
  }
  return result;
}

function fail(res: http.ServerResponse, status: number) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) res.destroy();
  else res.writeHead(status).end();
}

/** CLI 세션마다 서버별 경로와 별개인 임시 인증을 발급한다. 주소만 아는 호출자는 도구를 쓸 수 없다. */
export function createMcpRelay() {
  const grants = new Map<string, Grant>();
  const listener = http.createServer(handle);
  let starting: Promise<string> | undefined;
  let closed = false;

  async function listen() {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("MCP relay failed to listen");
    return `http://127.0.0.1:${address.port}`;
  }

  function remove(grant: Grant) {
    grants.delete(grant.path);
    for (const res of grant.active) fail(res, 404);
  }

  function revoke(id: string) {
    for (const grant of grants.values()) if (grant.server.id === id) remove(grant);
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const grant = grants.get(req.url ?? "");
    if (!grant || req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${req.socket.localPort}`) return fail(res, 404);
    const auth = Buffer.from(req.headers.authorization ?? "");
    if (req.headersDistinct.authorization?.length !== 1 || auth.length !== grant.authorization.length ||
        !timingSafeEqual(auth, grant.authorization)) return fail(res, 403);
    if (req.method !== "POST" && req.method !== "GET" && req.method !== "DELETE") return fail(res, 405);
    // 공유 OAuth 계정에서도 다른 세션이 발급받은 MCP 세션을 재사용하지 못하게 한다.
    const session = req.headers["mcp-session-id"];
    if (session !== undefined && (typeof session !== "string" || !grant.sessions.has(session))) return fail(res, 404);

    grant.active.add(res);
    res.once("close", () => grant.active.delete(res));
    void forward(grant, req, res, session).catch(() => fail(res, 502));
  }

  async function forward(grant: Grant, req: http.IncomingMessage, res: http.ServerResponse, session?: string) {
    const { server } = grant;
    const token = await server.accessToken();
    if (res.destroyed || res.writableEnded || !grants.has(grant.path)) return;

    const headers = select(req.headers, requestHeaders);
    for (const [name, value] of Object.entries(server.headers ?? {})) {
      const key = name.toLowerCase();
      if (!reserved.has(key)) headers[key] = value;
    }
    if (token !== null) headers.authorization = `Bearer ${token}`;

    // HTTP 본문은 양방향으로 그대로 흘린다. 인증이 다른 주소로 넘어갈 수 있는 리디렉션은 따라가지 않는다.
    const target = new URL(server.url);
    if (target.username || target.password || !["https:", "http:"].includes(target.protocol)) return fail(res, 502);
    const client = target.protocol === "https:" ? https : http;
    const upstream = client.request(target, { method: req.method, headers, agent: false }, (reply) => {
      if (res.destroyed || res.writableEnded) return reply.destroy();
      const status = reply.statusCode ?? 502;
      if (status < 200 || status >= 300) {
        // 상위 인증 도전·오류 본문은 CLI 로그나 자체 로그인 흐름에 노출하지 않는다.
        reply.destroy();
        fail(res, status === 401 || status < 400 ? 502 : status);
        if (status === 401) {
          revoke(server.id);
          void Promise.resolve().then(() => server.onUnauthorized?.()).catch(() => {});
        }
        return;
      }
      const issued = reply.headers["mcp-session-id"];
      if (typeof issued === "string") grant.sessions.add(issued);
      if (req.method === "DELETE" && session) grant.sessions.delete(session);
      res.writeHead(status, select(reply.headers, responseHeaders));
      res.flushHeaders();
      reply.on("error", () => fail(res, 502));
      reply.pipe(res);
    });
    upstream.on("error", () => fail(res, 502));
    res.once("close", () => upstream.destroy());
    if (req.method === "POST") req.pipe(upstream);
    else upstream.end();
  }

  return {
    async open(servers: readonly RelayServer[]): Promise<RelaySession> {
      if (closed) throw new Error("MCP relay is closed");
      const batch: Grant[] = servers.map((server) => ({
        server: { ...server, headers: { ...server.headers } },
        path: `/mcp/${randomUUID()}`,
        authorization: Buffer.from(`Bearer ${randomBytes(32).toString("base64url")}`),
        sessions: new Set(), active: new Set(),
      }));
      for (const grant of batch) grants.set(grant.path, grant);
      const close = async () => {
        for (const grant of batch) remove(grant);
        batch.length = 0;
      };
      try {
        const origin = batch.length ? await (starting ??= listen()) : "";
        if (closed || batch.some((grant) => !grants.has(grant.path))) throw new Error("MCP relay session revoked");
        const endpoints = batch.map(({ server, path, authorization }) => ({
          name: server.name, url: origin + path, headers: { Authorization: authorization.toString() },
        }));
        return { endpoints, close };
      } catch (error) {
        await close();
        throw error;
      }
    },
    revoke,
    async close() {
      closed = true;
      for (const grant of grants.values()) remove(grant);
      if (!starting) return;
      await starting.catch(() => {});
      await new Promise<void>((resolve) => { listener.close(() => resolve()); listener.closeAllConnections(); });
    },
  };
}
