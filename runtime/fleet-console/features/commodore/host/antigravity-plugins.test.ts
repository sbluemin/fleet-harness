import fs from "node:fs";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, antigravityPluginReviewSchema } from "../shared/contracts/plugins.js";
import { prepareAntigravityPlugins } from "./antigravity-plugins.js";
import { createCommodorePlugins } from "./plugins.js";
import { createCommodoreRoutes, type CommodoreRouteContext } from "./routes.js";
import type { CommodoreStore } from "./store.js";

const alpha = "alpha@team";
const script = '"${CLAUDE_PLUGIN_ROOT}/bin/review.sh"';
const hooks = (command = script) => ({ SessionStart: [{ hooks: [{ type: "command", command }] }] });
const roots: string[] = [];
const reviewOwner = { id: alpha, reviewerScope: "admitted-ui-session-a" };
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
      blocked: { type: "stdio", command: "plugin-server" },
      "fleet-browser": { type: "http", url: "https://reserved.example.test/mcp" },
      helper: { type: "http", url: "https://helper.example.test/mcp", headersHelper: "unavailable" },
    } }));
    installRecords[id] = [{ installPath: dir, version: "1.0", gitCommitSha: "a".repeat(40) }];
    put(path.join(root, "claude/plugins/installed_plugins.json"), JSON.stringify({ plugins: installRecords }));
    return dir;
  };
  put(registryFile, JSON.stringify({ version: 1, marketplaces: [], trusted: { [alpha]: "1.0" } }));
  let clock = 1_000_000;
  const executable = vi.fn(async (): Promise<string> => { throw new Error("No CLI in this test"); });
  const plugins = createCommodorePlugins({ root, executable, now: () => clock });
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
  return { root, stagingParent, installed, plugins, executable, add, put, stage, fixtureConverter, advance: (ms: number) => { clock += ms; } };
};

afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

it("binds the HTTP confirmation to the admitted connection and the Commodore's current selected installation", async () => {
  const f = fixture();
  const expectedOrigin = "https://fleet.example.test:443";
  const selected = new Map([ ["owner", [alpha]], ["other-commodore", [alpha]], ["not-selected", []] ]);
  const admitted = new WeakMap<IncomingMessage, string>();
  const calls = new WeakMap<IncomingMessage, { body: unknown; safe: boolean; write: boolean }>();
  let answer: { status: number; body: unknown } | undefined;
  const context = { host: {
    security: {
      validateHost: (req: IncomingMessage) => calls.get(req)?.safe === true,
      isTerminalAuthorized: (req: IncomingMessage) => req.headers.origin === expectedOrigin,
      isWriteAdmitted: (req: IncomingMessage) => calls.get(req)?.write === true,
      expectedOrigin: () => expectedOrigin,
    },
    http: {
      readJsonBody: async (req: IncomingMessage) => calls.get(req)?.body,
      writeJson: (_res: ServerResponse, status: number, body: unknown) => { answer = { status, body }; },
    },
  } } as unknown as CommodoreRouteContext;
  const store = { read: (id: string) => selected.has(id) ? { plugins: selected.get(id) } : null } as unknown as CommodoreStore;
  const assertWritable = vi.fn((id: string) => { expect(selected.has(id)).toBe(true); });
  const routes = createCommodoreRoutes(context, store, { plugins: f.plugins, resolvePluginReviewSession: req => admitted.get(req), assertWritable });
  const request = async (route: string, body: unknown, { origin = expectedOrigin, handle = "viewer-a/session-1", safe = true, write = true } = {}) => {
    const req = new IncomingMessage(new Socket());
    req.method = "POST";
    req.headers = { origin, "content-type": "application/json", "x-authenticated-session": "viewer-a/session-1" };
    if (handle) admitted.set(req, handle);
    calls.set(req, { body, safe, write });
    answer = undefined;
    const res = new ServerResponse(req);
    await routes.find(target => target.name === route)!.handler({ req, res, pathname: route });
    expect(answer).toBeDefined();
    return { ...answer!, cacheControl: res.getHeader("Cache-Control") };
  };
  const body = { commodoreId: "owner", pluginId: alpha };
  const review = async () => {
    const answer = await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, body);
    expect(answer.status).toBe(200);
    expect(answer.cacheControl).toBe("no-store");
    return antigravityPluginReviewSchema.parse(answer.body);
  };
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, body, { handle: "" })).body).toEqual({ error: "review_session_unavailable" });
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, { ...body, reviewerScope: "viewer-a/session-1" })).status).toBe(400);
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, body, { origin: "https://other.example.test" })).status).toBe(401);
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, body, { safe: false })).status).toBe(401);
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, body, { write: false })).status).toBe(401);
  expect((await request(ANTIGRAVITY_PLUGIN_REVIEW_ROUTE, { ...body, commodoreId: "not-selected" })).body).toEqual({ error: "plugin_not_found" });

  const first = await review();
  expect(first).toMatchObject({ id: alpha, version: "1.0", runs: expect.arrayContaining([{ kind: "hook", label: "SessionStart", command: script }]) });
  const confirm = { ...body, reviewId: first.reviewId };
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, confirm, { handle: "viewer-b/session-1" })).status).toBe(400);
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, confirm, { handle: "viewer-a/session-2" })).status).toBe(400);
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, { ...confirm, commodoreId: "other-commodore" })).status).toBe(400);
  selected.set("owner", []);
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, confirm)).body).toEqual({ error: "plugin_not_found" });
  selected.set("owner", [alpha]);
  expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required" });
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, confirm)).body).toEqual({ ok: true });
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, confirm)).status).toBe(400);
  expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "approved" });

  const expired = await review();
  f.advance(300_001);
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, { ...body, reviewId: expired.reviewId })).body).toEqual({ error: "trust_required" });
  const changed = await review();
  f.put(path.join(f.installed, "bin/review.sh"), "#!/bin/sh\n# same version but different bytes\n");
  expect((await request(ANTIGRAVITY_PLUGIN_APPROVAL_ROUTE, { ...body, reviewId: changed.reviewId })).body).toEqual({ error: "trust_required" });
  expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required" });
  expect(f.executable).not.toHaveBeenCalled();
});

describe("Antigravity selected plugin staging", () => {
  it("requires a specific same-owner, current installation review without promoting old Claude trust", async () => {
    const f = fixture();
    const oldTrust = await f.stage([alpha]);
    expect(oldTrust.status).toEqual([{ id: alpha, status: "staged", hooks: "review-required" }]);
    expect(fs.existsSync(path.join(oldTrust.additionalRoot!, ".agents/plugins/alpha/hooks.json"))).toBe(false);
    await oldTrust.release();
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required" });

    const first = f.plugins.reviewAntigravityPlugin(reviewOwner);
    expect(first.runs).toContainEqual({ kind: "hook", label: "SessionStart", command: script });
    const other = { ...reviewOwner, reviewerScope: "admitted-ui-session-b" };
    const second = f.plugins.reviewAntigravityPlugin(other);
    expect(() => f.plugins.approveAntigravityPlugin({ ...other, reviewId: first.reviewId })).toThrow("invalid_request");
    f.put(path.join(f.installed, "bin/review.sh"), "#!/bin/sh\n# changed without a version bump\n");
    const afterChange = f.plugins.reviewAntigravityPlugin(reviewOwner);
    expect(() => f.plugins.approveAntigravityPlugin({ ...reviewOwner, reviewId: first.reviewId })).toThrow("trust_required");
    expect(() => f.plugins.approveAntigravityPlugin({ ...other, reviewId: second.reviewId })).toThrow("trust_required");
    f.plugins.approveAntigravityPlugin({ ...reviewOwner, reviewId: afterChange.reviewId });
    expect(() => f.plugins.approveAntigravityPlugin({ ...reviewOwner, reviewId: afterChange.reviewId })).toThrow("invalid_request");
    const newReview = f.plugins.reviewAntigravityPlugin(reviewOwner);
    f.advance(300_001);
    expect(() => f.plugins.approveAntigravityPlugin({ ...reviewOwner, reviewId: newReview.reviewId })).toThrow("trust_required");
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "approved" });
    f.put(path.join(f.installed, "bin/review.sh"), "#!/bin/sh\n# changed again\n");
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "review-required" });
    f.put(path.join(f.installed, "hooks/hooks.json"), '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"printf review"}]}]}}');
    expect(f.plugins.antigravityInputs([alpha])[0]).toMatchObject({ trust: "uninspectable" });
    expect(() => f.plugins.reviewAntigravityPlugin(reviewOwner)).toThrow("invalid_request");
    expect(f.executable).not.toHaveBeenCalled();
  });

  it("stages only selected, bounded output and the exact reviewed hook; wider or unconfirmed hooks stay out", async () => {
    const f = fixture();
    f.add("duplicate@other", "ALPHA");
    const outside = f.add("unselected@other", "unselected");
    const linked = f.add("linked@team", "linked");
    fs.symlinkSync(path.join(outside, "skills"), path.join(linked, "linked-resource"), "dir");
    const review = f.plugins.reviewAntigravityPlugin(reviewOwner);
    f.plugins.approveAntigravityPlugin({ ...reviewOwner, reviewId: review.reviewId });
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
    const hook = JSON.parse(fs.readFileSync(path.join(plugin, "hooks.json"), "utf8")).alpha.SessionStart[0].hooks[0];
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

  it("uses an explicit role MCP binder only, rotates the lease and rejects internal authority leakage", async () => {
    const f = fixture();
    const stage = await f.stage([alpha]);
    const signal = new AbortController().signal;
    const reservedNames = new Set(["plugin-alpha-blocked"]);
    const internalTokens = [{ serverName: "fleet-browser", token: "private-fleet-token" }];
    const authorizations: string[] = [];
    const revoked: string[] = [];
    const cancelled: string[] = [];
    let count = 0;
    const authorizeAndBind: Parameters<typeof stage.bindMcp>[0]["authorizeAndBind"] = async candidate => {
      authorizations.push(candidate.name);
      expect(candidate.declaration.config).toHaveProperty("headers.Authorization", "Bearer ${ALPHA_KEY}");
      const token = ++count === 3 ? internalTokens[0]!.token : `authorized-${count}`;
      return { endpoint: { name: candidate.name, transport: "http", url: "https://mcp.example.test/mcp", headers: { Authorization: `Bearer ${token}` } },
        release() { revoked.push(token); }, cancelPending() { cancelled.push(token); } };
    };
    expect(authorizations).toEqual([]);
    const denied = await stage.bindMcp({ signal, reservedNames, internalTokens, authorizeAndBind: async () => null });
    expect(denied.endpoints).toEqual([]); // Plugin selection—even an exact hook approval—does not grant a role permission.
    const first = await stage.bindMcp({ signal, reservedNames, internalTokens, authorizeAndBind });
    expect(first.endpoints).toHaveLength(1);
    await first.cancelPending();
    const second = await stage.bindMcp({ signal, reservedNames, internalTokens, authorizeAndBind });
    expect(second.endpoints).toHaveLength(1);
    expect(cancelled).toEqual(["authorized-1"]);
    expect(revoked).toEqual(["authorized-1"]);
    await expect(stage.bindMcp({ signal, reservedNames, internalTokens, authorizeAndBind })).rejects.toThrow();
    expect(authorizations).toEqual(Array(3).fill("plugin-alpha-remote"));
    expect(revoked).toEqual(["authorized-1", "authorized-2", "private-fleet-token"]);
    expect(fs.readdirSync(path.join(stage.additionalRoot!, ".agents/plugins/alpha")).sort()).toEqual(["plugin.json", "skills"]);
    await stage.release();
    expect(fs.readdirSync(f.stagingParent)).toEqual([]);
  });
});
