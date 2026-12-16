import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createPluginHomes, type CodexConfigPort, type ManagedPluginSource } from "../features/commodore/host/plugin-homes.js";
import { pluginMcpServers } from "../features/commodore/host/plugins.js";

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
});
