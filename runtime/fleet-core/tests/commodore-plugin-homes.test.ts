import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createPluginHomes, type CodexConfigPort, type ManagedPluginSource } from "../features/commodore/host/plugin-homes.js";
import { createCommodorePlugins, pluginMcpServers } from "../features/commodore/host/plugins.js";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  const dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), "fleet-plugin-homes-")));
  roots.push(dir);
  return dir;
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Claude 형식 원본 — 스킬·훅·stdio MCP(키는 `${VAR}`)·http MCP(Bearer). */
function claudePlugin(dir: string, name: string, marker: string): void {
  write(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version: "1.0.0" }));
  write(path.join(dir, "skills", "s", "SKILL.md"), `---\nname: s\ndescription: ${marker}\n---\n`);
  write(path.join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh" }] }] } }));
  write(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: {
    local: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"], env: { TOOL_KEY: "${TOOL_KEY}" } },
    remote: { type: "http", url: "https://example.test/mcp", headers: { Authorization: "Bearer ${REMOTE_TOKEN}" } },
  } }));
}

/** Figma 처럼 루트에 Agent Plugins 매니페스트(`plugin.json`)와 그 형식이 아닌 `mcp.json`을 함께 둔 Claude 원본. */
function agentPluginsRootPlugin(dir: string, name: string): void {
  write(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version: "2.0.0", description: "root manifest" }));
  write(path.join(dir, "plugin.json"), JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", name, version: "2.0.0" }));
  write(path.join(dir, "skills", "s", "SKILL.md"), "---\nname: s\ndescription: R\n---\n");
  const servers = { mcpServers: { design: { type: "http", url: "https://design.example.test/mcp", headers: { "X-Bundle": "b@2" } } } };
  write(path.join(dir, ".mcp.json"), JSON.stringify(servers));
  write(path.join(dir, "mcp.json"), JSON.stringify(servers));
}

/** `plugin-homes`의 설치본 해시와 같은 규칙 — 이전 converter 가 남긴 설치본을 기록과 함께 꾸미는 데 쓴다. */
async function treeHash(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true })).filter((entry) => entry.name !== ".in_use" && entry.name !== ".DS_Store").sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) hash.update(`l\0${relPath}\0${await fsp.readlink(full)}\0`);
      else if (entry.isDirectory()) { hash.update(`d\0${relPath}\0`); await walk(full, relPath); }
      else if (entry.isFile()) {
        const stat = await fsp.stat(full);
        hash.update(`f\0${relPath}\0${stat.mode & 0o111 ? "x" : "-"}\0${stat.size}\0`);
        hash.update(await fsp.readFile(full));
      }
    }
  };
  await walk(root, "");
  return hash.digest("hex");
}

/** app-server 의 설정 창구 흉내 — `config.toml`을 고치는 대신 편집을 모아 다시 읽힌다. */
function fakeCodex() {
  const config: Record<string, unknown> = { plugins: {}, hooks: { state: {} } };
  const opened: string[][] = [];
  const writes: { keyPath: string; value: unknown }[][] = [];
  const split = (keyPath: string) => keyPath.match(/"(?:[^"\\]|\\.)*"|[^.]+/g)!.map((part) => part.startsWith("\"") ? JSON.parse(part) as string : part);
  const open = async (_home: string, enableIds: readonly string[]): Promise<CodexConfigPort> => {
    opened.push([...enableIds]);
    return {
      async hooks() {
        return enableIds.map((id) => ({ key: `${id}:hooks/hooks.json:session_start:0:0`, pluginId: id, currentHash: `sha256:${id}`, trustStatus: "untrusted" }));
      },
      async read() { return structuredClone(config); },
      async write(edits) {
        writes.push([...edits]);
        for (const edit of edits) {
          const parts = split(edit.keyPath);
          let node = config as Record<string, unknown>;
          for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
          if (edit.value === null) delete node[parts.at(-1)!]; else node[parts.at(-1)!] = edit.value;
        }
      },
      async close() {},
    };
  };
  return { config, opened, writes, open };
}

describe("plugin homes", () => {
  it("installs Codex copies disabled, trusts only managed hooks, stays idempotent and exposes only allowed plugins per session", async () => {
    const root = await tempDir();
    const source = path.join(root, "commodore-plugins", "cache", "m", "tool", "1.0.0");
    const other = path.join(root, "commodore-plugins", "cache", "m", "other", "1.0.0");
    claudePlugin(source, "tool", "V1");
    claudePlugin(other, "other", "O1");
    const home = path.join(root, "agent-runtime", "codex", "accounts", "a1");
    write(path.join(home, "config.toml"), '[plugins."user-own@mkt"]\nenabled = true\n');
    let managed: ManagedPluginSource[] = [{ id: "tool@m", name: "tool", path: source }, { id: "other@m", name: "other", path: other }];
    const codex = fakeCodex();
    const homes = createPluginHomes({
      managed: () => managed,
      listPluginHomes: async () => [{ provider: "codex", home }],
      mcpServersOf: pluginMcpServers,
      openCodexConfig: codex.open,
    });

    const first = await homes.syncPlugins("codex", home);
    expect(first.failed).toEqual([]);
    expect([...first.installed].sort()).toEqual(["other@m", "tool@m"]);
    const installed = path.join(home, "plugins", "cache", "fleet", "tool", "local");
    expect(fs.existsSync(path.join(installed, ".claude-plugin"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(installed, ".codex-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "tool", skills: "./skills/", hooks: "./hooks/hooks.json", mcpServers: "./.mcp.json" });
    // Codex 는 ${CLAUDE_PLUGIN_ROOT}·${VAR}를 펼치지 않는다 — 절대 경로와 변수 이름만 남고 값은 기록하지 않는다.
    expect(JSON.parse(fs.readFileSync(path.join(installed, ".mcp.json"), "utf8")).mcpServers).toEqual({
      local: { command: "node", args: [path.join(installed, "server.mjs")], env_vars: ["TOOL_KEY"] },
      remote: { url: "https://example.test/mcp", bearer_token_env_var: "REMOTE_TOKEN" },
    });
    expect(codex.config.plugins).toEqual({ "tool@fleet": { enabled: false }, "other@fleet": { enabled: false } });
    expect(Object.keys((codex.config.hooks as { state: object }).state).sort()).toEqual(["other@fleet:hooks/hooks.json:session_start:0:0", "tool@fleet:hooks/hooks.json:session_start:0:0"]);

    // 같은 원본·설치본·설정이면 앱 서버도 띄우지 않고 아무것도 쓰지 않는다.
    const opens = codex.opened.length;
    const again = await homes.syncPlugins("codex", home);
    expect(again.changed).toBe(false);
    expect(codex.opened.length).toBe(opens);

    // 버전 문자열이 같아도 내용이 바뀌면 다시 맞춘다. 설치본을 누가 고쳐도 되돌린다.
    write(path.join(source, "skills", "s", "SKILL.md"), "---\nname: s\ndescription: V2\n---\n");
    expect((await homes.syncPlugins("codex", home)).updated).toEqual(["tool@m"]);
    expect(fs.readFileSync(path.join(installed, "skills", "s", "SKILL.md"), "utf8")).toContain("V2");
    write(path.join(installed, "skills", "s", "SKILL.md"), "tampered");
    expect((await homes.syncPlugins("codex", home)).updated).toEqual(["tool@m"]);

    const session = await homes.codexSessionPlugins(home, [source]);
    expect(session.missing).toEqual([]);
    expect(session.skills).toEqual([{ plugin: "tool", name: "s", relativePath: "skills/s/SKILL.md" }]);
    expect(session.config.plugins).toEqual({ "tool@fleet": { enabled: true }, "other@fleet": { enabled: false }, "user-own@mkt": { enabled: false } });
    expect((await homes.codexSessionPlugins(home, [])).config.plugins["tool@fleet"]).toEqual({ enabled: false });

    // 원본에서 빠진 Fleet 설치분은 캐시·설정·훅 신뢰까지 걷고, 사용자 항목은 남긴다.
    managed = managed.filter((plugin) => plugin.id !== "other@m");
    expect((await homes.syncPlugins("codex", home)).removed).toEqual(["other@m"]);
    expect(fs.existsSync(path.join(home, "plugins", "cache", "fleet", "other"))).toBe(false);
    expect(codex.config.plugins).toEqual({ "tool@fleet": { enabled: false } });
    expect(Object.keys((codex.config.hooks as { state: object }).state)).toEqual(["tool@fleet:hooks/hooks.json:session_start:0:0"]);
    expect(fs.readFileSync(path.join(home, "config.toml"), "utf8")).toContain("user-own@mkt");
  });

  it("keeps agy home plugins disabled and hands a session only its allowed copies under another folder name", async () => {
    const root = await tempDir();
    const source = path.join(root, "src", "tool");
    const other = path.join(root, "src", "other");
    claudePlugin(source, "tool", "V1");
    claudePlugin(other, "other", "O1");
    const home = path.join(root, "agent-runtime", "antigravity", ".gemini");
    write(path.join(home, "config", "config.json"), JSON.stringify({ keep: 1, plugins: { mine: { enabled: true } } }));
    write(path.join(home, "config", "plugins", "mine", "plugin.json"), JSON.stringify({ name: "mine" }));
    const agyConvert = vi.fn(async (from: string, tempHome: string) => {
      const name = JSON.parse(fs.readFileSync(path.join(from, ".claude-plugin", "plugin.json"), "utf8")).name as string;
      const out = path.join(tempHome, ".gemini", "config", "plugins", name);
      await fsp.cp(from, out, { recursive: true });
      write(path.join(out, "plugin.json"), JSON.stringify({ name }));
      write(path.join(out, "mcp_config.json"), "{}");
      return { ok: true, output: "" };
    });
    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: source }, { id: "other@m", name: "other", path: other }],
      listPluginHomes: async () => [{ provider: "antigravity", home }],
      mcpServersOf: pluginMcpServers,
      agyConvert,
    });

    const report = await homes.syncPlugins("antigravity", home);
    expect(report.failed).toEqual([]);
    const config = JSON.parse(fs.readFileSync(path.join(home, "config", "config.json"), "utf8"));
    expect(config).toEqual({ keep: 1, plugins: { mine: { enabled: true }, tool: { enabled: false }, other: { enabled: false } } });
    expect(fs.existsSync(path.join(home, "config", "plugins", "tool", "mcp_config.json"))).toBe(false);
    expect((await homes.syncPlugins("antigravity", home)).changed).toBe(false);
    expect(agyConvert).toHaveBeenCalledTimes(2);

    const session = await homes.agySessionPlugins(home, [source]);
    try {
      expect(session.plugins.map((plugin) => plugin.folder)).toEqual(["fleet--tool"]);
      expect(fs.readdirSync(path.join(session.additionalRoots[0]!, ".agents", "plugins"))).toEqual(["fleet--tool"]);
      expect(Object.keys(session.externalMcpServers ?? {}).sort()).toEqual(["plugin:tool:local", "plugin:tool:remote"]);
    } finally {
      await session.dispose();
    }
    expect(fs.existsSync(session.additionalRoots[0]!)).toBe(false);
  });

  it("converts a marketplace-only install with its inline MCP, repairs a stale or lost record, and drops only a plugin it can't place", async () => {
    const root = await tempDir();
    // agent-browser·taste-skill 처럼 plugin.json 없이 `.claude-plugin/marketplace.json` 루트 항목만 둔 설치본.
    const source = path.join(root, "cache", "m", "tool", "1.0.0");
    write(path.join(source, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "m", plugins: [
      { name: "tool", version: "1.0.0", source: "./", strict: false, skills: ["./skills/s"],
        mcpServers: { inline: { type: "http", url: "https://inline.example/mcp" } } },
      { name: "elsewhere", source: "./other" },
    ] }));
    write(path.join(source, "skills", "s", "SKILL.md"), "---\nname: s\ndescription: V1\n---\n");
    const before = fs.readdirSync(path.join(source, ".claude-plugin"));
    // 마켓만 다른 같은 이름 플러그인 — 먼저 고른 쪽만 싣는다.
    const twin = path.join(root, "cache", "n", "tool", "1.0.0");
    claudePlugin(twin, "tool", "T1");
    // agy 가 Fleet 이름과 다른 폴더 이름을 내는 플러그인.
    const odd = path.join(root, "cache", "m", "odd", "1.0.0");
    claudePlugin(odd, "odd-display", "D1");
    // name 없는 plugin.json — agy 는 거부하므로 Fleet 이름을 채워 넘긴다.
    const anon = path.join(root, "cache", "m", "anon", "1.0.0");
    claudePlugin(anon, "anon", "A1");
    write(path.join(anon, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "1.0.0" }));
    const managed = [{ id: "tool@m", name: "tool", path: source }, { id: "tool@n", name: "tool", path: twin }, { id: "odd@m", name: "odd", path: odd }, { id: "anon@m", name: "anon", path: anon }];
    const home = path.join(root, "agy", ".gemini");
    const stateFile = path.join(root, "agy", "fleet-plugins.json");
    write(path.join(home, "config", "config.json"), "{}");
    // 고치기 전 버전이 남긴 기록 — 설치본 없이 stale 로 남아 있다.
    write(stateFile, JSON.stringify({ version: 1, plugins: { "tool@m": { name: "tool", source, sourceHash: "", installedHash: "", stale: true } } }));
    // agy 변환기처럼 매니페스트가 없으면 구조를 알아보지 못하고, 폴더 이름은 매니페스트 name 으로 정한다.
    const agyConvert = vi.fn(async (from: string, tempHome: string) => {
      const manifest = path.join(from, ".claude-plugin", "plugin.json");
      if (!fs.existsSync(manifest)) return { ok: false, output: "Error: could not detect plugin structure" };
      const { name } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { name?: string };
      if (!name) return { ok: false, output: "Error: plugin manifest has no name" };
      await fsp.cp(from, path.join(tempHome, ".gemini", "config", "plugins", name), { recursive: true });
      return { ok: true, output: "" };
    });
    const homes = createPluginHomes({ managed: () => managed, listPluginHomes: async () => [], mcpServersOf: pluginMcpServers, agyConvert });

    const report = await homes.syncPlugins("antigravity", home);
    expect(report.failed.map((row) => row.id)).toEqual(["tool@n"]);
    expect(report.updated).toEqual(["tool@m"]);
    expect(report.installed).toEqual(["anon@m", "odd@m"]);
    expect(JSON.parse(fs.readFileSync(path.join(anon, ".claude-plugin", "plugin.json"), "utf8"))).toEqual({ version: "1.0.0" });
    expect(fs.readdirSync(path.join(source, ".claude-plugin"))).toEqual(before);
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).plugins["tool@m"].stale).toBeUndefined();
    expect((await homes.syncPlugins("antigravity", home)).changed).toBe(false);

    // 기록을 잃어도 Fleet 이 세운 설치본은 비관리로 오인하지 않고 다시 맞춘다. 표식 없는 같은 이름 폴더는 여전히 지킨다.
    fs.rmSync(stateFile);
    write(path.join(home, "config", "plugins", "odd", ".fleet-plugin-id"), "someone-else");
    const recovered = await homes.syncPlugins("antigravity", home);
    expect(recovered.failed.map((row) => row.id).sort()).toEqual(["odd@m", "tool@n"]);
    expect(recovered.installed).toEqual(["anon@m", "tool@m"]);

    const session = await homes.agySessionPlugins(home, [source, twin, odd]);
    try {
      expect(session.missing).toEqual([twin, odd]);
      expect(session.skills).toEqual([{ plugin: "tool", name: "s", relativePath: "skills/s/SKILL.md" }]);
      expect(session.plugins.map((plugin) => plugin.folder)).toEqual(["fleet--tool"]);
      expect(fs.readFileSync(path.join(session.additionalRoots[0]!, ".agents", "plugins", "fleet--tool", "skills", "s", "SKILL.md"), "utf8")).toContain("V1");
      expect(session.externalMcpServers).toEqual({ "plugin:tool:inline": { type: "http", url: "https://inline.example/mcp" } });
    } finally {
      await session.dispose();
    }
  });

  it("keeps relative links in a strict:false loaded copy and rebuilds a copy made with absolute links", async () => {
    const root = await tempDir();
    const market = path.join(root, "market");
    write(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "m", plugins: [{ name: "tool", source: "./", strict: false, skills: ["./.agents/skills"] }] }));
    // agent-browser 처럼 설치본 안의 상대 링크(`.claude -> .agents`).
    const install = path.join(root, "claude", "plugins", "cache", "m", "tool", "abc123");
    write(path.join(install, ".agents", "skills", "s", "SKILL.md"), "---\nname: s\n---\n");
    fs.symlinkSync(".agents", path.join(install, ".claude"));
    write(path.join(root, "claude", "plugins", "known_marketplaces.json"), JSON.stringify({ m: { installLocation: market } }));
    write(path.join(root, "claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: { "tool@m": [{ installPath: install, version: "abc123" }] } }));
    const plugins = createCommodorePlugins({ root, executable: async () => "/nonexistent/claude" });
    const loaded = path.join(root, "loaded", "m", "tool", "abc123");

    plugins.authServers(["tool@m"]);
    expect(fs.readlinkSync(path.join(loaded, ".claude"))).toBe(".agents");

    // 이전 형식의 사본(절대 링크, 형식 표식 없음)은 다음 읽기에서 다시 만든다.
    fs.rmSync(path.join(loaded, ".claude"));
    fs.symlinkSync(path.join(install, ".agents"), path.join(loaded, ".claude"));
    fs.rmSync(path.join(loaded, ".claude-plugin", ".fleet-loaded-copy"));
    plugins.authServers(["tool@m"]);
    expect(fs.readlinkSync(path.join(loaded, ".claude"))).toBe(".agents");
    expect(JSON.parse(fs.readFileSync(path.join(loaded, ".claude-plugin", "plugin.json"), "utf8"))).toMatchObject({ name: "tool", skills: ["./.agents/skills"] });
  });

  it("skips a home another live process has locked without blocking sessions, and reclaims a dead owner's lock at once", async () => {
    const root = await tempDir();
    const source = path.join(root, "src", "tool");
    claudePlugin(source, "tool", "V1");
    const home = path.join(root, "agy", ".gemini");
    write(path.join(home, "config", "config.json"), "{}");
    const codexHome = path.join(root, "codex");
    fs.mkdirSync(codexHome, { recursive: true });
    const lockOf = (dir: string) => path.join(dir, "fleet-plugins.json.lock");
    const agyConvert = async (from: string, tempHome: string) => {
      await fsp.cp(from, path.join(tempHome, ".gemini", "config", "plugins", "tool"), { recursive: true });
      return { ok: true, output: "" };
    };
    const codex = fakeCodex();
    const homes = createPluginHomes({ managed: () => [{ id: "tool@m", name: "tool", path: source }], listPluginHomes: async () => [], mcpServersOf: pluginMcpServers, agyConvert, openCodexConfig: codex.open });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // 같은 머신의 살아 있는 다른 프로세스(여기서는 부모)가 쥔 잠금 — 기다리지 않고 이번 맞추기만 건너뛰며, 세션 선택은 플러그인 없이 돌아온다.
    for (const dir of [path.dirname(home), codexHome]) write(path.join(lockOf(dir), "owner"), `${process.ppid}\n${os.hostname()}\n`);
    const busy = await homes.syncPlugins("antigravity", home);
    expect(busy).toMatchObject({ failed: [], installed: [], warnings: [expect.stringContaining("busy")] });
    expect(await homes.agySessionPlugins(home, [source])).toMatchObject({ additionalRoots: [], missing: [source] });
    expect((await homes.agySessionPlugins(home, [])).missing).toEqual([]);
    expect((await homes.syncPlugins("codex", codexHome)).failed).toEqual([]);
    expect(await homes.codexSessionPlugins(codexHome, [source])).toEqual({ config: { plugins: {} }, missing: [source] });
    expect(fs.readFileSync(path.join(lockOf(path.dirname(home)), "owner"), "utf8")).toBe(`${process.ppid}\n${os.hostname()}\n`);

    // 주인 pid 가 살아 있어도(재사용됐을 수 있다) 10분이 지난 잠금은 회수한다.
    const old = new Date(Date.now() - 11 * 60_000);
    fs.utimesSync(lockOf(path.dirname(home)), old, old);
    expect((await homes.syncPlugins("antigravity", home)).installed).toEqual(["tool@m"]);
    expect(fs.existsSync(lockOf(path.dirname(home)))).toBe(false);

    // 싱크 중 죽은 Console 이 남긴 잠금(이전 형식: pid 한 줄)은 10분을 기다리지 않고 바로 회수한다.
    const dead = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => dead.once("exit", resolve));
    write(path.join(lockOf(path.dirname(home)), "owner"), `${dead.pid}\n`);
    expect((await homes.syncPlugins("antigravity", home)).warnings).toEqual([]);
    expect(fs.existsSync(lockOf(path.dirname(home)))).toBe(false);
    const session = await homes.agySessionPlugins(home, [source]);
    try { expect(session.missing).toEqual([]); } finally { await session.dispose(); }
  });

  it("never follows links out of a home, preserves unmanaged and unreadable state, and hides a failed update until a retry repairs it", async () => {
    const root = await tempDir();
    const source = path.join(root, "src", "tool");
    claudePlugin(source, "tool", "V1");
    const managed = [{ id: "tool@m", name: "tool", path: source }];

    // Codex: 같은 이름의 비관리 캐시는 지키고, 위조된 기록 이름은 소유로 보지 않으며, 링크로 바뀐 캐시 자리는 따라가지 않는다.
    const codexHome = path.join(root, "codex");
    write(path.join(codexHome, "plugins", "cache", "fleet", "tool", "local", "mine.txt"), "user");
    write(path.join(codexHome, "fleet-plugins.json"), JSON.stringify({ version: 1, plugins: { "x@m": { name: "../../outside", source: "/s", sourceHash: "h", installedHash: "h" } } }));
    const outside = path.join(root, "outside");
    write(path.join(outside, "keep.txt"), "keep");
    const codex = fakeCodex();
    const codexHomes = createPluginHomes({ managed: () => managed, listPluginHomes: async () => [], mcpServersOf: pluginMcpServers, openCodexConfig: codex.open });
    const collided = await codexHomes.syncPlugins("codex", codexHome);
    expect(collided.failed.map((row) => row.id)).toEqual(["tool@m"]);
    expect(fs.readFileSync(path.join(codexHome, "plugins", "cache", "fleet", "tool", "local", "mine.txt"), "utf8")).toBe("user");
    expect(fs.existsSync(path.join(outside, "keep.txt"))).toBe(true);
    await fsp.rm(path.join(codexHome, "plugins"), { recursive: true });
    fs.mkdirSync(path.join(codexHome, "plugins", "cache"), { recursive: true });
    fs.symlinkSync(outside, path.join(codexHome, "plugins", "cache", "fleet"));
    const linked = await codexHomes.syncPlugins("codex", codexHome);
    expect(linked.failed[0]?.reason).toContain("symbolic link");
    expect(fs.readdirSync(outside)).toEqual(["keep.txt"]);
    expect((await codexHomes.codexSessionPlugins(codexHome, [source])).missing).toEqual([source]);

    // agy: 읽을 수 없는 config.json 은 덮지 않는다.
    const agyHome = path.join(root, "agy", ".gemini");
    write(path.join(agyHome, "config", "config.json"), "{ not json");
    let convertFails = false;
    const agyConvert = async (from: string, tempHome: string) => {
      if (convertFails) return { ok: false, output: "boom" };
      const out = path.join(tempHome, ".gemini", "config", "plugins", "tool");
      await fsp.cp(from, out, { recursive: true });
      return { ok: true, output: "" };
    };
    const agyHomes = createPluginHomes({ managed: () => managed, listPluginHomes: async () => [], mcpServersOf: pluginMcpServers, agyConvert });
    expect((await agyHomes.syncPlugins("antigravity", agyHome)).failed[0]?.id).toBe("*");
    expect(fs.readFileSync(path.join(agyHome, "config", "config.json"), "utf8")).toBe("{ not json");
    expect((await agyHomes.agySessionPlugins(agyHome, [source])).missing).toEqual([source]);

    // 갱신에 실패한 이전 설치본은 세션에 내지 않고, 다음 맞추기가 복구한다.
    write(path.join(agyHome, "config", "config.json"), "{}");
    expect((await agyHomes.syncPlugins("antigravity", agyHome)).installed).toEqual(["tool@m"]);
    write(path.join(source, "skills", "s", "SKILL.md"), "---\nname: s\ndescription: V2\n---\n");
    convertFails = true;
    expect((await agyHomes.syncPlugins("antigravity", agyHome)).failed.map((row) => row.id)).toEqual(["tool@m"]);
    const hidden = await agyHomes.agySessionPlugins(agyHome, [source]);
    expect(hidden).toMatchObject({ additionalRoots: [], missing: [source] });
    convertFails = false;
    expect((await agyHomes.syncPlugins("antigravity", agyHome)).updated).toEqual(["tool@m"]);
    const shown = await agyHomes.agySessionPlugins(agyHome, [source]);
    try {
      expect(shown.missing).toEqual([]);
      expect(fs.readFileSync(path.join(shown.additionalRoots[0]!, ".agents", "plugins", "fleet--tool", "skills", "s", "SKILL.md"), "utf8")).toContain("V2");
    } finally {
      await shown.dispose();
    }
  });

  it("recovers from failures mid-sync without exposing a half-applied install or losing ownership", async () => {
    const root = await tempDir();
    const source = path.join(root, "src", "tool");
    claudePlugin(source, "tool", "V1");
    let managed: ManagedPluginSource[] = [{ id: "tool@m", name: "tool", path: source }];
    const codexHome = path.join(root, "codex");
    const stateFile = path.join(codexHome, "fleet-plugins.json");
    const stateOf = (file: string) => JSON.parse(fs.readFileSync(file, "utf8")).plugins as Record<string, { stale?: boolean }>;
    const codex = fakeCodex();
    let gate: Promise<void> = Promise.resolve();
    let failWrites = 0;
    const homes = createPluginHomes({
      managed: () => managed, listPluginHomes: async () => [], mcpServersOf: pluginMcpServers,
      openCodexConfig: async (home, ids) => {
        await gate;
        const port = await codex.open(home, ids);
        return { ...port, write: async (edits) => { if (failWrites-- > 0) throw new Error("injected write failure"); await port.write(edits); } };
      },
    });
    expect((await homes.syncPlugins("codex", codexHome)).installed).toEqual(["tool@m"]);

    // (1) 캐시를 바꾼 뒤 설정 확인을 기다리는 동안: 기록은 이미 stale 이고, 세션 선택은 맞추기가 끝날 때까지 기다린다.
    write(path.join(source, "skills", "s", "SKILL.md"), "---\nname: s\ndescription: V2\n---\n");
    let open!: () => void;
    gate = new Promise((resolve) => { open = resolve; });
    const syncing = homes.syncPlugins("codex", codexHome);
    for (let i = 0; i < 100 && !stateOf(stateFile)["tool@m"]?.stale; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stateOf(stateFile)["tool@m"]?.stale).toBe(true);
    let picked = false;
    const session = homes.codexSessionPlugins(codexHome, [source]).then((value) => { picked = true; return value; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(picked).toBe(false);
    open();
    expect((await syncing).updated).toEqual(["tool@m"]);
    expect((await session).config.plugins["tool@fleet"]).toEqual({ enabled: true });

    // (2) 새 설치의 마지막 기록 쓰기가 한 번 실패해도 소유를 잃지 않고 다음 맞추기가 복구한다 — Codex·agy 모두.
    const agyHome = path.join(root, "agy", ".gemini");
    const agyHomes = createPluginHomes({
      managed: () => managed, listPluginHomes: async () => [], mcpServersOf: pluginMcpServers,
      agyConvert: async (from, tempHome) => { await fsp.cp(from, path.join(tempHome, ".gemini", "config", "plugins", "tool"), { recursive: true }); return { ok: true, output: "" }; },
    });
    const freshCodex = path.join(root, "codex2");
    for (const [run, home, file] of [
      [(h: string) => homes.syncPlugins("codex", h), freshCodex, path.join(freshCodex, "fleet-plugins.json")],
      [(h: string) => agyHomes.syncPlugins("antigravity", h), agyHome, path.join(root, "agy", "fleet-plugins.json")],
    ] as const) {
      const rename = fs.renameSync;
      let writes = 0;
      const spy = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        if (to === file && ++writes === 2) throw new Error("injected state write failure");
        return rename(from, to);
      });
      const failed = await run(home);
      spy.mockRestore();
      expect(failed.failed.some((row) => row.reason.includes("injected state write failure"))).toBe(true);
      expect(stateOf(file)["tool@m"]?.stale).toBe(true);
      const retried = await run(home);
      expect(retried.failed).toEqual([]);
      expect(retried.updated).toEqual(["tool@m"]);
      expect((await run(home)).changed).toBe(false);
    }
    expect((await homes.codexSessionPlugins(freshCodex, [source])).missing).toEqual([]);
    const agySession = await agyHomes.agySessionPlugins(agyHome, [source]);
    expect(agySession.missing).toEqual([]);
    await agySession.dispose();

    // (3) 마지막 플러그인을 지우다 설정 정리가 실패해도 지울 대상을 기록에 남겨 다음 맞추기가 설정·훅 신뢰까지 걷는다.
    managed = [];
    failWrites = 1;
    const failedRemoval = await homes.syncPlugins("codex", codexHome);
    expect(failedRemoval.failed[0]?.reason).toContain("injected write failure");
    expect(Object.keys(stateOf(stateFile))).toEqual(["removing:tool"]);
    expect(codex.config.plugins).toEqual({ "tool@fleet": { enabled: false } });
    const opens = codex.opened.length;
    expect((await homes.syncPlugins("codex", codexHome)).failed).toEqual([]);
    expect(codex.opened.length).toBe(opens + 1);
    expect(codex.config.plugins).toEqual({});
    expect((codex.config.hooks as { state: object }).state).toEqual({});
    expect(stateOf(stateFile)).toEqual({});
    expect((await homes.syncPlugins("codex", codexHome)).changed).toBe(false);
    expect(codex.opened.length).toBe(opens + 1);
  });

  it("drops a root Agent Plugins plugin.json so Codex reads the converted MCP servers", async () => {
    const root = await tempDir();
    const source = path.join(root, "commodore-plugins", "cache", "m", "design", "2.0.0");
    agentPluginsRootPlugin(source, "design");
    const home = path.join(root, "agent-runtime", "codex", "accounts", "a1");
    const codex = fakeCodex();
    const homes = createPluginHomes({ managed: () => [{ id: "design@m", name: "design", path: source }], listPluginHomes: async () => [{ provider: "codex", home }], mcpServersOf: pluginMcpServers, openCodexConfig: codex.open });

    const report = await homes.syncPlugins("codex", home);
    expect(report.failed).toEqual([]);
    expect(report.installed).toEqual(["design@m"]);
    const installed = path.join(home, "plugins", "cache", "fleet", "design", "local");
    // 루트 plugin.json 이 남으면 Codex 0.177 은 `.codex-plugin`의 mcpServers 를 버리고 Agent Plugins 형식으로 읽는다.
    expect(fs.existsSync(path.join(installed, "plugin.json"))).toBe(false);
    expect(fs.existsSync(path.join(installed, ".claude-plugin"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(installed, ".codex-plugin", "plugin.json"), "utf8"))).toEqual({ name: "design", version: "2.0.0", description: "root manifest", skills: "./skills/", mcpServers: "./.mcp.json" });
    expect(JSON.parse(fs.readFileSync(path.join(installed, ".mcp.json"), "utf8")).mcpServers).toEqual({ design: { url: "https://design.example.test/mcp", http_headers: { "X-Bundle": "b@2" } } });
    // 원본은 그대로 둔다.
    expect(fs.existsSync(path.join(source, "plugin.json"))).toBe(true);
  });

  it("reconverts a copy installed by an earlier Codex converter", async () => {
    const root = await tempDir();
    const source = path.join(root, "commodore-plugins", "cache", "m", "design", "2.0.0");
    agentPluginsRootPlugin(source, "design");
    const home = path.join(root, "agent-runtime", "codex", "accounts", "a1");
    const codex = fakeCodex();
    const homes = createPluginHomes({ managed: () => [{ id: "design@m", name: "design", path: source }], listPluginHomes: async () => [{ provider: "codex", home }], mcpServersOf: pluginMcpServers, openCodexConfig: codex.open });
    expect((await homes.syncPlugins("codex", home)).installed).toEqual(["design@m"]);
    const installed = path.join(home, "plugins", "cache", "fleet", "design", "local");
    const stateFile = path.join(home, "fleet-plugins.json");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { plugins: Record<string, { sourceHash: string; installedHash: string }> };
    const [converter, sourceTree] = state.plugins["design@m"]!.sourceHash.split(":");
    expect(converter).not.toBe("codex-1");

    // 이전 converter(codex-1)가 남긴 설치본 — 루트 plugin.json 이 함께 복사되어 있고 기록도 그때 값이다.
    fs.copyFileSync(path.join(source, "plugin.json"), path.join(installed, "plugin.json"));
    const oldInstalledHash = await treeHash(installed);
    const recordAs = (prefix: string) => {
      state.plugins["design@m"] = { ...state.plugins["design@m"]!, sourceHash: `${prefix}:${sourceTree}`, installedHash: oldInstalledHash };
      write(stateFile, JSON.stringify(state));
    };
    // 해시 규칙이 같은지 먼저 확인한다 — 현재 converter 로 기록하면 설치본을 그대로 믿는다.
    recordAs(converter!);
    expect((await homes.syncPlugins("codex", home)).changed).toBe(false);
    expect(fs.existsSync(path.join(installed, "plugin.json"))).toBe(true);

    recordAs("codex-1");
    const report = await homes.syncPlugins("codex", home);
    expect(report.failed).toEqual([]);
    expect(report.updated).toEqual(["design@m"]);
    expect(fs.existsSync(path.join(installed, "plugin.json"))).toBe(false);
    expect(JSON.parse(fs.readFileSync(stateFile, "utf8")).plugins["design@m"].sourceHash).toBe(`${converter}:${sourceTree}`);
    expect((await homes.syncPlugins("codex", home)).changed).toBe(false);
  });
});
