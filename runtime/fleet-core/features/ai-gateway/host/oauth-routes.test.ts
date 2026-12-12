import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { createCliAuth, cliAvailability } from "./cli-auth.js";
import { buildModelRoster } from "./model-roster.js";
import type { CliAuthProvider } from "@fleet-console/protocol/features/ai-gateway/shared/oauth";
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
    const req = { method, url: `/api/v1/ai-gateway/oauth/claude${route}`, headers: { "content-type": "application/json" }, body } as unknown as IncomingMessage;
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
    expect((await remote.call("POST", "/logout", { confirmed: true })).write?.status).toBe(403);
    expect(target.auth).not.toHaveBeenCalled();
    const test = mount(target);
    for (const body of [{}, { confirmed: false }, { confirmed: true, extra: 1 }]) {
      expect((await test.call("POST", "/logout", body)).write?.status).toBe(400);
    }
    expect(target.logout).not.toHaveBeenCalled();
    expect((await test.call("POST", "/logout", { confirmed: true })).write).toEqual({ status: 200, payload: signedOut });
    expect(target.logout).toHaveBeenCalledOnce();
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
  };
  const stopped = vi.fn();
  const api = createCliAuth({
    provider, env: {}, changed, notify, commandTimeoutMs: 100, loginTimeoutMs: 4000,
    ...(provider === "claude" ? { usageConnected: async () => false } : {}),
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
          child.stderr.write(`Signed in as ${state.account}.`);
          if (!state.loggedIn) return close(1);
        } else if (cmd === "login" || cmd === "auth login") {
          if (cmd === "auth login") child.stdout.write("visit: https://claude.com/fixture\n");
          else child.stdout.write("private");
          state.loggedIn = true;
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
  it("confirms browser login and actual CLI logout, keeping usage consent independent and the roster current", async () => {
    for (const provider of ["claude", "antigravity"] as const) {
      const { api, commands, state, changed, notify } = fakeCli(provider);
      try {
        const consent = provider === "claude" ? { usageConnected: false } : {};
        const loggedOut = { provider, status: "signed_out", ...consent };
        expect(await Promise.all([api.auth(), api.auth()])).toEqual([loggedOut, loggedOut]);
        expect(commands).toHaveLength(2);
        const visible = () => buildModelRoster("launch", { [provider]: cliAvailability(api.peek(), { status: "not_connected" })?.status }).some((group) => group.id === `gateway:${provider}`);
        expect(visible()).toBe(false);
        const start = await api.start();
        if (provider === "antigravity") expect(start.verificationUri).toBe("");
        await expect.poll(() => api.status(start.loginId)?.state).toBe("signed_in");
        expect(visible()).toBe(true);
        expect(await api.auth()).toEqual({ provider, status: "signed_in", email: state.account, ...consent });
        expect(changed).toHaveBeenCalledTimes(2);
        expect(notify).toHaveBeenCalledOnce();
        state.logoutWorks = false;
        await expect(api.logout()).rejects.toMatchObject({ code: "failed" });
        expect(notify).toHaveBeenCalledTimes(2);
        expect(visible()).toBe(true);
        state.account = "replacement@example.org";
        await expect(api.logout()).rejects.toMatchObject({ code: "status_changed" });
        state.logoutWorks = true;
        expect(await api.logout()).toEqual({ provider, status: "signed_out" });
        expect(commands.filter((x) => x.endsWith("logout"))).toEqual(Array(2).fill(provider === "claude" ? "auth logout" : "logout"));
        expect(visible()).toBe(false);
        state.loggedIn = true;
        state.account = "not an account private@test.example";
        expect(await api.auth()).toEqual({ provider, status: "signed_in", ...consent });
        expect(visible()).toBe(true);
      } finally { api.dispose(); }
    }
  });

  it("does not mistake a Claude API key or an unsupported agy command for subscription authentication", async () => {
    const claude = fakeCli("claude");
    const agy = fakeCli("antigravity");
    try {
      claude.state.loggedIn = true;
      claude.state.authMethod = "api_key";
      expect(await claude.api.auth()).toEqual({ provider: "claude", status: "other_auth", usageConnected: false });
      await expect(claude.api.logout()).rejects.toMatchObject({ code: "other_auth" });
      expect(claude.commands).not.toContain("auth logout");
      agy.state.version = "1.5.27";
      expect(await agy.api.auth()).toEqual({ provider: "antigravity", status: "unsupported" });
      await expect(agy.api.start()).rejects.toMatchObject({ code: "unsupported" });
      expect(agy.commands).toEqual(["--version", "--version"]);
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
});
