import { execFile, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { RuntimeMcpEndpoint } from "@fleet-console/agent-runtime/canonical";
import type { ClaudeGatewayExternalMcpServer, ClaudeGatewayLocalPlugin, ClaudeGatewayServedMcpServer } from "@fleet-console/agent-runtime/claude";
import type { McpHttpTransport } from "@fleet-console/agent-runtime/mcp";
import { withHidden } from "@fleet-console/process";

import { staysInside } from "../../../commodore/host/contained-path.js";
import { COMPONENT_KEYS, pluginMcpServers, pluginNameOf } from "../../../commodore/host/plugins.js";
import type { AgentToolGroup } from "../../shared/agent.js";
import { createAntigravityLazyFleetMcp, type AntigravityLazyMcpBinding } from "./antigravity-lazy-mcp.js";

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
  /** 이 agy 세션에 실제 발급된 Fleet 지연 로딩 대리 서버 바인딩(외부/Claude 경로에는 없다). */
  readonly lazyMcp?: AntigravityLazyMcpBinding;
  /** HTTP 로 내준 도구 묶음의 토큰·서버와 플러그인 폴더를 거둔다. 세션을 닫은 뒤 부른다. 여러 번 불러도 된다. */
  dispose(): Promise<void>;
}

const AGY_PLUGIN_CLI_TIMEOUT_MS = 30_000;
const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]{0,127})(?::-([^}]*))?\}/g;
// agy 변환기가 설치본 루트에 남기는 JSON 중 절대 경로(`${CLAUDE_PLUGIN_ROOT}`를 펼친 값)를 품을 수 있는 것.
const ROOT_JSON_FILES = ["hooks.json"] as const;
const PLUGIN_MANIFEST_PATHS = [
  [".claude-plugin", "plugin.json"],
  ["plugin.json"],
  [".antigravity-plugin", "plugin.json"],
  [".gemini-plugin", "plugin.json"],
] as const;
const PLUGIN_SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9_-])?$/;

/**
 * Claude 세션이 받는 MCP·플러그인·추가 폴더를 agy 세션 입력(`mcp`·`additionalRoots`)으로 바꾼다.
 *
 * - Fleet 소유 서버(`servedMcpServers`·`embeddedToolGroups`)는 등록 출처로 구분해 agy 전용 지연 로딩(`find_tool`/`use_tool`)과
 *   역할별 작은 직접 도구로 제공한다(`createAntigravityLazyFleetMcp`). 원본 스키마·권한·취소·감사·중복 방지를 보존한다.
 * - 외부 MCP(`externalMcpServers`)와 Fleet 플러그인 타사 MCP(`plugins` → `pluginMcpServers`)는 원본 pass-through 경로 그대로
 *   옮기고 `${VAR}`를 채운다(agy 는 펼치지 않는다). sse·ws·`headersHelper`는 agy 에 대응이 없어 싣지 않고 남긴다(#2714 와 같은 처리).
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
    const reservedExternalNames = new Set<string>(Object.keys(inputs.externalMcpServers ?? {}));
    let lazyMcp: AntigravityLazyMcpBinding | undefined;
    if (inputs.servedMcpServers?.length || inputs.embeddedToolGroups?.length) {
      const lazyFleet = await createAntigravityLazyFleetMcp({
        transport: deps.transport,
        ...(inputs.servedMcpServers?.length ? { servedMcpServers: inputs.servedMcpServers } : {}),
        ...(inputs.embeddedToolGroups?.length ? { embeddedToolGroups: inputs.embeddedToolGroups } : {}),
        reservedNames: reservedExternalNames,
        label: deps.label,
        cwd: deps.cwd,
        ...(deps.signal ? { signal: deps.signal } : {}),
        ...(deps.onFailure ? { onFailure: deps.onFailure } : {}),
      });
      releases.push(lazyFleet.dispose);
      lazyMcp = lazyFleet.lazyMcp;
      for (const endpoint of lazyFleet.endpoints) push(endpoint);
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
        for (const { source, folder, manifest } of staged.mcpSources) {
          const pluginName = manifest ? folder : pluginNameOf(source, folder);
          for (const { name, config } of pluginMcpServers(source, pluginName, manifest)) {
            const endpoint = externalEndpoint(name, config, env, baseEnv);
            if (endpoint) push(endpoint);
          }
        }
      }
    }
    return { mcp, additionalRoots, ...(lazyMcp ? { lazyMcp } : {}), dispose };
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
 * 일반 설치본은 임시 사본·dereference 없이 `agy plugin install`에 직접 넘겨 agy 자체의 링크 경계 검사를 보존하고,
 * `plugin.json` 없이 설치본 내부 `.claude-plugin/marketplace.json`(같은 이름, `source: "./"` 또는 `"."`)만 둔 Fleet
 * 설치본은 원본을 건드리지 않고 `dereference: false` 임시 사본에 `plugin.json`(`wx`)만 세워 agy에 넘긴다.
 * 변환 자식의 HOME/USERPROFILE만 임시 폴더로 격리해 사용자 `~/.gemini` 설정을 오염시키지 않는다.
 * 플러그인 MCP 는 변환본의 `mcp_config.json`을 제거하고 `mcpSources`로 돌려줘 호출부가 ACP `mcp`로 일관되게 싣는다.
 */
async function stagePlugins(
  plugins: readonly ClaudeGatewayLocalPlugin[],
  deps: AntigravityInputDeps,
): Promise<{ readonly root: string; readonly mcpSources: readonly { readonly source: string; readonly folder: string; readonly manifest?: Record<string, unknown> }[]; release(): Promise<void> } | null> {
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
    const preparedRoot = path.join(base, "prepared");
    await fs.mkdir(installed, { recursive: true });
    await fs.mkdir(target, { recursive: true });
    const env = conversionEnv(deps.env ?? process.env, home);
    const seenPaths = new Set<string>();
    const taken = new Set<string>();
    const mcpSources: { readonly source: string; readonly folder: string; readonly manifest?: Record<string, unknown> }[] = [];
    let preparedIndex = 0;
    for (const plugin of plugins) {
      if (deps.signal?.aborted) break;
      if (!plugin.path.trim()) continue;
      const source = path.resolve(plugin.path);
      if (seenPaths.has(source)) continue;
      seenPaths.add(source);
      const label = path.basename(source) || source;
      const prepared = await prepareMarketplacePlugin(source, path.join(preparedRoot, `${preparedIndex++}`));
      const installTarget = prepared?.dir ?? source;
      const result = await runAgy(deps, [...(deps.agy.prefixArgs ?? []), "plugin", "install", installTarget], env, home);
      if (prepared) await fs.rm(prepared.dir, { recursive: true, force: true });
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
      if (!plugin.skipMcp) mcpSources.push({ source, folder, ...(prepared ? { manifest: prepared.manifest } : {}) });
    }
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(preparedRoot, { recursive: true, force: true });
    if (taken.size === 0) { await release(); return null; }
    return { root, mcpSources, release };
  } catch (error) {
    warn(`plugins skipped: ${messageOf(error)}`);
    await release().catch(() => undefined);
    return null;
  }
}

/**
 * `plugin.json` 없이 `.claude-plugin/marketplace.json`의 루트 항목(`source: "./"` 또는 `"."`)만 둔 Fleet 설치본을
 * agy 변환기용 임시 사본으로 준비한다. Claude의 원래 resolve 경로·명칭과 원본 캐시는 건드리지 않으며,
 * `dereference: false`로 복사해 외부 탈출 심링크는 agy가 그대로 거부하게 둔다. 해당하지 않으면 null.
 */
async function prepareMarketplacePlugin(
  source: string,
  preparedDir: string,
): Promise<{ readonly dir: string; readonly manifest: Record<string, unknown> } | null> {
  for (const parts of PLUGIN_MANIFEST_PATHS) {
    try { await fs.lstat(path.join(source, ...parts)); return null; } catch { /* absent */ }
  }
  const mpFile = path.join(source, ".claude-plugin", "marketplace.json");
  if (!staysInside(source, mpFile)) return null;
  let raw: unknown;
  try { raw = JSON.parse(await fs.readFile(mpFile, "utf8")); } catch { return null; }
  if (!isRecord(raw) || !Array.isArray(raw.plugins)) return null;

  // Fleet 설치 캐시는 cache/<marketplace>/<plugin>/<version>이다. 카탈로그 이름이나 버전 폴더에서 플러그인을 추측하지 않는다.
  const pluginDir = path.dirname(source);
  const name = path.basename(pluginDir);
  if (path.basename(path.dirname(path.dirname(pluginDir))) !== "cache" || !PLUGIN_SEGMENT.test(name)) return null;
  const matches = raw.plugins.filter((entry): entry is Record<string, unknown> =>
    isRecord(entry) && entry.name === name && (entry.source === "./" || entry.source === "."),
  );
  if (matches.length !== 1) return null;
  const matched = matches[0]!;

  const manifest: Record<string, unknown> = { name: matched.name };
  if (typeof matched.version === "string") manifest.version = matched.version;
  if (typeof matched.description === "string") manifest.description = matched.description;
  for (const key of COMPONENT_KEYS) if (matched[key] !== undefined) manifest[key] = matched[key];

  try {
    await fs.mkdir(path.dirname(preparedDir), { recursive: true });
    // The prepared root must be a real directory, never a copied directory symlink back to the install.
    if (!(await fs.lstat(source)).isDirectory()) return null;
    await fs.cp(source, preparedDir, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (item) => path.basename(item) !== ".in_use" });
    const metaDir = path.join(preparedDir, ".claude-plugin");
    if ((await fs.lstat(metaDir)).isSymbolicLink()) await fs.unlink(metaDir);
    await fs.mkdir(metaDir, { recursive: true });
    await fs.rm(path.join(metaDir, "marketplace.json"), { force: true });
    await fs.writeFile(path.join(metaDir, "plugin.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    return { dir: preparedDir, manifest };
  } catch {
    await fs.rm(preparedDir, { recursive: true, force: true }).catch(() => undefined);
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
