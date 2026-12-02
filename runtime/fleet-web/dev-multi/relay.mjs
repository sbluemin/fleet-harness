#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = path.resolve(__dirname, "../dist-dev-multi");
const CONTROL_PREFIX = "/_multi";
const MAX_RECENT_REQUESTS = 500;
const MAX_BYPASS_ENTRIES = 200;
const RELAY_MAX_SOCKETS_PER_SERVER = 12;
const PROBE_TIMEOUT_MS = 3_000;

const CONSOLE_SECURITY_HEADERS = Object.freeze({
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://img.shields.io; font-src 'self' data:; connect-src 'self' ws: wss: https://api.github.com/repos/sbluemin/fleet-harness; object-src 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
});

const MIME_BY_EXT = Object.freeze({
  ".css": "text/css; charset=utf-8",
  ".gif": "image/gif",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".otf": "font/otf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
});

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "cookie",
  "host",
  "keep-alive",
  "origin",
  "proxy-authenticate",
  "proxy-authorization",
  "referer",
  "te",
  "trailer",
  "upgrade",
]);

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "upgrade",
]);

function isLoopbackHost(hostname) {
  const lower = String(hostname ?? "").toLowerCase();
  return lower === "127.0.0.1"
    || lower === "localhost"
    || lower === "::1"
    || lower === "[::1]";
}

/** 쿼리스트링·프래그먼트를 제거해 티켓·토큰이 로그·진단에 남지 않게 한다. */
export function sanitizePathname(rawUrl) {
  try {
    return new URL(String(rawUrl ?? "/"), "http://harness.invalid").pathname;
  } catch {
    return "/";
  }
}

function assertValidServerId(id) {
  if (typeof id !== "string" || id.length === 0 || id.length > 64 || !/^[a-zA-Z0-9._-]+$/u.test(id)) {
    throw new Error(`Invalid server id "${String(id)}" (expected 1..64 chars of [a-zA-Z0-9._-])`);
  }
  return id;
}

function isSafeContractSubpath(pathname) {
  if (!pathname.startsWith("/api/v1/")) return false;
  if (pathname.includes("\\")) return false;
  return !pathname.split("/").includes("..");
}

/** 1단계(루프백 전용) 대상 URL 파싱. 비루프백·비HTTP는 거절한다. */
export function parseLoopbackTargetUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl ?? "").trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:") return null;
  if (!isLoopbackHost(parsed.hostname)) return null;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname.replace(/^\[|\]$/gu, "");
  const authorityHost = host.includes(":") ? `[${host}]` : host;
  const authority = `${authorityHost}:${port}`;
  return {
    host,
    port,
    authority,
    origin: `http://${authority}`,
  };
}

/**
 * CLI `--server <id>=<label>=<http://127.0.0.1:port>` 또는 `<id>=<http://127.0.0.1:port>` 파싱.
 */
export function parseLoopbackServerSpec(spec, index = 0) {
  const firstEq = spec.indexOf("=");
  if (firstEq <= 0) {
    throw new Error(`Invalid --server spec: expected <id>=[<label>=]<http://127.0.0.1:port>`);
  }
  const id = assertValidServerId(spec.slice(0, firstEq).trim());
  const rest = spec.slice(firstEq + 1);
  let label = id;
  let labelFixed = false;
  let rawUrl = rest;
  if (!rest.startsWith("http://")) {
    const secondEq = rest.indexOf("=");
    if (secondEq <= 0) {
      throw new Error(`Invalid --server spec for "${id}": missing http:// loopback URL`);
    }
    label = rest.slice(0, secondEq).trim() || id;
    labelFixed = true;
    rawUrl = rest.slice(secondEq + 1).trim();
  }
  const target = parseLoopbackTargetUrl(rawUrl);
  if (!target) {
    throw new Error(`Server "${id}" must target a loopback http:// URL (Stage 1 safety rule)`);
  }
  return {
    id,
    kind: id === "home" || index === 0 ? "home" : "remote",
    label,
    labelFixed,
    target,
  };
}

/**
 * 1단계 `manage.add(accessLink)` 입력 파싱:
 * `http://127.0.0.1:<port>` 또는 `fleet-dev-multi://127.0.0.1:<port>[?label=...]`만 허용한다.
 */
export function parseLoopbackAccessLink(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) return null;
  let normalized = trimmed;
  let labelFromQuery = null;
  if (trimmed.startsWith("fleet-dev-multi://")) {
    normalized = `http://${trimmed.slice("fleet-dev-multi://".length)}`;
  }
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" || !isLoopbackHost(parsed.hostname)) return null;
  const rawLabel = parsed.searchParams.get("label");
  if (rawLabel && rawLabel.trim().length > 0) {
    labelFromQuery = rawLabel.trim().slice(0, 64);
  }
  const target = parseLoopbackTargetUrl(`http://${parsed.hostname}:${parsed.port || "80"}`);
  if (!target) return null;
  return { target, label: labelFromQuery };
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid_json"));
      }
    });
    req.on("error", reject);
  });
}

function writeJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

/**
 * 업스트림 `Set-Cookie`를 메모리 전용 쿠키 저장소에 반영한다.
 * 쿠키 값은 절대 디스크·로그·브라우저 응답으로 나가지 않는다.
 */
function storeResponseCookies(jar, setCookieHeader) {
  if (!setCookieHeader) return;
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  for (const rawCookie of list) {
    if (typeof rawCookie !== "string") continue;
    const parts = rawCookie.split(";").map((part) => part.trim());
    const first = parts[0];
    if (!first) continue;
    const eq = first.indexOf("=");
    if (eq <= 0) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    const expired = parts.slice(1).some((attr) => {
      const lower = attr.toLowerCase();
      return lower === "max-age=0" || lower.startsWith("max-age=-");
    });
    if (!name) continue;
    if (expired || value.length === 0) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function formatCookieHeader(jar) {
  if (!jar || jar.size === 0) return null;
  const pairs = [];
  for (const [name, value] of jar.entries()) {
    pairs.push(`${name}=${value}`);
  }
  return pairs.join("; ");
}

function probeLoopbackUpstream(target) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: target.host,
        port: target.port,
        method: "GET",
        path: "/api/v1/contract",
        headers: {
          host: target.authority,
          origin: target.origin,
          accept: "application/json",
        },
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ reachable: true, status: res.statusCode ?? 0 }));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ reachable: false, status: 0 });
    });
    req.on("error", () => {
      resolve({ reachable: false, status: 0 });
    });
    req.end();
  });
}

function buildStaticFilePath(distDir, subPath) {
  const normalized = path.posix.normalize(`/${subPath}`);
  if (normalized.includes("..")) return null;
  const rel = normalized.replace(/^\/+/u, "");
  const resolved = path.resolve(distDir, rel);
  const rootWithSep = distDir.endsWith(path.sep) ? distDir : `${distDir}${path.sep}`;
  if (resolved !== distDir && !resolved.startsWith(rootWithSep)) return null;
  return resolved;
}

function sendStaticFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const body = readFileSync(filePath);
  res.writeHead(200, {
    ...CONSOLE_SECURITY_HEADERS,
    "Content-Type": mime,
    "Content-Length": String(body.byteLength),
  });
  res.end(body);
}

/**
 * 단일 출처 `/s/<connectionId>/api/v1/...` 로컬 중계 서버를 생성한다.
 * - 루트 `/api/v1/*` 요청·WS 업그레이드는 항상 404를 반환하고 `rootBypass404s`에 수집한다.
 * - 쿠키 저장소는 프로세스 메모리에만 존재하며 응답·로그·진단으로 노출되지 않는다.
 */
export function createMultiRelayServer(options = {}) {
  const distDir = path.resolve(options.distDir ?? DEFAULT_DIST_DIR);
  const port = options.port ?? 0;
  const preferredId = options.preferred ?? null;
  const quiet = options.quiet === true;
  const startedAt = new Date().toISOString();

  /** @type {Map<string, { id: string; kind: "home" | "remote"; label: string; labelFixed: boolean; detail: string | null; mark: { letters: string; tone: string } | null; target: { host: string; port: number; authority: string; origin: string }; agent: http.Agent; cookieJar: Map<string, string>; simulatedMode: null | "closed" | "unauthorized" }>} */
  const servers = new Map();
  let nextDynamicSeq = 1;
  let requestSeq = 0;

  /** @type {Array<{ seq: number; at: string; kind: "http" | "ws"; method: string; pathname: string; refererPath: string | null }>} */
  const rootBypass404s = [];
  /** @type {Array<{ seq: number; at: string; serverId: string; kind: "http" | "sse" | "ws"; method: string; pathname: string; status: number }>} */
  const recentRequests = [];
  /** @type {Map<string, { http: number; sse: number; ws: number; errors: number }>} */
  const countsByServer = new Map();

  const activeSockets = new Set();
  const activeUpstreamReqs = new Set();

  function ensureServerCounters(serverId) {
    let entry = countsByServer.get(serverId);
    if (!entry) {
      entry = { http: 0, sse: 0, ws: 0, errors: 0 };
      countsByServer.set(serverId, entry);
    }
    return entry;
  }

  function recordRootBypass(kind, method, rawUrl, refererHeader) {
    requestSeq += 1;
    const pathname = sanitizePathname(rawUrl);
    const refererPath = typeof refererHeader === "string" && refererHeader.length > 0
      ? sanitizePathname(refererHeader)
      : null;
    const entry = {
      seq: requestSeq,
      at: new Date().toISOString(),
      kind,
      method,
      pathname,
      refererPath,
    };
    rootBypass404s.push(entry);
    if (rootBypass404s.length > MAX_BYPASS_ENTRIES) {
      rootBypass404s.splice(0, rootBypass404s.length - MAX_BYPASS_ENTRIES);
    }
    if (!quiet) {
      process.stderr.write(`[dev-multi] ROOT_API_BYPASS_404 ${kind.toUpperCase()} ${method} ${pathname}\n`);
    }
  }

  function recordServerRequest(serverId, kind, method, rawSubPath, status) {
    requestSeq += 1;
    const pathname = sanitizePathname(rawSubPath);
    const counters = ensureServerCounters(serverId);
    counters[kind] += 1;
    if (status === 0 || status >= 500) {
      counters.errors += 1;
    }
    recentRequests.push({
      seq: requestSeq,
      at: new Date().toISOString(),
      serverId,
      kind,
      method,
      pathname,
      status,
    });
    if (recentRequests.length > MAX_RECENT_REQUESTS) {
      recentRequests.splice(0, recentRequests.length - MAX_RECENT_REQUESTS);
    }
  }

  function toPublicDescriptor(entry) {
    return {
      id: entry.id,
      kind: entry.kind,
      label: entry.label,
      labelFixed: entry.labelFixed,
      detail: entry.detail,
      mark: entry.mark,
      closed: entry.simulatedMode === "closed",
    };
  }

  function registerServerEntry(spec) {
    const id = assertValidServerId(spec.id);
    if (servers.has(id)) {
      throw new Error(`Duplicate server id "${id}"`);
    }
    const target = spec.target ?? parseLoopbackTargetUrl(spec.url);
    if (!target) {
      throw new Error(`Server "${id}" requires a loopback http:// URL`);
    }
    const entry = {
      id,
      kind: spec.kind === "home" ? "home" : "remote",
      label: spec.label || id,
      labelFixed: Boolean(spec.labelFixed),
      detail: typeof spec.detail === "string" ? spec.detail : null,
      mark: spec.mark ?? null,
      target,
      agent: new http.Agent({ keepAlive: true, maxSockets: RELAY_MAX_SOCKETS_PER_SERVER }),
      cookieJar: new Map(),
      simulatedMode: null,
    };
    servers.set(id, entry);
    ensureServerCounters(id);
    return entry;
  }

  for (const initial of options.servers ?? []) {
    registerServerEntry(initial);
  }

  function parseRelayRoute(rawUrl) {
    const queryIdx = rawUrl.indexOf("?");
    const pathname = queryIdx === -1 ? rawUrl : rawUrl.slice(0, queryIdx);
    const search = queryIdx === -1 ? "" : rawUrl.slice(queryIdx);
    if (!pathname.startsWith("/s/")) return null;
    const afterS = pathname.slice("/s/".length);
    const slashIdx = afterS.indexOf("/");
    if (slashIdx <= 0) return null;
    let serverId;
    try {
      serverId = decodeURIComponent(afterS.slice(0, slashIdx));
    } catch {
      return null;
    }
    const subPathname = afterS.slice(slashIdx);
    return { serverId, subPathname, subPathWithQuery: `${subPathname}${search}` };
  }

  function proxyHttpToServer(entry, subPathname, subPathWithQuery, clientReq, clientRes) {
    if (entry.simulatedMode === "closed") {
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 401);
      writeJson(clientRes, 401, { error: "unauthorized", reason: "reclaimed" });
      return;
    }
    if (entry.simulatedMode === "unauthorized") {
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 401);
      writeJson(clientRes, 401, { error: "unauthorized" });
      return;
    }

    /** @type {Record<string, string | string[]>} */
    const forwardHeaders = {};
    for (const [key, value] of Object.entries(clientReq.headers)) {
      if (value === undefined) continue;
      if (HOP_BY_HOP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
      forwardHeaders[key] = value;
    }
    forwardHeaders.host = entry.target.authority;
    forwardHeaders.origin = entry.target.origin;
    forwardHeaders["sec-fetch-site"] = "same-origin";
    const cookieHeader = formatCookieHeader(entry.cookieJar);
    if (cookieHeader !== null) {
      forwardHeaders.cookie = cookieHeader;
    }

    const upstreamReq = http.request(
      {
        host: entry.target.host,
        port: entry.target.port,
        method: clientReq.method ?? "GET",
        path: subPathWithQuery,
        headers: forwardHeaders,
        agent: entry.agent,
      },
      (upstreamRes) => {
        storeResponseCookies(entry.cookieJar, upstreamRes.headers["set-cookie"]);
        const contentType = String(upstreamRes.headers["content-type"] ?? "").toLowerCase();
        const isSse = contentType.includes("text/event-stream");
        const status = upstreamRes.statusCode ?? 502;
        recordServerRequest(entry.id, isSse ? "sse" : "http", clientReq.method ?? "GET", subPathname, status);

        /** @type {Record<string, string | string[]>} */
        const responseHeaders = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          if (HOP_BY_HOP_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
          responseHeaders[key] = value;
        }
        if (isSse) {
          clientRes.socket?.setTimeout(0);
          responseHeaders["cache-control"] = "no-cache";
          responseHeaders["x-accel-buffering"] = "no";
        }
        clientRes.writeHead(status, responseHeaders);
        if (isSse && typeof clientRes.flushHeaders === "function") {
          clientRes.flushHeaders();
        }
        upstreamRes.pipe(clientRes);
        upstreamRes.on("error", () => {
          if (!clientRes.writableEnded) clientRes.end();
        });
      },
    );

    let clientAborted = false;
    activeUpstreamReqs.add(upstreamReq);
    upstreamReq.on("close", () => {
      activeUpstreamReqs.delete(upstreamReq);
    });
    upstreamReq.on("error", () => {
      activeUpstreamReqs.delete(upstreamReq);
      if (clientAborted) return;
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 502);
      if (!clientRes.headersSent) {
        writeJson(clientRes, 502, { error: "upstream_unreachable" });
      } else if (!clientRes.writableEnded) {
        clientRes.end();
      }
    });

    // 브라우저가 SSE나 진행 중 요청을 닫으면 업스트림도 즉시 닫는다(계약 §7 규칙 5).
    clientRes.on("close", () => {
      if (!clientRes.writableEnded) {
        clientAborted = true;
        upstreamReq.destroy();
      }
    });

    clientReq.pipe(upstreamReq);
  }

  async function handleControlApi(pathname, req, res) {
    const method = req.method ?? "GET";
    if (pathname === `${CONTROL_PREFIX}/servers` && method === "GET") {
      writeJson(res, 200, {
        preferred: preferredId,
        servers: Array.from(servers.values(), toPublicDescriptor),
      });
      return;
    }

    if (pathname === `${CONTROL_PREFIX}/servers` && method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        writeJson(res, 400, { ok: false, reason: "pairing_target_invalid" });
        return;
      }
      const rawInput = typeof body?.accessLink === "string"
        ? body.accessLink
        : (typeof body?.url === "string" ? body.url : "");
      const parsed = parseLoopbackAccessLink(rawInput);
      if (!parsed) {
        writeJson(res, 400, { ok: false, reason: "pairing_target_invalid" });
        return;
      }
      for (const existing of servers.values()) {
        if (existing.target.authority === parsed.target.authority) {
          if (existing.kind === "home") {
            writeJson(res, 409, { ok: false, reason: "remote_host_is_self" });
            return;
          }
          existing.simulatedMode = null;
          writeJson(res, 200, { ok: true, id: existing.id, server: toPublicDescriptor(existing) });
          return;
        }
      }
      const probe = await probeLoopbackUpstream(parsed.target);
      if (!probe.reachable) {
        writeJson(res, 502, { ok: false, reason: "unreachable" });
        return;
      }
      let newId = `srv-${nextDynamicSeq}`;
      while (servers.has(newId)) {
        nextDynamicSeq += 1;
        newId = `srv-${nextDynamicSeq}`;
      }
      nextDynamicSeq += 1;
      const customLabel = typeof body?.label === "string" && body.label.trim().length > 0
        ? body.label.trim().slice(0, 64)
        : parsed.label;
      const created = registerServerEntry({
        id: newId,
        kind: "remote",
        label: customLabel ?? `Server ${newId}`,
        labelFixed: customLabel !== null,
        target: parsed.target,
      });
      writeJson(res, 200, { ok: true, id: created.id, server: toPublicDescriptor(created) });
      return;
    }

    if (pathname === `${CONTROL_PREFIX}/diagnostics` && method === "GET") {
      const requestCountsByServer = {};
      for (const [id, counters] of countsByServer.entries()) {
        requestCountsByServer[id] = { ...counters };
      }
      writeJson(res, 200, {
        startedAt,
        serverIds: Array.from(servers.keys()),
        rootBypass404Count: rootBypass404s.length,
        rootBypass404s: [...rootBypass404s],
        requestCountsByServer,
        recentRequests: [...recentRequests],
      });
      return;
    }

    if (pathname === `${CONTROL_PREFIX}/diagnostics/reset` && method === "POST") {
      rootBypass404s.length = 0;
      recentRequests.length = 0;
      for (const counters of countsByServer.values()) {
        counters.http = 0;
        counters.sse = 0;
        counters.ws = 0;
        counters.errors = 0;
      }
      writeJson(res, 200, { ok: true });
      return;
    }

    const serverActionMatch = pathname.match(/^\/_multi\/servers\/([^/]+)(?:\/(join|simulate))?$/u);
    if (serverActionMatch) {
      let targetId;
      try {
        targetId = decodeURIComponent(serverActionMatch[1] ?? "");
      } catch {
        writeJson(res, 400, { error: "invalid_server_id" });
        return;
      }
      const subAction = serverActionMatch[2] ?? null;
      const entry = servers.get(targetId);
      if (!entry) {
        writeJson(res, 404, { error: "server_not_found" });
        return;
      }

      if (subAction === null && method === "PATCH") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          writeJson(res, 400, { error: "invalid_json" });
          return;
        }
        const nextLabel = typeof body?.label === "string" ? body.label.trim().slice(0, 64) : "";
        if (!nextLabel) {
          writeJson(res, 400, { error: "invalid_label" });
          return;
        }
        entry.label = nextLabel;
        entry.labelFixed = true;
        writeJson(res, 200, { ok: true, server: toPublicDescriptor(entry) });
        return;
      }

      if (subAction === null && method === "DELETE") {
        if (entry.kind === "home") {
          writeJson(res, 400, { error: "cannot_forget_home" });
          return;
        }
        entry.cookieJar.clear();
        entry.agent.destroy();
        servers.delete(entry.id);
        writeJson(res, 200, { ok: true });
        return;
      }

      if (subAction === "join" && method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          body = {};
        }
        const cause = typeof body?.cause === "string" ? body.cause : "open";
        if (entry.simulatedMode === "unauthorized") {
          writeJson(res, 200, { kind: "pairing-needed" });
          return;
        }
        if (entry.simulatedMode === "closed") {
          if (cause === "reopen") {
            entry.simulatedMode = null;
          } else {
            writeJson(res, 200, { kind: "ended", reason: "reclaimed" });
            return;
          }
        }
        const probe = await probeLoopbackUpstream(entry.target);
        if (!probe.reachable) {
          writeJson(res, 200, { kind: "unreachable", retryAfterMs: null });
          return;
        }
        writeJson(res, 200, { kind: "joined", access: "full" });
        return;
      }

      if (subAction === "simulate" && method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          writeJson(res, 400, { error: "invalid_json" });
          return;
        }
        const mode = body?.mode;
        if (mode !== null && mode !== "closed" && mode !== "unauthorized") {
          writeJson(res, 400, { error: "invalid_mode" });
          return;
        }
        entry.simulatedMode = mode;
        writeJson(res, 200, { ok: true, id: entry.id, mode });
        return;
      }
    }

    writeJson(res, 404, { error: "not_found" });
  }

  function handleStaticConsole(pathname, res) {
    if (pathname === "/" || pathname === "/console") {
      res.writeHead(302, { Location: "/console/", "Cache-Control": "no-store" });
      res.end();
      return;
    }
    if (!pathname.startsWith("/console/")) {
      writeJson(res, 404, { error: "not_found" });
      return;
    }
    const subPath = pathname.slice("/console/".length);
    const indexPath = path.join(distDir, "index.html");
    if (!existsSync(indexPath)) {
      writeJson(res, 503, {
        error: "harness_dist_missing",
        hint: "Build with: pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts",
      });
      return;
    }
    if (subPath.length > 0) {
      const candidate = buildStaticFilePath(distDir, subPath);
      if (candidate && existsSync(candidate) && statSync(candidate).isFile()) {
        sendStaticFile(res, candidate);
        return;
      }
      if (subPath.startsWith("assets/") || path.posix.extname(subPath).length > 0) {
        writeJson(res, 404, { error: "asset_not_found" });
        return;
      }
    }
    sendStaticFile(res, indexPath);
  }

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = sanitizePathname(rawUrl);

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      recordRootBypass("http", req.method ?? "GET", rawUrl, req.headers.referer);
      writeJson(res, 404, { error: "root_api_bypass_forbidden", pathname });
      return;
    }

    if (pathname === CONTROL_PREFIX || pathname.startsWith(`${CONTROL_PREFIX}/`)) {
      void handleControlApi(pathname, req, res).catch(() => {
        if (!res.headersSent) writeJson(res, 500, { error: "internal_error" });
      });
      return;
    }

    if (pathname.startsWith("/s/")) {
      const route = parseRelayRoute(rawUrl);
      if (!route || !isSafeContractSubpath(route.subPathname)) {
        writeJson(res, 404, { error: "invalid_relay_path" });
        return;
      }
      const entry = servers.get(route.serverId);
      if (!entry) {
        writeJson(res, 404, { error: "unknown_server_id" });
        return;
      }
      proxyHttpToServer(entry, route.subPathname, route.subPathWithQuery, req, res);
      return;
    }

    handleStaticConsole(pathname, res);
  });

  server.on("connection", (socket) => {
    activeSockets.add(socket);
    socket.on("close", () => {
      activeSockets.delete(socket);
    });
  });

  server.on("upgrade", (req, clientSocket, head) => {
    const rawUrl = req.url ?? "/";
    const pathname = sanitizePathname(rawUrl);

    const rejectSocket = (statusLine) => {
      try {
        clientSocket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
      } catch {
        // 소켓 종료 무시
      }
      clientSocket.destroy();
    };

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      recordRootBypass("ws", "GET", rawUrl, req.headers.referer);
      rejectSocket("404 Not Found");
      return;
    }

    const address = server.address();
    const listeningPort = typeof address === "object" && address !== null ? address.port : port;
    const expectedOrigin = `http://127.0.0.1:${listeningPort}`;
    if (req.headers.origin !== undefined && req.headers.origin !== expectedOrigin) {
      rejectSocket("403 Forbidden");
      return;
    }

    const route = parseRelayRoute(rawUrl);
    if (!route || !isSafeContractSubpath(route.subPathname)) {
      rejectSocket("404 Not Found");
      return;
    }
    const entry = servers.get(route.serverId);
    if (!entry) {
      rejectSocket("404 Not Found");
      return;
    }
    if (entry.simulatedMode === "closed" || entry.simulatedMode === "unauthorized") {
      recordServerRequest(entry.id, "ws", "GET", route.subPathname, 401);
      rejectSocket("401 Unauthorized");
      return;
    }

    /** @type {Record<string, string | string[]>} */
    const upgradeHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const lower = key.toLowerCase();
      if (lower === "host" || lower === "origin" || lower === "cookie" || lower === "referer") continue;
      upgradeHeaders[key] = value;
    }
    upgradeHeaders.host = entry.target.authority;
    upgradeHeaders.origin = entry.target.origin;
    const cookieHeader = formatCookieHeader(entry.cookieJar);
    if (cookieHeader !== null) {
      upgradeHeaders.cookie = cookieHeader;
    }

    const upstreamReq = http.request({
      host: entry.target.host,
      port: entry.target.port,
      method: "GET",
      path: route.subPathWithQuery,
      headers: upgradeHeaders,
    });

    activeUpstreamReqs.add(upstreamReq);
    upstreamReq.on("close", () => {
      activeUpstreamReqs.delete(upstreamReq);
    });

    upstreamReq.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
      activeUpstreamReqs.delete(upstreamReq);
      storeResponseCookies(entry.cookieJar, upstreamRes.headers["set-cookie"]);
      recordServerRequest(entry.id, "ws", "GET", route.subPathname, 101);
      activeSockets.add(upstreamSocket);
      upstreamSocket.on("close", () => activeSockets.delete(upstreamSocket));

      const responseLines = [`HTTP/1.1 ${upstreamRes.statusCode ?? 101} ${upstreamRes.statusMessage ?? "Switching Protocols"}`];
      for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
        const name = upstreamRes.rawHeaders[i];
        const value = upstreamRes.rawHeaders[i + 1];
        if (!name || value === undefined) continue;
        if (name.toLowerCase() === "set-cookie") continue;
        responseLines.push(`${name}: ${value}`);
      }
      clientSocket.write(`${responseLines.join("\r\n")}\r\n\r\n`);
      if (upstreamHead.length > 0) clientSocket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);

      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);

      const teardown = () => {
        if (!upstreamSocket.destroyed) upstreamSocket.destroy();
        if (!clientSocket.destroyed) clientSocket.destroy();
      };
      upstreamSocket.on("error", teardown);
      clientSocket.on("error", teardown);
      upstreamSocket.on("close", teardown);
      clientSocket.on("close", teardown);
    });

    upstreamReq.on("response", (upstreamRes) => {
      activeUpstreamReqs.delete(upstreamReq);
      const status = upstreamRes.statusCode ?? 502;
      recordServerRequest(entry.id, "ws", "GET", route.subPathname, status);
      upstreamRes.resume();
      rejectSocket(`${status} ${upstreamRes.statusMessage ?? "Refused"}`);
    });

    upstreamReq.on("error", () => {
      activeUpstreamReqs.delete(upstreamReq);
      recordServerRequest(entry.id, "ws", "GET", route.subPathname, 502);
      rejectSocket("502 Bad Gateway");
    });

    upstreamReq.end();
  });

  let actualPort = port;
  let started = false;
  let closed = false;

  return {
    get url() {
      return `http://127.0.0.1:${actualPort}/console/`;
    },
    get origin() {
      return `http://127.0.0.1:${actualPort}`;
    },
    get port() {
      return actualPort;
    },
    start() {
      if (started) return Promise.resolve(this.url);
      started = true;
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.removeListener("error", reject);
          const addr = server.address();
          actualPort = typeof addr === "object" && addr !== null ? addr.port : port;
          resolve(this.url);
        });
      });
    },
    close() {
      if (closed) return Promise.resolve();
      closed = true;
      for (const req of activeUpstreamReqs) req.destroy();
      activeUpstreamReqs.clear();
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      for (const entry of servers.values()) {
        entry.cookieJar.clear();
        entry.agent.destroy();
      }
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}

function parseCliArgs(argv) {
  const servers = [];
  let port = 0;
  let distDir = DEFAULT_DIST_DIR;
  let preferred = null;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--server" && argv[i + 1]) {
      servers.push(parseLoopbackServerSpec(argv[i + 1], servers.length));
      i += 1;
    } else if (arg === "--port" && argv[i + 1]) {
      port = Number.parseInt(argv[i + 1], 10);
      i += 1;
    } else if (arg === "--dist-dir" && argv[i + 1]) {
      distDir = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === "--preferred" && argv[i + 1]) {
      preferred = argv[i + 1];
      i += 1;
    } else if (arg === "--quiet") {
      quiet = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node runtime/fleet-web/dev-multi/relay.mjs --server <id>=[<label>=]<http://127.0.0.1:port> [--server ...] [--port 0] [--dist-dir <dir>] [--preferred <id>]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { servers, port, distDir, preferred, quiet };
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.servers.length === 0) {
    process.stderr.write("[dev-multi] at least one --server <id>=[<label>=]<http://127.0.0.1:port> is required\n");
    process.exit(1);
  }
  const indexPath = path.join(parsed.distDir, "index.html");
  if (!existsSync(indexPath)) {
    process.stderr.write(
      `[dev-multi] missing ${indexPath}. Build first: pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts\n`,
    );
    process.exit(1);
  }
  const relay = createMultiRelayServer(parsed);
  relay.start().then((url) => {
    const ids = parsed.servers.map((s) => s.id).join(", ");
    process.stdout.write(`READY ${url} servers=[${ids}]\n`);
  }).catch((error) => {
    process.stderr.write(`[dev-multi] failed to start: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });

  const shutdown = () => {
    void relay.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGHUP", shutdown);
}
