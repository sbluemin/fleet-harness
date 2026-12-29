import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ANTHROPIC_AUTH_PROVIDER_ID, createProviderAuthService, createQuotaService } from "@fleet-console/models";
import { createRuntimeHomes } from "./runtime-homes.js";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { createCliAuth, cliAvailability } from "./cli-auth.js";
import { buildModelRoster, createModelRosterHost } from "./model-roster.js";
import type { CliAuthProvider } from "@fleet-console/protocol/features/models/shared/oauth";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { RouteHandler } from "@fleet-console/infra/http/routing";
import { registerConsoleOAuthRoutes, type ConsoleOAuthRoutesTarget } from "./oauth-routes.js";

function mount(target: ConsoleOAuthRoutesTarget, local = true) {
  let handler!: RouteHandler;
  const writes: Array<{ status: number; payload: unknown }> = [];
  registerConsoleOAuthRoutes({
    basePath: "/api/v1",
    isLocalCliRequest: () => local,
    host: {
      http: {
        readJsonBody: async <T>(req: IncomingMessage) => (req as unknown as { body: T }).body,
        writeJson: (_res: ServerResponse, status: number, payload: unknown) => { writes.push({ status, payload }); },
      },
      security: { isTerminalAuthorized: () => true },
    },
    registerRouter: (_path, next) => { handler = next; },
  }, "claude", "Claude", target);
  const call = async (method: string, route: string, body: unknown = {}) => {
    const req = { method, url: `/api/v1/models/oauth/claude${route}`, headers: { "content-type": "application/json" }, body } as unknown as IncomingMessage;
    const handled = await handler({ req, res: {} as ServerResponse, pathname: new URL(req.url!, "http://localhost").pathname } as Parameters<RouteHandler>[0]);
    return { handled, write: writes.at(-1) };
  };
  return { call };
}

describe("Claude sign-in routes", () => {
  it("never echoes a pasted code", async () => {
    const paste = vi.fn((loginId: string, code: unknown) => loginId === "gone" ? "not_found" as const : code === "bad" ? "invalid_code" as const : "accepted" as const);
    const test = mount({ start: vi.fn(), status: vi.fn(), cancel: vi.fn(), paste });
    expect((await test.call("POST", "/logout")).handled).toBe(false);
    const ok = await test.call("POST", "/paste", { loginId: "id", code: "abc#def" });
    expect(ok.write).toEqual({ status: 200, payload: { accepted: true } });
    expect(paste).toHaveBeenCalledWith("id", "abc#def");
    expect((await test.call("POST", "/paste", { loginId: "gone", code: "abc#def" })).write?.status).toBe(404);
    const rejected = await test.call("POST", "/paste", { loginId: "id", code: "bad" });
    expect(rejected.write).toEqual({ status: 400, payload: { error: "invalid_code" } });
    expect(JSON.stringify(rejected.write)).not.toContain("bad#");
    expect((await test.call("POST", "/paste", { loginId: "id" })).write?.status).toBe(400);
    expect((await test.call("POST", "/paste", { loginId: "id", code: "x#y", extra: 1 })).write?.status).toBe(400);
  });

  it("requires local authorization and explicit confirmation for CLI logout", async () => {
    const signedOut = { provider: "claude", status: "signed_out" } as const;
    const target = { start: vi.fn(), status: vi.fn(), cancel: vi.fn(), logout: vi.fn(async () => signedOut), auth: vi.fn(async () => signedOut) };
    const remote = mount(target, false);
    expect((await remote.call("GET", "/auth")).write?.status).toBe(403);
    const confirmation = { confirmed: true, authRevision: "observed-a" };
    expect((await remote.call("POST", "/logout", confirmation)).write?.status).toBe(403);
    expect(target.auth).not.toHaveBeenCalled();
    const test = mount(target);
    for (const body of [{}, { confirmed: true }, { ...confirmation, confirmed: false }, { ...confirmation, authRevision: "" }, { ...confirmation, extra: 1 }]) {
      expect((await test.call("POST", "/logout", body)).write?.status).toBe(400);
    }
    expect(target.logout).not.toHaveBeenCalled();
    expect((await test.call("POST", "/logout", confirmation)).write).toEqual({ status: 200, payload: signedOut });
    expect(target.logout).toHaveBeenCalledOnce();
    expect(target.logout).toHaveBeenCalledWith(confirmation.authRevision);
  });
});

/** No real executable, profile, keychain or browser. Unexpected commands cannot fall back to PATH. */
function fakeCli(provider: CliAuthProvider) {
  const changed = vi.fn();
  const notify = vi.fn();
  const commands: string[] = [];
  const state = {
    version: provider === "claude" ? "2.1.329 (Claude Code)" : "1.5.28",
    loggedIn: false, authMethod: "claude.ai", account: "test@example.org", blocked: "", logoutWorks: true,
    statusOutput: undefined as string | undefined,
    statusCode: undefined as number | undefined,
  };
  const stopped = vi.fn();
  const api = createCliAuth({
    provider, env: { CLAUDE_CONFIG_DIR: path.resolve("fixture-account") }, changed, notify, commandTimeoutMs: 100, loginTimeoutMs: 4000,
    resolve: async () => ({ command: "fake", prefixArgs: [] }),
    spawn({ args }) {
      const cmd = args.join(" ");
      commands.push(cmd);
      const child = Object.assign(new ChildProcess(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
      function close(code: number) {
        child.emit("exit", code);
        child.emit("close", code);
      }
      child.kill = () => { stopped(cmd); queueMicrotask(() => close(0)); return true; };
      queueMicrotask(() => {
        if (cmd === state.blocked) return;
        if (cmd === "--version") child.stdout.write(state.version);
        else if (cmd === "auth status --json") {
          child.stdout.write(JSON.stringify({ loggedIn: state.loggedIn, authMethod: state.loggedIn ? state.authMethod : "none", email: state.account, secret: "private" }));
          child.stderr.write("private");
          if (!state.loggedIn) return close(1);
        } else if (cmd === "login --status") {
          child.stderr.write(state.statusOutput ?? `Signed in as ${state.account}.`);
          if (state.statusCode !== undefined) return close(state.statusCode);
          if (!state.loggedIn) return close(1);
        } else if (cmd === "login" || cmd === "auth login") {
          if (cmd === "auth login") child.stdout.write("visit: https://claude.com/fixture\n");
          else child.stdout.write("private");
          state.loggedIn = true;
        } else if (cmd === "login --no-browser") {
          child.stdout.write("Open this URL:\n\n  https://accounts.google.com/o/oauth2/auth?state=");
          child.stdout.write("fixture\n\nPaste the authorization code:\n");
          child.stdin.once("data", (line) => { state.loggedIn = String(line) === "4/fixture-code\n"; close(state.loggedIn ? 0 : 1); });
          return;
        } else if (cmd === "logout" || cmd === "auth logout") {
          if (state.logoutWorks) state.loggedIn = false;
        } else throw new Error("unexpected command");
        close(0);
      });
      return child;
    },
  });
  return { api, commands, state, changed, stopped, notify };
}

describe("official CLI authentication", () => {
  it("confirms browser login and actual CLI logout, keeping the roster current", async () => {
    for (const provider of ["claude", "antigravity"] as const) {
      const { api, commands, state, changed, notify } = fakeCli(provider);
      try {
        const loggedOut = { provider, status: "signed_out" };
        expect(await Promise.all([api.auth(), api.auth()])).toEqual([loggedOut, loggedOut]);
        expect(commands).toHaveLength(2);
        const visible = () => buildModelRoster("launch", { [provider]: cliAvailability(api.peek(), { status: "not_connected" })?.status }).some((group) => group.id === `provider:${provider}`);
        expect(visible()).toBe(false);
        const start = await api.start();
        if (provider === "antigravity") expect(start.verificationUri).toBe("");
        await expect.poll(() => api.status(start.loginId)?.state).toBe("signed_in");
        expect(visible()).toBe(true);
        const signedIn = await api.auth();
        expect(signedIn).toEqual({ provider, status: "signed_in", email: state.account, authRevision: expect.any(String) });
        expect(changed).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledOnce();
        state.logoutWorks = false;
        await expect(api.logout(signedIn.authRevision)).rejects.toMatchObject({ code: "failed" });
        expect(notify).toHaveBeenCalledTimes(2);
        expect(visible()).toBe(true);
        state.account = "replacement@example.org";
        await expect(api.logout(signedIn.authRevision)).rejects.toMatchObject({ code: "status_changed" });
        state.logoutWorks = true;
        const replacement = await api.auth();
        expect(await api.logout(replacement.authRevision)).toEqual({ provider, status: "signed_out" });
        expect(commands.filter((x) => x.endsWith("logout"))).toEqual(Array(2).fill(provider === "claude" ? "auth logout" : "logout"));
        expect(visible()).toBe(false);
        state.loggedIn = true;
        state.account = "not an account private@test.example";
        expect(await api.auth()).toEqual({ provider, status: "signed_in", authRevision: expect.any(String) });
        expect(visible()).toBe(true);
      } finally { api.dispose(); }
    }
  });

  it.each(["claude", "antigravity"] as const)("rejects a stale %s confirmation after another tab observes an account change", async (provider) => {
    const { api, state, commands } = fakeCli(provider);
    try {
      state.loggedIn = true;
      const first = await api.auth();
      state.account = "replacement@example.org";
      const second = await api.auth(); // A separate local tab has already published account B.
      await expect(api.logout(first.authRevision)).rejects.toMatchObject({ code: "status_changed" });
      expect(second.authRevision).not.toBe(first.authRevision);
      expect(state.loggedIn).toBe(true);
      state.account = first.email!;
      const restored = await api.auth();
      await expect(api.logout(first.authRevision)).rejects.toMatchObject({ code: "status_changed" });
      expect(commands.filter((cmd) => cmd.endsWith("logout"))).toHaveLength(0);
      expect(await api.logout(restored.authRevision)).toEqual({ provider, status: "signed_out" });
      expect(commands.filter((cmd) => cmd.endsWith("logout"))).toHaveLength(1);
    } finally { api.dispose(); }
  });

  it("does not mistake a Claude API key or an unsupported agy command for subscription authentication", async () => {
    const claude = fakeCli("claude");
    const agy = fakeCli("antigravity");
    try {
      claude.state.loggedIn = true;
      const subscription = await claude.api.auth();
      claude.state.authMethod = "api_key";
      await expect(claude.api.logout(subscription.authRevision)).rejects.toMatchObject({ code: "other_auth" });
      expect(await claude.api.auth()).toEqual({ provider: "claude", status: "other_auth" });
      expect(claude.commands).not.toContain("auth logout");
      agy.state.loggedIn = true;
      const supported = await agy.api.auth();
      const before = agy.commands.length;
      agy.state.version = "1.5.27";
      await expect(agy.api.logout(supported.authRevision)).rejects.toMatchObject({ code: "unsupported" });
      expect(await agy.api.auth()).toEqual({ provider: "antigravity", status: "unsupported" });
      await expect(agy.api.start()).rejects.toMatchObject({ code: "unsupported" });
      expect(agy.commands.slice(before)).toEqual(["--version", "--version", "--version"]);
    } finally { claude.api.dispose(); agy.api.dispose(); }
  });

  it("kills a stalled probe, excludes concurrent mutations, and never accepts a cancelled child's zero exit", async () => {
    const { api, state, stopped, notify } = fakeCli("antigravity");
    try {
      state.blocked = "login --status";
      expect(await api.auth()).toEqual({ provider: "antigravity", status: "unknown", code: "timeout" });
      expect(stopped).toHaveBeenCalledWith(state.blocked);
      state.blocked = "login";
      const starting = api.start();
      await expect(api.start()).rejects.toMatchObject({ code: "busy" });
      const { loginId } = await starting;
      await expect(api.logout()).rejects.toMatchObject({ code: "busy" });
      expect(api.cancel(loginId)).toEqual({ state: "cancelled" });
      expect(stopped).toHaveBeenCalledWith("login");
      await expect.poll(() => notify.mock.calls.length).toBe(1);
      expect((await api.auth()).busy).toBeUndefined();
      expect(api.status(loginId)).toEqual({ state: "cancelled" });
      expect(api.peek()?.status).toBe("signed_out");
    } finally { api.dispose(); }
  });

  it("moves an Antigravity sign-in from this machine's browser to a pasted code", async () => {
    const { api, state, commands } = fakeCli("antigravity");
    try {
      state.blocked = "login";
      const here = await api.start();
      expect(api.paste(here.loginId, "4/fixture-code")).toBe("not_found");
      api.cancel(here.loginId);
      const { loginId, verificationUri } = await api.start("code");
      expect(verificationUri).toBe("https://accounts.google.com/o/oauth2/auth?state=fixture");
      expect(commands).toContain("login --no-browser");
      expect(api.paste(loginId, "two\nlines")).toBe("invalid_code");
      expect(api.paste(loginId, "4/fixture-code")).toBe("accepted");
      await expect.poll(() => api.status(loginId)?.state).toBe("signed_in");
      expect(api.peek()?.status).toBe("signed_in");
    } finally { api.dispose(); }
  });

  it("extracts antigravity email with auth-method suffix and clears stale email and revision on omitted or unknown status", async () => {
    const { api, state } = fakeCli("antigravity");
    try {
      state.loggedIn = true;
      state.statusOutput = "\u001b[32mSigned in as agy-user@example.test (Google OAuth).\u001b[0m\n";
      const first = await api.auth();
      expect(first).toEqual({ provider: "antigravity", status: "signed_in", email: "agy-user@example.test", authRevision: expect.any(String) });
      expect(api.peek()?.email).toBe("agy-user@example.test");

      // Exit 0 with no extractable email keeps signed_in, drops the prior email, and invalidates the prior revision.
      state.statusOutput = "";
      const omitted = await api.auth();
      expect(omitted).toEqual({ provider: "antigravity", status: "signed_in", authRevision: expect.any(String) });
      expect(omitted.authRevision).not.toBe(first.authRevision);
      expect(api.peek()?.email).toBeUndefined();
      await expect(api.logout(first.authRevision)).rejects.toMatchObject({ code: "status_changed" });

      // Transitioning to another email and then to unknown must not retain the previous email or revision.
      state.statusOutput = "Signed in as next-user@example.test (Google OAuth).";
      const switched = await api.auth();
      expect(switched).toEqual({ provider: "antigravity", status: "signed_in", email: "next-user@example.test", authRevision: expect.any(String) });
      expect(switched.authRevision).not.toBe(omitted.authRevision);

      state.statusCode = 2;
      expect(await api.auth()).toEqual({ provider: "antigravity", status: "unknown", code: "failed" });
      expect(api.peek()?.email).toBeUndefined();
      await expect(api.logout(switched.authRevision)).rejects.toMatchObject({ code: "status_changed" });
    } finally { api.dispose(); }
  });
});


describe("Console account homes", () => {
  it("serializes browser login and cold startup, switches only the selected home and never takes over CLI tokens", async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "account-homes-"));
    const dataDir = fs.realpathSync.native(temp);
    const authService = createProviderAuthService({ authPath: path.join(dataDir, "auth.json") });
    const signedIn = new Map<string, string>();
    const starts = new Map<string, number>();
    const reads = new Map<string, number>();
    let codexRefreshes = 0;
    let inconclusive = false;
    const active = new Set<string>();
    const leaks: string[] = [];
    let complete!: () => void;
    let identity = "workspace-1";
    const open = () => createRuntimeHomes({
      dataDir: dataDir + path.sep, authService,
      resolveClaude: async () => "mock-claude",
      resolveAgy: async () => ({ command: "mock-agy", prefixArgs: [] }),
      resolveCodex: async () => ({ command: "mock-codex", prefixArgs: [] }),
      notify: vi.fn(), changed: vi.fn(), accountsChanged: vi.fn(),
      spawn({ command, args, env }) {
        const home = env.CODEX_HOME ?? env.CLAUDE_CONFIG_DIR ?? args[args.indexOf("--gemini-dir") + 1]!;
        if (!home.startsWith(path.join(dataDir, "agent-runtime") + path.sep) || env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || env.CLAUDE_SECURESTORAGE_CONFIG_DIR) leaks.push("bad environment");
        const child = Object.assign(new ChildProcess(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() });
        const finish = (code = 0) => { active.delete(home); child.emit("exit", code); child.emit("close", code); };
        if (command === "mock-claude") {
          queueMicrotask(() => {
            if (args[0] === "--version") child.stdout.write("2.1.346\n");
            if (args[1] === "login") { signedIn.set(home, identity); child.stdout.write("visit: https://claude.com/fixture\n"); }
            if (args[1] === "logout") signedIn.delete(home);
            if (args[1] === "status" && inconclusive) return finish(2);
            if (args[1] === "status") child.stdout.write(JSON.stringify({ loggedIn: signedIn.has(home), authMethod: signedIn.has(home) ? "claude.ai" : "none", email: `${signedIn.get(home)}@example.test` }));
            finish();
          });
          return child;
        }
        const overlapping = active.has(home);
        active.add(home);
        starts.set(home, (starts.get(home) ?? 0) + 1);
        child.stdin.on("finish", () => setImmediate(finish));
        child.stdin.on("data", (chunk) => {
          const { id, method, params } = JSON.parse(String(chunk));
          const write = (frame: unknown) => child.stdout.write(JSON.stringify(frame) + "\n");
          if (method === "initialized") return;
          let result: unknown;
          if (method === "initialize") result = command === "mock-agy" ? { protocolVersion: 1 } : { codexHome: home };
          else if (method === "account/login/start") {
            if (overlapping || (starts.get(home) ?? 0) < 2) leaks.push("login before cold start finished");
            result = params.type === "chatgptDeviceCode"
              ? { verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345", loginId: "private" }
              : { authUrl: "https://auth.openai.com/oauth/authorize", loginId: "private" };
            complete = () => {
              signedIn.set(home, identity);
              fs.writeFileSync(path.join(home, "auth.json"), "CLI-owned fixture");
              write({ method: "account/login/completed", params: { loginId: "private", success: true } });
            };
          } else if (method === "account/read") result = { account: signedIn.has(home) ? { type: "chatgpt", email: "member@example.test" } : null };
          else if (method === "account/logout") { signedIn.delete(home); result = {}; }
          else if (method === "account/rateLimits/read") {
            reads.set(home, (reads.get(home) ?? 0) + 1);
            if (codexRefreshes > 0) {
              codexRefreshes--;
              fs.appendFileSync(path.join(home, "auth.json"), "x");
            }
            result = { accountId: signedIn.get(home), rateLimits: { primary: { usedPercent: signedIn.get(home) === "workspace-1" ? 20 : 70 } } };
          }
          else throw new Error("unexpected CLI command");
          write({ id, result });
        });
        return child;
      },
    });
    let homes = open();
    try {
      const first = await homes.codex.start();
      await expect(homes.codex.start({ mode: "add" })).rejects.toMatchObject({ code: "busy" });
      complete();
      await expect.poll(() => homes.codex.status(first.loginId)?.state).toBe("signed_in");
      const one = await homes.resolve("codex");
      expect(one.home).toBe(path.join(dataDir, "agent-runtime", "codex", "accounts", one.accountId!));
      identity = "workspace-2";
      const abandoned = await homes.codex.start({ mode: "add" });
      expect(abandoned.userCode).toBe("");
      homes.codex.cancel(abandoned.loginId);
      const second = await homes.codex.start({ mode: "add" }, "code");
      expect(second).toMatchObject({ verificationUri: "https://auth.openai.com/codex/device", userCode: "ABCD-12345" });
      complete();
      await expect.poll(() => homes.codex.status(second.loginId)?.state).toBe("signed_in");
      const quota = createQuotaService(homes.collectors);
      const summary = await quota.getSummary();
      expect(summary.providers.codex.windows?.[0]?.usedPercent).toBe(20);
      expect(summary.codexAccounts?.rows[1]?.quota.windows?.[0]?.usedPercent).toBe(70);
      // A moving auth file proves neither identity nor sign-out. Keep the last reading.
      codexRefreshes = Infinity;
      fs.appendFileSync(path.join(one.home, "auth.json"), "x");
      await expect(homes.resolve("codex")).rejects.toMatchObject({ code: "failed", message: "session_failed" });
      const stale = await quota.getSummary({ forceProvider: "codex" });
      expect(stale.providers.codex).toMatchObject({ status: "stale", windows: [{ usedPercent: 20 }] });
      codexRefreshes = 0;
      expect(await homes.resolve("codex")).toEqual(one);
      const id = summary.codexAccounts!.rows[1]!.id;
      const revision = homes.revision("codex");
      await homes.codex.select(id);
      expect(homes.revision("codex")).toBeGreaterThan(revision);
      expect(JSON.stringify(summary)).not.toMatch(/workspace-|private|connectionKey/);
      const claude = await homes.claude.start();
      await expect.poll(() => homes.claude.status(claude.loginId)?.state).toBe("signed_in");
      const subscription = await homes.resolve("claude");
      await authService.setApiKey(ANTHROPIC_AUTH_PROVIDER_ID, "key-only");
      expect(await homes.resolve("anthropic")).toEqual({
        home: path.join(dataDir, "agent-runtime", "claude", "api-key"),
        apiKey: "key-only",
        accountKey: expect.stringMatching(/^anthropic:[0-9a-f]{16}$/),
      });
      expect(subscription.home).toMatch(/claude[/\\]accounts[/\\][0-9a-f]{12}$/);
      homes.dispose();
      starts.clear();
      reads.clear();
      homes = open();
      codexRefreshes = 1;
      const concurrent = await Promise.all(Array.from({ length: 3 }, () => Promise.all([homes.resolve("codex"), homes.resolve("antigravity")])));
      const [two, agy] = concurrent[0]!;
      expect(two.accountId).toBe(id);
      expect(two.home).not.toBe(one.home);
      expect(agy.home).toBe(path.join(dataDir, "agent-runtime", "antigravity", ".gemini"));
      expect(starts.get(agy.home)).toBe(1);
      expect(starts.get(two.home)).toBe(3); // warm-up, shared identity check and one shared retry
      expect(await homes.resolve("codex")).toEqual(two);
      expect(reads.get(two.home)).toBe(2);
      expect(await homes.resolve("claude")).toEqual(subscription);
      expect(leaks).toEqual([]);
      await homes.codex.logout(id);
      expect(signedIn.has(one.home)).toBe(true);
      expect(signedIn.has(two.home)).toBe(false);
      await expect(homes.resolve("codex")).rejects.toMatchObject({ code: "authentication-required" });
      await homes.codex.select(one.accountId!);
      const retry = await homes.codex.start({ mode: "reauth", id: one.accountId! });
      complete();
      await expect.poll(() => homes.codex.status(retry.loginId)?.code).toBe("account_mismatch");
      await expect(homes.resolve("codex")).rejects.toMatchObject({ code: "authentication-required" });
      identity = "workspace-1";
      const same = await homes.codex.start({ mode: "reauth", id: one.accountId! });
      complete();
      await expect.poll(() => homes.codex.status(same.loginId)?.state).toBe("signed_in");
      expect(await homes.resolve("codex")).toEqual(one);
      expect(fs.readFileSync(path.join(dataDir, "auth.json"), "utf8")).not.toMatch(/accessToken|refreshToken|private/);

      // An external CLI login can change workspace without changing the displayed email.
      signedIn.set(one.home, "external-workspace");
      fs.writeFileSync(path.join(one.home, "auth.json"), "different CLI-owned fixture");
      await expect(homes.resolve("codex")).rejects.toMatchObject({ code: "authentication-required" });
      const replaced = await homes.collectors.listCodexAccounts();
      expect(replaced.rows[0]?.needsLogin).toBe(true);
      await expect(homes.codex.select(one.accountId!)).rejects.toThrow("account_not_found");

      const handle = (await homes.collectors.listClaudeAccounts()).rows[0]!;
      // A check without an answer is neither a sign-in nor a sign-out, and never retires the account.
      inconclusive = true;
      await expect(homes.resolve("claude")).rejects.toMatchObject({ code: "failed" });
      expect(await homes.collectors.fetchClaude(handle)).toEqual({ status: "error" });
      inconclusive = false;
      expect(await homes.resolve("claude")).toEqual(subscription);
      // Usage is read without any opt-in, but a token this fixture never writes cannot be read. The signed-in account and its models stay usable.
      expect(await homes.collectors.fetchClaude(handle)).toEqual({ status: "error" });
      for (const quotaStatus of ["error", "expired", "signed_out"] as const) {
        const statuses = { claude: cliAvailability(homes.claude.peek(), { status: quotaStatus })?.status };
        expect(await createModelRosterHost({ readProviderStatuses: () => statuses }).personModel("agent", "opus")).toHaveProperty("row");
      }
      // Usage belongs to the original identity, not whoever happens to be in its home now.
      signedIn.set(subscription.home, "other");
      expect(await homes.collectors.fetchClaude(handle)).toEqual({ status: "signed_out" });
      expect(await homes.claude.auth()).toMatchObject({ status: "signed_out" });
      await expect(homes.resolve("claude")).rejects.toMatchObject({ code: "authentication-required" });
    } finally {
      homes.dispose();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
