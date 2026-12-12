import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createProviderAuthService } from "../src/auth/index.js";
import {
  CODEX_ACCOUNTS_STORE_ID,
  CODEX_AUTH_PROVIDER_ID,
  CODEX_PRIMARY_ACCOUNT_ID,
  createCodexOAuth,
  SUBSCRIPTION_SIGNED_OUT_ENTRY,
} from "../src/oauth/index.js";
import { readBoundedFile, type CredentialResolverDeps } from "../src/transport/credentials.js";

function jwt(payload: Record<string, unknown>): string {
  return `e30.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.sig`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("Fleet-owned subscription sign-in", () => {
  // Codex는 RFC 8628이 아니다. 승인 뒤 서버가 준 code·verifier로 교환하고, 계정 id는 토큰에서 꺼낸다.
  it("signs in to Codex through device auth and stores only the Console entry", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-oauth-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const accessToken = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect(init?.redirect).toBe("error");
      if (String(url).endsWith("/deviceauth/usercode")) {
        expect(JSON.parse(String(init?.body))).toEqual({ client_id: "app_EMoamEEZ73f0CkXaXp7hrann" });
        return Response.json({ device_auth_id: "device-secret", user_code: "ABCD-1234", interval: "0.01" });
      }
      if (String(url).endsWith("/deviceauth/token")) {
        expect(JSON.parse(String(init?.body))).toEqual({ device_auth_id: "device-secret", user_code: "ABCD-1234" });
        return Response.json({ authorization_code: "code-secret", code_verifier: "verifier-secret" });
      }
      expect(String(url)).toBe("https://auth.openai.com/oauth/token");
      const form = new URLSearchParams(String(init?.body));
      expect(Object.fromEntries(form)).toEqual({
        grant_type: "authorization_code", client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
        code: "code-secret", code_verifier: "verifier-secret", redirect_uri: "https://auth.openai.com/deviceauth/callback",
      });
      return Response.json({ access_token: accessToken, refresh_token: "refresh-secret", expires_in: 864_000 });
    });
    const oauth = createCodexOAuth({ authService, fetch: fetchImpl });
    try {
      const started = await oauth.start();
      expect(started).toMatchObject({ userCode: "ABCD-1234", verificationUri: "https://auth.openai.com/codex/device" });
      expect(JSON.stringify(started)).not.toContain("device-secret");
      await vi.waitFor(() => expect(oauth.status(started.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      expect(JSON.stringify(oauth.status(started.loginId))).not.toMatch(/secret|acct-1/);
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toEqual({
        key: accessToken, type: "oauth", refreshToken: "refresh-secret",
        accessExpiresAt: expect.any(Number), accountId: "acct-1", version: 1,
      });
      await expect(oauth.readSubscription()).resolves.toEqual({ accessToken, accountId: "acct-1" });
      expect(fetchImpl).toHaveBeenCalledTimes(3);
      await oauth.logout();
      await expect(oauth.readSubscription()).resolves.toBeNull();
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 10_000);

  // quota와 추론(또는 Console과 `fleet gateway serve`)이 같은 갱신 토큰으로 동시에 갱신해도
  // 먼저 저장된 회전 쌍을 늦게 온 옛 응답이 덮으면 안 된다.
  it("refreshes once per instance and never overwrites a refresh another writer already rotated", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-refresh-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const now = Date.parse("2026-10-16T00:00:00Z");
    await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
      key: "access-old", type: "oauth", refreshToken: "refresh-old", accessExpiresAt: now + 60_000, accountId: "acct-1", version: 1,
    });
    const slow = deferred<Response>();
    const fast = deferred<Response>();
    const responses = [slow, fast];
    const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
      expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-old" });
      return responses.shift()!.promise;
    });
    const quotaSide = createCodexOAuth({ authService, fetch: fetchImpl, now: () => now });
    const inferenceSide = createCodexOAuth({ authService, fetch: fetchImpl, now: () => now });
    try {
      const first = quotaSide.readSubscription();
      const joined = quotaSide.readSubscription();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
      const other = inferenceSide.readSubscription();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(2));
      fast.resolve(Response.json({ access_token: "access-fast", refresh_token: "refresh-fast", expires_in: 3600 }));
      await expect(other).resolves.toEqual({ accessToken: "access-fast", accountId: "acct-1" });
      slow.resolve(Response.json({ access_token: "access-slow", refresh_token: "refresh-slow", expires_in: 3600 }));
      await expect(first).resolves.toEqual({ accessToken: "access-fast", accountId: "acct-1" });
      await expect(joined).resolves.toEqual({ accessToken: "access-fast", accountId: "acct-1" });
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toMatchObject({ key: "access-fast", refreshToken: "refresh-fast", accountId: "acct-1" });
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      // 구버전이 기본 항목만 교체해도 이전 연결의 메타로 갱신을 막거나 이전 핀을 재사용하지 않는다.
      const prior = await inferenceSide.readSelectedPin();
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "expired", type: "oauth", refreshToken: "legacy", accessExpiresAt: now - 1, accountId: "acct-2", version: 1,
      });
      await expect(inferenceSide.readSubscription(prior!)).resolves.toBeNull();
      fetchImpl.mockResolvedValueOnce(Response.json({ access_token: "replacement", refresh_token: "rotated", expires_in: 3600 }));
      await expect(inferenceSide.readSubscription()).resolves.toEqual({ accessToken: "replacement", accountId: "acct-2" });
    } finally {
      quotaSide.dispose();
      inferenceSide.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  // Fleet 항목이 있으면 CLI를 열지 않고, 없을 때만 읽는다. 로그아웃 표식과 만료·손상은 CLI로 계정을 바꾸지 않는다.
  it("uses a Codex CLI token only when the Console entry is absent, and leaves that file unchanged", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-cli-fallback-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const codexHome = path.join(directory, "codex-cli");
    fs.mkdirSync(codexHome);
    const vendorPath = path.join(codexHome, "auth.json");
    const vendorBody = `${JSON.stringify({ tokens: { access_token: "cli-access", account_id: "cli-acct" } })}\n`;
    fs.writeFileSync(vendorPath, vendorBody);
    let hold: Promise<void> | undefined;
    let reads = 0;
    const cliCredentials: CredentialResolverDeps = {
      platform: "darwin",
      homedir: () => path.join(directory, "no-home"),
      env: { CODEX_HOME: codexHome },
      readBounded: async (filePath, maxBytes) => {
        reads += 1;
        if (hold) await hold;
        return readBoundedFile(filePath, maxBytes);
      },
      execFile: async () => { throw new Error("vendor lookup must not spawn"); },
    };
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    const oauth = createCodexOAuth({ authService, fetch: fetchImpl, cliCredentials, now: () => Date.parse("2026-10-17T00:00:00Z") });
    try {
      fs.writeFileSync(vendorPath, `${JSON.stringify({ tokens: { access_token: "cli-access" } })}\n`);
      await expect(oauth.readSubscription()).resolves.toBeNull();
      fs.writeFileSync(vendorPath, vendorBody);
      await expect(oauth.readSubscription()).resolves.toEqual({ accessToken: "cli-access", accountId: "cli-acct" });
      expect(fs.readFileSync(vendorPath, "utf8")).toBe(vendorBody);
      expect(fs.existsSync(path.join(directory, "auth.json"))).toBe(false);
      const readsAfterCli = reads;
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "fleet-access", type: "oauth", refreshToken: "fleet-refresh",
        accessExpiresAt: Date.parse("2026-10-18T00:00:00Z"), accountId: "fleet-acct", version: 1,
      });
      await expect(oauth.readSubscription()).resolves.toEqual({ accessToken: "fleet-access", accountId: "fleet-acct" });
      expect(reads).toBe(readsAfterCli);
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "fleet-access", type: "oauth", refreshToken: "fleet-refresh",
        accessExpiresAt: Date.parse("2026-10-16T00:00:00Z"), accountId: "fleet-acct", version: 1,
      });
      await expect(oauth.readSubscription()).resolves.toBeNull();
      expect(reads).toBe(readsAfterCli);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, { key: "broken", type: "not-oauth", version: 1 });
      await expect(oauth.fetchUsage()).rejects.toThrow(/could not be used/);
      expect(reads).toBe(readsAfterCli);
      await authService.deleteApiKey(CODEX_AUTH_PROVIDER_ID);
      let releaseLogin!: () => void;
      hold = new Promise<void>((resolve) => { releaseLogin = resolve; });
      const duringLogin = oauth.readSubscription();
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "fleet-new", type: "oauth", refreshToken: "fleet-new-refresh",
        accessExpiresAt: Date.parse("2026-10-18T00:00:00Z"), accountId: "fleet-new", version: 1,
      });
      releaseLogin();
      hold = undefined;
      await expect(duringLogin).resolves.toEqual({ accessToken: "fleet-new", accountId: "fleet-new" });
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toMatchObject({ key: "fleet-new" });
      await authService.deleteApiKey(CODEX_AUTH_PROVIDER_ID);
      let release!: () => void;
      hold = new Promise<void>((resolve) => { release = resolve; });
      const pending = oauth.readSubscription();
      await oauth.logout();
      release();
      hold = undefined;
      await expect(pending).resolves.toBeNull();
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toEqual(SUBSCRIPTION_SIGNED_OUT_ENTRY);
      expect(await authService.getApiKey(CODEX_AUTH_PROVIDER_ID)).toBe("");
      await expect(oauth.readSubscription()).resolves.toBeNull();
      expect(fs.readFileSync(vendorPath, "utf8")).toBe(vendorBody);
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  // 로그아웃 플래그가 같은 저장소의 이후 로그인을 가리면 안 된다.
  it("sees a Fleet sign-in written to the same store after this instance logged out", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-relogin-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const oauth = createCodexOAuth({
      authService,
      fetch: vi.fn<typeof fetch>(async () => new Response(null, { status: 500 })),
      cliCredentials: {
        platform: "darwin",
        homedir: () => path.join(directory, "no-home"),
        env: { CODEX_HOME: path.join(directory, "empty-codex") },
        readBounded: async () => null,
        execFile: async () => { throw new Error("vendor lookup must not spawn"); },
      },
      now: () => Date.parse("2026-10-17T00:00:00Z"),
    });
    try {
      await oauth.logout();
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "relogin-access", type: "oauth", refreshToken: "relogin-refresh",
        accessExpiresAt: Date.parse("2026-10-18T00:00:00Z"), accountId: "relogin-acct", version: 1,
      });
      await expect(oauth.readSubscription()).resolves.toEqual({ accessToken: "relogin-access", accountId: "relogin-acct" });
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  // CLI를 읽는 동안 만료된 Fleet 항목이 생기면 그 토큰을 그대로 쓰지 않고 갱신 수명을 탄다.
  it("refreshes an expired Fleet entry that lands while a CLI read is in flight", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-stale-race-"));
    const authService = createProviderAuthService({ dataDir: directory });
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => { entered = resolve; });
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ error: "invalid_grant" }, { status: 400 }));
    const oauth = createCodexOAuth({
      authService,
      fetch: fetchImpl,
      cliCredentials: {
        platform: "darwin",
        homedir: () => path.join(directory, "no-home"),
        env: { CODEX_HOME: path.join(directory, "empty-codex") },
        readBounded: async () => { entered(); await hold; return null; },
        execFile: async () => { throw new Error("vendor lookup must not spawn"); },
      },
      now: () => Date.parse("2026-10-17T00:00:00Z"),
    });
    try {
      const pending = oauth.readSubscription();
      await reading;
      await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
        key: "stale-access", type: "oauth", refreshToken: "stale-refresh",
        accessExpiresAt: Date.parse("2026-10-16T00:00:00Z"), accountId: "stale-acct", version: 1,
      });
      release();
      await expect(pending).resolves.toBeNull();
      expect(fetchImpl).toHaveBeenCalled();
      expect(String(fetchImpl.mock.calls[0]?.[0])).toBe("https://auth.openai.com/oauth/token");
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("does not treat an expired Codex CLI access token as signed in", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-expired-cli-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const codexHome = path.join(directory, "codex");
    fs.mkdirSync(codexHome);
    const expired = jwt({ exp: Math.floor(Date.parse("2020-01-01T00:00:00Z") / 1000), "https://api.openai.com/auth": { chatgpt_account_id: "acct-old" } });
    fs.writeFileSync(path.join(codexHome, "auth.json"), `${JSON.stringify({ tokens: { access_token: expired, account_id: "acct-old" } })}\n`);
    const fetchImpl = vi.fn<typeof fetch>(async () => { throw new Error("expired CLI token must not refresh"); });
    const oauth = createCodexOAuth({
      authService,
      fetch: fetchImpl,
      now: () => Date.parse("2026-10-17T00:00:00Z"),
      cliCredentials: {
        platform: "darwin",
        homedir: () => path.join(directory, "no-home"),
        env: { CODEX_HOME: codexHome },
        readBounded: readBoundedFile,
        execFile: async () => { throw new Error("vendor lookup must not spawn"); },
      },
    });
    try {
      await expect(oauth.readSubscription()).resolves.toBeNull();
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("preserves primary, supports explicit add with same-email workspaces, blocks duplicates conservatively, and persists selection", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-multi-add-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const now = Date.parse("2026-10-17T00:00:00Z");
    const primaryAccess = jwt({
      sub: "user-alice",
      "https://api.openai.com/profile": { email: "alice@example.com" },
      "https://api.openai.com/auth": {
        chatgpt_account_id: "ws-personal-01",
        chatgpt_user_id: "u-alice",
        organizations: [{ id: "org-personal01", account_id: "ws-personal-01", is_default: true, title: "Personal" }],
      },
    });
    await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
      key: primaryAccess,
      type: "oauth",
      refreshToken: "refresh-primary",
      accessExpiresAt: now + 3_600_000,
      accountId: "ws-personal-01",
      version: 1,
    });

    const tokenQueue: Array<{ access_token: string; refresh_token: string; expires_in: number; id_token?: string }> = [
      // 1) 같은 이메일, 다른 워크스페이스(허용)
      {
        access_token: jwt({
          sub: "user-alice",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "ws-studio-02",
            chatgpt_user_id: "u-alice",
            organizations: [{ id: "org-studio02", account_id: "ws-studio-02", is_default: true, title: "Studio" }],
          },
        }),
        id_token: jwt({ sub: "user-alice", email: "alice@example.com" }),
        refresh_token: "refresh-studio",
        expires_in: 3600,
      },
      // 2) 같은 사람 + 같은 워크스페이스(중복 거부)
      {
        access_token: jwt({
          sub: "user-alice",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "ws-studio-02",
            chatgpt_user_id: "u-alice",
          },
        }),
        id_token: jwt({ sub: "user-alice", email: "alice@example.com" }),
        refresh_token: "refresh-studio-dup",
        expires_in: 3600,
      },
      // 3) 다른 사람 + 같은 구독 풀(허용) — 플랜·불일치 기본 조직·원시 ID는 workspace로 쓰지 않음
      {
        access_token: jwt({
          sub: "user-bob",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "ws-studio-02",
            chatgpt_user_id: "u-bob",
            chatgpt_plan_type: "team",
            organizations: [
              { id: "org-other", is_default: true, title: "Other Default Org" },
              { id: "org-raw99999", account_id: "ws-studio-02", title: "org-raw99999" },
            ],
          },
        }),
        id_token: jwt({ sub: "user-bob", email: "bob@example.com" }),
        refresh_token: "refresh-bob",
        expires_in: 3600,
      },
      // 4) 다른 이메일이 있어도 신뢰할 개인 식별(userId·sub)이 없으면 같은 풀에서 보수적 중복 거부
      {
        access_token: jwt({
          "https://api.openai.com/auth": { chatgpt_account_id: "ws-studio-02" },
        }),
        id_token: jwt({ email: "other@example.com" }),
        refresh_token: "refresh-unknown-dup",
        expires_in: 3600,
      },
    ];
    let codeSeq = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/deviceauth/usercode")) {
        codeSeq += 1;
        return Response.json({ device_auth_id: `dev-${codeSeq}`, user_code: `CODE-${codeSeq}`, interval: "0.01" });
      }
      if (String(url).endsWith("/deviceauth/token")) {
        return Response.json({ authorization_code: `auth-${codeSeq}`, code_verifier: `ver-${codeSeq}` });
      }
      const next = tokenQueue.shift();
      if (!next) throw new Error("unexpected token exchange");
      return Response.json(next);
    });

    const changed = vi.fn();
    const oauth = createCodexOAuth({ authService, fetch: fetchImpl, now: () => now, onAccountsChanged: changed });
    try {
      const initial = await oauth.listAccounts();
      expect(initial.selectedId).toBe(CODEX_PRIMARY_ACCOUNT_ID);
      expect(initial.rows).toHaveLength(1);
      expect(initial.rows[0]).toMatchObject({
        id: CODEX_PRIMARY_ACCOUNT_ID,
        primary: true,
        email: "alice@example.com",
        workspace: "Personal",
      });
      expect(JSON.stringify(initial.rows[0])).not.toMatch(/ws-personal-01|refresh-primary|u-alice/);

      // 1) 같은 이메일·다른 워크스페이스 추가 — 기존 선택(primary) 유지
      const addStudio = await oauth.start({ mode: "add" });
      await vi.waitFor(() => expect(oauth.status(addStudio.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      const afterStudio = await oauth.listAccounts();
      expect(afterStudio.revision).toBeGreaterThan(initial.revision);
      expect(afterStudio.selectedId).toBe(CODEX_PRIMARY_ACCOUNT_ID);
      expect(afterStudio.rows).toHaveLength(2);
      expect(afterStudio.rows[0]?.id).toBe(CODEX_PRIMARY_ACCOUNT_ID);
      expect(afterStudio.rows[1]).toMatchObject({ primary: false, email: "alice@example.com", workspace: "Studio" });
      const studioId = afterStudio.rows[1]!.id;

      // 2) 같은 사람+구독공간 중복 거부
      const dupSame = await oauth.start({ mode: "add" });
      await vi.waitFor(() => expect(oauth.status(dupSame.loginId)?.state).toBe("failed"), { timeout: 6000 });
      expect(oauth.status(dupSame.loginId)).toEqual({ state: "failed", code: "duplicate_account" });

      // 3) 같은 구독 풀의 다른 사람 허용 + raw org ID는 workspace로 노출되지 않음
      const addBob = await oauth.start({ mode: "add" });
      await vi.waitFor(() => expect(oauth.status(addBob.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      const afterBob = await oauth.listAccounts();
      expect(afterBob.rows).toHaveLength(3);
      expect(afterBob.rows[2]).toMatchObject({ primary: false, email: "bob@example.com" });
      expect(afterBob.rows[2]?.workspace).toBeUndefined();
      expect(new Set(afterBob.rows.map((row) => row.shortTag)).size).toBe(3);

      // 4) 사람 불명 + 같은 구독 풀 보수적 중복 거부
      const dupUnknown = await oauth.start({ mode: "add" });
      await vi.waitFor(() => expect(oauth.status(dupUnknown.loginId)?.state).toBe("failed"), { timeout: 6000 });
      expect(oauth.status(dupUnknown.loginId)).toEqual({ state: "failed", code: "duplicate_account" });

      // 이미 연결된 1번에는 새 명시적 primary 모드가 덮어쓰기를 거부한다
      await expect(oauth.start({ mode: "primary" })).rejects.toThrow("account_conflict");

      // 선택 저장 및 재시작 후 유지(재시작 뒤 revision도 이전보다 크다)
      await oauth.select(studioId);
      expect(changed).toHaveBeenCalled();
      const beforeRestart = await oauth.listAccounts();
      const restarted = createCodexOAuth({ authService, fetch: fetchImpl, now: () => now + 5_000 });
      try {
        const snap = await restarted.listAccounts();
        expect(snap.revision).toBeGreaterThan(beforeRestart.revision);
        expect(snap.selectedId).toBe(studioId);
        expect(snap.rows.map((row) => row.id)).toEqual(afterBob.rows.map((row) => row.id));
        const pin = await restarted.readSelectedPin();
        expect(pin).toEqual({ id: studioId, connectionKey: snap.rows[1]!.connectionKey });
        await expect(restarted.readSubscription()).resolves.toMatchObject({ accountId: "ws-studio-02" });
      } finally {
        restarted.dispose();
      }
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("keeps explicit null selection without auto-fallback, rejects ambiguous legacy calls, and limits local discovery to primary", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-multi-compat-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const codexHome = path.join(directory, "codex-cli");
    fs.mkdirSync(codexHome);
    const cliAccess = jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "ws-cli-1", chatgpt_user_id: "u-cli" } });
    const cliIdToken = jwt({ sub: "sub-cli", email: "cli@example.com" });
    const vendorPath = path.join(codexHome, "auth.json");
    const vendorBody = `${JSON.stringify({ tokens: { access_token: cliAccess, account_id: "ws-cli-1", id_token: cliIdToken } })}\n`;
    fs.writeFileSync(vendorPath, vendorBody);
    const cliCredentials: CredentialResolverDeps = {
      platform: "darwin",
      homedir: () => path.join(directory, "no-home"),
      env: { CODEX_HOME: codexHome },
      readBounded: readBoundedFile,
      execFile: async () => { throw new Error("vendor lookup must not spawn"); },
    };
    const now = Date.parse("2026-10-17T00:00:00Z");
    const addedAccess = jwt({
      sub: "sub-extra",
      "https://api.openai.com/auth": {
        chatgpt_account_id: "ws-extra-2",
        chatgpt_user_id: "u-extra",
        chatgpt_plan_type: "team",
      },
    });
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/deviceauth/usercode")) {
        return Response.json({ device_auth_id: "dev-extra", user_code: "EXTR-1234", interval: "0.01" });
      }
      if (String(url).endsWith("/deviceauth/token")) {
        return Response.json({ authorization_code: "code-extra", code_verifier: "ver-extra" });
      }
      return Response.json({
        access_token: addedAccess,
        id_token: jwt({ sub: "sub-extra", email: "extra@example.com" }),
        refresh_token: "refresh-extra",
        expires_in: 3600,
      });
    });
    const onQuota = vi.fn();
    const oauth = createCodexOAuth({ authService, fetch: fetchImpl, cliCredentials, now: () => now, onQuota });
    try {
      const before = await oauth.listAccounts();
      expect(before.rows).toHaveLength(1);
      expect(before.rows[0]).toMatchObject({ id: CODEX_PRIMARY_ACCOUNT_ID, primary: true, email: "cli@example.com" });

      const started = await oauth.start({ mode: "add" });
      await vi.waitFor(() => expect(oauth.status(started.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      const withExtra = await oauth.listAccounts();
      const extraId = withExtra.rows[1]!.id;
      expect(withExtra.selectedId).toBe(CODEX_PRIMARY_ACCOUNT_ID);
      expect(withExtra.rows[1]?.workspace).toBeUndefined();

      // 상속 프로토타입 키는 계정으로 인정하지 않는다
      await expect(oauth.select("toString")).rejects.toThrow("account_not_found");
      await expect(oauth.logout("constructor")).rejects.toThrow("account_not_found");
      await expect(oauth.start({ mode: "reauth", id: "__proto__" })).rejects.toThrow("account_not_found");

      // 다른 계정 선택 중 구 `{}` 로그인·해제는 account_conflict로 안전 거부
      await oauth.select(extraId);
      await expect(oauth.start()).rejects.toThrow("account_conflict");
      await expect(oauth.logout()).rejects.toThrow("account_conflict");

      // 비선택 1번 해제: 선택 계정(extraId) 유지 + 전역 onQuota 미오염
      await oauth.logout(CODEX_PRIMARY_ACCOUNT_ID);
      expect(onQuota).not.toHaveBeenCalled();
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toEqual(SUBSCRIPTION_SIGNED_OUT_ENTRY);
      const withoutPrimary = await oauth.listAccounts();
      expect(withoutPrimary.selectedId).toBe(extraId);
      expect(withoutPrimary.rows.map((row) => row.id)).toEqual([extraId]);

      // 1번 전용 로컬 찾기: 벤더 파일 무변경·선택(extraId) 유지·auth.json에 벤더 토큰 미복사
      await oauth.discoverLocal();
      expect(fs.readFileSync(vendorPath, "utf8")).toBe(vendorBody);
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toBeUndefined();
      const restored = await oauth.listAccounts();
      expect(restored.selectedId).toBe(extraId);
      expect(restored.rows.map((row) => row.id)).toEqual([CODEX_PRIMARY_ACCOUNT_ID, extraId]);

      // 선택 계정 해제: 명시 null 유지(1번으로 자동 폴백 금지), 재시작 후에도 유지
      await oauth.logout(extraId);
      expect(onQuota).toHaveBeenCalledTimes(1);
      const afterDisconnect = await oauth.listAccounts();
      expect(afterDisconnect.selectedId).toBeNull();
      expect(afterDisconnect.rows.map((row) => row.id)).toEqual([CODEX_PRIMARY_ACCOUNT_ID]);
      await expect(oauth.readSelectedPin()).resolves.toBeNull();
      await expect(oauth.readSubscription()).resolves.toBeNull();
      await expect(oauth.start()).rejects.toThrow("account_conflict");
      await expect(oauth.logout()).rejects.toThrow("account_conflict");

      const restarted = createCodexOAuth({ authService, fetch: fetchImpl, cliCredentials, now: () => now + 5_000 });
      try {
        const snap = await restarted.listAccounts();
        expect(snap.revision).toBeGreaterThan(afterDisconnect.revision);
        expect(snap.selectedId).toBeNull();
        expect(snap.rows.map((row) => row.id)).toEqual([CODEX_PRIMARY_ACCOUNT_ID]);
        await expect(restarted.readSelectedPin()).resolves.toBeNull();

        // 저장소 일시 오류는 listAccounts에서 빈 목록으로 위장하지 않고 전파하며,
        // CLI 조회 뒤 저장소 재읽기 실패 시 이전 스냅샷으로 대신 성공하지 않는다.
        let readCalls = 0;
        const flakyAuth: typeof authService = {
          ...authService,
          async readDocument() {
            readCalls += 1;
            if (readCalls === 1 || readCalls === 3) throw new Error("EIO");
            return authService.readDocument!();
          },
        };
        const flaky = createCodexOAuth({ authService: flakyAuth, fetch: fetchImpl, cliCredentials, now: () => now + 5_000 });
        try {
          await expect(flaky.listAccounts()).rejects.toThrow("EIO");
          await expect(flaky.read({ pin: { id: CODEX_PRIMARY_ACCOUNT_ID, connectionKey: snap.rows[0]!.connectionKey } }))
            .resolves.toEqual({ status: "unavailable" });
          expect(readCalls).toBe(3);
        } finally {
          flaky.dispose();
        }
      } finally {
        restarted.dispose();
      }
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 15_000);

  it("keeps pin across normal refresh, invalidates pin on CLI swap/reauth/logout, rejects reauth mismatch, and blocks refresh resurrection", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-pin-race-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const codexHome = path.join(directory, "codex-cli");
    fs.mkdirSync(codexHome);
    const vendorPath = path.join(codexHome, "auth.json");
    fs.writeFileSync(vendorPath, `${JSON.stringify({ tokens: { access_token: "cli-tok-1", account_id: "ws-cli-a" } })}\n`);
    const cliCredentials: CredentialResolverDeps = {
      platform: "darwin",
      homedir: () => path.join(directory, "no-home"),
      env: { CODEX_HOME: codexHome },
      readBounded: readBoundedFile,
      execFile: async () => { throw new Error("vendor lookup must not spawn"); },
    };
    const now = Date.parse("2026-10-17T00:00:00Z");
    const addedId = "acc_slot2";
    const slot2SubHash = createHash("sha256").update("codex-person:v1\0sub\0sub-slot2").digest("hex");
    await authService.setEntry(CODEX_ACCOUNTS_STORE_ID, {
      key: "",
      type: "codex-accounts",
      version: 1,
      selectedId: addedId,
      primaryEpoch: 0,
      order: [addedId],
      accounts: {
        [addedId]: {
          id: addedId,
          key: "slot2-access-old",
          type: "oauth",
          refreshToken: "slot2-refresh-old",
          accessExpiresAt: now + 60_000,
          accountId: "ws-slot2",
          version: 1,
          connectionKey: "conn-slot2-v1",
          shortTag: "7K2F",
          generation: 1,
          display: { email: "slot2@example.com" },
          person: { sub: slot2SubHash },
        },
      },
    });

    const slowRefresh = deferred<Response>();
    const tokenQueue: Array<() => Promise<Response>> = [
      // 1) 정상 갱신 — connectionKey 유지
      async () => Response.json({ access_token: "slot2-access-rot1", refresh_token: "slot2-refresh-rot1", expires_in: 120 }),
      // 2) reauth 불일치(같은 accountId·이메일이라도 신뢰할 개인 식별 대조 불가)
      async () => Response.json({
        access_token: jwt({ "https://api.openai.com/auth": { chatgpt_account_id: "ws-slot2" } }),
        id_token: jwt({ email: "slot2@example.com" }),
        refresh_token: "refresh-wrong",
        expires_in: 3600,
      }),
      // 3) reauth 일치(같은 accountId + 같은 신뢰 개인 식별) — connectionKey 변경
      async () => Response.json({
        access_token: jwt({ sub: "sub-slot2", "https://api.openai.com/auth": { chatgpt_account_id: "ws-slot2" } }),
        id_token: jwt({ sub: "sub-slot2", email: "slot2@example.com" }),
        refresh_token: "slot2-refresh-reauth",
        expires_in: 60,
      }),
      // 4) 로그아웃과 경합하는 느린 갱신
      () => slowRefresh.promise,
    ];
    let deviceSeq = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/deviceauth/usercode")) {
        deviceSeq += 1;
        return Response.json({ device_auth_id: `dev-r-${deviceSeq}`, user_code: `REAU-${deviceSeq}`, interval: "0.01" });
      }
      if (String(url).endsWith("/deviceauth/token")) {
        return Response.json({ authorization_code: `code-r-${deviceSeq}`, code_verifier: `ver-r-${deviceSeq}` });
      }
      const next = tokenQueue.shift();
      if (!next) throw new Error("unexpected token call");
      return next();
    });

    const oauth = createCodexOAuth({ authService, fetch: fetchImpl, cliCredentials, now: () => now });
    try {
      // 1) 정상 갱신은 connectionKey를 유지해 기존 핀이 계속 동작한다
      const pinV1 = await oauth.readSelectedPin();
      expect(pinV1).toEqual({ id: addedId, connectionKey: "conn-slot2-v1" });
      await expect(oauth.readSubscription(pinV1!)).resolves.toEqual({ accessToken: "slot2-access-rot1", accountId: "ws-slot2" });
      expect(await oauth.readSelectedPin()).toEqual(pinV1);

      // 2) CLI 1번 핀은 CLI 파일이 다른 토큰/계정으로 바뀌면 즉시 무효화되고 revision이 증가한다
      const snap1 = await oauth.listAccounts();
      const cliPin = { id: CODEX_PRIMARY_ACCOUNT_ID, connectionKey: snap1.rows[0]!.connectionKey };
      await expect(oauth.readSubscription(cliPin)).resolves.toEqual({ accessToken: "cli-tok-1", accountId: "ws-cli-a" });
      fs.writeFileSync(vendorPath, `${JSON.stringify({ tokens: { access_token: "cli-tok-2", account_id: "ws-cli-b" } })}\n`);
      await expect(oauth.readSubscription(cliPin)).resolves.toBeNull();
      const snap2 = await oauth.listAccounts();
      expect(snap2.revision).toBeGreaterThan(snap1.revision);
      expect(snap2.rows[0]!.connectionKey).not.toBe(cliPin.connectionKey);

      // 3) reauth 불일치 거부(기존 핀·토큰 유지)
      const badReauth = await oauth.start({ mode: "reauth", id: addedId });
      await vi.waitFor(() => expect(oauth.status(badReauth.loginId)?.state).toBe("failed"), { timeout: 6000 });
      expect(oauth.status(badReauth.loginId)).toEqual({ state: "failed", code: "account_mismatch" });
      expect(await oauth.readSelectedPin()).toEqual(pinV1);

      // 4) reauth 성공 시 connectionKey가 변경돼 구 턴 핀(pinV1)은 거절된다
      const okReauth = await oauth.start({ mode: "reauth", id: addedId });
      await vi.waitFor(() => expect(oauth.status(okReauth.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      const pinV2 = await oauth.readSelectedPin();
      expect(pinV2).not.toBeNull();
      expect(pinV2!.id).toBe(addedId);
      expect(pinV2!.connectionKey).not.toBe(pinV1!.connectionKey);
      await expect(oauth.readSubscription(pinV1!)).resolves.toBeNull();

      // 5) 갱신 중 로그아웃 경합: 느린 갱신 응답이 도착해도 해제된 계정이 되살아나지 않는다
      const otherInstance = createCodexOAuth({ authService, fetch: fetchImpl, cliCredentials, now: () => now });
      try {
        const pendingRefresh = otherInstance.readSubscription(pinV2!);
        await vi.waitFor(() => expect(tokenQueue).toHaveLength(0), { timeout: 3000 });
        await oauth.logout(addedId);
        slowRefresh.resolve(Response.json({
          access_token: "slot2-zombie",
          refresh_token: "slot2-zombie-refresh",
          expires_in: 3600,
        }));
        await expect(pendingRefresh).resolves.toBeNull();
        const afterLogout = await oauth.listAccounts();
        expect(afterLogout.rows.map((row) => row.id)).toEqual([CODEX_PRIMARY_ACCOUNT_ID]);
        expect(afterLogout.selectedId).toBeNull();
        await expect(oauth.select(addedId)).rejects.toThrow("account_not_found");
      } finally {
        otherInstance.dispose();
      }
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 25_000);

  // 구 `{}` start는 모호하지 않은 1번(만료 포함)만 기존 대상 reauth로 라우팅하고,
  // 새 명시적 primary 모드는 연결된 1번 덮어쓰기를 거부하며, 진행 중 동시 변경은 트랜잭션에서 막는다.
  it("routes unambiguous legacy primary re-login to reauth, stores hashed primary refresh metadata, and blocks concurrent shifts", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "codex-legacy-reauth-"));
    const authService = createProviderAuthService({ dataDir: directory });
    const now = Date.parse("2026-10-17T00:00:00Z");
    const expiredPrimaryAccess = jwt({
      sub: "sub-legacy-1",
      "https://api.openai.com/auth": { chatgpt_account_id: "ws-legacy-1", chatgpt_user_id: "u-legacy-1" },
    });
    await authService.setEntry(CODEX_AUTH_PROVIDER_ID, {
      key: expiredPrimaryAccess,
      type: "oauth",
      refreshToken: "refresh-legacy-expired",
      accessExpiresAt: now - 1_000,
      accountId: "ws-legacy-1",
      version: 1,
    });

    const refreshedAccess = jwt({
      sub: "sub-legacy-1",
      "https://api.openai.com/auth": { chatgpt_account_id: "ws-legacy-1", chatgpt_user_id: "u-legacy-1" },
    });
    const racedGate = deferred<Response>();
    const racedReached = deferred<void>();
    let tokenCall = 0;
    let seq = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (url) => {
      if (String(url).endsWith("/deviceauth/usercode")) {
        seq += 1;
        return Response.json({ device_auth_id: `dev-leg-${seq}`, user_code: `LEG-${seq}`, interval: "0.01" });
      }
      if (String(url).endsWith("/deviceauth/token")) {
        return Response.json({ authorization_code: `code-leg-${seq}`, code_verifier: `ver-leg-${seq}` });
      }
      tokenCall += 1;
      if (tokenCall === 1) {
        return Response.json({
          access_token: refreshedAccess,
          id_token: jwt({ sub: "sub-legacy-1", email: "legacy@example.com" }),
          refresh_token: "refresh-legacy-new",
          expires_in: 3600,
        });
      }
      racedReached.resolve();
      return racedGate.promise;
    });

    const oauth = createCodexOAuth({ authService, fetch: fetchImpl, now: () => now });
    try {
      const before = await oauth.listAccounts();
      expect(before.rows).toHaveLength(1);
      const oldConnKey = before.rows[0]!.connectionKey;

      // 새 명시적 primary 모드는 이미 연결된(만료 포함) 1번 덮어쓰기를 거부한다
      await expect(oauth.start({ mode: "primary" })).rejects.toThrow("account_conflict");

      // 구 `{}` start는 모호하지 않은 1번을 기존 대상 reauth로 라우팅해 재로그인을 허용한다
      const relogin = await oauth.start();
      await vi.waitFor(() => expect(oauth.status(relogin.loginId)?.state).toBe("signed_in"), { timeout: 6000 });
      const after = await oauth.listAccounts();
      expect(after.selectedId).toBe(CODEX_PRIMARY_ACCOUNT_ID);
      expect(after.rows[0]!.connectionKey).not.toBe(oldConnKey);

      // 1번 메타에는 평문 refreshToken 대신 비교용 해시만 보관한다
      const storedMeta = await authService.getEntry(CODEX_ACCOUNTS_STORE_ID);
      const primaryMeta = storedMeta?.primary as Record<string, unknown> | undefined;
      expect(primaryMeta?.refreshToken).toBeUndefined();
      expect(primaryMeta?.refreshTokenHash).toBe(
        createHash("sha256").update("codex-primary-refresh:v1\0refresh-legacy-new").digest("hex"),
      );
      expect(JSON.stringify(storedMeta)).not.toContain("refresh-legacy-new");

      // 진행 중 동시 변경으로 선택이 다른 계정으로 옮겨 가면 트랜잭션 안 재검사에서 커밋을 거절한다
      const raced = await oauth.start();
      await racedReached.promise;
      await authService.updateDocument?.((doc) => {
        const accountsEntry = doc[CODEX_ACCOUNTS_STORE_ID] as Record<string, unknown>;
        return {
          ...doc,
          [CODEX_ACCOUNTS_STORE_ID]: {
            ...accountsEntry,
            key: "",
            selectedId: "acc_concurrent",
            order: ["acc_concurrent"],
            accounts: {
              acc_concurrent: {
                id: "acc_concurrent",
                key: "conc-access",
                type: "oauth",
                refreshToken: "conc-refresh",
                accessExpiresAt: now + 3_600_000,
                accountId: "ws-conc",
                version: 1,
                connectionKey: "conn-conc",
                shortTag: "9M4P",
                generation: 1,
              },
            },
          },
        };
      });
      racedGate.resolve(Response.json({
        access_token: refreshedAccess,
        refresh_token: "refresh-raced",
        expires_in: 3600,
      }));
      await vi.waitFor(() => expect(oauth.status(raced.loginId)?.state).toBe("failed"), { timeout: 6000 });
      expect(await authService.getEntry(CODEX_AUTH_PROVIDER_ID)).toMatchObject({ refreshToken: "refresh-legacy-new" });
      expect((await oauth.listAccounts()).selectedId).toBe("acc_concurrent");
    } finally {
      oauth.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }, 20_000);
});
