import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayExternalMcpServer, ClaudeGatewayLocalPlugin, ClaudeGatewayServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { withHidden } from "@fleet-console/process";

import { pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";
import type { AgentToolGroup } from "../../shared/agent.js";
import { serveToolGroups } from "../admiral-mcp.js";

/**
 * Claude 세션에 넘기던 정책 결과 그대로. 무엇을 싣는지는 여기서 정하지 않는다 — 기존 Claude 정책 코드가 정한 값을 받아
 * agy(Antigravity CLI)가 받는 형식으로만 바꾼다.
 */
export interface ClaudeSessionInputs {
  /** 이미 HTTP 로 내준 Fleet MCP 서버(Chat 세션의 `resolveFleetMcpServers` 결과). agy 세션이면 발급 때 `inputSchema: "antigravity"`. */
  readonly servedMcpServers?: readonly ClaudeGatewayServedMcpServer[];
  /** 프로세스 안 서버로 싣던 도구 묶음(AgentHost `tools.custom`, Browser·Computer Use 연결의 `tools`). */
  readonly embeddedToolGroups?: readonly AgentToolGroup[];
  /** 외부 MCP 선언(AgentHost `workspace.mcpServers`). 값의 `${VAR}`는 `env`로 채운다. */
  readonly externalMcpServers?: Readonly<Record<string, ClaudeGatewayExternalMcpServer>>;
  /** `${VAR}`에 채울 값 — `workspace.env` 또는 `pluginEnv`. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * 명시적 Fleet 관리 로컬 플러그인(AgentHost `workspace.plugins` 또는 `pluginDirs.map((path) => ({ path }))`).
   * 사용자 CLI 홈(`~/.claude`·`~/.gemini`) 플러그인은 여기에 싣지 않으며 각 CLI가 자기 홈에서 직접 읽는다.
   */
  readonly plugins?: readonly ClaudeGatewayLocalPlugin[];
  readonly additionalDirectories?: readonly string[];
}

export interface AntigravityInputDeps {
  /** 세션을 띄울 그 agy — 플러그인 변환도 같은 실행 파일에 맡긴다. Windows cmd shim 이면 `prefixArgs`. */
  readonly agy: { readonly bin: string; readonly prefixArgs?: readonly string[] };
  /** Console 공유 MCP transport(`mcpHttp.transport`). 프로세스 안 도구 묶음을 여기 HTTP 로 건다. */
  readonly transport: McpHttpTransport;
  /** served 토큰을 낼 세션 라벨·cwd — 기존 served 세션 규칙 그대로다. */
  readonly label: string;
  readonly cwd: string;
  /** 세션 수명. 걸리면 진행 중 도구 호출과 플러그인 변환을 끊는다. */
  readonly signal?: AbortSignal;
  /** 변환 자식의 기반 환경(Fleet 내부 변수를 걷은 것). 키가 없는 `${VAR}`를 채울 두 번째 자리다. */
  readonly env?: NodeJS.ProcessEnv;
  /** 플러그인 폴더를 세울 자리. 생략하면 OS 임시 폴더. */
  readonly tempRoot?: string;
  readonly onFailure?: (kind: string, error: unknown) => void;
}

export interface AntigravityRuntimeInputs {
  readonly mcp: RuntimeMcpEndpoint[];
  readonly additionalRoots: string[];
  /** HTTP 로 내준 도구 묶음의 토큰·서버와 플러그인 폴더를 거둔다. 세션을 닫은 뒤 부른다. 여러 번 불러도 된다. */
  dispose(): Promise<void>;
}

const AGY_PLUGIN_CLI_TIMEOUT_MS = 30_000;
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(?::-([^}]*))?\}/g;
// agy 변환기가 설치본 루트에 남기는 JSON 중 절대 경로(`${CLAUDE_PLUGIN_ROOT}`를 펼친 값)를 품을 수 있는 것.
const ROOT_JSON_FILES = ["hooks.json"] as const;

/**
 * Claude 세션이 받는 MCP·플러그인·추가 폴더를 agy 세션 입력(`mcp`·`additionalRoots`)으로 바꾼다.
 *
 * - served MCP 는 이미 HTTP 다 — 이름·주소·헤더를 그대로 옮긴다.
 * - 프로세스 안 도구 묶음은 agy 가 받지 못하므로 기존 served 경로로 세션 토큰을 내 HTTP 로 제공한다(`serveToolGroups`).
 * - 외부 MCP 는 stdio·HTTP 를 그대로 옮기고 `${VAR}`를 채운다(agy 는 펼치지 않는다). sse·ws·`headersHelper`는 agy 에 대응이 없어
 *   싣지 않고 남긴다(#2714 와 같은 처리).
 * - 명시적 Fleet 로컬 플러그인은 agy 자신의 변환기(`agy plugin install`)를 격리된 임시 HOME 에서 원본 경로 그대로 돌려
 *   Fleet 소유 폴더의 `.agents/plugins/<이름>`으로 옮기고, 그 폴더를 추가 폴더로 싣는다(#2714, Gap 17). 사용자 홈 설정은
 *   읽지도 쓰지도 않는다. 플러그인 MCP 는 변환본의 `mcp_config.json` 대신 사령관과 같은 `pluginMcpServers` + `externalEndpoint`
 *   ACP 경로(`plugin:<플러그인>:<서버>`)로 통합 전달한다(`skipMcp`는 호출자가 이미 `externalMcpServers`로 넘긴 것이므로 중복 추출하지 않는다).
 *   변환에 실패한 플러그인은 건너뛰고 로그에 남긴다 — 세션 시작을 막지 않는다.
 */
export async function buildAntigravityRuntimeInputs(request: ClaudeSessionInputs, deps: AntigravityInputDeps): Promise<AntigravityRuntimeInputs> {
  const inputs = request;
  const releases: (() => Promise<void>)[] = [];
  let disposing: Promise<void> | null = null;
  const dispose = () => disposing ??= Promise.allSettled(releases.splice(0).reverse().map((release) => release())).then(() => undefined);
  try {
    const mcp: RuntimeMcpEndpoint[] = [];
    const taken = new Set<string>();
    const push = (endpoint: RuntimeMcpEndpoint) => {
      if (taken.has(endpoint.name)) { warn(`MCP server "${endpoint.name}" skipped: name already loaded`); return; }
      taken.add(endpoint.name);
      mcp.push(endpoint);
    };
    for (const server of inputs.servedMcpServers ?? []) {
      push({ name: server.name, transport: "http", url: server.url, ...(server.headers?.length ? { headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])) } : {}) });
    }
    if (inputs.embeddedToolGroups?.length) {
      const served = await serveToolGroups({
        transport: deps.transport, groups: inputs.embeddedToolGroups, label: deps.label, cwd: deps.cwd, inputSchema: "antigravity",
        ...(deps.signal ? { signal: deps.signal } : {}), ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
      });
      releases.push(served.dispose);
      for (const server of served.servers) push({ name: server.name, transport: "http", url: server.url, headers: { ...server.headers } });
    }
    const env = inputs.env ?? {};
    const baseEnv = deps.env ?? process.env;
    for (const [name, config] of Object.entries(inputs.externalMcpServers ?? {})) {
      const endpoint = externalEndpoint(name, config, env, baseEnv);
      if (endpoint) push(endpoint);
    }
    const additionalRoots = [...new Set(inputs.additionalDirectories ?? [])];
    if (inputs.plugins?.length) {
      const staged = await stagePlugins(inputs.plugins, deps);
      if (staged) {
        releases.push(staged.release);
        additionalRoots.push(staged.root);
        for (const { source, folder } of staged.mcpSources) {
          for (const { name, config } of pluginMcpServers(source, pluginNameOf(source, folder))) {
            const endpoint = externalEndpoint(name, config, env, baseEnv);
            if (endpoint) push(endpoint);
          }
        }
      }
    }
    return { mcp, additionalRoots, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

function externalEndpoint(name: string, config: ClaudeGatewayExternalMcpServer, keys: Readonly<Record<string, string>>, base: NodeJS.ProcessEnv): RuntimeMcpEndpoint | null {
  const fill = (text: string) => text.replace(PLACEHOLDER, (match, key: string, fallback: string | undefined) => keys[key] ?? base[key] ?? fallback ?? match);
  const map = (record: Readonly<Record<string, string>> | undefined) => record ? Object.fromEntries(Object.entries(record).map(([key, value]) => [key, fill(value)])) : undefined;
  if (config.type === "stdio") {
    const childEnv = map(config.env);
    return { name, transport: "stdio", command: fill(config.command), ...(config.args?.length ? { args: config.args.map(fill) } : {}), ...(childEnv ? { env: childEnv } : {}) };
  }
  if (config.type !== "http") { warn(`MCP server "${name}" skipped: agy has no ${config.type} transport`); return null; }
  if (config.headersHelper) { warn(`MCP server "${name}" skipped: its headersHelper can't be carried to agy`); return null; }
  const headers = map(config.headers);
  return { name, transport: "http", url: fill(config.url), ...(headers ? { headers } : {}) };
}

/**
 * 명시적 Fleet 플러그인을 agy 변환본으로 세운 Fleet 소유 폴더. 실을 것이 없으면 null.
 *
 * 원본 설치본을 임시 사본·dereference 없이 `agy plugin install`에 직접 넘겨 agy 자체의 링크 경계 검사를 보존하고,
 * 변환 자식의 HOME/USERPROFILE만 임시 폴더로 격리해 사용자 `~/.gemini` 설정을 오염시키지 않는다.
 * 플러그인 MCP 는 변환본의 `mcp_config.json`을 제거하고 `mcpSources`로 돌려줘 호출부가 ACP `mcp`로 일관되게 싣는다.
 */
async function stagePlugins(
  plugins: readonly ClaudeGatewayLocalPlugin[],
  deps: AntigravityInputDeps,
): Promise<{ readonly root: string; readonly mcpSources: readonly { readonly source: string; readonly folder: string }[]; release(): Promise<void> } | null> {
  const temp = await fs.mkdtemp(path.join(deps.tempRoot ?? os.tmpdir(), "fleet-antigravity-plugins-"));
  const release = () => fs.rm(temp, { recursive: true, force: true });
  try {
    await fs.chmod(temp, 0o700);
    // 변환기가 펼쳐 쓰는 경로와 같은 표기로 비교하도록 실제 경로로 시작한다(macOS의 /var → /private/var).
    const base = await fs.realpath(temp);
    const home = path.join(base, "home");
    const installed = path.join(home, ".gemini", "config", "plugins");
    const root = path.join(base, "workspace");
    const target = path.join(root, ".agents", "plugins");
    await fs.mkdir(installed, { recursive: true });
    await fs.mkdir(target, { recursive: true });
    const env = conversionEnv(deps.env ?? process.env, home);
    const seenPaths = new Set<string>();
    const taken = new Set<string>();
    const mcpSources: { readonly source: string; readonly folder: string }[] = [];
    for (const plugin of plugins) {
      if (deps.signal?.aborted) break;
      if (!plugin.path.trim()) continue;
      const source = path.resolve(plugin.path);
      if (seenPaths.has(source)) continue;
      seenPaths.add(source);
      const label = path.basename(source) || source;
      const result = await runAgy(deps, [...(deps.agy.prefixArgs ?? []), "plugin", "install", source], env, home);
      for (const line of converterWarnings(result.output)) warn(`plugin ${label}: ${line}`);
      const produced = await fs.readdir(installed);
      if (!result.ok || produced.length !== 1 || taken.has(produced[0]!)) {
        const reason = !result.ok
          ? `agy plugin conversion failed (${result.reason})`
          : produced.length === 1 && taken.has(produced[0]!)
            ? `plugin name "${produced[0]}" already loaded`
            : "the agy converter produced no usable plugin folder";
        warn(`plugin ${label} skipped: ${reason}`);
        await Promise.all(produced.map((name) => fs.rm(path.join(installed, name), { recursive: true, force: true })));
        continue;
      }
      const folder = produced[0]!;
      const from = path.join(installed, folder);
      const to = path.join(target, folder);
      await fs.rename(from, to);
      // Fleet 플러그인 MCP 는 역할과 무관하게 ACP `mcp` 경로로 싣는다 — 변환본의 `mcp_config.json`과 중복되지 않게 비운다.
      await fs.rm(path.join(to, "mcp_config.json"), { force: true });
      await rewriteRootJson(from, to);
      taken.add(folder);
      if (!plugin.skipMcp) mcpSources.push({ source, folder });
    }
    await fs.rm(home, { recursive: true, force: true });
    if (taken.size === 0) { await release(); return null; }
    return { root, mcpSources, release };
  } catch (error) {
    warn(`plugins skipped: ${messageOf(error)}`);
    await release().catch(() => undefined);
    return null;
  }
}

/** 변환 자식의 홈만 임시 폴더로 돌린다(Windows 대소문자 환경 키 포함). 설정 폴더를 옮기는 변수는 걷는다. */
function conversionEnv(base: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    const upper = key.toUpperCase();
    if (upper === "HOME" || upper === "USERPROFILE" || upper === "ANTIGRAVITY_CONFIG_REL_DIR") continue;
    env[key] = value;
  }
  env.HOME = home;
  env.USERPROFILE = home;
  return env;
}

/** agy 보조 명령 하나. 시간 초과·세션 종료(`signal`)에는 끝낸다. 실패는 던지지 않고 결과로 돌려준다. */
function runAgy(deps: AntigravityInputDeps, args: readonly string[], env: NodeJS.ProcessEnv, cwd: string): Promise<{ readonly ok: boolean; readonly output: string; readonly reason: string }> {
  return new Promise((resolve) => {
    if (deps.signal?.aborted) { resolve({ ok: false, output: "", reason: "session closing" }); return; }
    // 변환 보조 실행에서도 agy 자동 업데이트 백그라운드 스폰을 차단한다.
    const childEnv = withAgyAutoUpdateDisabled(env);
    const child: ChildProcess = execFile(deps.agy.bin, [...args], withHidden({ env: childEnv, cwd, encoding: "utf-8" as const, maxBuffer: 1 << 20 }));
    let output = "";
    let ended: string | null = null;
    const end = (reason: string) => { if (ended) return; ended = reason; child.kill("SIGTERM"); };
    child.stdout?.on("data", (chunk: Buffer | string) => { if (output.length < 1 << 20) output += chunk.toString(); });
    child.stderr?.on("data", (chunk: Buffer | string) => { if (output.length < 1 << 20) output += chunk.toString(); });
    const timer = setTimeout(() => end("timed out"), AGY_PLUGIN_CLI_TIMEOUT_MS);
    const onAbort = () => end("session closing");
    deps.signal?.addEventListener("abort", onAbort, { once: true });
    let settled = false;
    const settle = (ok: boolean, reason: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      deps.signal?.removeEventListener("abort", onAbort);
      resolve({ ok, output, reason });
    };
    child.on("error", (error: Error) => settle(false, error.message));
    child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
      if (ended) settle(false, ended);
      else if (code === 0) settle(true, "");
      else settle(false, code === null ? `signal ${signal ?? "unknown"}` : `exit ${code}`);
    });
  });
}

/** 변환기가 건너뛴 몫(`⚠` 줄). */
function converterWarnings(output: string): string[] {
  return output
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("⚠"))
    .map((line) => line.replace(/^⚠\s*/, "").slice(0, 300));
}

/** 변환기가 설치 위치로 펼친 경로를 옮긴 자리로 고쳐 쓴다. 0600 으로 쓴다. */
async function rewriteRootJson(from: string, to: string): Promise<void> {
  for (const file of ROOT_JSON_FILES) {
    const full = path.join(to, file);
    let parsed: unknown;
    try { parsed = JSON.parse(await fs.readFile(full, "utf8")); } catch { continue; }
    const rewrite = (value: unknown): unknown => {
      if (typeof value === "string") return value.split(from).join(to);
      if (Array.isArray(value)) return value.map(rewrite);
      if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)]));
      return value;
    };
    await fs.writeFile(full, `${JSON.stringify(rewrite(parsed), null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(full, 0o600);
  }
}

function warn(line: string): void {
  console.warn(`[antigravity-inputs] ${line}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
