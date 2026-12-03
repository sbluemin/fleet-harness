import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayExternalMcpServer, ClaudeGatewayLocalPlugin, ClaudeGatewayServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { withHidden } from "@fleet-console/process";

import { stageClaudeHomeOverlay, type ClaudeHomeLocation } from "../../../commodore/host/home-overlay.js";
import { pluginNameOf } from "../../../commodore/host/plugins.js";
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
  /** 로컬 플러그인(AgentHost `workspace.plugins` 또는 `pluginDirs.map((path) => ({ path }))`). */
  readonly plugins?: readonly ClaudeGatewayLocalPlugin[];
  readonly additionalDirectories?: readonly string[];
  /**
   * 이 Claude 세션이 사람의 Claude 홈 사용자 층을 읽는다(Chat 세션의 `settingSources: "user"` — 켜 둔 플러그인·`skills/`·사용자 MCP).
   * agy 는 그 층을 읽지 않으므로, Fleet 이 그 층을 읽는 같은 코드(`stageClaudeHomeOverlay`, 사령관 홈 오버레이)로 세워 플러그인·MCP·키를
   * 함께 넘긴다. 위 `plugins`가 같은 이름의 홈 플러그인·스킬보다 먼저다. 사령관처럼 오버레이 결과를 이미 `plugins`로 넘기는 세션은 생략한다.
   */
  readonly claudeUserLayer?: { readonly home: ClaudeHomeLocation; readonly reservedGroups?: readonly string[] };
  /**
   * 이 Claude 세션이 추가 폴더(`additionalDirectories`)의 `.claude/skills`를 스킬로 싣는다(Chat 세션의 `project` 층 — Theater 프로젝트 스킬).
   * agy 는 세션 cwd 의 상위 폴더에서만 `.claude/skills`를 찾고 추가 폴더의 것은 싣지 않으므로, 그 스킬들을 Fleet 플러그인 하나로 감싸
   * 다른 플러그인과 같은 변환으로 넘긴다. 사령관처럼 추가 폴더 스킬을 싣지 않는 세션은 생략한다.
   */
  readonly claudeProjectLayer?: boolean;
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
const ROOT_JSON_FILES = ["mcp_config.json", "hooks.json"] as const;

/**
 * Claude 세션이 받는 MCP·플러그인·추가 폴더를 agy 세션 입력(`mcp`·`additionalRoots`)으로 바꾼다.
 *
 * - served MCP 는 이미 HTTP 다 — 이름·주소·헤더를 그대로 옮긴다.
 * - 프로세스 안 도구 묶음은 agy 가 받지 못하므로 기존 served 경로로 세션 토큰을 내 HTTP 로 제공한다(`serveToolGroups`).
 * - 외부 MCP 는 stdio·HTTP 를 그대로 옮기고 `${VAR}`를 채운다(agy 는 펼치지 않는다). sse·ws·`headersHelper`는 agy 에 대응이 없어
 *   싣지 않고 남긴다(#2714 와 같은 처리).
 * - 로컬 플러그인은 agy 자신의 변환기(`agy plugin install`)를 임시 HOME 에서 돌려 Fleet 소유 폴더의 `.agents/plugins/<이름>`으로
 *   옮기고, 그 폴더를 추가 폴더로 싣는다(#2714, Gap 17). `skipMcp` 플러그인은 그 MCP 가 외부 MCP 로 따로 오므로 변환본에서 뺀다.
 *   변환에 실패한 플러그인은 건너뛰고 로그에 남긴다 — 세션 시작을 막지 않는다.
 */
export async function buildAntigravityRuntimeInputs(request: ClaudeSessionInputs, deps: AntigravityInputDeps): Promise<AntigravityRuntimeInputs> {
  let inputs = request;
  const releases: (() => Promise<void>)[] = [];
  let disposing: Promise<void> | null = null;
  const dispose = () => disposing ??= Promise.allSettled(releases.splice(0).reverse().map((release) => release())).then(() => undefined);
  try {
    if (inputs.claudeUserLayer) inputs = await withClaudeUserLayer(inputs, inputs.claudeUserLayer, releases, deps.tempRoot);
    if (inputs.claudeProjectLayer && inputs.additionalDirectories?.length) inputs = await withProjectSkills(inputs, inputs.additionalDirectories, releases, deps.tempRoot);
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
    for (const [name, config] of Object.entries(inputs.externalMcpServers ?? {})) {
      const endpoint = externalEndpoint(name, config, env, deps.env ?? process.env);
      if (endpoint) push(endpoint);
    }
    const additionalRoots = [...new Set(inputs.additionalDirectories ?? [])];
    if (inputs.plugins?.length) {
      const staged = await stagePlugins(inputs.plugins, env, deps);
      if (staged) {
        releases.push(staged.release);
        additionalRoots.push(staged.root);
      }
    }
    return { mcp, additionalRoots, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * Claude 홈 사용자 층을 사령관과 같은 오버레이로 세워 입력에 더한다. 홈 플러그인은 그 MCP 를 외부 MCP 로 따로 싣는 `skipMcp` 사본이고,
 * 홈 MCP 의 글자 그대로 값은 `${키}`로 들어 `env`로 채운다. 세우지 못하면 그 층 없이 연다(사령관과 같은 처리).
 */
async function withClaudeUserLayer(inputs: ClaudeSessionInputs, layer: NonNullable<ClaudeSessionInputs["claudeUserLayer"]>, releases: (() => Promise<void>)[], tempRoot?: string): Promise<ClaudeSessionInputs> {
  try {
    const fleetPlugins = (inputs.plugins ?? []).map((plugin) => ({ name: pluginNameOf(plugin.path, path.basename(plugin.path)), path: plugin.path, mcpServers: {} }));
    const reservedGroups = [...(layer.reservedGroups ?? []), ...(inputs.servedMcpServers ?? []).map((server) => server.name), ...(inputs.embeddedToolGroups ?? []).map((group) => group.name), ...Object.keys(inputs.externalMcpServers ?? {})];
    const home = await stageClaudeHomeOverlay(layer.home, { plugins: fleetPlugins, reservedGroups }, tempRoot);
    releases.push(home.release);
    if (home.skipped.length) warn(`Claude home layer skipped ${home.skipped.map(({ kind, name, reason }) => `${kind} ${name}: ${reason}`).join(", ")}`);
    return {
      ...inputs,
      plugins: [...(inputs.plugins ?? []), ...home.plugins],
      externalMcpServers: { ...home.mcpServers, ...inputs.externalMcpServers },
      env: { ...home.env, ...inputs.env },
    };
  } catch (error) {
    warn(`Claude home layer unavailable: ${(error as NodeJS.ErrnoException)?.code ?? messageOf(error)}`);
    return inputs;
  }
}

const PROJECT_SKILLS_PLUGIN = "project-skills";
const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * 추가 폴더들의 `.claude/skills/<이름>/SKILL.md`를 플러그인 하나(`project-skills`)로 감싼 사본을 세워 입력 플러그인 뒤에 더한다.
 * 같은 이름은 앞선 폴더의 것이다. 링크는 따라간 실제 파일로 둔다(agy 변환기는 밖을 가리키는 링크를 거절한다). 없으면 그대로 돌려준다.
 */
async function withProjectSkills(inputs: ClaudeSessionInputs, directories: readonly string[], releases: (() => Promise<void>)[], tempRoot?: string): Promise<ClaudeSessionInputs> {
  const stage = await fs.mkdtemp(path.join(tempRoot ?? os.tmpdir(), "fleet-antigravity-project-skills-"));
  const release = () => fs.rm(stage, { recursive: true, force: true });
  try {
    const root = path.join(stage, PROJECT_SKILLS_PLUGIN);
    const taken = new Set<string>();
    for (const directory of directories) {
      const skills = path.join(directory, ".claude", "skills");
      let names: string[];
      try { names = (await fs.readdir(skills)).sort(); } catch { continue; }
      for (const name of names) {
        if (!SKILL_NAME.test(name) || taken.has(name.toLowerCase())) continue;
        try { if (!(await fs.stat(path.join(skills, name, "SKILL.md"))).isFile()) continue; } catch { continue; }
        try {
          await fs.cp(path.join(skills, name), path.join(root, "skills", name), { recursive: true, dereference: true });
          taken.add(name.toLowerCase());
        } catch (error) { warn(`project skill ${name} skipped: ${messageOf(error)}`); }
      }
    }
    if (!taken.size) { await release(); return inputs; }
    await fs.mkdir(path.join(root, ".claude-plugin"), { recursive: true });
    await fs.writeFile(path.join(root, ".claude-plugin", "plugin.json"), JSON.stringify({ name: PROJECT_SKILLS_PLUGIN, description: "Skills from the session's additional folders (.claude/skills)" }));
    releases.push(release);
    return { ...inputs, plugins: [...(inputs.plugins ?? []), { path: root, skipMcp: true }] };
  } catch (error) {
    await release().catch(() => undefined);
    warn(`project skills unavailable: ${messageOf(error)}`);
    return inputs;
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

/** 플러그인을 agy 변환본으로 세운 Fleet 소유 폴더. 실을 것이 없으면 null. */
async function stagePlugins(plugins: readonly ClaudeGatewayLocalPlugin[], keys: Readonly<Record<string, string>>, deps: AntigravityInputDeps): Promise<{ readonly root: string; release(): Promise<void> } | null> {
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
    const baseEnv = deps.env ?? process.env;
    // 변환 자식의 홈만 임시 폴더로 돌린다(Windows는 USERPROFILE). 설정 폴더를 옮기는 변수는 걷는다.
    const env: NodeJS.ProcessEnv = { ...baseEnv, HOME: home, USERPROFILE: home };
    delete env.ANTIGRAVITY_CONFIG_REL_DIR;
    const taken = new Set<string>();
    const sources = path.join(base, "sources");
    for (const [index, plugin] of plugins.entries()) {
      if (deps.signal?.aborted) break;
      // agy 변환기는 플러그인 폴더 밖을 가리키는 링크가 있으면 통째로 거절한다(agy 1.5.21: "symlink … points outside"). 사령관 홈
      // 오버레이는 사람의 설치본을 링크로 비춰 세우므로, 링크를 따라간 실제 파일 사본에서 변환한다 — Claude 자식이 그 링크를 따라
      // 읽는 것과 같은 내용이다. 무엇을 실을지는 바꾸지 않는다.
      const source = path.join(sources, `${index}-${path.basename(plugin.path)}`);
      try {
        await fs.cp(plugin.path, source, { recursive: true, dereference: true });
      } catch (error) {
        warn(`plugin ${path.basename(plugin.path)} skipped: could not copy it for conversion (${messageOf(error)})`);
        await fs.rm(source, { recursive: true, force: true });
        continue;
      }
      const result = await runAgy(deps, [...(deps.agy.prefixArgs ?? []), "plugin", "install", source], env, home);
      await fs.rm(source, { recursive: true, force: true });
      for (const line of converterWarnings(result.output)) warn(`plugin ${path.basename(plugin.path)}: ${line}`);
      const produced = await fs.readdir(installed);
      if (!result.ok || produced.length !== 1 || taken.has(produced[0]!)) {
        warn(`plugin ${path.basename(plugin.path)} skipped: ${result.ok ? "the agy converter produced no usable plugin folder" : `agy plugin conversion failed (${result.reason})`}`);
        await Promise.all(produced.map((name) => fs.rm(path.join(installed, name), { recursive: true, force: true })));
        continue;
      }
      const folder = produced[0]!;
      const from = path.join(installed, folder);
      const to = path.join(target, folder);
      await fs.rename(from, to);
      // Claude 쪽 `skipMcp`와 같은 뜻 — 이 플러그인의 MCP 는 외부 MCP 로 따로 실린다.
      if (plugin.skipMcp) await fs.rm(path.join(to, "mcp_config.json"), { force: true });
      await rewriteRootJson(folder, from, to, keys, baseEnv);
      taken.add(folder);
    }
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(sources, { recursive: true, force: true });
    if (taken.size === 0) { await release(); return null; }
    return { root, release };
  } catch (error) {
    warn(`plugins skipped: ${messageOf(error)}`);
    await release().catch(() => undefined);
    return null;
  }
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

/** 변환기가 설치 위치로 펼친 경로를 옮긴 자리로 고쳐 쓰고, MCP 설정의 `${VAR}`를 채운다(agy 는 펼치지 않는다). 0600 으로 쓴다. */
async function rewriteRootJson(folder: string, from: string, to: string, keys: Readonly<Record<string, string>>, base: NodeJS.ProcessEnv): Promise<void> {
  for (const file of ROOT_JSON_FILES) {
    const full = path.join(to, file);
    let parsed: unknown;
    try { parsed = JSON.parse(await fs.readFile(full, "utf8")); } catch { continue; }
    const isMcp = file === "mcp_config.json";
    const unresolved = new Set<string>();
    const fill = (text: string): string => text.replace(PLACEHOLDER, (match, name: string, fallback: string | undefined) => {
      const value = keys[name] ?? base[name] ?? fallback;
      if (value === undefined) { unresolved.add(name); return match; }
      return value;
    });
    const rewrite = (value: unknown): unknown => {
      if (typeof value === "string") {
        const moved = value.split(from).join(to);
        return isMcp ? fill(moved) : moved;
      }
      if (Array.isArray(value)) return value.map(rewrite);
      if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, rewrite(item)]));
      return value;
    };
    await fs.writeFile(full, `${JSON.stringify(rewrite(parsed), null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(full, 0o600);
    if (unresolved.size > 0) warn(`plugin ${folder}: MCP values left unfilled (no key set): ${[...unresolved].join(", ")}`);
  }
}

function warn(line: string): void {
  console.warn(`[antigravity-inputs] ${line}`);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
