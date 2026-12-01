import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { RuntimeError, type RuntimePolicy, type RuntimeTool } from "../canonical/index.js";
import { object, text, type Fields } from "./wire.js";

const BODY_LIMIT = 1024 * 1024;
const DECISION_MS = 1_500;
const DENY = '{"decision":"deny"}';
const ALLOW = '{"decision":"allow"}';
// Only individually understood tools. No shell, delegation, generic MCP dispatcher, or plugin entry
// point: those could start nested work outside the session's authority or change the guard itself.
const BUILTINS = new Set(["read_file"]);

export function matchTool(name: string | undefined, servers: readonly string[]): RuntimeTool | undefined {
  if (!name) return;
  if (BUILTINS.has(name)) return { source: "builtin", name };
  const candidates = servers.filter(server => name.startsWith(`mcp_${server}_`) && name.length > server.length + 5);
  if (candidates.length !== 1) return;
  const [server] = candidates;
  return { source: "mcp", server, name: name.slice(server.length + 5) };
}

function sameTool(a: RuntimeTool, b: RuntimeTool): boolean {
  return a.source === b.source && a.name === b.name && (a.source !== "mcp" || (b.source === "mcp" && a.server === b.server));
}

export function allowed(tool: RuntimeTool, policy: RuntimePolicy | undefined): boolean {
  if (policy?.tools?.mode === "none") return false;
  if (tool.source === "mcp") return true;
  const tools = policy?.tools;
  if (tools?.mode === "restrict" && tools.denyBuiltins?.includes(tool.name)) return false;
  // Builtins require explicit admission; a new implementation or one missing policy is deny-by-default.
  return tools?.mode === "restrict" && tools.allowBuiltins?.includes(tool.name) === true;
}

export function checkPolicy(policy: RuntimePolicy | undefined): void {
  const tools = policy?.tools;
  if (tools?.mode === "restrict" && (!tools.allowBuiltins || tools.allowBuiltins.some(name => !BUILTINS.has(name)))) {
    throw new RuntimeError("policy-unavailable", "Antigravity ACP requires an explicit allowlist of supported built-in tools.");
  }
}

interface ActivePolicy {
  readonly sessionId: string;
  readonly servers: readonly string[];
  readonly signal: AbortSignal;
}

export interface PolicyBridge {
  readonly root: string;
  check(): void;
  close(): void;
}

/** A private directory and loopback listener owned by exactly one open ACP process. */
export async function createPolicyBridge(consoleDir: string, workRoots: readonly string[], policy: RuntimePolicy | undefined,
  active: () => ActivePolicy | undefined): Promise<PolicyBridge> {
  const unavailable = () => new RuntimeError("policy-unavailable", "Antigravity ACP could not establish its PreToolUse guard.");
  const key = randomBytes(32).toString("hex");
  let root: string | undefined;
  let realConsoleDir: string;
  let roots: readonly string[];
  let closed = false;
  const server = createServer({ requestTimeout: DECISION_MS, headersTimeout: DECISION_MS }, (req, res) => {
    function reply(value: string): void {
      if (!res.writableEnded && !res.destroyed) res.writeHead(200, { "Content-Type": "application/json", Connection: "close" }).end(value);
    }
    if (req.method !== "POST" || req.url !== "/before-tool" || req.headers.authorization !== `Bearer ${key}`) {
      req.resume(); reply(DENY); return;
    }
    let length = 0;
    const chunks: Buffer[] = [];
    const deadline = setTimeout(() => reply(DENY), DECISION_MS);
    res.once("close", () => clearTimeout(deadline));
    req.on("error", () => reply(DENY));
    req.on("data", (chunk: Buffer) => {
      length += chunk.length;
      if (length <= BODY_LIMIT) chunks.push(chunk);
      else reply(DENY);
    });
    req.on("end", () => {
      if (res.writableEnded) return;
      void (async () => {
        const current = active();
        const payload = object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        const call = object(payload.toolCall);
        const tool = matchTool(text(call.name), current?.servers ?? []);
        const id = text(call.id);
        if (!current || closed || current.signal.aborted || payload.hookEventName !== "PreToolUse"
          || payload.conversationId !== current.sessionId || !tool || !id || !allowed(tool, policy)) return DENY;
        // No nested invocation is admitted. Independently reject a foreign conversation and any
        // explicit ancestry reported in the payload rather than lending it the outer policy.
        if (payload.parentToolCallId !== undefined || call.parentToolCallId !== undefined) return DENY;
        if (tool.source === "builtin") {
          // read_file is currently the only eligible builtin. Do not give it access to
          // private Fleet state, even through a link under one of the work roots.
          const target = text(object(call.args).Path);
          if (!target || !path.isAbsolute(target)) return DENY;
          const resolved = realpathSync(target);
          if (within(realConsoleDir, resolved) || !roots.some(root => within(root, resolved)) || !lstatSync(resolved).isFile()) return DENY;
        }
        const before = policy?.beforeTool;
        if (before && (!before.tools || before.tools.some(candidate => sameTool(tool, candidate)))) {
          const signal = AbortSignal.any([current.signal, AbortSignal.timeout(DECISION_MS)]);
          const verdict = await before.decide({ id, tool, input: call.args, cwd: text(payload.cwd) }, signal);
          if (verdict?.decision !== "allow-once" || signal.aborted || closed) return DENY;
        }
        return current.signal.aborted || closed ? DENY : ALLOW;
      })().then(reply, () => reply(DENY));
    });
  });
  const close = (): void => {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections();
    if (root) rmSync(root, { force: true, recursive: true });
  };
  try {
    if (!path.isAbsolute(consoleDir) || consoleDir.includes("\0")) throw unavailable();
    realConsoleDir = realpathSync(consoleDir);
    const info = lstatSync(realConsoleDir);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022) !== 0) throw unavailable();
    roots = workRoots.map(candidate => {
      const resolved = realpathSync(candidate);
      if (within(realConsoleDir, resolved) || !lstatSync(resolved).isDirectory()) throw unavailable();
      return resolved;
    });
    root = mkdtempSync(path.join(realConsoleDir, "agy-policy-"));
    const dir = path.join(root, ".agents");
    mkdirSync(dir, { mode: 0o700 });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    server.on("error", () => { try { close(); } catch { /* check() will refuse further use. */ } });
    const helper = path.join(dir, "guard.cjs");
    const config = path.join(dir, "hooks.json");
    const port = (server.address() as AddressInfo).port;
    const helperSource = hookProgram(port, key);
    // Explicit deny if the helper cannot be launched, exits nonzero, or the bridge fails. No
    // request, cwd, tool input or model content is ever part of this shell command.
    const command = `/usr/bin/env -i ${quote(process.execPath)} ${quote(helper)} || printf '%s\\n' '${DENY}'`;
    const configuration = JSON.stringify({ "fleet-mandatory-guard": {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 6 }] }],
    } });
    writeFileSync(helper, helperSource, { mode: 0o600, flag: "wx" });
    writeFileSync(config, configuration, { mode: 0o600, flag: "wx" });
    const check = (): void => {
      try {
        if (closed || !server.listening) throw unavailable();
        for (const [file, expected] of [[helper, helperSource], [config, configuration]] as const) {
          if (realpathSync(file) !== file || !lstatSync(file).isFile() || readFileSync(file, "utf8") !== expected) throw unavailable();
        }
      } catch { throw unavailable(); }
    };
    check();
    return { root, check, close };
  } catch {
    try { close(); } catch { /* Preserve the safe policy failure. */ }
    throw unavailable();
  }
}

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function quote(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

function hookProgram(port: number, key: string): string {
  const options: Fields = {
    host: "127.0.0.1", port, path: "/before-tool", method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  };
  return `const http = require('node:http');
let done = false, req;
const finish = (value) => {
  if (done) return;
  done = true;
  clearTimeout(timer);
  req?.destroy();
  process.stdin.pause();
  process.stdout.write(JSON.stringify({decision: value === 'allow' ? 'allow' : 'deny'}) + '\\n');
};
const timer = setTimeout(() => finish('deny'), 2500);
const chunks = [];
let size = 0;
process.stdin.on('error', () => finish('deny'));
process.stdin.on('data', chunk => {
  size += chunk.length;
  if (size > ${BODY_LIMIT}) finish('deny');
  else chunks.push(chunk);
});
process.stdin.on('end', () => {
  if (done) return;
  try {
    req = http.request(${JSON.stringify(options)}, res => {
      let body = '';
      res.on('error', () => finish('deny'));
      res.on('data', chunk => { body += chunk; if (body.length > 128) finish('deny'); });
      res.on('end', () => {
        try { finish(res.statusCode === 200 ? JSON.parse(body).decision : 'deny'); }
        catch { finish('deny'); }
      });
    });
    req.on('error', () => finish('deny'));
    req.end(Buffer.concat(chunks));
  } catch { finish('deny'); }
});
`;
}
