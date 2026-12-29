import path from "node:path";
import { createServer } from "node:net";
import { isolatedAgentEnv, RuntimeError, startStdioProcess, StdioRpc } from "@fleet-console/agent-runtime";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import { withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { CodexExecutable } from "@fleet-console/agent-runtime/codex";
import { accountEmail, accountIdentity, object, parseCodexUsage, parseResetCredits } from "@fleet-console/models";
import type { LoginMethod } from "@fleet-console/protocol/features/models/shared/oauth";
import { CliAuthError } from "./cli-auth.js";

interface CliTarget {
  readonly executable: CodexExecutable;
  readonly spawn: ClaudeProcessSpawner;
  readonly home: string;
  readonly signal: AbortSignal;
}

// Codex tries to displace another login on 1455. Refuse instead, including a login started outside this Console.
let loggingIn = false;
export async function lockCodexLogin() {
  if (loggingIn) throw new CliAuthError("busy");
  loggingIn = true;
  const release = () => { loggingIn = false; };
  try {
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen({ host: "127.0.0.1", port: 1455, exclusive: true }, () => probe.close(() => resolve()));
    });
    return release;
  } catch {
    release();
    throw new CliAuthError("busy");
  }
}

/** Short-lived, Console-owned RPCs. No thread, turn, MCP session, raw CLI diagnostics or credential payload. */
export async function openAccountRpc(target: CliTarget, provider: "codex" | "antigravity") {
  const { executable, home, signal } = target;
  signal.throwIfAborted();
  const codex = provider === "codex";
  const env = isolatedAgentEnv(process.env);
  const args = codex
    ? ["app-server", "--disable", "shell_snapshot", "-c", 'cli_auth_credentials_store="file"', "-c", 'mcp_oauth_credentials_store="file"']
    : ["acp", "--stdio", "--disable-telemetry", "--gemini-dir", home];
  const child = startStdioProcess(target.spawn, {
    command: executable.command, args: [...executable.prefixArgs, ...args], cwd: home,
    env: codex ? { ...env, CODEX_HOME: home } : withAgyAutoUpdateDisabled(env),
  });
  let complete!: (value: Record<string, unknown>) => void;
  const completed = new Promise<Record<string, unknown>>((resolve) => { complete = resolve; });
  const failed = () => new RuntimeError("failed", "CLI account operation failed.");
  const rpc = new StdioRpc(child, (method, params, id) => {
    if (id !== undefined) rpc.unsupported(id);
    else if (method === "account/login/completed") complete(params);
  }, () => complete({}), { disconnected: failed, rpcError: failed });
  const close = () => {
    signal.removeEventListener("abort", abort);
    rpc.end();
    return child.close();
  };
  const abort = () => { void close(); };
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 10_000);
  try {
    const clientInfo = { name: "fleet", version: "1.0.0" };
    const result = await rpc.call("initialize", codex ? { clientInfo, capabilities: { experimentalApi: false } } : { protocolVersion: 1, clientCapabilities: {}, clientInfo });
    if (codex) {
      if (typeof result.codexHome !== "string" || !path.isAbsolute(result.codexHome) || path.relative(home, result.codexHome)) throw new CliAuthError("failed");
      rpc.notify("initialized");
    } else if (result.protocolVersion !== 1) throw new CliAuthError("unsupported");
  } catch (error) {
    await close();
    throw error;
  } finally { clearTimeout(timeout); }
  return {
    close,
    /** The browser flow returns to this machine's localhost. `code` asks for a code to enter in any computer's browser. */
    async startLogin(method?: LoginMethod) {
      const deadline = setTimeout(abort, 10_000);
      const info = await rpc.call("account/login/start", { type: method === "code" ? "chatgptDeviceCode" : "chatgpt" }).finally(() => clearTimeout(deadline));
      const url = new URL(String(method === "code" ? info.verificationUrl : info.authUrl));
      if (url.origin !== "https://auth.openai.com" || url.username || url.password || typeof info.loginId !== "string") throw new CliAuthError("failed");
      const userCode = method === "code" ? info.userCode : "";
      if (typeof userCode !== "string" || (method === "code" && !/^[A-Za-z0-9-]{4,32}$/.test(userCode))) throw new CliAuthError("failed");
      return {
        url: url.href,
        userCode,
        async wait() {
          const done = await completed;
          if (done.loginId !== info.loginId || done.success !== true) throw new CliAuthError("failed");
        },
      };
    },
    async logout() { await rpc.call("account/logout", {}); },
    async account() {
      const { account } = await rpc.call("account/read", { refreshToken: false });
      if (account === null) return undefined;
      const user = object(account);
      if (user?.type !== "chatgpt") throw new CliAuthError("other_auth");
      return { email: accountEmail(user.email) };
    },
    async rates() {
      const result = await rpc.call("account/rateLimits/read", {});
      if (!object(result.rateLimits)) throw new CliAuthError("failed");
      const identity = typeof result.accountId === "string" && result.accountId ? accountIdentity(result.accountId) : undefined;
      const credits = parseResetCredits(result.rateLimitResetCredits);
      return { identity, quota: { status: "ok" as const, ...parseCodexUsage(result), ...(credits ? { credits } : {}), fetchedAt: Date.now() } };
    },
  };
}
