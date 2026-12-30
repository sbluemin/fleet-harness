#!/usr/bin/env node
// Verification-only multi-server harness (Criterion 4); excluded from `@dotobokuri/fleet-console` (built only via `vite.dev-multi.config.ts` -> `dist-dev-multi/`).
// Never attaches to real remote servers or the user's real Console (`~/.fleet`): CLI spawns and owns isolated loopback Consoles under `os.tmpdir()` or `<repo>/.fleet/e2e-*` with `fake-claude.mjs` and stops only its own recorded PIDs.
// To remove: delete `runtime/fleet-web/dev-multi/`, `runtime/fleet-web/vite.dev-multi.config.ts`, and `runtime/fleet-web/.gitignore`.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const DEFAULT_DIST_DIR = path.resolve(__dirname, "../dist-dev-multi");
const DEFAULT_CONSOLE_CLI = path.join(REPO_ROOT, "runtime/fleet-console/dist/cli.mjs");
const DEFAULT_FAKE_CLAUDE = path.join(REPO_ROOT, ".claude/skills/console-e2e/scripts/fake-claude.mjs");

const CONTROL_PREFIX = "/_multi";
const MAX_RECENT_REQUESTS = 500;
const MAX_BYPASS_ENTRIES = 200;
const RELAY_MAX_SOCKETS_PER_SERVER = 12;
const PROBE_TIMEOUT_MS = 3_000;
const CONSOLE_START_TIMEOUT_MS = 25_000;
const CONSOLE_STOP_TIMEOUT_MS = 12_000;

const RELAY_RULE6_REFUSED_DESTINATIONS = new Set([
  "document",
  "iframe",
  "frame",
  "embed",
  "object",
  "script",
  "worker",
  "sharedworker",
  "serviceworker",
  "style",
  "font",
  "manifest",
]);

function parseHeaderTokens(raw) {
  if (raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .flatMap((entry) => String(entry).split(","))
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
}

/**
 * 계약 v0.50 §7 규칙 6 다운로드 예외: 응답 `Content-Disposition`을 반드시 `attachment`로 강제하고
 * 상류가 보낸 `filename`·`filename*` 매개변수만 안전하게 유지한다.
 */
export function forceAttachmentContentDisposition(raw) {
  const value = Array.isArray(raw)
    ? raw.find((item) => typeof item === "string" && item.trim().length > 0)
    : raw;
  if (typeof value !== "string") return "attachment";
  if (/[\r\n\u0000]/u.test(value)) return "attachment";
  const semiIdx = value.indexOf(";");
  if (semiIdx === -1) return "attachment";
  const rawParams = value.slice(semiIdx + 1);
  const params = [];
  let current = "";
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < rawParams.length; i += 1) {
    const ch = rawParams[i];
    if (inQuotes) {
      current += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inQuotes = false;
      }
      continue;
    }
    if (ch === "\"") {
      inQuotes = true;
      current += ch;
    } else if (ch === ";") {
      params.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (inQuotes) return "attachment";
  if (current.trim().length > 0) params.push(current.trim());

  const kept = [];
  for (const param of params) {
    const eqIdx = param.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = param.slice(0, eqIdx).trim().toLowerCase();
    const val = param.slice(eqIdx + 1).trim();
    if ((name === "filename" || name === "filename*") && val.length > 0) {
      kept.push(`${name}=${val}`);
    }
  }
  return kept.length > 0 ? `attachment; ${kept.join("; ")}` : "attachment";
}

/**
 * 계약 v0.50 §7 규칙 6("중계된 응답은 앱으로 동작하지 않는다") 요청 종류 검사.
 * - 브라우저가 탐색(`Sec-Fetch-Mode: navigate`) 또는 문서·프레임·내장 객체·실행/스타일/폰트 자산
 *   (`Sec-Fetch-Dest`)으로 표기한 `/s/<id>/…`·`/_multi/…` 요청을 상류에 닿기 전에 거절한다.
 * - 좁은 예외: 중계 경로(`/s/<id>/…`, `allowNavigateDownload: true`)의 `GET`이면서
 *   `Sec-Fetch-Mode: navigate`·`Sec-Fetch-Dest: empty`(`<a download>`)인 요청만 통과시키고
 *   응답에 `Content-Disposition: attachment`(상류 filename 유지)·`sandbox`·`nosniff`를 강제한다.
 * - Fetch 메타데이터가 없는 요청은 통과시키고 문서 CSP와 중계 `sandbox`+`nosniff`로 막는다.
 */
export function inspectRelayRule6Request(headers, options = {}) {
  const method = typeof options?.method === "string" ? options.method.trim().toUpperCase() : "";
  const allowNavigateDownload = options?.allowNavigateDownload === true;
  const modes = parseHeaderTokens(headers?.["sec-fetch-mode"]);
  const dests = parseHeaderTokens(headers?.["sec-fetch-dest"]);
  const secFetchMode = modes.length > 0 ? modes.join(", ") : null;
  const secFetchDest = dests.length > 0 ? dests.join(", ") : null;
  if (modes.includes("navigate")) {
    if (
      allowNavigateDownload
      && method === "GET"
      && modes.length === 1
      && dests.length === 1
      && dests[0] === "empty"
    ) {
      return {
        refused: false,
        reason: null,
        forcedAttachment: true,
        secFetchMode,
        secFetchDest,
      };
    }
    return {
      refused: true,
      reason: "sec_fetch_mode_navigate",
      forcedAttachment: false,
      secFetchMode,
      secFetchDest,
    };
  }
  if (dests.some((dest) => RELAY_RULE6_REFUSED_DESTINATIONS.has(dest))) {
    return {
      refused: true,
      reason: "sec_fetch_dest_forbidden",
      forcedAttachment: false,
      secFetchMode,
      secFetchDest,
    };
  }
  return {
    refused: false,
    reason: null,
    forcedAttachment: false,
    secFetchMode,
    secFetchDest,
  };
}

/**
 * 계약 v0.49 §7 규칙 6 앱 문서 CSP: script/worker/style/font 출처를 정적 경로(`/console/`)로만
 * 한정해 중계 경로(`/s/<id>/…`)를 배제하고, frame/object/form/base 변경을 차단한다.
 */
function buildConsoleSecurityHeaders(appOrigin) {
  const staticPrefix = appOrigin ? `${appOrigin}/console/` : "'self'";
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      `script-src ${staticPrefix}`,
      `worker-src ${staticPrefix} blob:`,
      `style-src ${staticPrefix} 'unsafe-inline'`,
      `font-src ${staticPrefix} data:`,
      "img-src 'self' data: blob:",
      "connect-src 'self' ws: wss: https://api.github.com/repos/sbluemin/fleet-harness",
      "object-src 'none'",
      "frame-src 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  };
}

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

/** 규칙 6: 상류가 `sandbox` CSP나 `nosniff`를 완화·중복하지 못하도록 제거하는 응답 헤더. */
const STRIPPED_RELAY_RESPONSE_HEADERS = new Set([
  "content-security-policy",
  "content-security-policy-report-only",
  "x-content-type-options",
]);

const STRIPPED_PROVIDER_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "XAI_API_KEY",
];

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

function resolveRealish(targetPath) {
  const pending = [];
  let current = path.resolve(targetPath);
  for (;;) {
    try {
      return path.join(realpathSync(current), ...pending.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.join(current, ...pending.reverse());
      }
      pending.push(path.basename(current));
      current = parent;
    }
  }
}

function isStrictlyInside(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function isInsideOrEqual(candidate, root) {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isInsideRepoE2e(candidate, repoFleetDir) {
  if (!isStrictlyInside(candidate, repoFleetDir)) return false;
  const rel = path.relative(repoFleetDir, candidate);
  const firstSegment = rel.split(path.sep)[0] ?? "";
  return firstSegment.startsWith("e2e-") && firstSegment.length > "e2e-".length;
}

/**
 * 격리 실행 폴더 경계 검사(사람의 실제 Console·`~/.fleet`·`~/.claude` 접근을 구조적으로 차단).
 * 허용 위치는 오직 `os.tmpdir()` 하위 또는 `<repoRoot>/.fleet/e2e-*` 하위뿐이며,
 * 심볼릭 링크 우회를 막기 위해 어휘 경로와 최근접 기존 조상의 `realpath`를 모두 검사한다.
 */
export function assertIsolatedRunDir(dirPath, options = {}) {
  if (typeof dirPath !== "string" || dirPath.trim().length === 0) {
    throw new Error("Isolated run directory path is required");
  }
  const lexical = path.resolve(dirPath);
  const real = resolveRealish(lexical);

  const homeLexical = path.resolve(options.homeDir ?? os.homedir());
  const homeReal = resolveRealish(homeLexical);
  const forbiddenRoots = [
    path.join(homeLexical, ".fleet"),
    path.join(homeReal, ".fleet"),
    path.join(homeLexical, ".claude"),
    path.join(homeReal, ".claude"),
  ];
  for (const forbidden of forbiddenRoots) {
    if (isInsideOrEqual(lexical, forbidden) || isInsideOrEqual(real, forbidden)) {
      throw new Error(`Refusing protected path outside isolated harness roots: ${dirPath}`);
    }
  }
  if (lexical === homeLexical || real === homeReal) {
    throw new Error(`Refusing home directory as isolated run root: ${dirPath}`);
  }

  const tmpLexical = path.resolve(options.tmpDir ?? os.tmpdir());
  const tmpReal = resolveRealish(tmpLexical);
  const repoRoot = path.resolve(options.repoRoot ?? REPO_ROOT);
  const repoFleetCandidates = [path.join(repoRoot, ".fleet")];
  // 워크트리(`<repo>/.fleet/worktrees/<name>`)에서 실행할 때는 상위 저장소의 `.fleet/e2e-*`도 허용한다.
  if (
    path.basename(path.dirname(repoRoot)) === "worktrees"
    && path.basename(path.dirname(path.dirname(repoRoot))) === ".fleet"
  ) {
    repoFleetCandidates.push(path.dirname(path.dirname(repoRoot)));
  }

  const inTmp = isStrictlyInside(lexical, tmpLexical) && isStrictlyInside(real, tmpReal);
  const inRepoE2e = repoFleetCandidates.some((repoFleetLexical) => {
    const repoFleetReal = resolveRealish(repoFleetLexical);
    return isInsideRepoE2e(lexical, repoFleetLexical) && isInsideRepoE2e(real, repoFleetReal);
  });
  if (!inTmp && !inRepoE2e) {
    throw new Error(
      `Isolated run directory must live inside os.tmpdir() or <repo>/.fleet/e2e-*: ${dirPath}`,
    );
  }
  return real;
}

/**
 * 인프로세스 단위 시험·자체 기동 Console 전용 루프백 대상 URL 파서.
 * CLI나 HTTP `manage.add`로는 임의 포트를 받지 않는다.
 */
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
 * CLI `--isolated <id>=[<label>=]<allowedRunDir>` 파싱.
 * 경로는 즉시 `assertIsolatedRunDir`로 검증한다.
 */
export function parseIsolatedRunSpec(spec, index = 0, guardOptions = {}) {
  const firstEq = spec.indexOf("=");
  if (firstEq <= 0) {
    throw new Error("Invalid --isolated spec: expected <id>=[<label>=]<isolatedRunDir>");
  }
  const id = assertValidServerId(spec.slice(0, firstEq).trim());
  const rest = spec.slice(firstEq + 1);
  let label = id;
  let labelFixed = false;
  let rawDir = rest;
  const secondEq = rest.indexOf("=");
  if (secondEq > 0) {
    label = rest.slice(0, secondEq).trim() || id;
    labelFixed = true;
    rawDir = rest.slice(secondEq + 1).trim();
  }
  const runDir = assertIsolatedRunDir(rawDir, guardOptions);
  return {
    id,
    kind: id === "home" || index === 0 ? "home" : "remote",
    label,
    labelFixed,
    runDir,
    autoCreated: false,
  };
}

/**
 * 1단계 `manage.add(accessLink)` 안전한 명령 파서:
 * 임의 `http://127.0.0.1:<port>`는 사람 Console 접속 위험으로 구조적 거부한다.
 * 오직 하네스 자체 기동(`fleet-dev-multi://spawn[?label=...]`) 또는
 * 기존 하네스 서버 재인증(`fleet-dev-multi://reauth/<serverId>`)만 허용한다.
 */
export function parseHarnessAddCommand(rawInput) {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed.startsWith("fleet-dev-multi://")) return null;
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.hostname === "spawn") {
    const rawLabel = parsed.searchParams.get("label");
    const label = rawLabel && rawLabel.trim().length > 0 ? rawLabel.trim().slice(0, 64) : null;
    return { action: "spawn", label };
  }
  if (parsed.hostname === "reauth") {
    const rawId = parsed.pathname.replace(/^\/+/u, "").trim();
    if (!rawId || rawId.includes("/")) return null;
    try {
      return { action: "reauth", id: assertValidServerId(decodeURIComponent(rawId)) };
    } catch {
      return null;
    }
  }
  return null;
}

function readProcessIdentity(pid) {
  try {
    const out = execFileSync("ps", ["-o", "ppid=,lstart=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!out) return null;
    const match = out.match(/^(\d+)\s+(.+)$/u);
    if (!match) return null;
    return {
      ppid: Number.parseInt(match[1], 10),
      lstart: match[2].trim(),
    };
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function buildIsolatedEnv(runDir, fakeClaudePath) {
  const homeDir = path.join(runDir, "home");
  const dataDir = path.join(runDir, "console");
  const claudeConfigDir = path.join(runDir, "claude");
  const claudeTmpDir = path.join(runDir, "claude-tmp");
  const fakeClaudeDir = path.join(runDir, "fake-claude");
  const xdgConfig = path.join(runDir, "xdg-config");
  const xdgData = path.join(runDir, "xdg-data");
  const xdgCache = path.join(runDir, "xdg-cache");
  const xdgState = path.join(runDir, "xdg-state");
  const tmpDir = path.join(runDir, "tmp");

  for (const dir of [homeDir, dataDir, claudeConfigDir, claudeTmpDir, fakeClaudeDir, xdgConfig, xdgData, xdgCache, xdgState, tmpDir]) {
    mkdirSync(dir, { recursive: true });
  }

  /** @type {Record<string, string>} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const key of STRIPPED_PROVIDER_ENV_KEYS) {
    delete env[key];
  }

  env.HOME = homeDir;
  env.FLEET_CONSOLE_DATA_DIR = dataDir;
  env.CLAUDE_CONFIG_DIR = claudeConfigDir;
  env.CLAUDE_CODE_TMPDIR = claudeTmpDir;
  env.CLAUDE_BIN = fakeClaudePath;
  env.FAKE_CLAUDE_DIR = fakeClaudeDir;
  env.XDG_CONFIG_HOME = xdgConfig;
  env.XDG_DATA_HOME = xdgData;
  env.XDG_CACHE_HOME = xdgCache;
  env.XDG_STATE_HOME = xdgState;
  env.TMPDIR = tmpDir;

  return { env, dataDir, fakeClaudeDir };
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

function writeJson(res, status, body, options = {}) {
  if (res.writableEnded || res.destroyed) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  /** @type {Record<string, string>} */
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (options.sandbox === true) {
    headers["Content-Security-Policy"] = "sandbox";
  }
  if (options.attachment === true) {
    headers["Content-Disposition"] = "attachment";
  }
  res.writeHead(status, headers);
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

/**
 * 격리 Console 프로세스를 하네스가 직접 기동하고, `lock.pid === child.pid`로
 * 소유권을 증명한 뒤 포트·PID·`lstart`를 돌려준다.
 */
export async function launchOwnedIsolatedConsole(options) {
  const runDir = assertIsolatedRunDir(options.runDir, options.guardOptions);
  const cliPath = path.resolve(options.cliPath ?? DEFAULT_CONSOLE_CLI);
  const fakeClaudePath = path.resolve(options.fakeClaudePath ?? DEFAULT_FAKE_CLAUDE);

  if (!existsSync(cliPath)) {
    throw new Error(`Missing Console CLI bundle: ${cliPath}. Run: pnpm --filter @dotobokuri/fleet-console build`);
  }
  if (!existsSync(fakeClaudePath)) {
    throw new Error(`Missing fake-claude fixture: ${fakeClaudePath}`);
  }

  const { env, dataDir, fakeClaudeDir } = buildIsolatedEnv(runDir, fakeClaudePath);
  const lockPath = path.join(dataDir, "console.lock");

  // 이미 떠 있는 외부 프로세스의 lock을 가로채지 않는다.
  if (existsSync(lockPath)) {
    try {
      const existing = JSON.parse(readFileSync(lockPath, "utf8"));
      if (typeof existing?.pid === "number" && isPidAlive(existing.pid)) {
        throw new Error(`Refusing to reuse already-running Console pid=${existing.pid} in ${runDir}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Refusing to reuse")) throw error;
    }
  }

  const child = spawn(process.execPath, [cliPath, "serve"], {
    env,
    stdio: ["ignore", "ignore", "pipe"],
  });

  if (typeof child.pid !== "number") {
    throw new Error(`Failed to spawn isolated Console in ${runDir}`);
  }
  const pid = child.pid;
  const identity = readProcessIdentity(pid) ?? { ppid: process.pid, lstart: "" };
  let stderrTail = "";
  child.stderr?.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-2000);
  });

  let exitedCode = null;
  child.once("exit", (code) => {
    exitedCode = code ?? 1;
  });

  const stopOwned = async () => {
    const live = readProcessIdentity(pid);
    if (!live) return;
    if (identity.lstart && live.lstart !== identity.lstart) return;
    if (identity.ppid && live.ppid !== identity.ppid) return;
    try {
      execFileSync(process.execPath, [cliPath, "stop"], {
        env,
        timeout: CONSOLE_STOP_TIMEOUT_MS,
        stdio: "ignore",
      });
    } catch {
      // cli.mjs stop 실패 시 검증된 자기 PID 하나에만 SIGTERM을 보낸다.
      const still = readProcessIdentity(pid);
      if (still && (!identity.lstart || still.lstart === identity.lstart)) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // 이미 종료됨
        }
      }
    }
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline && isPidAlive(pid)) {
      await new Promise((r) => setTimeout(r, 100));
    }
  };

  try {
    const deadline = Date.now() + CONSOLE_START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (exitedCode !== null) {
        throw new Error(`Isolated Console exited early (code=${exitedCode}): ${stderrTail}`);
      }
      if (existsSync(lockPath)) {
        try {
          const parsed = JSON.parse(readFileSync(lockPath, "utf8"));
          if (parsed && Number(parsed.pid) === pid && Number.isInteger(parsed.port) && parsed.port > 0) {
            const target = parseLoopbackTargetUrl(`http://127.0.0.1:${parsed.port}`);
            if (target) {
              const probe = await probeLoopbackUpstream(target);
              if (probe.reachable && probe.status === 200) {
                return {
                  runDir,
                  dataDir,
                  fakeClaudeDir,
                  pid,
                  ppid: identity.ppid,
                  lstart: identity.lstart,
                  port: target.port,
                  target,
                  stop: stopOwned,
                };
              }
            }
          }
        } catch {
          // lock 파일 쓰기 진행 중 — 재시도
        }
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for isolated Console pid=${pid} in ${runDir}`);
  } catch (error) {
    await stopOwned();
    throw error;
  }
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

function sendStaticFile(res, filePath, appOrigin) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
  const body = readFileSync(filePath);
  res.writeHead(200, {
    ...buildConsoleSecurityHeaders(appOrigin),
    "Content-Type": mime,
    "Content-Length": String(body.byteLength),
  });
  res.end(body);
}

/**
 * 단일 출처 `/s/<connectionId>/api/v1/...` 로컬 중계 서버를 생성한다.
 * - 루트 `/api/v1/*` 요청·WS 업그레이드는 항상 404를 반환하고 `rootBypass404s`에 수집한다.
 * - 쿠키 저장소는 프로세스 메모리에만 존재하며 응답·로그·진단으로 노출되지 않는다.
 * - `POST /_multi/servers`는 임의 포트 URL을 거부하고 `fleet-dev-multi://spawn|reauth`만 허용한다.
 */
export function createMultiRelayServer(options = {}) {
  const distDir = path.resolve(options.distDir ?? DEFAULT_DIST_DIR);
  const port = options.port ?? 0;
  const preferredId = options.preferred ?? null;
  const quiet = options.quiet === true;
  const onSpawnServer = typeof options.onSpawnServer === "function" ? options.onSpawnServer : null;
  const onForgetServer = typeof options.onForgetServer === "function" ? options.onForgetServer : null;
  const startedAt = new Date().toISOString();

  /** @type {Map<string, { id: string; kind: "home" | "remote"; label: string; labelFixed: boolean; detail: string | null; mark: { letters: string; tone: string } | null; target: { host: string; port: number; authority: string; origin: string }; agent: http.Agent; cookieJar: Map<string, string>; simulatedMode: null | "closed" | "unauthorized" }>} */
  const servers = new Map();
  let nextDynamicSeq = 1;
  let requestSeq = 0;

  /** @type {Array<{ seq: number; at: string; kind: "http" | "ws"; method: string; pathname: string; refererPath: string | null }>} */
  const rootBypass404s = [];
  /** @type {Array<{ seq: number; at: string; method: string; pathname: string; reason: string; secFetchMode: string | null; secFetchDest: string | null }>} */
  const rule6Refusals = [];
  /** @type {Array<{ seq: number; at: string; serverId: string; kind: "http" | "sse" | "ws"; method: string; pathname: string; status: number; secFetchMode: string | null; secFetchDest: string | null; forcedAttachment: boolean }>} */
  const recentRequests = [];
  /** @type {Map<string, { http: number; sse: number; ws: number; errors: number }>} */
  const countsByServer = new Map();

  const activeSockets = new Set();
  const activeUpstreamReqs = new Set();

  function writeRelayJson(res, status, body, options = {}) {
    writeJson(res, status, body, { sandbox: true, attachment: options.attachment === true });
  }

  function recordRule6Refusal(method, rawUrl, check) {
    requestSeq += 1;
    const pathname = sanitizePathname(rawUrl);
    rule6Refusals.push({
      seq: requestSeq,
      at: new Date().toISOString(),
      method,
      pathname,
      reason: check.reason ?? "forbidden",
      secFetchMode: check.secFetchMode,
      secFetchDest: check.secFetchDest,
    });
    if (rule6Refusals.length > MAX_BYPASS_ENTRIES) {
      rule6Refusals.splice(0, rule6Refusals.length - MAX_BYPASS_ENTRIES);
    }
    if (!quiet) {
      process.stderr.write(
        `[dev-multi] RELAY_RULE6_REFUSED ${method} ${pathname} reason=${check.reason} mode=${check.secFetchMode ?? "-"} dest=${check.secFetchDest ?? "-"}\n`,
      );
    }
  }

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

  function recordServerRequest(serverId, kind, method, rawSubPath, status, fetchMeta = null) {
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
      secFetchMode: fetchMeta?.secFetchMode ?? null,
      secFetchDest: fetchMeta?.secFetchDest ?? null,
      forcedAttachment: fetchMeta?.forcedAttachment === true,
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
      accessPath: entry.accessPath,
      ...(entry.fleetId ? { fleetId: entry.fleetId } : {}),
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
      accessPath: spec.accessPath === "ssh" ? "ssh" : null,
      fleetId: typeof spec.fleetId === "string" ? spec.fleetId : null,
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

  function proxyHttpToServer(entry, subPathname, subPathWithQuery, clientReq, clientRes, fetchMeta = null) {
    const forceAttachment = fetchMeta?.forcedAttachment === true;
    if (entry.simulatedMode === "closed") {
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 401, fetchMeta);
      writeRelayJson(clientRes, 401, { error: "unauthorized", reason: "reclaimed" }, { attachment: forceAttachment });
      return;
    }
    if (entry.simulatedMode === "unauthorized") {
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 401, fetchMeta);
      writeRelayJson(clientRes, 401, { error: "unauthorized" }, { attachment: forceAttachment });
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
        if (forceAttachment && status >= 300 && status < 400) {
          upstreamRes.resume();
          recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 403, fetchMeta);
          writeRelayJson(clientRes, 403, { error: "relay_rule6_redirect_refused" }, { attachment: true });
          return;
        }
        recordServerRequest(entry.id, isSse ? "sse" : "http", clientReq.method ?? "GET", subPathname, status, fetchMeta);

        /** @type {Record<string, string | string[]>} */
        const responseHeaders = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (value === undefined) continue;
          const lower = key.toLowerCase();
          if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) continue;
          if (STRIPPED_RELAY_RESPONSE_HEADERS.has(lower)) continue;
          if (forceAttachment && lower === "content-disposition") continue;
          responseHeaders[key] = value;
        }
        // 계약 v0.50 §7 규칙 6: WebSocket 업그레이드 외의 모든 중계 응답에 상류가 완화할 수 없는
        // `Content-Security-Policy: sandbox`와 `X-Content-Type-Options: nosniff`를 강제하고,
        // 다운로드 예외(`GET` + `navigate` + `empty`)는 `Content-Disposition: attachment`(상류 filename 유지)도 강제한다.
        responseHeaders["content-security-policy"] = "sandbox";
        responseHeaders["x-content-type-options"] = "nosniff";
        if (forceAttachment) {
          responseHeaders["content-disposition"] = forceAttachmentContentDisposition(
            upstreamRes.headers["content-disposition"],
          );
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
      recordServerRequest(entry.id, "http", clientReq.method ?? "GET", subPathname, 502, fetchMeta);
      if (!clientRes.headersSent) {
        writeRelayJson(clientRes, 502, { error: "upstream_unreachable" }, { attachment: forceAttachment });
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
      writeRelayJson(res, 200, {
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
        writeRelayJson(res, 400, { ok: false, reason: "pairing_target_invalid" });
        return;
      }
      const rawInput = typeof body?.accessLink === "string" ? body.accessLink : "";
      const cmd = parseHarnessAddCommand(rawInput);
      if (!cmd) {
        writeRelayJson(res, 400, { ok: false, reason: "pairing_target_invalid" });
        return;
      }

      if (cmd.action === "reauth") {
        const existing = servers.get(cmd.id);
        if (!existing) {
          writeRelayJson(res, 404, { ok: false, reason: "unreachable" });
          return;
        }
        if (existing.kind === "home") {
          writeRelayJson(res, 409, { ok: false, reason: "remote_host_is_self" });
          return;
        }
        existing.simulatedMode = null;
        writeRelayJson(res, 200, { ok: true, id: existing.id, server: toPublicDescriptor(existing) });
        return;
      }

      if (!onSpawnServer) {
        writeRelayJson(res, 503, { ok: false, reason: "unreachable" });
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
        : cmd.label;

      let spawned;
      try {
        spawned = await onSpawnServer({ id: newId, label: customLabel ?? `Server ${newId}` });
      } catch {
        writeRelayJson(res, 502, { ok: false, reason: "unreachable" });
        return;
      }
      const target = spawned?.target ?? parseLoopbackTargetUrl(spawned?.url);
      if (!target) {
        writeRelayJson(res, 502, { ok: false, reason: "unreachable" });
        return;
      }
      const created = registerServerEntry({
        id: newId,
        kind: "remote",
        label: customLabel ?? spawned.label ?? `Server ${newId}`,
        labelFixed: customLabel !== null,
        target,
      });
      writeRelayJson(res, 200, { ok: true, id: created.id, server: toPublicDescriptor(created) });
      return;
    }

    if (pathname === `${CONTROL_PREFIX}/diagnostics` && method === "GET") {
      const requestCountsByServer = {};
      for (const [id, counters] of countsByServer.entries()) {
        requestCountsByServer[id] = { ...counters };
      }
      writeRelayJson(res, 200, {
        startedAt,
        serverIds: Array.from(servers.keys()),
        rootBypass404Count: rootBypass404s.length,
        rootBypass404s: [...rootBypass404s],
        rule6RefusalCount: rule6Refusals.length,
        rule6Refusals: [...rule6Refusals],
        requestCountsByServer,
        recentRequests: [...recentRequests],
      });
      return;
    }

    if (pathname === `${CONTROL_PREFIX}/diagnostics/reset` && method === "POST") {
      rootBypass404s.length = 0;
      rule6Refusals.length = 0;
      recentRequests.length = 0;
      for (const counters of countsByServer.values()) {
        counters.http = 0;
        counters.sse = 0;
        counters.ws = 0;
        counters.errors = 0;
      }
      writeRelayJson(res, 200, { ok: true });
      return;
    }

    const serverActionMatch = pathname.match(/^\/_multi\/servers\/([^/]+)(?:\/(join|simulate))?$/u);
    if (serverActionMatch) {
      let targetId;
      try {
        targetId = decodeURIComponent(serverActionMatch[1] ?? "");
      } catch {
        writeRelayJson(res, 400, { error: "invalid_server_id" });
        return;
      }
      const subAction = serverActionMatch[2] ?? null;
      const entry = servers.get(targetId);
      if (!entry) {
        writeRelayJson(res, 404, { error: "server_not_found" });
        return;
      }

      if (subAction === null && method === "PATCH") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          writeRelayJson(res, 400, { error: "invalid_json" });
          return;
        }
        const nextLabel = typeof body?.label === "string" ? body.label.trim().slice(0, 64) : "";
        if (!nextLabel) {
          writeRelayJson(res, 400, { error: "invalid_label" });
          return;
        }
        entry.label = nextLabel;
        entry.labelFixed = true;
        writeRelayJson(res, 200, { ok: true, server: toPublicDescriptor(entry) });
        return;
      }

      if (subAction === null && method === "DELETE") {
        if (entry.kind === "home") {
          writeRelayJson(res, 400, { error: "cannot_forget_home" });
          return;
        }
        entry.cookieJar.clear();
        entry.agent.destroy();
        servers.delete(entry.id);
        if (onForgetServer) {
          await Promise.resolve(onForgetServer(entry.id)).catch(() => undefined);
        }
        writeRelayJson(res, 200, { ok: true });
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
          writeRelayJson(res, 200, { kind: "pairing-needed" });
          return;
        }
        if (entry.simulatedMode === "closed") {
          if (cause === "reopen") {
            entry.simulatedMode = null;
          } else {
            writeRelayJson(res, 200, { kind: "ended", reason: "reclaimed" });
            return;
          }
        }
        const probe = await probeLoopbackUpstream(entry.target);
        if (!probe.reachable) {
          writeRelayJson(res, 200, { kind: "unreachable", retryAfterMs: null });
          return;
        }
        writeRelayJson(res, 200, { kind: "joined", access: "full" });
        return;
      }

      if (subAction === "simulate" && method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          writeRelayJson(res, 400, { error: "invalid_json" });
          return;
        }
        const mode = body?.mode;
        if (mode !== null && mode !== "closed" && mode !== "unauthorized") {
          writeRelayJson(res, 400, { error: "invalid_mode" });
          return;
        }
        entry.simulatedMode = mode;
        writeRelayJson(res, 200, { ok: true, id: entry.id, mode });
        return;
      }
    }

    writeRelayJson(res, 404, { error: "not_found" });
  }

  function handleStaticConsole(pathname, res, appOrigin) {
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
        sendStaticFile(res, candidate, appOrigin);
        return;
      }
      if (subPath.startsWith("assets/") || path.posix.extname(subPath).length > 0) {
        writeJson(res, 404, { error: "asset_not_found" });
        return;
      }
    }
    sendStaticFile(res, indexPath, appOrigin);
  }

  const server = http.createServer((req, res) => {
    const rawUrl = req.url ?? "/";
    const pathname = sanitizePathname(rawUrl);

    if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) {
      recordRootBypass("http", req.method ?? "GET", rawUrl, req.headers.referer);
      writeRelayJson(res, 404, { error: "root_api_bypass_forbidden", pathname });
      return;
    }

    if (pathname === CONTROL_PREFIX || pathname.startsWith(`${CONTROL_PREFIX}/`)) {
      const rule6 = inspectRelayRule6Request(req.headers, {
        method: req.method,
        allowNavigateDownload: false,
      });
      if (rule6.refused) {
        recordRule6Refusal(req.method ?? "GET", rawUrl, rule6);
        writeRelayJson(res, 403, {
          error: "relay_rule6_refused",
          reason: rule6.reason,
          secFetchMode: rule6.secFetchMode,
          secFetchDest: rule6.secFetchDest,
        });
        return;
      }
      void handleControlApi(pathname, req, res).catch(() => {
        if (!res.headersSent) writeRelayJson(res, 500, { error: "internal_error" });
      });
      return;
    }

    if (pathname === "/s" || pathname.startsWith("/s/")) {
      const rule6 = inspectRelayRule6Request(req.headers, {
        method: req.method,
        allowNavigateDownload: true,
      });
      if (rule6.refused) {
        recordRule6Refusal(req.method ?? "GET", rawUrl, rule6);
        writeRelayJson(res, 403, {
          error: "relay_rule6_refused",
          reason: rule6.reason,
          secFetchMode: rule6.secFetchMode,
          secFetchDest: rule6.secFetchDest,
        });
        return;
      }
      const route = parseRelayRoute(rawUrl);
      if (!route || !isSafeContractSubpath(route.subPathname)) {
        writeRelayJson(res, 404, { error: "invalid_relay_path" }, { attachment: rule6.forcedAttachment });
        return;
      }
      const entry = servers.get(route.serverId);
      if (!entry) {
        writeRelayJson(res, 404, { error: "unknown_server_id" }, { attachment: rule6.forcedAttachment });
        return;
      }
      proxyHttpToServer(entry, route.subPathname, route.subPathWithQuery, req, res, rule6);
      return;
    }

    const address = server.address();
    const listeningPort = typeof address === "object" && address !== null ? address.port : port;
    const appOrigin = `http://127.0.0.1:${listeningPort}`;
    handleStaticConsole(pathname, res, appOrigin);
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
  const isolatedSpecs = [];
  let count = 2;
  let port = 0;
  let distDir = DEFAULT_DIST_DIR;
  let preferred = null;
  const machines = new Set();
  let stateFile = null;
  let quiet = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--isolated" && argv[i + 1]) {
      isolatedSpecs.push(parseIsolatedRunSpec(argv[i + 1], isolatedSpecs.length));
      i += 1;
    } else if (arg === "--count" && argv[i + 1]) {
      count = Number.parseInt(argv[i + 1], 10);
      if (!Number.isInteger(count) || count < 1 || count > 4) {
        throw new Error("--count must be an integer between 1 and 4");
      }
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
    } else if (arg === "--state-file" && argv[i + 1]) {
      const resolvedState = path.resolve(argv[i + 1]);
      assertIsolatedRunDir(path.dirname(resolvedState));
      stateFile = resolvedState;
      i += 1;
    } else if (arg === "--machine" && argv[i + 1]) {
      machines.add(argv[i + 1]);
      i += 1;
    } else if (arg === "--quiet") {
      quiet = true;
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node runtime/fleet-web/dev-multi/relay.mjs [--count 2] [--isolated <id>=[<label>=]<isolatedRunDir> ...] [--port 0] [--dist-dir <dir>] [--preferred <id>] [--machine <id> ...] [--state-file <isolatedPath>]\n"
          + "Note: Always spawns and owns isolated Consoles under os.tmpdir() or <repo>/.fleet/e2e-* with fake-claude.mjs; manual attach to arbitrary ports is refused.\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown or disallowed argument: ${arg}`);
    }
  }
  return { isolatedSpecs, count, port, distDir, preferred, machines, stateFile, quiet };
}

async function runCli(argv) {
  const parsed = parseCliArgs(argv);
  const indexPath = path.join(parsed.distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(
      `Missing ${indexPath}. Build first: pnpm --filter @fleet-console/web exec vite build -c vite.dev-multi.config.ts`,
    );
  }

  let autoTempRoot = null;
  const ensureAutoTempRoot = () => {
    if (!autoTempRoot) {
      autoTempRoot = mkdtempSync(path.join(os.tmpdir(), "fleet-dev-multi-"));
    }
    return autoTempRoot;
  };

  const specs = parsed.isolatedSpecs.length > 0
    ? parsed.isolatedSpecs
    : Array.from({ length: parsed.count }, (_, idx) => {
      const id = idx === 0 ? "home" : `srv-${String.fromCharCode(97 + idx)}`;
      const label = idx === 0 ? "Alpha Console" : (idx === 1 ? "Beta Console" : `Console ${idx + 1}`);
      const runDir = path.join(ensureAutoTempRoot(), `console-${id}`);
      mkdirSync(runDir, { recursive: true });
      return { id, kind: idx === 0 ? "home" : "remote", label, labelFixed: true, runDir, autoCreated: true };
    });

  /** @type {Map<string, Awaited<ReturnType<typeof launchOwnedIsolatedConsole>> & { id: string; label: string; autoCreated: boolean }>} */
  const ownedConsoles = new Map();
  let relay = null;
  let shuttingDown = false;

  const pidRecordDir = ensureAutoTempRoot();
  const pidRecordFile = path.join(pidRecordDir, "pids.json");

  const writeRuntimeRecords = () => {
    const relayIdentity = readProcessIdentity(process.pid) ?? { ppid: process.ppid, lstart: "" };
    const consolesPayload = Array.from(ownedConsoles.values(), (c) => ({
      id: c.id,
      label: c.label,
      runDir: c.runDir,
      dataDir: c.dataDir,
      fakeClaudeDir: c.fakeClaudeDir,
      pid: c.pid,
      ppid: c.ppid,
      lstart: c.lstart,
      port: c.port,
    }));
    const payload = {
      relayUrl: relay ? relay.url : null,
      relayPid: process.pid,
      relayPpid: relayIdentity.ppid,
      relayLstart: relayIdentity.lstart,
      consoles: consolesPayload,
    };
    writeFileSync(pidRecordFile, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    chmodSync(pidRecordFile, 0o600);
    if (parsed.stateFile) {
      mkdirSync(path.dirname(parsed.stateFile), { recursive: true });
      writeFileSync(parsed.stateFile, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
      chmodSync(parsed.stateFile, 0o600);
    }
  };

  const cleanupAll = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (relay) {
      await relay.close().catch(() => undefined);
    }
    const stops = Array.from(ownedConsoles.values(), (entry) => entry.stop().catch(() => undefined));
    await Promise.all(stops);
    ownedConsoles.clear();
    if (autoTempRoot) {
      rmSync(autoTempRoot, { recursive: true, force: true });
      autoTempRoot = null;
    }
  };

  try {
    const initialServers = [];
    for (const spec of specs) {
      const launched = await launchOwnedIsolatedConsole({ runDir: spec.runDir });
      ownedConsoles.set(spec.id, { ...launched, id: spec.id, label: spec.label, autoCreated: spec.autoCreated });
      initialServers.push({
        id: spec.id,
        kind: spec.kind,
        label: spec.label,
        labelFixed: spec.labelFixed,
        accessPath: parsed.machines.has(spec.id) ? "ssh" : null,
        target: launched.target,
      });
    }

    relay = createMultiRelayServer({
      distDir: parsed.distDir,
      port: parsed.port,
      preferred: parsed.preferred,
      quiet: parsed.quiet,
      servers: initialServers,
      async onSpawnServer({ id, label }) {
        const runDir = path.join(ensureAutoTempRoot(), `console-${id}`);
        mkdirSync(runDir, { recursive: true });
        const launched = await launchOwnedIsolatedConsole({ runDir });
        ownedConsoles.set(id, { ...launched, id, label, autoCreated: true });
        writeRuntimeRecords();
        return { label, target: launched.target };
      },
      async onForgetServer(id) {
        const owned = ownedConsoles.get(id);
        if (!owned) return;
        ownedConsoles.delete(id);
        await owned.stop();
        if (owned.autoCreated) {
          rmSync(owned.runDir, { recursive: true, force: true });
        }
        writeRuntimeRecords();
      },
    });

    const url = await relay.start();
    writeRuntimeRecords();
    const ids = initialServers.map((s) => s.id).join(", ");
    process.stdout.write(`READY ${url} servers=[${ids}]\n`);

    const onSignal = () => {
      void cleanupAll().finally(() => process.exit(0));
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);
    process.on("SIGHUP", onSignal);
  } catch (error) {
    await cleanupAll();
    throw error;
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`[dev-multi] ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
