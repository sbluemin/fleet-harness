import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createProviderAuthService } from "../src/auth/index.js";
import {
  CODEX_AUTH_PROVIDER_ID,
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
});
