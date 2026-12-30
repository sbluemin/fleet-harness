import { API_CONTRACT_MAJOR, API_CONTRACT_MINOR } from "@fleet-console/protocol/api/contract";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  createMultiServerSlots,
  createMultiServerTransport,
  relayPrefixForServer,
} from "./multi-slots.js";
import {
  assertIsolatedRunDir,
  createMultiRelayServer,
  forceAttachmentContentDisposition,
  inspectRelayRule6Request,
  parseHarnessAddCommand,
  parseIsolatedRunSpec,
} from "./relay.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");
const RELAY_PATH = path.join(__dirname, "relay.mjs");
const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function walkFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(abs));
    } else if (entry.isFile()) {
      results.push(abs);
    }
  }
  return results;
}

interface StubUpstream {
  readonly port: number;
  readonly origin: string;
  readonly authority: string;
  readonly received: Array<{
    readonly kind: "http" | "ws";
    readonly method: string;
    readonly url: string;
    readonly host: string | undefined;
    readonly origin: string | undefined;
    readonly cookie: string | undefined;
  }>;
  readonly sseClosed: Promise<void>;
  close(): Promise<void>;
}

async function startStubUpstream(name: string): Promise<StubUpstream> {
  const received: StubUpstream["received"] = [];
  let resolveSseClosed!: () => void;
  const sseClosed = new Promise<void>((resolve) => {
    resolveSseClosed = resolve;
  });
  const openSockets = new Set<import("node:net").Socket>();

  const server = http.createServer((req, res) => {
    const url = req.url ?? "/";
    received.push({
      kind: "http",
      method: req.method ?? "GET",
      url,
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
    });
    if (url === "/api/v1/contract") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR }));
      return;
    }
    if (url === "/api/v1/status") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Security-Policy": "default-src 'self'; sandbox allow-scripts allow-same-origin",
        "X-Content-Type-Options": "nosniff",
        "Set-Cookie": `fleet_console_session_${name}=secret-cookie-${name}; HttpOnly; Path=/`,
      });
      res.end(JSON.stringify({ name }));
      return;
    }
    if (url === "/api/v1/desktop/update/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      });
      res.write(`event: heartbeat\ndata: {"server":"${name}"}\n\n`);
      res.on("close", () => resolveSseClosed());
      return;
    }
    if (url.startsWith("/api/v1/objectives/shared/file")) {
      const parsed = new URL(url, "http://127.0.0.1");
      const mode = parsed.searchParams.get("mode");
      if (mode === "inline") {
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Disposition": 'inline; filename="evil.html"',
        });
        res.end("<script>alert(1)</script>");
        return;
      }
      if (mode === "missing-cd") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end("<html>no-cd</html>");
        return;
      }
      if (mode === "redirect") {
        res.writeHead(302, { Location: "/console/" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename*=UTF-8''bundle-${name}.zip`,
      });
      res.end(`zip-${name}`);
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ server: name, path: url }));
  });

  server.on("connection", (socket) => {
    openSockets.add(socket);
    socket.on("close", () => openSockets.delete(socket));
  });

  server.on("upgrade", (req, socket) => {
    received.push({
      kind: "ws",
      method: "GET",
      url: req.url ?? "/",
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
    });
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(`${key}${WS_MAGIC_GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: ws_secret=dropme; HttpOnly\r\n\r\n`,
    );
    socket.on("data", (chunk) => {
      socket.write(chunk);
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr !== null ? addr.port : 0;
  const authority = `127.0.0.1:${port}`;
  return {
    port,
    authority,
    origin: `http://${authority}`,
    received,
    sseClosed,
    close() {
      for (const s of openSockets) s.destroy();
      openSockets.clear();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("dev-multi production bundle isolation", () => {
  it("keeps production src/**, index.html, vite.config.ts, and built dist/ free of dev-multi and /_multi/", () => {
    const prodFiles = [
      path.join(WEB_ROOT, "index.html"),
      path.join(WEB_ROOT, "vite.config.ts"),
      ...walkFiles(path.join(WEB_ROOT, "src")),
    ];

    for (const file of prodFiles) {
      const text = readFileSync(file, "utf8");
      expect(text, `production file ${path.relative(WEB_ROOT, file)} must not import dev-multi`).not.toMatch(
        /dev-multi|\/_multi\//u,
      );
    }

    const harnessConfig = readFileSync(path.join(WEB_ROOT, "vite.dev-multi.config.ts"), "utf8");
    expect(harnessConfig).toContain("dist-dev-multi");
    expect(readFileSync(path.join(WEB_ROOT, ".gitignore"), "utf8")).toContain("dist-dev-multi/");

    const prodDist = path.join(WEB_ROOT, "dist");
    if (existsSync(prodDist)) {
      const distAssets = walkFiles(prodDist).filter((file) => /\.(?:html|js|mjs|css)$/iu.test(file));
      expect(distAssets.length).toBeGreaterThan(0);
      for (const file of distAssets) {
        const text = readFileSync(file, "utf8");
        expect(text, `built prod asset ${path.relative(WEB_ROOT, file)} leaked harness token`).not.toMatch(
          /\/_multi\/|dev-multi/u,
        );
      }
    }
  });
});

describe("dev-multi structural isolation guard (never attaches to user real Console)", () => {
  it("allows only os.tmpdir() and <repo>/.fleet/e2e-* run dirs and blocks ~/.fleet, symlinks, and arbitrary-port CLI attach", () => {
    const fakeRoot = mkdtempSync(path.join(os.tmpdir(), "fleet-dev-multi-guard-"));
    cleanups.push(() => rmSync(fakeRoot, { recursive: true, force: true }));
    const fakeHome = path.join(fakeRoot, "home");
    const fakeTmp = path.join(fakeRoot, "tmp");
    const fakeRepo = path.join(fakeRoot, "repo");
    mkdirSync(path.join(fakeHome, ".fleet/console"), { recursive: true });
    mkdirSync(path.join(fakeHome, ".claude"), { recursive: true });
    mkdirSync(path.join(fakeTmp, "run-a"), { recursive: true });
    mkdirSync(path.join(fakeRepo, ".fleet/e2e-web-1"), { recursive: true });
    mkdirSync(path.join(fakeRepo, ".fleet/worktrees/screen-web-web"), { recursive: true });

    const guardOpts = { homeDir: fakeHome, tmpDir: fakeTmp, repoRoot: fakeRepo };
    const worktreeGuardOpts = {
      homeDir: fakeHome,
      tmpDir: fakeTmp,
      repoRoot: path.join(fakeRepo, ".fleet/worktrees/screen-web-web"),
    };

    expect(assertIsolatedRunDir(path.join(fakeTmp, "run-a"), guardOpts)).toContain("run-a");
    expect(assertIsolatedRunDir(path.join(fakeRepo, ".fleet/e2e-web-1"), guardOpts)).toContain("e2e-web-1");
    expect(assertIsolatedRunDir(path.join(fakeRepo, ".fleet/e2e-web-1"), worktreeGuardOpts)).toContain("e2e-web-1");

    expect(() => assertIsolatedRunDir(fakeHome, guardOpts)).toThrow(/Refusing/u);
    expect(() => assertIsolatedRunDir(path.join(fakeHome, ".fleet/console"), guardOpts)).toThrow(/Refusing/u);
    expect(() => assertIsolatedRunDir(path.join(fakeHome, ".claude"), guardOpts)).toThrow(/Refusing/u);
    expect(() => assertIsolatedRunDir(fakeTmp, guardOpts)).toThrow(/must live inside/u);
    expect(() => assertIsolatedRunDir(path.join(fakeRepo, ".fleet/worktrees/other"), guardOpts)).toThrow(/must live inside/u);
    expect(() => assertIsolatedRunDir(path.join(fakeRepo, "runtime/fleet-web"), guardOpts)).toThrow(/must live inside/u);

    const escapeLink = path.join(fakeTmp, "escape-to-real-fleet");
    symlinkSync(path.join(fakeHome, ".fleet/console"), escapeLink);
    expect(() => assertIsolatedRunDir(escapeLink, guardOpts)).toThrow(/Refusing/u);

    const parsedSpec = parseIsolatedRunSpec(`home=Alpha=${path.join(fakeTmp, "run-a")}`, 0, guardOpts);
    expect(parsedSpec).toMatchObject({ id: "home", kind: "home", label: "Alpha" });

    // Arbitrary loopback URLs must never be accepted by manage.add command parser or CLI
    expect(parseHarnessAddCommand("http://127.0.0.1:43210")).toBeNull();
    expect(parseHarnessAddCommand("https://192.168.1.50:9999")).toBeNull();
    expect(parseHarnessAddCommand("fleet-dev-multi://127.0.0.1:43210")).toBeNull();
    expect(parseHarnessAddCommand("fleet-dev-multi://spawn?label=Gamma")).toEqual({ action: "spawn", label: "Gamma" });
    expect(parseHarnessAddCommand("fleet-dev-multi://reauth/srv-b")).toEqual({ action: "reauth", id: "srv-b" });

    let cliRejected = false;
    try {
      execFileSync(process.execPath, [RELAY_PATH, "--server", "home=http://127.0.0.1:43210"], {
        stdio: "pipe",
      });
    } catch (error) {
      cliRejected = true;
      const stderr = String((error as { stderr?: Buffer }).stderr ?? "");
      expect(stderr).toContain("Unknown or disallowed argument: --server");
    }
    expect(cliRejected).toBe(true);
  });
});

describe("dev-multi relay security, isolation, SSE, WS, and root 404 detector (in-process stubs, 0 Console spawns)", () => {
  it("routes /s/<id>/ with rewritten Host/Origin, keeps cookies in memory only, detects root /api/v1/* 404 bypasses, and proxies SSE & WS", async () => {
    const serverA = await startStubUpstream("Alpha");
    cleanups.push(() => serverA.close());
    const serverB = await startStubUpstream("Beta");
    cleanups.push(() => serverB.close());
    const serverC = await startStubUpstream("Gamma");
    cleanups.push(() => serverC.close());

    const tempDist = mkdtempSync(path.join(os.tmpdir(), "fleet-dev-multi-dist-"));
    cleanups.push(() => rmSync(tempDist, { recursive: true, force: true }));
    mkdirSync(path.join(tempDist, "assets"), { recursive: true });
    writeFileSync(path.join(tempDist, "index.html"), "<!doctype html><div id='app'></div>");

    const forgottenIds: string[] = [];
    const relay = createMultiRelayServer({
      distDir: tempDist,
      quiet: true,
      servers: [
        { id: "home", kind: "home", label: "Alpha", labelFixed: true, url: serverA.origin },
        { id: "srv-b", kind: "remote", label: "Beta", labelFixed: true, url: serverB.origin },
      ],
      async onSpawnServer({ label }) {
        return { label, url: serverC.origin };
      },
      onForgetServer(id) {
        forgottenIds.push(id);
      },
    });
    cleanups.push(() => relay.close());
    await relay.start();

    // 1. Static document enforces strict self-only CSP
    const docRes = await fetch(`${relay.origin}/console/`);
    expect(docRes.status).toBe(200);
    expect(docRes.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(docRes.headers.get("content-security-policy")).toContain("img-src 'self'");

    // 2. /_multi/servers never exposes upstream host/port/origin
    const serversRes = await fetch(`${relay.origin}/_multi/servers`);
    const serversText = await serversRes.text();
    expect(serversText).not.toContain(String(serverA.port));
    expect(serversText).not.toContain(String(serverB.port));
    expect(serversText).not.toContain("127.0.0.1");

    // 3. Per-server routing, Host/Origin rewrite, and memory-only cookie jar
    const statusA = await fetch(`${relay.origin}/s/home/api/v1/status`);
    expect(statusA.status).toBe(200);
    expect(statusA.headers.get("set-cookie")).toBeNull();
    expect(await statusA.json()).toEqual({ name: "Alpha" });

    await fetch(`${relay.origin}/s/home/api/v1/echo`);
    await fetch(`${relay.origin}/s/srv-b/api/v1/echo`);

    expect(serverA.received[0]?.host).toBe(serverA.authority);
    expect(serverA.received[0]?.origin).toBe(serverA.origin);
    expect(serverA.received[1]?.cookie).toContain("fleet_console_session_Alpha=secret-cookie-Alpha");
    expect(serverB.received).toHaveLength(1);
    expect(serverB.received[0]?.host).toBe(serverB.authority);
    expect(serverB.received[0]?.origin).toBe(serverB.origin);
    expect(serverB.received[0]?.cookie).toBeUndefined();

    // 4. Root /api/v1/* bypass detection (HTTP + WS, query strings stripped)
    const bypassHttp = await fetch(`${relay.origin}/api/v1/status?secret=leaked-tok`);
    expect(bypassHttp.status).toBe(404);

    const bypassWsStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: relay.port,
        path: "/api/v1/agent/ws?ticket=secret-ws-ticket",
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("0123456789abcdef").toString("base64"),
        },
      });
      req.on("response", (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    expect(bypassWsStatus).toBe(404);

    // 5. SSE stream pipes live chunks and closes upstream when client aborts
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${relay.origin}/s/srv-b/api/v1/desktop/update/events`, {
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    const reader = sseRes.body!.getReader();
    const firstChunk = await reader.read();
    expect(new TextDecoder().decode(firstChunk.value)).toContain('"server":"Beta"');
    sseAbort.abort();
    await serverB.sseClosed;

    // 6. WebSocket upgrade through /s/srv-b/ rewrites Origin, drops Set-Cookie, and tunnels frames
    const wsEcho = await new Promise<string>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: relay.port,
        path: "/s/srv-b/api/v1/agent/ws?ticket=live-ticket-xyz",
        headers: {
          Origin: relay.origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("fedcba9876543210").toString("base64"),
        },
      });
      req.on("upgrade", (res, socket) => {
        expect(res.headers["set-cookie"]).toBeUndefined();
        socket.once("data", (buf) => {
          socket.destroy();
          resolve(buf.toString("utf8"));
        });
        socket.write("ping-frame");
      });
      req.on("response", (res) => reject(new Error(`unexpected status ${res.statusCode}`)));
      req.on("error", reject);
      req.end();
    });
    expect(wsEcho).toBe("ping-frame");
    const wsHit = serverB.received.find((entry) => entry.kind === "ws");
    expect(wsHit?.origin).toBe(serverB.origin);
    expect(wsHit?.host).toBe(serverB.authority);

    // 7. Diagnostics reports root bypasses & per-server counts without leaking tickets or cookies
    const diagRes = await fetch(`${relay.origin}/_multi/diagnostics`);
    const diagText = await diagRes.text();
    expect(diagText).not.toContain("secret-cookie");
    expect(diagText).not.toContain("secret-ws-ticket");
    expect(diagText).not.toContain("live-ticket-xyz");
    expect(diagText).not.toContain("leaked-tok");
    const diag = JSON.parse(diagText) as {
      rootBypass404Count: number;
      rootBypass404s: Array<{ kind: string; pathname: string }>;
      requestCountsByServer: Record<string, { http: number; sse: number; ws: number }>;
    };
    expect(diag.rootBypass404Count).toBe(2);
    expect(diag.rootBypass404s.map((b) => `${b.kind}:${b.pathname}`)).toEqual([
      "http:/api/v1/status",
      "ws:/api/v1/agent/ws",
    ]);
    expect(diag.requestCountsByServer.home?.http).toBe(2);
    expect(diag.requestCountsByServer["srv-b"]?.sse).toBe(1);
    expect(diag.requestCountsByServer["srv-b"]?.ws).toBe(1);

    // 8. Arbitrary loopback port add is structurally refused; harness-owned spawn/reauth/forget work cleanly
    const rawPortAdd = await fetch(`${relay.origin}/_multi/servers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessLink: serverC.origin }),
    });
    expect(await rawPortAdd.json()).toEqual({ ok: false, reason: "pairing_target_invalid" });

    const spawnedAdd = await fetch(`${relay.origin}/_multi/servers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessLink: "fleet-dev-multi://spawn?label=Gamma" }),
    });
    const spawnedJson = await spawnedAdd.json() as { ok: boolean; id: string };
    expect(spawnedJson).toMatchObject({ ok: true, id: "srv-1" });

    await fetch(`${relay.origin}/_multi/servers/srv-b/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "unauthorized" }),
    });
    const reauthRes = await fetch(`${relay.origin}/_multi/servers`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessLink: "fleet-dev-multi://reauth/srv-b" }),
    });
    expect(await reauthRes.json()).toMatchObject({ ok: true, id: "srv-b" });

    await fetch(`${relay.origin}/_multi/servers/srv-1`, { method: "DELETE" });
    expect(forgottenIds).toEqual(["srv-1"]);
  });

  it("enforces Contract v0.50 §7 Rule 6: scopes app CSP to /console/, stamps sandbox+nosniff on relayed/error HTTP answers, refuses navigation/code Fetch metadata, and allows only GET+navigate+empty downloads as forced attachment", async () => {
    const serverA = await startStubUpstream("Alpha");
    cleanups.push(() => serverA.close());

    const tempDist = mkdtempSync(path.join(os.tmpdir(), "fleet-dev-multi-r6-"));
    cleanups.push(() => rmSync(tempDist, { recursive: true, force: true }));
    writeFileSync(path.join(tempDist, "index.html"), "<!doctype html><div id='app'></div>");

    const relay = createMultiRelayServer({
      distDir: tempDist,
      quiet: true,
      servers: [{ id: "home", kind: "home", label: "Alpha", labelFixed: true, url: serverA.origin }],
    });
    cleanups.push(() => relay.close());
    await relay.start();

    // 1. App document CSP restricts script/worker/style/font to /console/ and disables frames/objects/forms/base
    const docRes = await fetch(`${relay.origin}/console/`);
    const docCsp = docRes.headers.get("content-security-policy") ?? "";
    expect(docCsp).toContain(`script-src ${relay.origin}/console/`);
    expect(docCsp).toContain(`worker-src ${relay.origin}/console/ blob:`);
    expect(docCsp).toContain(`style-src ${relay.origin}/console/ 'unsafe-inline'`);
    expect(docCsp).toContain(`font-src ${relay.origin}/console/ data:`);
    expect(docCsp).toContain("frame-src 'none'");
    expect(docCsp).toContain("object-src 'none'");
    expect(docCsp).toContain("form-action 'none'");
    expect(docCsp).toContain("base-uri 'none'");

    // 2. Normal fetch/image/SSE answers get unrelaxable sandbox CSP + single nosniff (upstream widening stripped)
    const statusRes = await fetch(`${relay.origin}/s/home/api/v1/status`, {
      headers: { "Sec-Fetch-Mode": "cors", "Sec-Fetch-Dest": "empty" },
    });
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(statusRes.headers.get("x-content-type-options")).toBe("nosniff");

    const imgRes = await fetch(`${relay.origin}/s/home/api/v1/echo`, {
      headers: { "Sec-Fetch-Mode": "no-cors", "Sec-Fetch-Dest": "image" },
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(imgRes.headers.get("x-content-type-options")).toBe("nosniff");

    // 3. Relay-generated error answers also carry sandbox + nosniff
    const unknownRes = await fetch(`${relay.origin}/s/missing/api/v1/status`);
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get("content-security-policy")).toBe("sandbox");
    expect(unknownRes.headers.get("x-content-type-options")).toBe("nosniff");

    // 4. Navigation & blocked code/document destinations on /s/ and /_multi/ are refused BEFORE hitting upstream,
    //    except the narrow v0.50 download exception (GET + Sec-Fetch-Mode: navigate + Sec-Fetch-Dest: empty on /s/).
    //    (Use node:http directly because undici fetch strips/rewrites forbidden Sec-Fetch-Mode headers.)
    const rawHttpRequest = (method: string, reqPath: string, headers: Record<string, string>) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const req = http.request({ host: "127.0.0.1", port: relay.port, path: reqPath, method, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
          );
        });
        req.on("error", reject);
        req.end();
      });

    // 4a. Narrow download exception: GET + navigate + empty on /s/ passes with forced attachment + sandbox + nosniff
    const dlRes = await rawHttpRequest("GET", "/s/home/api/v1/objectives/shared/file?download=1", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.body).toBe("zip-Alpha");
    expect(dlRes.headers["content-disposition"]).toBe("attachment; filename*=UTF-8''bundle-Alpha.zip");
    expect(dlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(dlRes.headers["x-content-type-options"]).toBe("nosniff");

    // Upstream inline or missing Content-Disposition is rewritten to attachment (keeping filename)
    const inlineDlRes = await rawHttpRequest("GET", "/s/home/api/v1/objectives/shared/file?mode=inline", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(inlineDlRes.status).toBe(200);
    expect(inlineDlRes.headers["content-disposition"]).toBe('attachment; filename="evil.html"');
    expect(inlineDlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(inlineDlRes.headers["x-content-type-options"]).toBe("nosniff");

    const missingCdDlRes = await rawHttpRequest("GET", "/s/home/api/v1/objectives/shared/file?mode=missing-cd", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(missingCdDlRes.status).toBe(200);
    expect(missingCdDlRes.headers["content-disposition"]).toBe("attachment");
    expect(missingCdDlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(missingCdDlRes.headers["x-content-type-options"]).toBe("nosniff");

    // Upstream 3xx redirect on a download navigation is refused so it cannot bounce into a document load
    const redirectDlRes = await rawHttpRequest("GET", "/s/home/api/v1/objectives/shared/file?mode=redirect", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(redirectDlRes.status).toBe(403);
    expect(redirectDlRes.headers["content-disposition"]).toBe("attachment");
    expect(redirectDlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(redirectDlRes.headers["x-content-type-options"]).toBe("nosniff");

    expect(forceAttachmentContentDisposition(undefined)).toBe("attachment");
    expect(forceAttachmentContentDisposition("inline")).toBe("attachment");
    expect(forceAttachmentContentDisposition('inline; filename="a;b.txt"; x-other=1')).toBe('attachment; filename="a;b.txt"');
    expect(forceAttachmentContentDisposition('attachment; filename="bad\r\nX-Inject: 1"')).toBe("attachment");

    // 4b. Negative probes: POST+navigate+empty, GET+navigate+document, GET+navigate(no dest), /_multi/ navigate+empty, and script dest are ALL 403 BEFORE hitting upstream
    const beforeUpstreamCount = serverA.received.length;
    const postDlRes = await rawHttpRequest("POST", "/s/home/api/v1/objectives/shared/file?download=1", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(postDlRes.status).toBe(403);
    expect(postDlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(postDlRes.headers["x-content-type-options"]).toBe("nosniff");

    const navRes = await rawHttpRequest("GET", "/s/home/api/v1/objectives/shared/file?download=1", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
    });
    expect(navRes.status).toBe(403);
    expect(navRes.headers["content-security-policy"]).toBe("sandbox");
    expect(navRes.headers["x-content-type-options"]).toBe("nosniff");

    const navNoDestRes = await rawHttpRequest("GET", "/s/home/api/v1/status", {
      "Sec-Fetch-Mode": "navigate",
    });
    expect(navNoDestRes.status).toBe(403);

    for (const dest of ["document", "iframe", "frame", "embed", "object", "script", "worker", "sharedworker", "serviceworker", "style", "font", "manifest"]) {
      expect(inspectRelayRule6Request({ "sec-fetch-mode": "no-cors", "sec-fetch-dest": dest }, { method: "GET", allowNavigateDownload: true }).refused).toBe(true);
    }
    const scriptRes = await rawHttpRequest("GET", "/s/home/api/v1/status", {
      "Sec-Fetch-Mode": "no-cors",
      "Sec-Fetch-Dest": "script",
    });
    expect(scriptRes.status).toBe(403);
    expect(scriptRes.headers["content-security-policy"]).toBe("sandbox");

    const controlNavRes = await rawHttpRequest("GET", "/_multi/diagnostics", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "document",
    });
    expect(controlNavRes.status).toBe(403);
    expect(controlNavRes.headers["content-security-policy"]).toBe("sandbox");

    const controlDlRes = await rawHttpRequest("GET", "/_multi/diagnostics", {
      "Sec-Fetch-Mode": "navigate",
      "Sec-Fetch-Dest": "empty",
    });
    expect(controlDlRes.status).toBe(403);
    expect(controlDlRes.headers["content-security-policy"]).toBe("sandbox");
    expect(serverA.received.length).toBe(beforeUpstreamCount);

    // 5. WebSocket upgrade does NOT carry sandbox CSP
    const wsHeaders = await new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1",
        port: relay.port,
        path: "/s/home/api/v1/agent/ws?ticket=r6-ws",
        headers: {
          Origin: relay.origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": Buffer.from("0123456789abcdef").toString("base64"),
        },
      });
      req.on("upgrade", (res, socket) => {
        socket.destroy();
        resolve(res.headers);
      });
      req.on("response", (res) => reject(new Error(`unexpected status ${res.statusCode}`)));
      req.on("error", reject);
      req.end();
    });
    expect(wsHeaders["content-security-policy"]).toBeUndefined();

    // 6. Diagnostics reports rule6Refusals cleanly
    const diag = await (await fetch(`${relay.origin}/_multi/diagnostics`)).json() as {
      rule6RefusalCount: number;
      rule6Refusals: Array<{ method: string; pathname: string; reason: string }>;
    };
    expect(diag.rule6RefusalCount).toBe(6);
    expect(diag.rule6Refusals.map((entry) => `${entry.method} ${entry.pathname}:${entry.reason}`)).toEqual([
      "POST /s/home/api/v1/objectives/shared/file:sec_fetch_mode_navigate",
      "GET /s/home/api/v1/objectives/shared/file:sec_fetch_mode_navigate",
      "GET /s/home/api/v1/status:sec_fetch_mode_navigate",
      "GET /s/home/api/v1/status:sec_fetch_dest_forbidden",
      "GET /_multi/diagnostics:sec_fetch_mode_navigate",
      "GET /_multi/diagnostics:sec_fetch_mode_navigate",
    ]);
  });
});

describe("createMultiServerSlots & createMultiServerTransport", () => {
  it("prefixes mediaUrl/request/socket with /s/<id> and cleans c:<id>: storage on manage.forget", async () => {
    const requestedUrls: string[] = [];
    const openedWsUrls: string[] = [];
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      requestedUrls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/_multi/servers" && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            ok: true,
            id: "srv-2",
            server: { id: "srv-2", kind: "remote", label: "Gamma", labelFixed: true, detail: null, mark: null, closed: false },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/_multi/servers/srv-2" && init?.method === "PATCH") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === "/_multi/servers/srv-2" && init?.method === "DELETE") {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (url === "/_multi/servers/srv-2/join") {
        return new Response(JSON.stringify({ kind: "joined", access: "full" }), { status: 200 });
      }
      if (url === "/s/srv-2/api/v1/agent/ticket") {
        return new Response(JSON.stringify({ ticket: "tk-1", ttlMs: 10000, role: "control" }), { status: 200 });
      }
      return new Response(JSON.stringify({ major: API_CONTRACT_MAJOR, minor: API_CONTRACT_MINOR }), { status: 200 });
    };

    const transport = createMultiServerTransport({
      serverId: "srv-2",
      kind: "remote",
      location: { protocol: "http:", host: "127.0.0.1:41234", hostname: "127.0.0.1" },
      fetch: mockFetch,
      createWebSocket: (url) => {
        openedWsUrls.push(url);
        const ws = {
          readyState: 1 as const,
          binaryType: "arraybuffer",
          onopen: null as (() => void) | null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => undefined,
          close: () => undefined,
        };
        queueMicrotask(() => ws.onopen?.());
        return ws;
      },
    });
    expect(relayPrefixForServer("srv-2")).toBe("/s/srv-2");
    expect(transport.mediaUrl("/api/v1/objectives/result/file?id=1")).toBe("/s/srv-2/api/v1/objectives/result/file?id=1");
    await transport.openSocket("chat", { objectiveId: "obj-1" });
    expect(openedWsUrls).toEqual(["ws://127.0.0.1:41234/s/srv-2/api/v1/agent/ws?ticket=tk-1"]);

    const storeMap = new Map<string, string>([
      ["c:srv-2:fleet-console.rail.activePanelId", "wiki"],
      ["c:home:fleet-console.rail.activePanelId", "notes"],
    ]);
    const fakeStorage = {
      get length() {
        return storeMap.size;
      },
      key(index: number) {
        return Array.from(storeMap.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storeMap.delete(key);
      },
    };

    const openedExternalUrls: string[] = [];
    const handle = createMultiServerSlots({
      initialServers: [{ id: "home", kind: "home", label: "Alpha", labelFixed: true }],
      document: null,
      window: {
        location: { origin: "http://127.0.0.1:41234" },
        open(url) {
          openedExternalUrls.push(String(url));
        },
      },
      fetch: mockFetch,
      storage: fakeStorage,
    });
    cleanups.push(() => handle.dispose());

    handle.slots.shell.openExternal("https://example.com/docs");
    handle.slots.shell.openExternal("/s/home/api/v1/status");
    handle.slots.shell.openExternal("/_multi/diagnostics");
    handle.slots.shell.openExternal("http://127.0.0.1:41234/s/home/api/v1/status");
    handle.slots.shell.openExternal("http://127.0.0.1:41234/_multi/diagnostics");
    handle.slots.shell.openExternal("javascript:alert(1)");
    expect(openedExternalUrls).toEqual(["https://example.com/docs"]);

    expect(handle.slots.connections.manage).not.toBeNull();
    const added = await handle.slots.connections.manage!.add("fleet-dev-multi://spawn?label=Gamma");
    expect(added).toEqual({ ok: true, id: "srv-2" });
    expect(handle.slots.connections.all.get().map((c) => c.id)).toEqual(["home", "srv-2"]);

    await handle.slots.connections.manage!.rename("srv-2", "Gamma Renamed");
    expect(handle.connectionsById.get("srv-2")?.label.get()).toBe("Gamma Renamed");

    await handle.slots.connections.manage!.forget("srv-2");
    expect(handle.slots.connections.all.get().map((c) => c.id)).toEqual(["home"]);
    expect(storeMap.has("c:srv-2:fleet-console.rail.activePanelId")).toBe(false);
    expect(storeMap.has("c:home:fleet-console.rail.activePanelId")).toBe(true);
    expect(requestedUrls).toContain("POST /_multi/servers");
  });
});
