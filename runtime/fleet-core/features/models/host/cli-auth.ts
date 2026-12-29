import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ProviderDto } from "@fleet-console/protocol/features/models/shared/quota";
import os from "node:os";
import { isSupportedAgyVersion, parseAgyVersion, withAgyAutoUpdateDisabled } from "@fleet-console/agent-runtime/antigravity";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import { accountIdentity, accountEmail, ANTIGRAVITY_CODE_LOGIN, CLAUDE_LOGIN_TIMEOUT_MS, claudeLoginEnv, createClaudeCliLogin, createLoginSessions } from "@fleet-console/models";
import type { CliAuthProvider, CliAuthState, LoginMethod } from "@fleet-console/protocol/features/models/shared/oauth";
import { isCliRuntimeVersion, type CliRuntimeVersion } from "@fleet-console/protocol/features/models/shared/cli-runtimes";
import { isVersionGreater } from "../../updates/runtime/version-check.js";

export const CLAUDE_MIN_VERSION = "2.1.41";

export function parseClaudeCliVersion(text: string): CliRuntimeVersion | null {
  const version = /^(\d+\.\d+\.\d+)(?:\s|$)/.exec(text.trim())?.[1];
  return isCliRuntimeVersion(version) ? version : null;
}

interface Executable { readonly command: string; readonly prefixArgs: readonly string[] }
interface CliAuthDeps {
  readonly provider: CliAuthProvider;
  readonly resolve: () => Promise<Executable | undefined>;
  readonly spawn: ClaudeProcessSpawner;
  readonly env: NodeJS.ProcessEnv;
  readonly acceptLogin?: (state: CliAuthState, signal: AbortSignal, identity?: string) => Promise<void>;
  readonly reauth?: boolean;
  readonly changed: (state: CliAuthState) => void;
  readonly notify: () => void;
  readonly commandTimeoutMs?: number;
  readonly loginTimeoutMs?: number;
}

type Failure = "busy" | "missing" | "unsupported" | "failed" | "timeout" | "other_auth" | "status_changed";
export class CliAuthError extends Error {
  constructor(readonly code: Failure) { super(code); }
}

// A usage read says nothing about a CLI's signed-in account, and a failed one must never hide or refuse its models.
export function cliAvailability(state: CliAuthState | undefined, quota?: ProviderDto): ProviderDto | undefined {
  if (state?.status === "signed_out" || state?.status === "other_auth") return { status: "signed_out" };
  if (state?.status === "signed_in" && (!quota || quota.status === "signed_out" || quota.status === "not_connected"
    || (state.provider === "claude" && quota.status === "expired"))) return { status: "ok" };
  return quota;
}

const ANTIGRAVITY_STATUS_LINE = /^(?:(?:logged|signed) in as:?[ \t]+|email:[ \t]*)([^\s]+?)(?:[ \t]+\([^()\r\n]+\))?\.?$/i;
const ANTIGRAVITY_SINGLE_LINE = /^(?:(?:logged|signed) in as:?[ \t]+|email:[ \t]*)?([^\s]+?)(?:[ \t]+\([^()\r\n]+\))?\.?$/i;

function parseAntigravityEmail(stdout: string, stderr: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const lines = `${stdout}\n${stderr}`.replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return undefined;
  const [single] = lines;
  if (lines.length === 1 && single !== undefined) return accountEmail(ANTIGRAVITY_SINGLE_LINE.exec(single)?.[1]);
  const matches = lines
    .map((line) => accountEmail(ANTIGRAVITY_STATUS_LINE.exec(line)?.[1]))
    .filter((email): email is string => email !== undefined);
  return matches.length === 1 ? matches[0] : undefined;
}

function parseStatus(provider: CliAuthProvider, { code, stdout, stderr }: CommandResult): CliAuthState & { identity?: string } {
  const unknown = { provider, status: "unknown", code: "failed" } as const;
  if (provider === "antigravity") {
    if (code === 1) return { provider, status: "signed_out" };
    if (code !== 0) return unknown;
    // The documented exit status, not the human-readable wording, decides authentication.
    const email = parseAntigravityEmail(stdout, stderr);
    return { provider, status: "signed_in", ...(email ? { email } : {}) };
  }
  try {
    const value: unknown = JSON.parse(stdout);
    if (!value || typeof value !== "object" || Array.isArray(value)) return unknown;
    const { loggedIn, authMethod, email: raw, orgId } = value as Record<string, unknown>;
    if (loggedIn === false && (code === 1 || code === 0) && (authMethod === undefined || authMethod === "none")) return { provider, status: "signed_out" };
    if (code !== 0 || loggedIn !== true || typeof authMethod !== "string" || !authMethod || authMethod === "none") return unknown;
    if (authMethod !== "claude.ai") return { provider, status: "other_auth" };
    const email = accountEmail(raw);
    const org = typeof orgId === "string" && orgId.trim() ? orgId.trim() : undefined;
    const identity = email && accountIdentity(org ? `${email}\0${org}` : email);
    return { provider, status: "signed_in", ...(email ? { email, identity } : {}) };
  } catch { return unknown; }
}

interface CommandResult { code: number | null; stdout: string; stderr: string }

/** Only the owned process port can start a child. Do not pass the CLI's text to errors or diagnostics. */
export function runAuthCommand(child: ChildProcess, signal: AbortSignal, timeoutMs: number, capture: boolean): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    let stdout = "", stderr = "";
    let done = false;
    const finish = (error?: Failure, code: number | null = null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (error) reject(new CliAuthError(error));
      else resolve({ code, stdout, stderr });
    };
    const terminate = (reason: Failure) => {
      if (done) return;
      finish(reason);
      try {
        if ("killGroup" in child && typeof child.killGroup === "function") child.killGroup("SIGKILL");
        else child.kill("SIGKILL");
      } catch { /* already gone */ }
    };
    const abort = () => terminate(signal.aborted ? "failed" : "timeout");
    const timer = setTimeout(abort, timeoutMs);
    timer.unref?.();
    signal.addEventListener("abort", abort, { once: true });
    for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.on("error", () => undefined);
    child.on("error", () => finish("failed"));
    child.once("close", (code) => finish(undefined, code));
    child.stdin?.end();
    if (capture) {
      child.stdout?.setEncoding("utf8").on("data", (data: string) => {
        if (stdout.length + data.length > 65536) terminate("failed");
        else stdout += data;
      });
      child.stderr?.setEncoding("utf8").on("data", (data: string) => { stderr = (stderr + data).slice(0, 4096); });
    } else {
      child.stdout?.resume(); child.stderr?.resume();
    }
  });
}

/** One controller per CLI and Console. Status reads coalesce; a mutation owns both of its status checks. */
export function createCliAuth(deps: CliAuthDeps) {
  const { provider } = deps;
  const lifetime = new AbortController();
  const loginTimeout = deps.loginTimeoutMs ?? CLAUDE_LOGIN_TIMEOUT_MS;
  const inherited = deps.env;
  const env = provider === "claude" ? claudeLoginEnv(inherited) : withAgyAutoUpdateDisabled(inherited);
  let current: CliAuthState | undefined;
  let authRevision: string | undefined;
  let identity: string | undefined;
  let lastCheck = 0;
  let reading: Promise<CliAuthState> | undefined;
  let busy: CliAuthState["busy"];
  let executable: Executable | undefined;
  let canPaste = false;
  let verified = false;
  let lastLogin: string | undefined;
  let settled: Promise<void> | undefined;
  let settle: (() => void) | undefined;

  function command(exe: Executable, args: string[], signal = lifetime.signal, capture = true, timeout = deps.commandTimeoutMs ?? 5_000) {
    signal.throwIfAborted();
    const child = deps.spawn({ command: exe.command, args: [...exe.prefixArgs, ...args], cwd: os.tmpdir(), env });
    return runAuthCommand(child, signal, timeout, capture);
  }

  async function resolve(): Promise<Executable> {
    const exe = await deps.resolve();
    if (!exe) throw new CliAuthError("missing");
    const result = await command(exe, ["--version"]);
    if (result.code !== 0) throw new CliAuthError("failed");
    const text = `${result.stdout}\n${result.stderr}`.trim();
    if (provider === "antigravity") {
      const version = parseAgyVersion(text);
      if (!version || !isSupportedAgyVersion(version)) throw new CliAuthError("unsupported");
    } else {
      const version = parseClaudeCliVersion(text);
      if (!version || isVersionGreater(CLAUDE_MIN_VERSION, version)) throw new CliAuthError("unsupported");
      canPaste = !isVersionGreater("2.1.126", version);
    }
    return exe;
  }

  function observe({ identity: observed, ...next }: CliAuthState & { identity?: string }): CliAuthState {
    lastCheck = Date.now();
    // An inconclusive status invalidates open confirmations and clears any cached email,
    // without discarding the last roster decision.
    if (next.status === "unknown" || next.status === "missing" || next.status === "unsupported") {
      authRevision = undefined;
      if (current?.email !== undefined) {
        const { email: _stale, ...rest } = current;
        current = rest;
      }
      return next;
    }
    const previous = current;
    const changed = previous?.status !== next.status || previous.email !== next.email || observed !== identity;
    identity = observed;
    // Bind a confirmation to the observed sign-in, not to the most recent tab to read it.
    // Without a reported identity we cannot detect a direct signed-in → signed-in replacement.
    if (changed) authRevision = undefined;
    if (next.status === "signed_in") authRevision ??= randomUUID();
    current = next;
    if (changed) {
      deps.changed(next);
      if (previous && !busy) deps.notify();
    }
    return authRevision ? { ...next, authRevision } : next;
  }

  async function probe(exe?: Executable, signal = lifetime.signal): Promise<CliAuthState> {
    let next: CliAuthState;
    try {
      const target = exe ?? await resolve();
      next = parseStatus(provider, await command(target, provider === "claude" ? ["auth", "status", "--json"] : ["login", "--status"], signal));
    } catch (error) {
      const code = error instanceof CliAuthError ? error.code : "failed";
      next = code === "missing" || code === "unsupported" ? { provider, status: code } : { provider, status: "unknown", code: code === "timeout" ? code : "failed" };
    }
    return signal.aborted || lifetime.signal.aborted ? next : observe(next);
  }

  function view(state: CliAuthState): CliAuthState {
    return busy ? { ...state, busy } : state;
  }

  async function auth(): Promise<CliAuthState> {
    if (busy) return view(current ?? { provider, status: "unknown" });
    reading ??= probe().finally(() => { reading = undefined; });
    return view(await reading);
  }

  function release() {
    busy = undefined;
    executable = undefined;
    settle?.();
    // Cancelling or failing also ends the busy state, even when the account did not change.
    if (!lifetime.signal.aborted) deps.notify();
  }
  async function begin(action: NonNullable<typeof busy>, confirmedRevision?: string) {
    if (busy) throw new CliAuthError("busy");
    if (action === "logout" && (!confirmedRevision || confirmedRevision !== authRevision)) {
      throw new CliAuthError("status_changed");
    }
    busy = action;
    try {
      await reading;
      executable = await resolve();
      const status = await probe(executable);
      if (status.status === "unknown") throw new CliAuthError(status.code ?? "failed");
      if (status.status === "other_auth") throw new CliAuthError("other_auth");
      const confirmed = status.status === "signed_in" && status.authRevision === confirmedRevision;
      if (action === "logout" ? !confirmed : status.status !== "signed_out" && !deps.reauth) throw new CliAuthError("status_changed");
      return executable;
    } catch (error) {
      release();
      throw error instanceof CliAuthError ? error : new CliAuthError("failed");
    }
  }

  async function verify(signal: AbortSignal) {
    const state = await probe(executable, signal);
    if (state.status === "signed_in" && !signal.aborted) await deps.acceptLogin?.(state, signal, identity);
    verified = !signal.aborted;
    return state.status === "signed_in";
  }
  function onSettled() {
    if (verified || lifetime.signal.aborted) release();
    else void probe(executable).finally(release);
  }
  // The CLI shows a page and reads the code from stdin, so any computer's browser can finish it.
  const code = createClaudeCliLogin({
    resolveExecutable: () => executable?.command, env: () => env,
    spawn: (request) => deps.spawn({ ...request, args: [...(executable?.prefixArgs ?? []), ...request.args], cwd: os.tmpdir() }),
    verify, onSettled, timeoutMs: loginTimeout,
    ...(provider === "claude" ? { pasteSupported: () => canPaste } : { dialect: ANTIGRAVITY_CODE_LOGIN }),
  });
  const browser = createLoginSessions({ onSettled });
  async function open(exe: Executable, method?: LoginMethod) {
    if (provider === "claude" || method === "code") return code.start();
    // agy opens its own browser. No URL, code or CLI output crosses the boundary.
    let result: Promise<boolean>;
    return browser.start(provider, {
      async start(signal) {
        result = command(exe, ["login"], signal, false, loginTimeout + 1_000).then(({ code }) => code === 0, () => false);
        return { verificationUri: "", userCode: "", expiresAt: Date.now() + loginTimeout, interval: 1 };
      },
      async wait(signal) {
        if (!await result) throw new CliAuthError("failed");
        return { state: await verify(signal) ? "signed_in" : "failed" };
      },
    });
  }
  const status = (id: string) => code.status(id) ?? browser.status(id);
  return {
    auth,
    // A private digest of the CLI account and organization. Never included in the browser state.
    identity: () => identity,
    peek() {
      // Once a local view has checked authentication, keep a cached logout from permanently
      // blocking an external sign-in. No probes at startup or per-model command fan-out.
      if (current && !busy && !reading && !lifetime.signal.aborted && Date.now() - lastCheck >= 60_000) {
        void auth().catch(() => undefined);
      }
      return current;
    },
    async start(method?: LoginMethod) {
      // A cancelled CLI still has to exit. Wait for it so a person can switch methods at once.
      if (busy === "login" && lastLogin && status(lastLogin)?.state !== "pending") await settled;
      const exe = await begin("login");
      verified = false;
      settled = new Promise((resolve) => { settle = resolve; });
      try {
        const started = await open(exe, method);
        lastLogin = started.loginId;
        return started;
      } catch {
        release();
        throw new CliAuthError("failed");
      }
    },
    status,
    cancel: (id: string) => code.cancel(id) ?? browser.cancel(id),
    paste: (id: string, value: unknown) => provider === "claude" && !canPaste ? "not_pending" as const : code.paste(id, value),
    async logout(confirmedRevision?: string) {
      const exe = await begin("logout", confirmedRevision);
      try {
        let failure: unknown;
        try {
          const { code } = await command(exe, provider === "claude" ? ["auth", "logout"] : ["logout"], lifetime.signal, false);
          if (code !== 0) failure = new CliAuthError("failed");
        } catch (error) { failure = error instanceof CliAuthError ? error : new CliAuthError("failed"); }
        const state = await probe(exe);
        if (failure) throw failure;
        if (state.status !== "signed_out") throw new CliAuthError(state.code ?? "failed");
        return state;
      } finally { release(); }
    },
    dispose() { lifetime.abort(); code.dispose(); browser.dispose(); settle?.(); },
  };
}
