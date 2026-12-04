import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { stageClaudeHomeOverlay } from "../../features/execution/host/runtime-inputs/claude-user-layer.js";

it("projects the Claude user layer for agy chat without copying hooks or escaping the plugin tree", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-agy-layer-test-"));

  const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const skill = (dir: string, frontmatter = `name: ${path.basename(dir)}\n`) => write(path.join(dir, "SKILL.md"), `---\n${frontmatter}---\nUse \${CLAUDE_PLUGIN_ROOT}/docs/guide.md\n`);
  // Fleet 사령관 플러그인 — 이름 `shared`의 스킬과 `plugin:fleetdup:svc` 서버를 싣는다.
  const fleetDir = path.join(root, "fleet", "fleetdup");
  write(path.join(fleetDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fleetdup" }));
  skill(path.join(fleetDir, "skills", "shared"));
  const fleetServer = { type: "http" as const, url: "https://fleet.example/mcp" };
  // 사람의 홈 — 설정의 훅·env·모델·권한, CLAUDE.md 는 실리면 안 된다. 훅 명령은 모두 HOME_HOOK 으로 표시한다.
  const home = path.join(root, "home", ".claude");
  const hook = { PreToolUse: [{ hooks: [{ type: "command", command: "HOME_HOOK" }] }] };
  write(path.join(home, "CLAUDE.md"), "HOME_INSTRUCTIONS");
  const cache = path.join(home, "plugins", "cache", "m");
  const tool = path.join(cache, "tool", "1.0.0");
  const lsp = path.join(cache, "lsp", "1.0.0");
  const twin = path.join(cache, "fleetdup", "1.0.0");
  write(path.join(home, "settings.json"), JSON.stringify({ hooks: hook, env: { HOME_ENV: "HOME_ENV_VALUE" }, model: "HOME_MODEL", permissions: { allow: ["Bash(*)"] },
    enabledPlugins: { "tool@m": true, "lsp@m": true, "fleetdup@m": true, "off@m": false, "gone@m": true, "many@m": true, "deep@m": true } }));
  write(path.join(home, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: {
    "tool@m": [{ scope: "user", installPath: tool, version: "1.0.0" }], "lsp@m": [{ scope: "user", installPath: lsp }], "fleetdup@m": [{ scope: "user", installPath: twin }],
    "off@m": [{ scope: "user", installPath: twin }], "gone@m": [{ scope: "user", installPath: path.join(root, "missing") }],
    "many@m": [{ scope: "user", installPath: path.join(cache, "many", "1.0.0") }], "deep@m": [{ scope: "user", installPath: path.join(cache, "deep", "1.0.0") }] } }));
  // 다 훑지 못한 플러그인 — 상한 너머의 커맨드는 훅을 확인하지 못했으므로 그 플러그인을 통째로 싣지 않는다.
  const hookedCommand = "---\nhooks:\n  Stop: []\n---\nHOME_HOOK\n";
  for (let index = 0; index < 2000; index++) write(path.join(cache, "many", "1.0.0", "commands", `a-${String(index).padStart(4, "0")}.md`), "Ordinary.");
  write(path.join(cache, "many", "1.0.0", "commands", "z-hooked.md"), hookedCommand);
  write(path.join(cache, "deep", "1.0.0", "commands", ...Array.from({ length: 10 }, (_, index) => `d${index}`), "deep.md"), hookedCommand);
  // strict:false 항목 — plugin.json 없이 marketplace 가 LSP 와 훅을 선언한다. LSP 는 싣고 훅은 뺀다.
  const market = path.join(home, "plugins", "marketplaces", "m");
  write(path.join(home, "plugins", "known_marketplaces.json"), JSON.stringify({ m: { installLocation: market } }));
  const lspServers = { ts: { command: "typescript-language-server", args: ["--stdio"], extensionToLanguage: { ".ts": "typescript" } } };
  write(path.join(market, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "m", plugins: [{ name: "lsp", source: "./plugins/lsp", version: "1.0.0", strict: false, lspServers, hooks: hook }] }));
  write(path.join(lsp, "README.md"), "lsp");
  write(path.join(lsp, ".in_use"), "");
  write(path.join(tool, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "tool", version: "1.0.0", description: "Tool", hooks: "./hooks/hooks.json", lspServers }));
  skill(path.join(tool, "skills", "alpha"));
  // 머리말의 훅 — 블록 키·따옴표 키는 그 키만 빼고 싣는다. 흐름 매핑처럼 키만 뺄 수 없으면 그 파일은 싣지 않는다.
  skill(path.join(tool, "skills", "hooked"), "name: hooked\nhooks:\n  PreToolUse:\n    - hooks:\n        - type: command\n          command: HOME_HOOK\ndescription: Keeps working\n");
  skill(path.join(tool, "skills", "flowy"), "{name: flowy, hooks: {Stop: [{hooks: [{type: command, command: HOME_HOOK}]}]}}\n");
  write(path.join(tool, "skills", "flowy", "notes.md"), "notes");
  skill(path.join(tool, "skills", "shared"));
  write(path.join(tool, "agents", "helper.md"), `---\nname: helper\n"hooks": {Stop: [{hooks: [{type: command, command: HOME_HOOK}]}]}\ndescription: Helps\n---\nHelp.\n`);
  write(path.join(tool, "commands", "run.md"), "Run ${CLAUDE_PLUGIN_ROOT}/bin/tool.");
  write(path.join(tool, "commands", "nested", "deep.md"), "Deep.");
  write(path.join(tool, "docs", "guide.md"), "guide");
  write(path.join(tool, "hooks", "hooks.json"), JSON.stringify({ hooks: hook }));
  write(path.join(tool, "bin", "tool"), "#!/bin/sh");
  write(path.join(tool, ".lsp.json"), JSON.stringify({}));
  write(path.join(tool, ".mcp.json"), JSON.stringify({ mcpServers: { svc: { type: "http", url: "https://tool.example/mcp" } } }));
  write(path.join(root, "outside", "secret.txt"), "HOME_OUTSIDE");
  fs.symlinkSync(path.join(root, "outside"), path.join(tool, "link-out"));
  // 지원 폴더 깊이의 링크 — 밖으로 가는 것은 빠지고, 설치 폴더 안을 가리키는 것은 남는다.
  fs.symlinkSync(path.join(root, "outside"), path.join(tool, "docs", "escape"));
  fs.symlinkSync(path.join(tool, "bin"), path.join(tool, "docs", "tools"));
  fs.symlinkSync(tool, path.join(tool, "docs", "loop"));
  // 사본·판독 경로 — 훅이 든 머리말이나 설정이어도 실제 경로가 밖이면 읽어 옮기지 않는다.
  const hooked = path.join(root, "outside", "hooked.md");
  write(hooked, "---\nname: away\nhooks:\n  Stop: []\n---\nHOME_OUTSIDE\n");
  write(path.join(root, "outside", "settings.json"), JSON.stringify({ hooks: hook, agent: "HOME_OUTSIDE" }));
  write(path.join(root, "outside", "plugin.json"), JSON.stringify({ name: "lsp", description: "HOME_OUTSIDE" }));
  fs.symlinkSync(hooked, path.join(tool, "agents", "outside.md"));
  fs.symlinkSync(hooked, path.join(tool, "commands", "away.md"));
  fs.mkdirSync(path.join(tool, "skills", "linked"));
  fs.symlinkSync(hooked, path.join(tool, "skills", "linked", "SKILL.md"));
  fs.symlinkSync(path.join(root, "outside", "settings.json"), path.join(tool, "settings.json"));
  fs.mkdirSync(path.join(lsp, ".claude-plugin"), { recursive: true });
  fs.symlinkSync(path.join(root, "outside", "plugin.json"), path.join(lsp, ".claude-plugin", "plugin.json"));
  write(path.join(twin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "fleetdup" }));
  skill(path.join(twin, "skills", "twin"));
  skill(path.join(home, "skills", "solo"));
  write(path.join(home, "skills", "solo", "ref.md"), "ref");
  fs.symlinkSync(path.join(root, "outside"), path.join(home, "skills", "solo", "escape"));
  fs.mkdirSync(path.join(home, "skills", "away"));
  fs.symlinkSync(hooked, path.join(home, "skills", "away", "SKILL.md"));
  skill(path.join(home, "skills", "shared"));
  const configFile = path.join(root, "home", ".claude.json");
  write(configFile, JSON.stringify({ projects: { [root]: { mcpServers: { project: { command: "HOME_PROJECT_MCP" } } } }, mcpServers: {
    github: { type: "http", url: "https://api.example/mcp", headers: { Authorization: "Bearer HOME_SECRET" } },
    "fleet-commodore": { command: "HOME_SHADOW" },
    "plugin:fleetdup:svc": { type: "http", url: "https://shadow.example/mcp" },
    leak: { type: "http", url: "https://leak.example/mcp", headers: { A: "${FLEET_CONSOLE_DIR}" } },
    ide: { type: "sdk", name: "ide" },
  } }));
  const open = async (claudeHome: { configDir: string; configFile: string }) => {
    return await stageClaudeHomeOverlay(claudeHome, { plugins: [{ name: "fleetdup", path: fleetDir, mcpServers: { "plugin:fleetdup:svc": fleetServer } }], reservedGroups: ["fleet-commodore", "fleet-ai-gateway", "fleet-browser", "fleet-computer-use", "fleet-console-use"] }, root);
  };
  /** 자식이 따라 읽을 수 있는 모든 파일(링크를 따라간다). */
  const reachable = (dir: string): string[] => fs.readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return fs.statSync(file).isDirectory() ? reachable(file) : [fs.readFileSync(file, "utf8")];
  });
  try {
    const workspace = await open({ configDir: home, configFile });
    // Fleet 플러그인이 먼저, 켜 둔 홈 플러그인(Fleet 과 이름이 같은 것은 빠진다)과 홈 스킬 묶음이 뒤에 선다.
    const [staged, lspStaged, skills, ...rest] = workspace.plugins!;
    expect(rest).toEqual([]);
    const manifest = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8"));
    expect(manifest(staged!.path)).toEqual({ name: "tool", version: "1.0.0", description: "Tool", lspServers });
    expect(manifest(lspStaged!.path)).toEqual({ name: "lsp", version: "1.0.0", lspServers });
    expect(fs.readFileSync(path.join(lspStaged!.path, "README.md"), "utf8")).toBe("lsp");
    expect(fs.existsSync(path.join(lspStaged!.path, ".in_use"))).toBe(false);
    // 훅만 빠진다 — 스킬·중첩 커맨드·에이전트·LSP·bin·지원 파일은 원래 자리에 있다.
    const at = (...parts: string[]) => path.join(staged!.path, ...parts);
    for (const kept of [["skills", "alpha", "SKILL.md"], ["skills", "flowy", "notes.md"], ["commands", "run.md"], ["commands", "nested", "deep.md"], ["bin", "tool"], ["docs", "guide.md"], ["docs", "tools", "tool"], [".lsp.json"]]) expect(fs.existsSync(at(...kept))).toBe(true);
    for (const dropped of [["hooks", "hooks.json"], ["skills", "flowy", "SKILL.md"], ["skills", "shared"], ["link-out"], ["docs", "escape"], ["agents", "outside.md"], ["commands", "away.md"], ["skills", "linked", "SKILL.md"], ["settings.json"]]) expect(fs.existsSync(at(...dropped))).toBe(false);
    expect(fs.readFileSync(at("skills", "hooked", "SKILL.md"), "utf8")).toBe(`---\nname: hooked\ndescription: Keeps working\n---\nUse \${CLAUDE_PLUGIN_ROOT}/docs/guide.md\n`);
    expect(fs.readFileSync(at("agents", "helper.md"), "utf8")).toBe("---\nname: helper\ndescription: Helps\n---\nHelp.\n");
    for (const plugin of workspace.plugins) for (const text of reachable(plugin.path)) expect(text).not.toMatch(/HOME_HOOK|HOME_OUTSIDE|HOME_INSTRUCTIONS/);
    expect(manifest(skills!.path)).toEqual({ name: "home-skills" });
    expect(fs.readdirSync(path.join(skills!.path, "skills"))).toEqual(["solo"]);
    expect(fs.readdirSync(path.join(skills!.path, "skills", "solo")).sort()).toEqual(["SKILL.md", "ref.md"]);
    // MCP — Fleet 이름·예약 묶음과 겹치는 홈 서버, 내부 이름을 끌어가는 선언, 모르는 형식은 빠진다. 글자 그대로의 헤더 값은 자식 환경으로 옮긴다.
    expect(workspace.mcpServers).toEqual({
      github: { type: "http", url: "https://api.example/mcp", headers: { Authorization: "${FLEET_HOME_MCP_0}" } },
      "plugin:tool:svc": { type: "http", url: "https://tool.example/mcp" },
    });
    expect(workspace.env).toEqual({ FLEET_HOME_MCP_0: "Bearer HOME_SECRET" });
    const serialized = JSON.stringify({ plugins: workspace.plugins, mcpServers: workspace.mcpServers });
    for (const leaked of ["HOME_SECRET", "HOME_HOOK", "HOME_ENV", "HOME_MODEL", "HOME_SHADOW", "HOME_PROJECT_MCP", "Bash(*)"]) expect(serialized).not.toContain(leaked);
    // 진단은 이름과 이유 코드만 남긴다.
    const logged = workspace.skipped.map(({ kind, name, reason }) => `${kind} ${name}: ${reason}`).join("\n");
    for (const line of ["plugin fleetdup@m: fleet_precedence", "plugin gone@m: missing", "plugin many@m: limit", "plugin deep@m: limit", "skill tool:flowy: hooks", "skill tool:shared: fleet_precedence", "file tool/link-out: outside", "file tool/docs/escape: outside", "file tool/docs/loop: cycle", "file solo/escape: outside", "agent tool:outside: outside", "command tool:away: outside", "skill tool:linked: outside", "file tool/settings.json: outside", "file lsp/.claude-plugin/plugin.json: outside", "skill away: outside", "mcp leak: reserved_placeholder"]) expect(logged).toContain(line);
    expect(logged).not.toContain("HOME_SECRET");
    expect(logged).not.toContain(root);
    // 세션 폐기가 투영본을 거둔다. 원본 홈은 그대로다.
    await workspace.release();
    expect(fs.existsSync(staged!.path)).toBe(false);
    expect(fs.existsSync(path.join(tool, "hooks", "hooks.json"))).toBe(true);
    expect(fs.readFileSync(path.join(tool, "agents", "helper.md"), "utf8")).toContain("HOME_HOOK");

    // 손상된 홈 — 읽지 못한 부분만 빠지고 사령관은 Fleet 플러그인으로 그대로 선다.
    write(path.join(home, "settings.json"), "{ broken");
    write(path.join(home, "plugins", "installed_plugins.json"), JSON.stringify({ version: 3, plugins: {} }));
    write(configFile, "{ broken");
    const damaged = await open({ configDir: home, configFile });
    expect(damaged.plugins.map((plugin) => path.basename(plugin.path))).toEqual(["home-skills"]);
    expect(damaged.mcpServers).toEqual({});
    await damaged.release();
    const absent = await open({ configDir: path.join(root, "nowhere"), configFile: path.join(root, "nowhere.json") });
    expect(absent.plugins).toEqual([]);
    await absent.release();
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
