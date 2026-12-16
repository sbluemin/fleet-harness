import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createPluginHomes, type ManagedPluginSource } from "../features/commodore/host/plugin-homes.js";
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

/** Claude 형식 원본 — 스킬·훅·stdio/http MCP. */
function claudePlugin(dir: string, name: string, skillName: string, mcpName = "remote"): void {
  write(path.join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name, version: "1.0.0" }));
  write(path.join(dir, "skills", skillName, "SKILL.md"), `---\nname: ${skillName}\ndescription: ${name}\n---\n`);
  write(path.join(dir, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh" }] }] } }));
  write(path.join(dir, ".mcp.json"), JSON.stringify({
    mcpServers: {
      [mcpName]: { type: "http", url: `https://${mcpName}.example.test/mcp` },
    },
  }));
}

/** `plugin-homes`와 동일한 폴더 트리 해시 규칙 — 기존 Fleet 설치본 합성 fixture 생성용. */
async function treeHash(root: string): Promise<string> {
  const hash = createHash("sha256");
  const walk = async (dir: string, rel: string): Promise<void> => {
    const entries = (await fsp.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.name !== ".in_use" && entry.name !== ".DS_Store")
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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

/** 기존 Codex Fleet 변환 설치본 합성 fixture. */
async function seedCodexFleetInstall(home: string, name: string, source: string, skillName: string): Promise<{ dir: string; installedHash: string; sourceHash: string }> {
  const dir = path.join(home, "plugins", "cache", "fleet", name, "local");
  write(path.join(dir, ".codex-plugin", "plugin.json"), JSON.stringify({ name, version: "1.0.0", skills: "./skills/", hooks: "./hooks/hooks.json", mcpServers: "./.mcp.json" }));
  write(path.join(dir, "skills", skillName, "SKILL.md"), fs.readFileSync(path.join(source, "skills", skillName, "SKILL.md"), "utf8"));
  write(path.join(dir, "hooks", "hooks.json"), fs.readFileSync(path.join(source, "hooks", "hooks.json"), "utf8"));
  write(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { remote: { url: "https://remote.example.test/mcp" } } }));
  return { dir, installedHash: await treeHash(dir), sourceHash: `codex-2:${await treeHash(source)}` };
}

/** 기존 agy Fleet 변환 설치본 합성 fixture. */
async function seedAgyFleetInstall(home: string, name: string, pluginId: string, source: string, skillName: string, withMarker = true): Promise<{ dir: string; installedHash: string; sourceHash: string }> {
  const dir = path.join(home, "config", "plugins", name);
  write(path.join(dir, "plugin.json"), JSON.stringify({ name, version: "1.0.0" }));
  write(path.join(dir, "skills", skillName, "SKILL.md"), fs.readFileSync(path.join(source, "skills", skillName, "SKILL.md"), "utf8"));
  if (withMarker) write(path.join(dir, ".fleet-plugin-id"), pluginId);
  return { dir, installedHash: await treeHash(dir), sourceHash: `agy-1:${await treeHash(source)}` };
}

describe("plugin homes migration and rollback", () => {
  it("never installs or registers plugins into fresh Codex or agy homes", async () => {
    const root = await tempDir();
    const source = path.join(root, "commodore-plugins", "cache", "m", "tool", "1.0.0");
    claudePlugin(source, "tool", "skill-tool");
    const codexHome = path.join(root, "agent-runtime", "codex", "accounts", "a1");
    const agyHome = path.join(root, "agent-runtime", "antigravity", ".gemini");
    fs.mkdirSync(codexHome, { recursive: true });
    fs.mkdirSync(agyHome, { recursive: true });

    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: source }],
      listPluginHomes: async () => [
        { provider: "codex", home: codexHome },
        { provider: "antigravity", home: agyHome },
      ],
      mcpServersOf: pluginMcpServers,
    });

    const reports = await homes.prepareAll();
    expect(reports.map((r) => [r.provider, r.phase, r.changed])).toEqual([
      ["codex", "clean", false],
      ["antigravity", "clean", false],
    ]);
    expect(fs.readdirSync(codexHome)).toEqual([]);
    expect(fs.readdirSync(agyHome)).toEqual([]);
    expect(fs.existsSync(path.join(root, "agent-runtime", "antigravity", "fleet-plugins.json"))).toBe(false);
    expect(fs.existsSync(path.join(root, "agent-runtime", "antigravity", ".fleet-plugin-migration"))).toBe(false);
  });

  it("migrates only verified Fleet-owned Codex installs (including legacy source-verified records), preserves user/modified/unknown/login/Figma state, and reports duplicates", async () => {
    const root = await tempDir();
    const srcTool = path.join(root, "commodore-plugins", "cache", "m", "tool", "1.0.0");
    const srcLegacy = path.join(root, "commodore-plugins", "cache", "m", "legacy", "1.0.0");
    const srcEdited = path.join(root, "commodore-plugins", "cache", "m", "edited", "1.0.0");
    const srcOverlap = path.join(root, "commodore-plugins", "cache", "m", "overlap", "1.0.0");
    claudePlugin(srcTool, "tool", "tool-skill", "tool-mcp");
    claudePlugin(srcLegacy, "legacy", "legacy-skill", "legacy-mcp");
    claudePlugin(srcEdited, "edited", "edited-skill", "edited-mcp");
    claudePlugin(srcOverlap, "overlap", "shared-skill", "home-mcp");

    // Claude 홈 + Figma 인증(합성 fixture) — 이전·커밋·복원 내내 절대 건드리지 않아야 한다.
    const claudeHome = path.join(root, "agent-runtime", "claude", "accounts", "c1");
    const claudeCreds = path.join(claudeHome, ".credentials.json");
    write(claudeCreds, JSON.stringify({ mcpOAuth: { "figma|abc": { accessToken: "figma-synthetic-token" } } }));

    const codexHome = path.join(root, "agent-runtime", "codex", "accounts", "a1");
    const authFile = path.join(codexHome, "auth.json");
    write(authFile, JSON.stringify({ tokens: { access_token: "codex-login-synthetic" } }));

    const toolSeed = await seedCodexFleetInstall(codexHome, "tool", srcTool, "tool-skill");
    const legacySeed = await seedCodexFleetInstall(codexHome, "legacy", srcLegacy, "legacy-skill");
    // 원본에도 대응하는 파일이 있는 경우에만 해시 없는 기존 변환본을 검증할 수 있다.
    write(path.join(srcLegacy, ".codex-plugin/plugin.json"), fs.readFileSync(path.join(legacySeed.dir, ".codex-plugin/plugin.json"), "utf8"));
    write(path.join(legacySeed.dir, ".mcp.json"), fs.readFileSync(path.join(srcLegacy, ".mcp.json"), "utf8"));
    const editedSeed = await seedCodexFleetInstall(codexHome, "edited", srcEdited, "edited-skill");
    // 사용자가 Fleet 설치본을 수정한 경우 — 해시 불일치 → 보존 대상.
    write(path.join(editedSeed.dir, "skills", "edited-skill", "SKILL.md"), "---\nname: edited-skill\ndescription: user-edited\n---\n");
    // `installedHash`가 비어 있고 원본 경로도 없는 불확실 항목 → 보존 대상.
    const uncertainDir = path.join(codexHome, "plugins", "cache", "fleet", "uncertain", "local");
    write(path.join(uncertainDir, ".codex-plugin", "plugin.json"), JSON.stringify({ name: "uncertain" }));
    write(path.join(uncertainDir, "skills", "u", "SKILL.md"), "---\nname: u\n---\n");
    // `fleet-plugins.json`에 없는 `@fleet` 폴더 → 소유 불명 → 보존 대상.
    const mysteryDir = path.join(codexHome, "plugins", "cache", "fleet", "mystery", "local");
    write(path.join(mysteryDir, ".codex-plugin", "plugin.json"), JSON.stringify({ name: "mystery" }));
    // 사용자 마켓플레이스 설치분(겹치는 스킬 `shared-skill` 포함).
    const userPluginDir = path.join(codexHome, "plugins", "cache", "user-mkt", "user-own", "1.0.0");
    write(path.join(userPluginDir, "skills", "shared-skill", "SKILL.md"), "---\nname: shared-skill\n---\n");
    // 과거 스테이징 잔여물.
    write(path.join(codexHome, "plugins", ".fleet-staging", "leftover.txt"), "tmp");

    write(path.join(codexHome, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: {
        "tool@m": { name: "tool", source: srcTool, sourceHash: toolSeed.sourceHash, installedHash: toolSeed.installedHash },
        // 과거 기록 형태: installedHash 없음, source + sourceHash 로 무수정 확인 가능.
        "legacy@m": { name: "legacy", source: srcLegacy, sourceHash: `codex-2:${await treeHash(srcLegacy)}`, installedHash: "" },
        "edited@m": { name: "edited", source: srcEdited, sourceHash: editedSeed.sourceHash, installedHash: editedSeed.installedHash },
        "uncertain@m": { name: "uncertain", source: path.join(root, "missing-source"), sourceHash: "", installedHash: "" },
        "removing:gone": { name: "gone", source: path.join(root, "old-gone"), sourceHash: "", installedHash: "", stale: true },
      },
    }, null, 2));

    const initialToml = [
      "# user comment",
      'model = "gpt-5"',
      "",
      "[mcp_servers.home-mcp]",
      'url = "https://user-home-mcp.example.test/mcp"',
      "",
      '[plugins."user-own@user-mkt"]',
      "enabled = true",
      "",
      '[plugins."tool@fleet"]',
      "enabled = true",
      "",
      '[hooks.state."tool@fleet:hooks/hooks.json:session_start:0:0"]',
      'trusted_hash = "sha256:tool"',
      "",
      '[plugins."legacy@fleet"]',
      "enabled = true",
      "",
      '[plugins."edited@fleet"]',
      "enabled = true",
      "",
      '[plugins."uncertain@fleet"]',
      "enabled = true",
      "",
      '[plugins."mystery@fleet"]',
      "enabled = true",
      "",
      '[plugins."gone@fleet"]',
      "enabled = false",
      "",
    ].join("\n");
    write(path.join(codexHome, "config.toml"), initialToml);

    const managed: ManagedPluginSource[] = [
      { id: "tool@m", name: "tool", path: srcTool },
      { id: "legacy@m", name: "legacy", path: srcLegacy },
      { id: "edited@m", name: "edited", path: srcEdited },
      { id: "overlap@m", name: "overlap", path: srcOverlap },
    ];
    const homes = createPluginHomes({
      managed: () => managed,
      listPluginHomes: async () => [{ provider: "codex", home: codexHome }],
      mcpServersOf: pluginMcpServers,
    });

    // 1단계: 백업 + 비활성화.
    const prepared = await homes.prepareHome("codex", codexHome);
    expect(prepared.phase).toBe("prepared");
    expect(prepared.changed).toBe(true);
    expect(prepared.leaseId).toBeTruthy();
    expect([...prepared.deactivated].sort()).toEqual(["legacy@m", "removing:gone", "tool@m"]);
    expect(prepared.preserved).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "edited@m", name: "edited", reason: "modified" }),
      expect.objectContaining({ id: "uncertain@m", name: "uncertain", reason: "unknown" }),
      expect.objectContaining({ name: "mystery", reason: "unknown" }),
      expect.objectContaining({ id: "user-own@user-mkt", name: "user-own", reason: "user" }),
    ]));
    // 비활성화된 tool·legacy 는 중복이 아니고, 활성 보존본(edited)과 사용자 스킬/MCP(overlap)만 중복 보고 + 주입 제외 id 제공.
    expect(prepared.duplicates.some((d) => d.fleetPluginId === "tool@m")).toBe(false);
    expect(prepared.duplicates.some((d) => d.fleetPluginId === "legacy@m")).toBe(false);
    expect(prepared.duplicates).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "plugin", name: "edited", fleetPluginId: "edited@m", homeSource: "modified" }),
      expect.objectContaining({ kind: "skill", name: "shared-skill", fleetPluginId: "overlap@m", homeSource: "user" }),
      expect.objectContaining({ kind: "mcp", name: "home-mcp", fleetPluginId: "overlap@m", homeSource: "user" }),
    ]));
    expect(prepared.excludePluginIds).toEqual(["edited@m", "overlap@m"]);

    // 1단계 뒤에도 파일은 아직 남아 있고, config.toml 은 verified 항목만 enabled = false 로 바뀐다.
    expect(fs.existsSync(toolSeed.dir)).toBe(true);
    const midToml = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
    expect(midToml).toContain("# user comment");
    expect(midToml).toMatch(/\[plugins\."tool@fleet"\]\nenabled = false/);
    expect(midToml).toMatch(/\[plugins\."legacy@fleet"\]\nenabled = false/);
    expect(midToml).toMatch(/\[plugins\."edited@fleet"\]\nenabled = true/);
    expect(midToml).toMatch(/\[plugins\."uncertain@fleet"\]\nenabled = true/);
    expect(midToml).toMatch(/\[plugins\."mystery@fleet"\]\nenabled = true/);
    expect(midToml).toMatch(/\[plugins\."user-own@user-mkt"\]\nenabled = true/);

    // prepare 와 commit 사이에 사용자가 legacy 설치본을 고치면 commit 이 삭제 대신 보존해야 한다.
    write(path.join(legacySeed.dir, "skills", "legacy-skill", "SKILL.md"), "user edited before commit");

    // 2A단계: 주입 성공 후 잔여 설치분 제거.
    const committed = await homes.commitHome("codex", codexHome, { leaseId: prepared.leaseId });
    expect(committed.phase).toBe("committed");
    expect(committed.changed).toBe(true);
    expect(committed.removed).toEqual(["tool@m"]);
    expect(fs.existsSync(path.join(codexHome, "plugins", "cache", "fleet", "tool"))).toBe(false);
    expect(fs.existsSync(path.join(codexHome, "plugins", ".fleet-staging"))).toBe(false);
    expect(fs.existsSync(path.join(codexHome, ".fleet-plugin-migration", "backup"))).toBe(false);
    // commit 직전 수정된 legacy 는 보존되고 원래 enabled = true 등록도 유지된다.
    expect(fs.readFileSync(path.join(legacySeed.dir, "skills", "legacy-skill", "SKILL.md"), "utf8")).toBe("user edited before commit");
    const finalToml = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
    expect(finalToml).not.toContain('tool@fleet');
    expect(finalToml).not.toContain('gone@fleet');
    expect(finalToml).toMatch(/\[plugins\."legacy@fleet"\]\nenabled = true/);
    expect(finalToml).toMatch(/\[plugins\."edited@fleet"\]\nenabled = true/);
    expect(finalToml).toMatch(/\[plugins\."uncertain@fleet"\]\nenabled = true/);
    expect(finalToml).toMatch(/\[plugins\."mystery@fleet"\]\nenabled = true/);
    expect(finalToml).toMatch(/\[plugins\."user-own@user-mkt"\]\nenabled = true/);
    expect(finalToml).toContain("# user comment");

    // 로그인·Figma 인증·사용자 설치분은 바이트 단위로 그대로.
    expect(JSON.parse(fs.readFileSync(authFile, "utf8"))).toEqual({ tokens: { access_token: "codex-login-synthetic" } });
    expect(JSON.parse(fs.readFileSync(claudeCreds, "utf8"))).toEqual({ mcpOAuth: { "figma|abc": { accessToken: "figma-synthetic-token" } } });
    expect(fs.existsSync(userPluginDir)).toBe(true);

    // 완료 후 재실행은 멱등(no-op).
    const repeatPrepare = await homes.prepareHome("codex", codexHome);
    expect(repeatPrepare.phase).toBe("clean");
    expect(repeatPrepare.changed).toBe(false);
    const repeatCommit = await homes.commitHome("codex", codexHome);
    expect(repeatCommit.phase).toBe("committed");
    expect(repeatCommit.changed).toBe(false);
  });

  it("keeps unverified converter output when the old install has no installed hash", async () => {
    const root = await tempDir();
    const src = path.join(root, "src");
    const home = path.join(root, "codex");
    claudePlugin(src, "tool", "s");
    const seed = await seedCodexFleetInstall(home, "tool", src, "s");
    write(path.join(src, ".codex-plugin/plugin.json"), fs.readFileSync(path.join(seed.dir, ".codex-plugin/plugin.json"), "utf8"));
    const file = path.join(seed.dir, ".mcp.json");
    const custom = JSON.stringify({ mcpServers: { mine: { command: "my-tool" } } });
    write(file, custom);
    write(path.join(home, "fleet-plugins.json"), JSON.stringify({
      version: 1, plugins: { "tool@m": { name: "tool", source: src, sourceHash: `codex-2:${await treeHash(src)}`, installedHash: "" } },
    }));
    write(path.join(home, "config.toml"), '[plugins."tool@fleet"]\nenabled = true\n');
    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: src }],
      listPluginHomes: async () => [],
      mcpServersOf: pluginMcpServers,
    });
    const prep = await homes.prepareHome("codex", home);
    const commit = await homes.commitHome("codex", home, { leaseId: prep.leaseId });
    expect(commit.removed).toEqual([]);
    expect(prep.excludePluginIds).toEqual(["tool@m"]);
    expect(fs.readFileSync(file, "utf8")).toBe(custom);
  });

  it("handles agy pre-marker and marked Fleet installs, preserves user/modified/orphan items, rolls back without clobbering user config edits, then commits", async () => {
    const root = await tempDir();
    const srcOld = path.join(root, "commodore-plugins", "cache", "m", "old", "1.0.0");
    const srcTool = path.join(root, "commodore-plugins", "cache", "m", "tool", "1.0.0");
    const srcEdited = path.join(root, "commodore-plugins", "cache", "m", "edited", "1.0.0");
    claudePlugin(srcOld, "old", "old-skill", "old-mcp");
    claudePlugin(srcTool, "tool", "tool-skill", "tool-mcp");
    claudePlugin(srcEdited, "edited", "edited-skill", "edited-mcp");

    const agyRoot = path.join(root, "agent-runtime", "antigravity");
    const agyHome = path.join(agyRoot, ".gemini");
    // 설치 해시가 없는 변환본의 루트 hooks.json은 원본에서 확인할 수 없으므로 표식이 있어도 보존한다.
    const srcLegacy = path.join(root, "src-legacy");
    claudePlugin(srcLegacy, "legacy", "legacy-skill");
    const legacy = await seedAgyFleetInstall(agyHome, "legacy", "legacy@m", srcLegacy, "legacy-skill");
    const legacyHook = path.join(legacy.dir, "hooks.json");
    write(legacyHook, '{"user":true}');
    // 이전 버전(.fleet-plugin-id 없음, installedHash 있음) + 현재 버전(.fleet-plugin-id + installedHash).
    const oldSeed = await seedAgyFleetInstall(agyHome, "old", "old@m", srcOld, "old-skill", false);
    const toolSeed = await seedAgyFleetInstall(agyHome, "tool", "tool@m", srcTool, "tool-skill", true);
    const editedSeed = await seedAgyFleetInstall(agyHome, "edited", "edited@m", srcEdited, "edited-skill", true);
    write(path.join(editedSeed.dir, "skills", "edited-skill", "SKILL.md"), "user customized");
    // 기록 없는 표식 폴더(소유 불명) + 사용자 플러그인(tool-skill 과 겹치는 스킬).
    write(path.join(agyHome, "config", "plugins", "orphan", ".fleet-plugin-id"), "orphan@m");
    write(path.join(agyHome, "config", "plugins", "mine", "plugin.json"), JSON.stringify({ name: "mine" }));
    write(path.join(agyHome, "config", "plugins", "mine", "skills", "tool-skill", "SKILL.md"), "---\nname: tool-skill\n---\n");

    write(path.join(agyRoot, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: {
        "old@m": { name: "old", source: srcOld, sourceHash: oldSeed.sourceHash, installedHash: oldSeed.installedHash },
        "legacy@m": { name: "legacy", source: srcLegacy, sourceHash: legacy.sourceHash, installedHash: "" },
        "tool@m": { name: "tool", source: srcTool, sourceHash: toolSeed.sourceHash, installedHash: toolSeed.installedHash },
        "edited@m": { name: "edited", source: srcEdited, sourceHash: editedSeed.sourceHash, installedHash: editedSeed.installedHash },
      },
    }, null, 2));
    write(path.join(agyHome, "config", "config.json"), JSON.stringify({
      keep: 1,
      plugins: {
        old: { enabled: true },
        tool: { enabled: true },
        edited: { enabled: true },
        orphan: { enabled: true },
        mine: { enabled: true },
      },
    }, null, 2));

    const homes = createPluginHomes({
      managed: () => [
        { id: "old@m", name: "old", path: srcOld },
        { id: "tool@m", name: "tool", path: srcTool },
        { id: "edited@m", name: "edited", path: srcEdited },
      ],
      listPluginHomes: async () => [{ provider: "antigravity", home: agyHome }],
      mcpServersOf: pluginMcpServers,
    });

    const prepared = await homes.prepareHome("antigravity", agyHome);
    expect(prepared.phase).toBe("prepared");
    expect([...prepared.deactivated].sort()).toEqual(["old@m", "tool@m"]);
    expect(prepared.preserved).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "edited@m", name: "edited", reason: "modified" }),
      expect.objectContaining({ name: "orphan", reason: "unknown" }),
      expect.objectContaining({ name: "mine", reason: "user" }),
    ]));
    expect(prepared.excludePluginIds).toEqual(["edited@m", "tool@m"]);
    const afterPrepare = JSON.parse(fs.readFileSync(path.join(agyHome, "config", "config.json"), "utf8"));
    expect(afterPrepare.plugins).toEqual({
      old: { enabled: false },
      tool: { enabled: false },
      edited: { enabled: true },
      orphan: { enabled: true },
      mine: { enabled: true },
    });

    // 준비 중 사용자가 무관한 설정 키를 추가한 뒤 주입 실패로 복원해도 그 편집이 보존된다.
    write(path.join(agyHome, "config", "config.json"), JSON.stringify({ ...afterPrepare, userAdded: "stay" }, null, 2));
    const rolled = await homes.rollbackHome("antigravity", agyHome, { leaseId: prepared.leaseId });
    expect(rolled.phase).toBe("rolled_back");
    expect([...rolled.restored].sort()).toEqual(["old@m", "tool@m"]);
    const afterRollback = JSON.parse(fs.readFileSync(path.join(agyHome, "config", "config.json"), "utf8"));
    expect(afterRollback).toEqual({
      keep: 1,
      userAdded: "stay",
      plugins: {
        old: { enabled: true },
        tool: { enabled: true },
        edited: { enabled: true },
        orphan: { enabled: true },
        mine: { enabled: true },
      },
    });

    // 다시 준비 후 주입 성공 커밋 — Fleet 소유분만 지우고 나머지는 보존.
    const preparedAgain = await homes.prepareHome("antigravity", agyHome);
    const committed = await homes.commitHome("antigravity", agyHome, { leaseId: preparedAgain.leaseId });
    expect(committed.phase).toBe("committed");
    expect([...committed.removed].sort()).toEqual(["old@m", "tool@m"]);
    expect(fs.readFileSync(legacyHook, "utf8")).toBe('{"user":true}');
    expect(fs.existsSync(oldSeed.dir)).toBe(false);
    expect(fs.existsSync(toolSeed.dir)).toBe(false);
    expect(fs.existsSync(editedSeed.dir)).toBe(true);
    expect(fs.existsSync(path.join(agyHome, "config", "plugins", "orphan"))).toBe(true);
    expect(fs.existsSync(path.join(agyHome, "config", "plugins", "mine"))).toBe(true);
    const afterCommit = JSON.parse(fs.readFileSync(path.join(agyHome, "config", "config.json"), "utf8"));
    expect(afterCommit).toEqual({
      keep: 1,
      userAdded: "stay",
      plugins: {
        edited: { enabled: true },
        orphan: { enabled: true },
        mine: { enabled: true },
      },
    });
  });

  it("recovers cleanly from interruptions during backing_up, deactivating, committing, and rolling_back", async () => {
    const root = await tempDir();
    const srcA = path.join(root, "src", "alpha");
    const srcB = path.join(root, "src", "beta");
    claudePlugin(srcA, "alpha", "alpha-skill");
    claudePlugin(srcB, "beta", "beta-skill");
    const codexHome = path.join(root, "codex");
    const seedA = await seedCodexFleetInstall(codexHome, "alpha", srcA, "alpha-skill");
    const seedB = await seedCodexFleetInstall(codexHome, "beta", srcB, "beta-skill");
    write(path.join(codexHome, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: {
        "alpha@m": { name: "alpha", source: srcA, sourceHash: seedA.sourceHash, installedHash: seedA.installedHash },
        "beta@m": { name: "beta", source: srcB, sourceHash: seedB.sourceHash, installedHash: seedB.installedHash },
      },
    }, null, 2));
    write(path.join(codexHome, "config.toml"), [
      'model = "gpt-5"',
      "",
      '[plugins."alpha@fleet"]',
      "enabled = true",
      "",
      '[plugins."beta@fleet"]',
      "enabled = true",
      "",
    ].join("\n"));

    const homes = createPluginHomes({
      managed: () => [{ id: "alpha@m", name: "alpha", path: srcA }, { id: "beta@m", name: "beta", path: srcB }],
      listPluginHomes: async () => [{ provider: "codex", home: codexHome }],
      mcpServersOf: pluginMcpServers,
    });
    const journalFile = path.join(codexHome, ".fleet-plugin-migration", "journal.json");

    // (1) backing_up 중단 → 본인 표식이 있는 부분 백업만 정리하고 재실행 시 깨끗이 백업·비활성화.
    const partialId = "11111111-1111-4111-8111-111111111111";
    const partialBackupDir = path.join(codexHome, ".fleet-plugin-migration", "backups", partialId);
    write(path.join(partialBackupDir, ".fleet-migration-backup.json"), JSON.stringify({ version: 1, migrationId: partialId, provider: "codex", createdAt: new Date().toISOString() }));
    write(journalFile, JSON.stringify({ version: 1, migrationId: partialId, provider: "codex", status: "backing_up", items: [], hadStateFile: true, hadConfigFile: true, updatedAt: new Date().toISOString() }));
    const prep1 = await homes.prepareHome("codex", codexHome);
    expect(prep1.phase).toBe("prepared");
    expect(fs.existsSync(partialBackupDir)).toBe(false);
    expect([...prep1.deactivated].sort()).toEqual(["alpha@m", "beta@m"]);

    // (2) deactivating 중단 시뮬레이션 → 기존 백업을 덮어쓰지 않고 비활성화 마무리, 이후 복원도 원래 enabled=true 회복.
    const rawJournal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as Record<string, unknown>;
    write(journalFile, JSON.stringify({ ...rawJournal, status: "deactivating" }));
    const prep2 = await homes.prepareHome("codex", codexHome);
    expect(prep2.phase).toBe("prepared");

    // (3) committing 도중 alpha 폴더만 지워진 채 중단 + 사용자가 무관한 설정 추가 → rollback 이 삭제된 alpha 까지 복원!
    const j2 = JSON.parse(fs.readFileSync(journalFile, "utf8")) as Record<string, unknown>;
    write(journalFile, JSON.stringify({ ...j2, status: "committing" }));
    await fsp.rm(path.join(codexHome, "plugins", "cache", "fleet", "alpha"), { recursive: true, force: true });
    write(path.join(codexHome, "config.toml"), `sandbox = "read-only"\n${fs.readFileSync(path.join(codexHome, "config.toml"), "utf8")}\n[user_section]\nkeep = true\n`);
    const rolled = await homes.rollbackHome("codex", codexHome, { force: true });
    expect(rolled.phase).toBe("rolled_back");
    expect([...rolled.restored].sort()).toEqual(["alpha@m", "beta@m"]);
    expect(await treeHash(seedA.dir)).toBe(seedA.installedHash);
    expect(await treeHash(seedB.dir)).toBe(seedB.installedHash);
    const restoredToml = fs.readFileSync(path.join(codexHome, "config.toml"), "utf8");
    expect(restoredToml).toContain('sandbox = "read-only"');
    expect(restoredToml).toContain('[user_section]\nkeep = true');
    expect(restoredToml).toMatch(/\[plugins\."alpha@fleet"\]\nenabled = true/);
    expect(restoredToml).toMatch(/\[plugins\."beta@fleet"\]\nenabled = true/);

    // (4) rolling_back 중단 후 prepareHome 재실행 → 복원 마무리 후 정상 재준비 → commit 완료.
    const prep3 = await homes.prepareHome("codex", codexHome);
    const j3 = JSON.parse(fs.readFileSync(journalFile, "utf8")) as Record<string, unknown>;
    write(journalFile, JSON.stringify({ ...j3, status: "rolling_back" }));
    await fsp.rm(path.join(codexHome, "plugins", "cache", "fleet", "beta"), { recursive: true, force: true });
    // 복원 중 사용자가 alpha를 수정했다. 없어진 beta만 백업으로 복구한다.
    const edited = path.join(seedA.dir, "skills", "alpha-skill", "SKILL.md");
    write(edited, "user changed during recovery");
    const prep4 = await homes.prepareHome("codex", codexHome);
    expect(fs.readFileSync(edited, "utf8")).toBe("user changed during recovery");
    expect(prep4.excludePluginIds).toContain("alpha@m");
    expect(prep4.phase).toBe("prepared");
    expect(await treeHash(seedB.dir)).toBe(seedB.installedHash);
    const done = await homes.commitHome("codex", codexHome, { leaseId: prep4.leaseId });
    expect(done.phase).toBe("committed");
    expect(done.removed).toEqual(["beta@m"]);
    expect(fs.readFileSync(edited, "utf8")).toBe("user changed during recovery");
    expect(fs.existsSync(seedB.dir)).toBe(false);
    expect(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8")).toContain("enabled = true");
    expect(prep3.leaseId).toBeTruthy();
  });

  it("coordinates concurrent sessions sharing the same home without clobbering each other's prepare/commit/rollback", async () => {
    const root = await tempDir();
    const src = path.join(root, "src", "tool");
    claudePlugin(src, "tool", "s");
    const codexHome = path.join(root, "codex");
    const seed = await seedCodexFleetInstall(codexHome, "tool", src, "s");
    write(path.join(codexHome, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "tool@m": { name: "tool", source: src, sourceHash: seed.sourceHash, installedHash: seed.installedHash } },
    }));
    write(path.join(codexHome, "config.toml"), '[plugins."tool@fleet"]\nenabled = true\n');

    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: src }],
      listPluginHomes: async () => [{ provider: "codex", home: codexHome }],
      mcpServersOf: pluginMcpServers,
    });

    // 시나리오 1: 세션 없는 준비 작업이 먼저 돌아도 고아 lease 를 남기지 않는다.
    const warmed = await homes.prepareHome("codex", codexHome, { acquireLease: false });
    expect(warmed.phase).toBe("prepared");
    expect(warmed.leaseId).toBeUndefined();

    // 세션 A·B 동시 준비 → A 실패(복원 보류) → B 성공(커밋).
    const [a1, b1] = await Promise.all([
      homes.prepareHome("codex", codexHome),
      homes.prepareHome("codex", codexHome),
    ]);
    expect(a1.phase).toBe("prepared");
    expect(b1.phase).toBe("prepared");
    expect(a1.leaseId).not.toBe(b1.leaseId);

    const aFail = await homes.rollbackHome("codex", codexHome, { leaseId: a1.leaseId });
    expect(aFail.phase).toBe("prepared");
    expect(aFail.changed).toBe(false);
    expect(aFail.warnings[0]).toContain("deferred");
    expect(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8")).toMatch(/enabled = false/);

    const bCommit = await homes.commitHome("codex", codexHome, { leaseId: b1.leaseId });
    expect(bCommit.phase).toBe("committed");
    expect(bCommit.removed).toEqual(["tool@m"]);
    expect(fs.existsSync(seed.dir)).toBe(false);
    expect(fs.existsSync(path.join(codexHome, "fleet-plugins.json"))).toBe(false);

    // 이미 커밋된 뒤 뒤늦게 들어온 복원 요청은 커밋을 되돌리지 않는다.
    const lateRollback = await homes.rollbackHome("codex", codexHome, { leaseId: a1.leaseId });
    expect(lateRollback.phase).toBe("committed");
    expect(lateRollback.changed).toBe(false);

    // 시나리오 2: 준비 작업 뒤 세션 하나가 실패하면 고아 lease 에 막히지 않고 즉시 복원된다.
    const codexHome2 = path.join(root, "codex2");
    const seed2 = await seedCodexFleetInstall(codexHome2, "tool", src, "s");
    write(path.join(codexHome2, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "tool@m": { name: "tool", source: src, sourceHash: seed2.sourceHash, installedHash: seed2.installedHash } },
    }));
    write(path.join(codexHome2, "config.toml"), '[plugins."tool@fleet"]\nenabled = true\n');

    await homes.prepareHome("codex", codexHome2, { acquireLease: false });
    const [a2, b2] = await Promise.all([
      homes.prepareHome("codex", codexHome2),
      homes.prepareHome("codex", codexHome2),
    ]);
    const rA = await homes.rollbackHome("codex", codexHome2, { leaseId: a2.leaseId });
    expect(rA.phase).toBe("prepared");
    const rB = await homes.rollbackHome("codex", codexHome2, { leaseId: b2.leaseId });
    expect(rB.phase).toBe("rolled_back");
    expect(rB.restored).toEqual(["tool@m"]);
    expect(fs.readFileSync(path.join(codexHome2, "config.toml"), "utf8")).toMatch(/enabled = true/);
  });

  it("preserves pre-existing user migration folders, user-reenabled entries, and fails closed on corrupt or multiline TOML", async () => {
    const root = await tempDir();
    const src = path.join(root, "src", "tool");
    claudePlugin(src, "tool", "s");
    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: src }],
      listPluginHomes: async () => [],
      mcpServersOf: pluginMcpServers,
    });

    // (1) 사용자가 이미 만든 `.fleet-plugin-migration` 폴더(저널 없음)는 절대 삭제하지 않고 중단한다.
    const homeWithUserDir = path.join(root, "codex-user-mig");
    const seed1 = await seedCodexFleetInstall(homeWithUserDir, "tool", src, "s");
    write(path.join(homeWithUserDir, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "tool@m": { name: "tool", source: src, sourceHash: seed1.sourceHash, installedHash: seed1.installedHash } },
    }));
    write(path.join(homeWithUserDir, ".fleet-plugin-migration", "user-file.txt"), "keep-me");
    const blocked = await homes.prepareHome("codex", homeWithUserDir);
    expect(blocked.phase).toBe("failed");
    expect(fs.readFileSync(path.join(homeWithUserDir, ".fleet-plugin-migration", "user-file.txt"), "utf8")).toBe("keep-me");

    // (2) 손상된 TOML(닫히지 않은 다중행 문자열)은 절대 덮어쓰지 않고 중단한다.
    const homeCorruptToml = path.join(root, "codex-corrupt-toml");
    const seed2 = await seedCodexFleetInstall(homeCorruptToml, "tool", src, "s");
    write(path.join(homeCorruptToml, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "tool@m": { name: "tool", source: src, sourceHash: seed2.sourceHash, installedHash: seed2.installedHash } },
    }));
    const brokenToml = 'note = """\nunclosed multiline\n[plugins."tool@fleet"]\nenabled = true\n';
    write(path.join(homeCorruptToml, "config.toml"), brokenToml);
    const failedToml = await homes.prepareHome("codex", homeCorruptToml);
    expect(failedToml.phase).toBe("failed");
    expect(failedToml.failed[0]?.reason).toContain("unclosed multiline string");
    expect(fs.readFileSync(path.join(homeCorruptToml, "config.toml"), "utf8")).toBe(brokenToml);

    // (3) 정상 다중행 문자열 안의 가짜 `[plugins."tool@fleet"]`는 건드리지 않고, 진짜 섹션만 비활성화한다.
    //     또한 prepare 와 commit 사이에 사용자가 직접 `enabled = true`로 다시 켠 항목은 보존한다.
    const homeMultiline = path.join(root, "codex-multiline");
    const seed3 = await seedCodexFleetInstall(homeMultiline, "tool", src, "s");
    write(path.join(homeMultiline, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "tool@m": { name: "tool", source: src, sourceHash: seed3.sourceHash, installedHash: seed3.installedHash } },
    }));
    const validMultilineToml = [
      'prompt = """',
      '[plugins."tool@fleet"]',
      "enabled = true",
      '"""',
      "",
      '[plugins."tool@fleet"]',
      "enabled = true",
      "",
    ].join("\n");
    write(path.join(homeMultiline, "config.toml"), validMultilineToml);
    const prep = await homes.prepareHome("codex", homeMultiline);
    expect(prep.phase).toBe("prepared");
    const afterPrep = fs.readFileSync(path.join(homeMultiline, "config.toml"), "utf8");
    expect(afterPrep).toContain('prompt = """\n[plugins."tool@fleet"]\nenabled = true\n"""');
    expect(afterPrep).toMatch(/"""\n\n\[plugins\."tool@fleet"\]\nenabled = false/);

    // 사용자가 prepare 후 직접 다시 켠 경우 → commit 이 삭제하지 않고 보존한다.
    write(path.join(homeMultiline, "config.toml"), afterPrep.replace(/enabled = false/, "enabled = true"));
    // 형제 세션 준비도 사용자가 다시 켠 항목을 비활성화하지 않고 주입 대상에서 뺀다.
    const sibling = await homes.prepareHome("codex", homeMultiline);
    expect(sibling.excludePluginIds).toEqual(["tool@m"]);
    const committed = await homes.commitHome("codex", homeMultiline, { leaseId: prep.leaseId });
    expect(committed.phase).toBe("committed");
    expect(committed.removed).toEqual([]);
    expect(committed.preserved).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "tool@m", name: "tool", reason: "modified" }),
    ]));
    expect(fs.existsSync(seed3.dir)).toBe(true);
    await homes.commitHome("codex", homeMultiline, { leaseId: sibling.leaseId });
    const next = await homes.prepareHome("codex", homeMultiline);
    expect(next.excludePluginIds).toEqual(["tool@m"]);
    expect(next.deactivated).toEqual([]);
  });

  it("keeps re-enabled and edited registrations after both sessions roll back", async () => {
    const root = await tempDir();
    const src = path.join(root, "src");
    claudePlugin(src, "tool", "s");
    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: src }],
      listPluginHomes: async () => [],
      mcpServersOf: pluginMcpServers,
    });
    const home = path.join(root, "codex-inline");
    const seed = await seedCodexFleetInstall(home, "tool", src, "s");
    const other = await seedCodexFleetInstall(home, "other", src, "s");
    write(path.join(home, "fleet-plugins.json"), JSON.stringify({
      version: 1, plugins: {
        "tool@m": { name: "tool", source: src, installedHash: seed.installedHash },
        "other@m": { name: "other", source: src, installedHash: other.installedHash },
      },
    }));
    const config = path.join(home, "config.toml");
    const enabled = '[plugins]\n"tool@fleet" = { enabled = true }\n';
    write(config, enabled + '"other@fleet" = { enabled = true }\n');
    const a = await homes.prepareHome("codex", home);
    expect(fs.readFileSync(config, "utf8")).not.toContain("enabled = true");
    const changed = enabled + '"other@fleet" = { enabled = false, user_setting = "keep" }\n';
    write(config, changed);
    const b = await homes.prepareHome("codex", home);
    expect(b.excludePluginIds).toEqual(["tool@m"]);
    expect((await homes.rollbackHome("codex", home, { leaseId: a.leaseId })).phase).toBe("prepared");
    expect((await homes.rollbackHome("codex", home, { leaseId: b.leaseId })).phase).toBe("rolled_back");
    expect(fs.readFileSync(config, "utf8")).toBe(changed);
    expect((await homes.prepareHome("codex", home)).deactivated).toEqual([]);
    expect(fs.existsSync(seed.dir)).toBe(true);
    expect(fs.existsSync(other.dir)).toBe(true);
  });

  it("refuses symlinks, ignores forged paths, preserves corrupt configs, and handles live vs dead process locks", async () => {
    const root = await tempDir();
    const src = path.join(root, "src", "tool");
    claudePlugin(src, "tool", "s");
    const outside = path.join(root, "outside");
    write(path.join(outside, "keep.txt"), "keep");

    const homes = createPluginHomes({
      managed: () => [{ id: "tool@m", name: "tool", path: src }],
      listPluginHomes: async () => [],
      mcpServersOf: pluginMcpServers,
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    // Codex: 심볼릭 링크 차단 + 위조된 `../../outside` 경로 무시.
    const codexHome = path.join(root, "codex");
    write(path.join(codexHome, "fleet-plugins.json"), JSON.stringify({
      version: 1,
      plugins: { "x@m": { name: "../../outside", source: "/s", sourceHash: "h", installedHash: "h" } },
    }));
    const forged = await homes.prepareHome("codex", codexHome);
    expect(forged.phase).toBe("clean");
    expect(fs.existsSync(path.join(outside, "keep.txt"))).toBe(true);

    fs.mkdirSync(path.join(codexHome, "plugins", "cache"), { recursive: true });
    fs.symlinkSync(outside, path.join(codexHome, "plugins", "cache", "fleet"));
    const linked = await homes.prepareHome("codex", codexHome);
    expect(linked.phase).toBe("failed");
    expect(linked.failed[0]?.reason).toContain("symbolic link");
    expect(fs.readdirSync(outside)).toEqual(["keep.txt"]);

    // agy: 깨진 config.json 은 절대 덮지 않는다.
    const agyHome = path.join(root, "agy", ".gemini");
    write(path.join(agyHome, "config", "config.json"), "{ not json");
    const brokenAgy = await homes.prepareHome("antigravity", agyHome);
    expect(brokenAgy.phase).toBe("failed");
    expect(fs.readFileSync(path.join(agyHome, "config", "config.json"), "utf8")).toBe("{ not json");

    // 살아 있는 다른 프로세스의 잠금은 막히지 않고 busy 로 건너뛰고, 죽은 pid 잠금은 즉시 회수한다.
    write(path.join(agyHome, "config", "config.json"), "{}");
    const lockDir = path.join(root, "agy", "fleet-plugins.json.lock");
    write(path.join(lockDir, "owner"), `${process.ppid}\n${os.hostname()}\n`);
    const busy = await homes.prepareHome("antigravity", agyHome);
    expect(busy.phase).toBe("busy");
    expect(busy.warnings[0]).toContain("busy");

    const dead = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => dead.once("exit", resolve));
    write(path.join(lockDir, "owner"), `${dead.pid}\n`);
    const reclaimed = await homes.prepareHome("antigravity", agyHome);
    expect(reclaimed.phase).toBe("clean");
    expect(fs.existsSync(lockDir)).toBe(false);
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
});
