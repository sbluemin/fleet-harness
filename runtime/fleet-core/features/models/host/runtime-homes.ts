import { CONSOLE_DATA_DIRECTORIES } from "@fleet-console/protocol/lifecycle/console-data";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { isolatedAgentEnv, RuntimeError } from "@fleet-console/agent-runtime";
import type { ClaudeProcessSpawner } from "@fleet-console/agent-runtime/claude";
import { locateCodexExecutable, type CodexExecutable } from "@fleet-console/agent-runtime/codex";
import {
  ANTHROPIC_AUTH_PROVIDER_ID, createLoginSessions, createRuntimeAccountStore,
  fetchClaudeUsage, newRuntimeAccount, readBoundedFile,
  type AccountProvider, type AuthService, type RuntimeAccount, type RuntimeAccounts,
} from "@fleet-console/models";
import type { CliAuthState, CodexLoginIntent, LoginMethod, LoginStatus } from "@fleet-console/protocol/features/models/shared/oauth";
import { agyAuthEnv } from "../../quota/host/antigravity-usage.js";
import { CliAuthError, createCliAuth, runAuthCommand } from "./cli-auth.js";
import { lockCodexLogin, openAccountRpc } from "./account-rpc.js";

type Provider = AccountProvider | "antigravity" | "anthropic";
type PluginProvider = "codex" | "antigravity";
type Pin = Pick<RuntimeAccount, "id" | "connectionKey">;
type ExecutableResolver = () => Promise<CodexExecutable | undefined>;
interface HomeDeps {
  readonly dataDir: string;
  readonly authService: AuthService;
  readonly spawn: ClaudeProcessSpawner;
  readonly resolveAgy: ExecutableResolver;
  readonly resolveCodex?: ExecutableResolver;
  readonly resolveClaude: () => Promise<string | null | undefined>;
  readonly changed: (state: CliAuthState) => void;
  readonly notify: () => void;
  readonly accountsChanged: () => void;
}

/** Resolve the slot once, then refuse aliases *within* it. Claude hashes this exact string on macOS. */
function directory(base: string, ...parts: string[]) {
  let home = base;
  for (const part of parts) {
    if (!/^[a-z0-9-]+$/.test(part) && part !== ".gemini") throw new CliAuthError("failed");
    home = path.join(home, part);
    try { mkdirSync(home, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    if (!lstatSync(home).isDirectory() || path.relative(home, realpathSync.native(home)) !== "") throw new CliAuthError("failed");
  }
  return home;
}

function selected(snapshot: RuntimeAccounts) {
  return snapshot.rows.find((row) => row.id === snapshot.selectedId);
}

export type RuntimeHomes = ReturnType<typeof createRuntimeHomes>;

export function createRuntimeHomes(deps: HomeDeps) {
  mkdirSync(deps.dataDir, { recursive: true, mode: 0o700 });
  const base = realpathSync.native(deps.dataDir);
  const root = (...parts: string[]) => directory(base, CONSOLE_DATA_DIRECTORIES.agentRuntime, ...parts);
  const accountHome = (provider: AccountProvider, row: RuntimeAccount) => root(provider, "accounts", row.id);
  const accounts = createRuntimeAccountStore(deps.authService);
  const revisions = { claude: 0, anthropic: 0, codex: 0, antigravity: 0 };
  const invalidate = (provider: Provider) => { revisions[provider]++; };
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const initializations = new Map<string, Promise<void>>();
  const resolveCodex = deps.resolveCodex ?? (async () => locateCodexExecutable({ env: process.env }));
  const resolveClaude = async () => {
    const command = await deps.resolveClaude();
    return command ? { command, prefixArgs: [] } : undefined;
  };
  async function open(provider: PluginProvider, home: string) {
    const executable = await (provider === "codex" ? resolveCodex() : deps.resolveAgy());
    if (!executable) throw new CliAuthError("missing");
    return openAccountRpc({ executable, spawn: deps.spawn, home, signal }, provider);
  }
  // A cold Codex skill tree or agy SQLite database cannot safely be opened in parallel. Wait for
  // the initializing process (including its workers) to exit, and retry on a subsequent call after failure.
  async function warm(provider: PluginProvider, home: string) {
    signal.throwIfAborted();
    if (!initializations.has(home)) {
      const ready = open(provider, home).then((cli) => cli.close()).catch((error) => {
        initializations.delete(home);
        throw error;
      });
      initializations.set(home, ready);
    }
    await initializations.get(home);

    return home;
  }
  const agyRoot = root("antigravity");
  const agyHome = () => root("antigravity", ".gemini");
  async function antigravityHome() {
    await warm("antigravity", agyHome());
    return agyRoot;
  }
  const antigravity = createCliAuth({
    provider: "antigravity", env: agyAuthEnv(process.env, agyRoot), spawn: deps.spawn, notify: deps.notify,
    resolve: async () => { await antigravityHome(); return deps.resolveAgy(); },
    changed(state) { invalidate("antigravity"); deps.changed(state); },
  });
  const claudeControllers = new Map<string, ReturnType<typeof createCliAuth>>();
  let currentClaude: RuntimeAccount | undefined;
  let pendingClaude: ((state: CliAuthState, signal: AbortSignal, identity?: string) => Promise<void>) | undefined;
  function claudeFor(row: RuntimeAccount) {
    const home = accountHome("claude", row);
    let controller = claudeControllers.get(home);
    if (!controller) {
      controller = createCliAuth({
        provider: "claude", resolve: resolveClaude, spawn: deps.spawn, reauth: true,
        env: { ...isolatedAgentEnv(process.env), CLAUDE_CONFIG_DIR: home },
        notify: deps.notify,
        changed(state) {
          if (currentClaude?.id === row.id) { invalidate("claude"); deps.changed(state); }
        },
        async acceptLogin(state, signal, identity) {
          if (!pendingClaude) throw new CliAuthError("failed");
          await pendingClaude(state, signal, identity);
        },
      });
      claudeControllers.set(home, controller);
    }
    return controller;
  }
  async function list(provider: AccountProvider) {
    const snapshot = await accounts.list(provider);
    if (provider === "claude") currentClaude = selected(snapshot);
    return snapshot;
  }
  async function save(provider: AccountProvider, snapshot: RuntimeAccounts, rows: readonly RuntimeAccount[], selectedId: string | null) {
    signal.throwIfAborted();
    await accounts.save(provider, snapshot, rows, selectedId);
    if (provider === "claude") currentClaude = rows.find((row) => row.id === selectedId);
    if (selectedId !== snapshot.selectedId || selected(snapshot)?.connectionKey !== rows.find((row) => row.id === selectedId)?.connectionKey) invalidate(provider);
    deps.accountsChanged();
    deps.notify();
  }
  async function withCodex<T>(row: RuntimeAccount, action: (cli: Awaited<ReturnType<typeof open>>) => Promise<T>) {
    const home = accountHome("codex", row);
    await warm("codex", home);
    const cli = await open("codex", home);
    try { return await action(cli); } finally { await cli.close(); }
  }
  // Retire the binding, not the external login. Never log out another person or silently
  // attach their quota to the old account. A concurrent reauthentication supersedes this check.
  async function retire(provider: AccountProvider, row: RuntimeAccount) {
    const snapshot = await list(provider);
    if (!snapshot.rows.some((item) => item.connectionKey === row.connectionKey && !item.needsLogin)) return;
    await save(provider, snapshot, snapshot.rows.map((item) => item.connectionKey === row.connectionKey
      ? { ...item, needsLogin: true, connectionKey: randomUUID() } : item), snapshot.selectedId);
  }
  const signedOut = { provider: "claude", status: "signed_out" } as const;
  async function checkClaude(row: RuntimeAccount): Promise<CliAuthState> {
    const api = claudeFor(row);
    const state = await api.auth();
    if (!await pinned("claude", row)) return signedOut;
    // A login or logout in progress says nothing about the account yet.
    if (state.busy) return { provider: "claude", status: "unknown", busy: state.busy };
    if (state.status === "signed_in" && row.identity && row.identity === api.identity()) return state;
    if (state.status === "signed_in" || state.status === "signed_out" || state.status === "other_auth") {
      await retire("claude", row);
      return signedOut;
    }
    return state;
  }

  // Codex owns auth.json. Observe only file metadata, never its contents. A cold or replaced
  // file needs a fresh CLI check; unchanged homes can reuse the last verified binding.
  function stamp(home: string) {
    const file = lstatSync(path.join(home, "auth.json"), { bigint: true, throwIfNoEntry: false });
    if (file && !file.isFile()) throw new CliAuthError("failed");
    return file && `${file.dev}:${file.ino}:${file.ctimeNs}:${file.mtimeNs}:${file.size}`;
  }
  const verifiedCodex = new Map<string, string>();
  const checking = new Map<string, ReturnType<typeof inspectCodex>>();
  async function inspectCodex(row: RuntimeAccount) {
    const home = accountHome("codex", row);
    // Share the retry with all callers. A refresh can invalidate even a negative answer.
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = stamp(home);
      const result = await withCodex(row, async (cli) => {
        const user = await cli.account();
        if (!user || !row.email || row.email.toLowerCase() !== user.email?.toLowerCase()) return;
        const rates = await cli.rates();
        if (row.identity && rates.identity === row.identity) return rates.quota;
      });
      if (!await pinned("codex", row)) return;
      const after = stamp(home);
      if (before !== after) continue;
      if (!result) {
        await retire("codex", row);
        return;
      }
      if (after) verifiedCodex.set(row.connectionKey, after);
      return result;
    }
    return { status: "error" as const };
  }
  async function checkCodex(row: RuntimeAccount, quota = false) {
    const key = row.connectionKey;
    const current = stamp(accountHome("codex", row));
    if (!checking.has(key)) {
      if (!quota && current && current === verifiedCodex.get(key)) return { status: "ok" as const };
      checking.set(key, inspectCodex(row).finally(() => checking.delete(key)));
    }
    return checking.get(key);
  }
  async function verified(provider: AccountProvider, row: RuntimeAccount) {
    if (provider === "codex") {
      const result = await checkCodex(row);
      if (result?.status === "error") throw new CliAuthError("status_changed");
      return result?.status === "ok";
    }
    let state = await checkClaude(row);
    // A busy machine can outlast one probe. Try once more before reporting it.
    if (state.code === "timeout") state = await checkClaude(row);
    // Not being able to check is neither a sign-in nor a sign-out.
    if (state.status === "missing" || state.status === "unsupported") throw new CliAuthError(state.status);
    if (state.status === "unknown") throw new CliAuthError(state.busy ? "busy" : state.code ?? "failed");
    return state.status === "signed_in";
  }
  const codexLogin = createLoginSessions();
  let codexClosing: Promise<void> | undefined;
  let activeClaude: ReturnType<typeof createCliAuth> | undefined;
  function controller(provider: AccountProvider) {
    let busy = false;
    let lastLogin: string | undefined;
    let failure: LoginStatus["code"];
    const login = () => provider === "codex" ? codexLogin : activeClaude;
    function acquire() {
      signal.throwIfAborted();
      if (busy || (lastLogin && login()?.status(lastLogin)?.state === "pending")) throw new CliAuthError("busy");
      busy = true;
    }
    return {
      async start(intent: CodexLoginIntent = { mode: "primary" }, method?: LoginMethod) {
        acquire();
        let releaseOnError: (() => void) | undefined;
        try {
          let snapshot = await list(provider);
          const prior = intent.mode === "reauth" ? snapshot.rows.find(({ id }) => id === intent.id)
            : intent.mode === "primary" ? snapshot.rows.find(({ primary }) => primary) : undefined;
          if (intent.mode === "reauth" && !prior) throw new Error("account_not_found");
          if (intent.mode === "primary" && prior && !prior.needsLogin) throw new Error("account_conflict");
          const row = prior ?? newRuntimeAccount(intent.mode === "primary");
          const home = accountHome(provider, row);
          failure = undefined;
          if (provider === "codex") {
            // A cancelled CLI still has to exit before another one opens the same home.
            await codexClosing?.catch(() => undefined);
            // Only the browser flow listens on 1455.
            if (method !== "code") releaseOnError = await lockCodexLogin();
            await warm(provider, home);
          }
          // A CLI may write its new sign-in before cancellation, timeout or a mismatched identity.
          // Disable the old binding first so none of those outcomes can silently switch a live account.
          if (prior && !prior.needsLogin) {
            await save(provider, snapshot, snapshot.rows.map((item) => item.id === row.id
              ? { ...item, needsLogin: true, connectionKey: randomUUID() } : item), snapshot.selectedId);
            snapshot = await list(provider);
          }
          async function accept(identity: string | undefined, email: string | undefined, attempt: AbortSignal) {
            attempt.throwIfAborted();
            if (!identity || !email) throw new CliAuthError("failed");
            if ((row.identity && row.identity !== identity) || (row.email && row.email.toLowerCase() !== email?.toLowerCase())) failure = "account_mismatch";
            if (snapshot.rows.some((other) => other.id !== row.id && (identity && other.identity === identity
              && (!email || !other.email || other.email.toLowerCase() === email.toLowerCase())))) failure = "duplicate_account";
            if (failure) throw new Error(failure);
            const added = { ...row, identity, email, needsLogin: false, connectionKey: randomUUID() };
            const rows = prior ? snapshot.rows.map((item) => item.id === row.id ? added : item) : [...snapshot.rows, added];
            await save(provider, snapshot, rows, snapshot.selectedId ?? row.id);
            return added;
          }
          if (provider === "claude") {
            activeClaude = claudeFor(row);
            pendingClaude = async (state, attempt, identity) => { await accept(identity, state.email, attempt); };
            const started = await activeClaude.start();
            lastLogin = started.loginId;
            return started;
          }
          const cli = await open("codex", home);
          const release = releaseOnError;
          releaseOnError = undefined;
          let closing: Promise<void> | undefined;
          const close = () => closing ??= codexClosing = cli.close().finally(release);
          let auth: Awaited<ReturnType<typeof cli.startLogin>>;
          const started = await codexLogin.start(provider, {
            async start(attempt) {
              attempt.addEventListener("abort", () => { void close(); }, { once: true });
              auth = await cli.startLogin(method);
              return { verificationUri: auth.url, userCode: auth.userCode, expiresAt: Date.now() + 10 * 60_000, interval: 1 };
            },
            async wait(attempt) {
              try {
                await auth.wait();
                // The same email can belong to multiple workspaces. Require both identities.
                const before = stamp(home);
                const user = await cli.account();
                const rates = await cli.rates();
                if (stamp(home) !== before) throw new CliAuthError("status_changed");
                try {
                  const added = await accept(rates.identity, user?.email, attempt);
                  if (before) verifiedCodex.set(added.connectionKey, before);
                } catch (error) {
                  if (failure) await cli.logout().catch(() => undefined);
                  throw error;
                }
                return { state: "signed_in" };
              } finally { await close(); }
            },
          }).catch(async (error) => { await close(); throw error; });
          lastLogin = started.loginId;
          return started;
        } finally { releaseOnError?.(); busy = false; }
      },
      status(id: string): LoginStatus | undefined {
        const result = login()?.status(id);
        return result?.state === "failed" && failure ? { state: "failed", code: failure } : result;
      },
      cancel: (id: string) => login()?.cancel(id),
      async select(id: string) {
        acquire();
        try {
          const snapshot = await list(provider);
          const row = snapshot.rows.find((row) => row.id === id);
          if (!row || row.needsLogin) throw new Error("account_not_found");
          if (!await verified(provider, row)) throw new Error("account_mismatch");
          if (id !== snapshot.selectedId) await save(provider, snapshot, snapshot.rows, id);
        } finally { busy = false; }
      },
      async logout(id?: string) {
        acquire();
        try {
          const snapshot = await list(provider);
          if (!id && snapshot.rows.length !== 1) throw new Error("account_conflict");
          const row = snapshot.rows.find((item) => id ? item.id === id : item.primary);
          if (!row) throw new Error("account_not_found");
          if (!row.needsLogin && !await verified(provider, row)) throw new Error("account_mismatch");
          if (!row.needsLogin && provider === "claude") {
            const api = claudeFor(row);
            const state = await api.auth();
            if (!row.needsLogin && row.email && state.status === "signed_in" && row.email !== state.email) throw new CliAuthError("status_changed");
            if (state.status !== "signed_out") await api.logout(state.authRevision);
            api.dispose();
            claudeControllers.delete(accountHome(provider, row));
          } else if (!row.needsLogin) await withCodex(row, (cli) => cli.logout());
          await save(provider, snapshot, snapshot.rows.filter((item) => item.id !== row.id), snapshot.selectedId === row.id ? null : snapshot.selectedId);
        } finally { busy = false; }
      },
    };
  }
  const claude = {
    ...controller("claude"),
    list: () => list("claude"),
    paste: (id: string, code: unknown) => activeClaude?.paste?.(id, code) ?? "not_found" as const,
    async auth(): Promise<CliAuthState> {
      const row = selected(await list("claude"));
      return row && !row.needsLogin ? { ...await checkClaude(row), accountId: row.id } : signedOut;
    },
    peek() {
      if (!currentClaude || currentClaude.needsLogin) return signedOut;
      return claudeControllers.get(path.join(base, CONSOLE_DATA_DIRECTORIES.agentRuntime, "claude", "accounts", currentClaude.id))?.peek();
    },
  };
  const codex = controller("codex");
  async function pinned(provider: AccountProvider, pin?: Pin) {
    if (!pin) return;
    return (await list(provider)).rows.find((row) => row.id === pin.id && row.connectionKey === pin.connectionKey && !row.needsLogin);
  }
  return {
    claude, codex, antigravity, antigravityHome, invalidate,
    revision: (provider: Provider) => revisions[provider],
    async listPluginHomes() {
      const homes = (await list("codex")).rows.map((row) => ({ provider: "codex" as const, home: accountHome("codex", row) }));
      return [...homes, { provider: "antigravity" as const, home: agyHome() }];
    },
    async resolve(provider: Provider): Promise<{ home: string; accountId?: string; accountKey: string; apiKey?: string }> {
      signal.throwIfAborted();
      if (provider === "anthropic") {
        const apiKey = await deps.authService.getApiKey(ANTHROPIC_AUTH_PROVIDER_ID);
        if (!apiKey?.trim()) throw new RuntimeError("authentication-required");
        const digest = createHash("sha256").update(apiKey.trim()).digest("hex").slice(0, 16);
        return { home: root("claude", "api-key"), accountKey: `anthropic:${digest}`, apiKey };
      }
      if (provider === "antigravity") {
        const home = await warm(provider, agyHome());
        const peek = antigravity.peek();
        const email = peek?.status === "signed_in" && peek.email ? peek.email.trim().toLowerCase() : null;
        // Never use a wildcard fallback key: resume requires both stored and current sessions
        // to belong to the same verified account. Empty key disables resume until verified.
        const accountKey = email ? `antigravity:${createHash("sha256").update(email).digest("hex").slice(0, 16)}` : "";
        return { home, accountKey };
      }
      const row = selected(await list(provider));
      if (!row || row.needsLogin) throw new RuntimeError("authentication-required");
      const home = accountHome(provider, row);
      if (provider === "codex") await warm(provider, home);
      const confirmed = await verified(provider, row).catch((error) => {
        if (!(error instanceof CliAuthError) || (provider === "codex" && error.code !== "status_changed")) throw error;
        // Callers already know both codes: a CLI that cannot run, and a session that could not open, which they may retry.
        throw new RuntimeError("failed", error.code === "missing" || error.code === "unsupported" ? "agent_cli_unavailable" : "session_failed");
      });
      if (!confirmed) throw new RuntimeError("authentication-required");
      if (selected(await list(provider))?.connectionKey !== row.connectionKey) throw new RuntimeError("authentication-required");
      return { home, accountId: row.id, accountKey: `${provider}:${row.id}` };
    },
    collectors: {
      listCodexAccounts: () => list("codex"), listClaudeAccounts: () => list("claude"),
      async fetchCodex(pin?: Pin) {
        const row = await pinned("codex", pin);
        if (!row) return { status: "signed_out" as const };
        return await checkCodex(row, true) ?? { status: "signed_out" as const };
      },
      async fetchClaude(pin?: Pin) {
        const row = await pinned("claude", pin);
        if (!row) return { status: "signed_out" as const };
        const state = await checkClaude(row);
        // Keep the last reading: only a confirmed sign-out may discard it.
        if (state.status === "signed_out") return { status: "signed_out" as const };
        if (state.status !== "signed_in") return { status: "error" as const };
        const home = accountHome("claude", row);
        return fetchClaudeUsage({ credentials: {
          home, platform: process.platform, readBounded: readBoundedFile,
          async keychain(service) {
            signal.throwIfAborted();
            const child = deps.spawn({ command: "/usr/bin/security", args: ["find-generic-password", "-s", service, "-w"], cwd: home, env: isolatedAgentEnv(process.env) });
            const result = await runAuthCommand(child, signal, 5_000, true);
            return result.code === 0 ? result.stdout : "";
          },
          async version() {
            const command = await deps.resolveClaude();
            if (!command) throw new CliAuthError("missing");
            signal.throwIfAborted();
            const child = deps.spawn({ command, args: ["--version"], cwd: home, env: { ...isolatedAgentEnv(process.env), CLAUDE_CONFIG_DIR: home } });
            const result = await runAuthCommand(child, signal, 5_000, true);
            const version = /^(\d+\.\d+\.\d+)/.exec(result.stdout)?.[1];
            if (!version) throw new CliAuthError("unsupported");
            return version;
          },
        } });
      },
    },
    dispose() {
      lifetime.abort();
      codexLogin.dispose();
      antigravity.dispose();
      for (const api of claudeControllers.values()) api.dispose();
    },
  };
}
