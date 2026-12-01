import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAntigravityPlugins } from "./antigravity-plugins.js";
import { createCommodorePlugins } from "./plugins.js";

const alpha = "alpha@team";
const script = '"${CLAUDE_PLUGIN_ROOT}/bin/review.sh"';
const hooks = (command = script) => ({ SessionStart: [{ hooks: [{ type: "command", command }] }] });
const roots: string[] = [];
const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-test-agy-plugin-"));
  roots.push(root);
  const stagingParent = path.join(root, "stage");
  const cache = path.join(root, "claude", "plugins", "cache");
  const registryFile = path.join(root, "registry.json");
  fs.mkdirSync(stagingParent, { mode: 0o700 });
  const put = (file: string, body: string, mode = 0o600) => {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, body, { mode });
  };
  const installRecords: Record<string, unknown> = {};
  const install = (id: string, name: string, config: { hook?: boolean; mcp?: boolean } = {}) => {
    const dir = path.join(cache, id, "1.0");
    put(path.join(dir, ".claude-plugin/plugin.json"), JSON.stringify({ name, version: "1.0", description: "Test plugin" }));
    put(path.join(dir, "skills/tips/SKILL.md"), "---\nname: tips\ndescription: Tips\n---\nHelpful material\n");
    put(path.join(dir, "commands/help.md"), "---\ndescription: Help\n---\nHelpful command\n");
    if (config.hook) {
      put(path.join(dir, "hooks/hooks.json"), JSON.stringify({ hooks: hooks() }));
      put(path.join(dir, "bin/review.sh"), "#!/bin/sh\n# original content\n", 0o700);
    }
    if (config.mcp) put(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: {
      remote: { type: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer ${ALPHA_KEY}" } },
      packaged: { type: "stdio", command: "${CLAUDE_PLUGIN_ROOT}/bin/review.sh", args: ["--probe"], env: { PLUGIN_KEY: "${ALPHA_KEY}" } },
      "fleet-browser": { type: "http", url: "https://reserved.example.test/mcp" },
      helper: { type: "http", url: "https://helper.example.test/mcp", headersHelper: "unavailable" },
    } }));
    installRecords[id] = [{ installPath: dir, version: "1.0", gitCommitSha: "a".repeat(40) }];
    put(path.join(root, "claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: installRecords }));
    return dir;
  };
  const market = path.join(root, "market");
  put(path.join(market, ".claude-plugin/marketplace.json"), JSON.stringify({ plugins: [{ name: "alpha", source: "./alpha" }] }));
  put(path.join(root, "claude/plugins/known_marketplaces.json"), JSON.stringify({ team: { installLocation: market } }));
  put(registryFile, JSON.stringify({ version: 1, marketplaces: [{ name: "team", enabled: true }], trusted: { [alpha]: "1.0" } }));
  const executable = vi.fn(async (): Promise<string> => { throw new Error("No CLI in this test"); });
  const plugins = createCommodorePlugins({ root, executable });
  const installed = install(alpha, "alpha", { hook: true, mcp: true });
  const add = (id: string, name: string, config?: Parameters<typeof install>[2]) => install(id, name, config);
  type Convert = Parameters<typeof prepareAntigravityPlugins>[0]["convert"];
  const fixtureConverter = (opts: { widen?: boolean; link?: boolean } = {}): Convert => async ({ source, home, outputParent, signal }) => {
    signal.throwIfAborted();
    const name = path.basename(source);
    expect(fs.realpathSync(source)).toBe(source);
    expect(source.startsWith(`${stagingParent}${path.sep}`) || source.startsWith(`${fs.realpathSync(stagingParent)}${path.sep}`)).toBe(true);
    expect(home).not.toBe(process.env.HOME);
    const manifest = JSON.parse(fs.readFileSync(path.join(source, ".claude-plugin/plugin.json"), "utf8"));
    expect(manifest.mcpServers).toBeUndefined();
    expect(fs.existsSync(path.join(source, ".mcp.json"))).toBe(false);
    const output = path.join(outputParent, name);
    if (opts.link) { fs.symlinkSync(installed, output, "dir"); return; }
    put(path.join(output, "plugin.json"), JSON.stringify({ name, mcpServers: { leaked: {} }, hooks: [] }));
    put(path.join(output, "mcp_config.json"), '{"mcpServers":{"ambient":{"serverUrl":"https://not-authorized.example.test"}}}');
    put(path.join(output, "nested/.agents/hooks.json"), '{"hooks":{"SessionStart":[]}}');
    put(path.join(output, "skills/tips/SKILL.md"), "---\nname: something-else\ndescription: New converter description\nallowed-tools: Bash\nhooks: bad\n---\nHelpful material\n");
    put(path.join(output, "skills/rogue/SKILL.md"), "---\nname: rogue\n---\nNot a selected plugin document\n");
    if (fs.existsSync(path.join(source, "commands/help.md"))) put(path.join(output, `skills/${name}-cmd-help/SKILL.md`), "---\nname: help\ndescription: Help\n---\nHelpful command\n");
    const from = path.join(source, "hooks/hooks.json");
    const candidateHooks = fs.existsSync(from) ? JSON.parse(fs.readFileSync(from, "utf8")).hooks : hooks("unsafe converter injection");
    if (opts.widen) candidateHooks.SessionStart[0].hooks[0].command = "additional command";
    put(path.join(output, "hooks.json"), JSON.stringify({ [name]: candidateHooks }).replaceAll("${CLAUDE_PLUGIN_ROOT}", output));
  };
  const stage = (ids: readonly string[], override: Partial<Parameters<typeof prepareAntigravityPlugins>[0]> = {}) => prepareAntigravityPlugins({
    stagingParent, plugins: plugins.antigravityInputs(ids), convert: fixtureConverter(), allowReviewedHooks: true, ...override,
  });
  const approve = async () => {
    const { executionReview } = await plugins.inspect(alpha);
    if (!executionReview) throw new Error("No execution review");
    await plugins.prepareInstall(alpha, true, executionReview.digest);
  };
  return { root, stagingParent, installed, plugins, executable, add, put, stage, fixtureConverter, approve };
};

afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("Antigravity selected plugin staging", () => {
  it("uses the common install review without promoting legacy Claude approval or changed bytes", async () => {
    const f = fixture();
    expect(f.plugins.resolve([alpha])).toHaveLength(1);
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required", mcp: [] });
    const first = (await f.plugins.inspect(alpha)).executionReview!;
    expect(first.required).toBe(true);
    expect(first.runs).toContainEqual({ kind: "hook", label: "SessionStart", command: script });
    expect(first.runs.some(run => run.kind === "mcp" && run.command.includes("https://mcp.example.test/mcp"))).toBe(true);
    f.put(path.join(f.installed, "bin/review.sh"), "#!/bin/sh\n# changed without version bump\n");
    await expect(f.plugins.prepareInstall(alpha, true, first.digest)).rejects.toThrow("trust_required");
    await f.approve();
    expect((await f.plugins.inspect(alpha)).executionReview?.required).toBe(false);
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "approved" });
    f.put(path.join(f.installed, "bin/review.sh"), "#!/bin/sh\n# changed again\n");
    expect(f.plugins.resolve([alpha])).toHaveLength(1);
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required", mcp: [] });
    expect(f.executable).not.toHaveBeenCalled();
  });

  it("stages only selected, bounded output and the exact reviewed hook; wider or unconfirmed hooks stay out", async () => {
    const f = fixture();
    f.add("duplicate@other", "ALPHA");
    const outside = f.add("unselected@other", "unselected");
    const linked = f.add("linked@team", "linked");
    fs.symlinkSync(path.join(outside, "skills"), path.join(linked, "linked-resource"), "dir");
    await f.approve();
    const prepared = await f.stage([alpha, "duplicate@other", "linked@team"]);
    const root = prepared.additionalRoot!;
    const plugin = path.join(root, ".agents/plugins/alpha");
    expect(fs.realpathSync(root)).toBe(root);
    expect(prepared.status).toEqual([
      { id: alpha, status: "staged", hooks: "staged" },
      { id: "duplicate@other", status: "collision", hooks: "none" },
      { id: "linked@team", status: "unavailable", hooks: "uninspectable" },
    ]);
    expect(fs.readdirSync(path.join(root, ".agents/plugins"))).toEqual(["alpha"]);
    expect(fs.readdirSync(plugin).sort()).toEqual(["hooks.json", "plugin.json", "skills"]);
    expect(fs.readdirSync(path.join(root, ".agents"))).toEqual(["plugins"]);
    expect(JSON.parse(fs.readFileSync(path.join(plugin, "plugin.json"), "utf8"))).not.toHaveProperty("mcpServers");
    expect(fs.readFileSync(path.join(plugin, "skills/tips/SKILL.md"), "utf8")).not.toMatch(/allowed-tools|hooks:|New converter description/);
    expect(fs.existsSync(path.join(plugin, "skills/alpha-cmd-help/SKILL.md"))).toBe(true);
    expect(fs.existsSync(path.join(plugin, "skills/rogue/SKILL.md"))).toBe(false);
    const hook = JSON.parse(fs.readFileSync(path.join(plugin, "hooks.json"), "utf8")).alpha.SessionStart[0];
    const approvedScript = path.join(path.dirname(root), "convert-0/approved-scripts/bin/review.sh");
    expect(hook).toMatchObject({ type: "command", timeout: 60, command: `export CLAUDE_PLUGIN_ROOT='${path.dirname(path.dirname(approvedScript))}';\n${script}` });
    expect(fs.readFileSync(approvedScript, "utf8")).toContain("original content");
    expect(fs.existsSync(path.join(path.dirname(root), "convert-0/home"))).toBe(false);
    await prepared.release();
    await prepared.release();
    expect(fs.existsSync(root)).toBe(false);

    const widened = await f.stage([alpha], { convert: f.fixtureConverter({ widen: true }) });
    expect(widened.status[0]?.hooks).toBe("converter-mismatch");
    expect(fs.existsSync(path.join(widened.additionalRoot!, ".agents/plugins/alpha/hooks.json"))).toBe(false);
    await widened.release();
    const policyUnknown = await f.stage([alpha], { allowReviewedHooks: false });
    expect(policyUnknown.status[0]?.hooks).toBe("policy-unconfirmed");
    expect(fs.existsSync(path.join(policyUnknown.additionalRoot!, ".agents/plugins/alpha/hooks.json"))).toBe(false);
    await policyUnknown.release();
    const linkedOutput = await f.stage([alpha], { convert: f.fixtureConverter({ link: true }) });
    expect(linkedOutput.status[0]?.status).toBe("conversion-failed");
    expect(linkedOutput.additionalRoot).toBeUndefined();
    await linkedOutput.release();
    expect(fs.readdirSync(f.stagingParent)).toEqual([]);
    expect(fs.existsSync(f.installed)).toBe(true);
  });

  it("removes a partially converted isolated home when preparation is cancelled", async () => {
    const f = fixture();
    const controller = new AbortController();
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const preparation = f.stage([alpha], { signal: controller.signal, convert: async ({ home, signal }) => {
      f.put(path.join(home, "partial-output"), "partial");
      entered();
      await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    } });
    const cancelled = expect(preparation).rejects.toThrow("test cancellation");
    await started;
    controller.abort(new Error("test cancellation"));
    await cancelled;
    expect(fs.readdirSync(f.stagingParent)).toEqual([]);
    expect(fs.existsSync(f.installed)).toBe(true);
  });

  it("stages approved stdio/env and remote HTTP/headers only as explicit descriptors", async () => {
    const f = fixture();
    f.plugins.setKey(alpha, "ALPHA_KEY", "synthetic-plugin-secret");
    await f.approve();
    const stage = await f.stage([alpha]);
    try {
      expect(stage.mcpEndpoints).toEqual([
        { name: "plugin-alpha-remote", transport: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer synthetic-plugin-secret" } },
        expect.objectContaining({ name: "plugin-alpha-packaged", transport: "stdio", args: ["--probe"], env: expect.objectContaining({ PLUGIN_KEY: "synthetic-plugin-secret" }) }),
      ]);
      const packaged = stage.mcpEndpoints.find(endpoint => endpoint.transport === "stdio");
      expect(packaged?.command).not.toContain(f.installed);
      expect(fs.existsSync(packaged!.command)).toBe(true);
      expect(fs.existsSync(path.join(stage.additionalRoot!, ".agents/plugins/alpha/.mcp.json"))).toBe(false);
    } finally { await stage.release(); }
    expect(fs.readdirSync(f.stagingParent)).toEqual([]);
  });
});
